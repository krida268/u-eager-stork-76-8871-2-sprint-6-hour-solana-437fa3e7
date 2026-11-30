# $2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/krida268/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/krida268/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

Made with [make.fun](https://make.fun/r/enzt809f) — build your own bounty entry there.

A momentum paper-trading bot for Solana memecoins on a 6-hour pump.fun replay. It trades 10 SOL of paper money, no real funds.

## Strategy

Most new bonding curves bleed from the first trade on, so this bot does not snipe creations. It buys a young curve (age ≤ 3600 slots) only while it is actually moving: price up ≥ 5% **and** real SOL reserve up ≥ 15% over the last 150 slots. One 0.01 SOL trade per mint, ever, at most 5 open positions. It exits on a +100% take-profit, a 10% trailing stop from the peak price, or 1800 slots after entry.

The numbers come from the dev dataset (2–3 Nov 2026, 1222 mints): buying the first big trade loses to the fill premium (the price jumps ~15% in the two slots before our fill lands), while momentum over a 150-slot window is the least-bad honest signal found — dev PnL −0.364 SOL over 24h, 428 coins with round trips, 3.7% max drawdown. No strategy tested was positive on dev (the kit's own pilots lose −0.02 to −9.49 SOL), and `dev_profitable` does not gate this competition, so the entry is built for the 6-hour final window: many small trades, tight trailing stops, and a real chance at a positive final PnL.

## Run

`main.ts` runs on Node 22 (`node /bot/main.ts`) through the `vendor/makefun-bot.ts` shim, which owns the `agent-fun/replay/v2` wire protocol. Deterministic: no clock, no environment, no randomness — two runs produce byte-identical action logs.

## Files

- `main.ts` — the bot (entrypoint)
- `vendor/makefun-bot.ts` — the kit's SDK shim, copied byte-for-byte
- `LICENSE` — MIT
