// Pricing curve: OLS log10(mcap) ~ log10(TVL) on dated comparables,
// plus shrunk/capped family (category) offsets. Forward TVL carries 7d change.

import { ageDays, catOf, hasToken, median, type Comparable, type Protocol, type Snapshot } from "./snapshot.ts";
import { BOOTSTRAP_DRAWS, BOOTSTRAP_SEED, mulberry32 } from "./prng.ts";

export interface CurveFit { intercept: number; slope: number; rmse: number; n: number; }
export interface FamilyOffset { shift: number; n: number; }
export interface FittedModel { curve: CurveFit; offsets: Map<string, FamilyOffset>; }
export interface OddsParts { odds: number; catEffect: number; ageEffect: number; ageBucket: string; }

export interface ValuedRow {
  slug: string; name: string; category: string; chains: string[];
  tvl: number; change7d: number | null; ageDays: number | null;
  watchlist: boolean; forwardTvl: number; curveValue: number;
  familyOffset: number; familyN: number; valueIfLaunches: number;
  odds: number; catEffect: number; ageEffect: number; ageBucket: string;
  implied: number; sameNameTrades: boolean; rankLo: number; rankHi: number;
}

export const OFFSET_CAP = 0.5;
export const FORWARD_CAP = 0.2;
export const SHRINK_GRID: Array<{ k: number; minN: number }> = [
  { k: 3, minN: 2 }, { k: 3, minN: 3 },
  { k: 5, minN: 2 }, { k: 5, minN: 3 },
  { k: 10, minN: 2 }, { k: 10, minN: 3 },
  { k: 20, minN: 2 }, { k: 20, minN: 3 },
  { k: 40, minN: 2 }, { k: 40, minN: 3 },
];

export function fitCurve(list: Comparable[]): CurveFit {
  const n = list.length;
  let sx = 0, sy = 0;
  for (const c of list) { sx += Math.log10(c.tvl); sy += Math.log10(c.mcap); }
  const mx = sx / n, my = sy / n;
  let sxx = 0, sxy = 0;
  for (const c of list) {
    const x = Math.log10(c.tvl) - mx;
    sxx += x * x;
    sxy += x * (Math.log10(c.mcap) - my);
  }
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  let sse = 0;
  for (const c of list) {
    const err = Math.log10(c.mcap) - (intercept + slope * Math.log10(c.tvl));
    sse += err * err;
  }
  return { intercept, slope, rmse: Math.sqrt(sse / n), n };
}

export function categoryOffsets(list: Comparable[], curve: CurveFit, k: number, minN: number): Map<string, FamilyOffset> {
  const byCat = new Map<string, number[]>();
  for (const c of list) {
    const resid = Math.log10(c.mcap) - (curve.intercept + curve.slope * Math.log10(c.tvl));
    const arr = byCat.get(c.category);
    if (arr) arr.push(resid); else byCat.set(c.category, [resid]);
  }
  const out = new Map<string, FamilyOffset>();
  for (const [cat, resids] of byCat) {
    const n = resids.length;
    if (n < minN) { out.set(cat, { shift: 0, n }); continue; }
    const raw = median(resids) * (n / (n + k));
    out.set(cat, { shift: Math.max(-OFFSET_CAP, Math.min(OFFSET_CAP, raw)), n });
  }
  return out;
}

export function fitModel(list: Comparable[], k: number, minN: number): FittedModel {
  const curve = fitCurve(list);
  return { curve, offsets: categoryOffsets(list, curve, k, minN) };
}

export function predictValue(model: FittedModel, c: Comparable): number {
  const shift = model.offsets.get(c.category)?.shift ?? 0;
  return Math.pow(10, model.curve.intercept + model.curve.slope * Math.log10(c.tvl) + shift);
}

export function missMultiple(pairs: Array<[number, number]>): number {
  return median(pairs.map(([actual, pred]) => Math.pow(10, Math.abs(Math.log10(pred / actual)))));
}

export function looForSettings(list: Comparable[], k: number, minN: number): number {
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < list.length; i++) {
    const train = list.slice(0, i).concat(list.slice(i + 1));
    pairs.push([list[i].mcap, predictValue(fitModel(train, k, minN), list[i])]);
  }
  return missMultiple(pairs);
}

export function tuneSettings(list: Comparable[]): {
  k: number; minN: number;
  grid: Array<{ k: number; minN: number; loo: number }>;
  curveOnlyLoo: number;
} {
  const grid = SHRINK_GRID.map(({ k, minN }) => ({ k, minN, loo: looForSettings(list, k, minN) }));
  const curveOnlyLoo = looForSettings(list, 0, 1_000_000);
  let best = Infinity;
  for (const g of grid) if (g.loo < best) best = g.loo;
  const near = grid.filter((g) => g.loo <= best * 1.01);
  near.sort((a, b) => b.k - a.k || a.minN - b.minN);
  return { k: near[0].k, minN: near[0].minN, grid, curveOnlyLoo };
}

export function carryForwardTvl(tvl: number, change7d: number | null): number {
  if (change7d === null || !Number.isFinite(change7d)) return tvl;
  const frac = Math.max(-FORWARD_CAP, Math.min(FORWARD_CAP, change7d / 100));
  return tvl * (1 + frac);
}

export function sameNameAsTraded(name: string, tradedNames: string[]): boolean {
  const lower = name.toLowerCase();
  for (const t of tradedNames) if (lower === t || lower.startsWith(t + " ")) return true;
  return false;
}

export function sortByImplied(rows: ValuedRow[]): void {
  rows.sort((a, b) => {
    if (a.implied !== b.implied) return b.implied - a.implied;
    if (a.tvl !== b.tvl) return b.tvl - a.tvl;
    return a.slug.localeCompare(b.slug);
  });
}

export function valueBoard(
  snap: Snapshot, board: Protocol[], model: FittedModel,
  oddsFor: (p: Protocol) => OddsParts,
): ValuedRow[] {
  const watch = new Set(snap.watchlist);
  const tradedNames = snap.protocols.filter(hasToken).map((p) => p.name.toLowerCase());
  const rows: ValuedRow[] = board.map((p) => {
    const cat = catOf(p);
    const fwd = carryForwardTvl(p.tvl_usd, p.change_7d);
    const curveValue = Math.pow(10, model.curve.intercept + model.curve.slope * Math.log10(fwd));
    const fam = model.offsets.get(cat) ?? { shift: 0, n: 0 };
    const valueIfLaunches = curveValue * Math.pow(10, fam.shift);
    const o = oddsFor(p);
    return {
      slug: p.slug, name: p.name, category: cat, chains: p.chains,
      tvl: p.tvl_usd, change7d: p.change_7d, ageDays: ageDays(p, snap.as_of),
      watchlist: watch.has(p.slug), forwardTvl: fwd, curveValue,
      familyOffset: fam.shift, familyN: fam.n, valueIfLaunches,
      odds: o.odds, catEffect: o.catEffect, ageEffect: o.ageEffect, ageBucket: o.ageBucket,
      implied: valueIfLaunches * o.odds,
      sameNameTrades: sameNameAsTraded(p.name, tradedNames),
      rankLo: 0, rankHi: 0,
    };
  });
  sortByImplied(rows);
  return rows;
}

export function bootstrapRanks(
  snap: Snapshot, board: Protocol[], comps: Comparable[],
  k: number, minN: number, oddsFor: (p: Protocol) => OddsParts, rows: ValuedRow[],
): { slopeMean: number; slopeSd: number; slopeP5: number; slopeP95: number; draws: number } {
  const rand = mulberry32(BOOTSTRAP_SEED);
  const rankMap = new Map<string, number[]>();
  for (const r of rows) rankMap.set(r.slug, []);
  const slopes: number[] = [];
  for (let d = 0; d < BOOTSTRAP_DRAWS; d++) {
    const sample: Comparable[] = [];
    for (let i = 0; i < comps.length; i++) sample.push(comps[Math.floor(rand() * comps.length)]);
    const m = fitModel(sample, k, minN);
    slopes.push(m.curve.slope);
    const repriced = valueBoard(snap, board, m, oddsFor);
    repriced.forEach((r, i) => rankMap.get(r.slug)!.push(i + 1));
  }
  for (const r of rows) {
    const arr = (rankMap.get(r.slug) ?? []).slice().sort((a, b) => a - b);
    r.rankLo = arr[Math.floor(0.1 * arr.length)] ?? 0;
    r.rankHi = arr[Math.floor(0.9 * arr.length)] ?? 0;
  }
  const mean = slopes.reduce((a, b) => a + b, 0) / slopes.length;
  const variance = slopes.reduce((a, b) => a + (b - mean) * (b - mean), 0) / slopes.length;
  const sorted = slopes.slice().sort((a, b) => a - b);
  return {
    slopeMean: mean, slopeSd: Math.sqrt(variance),
    slopeP5: sorted[Math.floor(0.05 * sorted.length)],
    slopeP95: sorted[Math.floor(0.95 * sorted.length)],
    draws: BOOTSTRAP_DRAWS,
  };
}

export function nearestComparables(row: ValuedRow, comps: Comparable[], n: number): Comparable[] {
  return comps
    .map((c) => ({ c, d: Math.abs(Math.log10(c.tvl / row.tvl)) + (c.category === row.category ? 0 : 1) }))
    .sort((a, b) => a.d - b.d || a.c.slug.localeCompare(b.c.slug))
    .slice(0, n)
    .map((x) => x.c);
}
