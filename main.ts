// token-radar-01 v5 entrypoint (Node 22, standard library only).
// Reads snapshot, fits model, calibrates odds, validates nested, prices board,
// writes board.json, data.js, dashboard/, screenshots/, and dossier.json.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bootstrapRanks, fitModel, tuneSettings, valueBoard, type ValuedRow } from "./lib/curve.ts";
import { AGE_BANDS, calibrateOdds, oddsOf } from "./lib/odds.ts";
import { runValidation } from "./lib/checks.ts";
import {
  buildFarmPlan, countOutcomes, evaluatePlan, findBreakEven,
  DEPOSIT_CHOICES, FARM_THRESHOLD, HORIZON_DAYS, HORIZON_WEEKS, HOURS_PER_PLAN,
  LAUNCH_FLOAT, SHARE_CHOICES, SLICE_MAX, SLIPPAGE_K, STANDARD_DEPOSIT, STANDARD_SHARE,
  TBILL_YIELD, TURNOVER_DAILY, TX_COST_DEFAULT, TX_COST_USD, TX_COUNT,
} from "./lib/farm.ts";
import { collectComparables, exclusionReason, hasToken, isBoardEligible, type Snapshot } from "./lib/snapshot.ts";
import { buildDossier } from "./vendor/makefun-board.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

function readFlag(argv: string[], name: string): string | null {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : null;
}

function copyDir(from: string, to: string): string[] {
  mkdirSync(to, { recursive: true });
  const names: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith(".")) continue;
    copyFileSync(join(from, name), join(to, name));
    names.push(name);
  }
  return names.sort();
}

function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

interface BoardRowOut {
  slug: string; name: string; rank: number; implied_value_usd: number;
  farm_steps: string[];
  category: string; chains: string[]; tvl_usd: number; change_7d: number | null;
  age_days: number | null; watchlist: boolean;
  forward_tvl_usd: number; curve_value_usd: number; family_offset: number; family_n: number;
  value_if_launches_usd: number; age_bucket: string; cat_effect: number; age_effect: number;
  launch_odds: number; rank_lo: number; rank_hi: number; same_name_trades: boolean;
  econ_default: { net_usd: number; per_hour: number; verdict: string; expected_usd: number; fees_usd: number; forgone_usd: number; exit_usd: number };
  break_even_usd: number | null;
}

function checkBoard(rows: BoardRowOut[], snap: Snapshot): string[] {
  const problems: string[] = [];
  if (rows.length < 100 || rows.length > 4000) problems.push(`board holds ${rows.length} rows, outside 100-4000`);
  const known = new Set(snap.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let prev = Infinity;
  for (const r of rows) {
    if (!known.has(r.slug)) problems.push(`row names ${r.slug}, not in snapshot`);
    if (seen.has(r.slug)) problems.push(`duplicate slug ${r.slug}`);
    seen.add(r.slug);
    if (r.implied_value_usd <= 0 || !Number.isInteger(r.implied_value_usd)) problems.push(`row ${r.slug} bad implied value`);
    if (r.implied_value_usd > prev) problems.push(`implied value rises at rank ${r.rank}`);
    prev = r.implied_value_usd;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) problems.push(`${r.slug} has ${r.farm_steps.length} farm steps`);
    for (const s of r.farm_steps) {
      const len = s.trim().length;
      if (len < 20 || len > 600) problems.push(`${r.slug} farm step length ${len}`);
      if (!/COST/i.test(s) || !/TIME/i.test(s)) problems.push(`${r.slug} farm step missing COST/TIME`);
    }
  }
  const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) { problems.push(`ranks not 1-${rows.length}`); break; }
  for (const slug of snap.watchlist) if (!seen.has(slug)) problems.push(`watchlist slug missing: ${slug}`);
  if (rows.length > 1 && new Set(rows.map((r) => r.implied_value_usd)).size === 1) problems.push("all implied values identical");
  return problems;
}

function main(): void {
  const argv = process.argv.slice(2);
  const inputArg = readFlag(argv, "input") ?? "/input";
  const inputFile = inputArg.endsWith(".json") ? inputArg : join(inputArg, "snapshot.json");
  if (!existsSync(inputFile)) {
    process.stderr.write(`token radar v5: no snapshot at ${inputFile}\n`);
    process.exit(2);
  }
  const outDir = readFlag(argv, "output") ?? process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  const snap = JSON.parse(readFileSync(inputFile, "utf-8")) as Snapshot;

  const { list: comps, droppedZeroCap, winsorized } = collectComparables(snap.protocols);
  const dated = comps.filter((c) => c.listedAt !== null);

  const tuning = tuneSettings(dated);
  const model = fitModel(dated, tuning.k, tuning.minN);

  const { calibration, finalModel: oddsModel } = calibrateOdds(snap.protocols, snap.as_of);
  const oddsFor = (p: any) => oddsOf(oddsModel, p, snap.as_of);

  const board = snap.protocols.filter(isBoardEligible);
  const rows = valueBoard(snap, board, model, oddsFor);
  const slopeStats = bootstrapRanks(snap, board, dated, tuning.k, tuning.minN, oddsFor, rows);

  const validation = runValidation(dated, comps, tuning.k, tuning.minN, tuning.curveOnlyLoo, rows);

  const boardRows: BoardRowOut[] = rows.map((r, i) => {
    const e = evaluatePlan(r, STANDARD_DEPOSIT, STANDARD_SHARE);
    const be = findBreakEven(r, STANDARD_SHARE);
    return {
      slug: r.slug, name: r.name, rank: i + 1, implied_value_usd: Math.round(r.implied),
      farm_steps: buildFarmPlan(r, STANDARD_DEPOSIT, STANDARD_SHARE),
      category: r.category, chains: r.chains, tvl_usd: r.tvl, change_7d: r.change7d,
      age_days: r.ageDays, watchlist: r.watchlist,
      forward_tvl_usd: r.forwardTvl, curve_value_usd: r.curveValue,
      family_offset: r.familyOffset, family_n: r.familyN,
      value_if_launches_usd: r.valueIfLaunches, age_bucket: r.ageBucket,
      cat_effect: r.catEffect, age_effect: r.ageEffect, launch_odds: r.odds,
      rank_lo: r.rankLo, rank_hi: r.rankHi, same_name_trades: r.sameNameTrades,
      econ_default: { net_usd: e.net, per_hour: e.perHour, verdict: e.verdict, expected_usd: e.expected, fees_usd: e.fees, forgone_usd: e.forgone, exit_usd: e.exitCost },
      break_even_usd: be,
    };
  });

  const problems = checkBoard(boardRows, snap);
  if (problems.length > 0) {
    process.stderr.write(`token radar v5: board failed gate:\n${problems.map((p) => ` - ${p}`).join("\n")}\n`);
    process.exit(1);
  }

  const traded = snap.protocols.filter(hasToken).map((p) => ({
    slug: p.slug, name: p.name, category: p.category, tvl: p.tvl_usd, mcap: p.mcap_usd,
  })).sort((a, b) => b.tvl - a.tvl);
  const aside = snap.protocols.filter((p) => !hasToken(p) && !isBoardEligible(p));
  const asideBreakdown = [...new Set(aside.map((p) => exclusionReason(p)))]
    .map((reason) => ({ reason, n: aside.filter((p) => exclusionReason(p) === reason).length }))
    .sort((a, b) => b.n - a.n);

  const boardChecksum = fnv1aHex(JSON.stringify(boardRows.map((r) => [r.slug, r.rank, r.implied_value_usd])));

  const data = {
    asOf: snap.as_of,
    source: `DefiLlama snapshot bundled with the starter (as_of ${snap.as_of})`,
    floorUsd: snap.floor_usd,
    counts: {
      total: snap.protocols.length, ranked: rows.length, trading: traded.length,
      setAside: aside.length, watchlist: snap.watchlist.length,
      watchCovered: boardRows.filter((r) => r.watchlist).length,
    },
    asideBreakdown,
    boardChecksum,
    fit: {
      intercept: model.curve.intercept, slope: model.curve.slope, rmse: model.curve.rmse,
      n: dated.length, allComps: comps.length, datedComps: dated.length, undatedComps: comps.length - dated.length,
      droppedZeroCap, winsorized, k: tuning.k, minN: tuning.minN, tuningGrid: tuning.grid, curveOnlyLoo: tuning.curveOnlyLoo,
    },
    odds: {
      model: "ridge-logit (category + age bucket)",
      lambda: calibration.lambdaPicked, lambdaGrid: calibration.lambdaGrid,
      intercept: oddsModel.intercept,
      ageEffects: AGE_BANDS.map((band) => ({
        band, effect: oddsModel.ageEffects.get(band) ?? 0,
        launched: oddsModel.bandCounts.get(band)?.launched ?? 0,
        total: oddsModel.bandCounts.get(band)?.total ?? 0,
      })),
      catEffects: [...oddsModel.catEffects.entries()].map(([category, effect]) => ({
        category, effect,
        launched: oddsModel.catCounts.get(category)?.launched ?? 0,
        total: oddsModel.catCounts.get(category)?.total ?? 0,
      })).sort((a, b) => b.effect - a.effect),
      typicalWaitDays: oddsModel.typicalWaitDays,
      globalLaunched: oddsModel.globalLaunched, globalTotal: oddsModel.globalTotal,
      globalRate: oddsModel.globalLaunched / oddsModel.globalTotal,
      undatedLaunched: oddsModel.bandCounts.get("unknown")?.launched ?? 0,
      undatedTotal: oddsModel.bandCounts.get("unknown")?.total ?? 0,
      calibration,
    },
    validation, slopeStats,
    offsets: [...model.offsets.entries()].map(([category, o]) => ({ category, offset: o.shift, n: o.n })).sort((a, b) => b.offset - a.offset),
    econParams: {
      deposits: DEPOSIT_CHOICES, shares: SHARE_CHOICES, defaultDeposit: STANDARD_DEPOSIT, defaultShare: STANDARD_SHARE,
      planWeeks: HORIZON_WEEKS, planDays: HORIZON_DAYS, planHours: HOURS_PER_PLAN, sliceCap: SLICE_MAX,
      tbill: TBILL_YIELD, farmLine: FARM_THRESHOLD, floatAtLaunch: LAUNCH_FLOAT, dailyTurnover: TURNOVER_DAILY,
      slipK: SLIPPAGE_K, txPerPlan: TX_COUNT, gas: TX_COST_USD, gasFallback: TX_COST_DEFAULT,
    },
    verdictsDefault: countOutcomes(rows, STANDARD_DEPOSIT, STANDARD_SHARE),
    comparables: comps.map((c) => ({ slug: c.slug, name: c.name, category: c.category, tvl: c.tvl, mcap: c.mcap, dated: c.listedAt !== null })),
    rows: boardRows,
    traded,
    setAside: aside.map((p) => ({ slug: p.slug, name: p.name, tvl: p.tvl_usd, category: p.category, reason: exclusionReason(p) })),
  };

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "board.json"), JSON.stringify({ rows: boardRows }));
  writeFileSync(join(outDir, "data.js"), `window.RADAR_DATA=${JSON.stringify(data)};\n`);
  copyDir(join(HERE, "dashboard"), join(outDir, "dashboard"));
  const shotDir = join(HERE, "screenshots");
  const shotNames = existsSync(shotDir) ? copyDir(shotDir, join(outDir, "screenshots")) : [];
  if (shotNames.length < 3) {
    process.stderr.write(`token radar v5: screenshots/ holds ${shotNames.length} images\n`);
    process.exit(1);
  }
  writeFileSync(join(outDir, "dossier.json"), buildDossier(outDir, { text_max_bytes: 65536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

  const f = data.fit, v = data.validation, o = data.odds.calibration;
  const multBrier = o.baselines.find((b) => b.name.startsWith("Multiplicative"))?.brier ?? NaN;
  console.log(
    `token radar v5: fit ${f.n} dated comps slope ${f.slope.toFixed(3)} intercept ${f.intercept.toFixed(3)} rmse ${f.rmse.toFixed(3)} k=${f.k} minN=${f.minN}; ` +
    `LOO nested x${v.loo.nested.median.toFixed(2)} (flat x${v.loo.flat.median.toFixed(2)}); ` +
    `WF nested x${v.walkForward.nested.pooled.median.toFixed(2)} (flat x${v.walkForward.flat.median.toFixed(2)}); ` +
    `TS nested x${v.timeSplit.nested.median.toFixed(2)}; LOCO x${v.loco.pooled.median.toFixed(2)}; ` +
    `bands ${Math.round(v.bands.p50 * 100)}%/${Math.round(v.bands.p80 * 100)}%; ` +
    `Brier ${o.brier.toFixed(4)} (mult ${multBrier.toFixed(4)}) logloss ${o.logloss.toFixed(4)} AUC ${o.auc.toFixed(3)} ECE ${o.ece.toFixed(4)}; ` +
    `rows ${rows.length} verdicts ${JSON.stringify(data.verdictsDefault)} checksum ${boardChecksum}`
  );
}

main();
