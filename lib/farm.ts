// Farm economics: 12-week plan, 5 tx, T-bill opportunity cost, sqrt exit slippage.
// Outcomes: FARM net > $5, MARGINAL $0-5, SKIP <= $0.

import type { ValuedRow } from "./curve.ts";

export const DEPOSIT_CHOICES = [100, 1000, 5000, 10000];
export const STANDARD_DEPOSIT = 1000;
export const SHARE_CHOICES = [0.035, 0.07, 0.14];
export const STANDARD_SHARE = 0.07;
export const HORIZON_WEEKS = 12;
export const HORIZON_DAYS = 84;
export const HOURS_PER_PLAN = 8.5;
export const SLICE_MAX = 0.001;
export const TBILL_YIELD = 0.0432;
export const FARM_THRESHOLD = 5;
export const LAUNCH_FLOAT = 0.15;
export const TURNOVER_DAILY = 0.05;
export const SLIPPAGE_K = 0.1;
export const TX_COUNT = 5;

export const TX_COST_USD: Record<string, number> = {
  Ethereum: 10, Binance: 0.12, "BNB Chain": 0.12, Base: 0.05, Arbitrum: 0.08,
  Optimism: 0.08, Polygon: 0.03, Ink: 0.05, Solana: 0.003, Tron: 0.3,
  Bittensor: 1.0, Sui: 0.01, "Hyperliquid L1": 0.01, Monad: 0.01,
  Stellar: 0.001, Flare: 0.02, Arc: 0.05, Provenance: 0.01,
};
export const TX_COST_DEFAULT = 2;

export type Outcome = "FARM" | "MARGINAL" | "SKIP";
export interface PlanEconomics {
  deposit: number; share: number; slice: number; expected: number;
  fees: number; forgone: number; exitCost: number; net: number;
  perHour: number; verdict: Outcome;
}

export function primaryChain(row: ValuedRow): string { return row.chains[0] ?? "Ethereum"; }
export function txCost(chain: string): number { return TX_COST_USD[chain] ?? TX_COST_DEFAULT; }

export function evaluatePlan(row: ValuedRow, deposit: number, share: number): PlanEconomics {
  const slice = Math.min(deposit / row.tvl, SLICE_MAX);
  const expected = row.implied * share * slice;
  const fees = TX_COUNT * txCost(primaryChain(row));
  const forgone = deposit * TBILL_YIELD * (HORIZON_DAYS / 365);
  const dailyVolume = LAUNCH_FLOAT * row.implied * TURNOVER_DAILY;
  const slip = dailyVolume > 0 ? SLIPPAGE_K * Math.sqrt(Math.max(0, expected) / dailyVolume) : 0;
  const exitCost = Math.min(expected, expected * slip);
  const net = expected - fees - forgone - exitCost;
  const verdict: Outcome = net > FARM_THRESHOLD ? "FARM" : net > 0 ? "MARGINAL" : "SKIP";
  return { deposit, share, slice, expected, fees, forgone, exitCost, net, perHour: net / HOURS_PER_PLAN, verdict };
}

export function findBreakEven(row: ValuedRow, share: number): number | null {
  const netAt = (c: number) => evaluatePlan(row, c, share).net;
  let peakNet = -Infinity, peakAt = 1;
  for (let c = 1; c <= 1e8; c *= 1.5) {
    const v = netAt(c);
    if (v > peakNet) { peakNet = v; peakAt = c; }
  }
  if (peakNet <= 0) return null;
  let lo = 1, hi = peakAt;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (netAt(mid) >= 0) hi = mid; else lo = mid;
  }
  return Math.ceil(hi);
}

export function countOutcomes(rows: ValuedRow[], deposit: number, share: number): { FARM: number; MARGINAL: number; SKIP: number } {
  const out = { FARM: 0, MARGINAL: 0, SKIP: 0 };
  for (const r of rows) out[evaluatePlan(r, deposit, share).verdict]++;
  return out;
}

const CATEGORY_ACTIONS: Record<string, string> = {
  "Risk Curators": "deposit into the curator's vault and hold the vault share; the curator routes the capital for you",
  Dexs: "add liquidity to the protocol's busiest stable pool and keep the position in range",
  "Onchain Capital Allocator": "deposit into the allocator's on-chain strategy and hold the share it issues",
  RWA: "enter the protocol's tokenized real-world-asset offer and hold it until the next redemption window",
  Lending: "lend an asset into the money market and leave the supply position open",
  Yield: "enter the protocol's largest yield vault and hold the vault share while it compounds",
  Derivatives: "take a small hedged position on the derivatives venue, sized so an adverse move cannot liquidate it",
  "Yield Aggregator": "enter the aggregator's auto-compounding vault and hold the share while it rotates across strategies",
  "Basis Trading": "enter the basis-strategy vault and hold the share through at least one full funding cycle",
  Chain: "use the chain's flagship application with a small deposit and hold whatever position it creates",
  "Staking Pool": "stake through the pool and hold the staking receipt it returns",
  "Liquidity Manager": "enter the managed-liquidity vault and hold the share; the manager rebalances the range for you",
  "Leveraged Farming": "open a small leveraged farming position at the lowest leverage available; liquidation is real, keep it small",
  Restaking: "restake through the protocol and hold the restaking receipt; the stake secures the services it points to",
  "Anchor BTC": "deposit BTC-linked collateral through the protocol and hold the receipt it returns",
  "Decentralized BTC": "deposit through the protocol's BTC product and hold the receipt token it issues",
  CeDeFi: "deposit through the protocol's custodial yield product and hold the receipt; yield rests on the custodian's book",
  "Dual-Token Stablecoin": "hold the protocol's stable asset and, where offered, stake it in the stability pool",
  Farm: "deposit into the protocol's farm and keep the position staked while rewards accrue",
  "Prediction Market": "take a small position on a long-dated market and hold it until it resolves",
  "Stablecoin Wrapper": "wrap into the protocol's stable asset and hold the wrapped position",
  "Uncollateralized Lending": "supply to the uncollateralized lending pool and keep the supply open for the whole plan",
  "Interest Rate Derivatives": "take a small position on the rates market and hold it through at least one full rate period",
  "Cross Chain Bridge": "bridge a small amount across and back, keeping both receipts; never leave funds mid-bridge",
  "CDP Manager": "deposit collateral through the CDP manager and keep the managed position open through at least one cycle",
  CDP: "lock collateral in the protocol's vault and mint its stable asset against it, staying well clear of liquidation ratio",
  "OTC Marketplace": "complete a small trade on the marketplace and keep the receipt; do one more halfway through the plan",
  Insurance: "commit cover capital to the insurance pool and hold the position through the cover period",
  Payments: "send a small payment through the protocol and keep the receipt; use it once more mid-plan",
  "Governance Incentives": "lock or delegate through the protocol's governance program and keep the position locked for the plan",
  "Crypto Card Issuer": "use the protocol's card for ordinary spending and keep the account in good standing",
  Indexes: "buy the protocol's index product and hold it; the basket rebalances on its own schedule",
  "Collateral Markets": "deposit collateral into the protocol's market and keep the position open for the plan",
};

const STEP_RISKS: Record<string, string> = {
  "Risk Curators": "Curator risk: the vault follows the curator's choices, and a bad strategy can lose principal",
  Dexs: "Impermanent loss: a big move in the pool's price ratio can leave a withdrawal worth less than holding the assets",
  "Onchain Capital Allocator": "Allocator risk: the capital follows the protocol's on-chain strategy, and a poor strategy can lose it",
  RWA: "Custody risk: the real-world asset sits with a custodian, and redemption depends on them",
  Lending: "Liquidation risk: borrowing against collateral can liquidate it on a price move; supplying alone avoids that",
  Yield: "Contract risk: the vault's code holds the deposit, and a bug or exploit can lose it",
  Derivatives: "Liquidation risk: leveraged positions can be liquidated by a sharp move, so keep leverage low",
  "Yield Aggregator": "Strategy risk: the aggregator's vaults depend on the protocols they route into",
  "Basis Trading": "Basis risk: the strategy earns the funding spread, which can turn negative",
  Chain: "Contract risk: the chain's applications hold whatever funds are deposited in them",
  "Staking Pool": "Depeg risk: in a stressed market the staking receipt can slip below its peg",
  "Liquidity Manager": "Manager risk: the vault's rebalancing can trail a static range in a choppy market",
  "Leveraged Farming": "Liquidation risk: a leveraged position can be wiped out by a sharp move",
  Restaking: "Slashing risk: the restaked stake can be slashed if the service it secures misbehaves",
  "Anchor BTC": "Peg risk: the BTC receipt can trade below its backing in a stressed market",
  "Decentralized BTC": "Custody and peg risk: the BTC wrapper depends on its mint-and-burn mechanism holding",
  CeDeFi: "Custody risk: the yield depends on a custodian's off-chain book",
  "Dual-Token Stablecoin": "Depeg risk: the stable asset can lose its peg under stress",
  Farm: "Contract and reward risk: farm rewards can dry up and the contract can fail",
  "Prediction Market": "Resolution risk: the market resolves by its stated rules, which can be disputed",
  "Stablecoin Wrapper": "Depeg risk: the wrapped stable asset can slip from its peg",
  "Uncollateralized Lending": "Credit risk: borrowers are not fully collateralized, so a default can lose principal",
  "Interest Rate Derivatives": "Rate risk: the position loses if rates move the wrong way",
  "Cross Chain Bridge": "Bridge risk: a bridge exploit can lose funds in transit",
  "CDP Manager": "Liquidation risk: the managed position can be liquidated if collateral falls",
  CDP: "Liquidation risk: the vault can be liquidated if collateral falls below the required ratio",
  "OTC Marketplace": "Counterparty risk: an OTC trade depends on the counterparty settling",
  Insurance: "Underwriting risk: cover capital pays out when a covered event happens",
  Payments: "Operational risk: payment rails can fail or be censored",
  "Governance Incentives": "Lock-up risk: locked governance positions cannot be exited early",
  "Crypto Card Issuer": "Custody risk: card balances sit with the issuer",
  Indexes: "Market risk: the index falls with its constituents",
  "Collateral Markets": "Liquidation risk: collateral can be liquidated on a price move",
};

function actionFor(cat: string): string {
  return CATEGORY_ACTIONS[cat] ?? "use the protocol's main product with a small deposit and keep the position open through the plan window";
}
function riskFor(cat: string): string {
  return STEP_RISKS[cat] ?? "Contract and market risk: the position can lose value or be exploited";
}

export function buildFarmPlan(row: ValuedRow, deposit: number, share: number): string[] {
  const e = evaluatePlan(row, deposit, share);
  const chain = primaryChain(row);
  const action = actionFor(row.category);
  const risk = riskFor(row.category);
  const dep = Math.round(deposit).toLocaleString("en-US");
  const sharePct = (share * 100).toFixed(1).replace(/\.0$/, "");
  const ev = e.expected.toFixed(2);
  const fee = e.fees.toFixed(2);
  const forg = e.forgone.toFixed(2);
  const exit = e.exitCost.toFixed(2);
  const net = e.net.toFixed(2);
  const netWord = e.net >= 0 ? `+$${net}` : `-$${Math.abs(e.net).toFixed(2)}`;
  const breakEven = findBreakEven(row, share);
  const beLine = breakEven === null
    ? `No deposit up to $100M breaks even at a ${sharePct}% drop share (forgone yield outgrows the capped slice).`
    : `Break-even deposit at ${sharePct}% share: $${breakEven.toLocaleString("en-US")}.`;
  const planTag = `COST: ~$${fee} gas on ${chain} over 5 tx. TIME: ${HOURS_PER_PLAN} hours across ${HORIZON_WEEKS} weeks.`;

  return [
    `Day 1: set up a wallet on ${chain} and fund it with $${dep} plus gas. ${planTag}`,
    `Day 1: ${action}. Cost: gas included above. Time: ~1 hour for the first position.`,
    `Days 2-28: keep the position open and check it twice a week for health, rewards, and contract notices. Cost: no extra gas. Time: ~10 minutes per check.`,
    `Days 29-56: add one small follow-on action in the same protocol (a second deposit, a stake, or a governance vote) to deepen on-chain history. Cost: ~1 tx gas. Time: ~20 minutes.`,
    `Days 57-83: hold through the final month; do not chase extra yield elsewhere. ${risk}. Cost: $0. Time: ~10 minutes per weekly check.`,
    `Day 84: if a token or points program is live, follow the official claim flow and record the claim tx hash. If nothing is live, exit the position and log the result. Cost: ~1 tx gas. Time: ~30 minutes.`,
    `Exit and accounting: expected drop $${ev} on a $${dep} deposit at ${sharePct}% share, minus $${fee} fees, $${forg} forgone T-bill yield, $${exit} exit slippage = ${netWord} net. ${beLine} Cost: $${fee} fees plus $${exit} exit slippage. Time: ~30 minutes to exit and log.`,
    `Review rule: re-run this plan when TVL moves 20% or more, when the protocol announces a token, or at day 84 — whichever comes first. ${planTag}`,
  ];
}
