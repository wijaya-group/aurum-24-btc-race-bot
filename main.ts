// AURUM-24 — "The Golden Patience Scalper" (competition btc-race-24h-20261130-0200).
//
// cbBTC/USDC on 1-minute bars, $1,000 paper USDC, long only, one position.
// The whole idea is patience: most of a 24-hour window is noise, and the
// money is made by the few hours when a real trend finally shows up. So this
// bot spends the choppy hours in cash, and only strikes when three things
// line up at once — the price has climbed 50 bps above its 4-hour average,
// that average itself is no longer falling, and the price also sits above
// its 1-hour average, so the short trend and the long trend agree. When
// those line up it builds a core position in four slices and then simply
// rides, selling only on a genuine reversal (a 1.0% pullback from the peak
// close, or a close back under the 4-hour average after having ridden above
// it) or on a 10% equity kill switch. The only other trade it ever makes is
// a dip buy: after a real fall (120 bps off the 3-hour high, price under the
// 4-hour average) it buys once the short average turns back up, i.e. the
// bounce has actually started, never while the price is still sliding. A
// full exit resets the core builder, so the bot can re-enter a fresh trend
// later in the day instead of sitting out the rest of the race. Everything
// is counted in exact integers (bigint); there is no clock, no network and
// no randomness, so two runs on the same bars send byte-identical orders.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// --- sizing: quote units are micro-USDC (1 USDC = 1_000_000 units) ---
const CORE_SLICE_BPS = 2000n; // each core slice: 20% of equity (four slices = 80%)
const CORE_SLICES = 4; // how many slices the core is built in
const DIP_BUY_BPS = 4000n; // a dip-recovery buy: 40% of equity
const POSITION_CAP_BPS = 9500n; // never hold more than 95% of equity in the asset
const MAX_SLIPPAGE_BPS = 500; // 5%: far above any 1-minute move, still a hard bound
const MIN_BUY_UNITS = 1_000_000n; // $1: the market's minimum notional

// --- trend regime: a 240-bar (4-hour) simple moving average ---
const REGIME_BARS = 240;
const SHORT_BARS = 60; // the 1-hour average: the short trend must agree with the long one
const ENTER_ABOVE_BPS = 50n; // core entry needs the close this far above the 240-bar average
const EXIT_BELOW_BPS = 50n; // exit when the close falls this far below the 240-bar average
const SLOPE_LOOKBACK = 60; // the 240-bar average must not be falling over this many bars

// --- dip-recovery buys ---
const DIP_DEPTH_BPS = 120n; // the close must be this far below the 3-hour high to count as a dip
const DIP_LOOKBACK = 180; // bars looked back for the dip high
const BOUNCE_BARS = 10; // the short average whose turn-up confirms the bounce
const MAX_DIP_BUYS = 2; // at most this many dip buys per run
const DIP_SPACING_BARS = 120; // at least this many bars between two dip buys

// --- exits and pacing ---
const TRAIL_BPS = 100n; // sell everything on a 1.0% pullback from the peak close held
const SLICE_SPACING_BARS = 20; // at least this many bars between two core slices
const EXIT_COOLDOWN_BARS = 120; // wait this long after a full exit before entering again
const MAX_FULL_EXITS = 2; // the exit rules may flatten the position at most twice
const LAST_ENTRY_BAR = 1380; // stop opening new trades in the final hour (fees would eat them)
const KILL_DD_BPS = 1000n; // flatten everything at a 10% equity drawdown from the peak

// ---------------------------------------------------------------- state

/** Closes seen so far, oldest first (one entry per CBBTC bar). */
const closes: bigint[] = [];
/** Highest close seen while a position is open (resets when flat). */
let heldPeak = 0n;
/** Highest equity seen so far (for the kill switch). */
let equityPeak = 0n;
/** Bar index of the last core slice / dip buy / full exit (-1e6 = never). */
let lastSliceBar = -1_000_000;
let lastDipBar = -1_000_000;
let lastExitBar = -1_000_000;
/** Counters so the bot cannot churn: slices, dip buys, full exits. */
let slicesBought = 0;
let dipBuys = 0;
let fullExits = 0;
/** True once the kill switch has fired: the bot never trades again. */
let killed = false;
/** Bar index of the batch being answered (1-based count of bars seen). */
let barNo = 0;

/** The average of the last `n` closes, or null before `n` closes exist. */
function average(n: number): bigint | null {
  if (closes.length < n) return null;
  let sum = 0n;
  for (let i = closes.length - n; i < closes.length; i++) sum += closes[i]!;
  return sum / BigInt(n);
}

/** The average of the `n` closes ending `back` bars ago, or null if out of range. */
function averageBack(n: number, back: number): bigint | null {
  const end = closes.length - back;
  if (end < n) return null;
  let sum = 0n;
  for (let i = end - n; i < end; i++) sum += closes[i]!;
  return sum / BigInt(n);
}

/** The highest close of the last `n` bars (the current bar included). */
function highest(n: number): bigint {
  let top = 0n;
  const from = Math.max(0, closes.length - n);
  for (let i = from; i < closes.length; i++) if (closes[i]! > top) top = closes[i]!;
  return top;
}

/**
 * True when the uptrend is confirmed three ways: the close is 50 bps above
 * the 4-hour average, that average is not falling, and the close is also
 * above the 1-hour average, so the short and long trends agree. In choppy
 * hours the averages tangle and at most one of the three holds.
 */
function uptrendConfirmed(): boolean {
  const regime = average(REGIME_BARS);
  const short = average(SHORT_BARS);
  if (regime === null || short === null) return false;
  const close = closes[closes.length - 1]!;
  if (close < regime + (regime * ENTER_ABOVE_BPS) / 10_000n) return false;
  if (close <= short) return false;
  const slopeAgo = averageBack(REGIME_BARS, SLOPE_LOOKBACK);
  if (slopeAgo !== null && regime < slopeAgo) return false;
  return true;
}

/**
 * True when the bounce after a real dip has started: the close is 120 bps
 * below the 3-hour high, still under the 4-hour average (a genuine dip, not
 * a wiggle near the top), and the 10-bar average has turned back up with
 * the close above it.
 */
function dipRecovering(): boolean {
  const regime = average(REGIME_BARS);
  if (regime === null) return false;
  const high = highest(DIP_LOOKBACK);
  const close = closes[closes.length - 1]!;
  if (high === 0n) return false;
  if ((high - close) * 10_000n < DIP_DEPTH_BPS * high) return false;
  if (close >= regime) return false;
  const bounce = average(BOUNCE_BARS);
  const bounceAgo = averageBack(BOUNCE_BARS, 1);
  if (bounce === null || bounceAgo === null) return false;
  return close > bounce && bounce > bounceAgo;
}

/** The asset quantity worth `valueUnits` at `price`, rounded up so the value is at least the target. */
function qtyForValue(state: BarsState, valueUnits: bigint, price: bigint): bigint {
  const s = state.symbols.get(SYMBOL)!;
  const num = valueUnits * 10n ** BigInt(s.qty_scale + s.price_scale);
  const den = price * 10n ** BigInt(state.hello.capital.quote_scale);
  return (num + den - 1n) / den;
}

/** A buy order for `shareBps` of current equity, capped by cash and by the 95% position cap; null when too small to place. */
function buyForShare(state: BarsState, shareBps: bigint): OrderInput | null {
  const held = state.positions.get(SYMBOL);
  const heldValue = held === undefined ? 0n : state.value(SYMBOL, held.qty);
  const cap = (POSITION_CAP_BPS * state.equity) / 10_000n;
  let target = (shareBps * state.equity) / 10_000n;
  if (heldValue + target > cap) target = cap - heldValue;
  if (target > state.cash) target = state.cash;
  if (target < MIN_BUY_UNITS) return null;
  return { side: 'buy', symbol: SYMBOL, notional_quote_units: target, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

/** A sell of the whole position; null when flat. */
function sellAll(state: BarsState): OrderInput | null {
  const held = state.positions.get(SYMBOL);
  if (held === undefined || held.qty === 0n) return null;
  return { side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

/** A full exit: sell everything and reset the core builder so a fresh trend can be re-entered later. */
function fullExit(state: BarsState): OrderInput[] {
  const flat = sellAll(state);
  if (flat === null) return [];
  fullExits++;
  lastExitBar = barNo;
  slicesBought = 0;
  lastSliceBar = barNo;
  return [flat];
}

// ---------------------------------------------------------------- run

await runBars({
  onBatch(state, batch: Batch): OrderInput[] {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    const close = state.close(SYMBOL);
    if (bar === undefined || close === null) return [];
    closes.push(close);
    barNo = closes.length;
    if (state.equity > equityPeak) equityPeak = state.equity;

    // Warm-up bars build history only: any order decided on one is rejected.
    if (state.warmingUp) return [];

    const held = state.positions.get(SYMBOL);
    const holding = held !== undefined && held.qty > 0n;
    if (holding && close > heldPeak) heldPeak = close;
    if (!holding) heldPeak = 0n;

    // 1. Kill switch: a 10% equity drawdown flattens everything, permanently.
    if (!killed && equityPeak > 0n && state.equity < (equityPeak * (10_000n - KILL_DD_BPS)) / 10_000n) {
      killed = true;
      return fullExit(state);
    }
    if (killed) return [];

    // 2. Full exits while holding: trailing stop, then the regime break.
    // The regime break only counts once the position has actually ridden
    // above the 4-hour average — a dip buy sitting below it must not be
    // dumped by the same rule a bar after it fills.
    if (holding && fullExits < MAX_FULL_EXITS) {
      if (heldPeak > 0n && close < heldPeak - (heldPeak * TRAIL_BPS) / 10_000n) {
        return fullExit(state);
      }
      const regime = average(REGIME_BARS);
      if (
        regime !== null &&
        heldPeak > regime &&
        close < regime - (regime * EXIT_BELOW_BPS) / 10_000n
      ) {
        return fullExit(state);
      }
    }

    // 3. No new entries in the final hour, or shortly after a full exit.
    if (barNo > LAST_ENTRY_BAR) return [];
    if (barNo - lastExitBar < EXIT_COOLDOWN_BARS) return [];

    // 4. Dip-recovery buy: the bounce has started after a real fall. It may
    // add to an earlier dip buy; the 95% position cap bounds the total size.
    if (dipBuys < MAX_DIP_BUYS && barNo - lastDipBar >= DIP_SPACING_BARS && dipRecovering()) {
      const buy = buyForShare(state, DIP_BUY_BPS);
      if (buy !== null) {
        dipBuys++;
        lastDipBar = barNo;
        return [buy];
      }
    }

    // 5. Core slices, only on a confirmed uptrend, spaced out.
    if (slicesBought < CORE_SLICES && barNo - lastSliceBar >= SLICE_SPACING_BARS && uptrendConfirmed()) {
      const buy = buyForShare(state, CORE_SLICE_BPS);
      if (buy !== null) {
        slicesBought++;
        lastSliceBar = barNo;
        return [buy];
      }
    }

    return [];
  },
});
