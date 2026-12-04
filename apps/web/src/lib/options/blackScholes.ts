/**
 * Black-Scholes-Merton pricing and Greeks for European options.
 *
 * Framework-agnostic and side-effect free: no React, no DOM, no network. Every NSE/BSE index and
 * stock option is European-style, so BSM applies directly.
 *
 * Units (per one unit of the underlying, i.e. one share / one index point):
 * - price, delta, gamma: the usual BSM values.
 * - theta: change in price per calendar day (annual theta / 365). Negative = time decay.
 * - vega:  change in price per 1 percentage point of IV (annual vega / 100).
 * - rho:   change in price per 1 percentage point of the risk-free rate (annual rho / 100).
 */

export type OptionType = "CALL" | "PUT";

export interface BsmInput {
  /** Spot price S. */
  spot: number;
  /** Strike K. */
  strike: number;
  /** Time to expiry in years, T = DTE / 365. T <= 0 means at (or past) expiry. */
  t: number;
  /** Risk-free rate as a decimal: 0.06 = 6%. */
  r: number;
  /** Implied volatility as a decimal: 0.20 = 20%. */
  sigma: number;
  type: OptionType;
}

export interface BsmOutput {
  price: number;
  delta: number;
  gamma: number;
  /** Per calendar day. */
  theta: number;
  /** Per 1% change in IV. */
  vega: number;
  /** Per 1% change in the risk-free rate. */
  rho: number;
}

export const DAYS_PER_YEAR = 365;
/** Below this volatility the option is treated as deterministic (no diffusion). */
export const MIN_SIGMA = 1e-4;

const INV_SQRT_2PI = 0.3989422804014327;

/** Standard normal density. */
export function normPdf(x: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x);
}

/**
 * Standard normal CDF, double precision (Hart 1968 as given by G. West, "Better approximations to
 * cumulative normal functions", 2005). Absolute error below 1e-14 everywhere.
 */
export function normCdf(x: number): number {
  const a = Math.abs(x);
  let c: number;
  if (a > 37) {
    c = 0;
  } else {
    const e = Math.exp(-0.5 * a * a);
    if (a < 7.07106781186547) {
      let n = 3.52624965998911e-2 * a + 0.700383064443688;
      n = n * a + 6.37396220353165;
      n = n * a + 33.912866078383;
      n = n * a + 112.079291497871;
      n = n * a + 221.213596169931;
      n = n * a + 220.206867912376;
      let d = 8.83883476483184e-2 * a + 1.75566716318264;
      d = d * a + 16.064177579207;
      d = d * a + 86.7807322029461;
      d = d * a + 296.564248779674;
      d = d * a + 637.333633378831;
      d = d * a + 793.826512519948;
      d = d * a + 440.413735824752;
      c = (e * n) / d;
    } else {
      let b = a + 0.65;
      b = a + 4 / b;
      b = a + 3 / b;
      b = a + 2 / b;
      b = a + 1 / b;
      c = e / b / 2.506628274631;
    }
  }
  return x > 0 ? 1 - c : c;
}

/** Intrinsic value: max(S − K, 0) for a call, max(K − S, 0) for a put. */
export function intrinsic(type: OptionType, spot: number, strike: number): number {
  return type === "CALL" ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
}

const finite = (n: number) => (Number.isFinite(n) ? n : 0);

/**
 * Price and Greeks of one European option.
 *
 * Edge cases never produce NaN or Infinity:
 * - T <= 0: exact intrinsic value; delta is 1 / 0 (call) or −1 / 0 (put); gamma, theta, vega, rho are 0.
 * - sigma <= MIN_SIGMA: the zero-volatility limit. The option is worth its discounted forward
 *   intrinsic, max(S − K·e^(−rT), 0) for a call, so put-call parity still holds exactly.
 */
export function bsm({ spot, strike, t, r, sigma, type }: BsmInput): BsmOutput {
  const S = Math.max(finite(spot), 0);
  const K = Math.max(finite(strike), 0);
  const isCall = type === "CALL";

  if (!(t > 0) || K === 0 || S === 0) {
    if (!(t > 0)) {
      const delta = isCall ? (S > K ? 1 : 0) : S < K ? -1 : 0;
      return { price: intrinsic(type, S, K), delta, gamma: 0, theta: 0, vega: 0, rho: 0 };
    }
    // Degenerate strike or spot before expiry: closed forms of the limits.
    const df = Math.exp(-r * t);
    if (K === 0) {
      // A zero-strike call is the underlying itself; a zero-strike put is worthless.
      return isCall
        ? { price: S, delta: 1, gamma: 0, theta: 0, vega: 0, rho: 0 }
        : { price: 0, delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 };
    }
    // S = 0: the call is worthless, the put is a zero-coupon bond paying K.
    return isCall
      ? { price: 0, delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 }
      : { price: K * df, delta: -1, gamma: 0, theta: (r * K * df) / DAYS_PER_YEAR, vega: 0, rho: (-K * t * df) / 100 };
  }

  const df = Math.exp(-r * t);
  const kdf = K * df;

  if (!(sigma > MIN_SIGMA)) {
    // Deterministic world: the payoff is known today, discounted at r.
    const callItm = S > kdf;
    const putItm = S < kdf;
    if (isCall) {
      return callItm
        ? { price: S - kdf, delta: 1, gamma: 0, theta: (-r * kdf) / DAYS_PER_YEAR, vega: 0, rho: (K * t * df) / 100 }
        : { price: 0, delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 };
    }
    return putItm
      ? { price: kdf - S, delta: -1, gamma: 0, theta: (r * kdf) / DAYS_PER_YEAR, vega: 0, rho: (-K * t * df) / 100 }
      : { price: 0, delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0 };
  }

  const sqrtT = Math.sqrt(t);
  const volT = sigma * sqrtT;
  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * t) / volT;
  const d2 = d1 - volT;
  const pdf1 = normPdf(d1);

  const gamma = pdf1 / (S * volT);
  const vegaAnnual = S * pdf1 * sqrtT;
  const decay = -(S * pdf1 * sigma) / (2 * sqrtT);

  let price: number, delta: number, thetaAnnual: number, rhoAnnual: number;
  if (isCall) {
    const nd1 = normCdf(d1);
    const nd2 = normCdf(d2);
    price = S * nd1 - kdf * nd2;
    delta = nd1;
    thetaAnnual = decay - r * kdf * nd2;
    rhoAnnual = K * t * df * nd2;
  } else {
    const nmd1 = normCdf(-d1);
    const nmd2 = normCdf(-d2);
    price = kdf * nmd2 - S * nmd1;
    delta = -nmd1;
    thetaAnnual = decay + r * kdf * nmd2;
    rhoAnnual = -K * t * df * nmd2;
  }

  return {
    // Rounding can leave a deep OTM price at −1e-13; prices are never negative.
    price: Math.max(finite(price), 0),
    delta: finite(delta),
    gamma: finite(gamma),
    theta: finite(thetaAnnual) / DAYS_PER_YEAR,
    vega: finite(vegaAnnual) / 100,
    rho: finite(rhoAnnual) / 100,
  };
}

/** Convenience: theoretical price only. */
export const bsmPrice = (input: BsmInput): number => bsm(input).price;
