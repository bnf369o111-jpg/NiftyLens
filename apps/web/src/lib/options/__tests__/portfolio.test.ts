import { describe, expect, it } from "vitest";
import { bsm } from "../blackScholes";
import {
  buildCurve,
  buildPreset,
  entryPremium,
  expiryPnl,
  netPremium,
  PRESETS,
  scenarioMatrix,
  summarize,
  valueLeg,
  valuePortfolio,
  type Leg,
  type Market,
} from "../portfolio";

const market: Market = { spot: 26000, r: 0.06, multiplier: 65 };
let n = 0;
const mk = (p: Partial<Leg>): Leg => ({
  id: `l${n++}`,
  enabled: true,
  action: "BUY",
  type: "CALL",
  strike: 26000,
  lots: 1,
  dte: 30,
  iv: 0.14,
  premium: null,
  ...p,
});
const withIds = (legs: Omit<Leg, "id">[]) => legs.map((l) => ({ ...l, id: `p${n++}` }));
const now = { spot: market.spot, daysElapsed: 0, ivShift: 0 };

describe("sign conventions: long vs short", () => {
  it("a short leg has exactly the negated Greeks and P&L of the long", () => {
    for (const type of ["CALL", "PUT"] as const) {
      const sc = { spot: 26300, daysElapsed: 5, ivShift: 0.1 };
      const long = valueLeg(mk({ type, action: "BUY" }), market, sc);
      const short = valueLeg(mk({ type, action: "SELL" }), market, sc);
      for (const k of ["pnl", "delta", "gamma", "theta", "vega", "rho"] as const) expect(short[k]).toBeCloseTo(-long[k], 9);
    }
  });

  it("long options: +gamma, +vega, −theta; long call +delta, long put −delta", () => {
    const c = valueLeg(mk({ type: "CALL" }), market, now);
    const p = valueLeg(mk({ type: "PUT" }), market, now);
    expect(c.delta).toBeGreaterThan(0);
    expect(p.delta).toBeLessThan(0);
    for (const g of [c, p]) {
      expect(g.gamma).toBeGreaterThan(0);
      expect(g.vega).toBeGreaterThan(0);
      expect(g.theta).toBeLessThan(0);
    }
    expect(c.rho).toBeGreaterThan(0);
    expect(p.rho).toBeLessThan(0);
  });

  it("short straddle: −gamma, −vega, +theta, near-zero delta", () => {
    const legs = withIds(buildPreset("long_straddle", { spot: 26000, step: 50, dte: 30, iv: 0.14 })).map((l) => ({ ...l, action: "SELL" as const }));
    const g = valuePortfolio(legs, market, now);
    expect(g.gamma).toBeLessThan(0);
    expect(g.vega).toBeLessThan(0);
    expect(g.theta).toBeGreaterThan(0);
    expect(Math.abs(g.delta)).toBeLessThan(0.2 * market.multiplier);
  });

  it("scales Greeks and P&L by lots × multiplier", () => {
    const one = valueLeg(mk({ lots: 1 }), market, { ...now, spot: 26200 });
    const three = valueLeg(mk({ lots: 3 }), market, { ...now, spot: 26200 });
    const raw = bsm({ spot: 26200, strike: 26000, t: 30 / 365, r: 0.06, sigma: 0.14, type: "CALL" });
    expect(one.delta).toBeCloseTo(raw.delta * 65, 9);
    expect(three.pnl).toBeCloseTo(one.pnl * 3, 9);
  });
});

describe("entry premium and P&L", () => {
  it("defaults to the BSM price and has zero P&L at entry", () => {
    const leg = mk({});
    expect(entryPremium(leg, market)).toBeCloseTo(bsm({ spot: 26000, strike: 26000, t: 30 / 365, r: 0.06, sigma: 0.14, type: "CALL" }).price, 10);
    expect(valuePortfolio([leg, mk({ type: "PUT", action: "SELL" })], market, now).pnl).toBeCloseTo(0, 9);
  });

  it("uses a manual override", () => {
    const leg = mk({ premium: 500 });
    expect(entryPremium(leg, market)).toBe(500);
    expect(expiryPnl([leg], market, 26800)).toBeCloseTo((800 - 500) * 65, 9);
  });

  it("ignores disabled legs", () => {
    const legs = [mk({}), mk({ enabled: false, action: "SELL", strike: 25000 })];
    expect(netPremium(legs, market)).toBeCloseTo(netPremium([legs[0]], market), 9);
  });

  it("is exact intrinsic at expiry when days elapsed = DTE", () => {
    const legs = withIds(buildPreset("iron_condor", { spot: 26000, step: 50, dte: 7, iv: 0.13 }));
    for (const s of [24000, 25400, 26000, 26600, 28000]) {
      const sim = valuePortfolio(legs, market, { spot: s, daysElapsed: 7, ivShift: 0.5 }).pnl;
      expect(sim).toBeCloseTo(expiryPnl(legs, market, s), 8);
    }
  });
});

describe("summarize", () => {
  it("long call: unlimited profit, loss = debit, breakeven = K + premium", () => {
    const leg = mk({ premium: 400 });
    const s = summarize([leg], market);
    expect(s.maxProfitUnlimited).toBe(true);
    expect(s.maxProfit).toBeNull();
    expect(s.maxLoss).toBeCloseTo(-400 * 65, 6);
    expect(s.netPremium).toBeCloseTo(400 * 65, 9);
    expect(s.breakevens).toHaveLength(1);
    expect(s.breakevens[0]).toBeCloseTo(26400, 4);
  });

  it("short call: unlimited loss", () => {
    const s = summarize([mk({ action: "SELL", premium: 400 })], market);
    expect(s.maxLossUnlimited).toBe(true);
    expect(s.maxProfit).toBeCloseTo(400 * 65, 6);
    expect(s.netPremium).toBeLessThan(0);
  });

  it("long put: bounded profit (spot can't go below 0)", () => {
    const s = summarize([mk({ type: "PUT", premium: 300 })], market);
    expect(s.maxProfitUnlimited).toBe(false);
    expect(s.maxProfit).toBeCloseTo((26000 - 300) * 65, 6);
    expect(s.breakevens[0]).toBeCloseTo(25700, 4);
  });

  it("iron condor: credit, capped both ways, two breakevens", () => {
    const legs = [
      mk({ type: "PUT", strike: 25000, premium: 40 }),
      mk({ type: "PUT", action: "SELL", strike: 25500, premium: 90 }),
      mk({ type: "CALL", action: "SELL", strike: 26500, premium: 85 }),
      mk({ type: "CALL", strike: 27000, premium: 35 }),
    ];
    const credit = 90 + 85 - 40 - 35; // 100 per unit
    const s = summarize(legs, market);
    expect(s.exact).toBe(true);
    expect(s.netPremium).toBeCloseTo(-credit * 65, 9);
    expect(s.maxProfit).toBeCloseTo(credit * 65, 6);
    expect(s.maxLoss).toBeCloseTo(-(500 - credit) * 65, 6);
    expect(s.rewardRisk).toBeCloseTo(100 / 400, 9);
    expect(s.breakevens).toHaveLength(2);
    expect(s.breakevens[0]).toBeCloseTo(25400, 4);
    expect(s.breakevens[1]).toBeCloseTo(26600, 4);
  });

  it("long straddle: unlimited profit, two breakevens", () => {
    const legs = [mk({ premium: 300 }), mk({ type: "PUT", premium: 280 })];
    const s = summarize(legs, market);
    expect(s.maxProfitUnlimited).toBe(true);
    expect(s.maxLoss).toBeCloseTo(-580 * 65, 6);
    expect(s.breakevens.map((b) => Math.round(b))).toEqual([25420, 26580]);
  });

  it("calendar (mixed expiries) is flagged approximate", () => {
    const legs = [mk({ action: "SELL", dte: 7 }), mk({ dte: 35 })];
    const s = summarize(legs, market);
    expect(s.exact).toBe(false);
    expect(s.maxProfitUnlimited || s.maxLossUnlimited).toBe(false);
    expect(s.maxProfit!).toBeGreaterThan(0);
    expect(s.maxLoss!).toBeLessThan(0);
  });

  it("no legs: all zero", () => {
    const s = summarize([], market);
    expect(s.netPremium).toBe(0);
    expect(s.breakevens).toEqual([]);
  });
});

describe("presets, curves and the scenario matrix", () => {
  it("every preset places strikes on the step grid around spot", () => {
    for (const { id } of PRESETS) {
      const legs = buildPreset(id, { spot: 26137, step: 50, dte: 14, iv: 0.13 });
      expect(legs.length).toBeGreaterThan(0);
      for (const l of legs) {
        expect(l.strike % 50).toBe(0);
        expect(Math.abs(l.strike - 26137)).toBeLessThan(26137 * 0.05);
      }
    }
  });

  it("curve includes every strike and matches point valuations", () => {
    const legs = withIds(buildPreset("iron_butterfly", { spot: 26000, step: 50, dte: 10, iv: 0.13 }));
    const curve = buildCurve(legs, market, { daysElapsed: 3, ivShift: -0.15 }, 24000, 28000, 101);
    for (const l of legs) expect(curve.some((p) => p.spot === l.strike)).toBe(true);
    for (const p of curve) {
      expect(Number.isFinite(p.sim) && Number.isFinite(p.expiry) && Number.isFinite(p.delta)).toBe(true);
      expect(p.sim).toBeCloseTo(valuePortfolio(legs, market, { spot: p.spot, daysElapsed: 3, ivShift: -0.15 }).pnl, 9);
    }
  });

  it("matrix rows/columns line up with spot × scenario", () => {
    const legs = [mk({})];
    const m = scenarioMatrix(legs, market, [25000, 26000, 27000], [{ daysElapsed: 0, ivShift: 0 }, { daysElapsed: 30, ivShift: 0 }]);
    expect(m).toHaveLength(3);
    expect(m[1][0]).toBeCloseTo(0, 9);
    expect(m[2][1]).toBeCloseTo(expiryPnl(legs, market, 27000), 9);
  });
});
