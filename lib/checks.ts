// Nested out-of-sample validation: every check re-tunes shrinkage inside itself.

import { carryForwardTvl, fitModel, missMultiple, predictValue, tuneSettings, type ValuedRow } from "./curve.ts";
import { median, type Comparable } from "./snapshot.ts";

export interface MissStats { median: number; mean: number; within2x: number; within3x: number; n: number; }
export interface Validation {
  loo: {
    nested: MissStats; flat: MissStats; flatMedian: MissStats; flat025: MissStats;
    nestedPicks: Array<{ k: number; minN: number; n: number }>;
  };
  looFair: MissStats;
  walkForward: {
    nested: { pooled: MissStats; origins: Array<{ year: number; trainN: number; testN: number; tunedK: number | null; median: number | null }> };
    flat: MissStats; flatMedian: MissStats; curveOnly: MissStats;
  };
  timeSplit: {
    nested: MissStats; flat: MissStats; flatMedian: MissStats; flat025: MissStats; curveOnly: MissStats;
    trainN: number; testN: number; undatedN: number; tunedK: number;
  };
  loco: { pooled: MissStats; perCategory: Array<{ category: string; n: number; miss: number }> };
  bands: { p50: number; p80: number; n: number; halfWidth50x: number; halfWidth80x: number; halfWidth90x: number };
  ablation: Array<{ step: string; loo: number | null; wf: number | null; note: string }>;
  bias: number;
  oddsRanking: { spearman: number; top10Overlap: number };
}

function stats(pairs: Array<[number, number]>): MissStats {
  const mults = pairs.map(([a, p]) => Math.pow(10, Math.abs(Math.log10(p / a))));
  const n = mults.length;
  return {
    median: median(mults),
    mean: mults.reduce((a, b) => a + b, 0) / n,
    within2x: mults.filter((m) => m <= 2).length / n,
    within3x: mults.filter((m) => m <= 3).length / n,
    n,
  };
}

function flatMult(list: Comparable[]): number { return median(list.map((c) => c.mcap / c.tvl)); }

function flatLoo(list: Comparable[], k: number, minN: number) {
  const model: Array<[number, number]> = [], flat: Array<[number, number]> = [], flat025: Array<[number, number]> = [];
  const signed: number[] = [], absLogErr: number[] = [];
  for (let i = 0; i < list.length; i++) {
    const train = list.slice(0, i).concat(list.slice(i + 1));
    const held = list[i];
    const pred = predictValue(fitModel(train, k, minN), held);
    model.push([held.mcap, pred]);
    signed.push(Math.log10(pred / held.mcap));
    absLogErr.push(Math.abs(Math.log10(held.mcap / pred)));
    const med = flatMult(train);
    flat.push([held.mcap, med * held.tvl]);
    flat025.push([held.mcap, 0.25 * held.tvl]);
  }
  return { model, flat, flat025, signed, absLogErr };
}

function nestedLoo(list: Comparable[]) {
  const pairs: Array<[number, number]> = [];
  const pickCounts = new Map<string, { k: number; minN: number; n: number }>();
  for (let i = 0; i < list.length; i++) {
    const train = list.slice(0, i).concat(list.slice(i + 1));
    const tuned = tuneSettings(train);
    const key = `${tuned.k}/${tuned.minN}`;
    const entry = pickCounts.get(key) ?? { k: tuned.k, minN: tuned.minN, n: 0 };
    entry.n++; pickCounts.set(key, entry);
    pairs.push([list[i].mcap, predictValue(fitModel(train, tuned.k, tuned.minN), list[i])]);
  }
  return { pairs, picks: [...pickCounts.values()].sort((a, b) => b.n - a.n) };
}

function walkForward(
  list: Comparable[],
  tune: ((train: Comparable[]) => { k: number; minN: number }) | null,
  fixedK: number, fixedMinN: number,
) {
  const pooled: Array<[number, number]> = [];
  const origins: Array<{ year: number; trainN: number; testN: number; tunedK: number | null; median: number | null }> = [];
  for (const year of [2021, 2022, 2023, 2024, 2025]) {
    const origin = `${year}-01-01`; const next = `${year + 1}-01-01`;
    const train = list.filter((c) => c.listedAt !== null && c.listedAt < origin);
    const test = list.filter((c) => c.listedAt !== null && c.listedAt >= origin && c.listedAt < next);
    if (train.length < 5 || test.length === 0) {
      origins.push({ year, trainN: train.length, testN: test.length, tunedK: null, median: null });
      continue;
    }
    const setting = tune ? tune(train) : { k: fixedK, minN: fixedMinN };
    const m = fitModel(train, setting.k, setting.minN);
    const ps = test.map((c) => [c.mcap, predictValue(m, c)] as [number, number]);
    pooled.push(...ps);
    origins.push({ year, trainN: train.length, testN: test.length, tunedK: tune ? setting.k : null, median: missMultiple(ps) });
  }
  return { pooled, origins };
}

export function runValidation(
  dated: Comparable[], all: Comparable[],
  k: number, minN: number, curveOnlyLoo: number, rows: ValuedRow[],
): Validation {
  const nested = nestedLoo(dated);
  const flat = flatLoo(dated, k, minN);

  const fullModel = fitModel(dated, k, minN);
  const fairPairs = all.map((c) => [c.mcap, predictValue(fullModel, c)] as [number, number]);

  const nestedWf = walkForward(dated, (t) => tuneSettings(t), k, minN);
  const flatWf = walkForward(dated, null, k, minN);
  const curveWf = walkForward(dated, null, 0, 1_000_000);
  const wfFlatPairs: Array<[number, number]> = [];
  for (const year of [2021, 2022, 2023, 2024, 2025]) {
    const origin = `${year}-01-01`; const next = `${year + 1}-01-01`;
    const train = dated.filter((c) => c.listedAt !== null && c.listedAt < origin);
    const test = dated.filter((c) => c.listedAt !== null && c.listedAt >= origin && c.listedAt < next);
    if (train.length < 5 || test.length === 0) continue;
    const med = flatMult(train);
    for (const c of test) wfFlatPairs.push([c.mcap, med * c.tvl]);
  }

  const pre = dated.filter((c) => (c.listedAt as string) < "2024-01-01");
  const post = dated.filter((c) => (c.listedAt as string) >= "2024-01-01");
  const tsTuned = tuneSettings(pre);
  const tsNestedModel = fitModel(pre, tsTuned.k, tsTuned.minN);
  const tsFlatModel = fitModel(pre, k, minN);
  const tsCurveModel = fitModel(pre, 0, 1_000_000);
  const tsMed = flatMult(pre);
  const tsNested: Array<[number, number]> = [], tsFlat: Array<[number, number]> = [];
  const tsFlatMed: Array<[number, number]> = [], ts025: Array<[number, number]> = [], tsCurve: Array<[number, number]> = [];
  for (const c of post) {
    tsNested.push([c.mcap, predictValue(tsNestedModel, c)]);
    tsFlat.push([c.mcap, predictValue(tsFlatModel, c)]);
    tsFlatMed.push([c.mcap, tsMed * c.tvl]);
    ts025.push([c.mcap, 0.25 * c.tvl]);
    tsCurve.push([c.mcap, predictValue(tsCurveModel, c)]);
  }

  const locoPairs: Array<[number, number]> = [];
  const locoPerCat: Array<{ category: string; n: number; miss: number }> = [];
  for (const cat of [...new Set(dated.map((c) => c.category))]) {
    const train = dated.filter((c) => c.category !== cat);
    const test = dated.filter((c) => c.category === cat);
    if (train.length < 10 || test.length === 0) continue;
    const m = fitModel(train, k, minN);
    const ps = test.map((c) => [c.mcap, predictValue(m, c)] as [number, number]);
    locoPairs.push(...ps);
    locoPerCat.push({ category: cat, n: test.length, miss: missMultiple(ps) });
  }
  locoPerCat.sort((a, b) => b.miss - a.miss);

  const absErr = flat.absLogErr;
  let in50 = 0, in80 = 0;
  for (let i = 0; i < absErr.length; i++) {
    const others = absErr.filter((_, j) => j !== i).slice().sort((a, b) => a - b);
    if (absErr[i] <= others[Math.floor(0.5 * others.length)]) in50++;
    if (absErr[i] <= others[Math.floor(0.8 * others.length)]) in80++;
  }
  const sortedAbs = absErr.slice().sort((a, b) => a - b);
  const halfW = (q: number) => Math.pow(10, sortedAbs[Math.floor(q * sortedAbs.length)]);

  const fwdDated: Comparable[] = dated.map((c) => ({ ...c, tvl: carryForwardTvl(c.tvl, c.change7d) }));
  const fwdNestedLoo = nestedLoo(fwdDated);
  const fwdNestedWf = walkForward(fwdDated, (t) => tuneSettings(t), k, minN);

  const ablation: Validation["ablation"] = [
    { step: "Size curve only", loo: curveOnlyLoo, wf: stats(curveWf.pooled).median, note: "log cap on log TVL, no family term" },
    { step: "+ Family offsets", loo: stats(nested.pairs).median, wf: stats(nestedWf.pooled).median, note: `median residual per category, shrunk k=${k}, min n=${minN}; nested LOO re-tunes per fold` },
    { step: "+ Forward TVL", loo: stats(fwdNestedLoo.pairs).median, wf: stats(fwdNestedWf.pooled).median, note: "7-day change carried forward; comps priced at today's change" },
    { step: "+ Launch odds", loo: null, wf: null, note: "odds reorder the board, they do not change LOO/WF on traded comps" },
  ];

  const byVil = rows.slice().sort((a, b) => b.valueIfLaunches - a.valueIfLaunches).map((r) => r.slug);
  const rankInImplied = new Map(rows.map((r, i) => [r.slug, i + 1]));
  let d2 = 0;
  byVil.forEach((slug, i) => { const d = (i + 1) - (rankInImplied.get(slug) ?? 0); d2 += d * d; });
  const n = rows.length;
  const spearman = 1 - (6 * d2) / (n * (n * n - 1));
  const top10Overlap = byVil.slice(0, 10).filter((s) => (rankInImplied.get(s) ?? 99) <= 10).length;

  return {
    loo: { nested: stats(nested.pairs), flat: stats(flat.model), flatMedian: stats(flat.flat), flat025: stats(flat.flat025), nestedPicks: nested.picks },
    looFair: stats(fairPairs),
    walkForward: {
      nested: { pooled: stats(nestedWf.pooled), origins: nestedWf.origins },
      flat: stats(flatWf.pooled), flatMedian: stats(wfFlatPairs), curveOnly: stats(curveWf.pooled),
    },
    timeSplit: {
      nested: stats(tsNested), flat: stats(tsFlat), flatMedian: stats(tsFlatMed), flat025: stats(ts025), curveOnly: stats(tsCurve),
      trainN: pre.length, testN: post.length, undatedN: all.length - dated.length, tunedK: tsTuned.k,
    },
    loco: { pooled: stats(locoPairs), perCategory: locoPerCat },
    bands: { p50: in50 / absErr.length, p80: in80 / absErr.length, n: absErr.length, halfWidth50x: halfW(0.5), halfWidth80x: halfW(0.8), halfWidth90x: halfW(0.9) },
    ablation,
    bias: median(flat.signed),
    oddsRanking: { spearman, top10Overlap },
  };
}
