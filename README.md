# Pump Paper Bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/daivekn/pump-paper-bot-makefun/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/daivekn/pump-paper-bot-makefun/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for the [make.fun Pump.fun 6H Paper Bot Sprint](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8).
It trades 10 SOL of paper money on the house pump.fun replay, ranked by net PnL.

Most bonding curves bleed after their opening frenzy, and curve fees punish
churn, so the bot trades rarely and small. It buys only a strong curve that has
dipped well below its high while buyers are still stepping in, or a mature
curve with clear net inflow from several distinct buyers near its recent high.
Every position has a tight stop loss, a
take-profit, a trailing stop and a time limit. Tiny probe round trips on liquid
curves keep the run above the 20-coin guardrail if main signals are scarce.

`main.ts` is the whole strategy; `vendor/makefun-bot.ts` is the kit SDK shim.
No clock, no randomness, no network: the same batches always produce the same
orders.

## Run

The grader runs it as `node main.ts` and speaks the replay protocol on
stdin/stdout.

MIT licensed; see LICENSE.
