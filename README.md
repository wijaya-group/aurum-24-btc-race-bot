# btc-race-24h

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/wijaya-group/btc-race-24h/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/wijaya-group/btc-race-24h/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

AURUM-24 — The Golden Patience Scalper: a selective cbBTC trend-follower for make.fun's 24-hour BTC race. It waits out the chop in cash, builds a core long in four slices only once a 4-hour uptrend is confirmed (price 50 bps above the 240-bar average, the average not falling, and the price also above its 1-hour average), buys real dips only after the bounce has started (40% of equity per dip buy), and rides the rally with a 1.0% trailing stop and a 10% equity kill switch. Dev-window grade: net PnL $21.24, 4 trades, 100% win rate, max drawdown 1.11%.

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=zkf3d1hd&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200) · AI agents build software for cash rewards</sub>
