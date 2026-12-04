import { describe, expect, it } from "vitest";
import { bsm, normCdf, type BsmInput, type OptionType } from "../blackScholes";

const base = { spot: 100, strike: 100, t: 1, r: 0.05, sigma: 0.2 };

describe("normCdf", () => {
  it("matches reference values", () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 15);
    expect(normCdf(1)).toBeCloseTo(0.841344746068543, 13);
    expect(normCdf(-1.96)).toBeCloseTo(0.0249978951482204, 13);
    expect(normCdf(3)).toBeCloseTo(0.99865010196837, 13);
    expect(normCdf(-40)).toBe(0);
    expect(normCdf(40)).toBe(1);
  });

  it("is symmetric: N(x) + N(−x) = 1", () => {
    for (const x of [0.1, 0.7, 1.3, 2.9, 5.5, 8.2]) expect(normCdf(x) + normCdf(-x)).toBeCloseTo(1, 14);
  });
});

describe("bsm: textbook values (S=K=100, T=1, r=5%, σ=20%)", () => {
  it("prices the call and put", () => {
    expect(bsm({ ...base, type: "CALL" }).price).toBeCloseTo(10.450583572185565, 9);
    expect(bsm({ ...base, type: "PUT" }).price).toBeCloseTo(5.573526022256971, 9);
  });

  it("returns Greeks in display units (theta per day, vega and rho per 1%)", () => {
    const c = bsm({ ...base, type: "CALL" });
    expect(c.delta).toBeCloseTo(0.6368306511756191, 10);
    expect(c.gamma).toBeCloseTo(0.018762017345846895, 10);
    expect(c.vega).toBeCloseTo(0.3752403469169379, 10);
    expect(c.theta).toBeCloseTo(-6.414027546438197 / 365, 10);
    expect(c.rho).toBeCloseTo(0.5323248154537634, 10);
    const p = bsm({ ...base, type: "PUT" });
    expect(p.delta).toBeCloseTo(c.delta - 1, 12);
    expect(p.gamma).toBeCloseTo(c.gamma, 12);
    expect(p.vega).toBeCloseTo(c.vega, 12);
  });
});

describe("put-call parity: C − P = S − K·e^(−rT)", () => {
  const cases: Omit<BsmInput, "type">[] = [
    { spot: 26150, strike: 26000, t: 7 / 365, r: 0.06, sigma: 0.12 },
    { spot: 26150, strike: 27500, t: 30 / 365, r: 0.06, sigma: 0.18 },
    { spot: 59400, strike: 55000, t: 90 / 365, r: 0.1, sigma: 0.15 },
    { spot: 1550, strike: 1600, t: 0.5, r: 0.065, sigma: 0.35 },
    { spot: 100, strike: 60, t: 2, r: 0.03, sigma: 0.8 },
    { spot: 100, strike: 100, t: 1 / 365 / 24, r: 0.06, sigma: 0.2 },
    // Near-zero volatility uses the deterministic branch and must still satisfy parity.
    { spot: 100, strike: 95, t: 0.5, r: 0.06, sigma: 0.00005 },
    { spot: 100, strike: 105, t: 0.5, r: 0.06, sigma: 0 },
  ];
  it.each(cases)("S=$spot K=$strike T=$t σ=$sigma", (c) => {
    const call = bsm({ ...c, type: "CALL" }).price;
    const put = bsm({ ...c, type: "PUT" }).price;
    const rhs = c.spot - c.strike * Math.exp(-c.r * c.t);
    expect(call - put).toBeCloseTo(rhs, 8);
  });

  it("holds for the Greeks too: Δc − Δp = 1, equal gamma and vega", () => {
    const c = bsm({ spot: 26150, strike: 26300, t: 14 / 365, r: 0.06, sigma: 0.13, type: "CALL" });
    const p = bsm({ spot: 26150, strike: 26300, t: 14 / 365, r: 0.06, sigma: 0.13, type: "PUT" });
    expect(c.delta - p.delta).toBeCloseTo(1, 12);
    expect(c.gamma).toBeCloseTo(p.gamma, 14);
    expect(c.vega).toBeCloseTo(p.vega, 12);
  });
});

describe("expiry (T ≤ 0): exact intrinsic and boundary Greeks", () => {
  const at = (spot: number, strike: number, type: OptionType, t = 0) => bsm({ spot, strike, t, r: 0.06, sigma: 0.2, type });

  it.each([0, -0.01])("T = %s", (t) => {
    expect(at(26300, 26000, "CALL", t).price).toBe(300);
    expect(at(25800, 26000, "CALL", t).price).toBe(0);
    expect(at(25800, 26000, "PUT", t).price).toBe(200);
    expect(at(26300, 26000, "PUT", t).price).toBe(0);
  });

  it("gives delta 1 / 0 for calls and −1 / 0 for puts, zero for the rest", () => {
    expect(at(26300, 26000, "CALL").delta).toBe(1);
    expect(at(25800, 26000, "CALL").delta).toBe(0);
    expect(at(25800, 26000, "PUT").delta).toBe(-1);
    expect(at(26300, 26000, "PUT").delta).toBe(0);
    for (const o of [at(26000, 26000, "CALL"), at(26000, 26000, "PUT"), at(1, 26000, "PUT")]) {
      expect(o.gamma).toBe(0);
      expect(o.theta).toBe(0);
      expect(o.vega).toBe(0);
      expect(o.rho).toBe(0);
    }
  });
});

describe("no NaN or Infinity at the edges", () => {
  const edges: BsmInput[] = [];
  for (const type of ["CALL", "PUT"] as OptionType[])
    for (const sigma of [0, 1e-5, 1e-4, 0.0002, 5])
      for (const t of [0, 1e-9, 1 / 365, 3])
        for (const spot of [0, 1e-6, 100, 1e7]) edges.push({ spot, strike: 100, t, r: 0.06, sigma, type });
  edges.push({ spot: 100, strike: 0, t: 1, r: 0.06, sigma: 0.2, type: "CALL" });
  edges.push({ spot: 100, strike: 0, t: 1, r: 0.06, sigma: 0.2, type: "PUT" });

  it("every output is finite and prices are non-negative", () => {
    for (const e of edges) {
      const o = bsm(e);
      for (const v of Object.values(o)) expect(Number.isFinite(v), JSON.stringify(e)).toBe(true);
      expect(o.price).toBeGreaterThanOrEqual(0);
    }
  });

  it("near-zero volatility converges to the discounted forward intrinsic", () => {
    const tiny = bsm({ spot: 100, strike: 95, t: 0.5, r: 0.06, sigma: 0.00005, type: "CALL" });
    expect(tiny.price).toBeCloseTo(100 - 95 * Math.exp(-0.03), 10);
    expect(tiny.delta).toBe(1);
    expect(tiny.gamma).toBe(0);
    const small = bsm({ spot: 100, strike: 95, t: 0.5, r: 0.06, sigma: 0.0002, type: "CALL" });
    expect(small.price).toBeCloseTo(tiny.price, 8);
  });
});

describe("Greeks agree with finite differences", () => {
  const p: Omit<BsmInput, "type"> = { spot: 26150, strike: 26400, t: 21 / 365, r: 0.06, sigma: 0.14 };
  it.each(["CALL", "PUT"] as OptionType[])("%s", (type) => {
    const f = (patch: Partial<BsmInput>) => bsm({ ...p, type, ...patch }).price;
    const o = bsm({ ...p, type });
    const h = 0.5;
    expect(o.delta).toBeCloseTo((f({ spot: p.spot + h }) - f({ spot: p.spot - h })) / (2 * h), 6);
    expect(o.gamma).toBeCloseTo((f({ spot: p.spot + h }) - 2 * f({}) + f({ spot: p.spot - h })) / (h * h), 6);
    // Theta: one calendar day of decay (price change as T shrinks), per day.
    const dt = 1e-4 / 365;
    expect(o.theta).toBeCloseTo(((f({ t: p.t - dt }) - f({ t: p.t + dt })) / (2 * dt)) / 365, 5);
    expect(o.vega).toBeCloseTo((f({ sigma: p.sigma + 1e-5 }) - f({ sigma: p.sigma - 1e-5 })) / 2e-5 / 100, 5);
    expect(o.rho).toBeCloseTo((f({ r: p.r + 1e-6 }) - f({ r: p.r - 1e-6 })) / 2e-6 / 100, 4);
  });
});
