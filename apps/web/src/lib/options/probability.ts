/**
 * Probability helpers: probability of profit (POP) and standard-deviation move bands.
 *
 * The terminal spot is lognormal under the risk-neutral measure (the same assumption BSM prices
 * with), so P(S_T > X) = N(d₂(X)) with d₂ = [ln(S/X) + (r − σ²/2)T] / (σ√T).
 */

import { DAYS_PER_YEAR, MIN_SIGMA, normCdf } from "./blackScholes";
import { activeLegs, entryMap, expiryPnl, minDte, type Leg, type Market } from "./portfolio";

/** Risk-neutral probability that the spot finishes above `level` after t years. */
export function probAbove(spot: number, level: number, t: number, r: number, sigma: number): number {
  if (!(level > 0)) return 1;
  if (!Number.isFinite(level)) return 0;
  if (!(spot > 0)) return 0;
  if (!(t > 0) || !(sigma > MIN_SIGMA)) {
    // No diffusion: the spot grows at r deterministically.
    const fwd = spot * Math.exp(r * Math.max(t, 0));
    return fwd > level ? 1 : 0;
  }
  const volT = sigma * Math.sqrt(t);
  const d2 = (Math.log(spot / level) + (r - 0.5 * sigma * sigma) * t) / volT;
  return normCdf(d2);
}

/** One standard-deviation move in price: Spot × σ × √(DTE / 365). */
export function sdMove(spot: number, sigma: number, dte: number): number {
  if (!(spot > 0) || !(sigma > 0) || !(dte > 0)) return 0;
  return spot * sigma * Math.sqrt(dte / DAYS_PER_YEAR);
}

/** Volatility used for strategy-level probabilities: the lot-weighted mean IV of active legs. */
export function strategyIv(legs: Leg[]): number {
  const act = activeLegs(legs);
  const w = act.reduce((s, l) => s + l.lots, 0);
  return w > 0 ? act.reduce((s, l) => s + l.iv * l.lots, 0) / w : 0;
}

/**
 * Probability of profit at the nearest expiry, in [0, 1]; null with no active legs.
 *
 * Breakevens split (0, ∞) into ranges where expiry P&L keeps one sign. POP is the sum of
 * P(a < S_T < b) = N(d₂(a)) − N(d₂(b)) over the ranges whose P&L is positive.
 */
export function probabilityOfProfit(legs: Leg[], market: Market, breakevens: number[], sigma = strategyIv(legs)): number | null {
  const act = activeLegs(legs);
  if (!act.length) return null;
  const entries = entryMap(act, market);
  const f = (s: number) => expiryPnl(act, market, s, entries);
  const t = minDte(act) / DAYS_PER_YEAR;
  const S = market.spot;
  if (!(t > 0) || !(sigma > MIN_SIGMA)) return f(S * Math.exp(market.r * Math.max(t, 0))) > 0 ? 1 : 0;

  const cuts = [...breakevens].filter((b) => b > 0 && Number.isFinite(b)).sort((a, b) => a - b);
  const edges = [0, ...cuts, Infinity];
  let pop = 0;
  for (let i = 0; i < edges.length - 1; i++) {
    const a = edges[i];
    const b = edges[i + 1];
    const probe = !cuts.length ? S : b === Infinity ? a * 1.25 + S * 0.05 : a === 0 ? b / 2 : (a + b) / 2;
    if (f(probe) > 0) pop += probAbove(S, a, t, market.r, sigma) - probAbove(S, b, t, market.r, sigma);
  }
  return Math.min(Math.max(pop, 0), 1);
}
