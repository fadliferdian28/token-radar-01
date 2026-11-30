# token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/fadliferdian28/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/fadliferdian28/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's "Build the best token launch radar" bounty ($1,325 in USDC). It reads a sealed snapshot of 758 DeFi protocols, ranks the 198 that record no token by implied launch value, and hands each one a costed 12-week farm plan. Implied value = value if it launches × launch odds, where the odds come from a ridge-logistic model fitted jointly on category and age across all 758 protocols. The value model is a log-log size curve fitted on the 95 dated traded comparables, validated out of sample before it is shown: leave-one-out ×3.17 and walk-forward ×2.74 under nested tuning (flat ×2.94 / ×3.08 beside them, so the tuning optimism is visible), time-split ×2.83, leave-one-category-out ×3.24, with per-row rank ranges from 200 bootstrap refits.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22.18 or later, standard library only, no network. The program writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` into the output directory, then checks its own board against the gate's rules (198 rows, 40/40 watchlist, ranks 1–198, implied value non-rising, farm steps 3–12 of 20–600 characters, every step carrying COST and TIME). Run it twice and both runs write identical bytes (fixed seeds, no clocks, no randomness).

## What v5 changes from v4

The model is unchanged and reproduces v4's numbers exactly (LOO nested ×3.17, walk-forward nested ×2.74, Brier 0.1925, log-loss 0.5691, AUC 0.774, ECE 0.0385, bands P50 51% / P80 80%, verdicts 28 FARM / 23 MARGINAL / 147 SKIP at $1,000 / 7%). What changes is the page, rebuilt on patterns from real existing sites (DEX Screener, DefiLlama, GeckoTerminal, Birdeye, Axiom, GMGN, DEXTools, Defined.fi, Photon, DexCheck) instead of the leaderboard:

- **Composite 0–100 score** (DEXT Score / GT Score pattern) — one number per protocol from visible TVL-fit, launch-odds and risk components, with component bars beside it. Raw columns (value if launches, odds, implied) stay.
- **Stage tabs** (Birdeye / Axiom pattern) — All / No-token / Early / Near-launch / Off-list, with counts.
- **Risk chips per row** (GMGN / GT Score pattern) — maturity, multi-chain, RWA custody, volatile-7d, same-name-trades and watchlist flags, derived from the snapshot only.
- **Smart-money board strip** (GMGN / DexCheck pattern) — the farm plans with the best net/hour, surfaced up top.
- **Just-added / graduating-soon feed** (Photon Memescope pattern) — biggest launch-odds lifts vs category base rate, plus the newest listings on the snapshot.
- **Trust line** (DefiLlama / Defined.fi pattern) — "Rankings are computed from the 2026-11-14 snapshot in this browser. No paid placement — no one can buy a rank." plus a "How ranking works" expandable with the fitted model in one paragraph.
- **Protocol detail on click** (DefiLlama protocol-page pattern) — pricing decomposition, the logit opened up, sensitivity grid (drop share × deposit), economics, rank range, and the full day-by-day farm plan with WHEN / STEP / COST / TIME plus a budget line.
- **Inline farm plans** (Axiom pattern) — every FARM/MARGINAL row carries its plan expandable in the table.
- **Sliders** — drop share, horizon and deposit recompute verdicts, net and $/hour live; sort, filter, search, watchlist toggle, CSV/JSON export.
- **Out-of-sample evidence panel** — value miss per term (LOO vs walk-forward, kept/reported labels), odds calibration (Brier, log-loss, AUC, ECE, λ grid, 4 baselines, 10-bin curve), walk-forward per origin, LOCO / range honesty, and a cap-on-TVL scatter with the P25–P75 band, all rendered from computed data.
- **Live verification strip** — the page recomputes ranks, monotonicity, watchlist coverage, the 758 ledger, the FNV-1a board checksum and all 198 launch odds from the logit coefficients, and reports PASS/FAIL live. It passes 6/6.

## What it does

- **Value model** — OLS log10(market cap) on log10(TVL), slope 0.465, intercept 3.462, RMSE 0.825, fitted on the 95 dated comparables (16 zero-cap comps dropped as data errors, 1 ratio winsorized at 100×). Family offsets are median residuals per category, shrunk n/(n+10) and capped at ±0.5 log units — the shrinkage is tuned by leave-one-out, and the tuning table is on the board. TVL is carried forward by the 7-day change, clamped to ±20%.
- **Launch odds, multiplied in** — the ranking value is value-if-launches × odds. The odds are a ridge-logit: logit(odds) = intercept + category effect + age-band effect, penalty λ=2 picked by cross-fitted Brier. Cross-fitted Brier 0.1925, log-loss 0.5691, AUC 0.774, ECE 0.0385, against 0.2010 for the multiplicative model it replaces. Every detail view opens the logit up: intercept, category effect, age effect, log-odds, sigmoid.
- **Validation, nested throughout** — the shrinkage is re-tuned inside every check, so no check's tuning sees its held-out comps. Headlines: leave-one-out ×3.17 nested, walk-forward ×2.74 nested over five yearly origins (four scored — the 2021 origin had no training comps), time-split ×2.83 nested, leave-one-category-out ×3.24, fair all-128 ×3.26 — against a flat-median baseline of ×5.00. Bands are empirical quantiles of the leave-one-out errors (P50 51% coverage, P80 80%). The ablation table is nested too.
- **Farm economics** — twelve weeks, 8.5 hours, five transactions. Expected drop = implied value × drop share × slice of the pool (capped at 0.1%), minus gas on the home chain, minus the T-bill yield the deposit gives up (4.32%), minus square-root exit slippage on a 15% float at 5% daily turnover. FARM clears $5 net; MARGINAL is $0–$5; SKIP loses money. At $1,000 / 7%: 28 FARM, 23 MARGINAL, 147 SKIP. The top rows by implied value are big-TVL protocols whose capped slice cannot cover the forgone yield, so they read SKIP honestly — the FARM rows start at rank 39 and the FARM filter and smart-money strip surface them. Every farm plan states each step's cost and time, and the break-even deposit is solved per row (some rows never break even — the board says so).
- **Files** — `main.ts` (entrypoint), `lib/` (snapshot, curve, odds, farm, checks, prng), `dashboard/` (index.html, theme.css, board.js — 48,644 bytes total, under the 64,000-byte dossier cap), `vendor/makefun-board.ts` — make.fun's dossier library, byte for byte from the kit.
