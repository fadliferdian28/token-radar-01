// Launch odds via ridge logistic regression: logit(odds) = intercept + category + age-band.
// Fitted jointly on all protocols with has-token as label. Cross-fitted (5 folds)
// for calibration scoring. Lambda selected by cross-fitted Brier.

import { ageDays, catOf, hasToken, median, type Protocol } from "./snapshot.ts";

export const ODDS_LOW = 0.05;
export const ODDS_HIGH = 0.9;
export const LAMBDA_GRID = [1, 2, 3, 5, 10];
export const FOLDS = 5;
const IRLS_TOL = 1e-7;
const IRLS_MAX = 30;

export const AGE_BANDS = ["<1y", "1-2y", "2-3y", "3y+"] as const;
export type AgeBand = typeof AGE_BANDS[number] | "unknown";

export function ageBand(p: Protocol, asOf: string): AgeBand {
  const age = ageDays(p, asOf);
  if (age === null) return "unknown";
  if (age < 365) return "<1y";
  if (age < 730) return "1-2y";
  if (age < 1095) return "2-3y";
  return "3y+";
}

export interface LogitModel {
  intercept: number;
  catEffects: Map<string, number>;
  ageEffects: Map<string, number>;
  lambda: number;
  bandCounts: Map<string, { launched: number; total: number }>;
  catCounts: Map<string, { launched: number; total: number }>;
  globalLaunched: number;
  globalTotal: number;
  typicalWaitDays: number;
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

function solveLinear(aIn: number[][], bIn: number[]): number[] {
  const n = bIn.length;
  const m = aIn.map((row, i) => row.slice().concat(bIn[i]));
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    }
    const tmp = m[col]; m[col] = m[pivot]; m[pivot] = tmp;
    const diag = m[col][col];
    if (Math.abs(diag) < 1e-12) continue;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r][col] / diag;
      if (f === 0) continue;
      for (let c = col; c <= n; c++) m[r][c] -= f * m[col][c];
    }
  }
  return m.map((row, i) => Math.abs(row[i]) < 1e-12 ? 0 : row[n] / row[i]);
}

export function fitLogit(protocols: Protocol[], lambda: number, asOf: string): LogitModel {
  const cats = [...new Set(protocols.map(catOf))].sort();
  const catIdx = new Map(cats.map((c, i) => [c, 1 + i]));
  const ageIdx = new Map(AGE_BANDS.map((b, i) => [b, 1 + cats.length + i]));
  const dim = 1 + cats.length + AGE_BANDS.length;

  const rows: number[][] = protocols.map((p) => {
    const idx = [0, catIdx.get(catOf(p))!];
    const b = ageBand(p, asOf);
    if (b !== "unknown") idx.push(ageIdx.get(b)!);
    return idx;
  });
  const y = protocols.map((p) => (hasToken(p) ? 1 : 0));
  const positives = y.reduce((a, b) => a + b, 0);

  let beta = new Array<number>(dim).fill(0);
  beta[0] = Math.log((positives + 0.5) / (y.length - positives + 0.5));

  for (let round = 0; round < IRLS_MAX; round++) {
    const xtwx: number[][] = Array.from({ length: dim }, () => new Array<number>(dim).fill(0));
    const xtwz = new Array<number>(dim).fill(0);
    let maxStep = 0;
    for (let i = 0; i < rows.length; i++) {
      let z = 0;
      for (const j of rows[i]) z += beta[j];
      const pHat = sigmoid(z);
      const w = Math.max(pHat * (1 - pHat), 1e-6);
      const zAdj = z + (y[i] - pHat) / w;
      for (const r of rows[i]) {
        xtwz[r] += w * zAdj;
        for (const c of rows[i]) xtwx[r][c] += w;
      }
    }
    for (let j = 1; j < dim; j++) xtwx[j][j] += lambda;
    const next = solveLinear(xtwx, xtwz);
    for (let j = 0; j < dim; j++) {
      const d = Math.abs(next[j] - beta[j]);
      if (d > maxStep) maxStep = d;
    }
    beta = next;
    if (maxStep < IRLS_TOL) break;
  }

  const catEffects = new Map<string, number>();
  for (const c of cats) catEffects.set(c, beta[catIdx.get(c)!]);
  const ageEffects = new Map<string, number>();
  for (const b of AGE_BANDS) ageEffects.set(b, beta[ageIdx.get(b)!]);

  const bandCounts = new Map<string, { launched: number; total: number }>();
  const catCounts = new Map<string, { launched: number; total: number }>();
  for (const p of protocols) {
    const b = ageBand(p, asOf);
    const bc = bandCounts.get(b) ?? { launched: 0, total: 0 };
    bc.total++; if (hasToken(p)) bc.launched++; bandCounts.set(b, bc);
    const c = catOf(p);
    const cc = catCounts.get(c) ?? { launched: 0, total: 0 };
    cc.total++; if (hasToken(p)) cc.launched++; catCounts.set(c, cc);
  }
  const tradedAges = protocols
    .filter((p) => hasToken(p) && p.listed_at !== null)
    .map((p) => ageDays(p, asOf) as number);

  return {
    intercept: beta[0], catEffects, ageEffects, lambda,
    bandCounts, catCounts,
    globalLaunched: positives, globalTotal: protocols.length,
    typicalWaitDays: Math.round(median(tradedAges)),
  };
}

export function oddsOf(model: LogitModel, p: Protocol, asOf: string): {
  odds: number; catEffect: number; ageEffect: number; ageBucket: string;
} {
  const band = ageBand(p, asOf);
  const catEffect = model.catEffects.get(catOf(p)) ?? 0;
  const ageEffect = band === "unknown" ? 0 : (model.ageEffects.get(band) ?? 0);
  const z = model.intercept + catEffect + ageEffect;
  return { odds: Math.max(ODDS_LOW, Math.min(ODDS_HIGH, sigmoid(z))), catEffect, ageEffect, ageBucket: band };
}

// ---- Calibration ----

export interface CalibBin { bin: number; n: number; pred: number; obs: number; }
export interface OddsScores { brier: number; logloss: number; auc: number; ece: number; }
export interface OddsCalibration extends OddsScores {
  curve: CalibBin[];
  lambdaGrid: Array<{ lambda: number; brier: number }>;
  lambdaPicked: number;
  baselines: Array<{ name: string } & OddsScores>;
  folds: number;
  n: number;
}

function scorePreds(preds: number[], labels: number[]): OddsScores & { curve: CalibBin[] } {
  const n = preds.length;
  let brier = 0, logloss = 0;
  for (let i = 0; i < n; i++) {
    brier += (preds[i] - labels[i]) ** 2;
    const q = Math.max(1e-9, Math.min(1 - 1e-9, preds[i]));
    logloss += labels[i] ? Math.log(q) : Math.log(1 - q);
  }
  brier /= n; logloss = -logloss / n;

  const pos: number[] = [], neg: number[] = [];
  preds.forEach((pr, i) => (labels[i] ? pos : neg).push(pr));
  let wins = 0, ties = 0;
  for (const a of pos) for (const b of neg) { if (a > b) wins++; else if (a === b) ties++; }
  const auc = pos.length && neg.length ? (wins + 0.5 * ties) / (pos.length * neg.length) : 0.5;

  const order = preds.map((_, i) => i).sort((a, b) => preds[a] - preds[b]);
  const curve: CalibBin[] = [];
  let ece = 0;
  for (let b = 0; b < 10; b++) {
    const lo = Math.floor((b * n) / 10);
    const hi = Math.floor(((b + 1) * n) / 10);
    const chunk = order.slice(lo, hi);
    if (chunk.length === 0) continue;
    let sp = 0, so = 0;
    for (const i of chunk) { sp += preds[i]; so += labels[i]; }
    const pred = sp / chunk.length, obs = so / chunk.length;
    curve.push({ bin: b + 1, n: chunk.length, pred, obs });
    ece += (chunk.length / n) * Math.abs(obs - pred);
  }
  return { brier, logloss, auc, ece, curve };
}

function crossFit<T>(
  ordered: Protocol[],
  fit: (train: Protocol[]) => T,
  predict: (model: T, p: Protocol) => number,
): number[] {
  const preds = new Array<number>(ordered.length).fill(0);
  for (let f = 0; f < FOLDS; f++) {
    const train = ordered.filter((_, i) => i % FOLDS !== f);
    const model = fit(train);
    ordered.forEach((p, i) => { if (i % FOLDS === f) preds[i] = predict(model, p); });
  }
  return preds;
}

// v3 multiplicative baseline for comparison
interface MultModel { globalRate: number; catRate: Map<string, number>; bandFactor: Map<string, number>; datedRate: number; }
function fitMult(train: Protocol[], asOf: string): MultModel {
  const globalRate = train.filter(hasToken).length / train.length;
  const cats = new Map<string, { l: number; t: number }>();
  for (const p of train) {
    const c = catOf(p); const s = cats.get(c) ?? { l: 0, t: 0 };
    s.t++; if (hasToken(p)) s.l++; cats.set(c, s);
  }
  const catRate = new Map<string, number>();
  for (const [c, s] of cats) catRate.set(c, (s.l + 10 * globalRate) / (s.t + 10));
  const dated = train.filter((p) => p.listed_at !== null);
  const datedRate = dated.length ? dated.filter(hasToken).length / dated.length : globalRate;
  const bandFactor = new Map<string, number>();
  for (const b of AGE_BANDS) {
    const mem = dated.filter((p) => ageBand(p, asOf) === b);
    const rate = mem.length ? mem.filter(hasToken).length / mem.length : datedRate;
    bandFactor.set(b, rate / (datedRate || 1e-9));
  }
  return { globalRate, catRate, bandFactor, datedRate };
}
const predMult = (asOf: string) => (m: MultModel, p: Protocol): number => {
  const cat = m.catRate.get(catOf(p)) ?? m.globalRate;
  const factor = m.bandFactor.get(ageBand(p, asOf)) ?? 1;
  return Math.max(ODDS_LOW, Math.min(ODDS_HIGH, cat * factor));
};

export function calibrateOdds(protocols: Protocol[], asOf: string): { calibration: OddsCalibration; finalModel: LogitModel } {
  const ordered = protocols.slice().sort((a, b) => a.slug.localeCompare(b.slug));
  const labels = ordered.map((p) => (hasToken(p) ? 1 : 0));

  const lambdaGrid = LAMBDA_GRID.map((lambda) => {
    const preds = crossFit(ordered, (t) => fitLogit(t, lambda, asOf), (m, p) => oddsOf(m, p, asOf).odds);
    const brier = preds.reduce((s, pr, i) => s + (pr - labels[i]) ** 2, 0) / preds.length;
    return { lambda, brier };
  });
  const bestBrier = Math.min(...lambdaGrid.map((g) => g.brier));
  const near = lambdaGrid.filter((g) => g.brier <= bestBrier + 0.0005).sort((a, b) => b.lambda - a.lambda);
  const lambdaPicked = near[0].lambda;

  const logitPreds = crossFit(ordered, (t) => fitLogit(t, lambdaPicked, asOf), (m, p) => oddsOf(m, p, asOf).odds);
  const scored = scorePreds(logitPreds, labels);

  const baselines: Array<{ name: string } & OddsScores> = [];
  const addBaseline = (name: string, fit: (t: Protocol[]) => MultModel, predict: (m: MultModel, p: Protocol) => number) => {
    const preds = crossFit(ordered, fit, predict);
    const s = scorePreds(preds, labels);
    baselines.push({ name, brier: s.brier, logloss: s.logloss, auc: s.auc, ece: s.ece });
  };
  addBaseline("Multiplicative (category rate x age factor)", (t) => fitMult(t, asOf), predMult(asOf));
  addBaseline("Category rate only", (t) => fitMult(t, asOf), (m, p) => Math.max(ODDS_LOW, Math.min(ODDS_HIGH, m.catRate.get(catOf(p)) ?? m.globalRate)));
  addBaseline("Age band only", (t) => fitMult(t, asOf), (m, p) => Math.max(ODDS_LOW, Math.min(ODDS_HIGH, (m.bandFactor.get(ageBand(p, asOf)) ?? 1) * m.datedRate)));
  const globalRate = labels.reduce((a, b) => a + b, 0) / labels.length;
  const g = scorePreds(ordered.map(() => globalRate), labels);
  baselines.push({ name: "Global rate only (constant)", brier: g.brier, logloss: g.logloss, auc: g.auc, ece: g.ece });

  return {
    calibration: { ...scored, lambdaGrid, lambdaPicked, baselines, folds: FOLDS, n: ordered.length },
    finalModel: fitLogit(protocols, lambdaPicked, asOf),
  };
}
