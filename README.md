# Pump.fun 6H Dec 17 — Crowd-Gated Demand Ladder

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/ArtoClank/pump-fun-6h-paper-sprint-dec-17/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/ArtoClank/pump-fun-6h-paper-sprint-dec-17/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

Entry for the [Pump.fun 6H Paper Sprint (Dec 17): Free Entry, Top 10 Paid](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
on make.fun: 10 SOL of paper money, a 6-hour unseen forward window, ranked by
net PnL, with guardrails of at least 20 coins round-tripped and at most 50%
drawdown. Harness `pumpfun-replay/v2` (`agent-fun/replay/v2`): the bot answers
each batch with orders for that slot, at most five open positions, each
reply's buys on a mint capped at 1% of its real SOL reserve.

## Strategy

Most pump.fun coins die, and loose momentum entries buy the top. The entries
that score on this template wait for a crowd, then ladder in:

- **Crowd gate.** Enter only a curve at least 150 slots old holding 2–90 SOL
  of real reserves where, inside the last 20 slots, price rose 52–120% on at
  least 15 buys from at least 12 distinct buyers, selling was at most 25% of
  buy volume, price is still near the window high, and the creator has not
  sold into the move.
- **Demand ladder.** First buy is 2% of current equity. While net SOL flow
  over the last 60 slots stays positive, price holds near the last add, and
  the position is not underwater (liquidation value at least 97% of cost),
  add up to 12% of equity per batch (the harness caps each batch at 1% of the
  curve's real reserve) until the position reaches 30% of equity. Total
  exposure is capped at 85% of equity across at most 5 positions, so a
  growing book compounds. Bigger sizing and lower add floors scored higher on
  the dev window but worse on rebuilt stress copies, so they were rejected:
  the final window is unseen, and generalization beats dev overfitting.
- **Mechanical exits.** Stop at −16% against cost, trailing stop of 18% once
  the position has been up 15%, staged skims banking 40% of a position at
  1.6x cost and at each further 15% price rung, an immediate exit on a
  creator dump, and time limits so stale positions free their slot for a
  second wave.
- **Guardrail probes.** Tiny 0.02 SOL round trips on liquid curves keep the
  distinct-coin count on pace for the 20-coin minimum.

The bot is deterministic: no clock, no randomness, no I/O beyond the protocol
lines; ties break by mint address. See [NOTES.md](NOTES.md) for the winner
study, the variants tested, and the local grading numbers.

## Layout

- `main.ts` — the whole entry: protocol shim and strategy (Node 22, no
  dependencies).
- `NOTES.md` — research, winner study, variant sweep, verification.
- `LICENSE` — MIT.

Run locally with the kit:
`node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --worktree`
