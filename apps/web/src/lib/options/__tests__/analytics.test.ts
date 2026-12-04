import { describe, expect, it } from "vitest";
import { normCdf } from "../blackScholes";
import { estimateMargin } from "../margin";
import { summarize, type Leg, type Market } from "../portfolio";
import { probAbove, probabilityOfProfit, sdMove, strategyIv } from "../probability";
import { decodeLeg, decodeSetup, encodeLeg, encodeSetup, type SharedSetup } from "../share";

const market: Market = { spot: 26000, r: 0.06, multiplier: 65 };
let n = 0;
const mk = (p: Partial<Leg>): Leg => ({ id: `a${n++}`, enabled: true, action: "BUY", type: "CALL", strike: 26000, lots: 1, dte: 30, iv: 0.14, premium: null, ...p });
const d2 = (S: number, K: number, t: number, r: number, s: number) => (Math.log(S / K) + (r - 0.5 * s * s) * t) / (s * Math.sqrt(t));

describe("probability of profit", () => {
  const t = 30 / 365;

  it("long call: P(S_T > breakeven) = N(d2(BE))", () => {
    const legs = [mk({ premium: 400 })];
    const s = summarize(legs, market);
    const pop = probabilityOfProfit(legs, market, s.breakevens)!;
    expect(pop).toBeCloseTo(normCdf(d2(26000, 26400, t, 0.06, 0.14)), 6);
  });

  it("long put: P(S_T < breakeven)", () => {
    const legs = [mk({ type: "PUT", premium: 300 })];
    const s = summarize(legs, market);
    expect(probabilityOfProfit(legs, market, s.breakevens)!).toBeCloseTo(1 - normCdf(d2(26000, 25700, t, 0.06, 0.14)), 6);
  });

  it("iron condor: probability of finishing between the breakevens", () => {
    const legs = [
      mk({ type: "PUT", strike: 25000, premium: 40 }),
      mk({ type: "PUT", action: "SELL", strike: 25500, premium: 90 }),
      mk({ type: "CALL", action: "SELL", strike: 26500, premium: 85 }),
      mk({ type: "CALL", strike: 27000, premium: 35 }),
    ];
    const s = summarize(legs, market);
    const want = probAbove(26000, 25400, t, 0.06, 0.14) - probAbove(26000, 26600, t, 0.06, 0.14);
    expect(probabilityOfProfit(legs, market, s.breakevens)!).toBeCloseTo(want, 6);
  });

  it("long straddle and short straddle POPs add up to 1", () => {
    const long = [mk({ premium: 300 }), mk({ type: "PUT", premium: 280 })];
    const short = long.map((l) => ({ ...l, action: "SELL" as const }));
    const pl = probabilityOfProfit(long, market, summarize(long, market).breakevens)!;
    const ps = probabilityOfProfit(short, market, summarize(short, market).breakevens)!;
    expect(pl + ps).toBeCloseTo(1, 9);
  });

  it("edge cases: no legs → null, 0 DTE → 0 or 1, never NaN", () => {
    expect(probabilityOfProfit([], market, [])).toBeNull();
    const itm = [mk({ dte: 0, strike: 25000, premium: 500 })];
    expect(probabilityOfProfit(itm, market, summarize(itm, market).breakevens)).toBe(1);
    const otm = [mk({ dte: 0, strike: 27000, premium: 10 })];
    expect(probabilityOfProfit(otm, market, summarize(otm, market).breakevens)).toBe(0);
    const zeroVol = [mk({ iv: 0 })];
    expect(Number.isFinite(probabilityOfProfit(zeroVol, market, summarize(zeroVol, market).breakevens)!)).toBe(true);
  });

  it("probAbove handles bounds", () => {
    expect(probAbove(100, 0, 1, 0.05, 0.2)).toBe(1);
    expect(probAbove(100, Infinity, 1, 0.05, 0.2)).toBe(0);
    expect(probAbove(100, 90, 0, 0.05, 0.2)).toBe(1);
  });
});

describe("SD move and strategy IV", () => {
  it("Spot × IV × √(DTE/365)", () => {
    expect(sdMove(26000, 0.14, 365)).toBeCloseTo(3640, 9);
    expect(sdMove(26000, 0.14, 7)).toBeCloseTo(26000 * 0.14 * Math.sqrt(7 / 365), 9);
    expect(sdMove(26000, 0.14, 0)).toBe(0);
    expect(sdMove(26000, 0, 30)).toBe(0);
  });
  it("lot-weighted IV of active legs", () => {
    expect(strategyIv([mk({ iv: 0.1, lots: 1 }), mk({ iv: 0.2, lots: 3 }), mk({ iv: 0.9, enabled: false })])).toBeCloseTo(0.175, 12);
    expect(strategyIv([])).toBe(0);
  });
});

describe("margin estimate", () => {
  const est = (legs: Leg[]) => estimateMargin(legs, market, summarize(legs, market));

  it("long-only: the premium paid", () => {
    const m = est([mk({ premium: 200 }), mk({ type: "PUT", premium: 150 })]);
    expect(m.basis).toBe("premium");
    expect(m.margin).toBeCloseTo(350 * 65, 9);
    expect(m.maxRoiPct).toBeNull(); // unlimited profit
  });

  it("iron condor: the max loss, with ROI = max profit / margin", () => {
    const legs = [
      mk({ type: "PUT", strike: 25000, premium: 40 }),
      mk({ type: "PUT", action: "SELL", strike: 25500, premium: 90 }),
      mk({ type: "CALL", action: "SELL", strike: 26500, premium: 85 }),
      mk({ type: "CALL", strike: 27000, premium: 35 }),
    ];
    const m = est(legs);
    expect(m.basis).toBe("max_loss");
    expect(m.margin).toBeCloseTo(400 * 65, 6);
    expect(m.maxRoiPct).toBeCloseTo(25, 6);
  });

  it("naked short call: ~12% of contract value", () => {
    const m = est([mk({ action: "SELL", strike: 26500, premium: 80 })]);
    expect(m.basis).toBe("naked");
    expect(m.margin).toBeCloseTo(0.12 * 26000 * 65, 6);
  });

  it("short strangle: heavier side + 25% of the lighter", () => {
    const m = est([mk({ action: "SELL", strike: 26500, lots: 2 }), mk({ action: "SELL", type: "PUT", strike: 25500, lots: 1 })]);
    const unit = 0.12 * 26000 * 65;
    expect(m.margin).toBeCloseTo(2 * unit + 0.25 * unit, 6);
  });

  it("no legs: zero", () => {
    expect(est([])).toEqual({ margin: 0, basis: "none", maxRoiPct: null });
  });
});

describe("share link", () => {
  const setup: SharedSetup = {
    underlying: "FINNIFTY",
    spot: 27650,
    ratePct: 6.5,
    multiplier: 60,
    step: 50,
    newDte: 14,
    newIvPct: 13,
    legs: [
      { enabled: true, action: "SELL", type: "CALL", strike: 28150, lots: 2, dte: 14, iv: 0.13, premium: null },
      { enabled: false, action: "BUY", type: "PUT", strike: 27100.5, lots: 1, dte: 7.25, iv: 0.1525, premium: 42.35 },
    ],
  };
  const defaults = { underlying: "NIFTY", ratePct: 6, multiplier: 65, step: 50, newDte: 14, newIvPct: 12 };

  it("round-trips through a query string", () => {
    const q = encodeSetup(setup);
    expect(q).not.toMatch(/%/); // nothing percent-encoded
    const back = decodeSetup(q, defaults)!;
    expect(back.underlying).toBe("FINNIFTY");
    expect(back.spot).toBe(27650);
    expect(back.ratePct).toBe(6.5);
    expect(back.multiplier).toBe(60);
    expect(back.legs).toHaveLength(2);
    expect(back.legs[0]).toEqual(setup.legs[0]);
    expect(back.legs[1].iv).toBeCloseTo(0.1525, 12);
    expect({ ...back.legs[1], iv: 0 }).toEqual({ ...setup.legs[1], iv: 0 });
  });

  it("rejects bad input and falls back to defaults", () => {
    expect(decodeSetup("", defaults)).toBeNull();
    expect(decodeSetup("spot=26000&legs=XX-1-1-1-1", defaults)).toBeNull();
    expect(decodeSetup("spot=-5&legs=BC-26000-1-14-12", defaults)).toBeNull();
    const d = decodeSetup("spot=26000&legs=BC-26000-1-14-12_garbage&r=abc&lot=0", defaults)!;
    expect(d.legs).toHaveLength(1);
    expect(d.ratePct).toBe(6);
    expect(d.multiplier).toBe(65);
    expect(d.underlying).toBe("NIFTY");
    expect(decodeLeg("BC-26000-1-14-12-NaN")).toBeNull();
    expect(decodeLeg("BC-26000-1-14-900")).toBeNull();
  });

  it("encodes a single leg compactly", () => {
    expect(encodeLeg({ enabled: true, action: "BUY", type: "PUT", strike: 25000, lots: 1, dte: 7, iv: 0.12, premium: null })).toBe("BP-25000-1-7-12");
  });
});
