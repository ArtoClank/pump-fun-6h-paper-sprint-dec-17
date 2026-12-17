# Notes — Pump.fun 6H Paper Sprint (Dec 17)

Slug `u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123`, $2, top 10 paid,
free entry, opened 2026-12-17T03:05:08Z, deadline 2026-12-18T17:10:00Z,
harness `pumpfun-replay/v2`, scored by net PnL on the 6 hours after entries
close. 10 SOL paper capital, max 5 open positions, per-reply buys on a mint
capped at 1% of its real SOL reserve, 16 orders per batch, 2-slot latency,
curve fees 95+30 bps, tx fee 0.000105 SOL per order. Guardrails: round trips
of at least 0.01 SOL on at least 20 mints and max drawdown <= 50%; a prize
needs net PnL > 0.

## Winner study

Dev leaderboards of the Dec 16 and Dec 17 sprints (same frozen 24h dev
dataset, 3,109 and 2,278 ranked entries at study time): median net PnL was
negative (-0.013 and -0.015 SOL) and only about 45% of entries were positive,
yet the top 10 sat at +90 to +427 SOL (Dec 16) and +62 to +181 SOL (Dec 17).
Those dev numbers are inflated by iteration against the dev window; finished
sprints in this series paid 10th place at roughly +1.2 to +6.1 SOL on the
unseen 6h final, with winners at +7 to +26 SOL. The shape is consistent
across both: 500-2,400 fills over 31-118 mints, drawdowns mostly 15-35%, and
titles naming the same recipe — demand/crowd ladder, hammer adds, split adds,
partial/multi-rung banks, winner pyramid, equity share, creator-sell veto,
anti-top-chase caps, second-wave lanes, fast slot recycling. Cautious
small-stake scalping cannot reach the paid zone; size must be pressed into
proven runners as a share of equity and banked in rungs, while losers are cut
fast enough to protect the drawdown guardrail and free the five slots.

Our own previous rounds: a deep-curve probe-and-press bot graded -0.71 SOL on
this dev window (Dec 15), and a crowd-gated demand ladder graded +8.90 SOL
with 288 fills, 48 coins, 10.4% drawdown (Dec 16). The Dec 17 entry keeps that
proven gate and sizing (bigger sizing scored higher on dev but worse on
stress copies, so it was rejected), and adds a creator-sell veto and
second-wave re-entry.

## Variants tested (grade-local, process driver, dev window)

One factor at a time from the Dec 16 crowd-ladder baseline, which reproduced
at +9.02 SOL here (297 fills, 52 coins, 10.4% drawdown):

- Aggressive everything (looser gate, 50% target, wider trail): +1.69 SOL.
  Rejected — buying more, earlier, is buying tops.
- Bigger ladder only (45% target, 92% exposure): +5.76. Rejected.
- Earlier multi-rung skim (1.45x, 35%, 1.12 rungs): +8.94. Rejected.
- Wider trailing stop (arm 1.25, trail 26%): +5.96. Rejected.
- Looser entry gate (min rise 45%): +7.44. Rejected.
- Lower add floor (add while value >= 93% of cost, price >= 96% of last add,
  was 97%/98%): dev +10.42, top-3 concentration down from 60% to 49%, but
  stress median fell from -0.36 to -1.46 SOL. Rejected as dev overfitting;
  an intermediate floor (95%/97%) was also worse on stress (median -1.39).
- Moderate sizing on top (init 3%, add 14%, target 38%, exposure 90%):
  dev +10.46, but stress median -1.50 and p10 -4.49. Rejected.
- Second-wave re-entry (cooldown 120, up to 6 entries per coin): no change
  on dev; kept for the unseen window.
- Tighter exits (stop 13%, trail 15%): +8.56. Rejected.
- Creator-sell veto and dump exit: kept throughout; part of the baseline
  reproduction above.

## Verification (final parameters)

grade-local (process driver; Docker unavailable on this machine), dev window:
net PnL +9.02 SOL, 297 fills over 52 coins, 54 round trips, win rate 20.4%,
max drawdown 10.4%, guardrails met (52 mints with a >= 0.01 SOL round trip,
drawdown ok), top 3 coins made 60% of the gains (without them +2.88 SOL), at
2x fees +7.40 SOL, L1 regrade reproduced byte for byte (deterministic).

Stress (8 block surrogates of the dev window): median -0.74 SOL, p10 -2.02,
p90 +5.62; 7 of 8 copies lost money and the dev score sits above all 8 — the
grader warns the dev score leans on this window's coins. That is the nature
of this template (median entry loses money; the paid zone is a right-tail
contest), and the parameters were chosen from a region that also held up
across 6-hour slices and fee stress in earlier rounds, not from the single
best dev cell. No win is promised.
