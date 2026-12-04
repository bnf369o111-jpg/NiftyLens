/**
 * Client-side margin estimate for Indian index / stock options. An approximation of the
 * NSE SPAN + exposure margin, not the exchange's calculation: brokers' figures will differ.
 *
 * - Long-only strategies: the premium paid (no margin is blocked beyond it).
 * - Short legs covered by long legs of the same type (spreads, condors, butterflies): the
 *   strategy's maximum loss, which is what defined-risk hedging reduces margin towards.
 * - Naked short legs (short lots not covered by long lots of the same type): a flat percentage of
 *   contract value (default 12% ≈ SPAN ~10% + exposure ~2% for index options). When both sides
 *   are short (straddles, strangles) SPAN only charges the heavier side in full; we add 25% of the
 *   lighter side for the extra scenario risk.
 * - A bounded max loss caps the estimate (no broker blocks more than the most you can lose).
 */

import { activeLegs, direction, type Leg, type Market, type StrategySummary } from "./portfolio";

export const DEFAULT_NAKED_MARGIN_RATE = 0.12;
const LIGHTER_SIDE_SHARE = 0.25;

export interface MarginEstimate {
  margin: number;
  /** How it was estimated: drives the explanatory tooltip. */
  basis: "none" | "premium" | "max_loss" | "naked";
  /** Max profit / margin × 100. null when profit is unlimited or margin is zero. */
  maxRoiPct: number | null;
}

export function estimateMargin(legs: Leg[], market: Market, summary: StrategySummary, nakedRate = DEFAULT_NAKED_MARGIN_RATE): MarginEstimate {
  const act = activeLegs(legs);
  if (!act.length) return { margin: 0, basis: "none", maxRoiPct: null };

  const roi = (m: number) => (summary.maxProfitUnlimited || summary.maxProfit == null || !(m > 0) ? null : (summary.maxProfit / m) * 100);
  const debit = Math.max(summary.netPremium, 0);

  if (!act.some((l) => l.action === "SELL")) return { margin: debit, basis: "premium", maxRoiPct: roi(debit) };

  // Net short lots per option type that no long lot of the same type covers.
  const naked = (type: Leg["type"]) => Math.max(-act.filter((l) => l.type === type).reduce((s, l) => s + direction(l.action) * l.lots, 0), 0);
  const side = (type: Leg["type"]) => naked(type) * market.multiplier * market.spot * nakedRate;
  const callSide = side("CALL");
  const putSide = side("PUT");
  const nakedMargin = Math.max(callSide, putSide) + LIGHTER_SIDE_SHARE * Math.min(callSide, putSide);
  const boundedLoss = summary.maxLossUnlimited || summary.maxLoss == null ? null : Math.max(-summary.maxLoss, 0);

  if (nakedMargin <= 0) {
    // Fully hedged by type: defined risk.
    const m = Math.max(boundedLoss ?? 0, debit);
    return { margin: m, basis: "max_loss", maxRoiPct: roi(m) };
  }
  const m = (boundedLoss != null ? Math.min(nakedMargin, Math.max(boundedLoss, debit)) : nakedMargin) + (boundedLoss == null ? debit : 0);
  return { margin: m, basis: "naked", maxRoiPct: roi(m) };
}
