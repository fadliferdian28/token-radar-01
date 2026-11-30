// Snapshot types and protocol classification. Every decision derives from
// the sealed snapshot's ten fields; no protocol is named as a special case.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export interface Comparable {
  slug: string;
  name: string;
  category: string;
  tvl: number;
  mcap: number;
  listedAt: string | null;
  change7d: number | null;
}

const MS_PER_DAY = 86_400_000;

export function daysBetween(fromYmd: string, toYmd: string): number {
  const a = Date.parse(`${fromYmd}T00:00:00Z`);
  const b = Date.parse(`${toYmd}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.floor((b - a) / MS_PER_DAY));
}

export function ageDays(p: Protocol, asOf: string): number | null {
  return p.listed_at === null ? null : daysBetween(p.listed_at, asOf);
}

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = xs.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function hasToken(p: Protocol): boolean {
  return p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
}

export function catOf(p: Protocol): string {
  return p.category ?? "Uncategorized";
}

// House rule exclusions (applied identically for eligibility and coverage).
const BARRED_CATEGORIES = new Set([
  "Bridge",
  "Canonical Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
  "CEX",
  "Centralized Exchange",
]);
const EXCHANGE_PREFIXES = [
  "Binance",
  "Coinbase",
  "Bybit",
  "Kraken",
  "Bitget",
  "OKX",
  "Bitfinex",
  "Gemini",
];
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** Why a tokenless protocol is excluded, or null when board-eligible. */
export function exclusionReason(p: Protocol): string | null {
  if (hasToken(p)) return null;
  if (p.category !== null && BARRED_CATEGORIES.has(p.category)) {
    return `Excluded category: ${p.category}`;
  }
  const name = p.name || "";
  if (VERSION_SUFFIX.test(name)) return "Versioned name (a later version)";
  if (WRAPPED_WORD.test(name)) return "Wrapped or staked product";
  for (const ex of EXCHANGE_PREFIXES) {
    if (name.startsWith(ex)) return `Exchange product (${ex})`;
  }
  return null;
}

export function isBoardEligible(p: Protocol): boolean {
  return !hasToken(p) && exclusionReason(p) === null;
}

export const RATIO_CAP = 100;

export function collectComparables(protocols: Protocol[]): {
  list: Comparable[];
  droppedZeroCap: number;
  winsorized: number;
} {
  const list: Comparable[] = [];
  let droppedZeroCap = 0;
  let winsorized = 0;
  for (const p of protocols) {
    if (p.mcap_usd === null) continue;
    if (p.tvl_usd <= 0) continue;
    if (p.mcap_usd <= 0) {
      droppedZeroCap += 1;
      continue;
    }
    let cap = p.mcap_usd;
    if (cap / p.tvl_usd > RATIO_CAP) {
      cap = RATIO_CAP * p.tvl_usd;
      winsorized += 1;
    }
    list.push({
      slug: p.slug,
      name: p.name,
      category: catOf(p),
      tvl: p.tvl_usd,
      mcap: cap,
      listedAt: p.listed_at,
      change7d: p.change_7d,
    });
  }
  return { list, droppedZeroCap, winsorized };
}
