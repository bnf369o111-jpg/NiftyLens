/**
 * Multi-leg portfolio maths on top of the BSM engine: P&L curves, net Greeks, breakevens,
 * max profit / loss, scenario grids and preset strategies.
 *
 * Pure functions, no framework code. All money values are for the whole position:
 * per-unit amount × lots × contract multiplier (lot size), signed by direction.
 */

import { bsm, DAYS_PER_YEAR, intrinsic, type OptionType } from "./blackScholes";

export type Action = "BUY" | "SELL";

export interface Leg {
  id: string;
  /** Disabled legs are kept in the editor but ignored everywhere. */
  enabled: boolean;
  action: Action;
  type: OptionType;
  strike: number;
  /** Quantity in lots (contracts). */
  lots: number;
  /** Days to expiry from today. */
  dte: number;
  /** Entry implied volatility as a decimal (0.14 = 14%). */
  iv: number;
  /** Per-unit entry premium override. null = the BSM price at entry (spot, DTE, IV, rate). */
  premium: number | null;
}

export interface Market {
  /** Initial spot price: entry premiums are priced here. */
  spot: number;
  /** Risk-free rate as a decimal. */
  r: number;
  /** Contract multiplier / lot size (units per lot). */
  multiplier: number;
}

export interface Scenario {
  /** Simulated spot price. */
  spot: number;
  /** Calendar days elapsed since entry. */
  daysElapsed: number;
  /** Relative IV shift applied to every leg: −0.15 = a 15% IV crush (20% IV becomes 17%). */
  ivShift: number;
}

export interface Greeks {
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  rho: number;
}

export const ZERO_GREEKS: Greeks = { delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 };

export const direction = (a: Action): 1 | -1 => (a === "BUY" ? 1 : -1);
export const activeLegs = (legs: Leg[]) => legs.filter((l) => l.enabled && l.lots > 0);

/** Days to the nearest expiry among active legs (0 with no legs). */
export function minDte(legs: Leg[]): number {
  const act = activeLegs(legs);
  return act.length ? Math.min(...act.map((l) => Math.max(l.dte, 0))) : 0;
}

/** Per-unit BSM price of a leg at entry (initial spot, full DTE, entry IV). */
export function theoreticalEntry(leg: Leg, market: Market): number {
  return bsm({ spot: market.spot, strike: leg.strike, t: Math.max(leg.dte, 0) / DAYS_PER_YEAR, r: market.r, sigma: leg.iv, type: leg.type }).price;
}

/** Per-unit premium the leg was opened at: the manual override, else the BSM price. */
export function entryPremium(leg: Leg, market: Market): number {
  return leg.premium != null && Number.isFinite(leg.premium) && leg.premium >= 0 ? leg.premium : theoreticalEntry(leg, market);
}

/** Signed units of a leg: +lots × multiplier for BUY, − for SELL. */
export const legUnits = (leg: Leg, market: Market) => direction(leg.action) * leg.lots * market.multiplier;

export interface LegValuation extends Greeks {
  /** Per-unit theoretical value under the scenario. */
  value: number;
  /** Position P&L of this leg in currency. */
  pnl: number;
}

/** Value one leg under a scenario. Greeks are position Greeks (signed and scaled by units). */
export function valueLeg(leg: Leg, market: Market, sc: Scenario, entry = entryPremium(leg, market)): LegValuation {
  const t = Math.max(leg.dte - sc.daysElapsed, 0) / DAYS_PER_YEAR;
  const sigma = Math.max(leg.iv * (1 + sc.ivShift), 0);
  const o = bsm({ spot: sc.spot, strike: leg.strike, t, r: market.r, sigma, type: leg.type });
  const u = legUnits(leg, market);
  return {
    value: o.price,
    pnl: u * (o.price - entry),
    delta: u * o.delta,
    gamma: u * o.gamma,
    theta: u * o.theta,
    vega: u * o.vega,
    rho: u * o.rho,
  };
}

export interface PortfolioValuation extends Greeks {
  pnl: number;
}

/** Sum P&L and net Greeks across active legs. `entries` lets hot loops skip re-pricing entries. */
export function valuePortfolio(legs: Leg[], market: Market, sc: Scenario, entries?: Map<string, number>): PortfolioValuation {
  const out: PortfolioValuation = { pnl: 0, ...ZERO_GREEKS };
  for (const leg of activeLegs(legs)) {
    const v = valueLeg(leg, market, sc, entries?.get(leg.id) ?? entryPremium(leg, market));
    out.pnl += v.pnl;
    out.delta += v.delta;
    out.gamma += v.gamma;
    out.theta += v.theta;
    out.vega += v.vega;
    out.rho += v.rho;
  }
  return out;
}

export function entryMap(legs: Leg[], market: Market): Map<string, number> {
  return new Map(activeLegs(legs).map((l) => [l.id, entryPremium(l, market)]));
}

/**
 * Expiration P&L at a spot price: evaluated at the nearest expiry. Legs expiring then are worth
 * intrinsic value; longer-dated legs (calendars) keep their BSM value at entry IV.
 */
export function expiryPnl(legs: Leg[], market: Market, spot: number, entries?: Map<string, number>): number {
  const horizon = minDte(legs);
  let pnl = 0;
  for (const leg of activeLegs(legs)) {
    const entry = entries?.get(leg.id) ?? entryPremium(leg, market);
    const remaining = Math.max(leg.dte - horizon, 0);
    const value =
      remaining <= 0
        ? intrinsic(leg.type, spot, leg.strike)
        : bsm({ spot, strike: leg.strike, t: remaining / DAYS_PER_YEAR, r: market.r, sigma: leg.iv, type: leg.type }).price;
    pnl += legUnits(leg, market) * (value - entry);
  }
  return pnl;
}

/** Net premium paid in currency: positive = net debit, negative = net credit. */
export function netPremium(legs: Leg[], market: Market): number {
  return activeLegs(legs).reduce((s, l) => s + legUnits(l, market) * entryPremium(l, market), 0);
}

export interface StrategySummary {
  /** Positive = debit paid, negative = credit received. */
  netPremium: number;
  /** null when unlimited. */
  maxProfit: number | null;
  /** Most negative expiry P&L (≤ 0 means a loss); null when unlimited. */
  maxLoss: number | null;
  maxProfitUnlimited: boolean;
  maxLossUnlimited: boolean;
  /** Spot prices where expiry P&L crosses zero, ascending. */
  breakevens: number[];
  /** maxProfit / |maxLoss|. null when undefined (no loss) or a side is unlimited. */
  rewardRisk: number | null;
  /** False when legs have different expiries: extremes then come from a numeric scan. */
  exact: boolean;
}

/** Upper bound of the price scan used for extremes and breakevens. */
const scanCeiling = (legs: Leg[], spot: number) => 3 * Math.max(spot, ...legs.map((l) => l.strike));

/**
 * Max profit / loss, breakevens and net premium of the expiration payoff.
 *
 * Unlimited detection: as S → ∞ every call (expired or not) gains one unit of value per point,
 * puts go to zero, so the payoff slope is the net call quantity. Net long calls ⇒ unlimited profit,
 * net short calls ⇒ unlimited loss. S cannot go below 0, so the downside is always bounded.
 * With one common expiry the payoff is piecewise linear with kinks at strikes, so checking 0 and
 * every strike finds the bounded extremes exactly.
 */
export function summarize(legs: Leg[], market: Market): StrategySummary {
  const act = activeLegs(legs);
  const np = netPremium(act, market);
  if (!act.length) {
    return { netPremium: 0, maxProfit: 0, maxLoss: 0, maxProfitUnlimited: false, maxLossUnlimited: false, breakevens: [], rewardRisk: null, exact: true };
  }
  const entries = entryMap(act, market);
  const f = (s: number) => expiryPnl(act, market, s, entries);
  const exact = new Set(act.map((l) => l.dte)).size === 1;

  const netCalls = act.filter((l) => l.type === "CALL").reduce((s, l) => s + direction(l.action) * l.lots, 0);
  const maxProfitUnlimited = netCalls > 0;
  const maxLossUnlimited = netCalls < 0;

  const hi = scanCeiling(act, market.spot);
  const candidates = [0, ...act.map((l) => l.strike), hi];
  if (!exact) {
    const n = 3000;
    for (let i = 1; i < n; i++) candidates.push((hi * i) / n);
  }
  let top = -Infinity;
  let bottom = Infinity;
  for (const s of candidates) {
    const v = f(s);
    if (v > top) top = v;
    if (v < bottom) bottom = v;
  }

  const breakevens = findBreakevens(f, hi, act.map((l) => l.strike));
  const maxProfit = maxProfitUnlimited ? null : top;
  const maxLoss = maxLossUnlimited ? null : bottom;
  let rewardRisk: number | null = null;
  if (maxProfit !== null && maxLoss !== null && maxLoss < 0 && maxProfit > 0) rewardRisk = maxProfit / -maxLoss;

  return { netPremium: np, maxProfit, maxLoss, maxProfitUnlimited, maxLossUnlimited, breakevens, rewardRisk, exact };
}

/** Zero crossings of f on [0, hi]: a dense sign scan (plus kinks) refined by bisection. */
export function findBreakevens(f: (s: number) => number, hi: number, kinks: number[] = [], samples = 4000): number[] {
  const xs = new Set<number>(kinks.filter((k) => k > 0 && k < hi));
  for (let i = 0; i <= samples; i++) xs.add((hi * i) / samples);
  const grid = [...xs].sort((a, b) => a - b);
  const tol = Math.max(1e-9, hi * 1e-12);
  const out: number[] = [];
  let px = grid[0];
  let pv = f(px);
  for (let i = 1; i < grid.length; i++) {
    const x = grid[i];
    const v = f(x);
    if (pv === 0 && px > 0) {
      // Exactly on zero at a grid point: a breakeven only if the sign changes across it.
      const before = f(Math.max(px - hi / samples / 2, 0));
      if (Math.sign(before) !== Math.sign(v) && before !== 0 && v !== 0) out.push(px);
    } else if (pv !== 0 && v !== 0 && Math.sign(pv) !== Math.sign(v)) {
      let a = px;
      let b = x;
      let fa = pv;
      for (let k = 0; k < 80 && b - a > tol; k++) {
        const m = 0.5 * (a + b);
        const fm = f(m);
        if (fm === 0) {
          a = b = m;
          break;
        }
        if (Math.sign(fm) === Math.sign(fa)) {
          a = m;
          fa = fm;
        } else b = m;
      }
      out.push(0.5 * (a + b));
    }
    px = x;
    pv = v;
  }
  // Collapse near-duplicates (a crossing exactly at a kink can be found twice).
  return out.filter((x, i) => i === 0 || x - out[i - 1] > Math.max(1e-6, hi * 1e-9));
}

export interface CurvePoint extends Greeks {
  spot: number;
  /** Expiration P&L. */
  expiry: number;
  /** Simulated (T+N, IV-shifted) P&L. */
  sim: number;
}

/** P&L curves and simulated Greeks across [lo, hi] (n points, plus every strike so kinks are sharp). */
export function buildCurve(legs: Leg[], market: Market, sc: Omit<Scenario, "spot">, lo: number, hi: number, n = 181): CurvePoint[] {
  const act = activeLegs(legs);
  const entries = entryMap(act, market);
  const xs = new Set<number>();
  for (let i = 0; i < n; i++) xs.add(lo + ((hi - lo) * i) / (n - 1));
  for (const l of act) if (l.strike > lo && l.strike < hi) xs.add(l.strike);
  return [...xs]
    .sort((a, b) => a - b)
    .map((s) => {
      const v = valuePortfolio(act, market, { ...sc, spot: s }, entries);
      return { spot: s, expiry: expiryPnl(act, market, s, entries), sim: v.pnl, delta: v.delta, gamma: v.gamma, theta: v.theta, vega: v.vega, rho: v.rho };
    });
}

/** X-axis range: every strike and the spot (initial and simulated), plus a buffer. */
export function chartRange(legs: Leg[], spot: number, simSpot = spot): [number, number] {
  const strikes = activeLegs(legs).map((l) => l.strike);
  const lo0 = Math.min(spot, ...strikes);
  const hi0 = Math.max(spot, ...strikes);
  const buf = Math.max(spot * 0.06, (hi0 - lo0) * 0.5);
  const lo = Math.min(lo0 - buf, simSpot - spot * 0.02);
  const hi = Math.max(hi0 + buf, simSpot + spot * 0.02);
  return [Math.max(lo, 0), hi];
}

/** P&L grid: rows = spot prices, columns = scenarios (days elapsed and/or IV shift). */
export function scenarioMatrix(legs: Leg[], market: Market, spots: number[], cols: Omit<Scenario, "spot">[]): number[][] {
  const act = activeLegs(legs);
  const entries = entryMap(act, market);
  return spots.map((s) => cols.map((c) => valuePortfolio(act, market, { ...c, spot: s }, entries).pnl));
}

// ---------------------------------------------------------------------------------------------
// Presets

export type PresetId =
  | "long_call"
  | "long_put"
  | "bull_call_spread"
  | "bear_put_spread"
  | "long_straddle"
  | "short_strangle"
  | "iron_condor"
  | "iron_butterfly";

export const PRESETS: { id: PresetId; label: string; view: "Bullish" | "Bearish" | "Volatile" | "Neutral" }[] = [
  { id: "long_call", label: "Long Call", view: "Bullish" },
  { id: "bull_call_spread", label: "Bull Call Spread", view: "Bullish" },
  { id: "long_put", label: "Long Put", view: "Bearish" },
  { id: "bear_put_spread", label: "Bear Put Spread", view: "Bearish" },
  { id: "long_straddle", label: "Long Straddle", view: "Volatile" },
  { id: "short_strangle", label: "Short Strangle", view: "Neutral" },
  { id: "iron_condor", label: "Iron Condor", view: "Neutral" },
  { id: "iron_butterfly", label: "Iron Butterfly", view: "Neutral" },
];

export interface PresetParams {
  spot: number;
  /** Strike interval (50 for NIFTY). */
  step: number;
  dte: number;
  iv: number;
  lots?: number;
}

/** A sensible strike interval for an arbitrary price: about 0.2% of spot, rounded to 1/2/2.5/5×10ⁿ. */
export function autoStrikeStep(spot: number): number {
  const raw = Math.max(spot, 1e-6) * 0.002;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 2.25 ? 2 : f < 3.75 ? 2.5 : f < 7.5 ? 5 : 10) * p;
}

/** Legs for a preset, placed relative to spot: ATM is the nearest strike, wings ≈ 2% of spot apart. */
export function buildPreset(id: PresetId, p: PresetParams): Omit<Leg, "id">[] {
  const step = p.step > 0 ? p.step : autoStrikeStep(p.spot);
  const round = (x: number) => Number((Math.round(x / step) * step).toFixed(6));
  const atm = round(p.spot);
  const w = Math.max(step, round(p.spot * 0.02));
  const lots = p.lots ?? 1;
  const leg = (action: Action, type: OptionType, strike: number): Omit<Leg, "id"> => ({
    enabled: true,
    action,
    type,
    strike: Math.max(strike, step),
    lots,
    dte: p.dte,
    iv: p.iv,
    premium: null,
  });
  switch (id) {
    case "long_call":
      return [leg("BUY", "CALL", atm)];
    case "long_put":
      return [leg("BUY", "PUT", atm)];
    case "bull_call_spread":
      return [leg("BUY", "CALL", atm), leg("SELL", "CALL", atm + w)];
    case "bear_put_spread":
      return [leg("BUY", "PUT", atm), leg("SELL", "PUT", atm - w)];
    case "long_straddle":
      return [leg("BUY", "CALL", atm), leg("BUY", "PUT", atm)];
    case "short_strangle":
      return [leg("SELL", "PUT", atm - w), leg("SELL", "CALL", atm + w)];
    case "iron_condor":
      return [leg("BUY", "PUT", atm - 2 * w), leg("SELL", "PUT", atm - w), leg("SELL", "CALL", atm + w), leg("BUY", "CALL", atm + 2 * w)];
    case "iron_butterfly":
      return [leg("BUY", "PUT", atm - w), leg("SELL", "PUT", atm), leg("SELL", "CALL", atm), leg("BUY", "CALL", atm + w)];
  }
}
