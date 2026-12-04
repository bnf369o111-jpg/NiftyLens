import { describe, expect, it } from "vitest";
import {
  checkpoints,
  edgeStats,
  kellyCriterion,
  magnitudeTables,
  normInv,
  percentilesInPlace,
  sensitivitySweep,
  simulate,
  sortedPercentile,
  sweepLevels,
  type SimConfig,
} from "../engine";
import { mulberry32, nextUniform, pathSeed } from "../rng";

const base: SimConfig = {
  source: { kind: "parametric", winRate: 0.5, avgWinR: 2, avgLossR: 1, tails: "none", tailCv: 0.5 },
  startCapital: 500_000,
  sizing: "fractional",
  riskFraction: 0.01,
  riskAmount: 5000,
  drag: 0,
  dragUnit: "R",
  throttle: false,
  throttleDrawdown: 0.2,
  ruinDrawdown: 0.5,
  trades: 200,
  paths: 2000,
  seed: 12345,
};
const cfg = (o: Partial<SimConfig> & { src?: Partial<Extract<SimConfig["source"], { kind: "parametric" }>> } = {}): SimConfig => {
  const { src, ...rest } = o;
  return { ...base, ...rest, source: rest.source ?? { ...(base.source as Extract<SimConfig["source"], { kind: "parametric" }>), ...src } };
};

describe("Kelly criterion", () => {
  it("matches f* = p − (1 − p) / (W / L)", () => {
    const k = kellyCriterion(0.54, 1.8, 1);
    expect(k.full).toBeCloseTo(0.54 - 0.46 / 1.8, 12);
    expect(k.half).toBeCloseTo(0.5 * k.full, 12);
    expect(k.quarter).toBeCloseTo(0.25 * k.full, 12);
    expect(k.hasEdge).toBe(true);
    expect(k.riskFraction).toBeCloseTo(k.full, 12);
  });

  it("trend follower: 40% at 2.5R → 16%", () => {
    expect(kellyCriterion(0.4, 2.5, 1).full).toBeCloseTo(0.16, 12);
  });

  it("uses the W/L ratio and converts to risk per 1R when L ≠ 1", () => {
    const k = kellyCriterion(0.6, 3, 1.5); // b = 2
    expect(k.full).toBeCloseTo(0.6 - 0.4 / 2, 12);
    expect(k.riskFraction).toBeCloseTo(k.full / 1.5, 12);
  });

  it("zero edge is exactly 0 and flagged as no edge", () => {
    const k = kellyCriterion(0.5, 1, 1);
    expect(k.full).toBeCloseTo(0, 12);
    expect(k.hasEdge).toBe(false);
    expect(k.half).toBe(0);
  });

  it("negative edge stays negative in full and is capped at 0 elsewhere", () => {
    const k = kellyCriterion(0.45, 1, 1);
    expect(k.full).toBeCloseTo(-0.1, 12);
    expect(k.hasEdge).toBe(false);
    expect([k.half, k.quarter, k.riskFraction]).toEqual([0, 0, 0]);
  });

  it("handles 0% and 100% win rates and zero-size wins or losses", () => {
    expect(kellyCriterion(0, 2, 1).full).toBeCloseTo(-0.5, 12);
    expect(kellyCriterion(1, 2, 1).full).toBe(1);
    expect(kellyCriterion(0.6, 0, 1).hasEdge).toBe(false);
    expect(kellyCriterion(0.6, 2, 0).full).toBe(0.6);
  });

  it("edge stats apply R costs to both sides", () => {
    const e = edgeStats({ kind: "parametric", winRate: 0.5, avgWinR: 2, avgLossR: 1, tails: "none", tailCv: 0 }, 0.1);
    expect(e.expectancyR).toBeCloseTo(0.5 * 2 - 0.5 * 1 - 0.1, 12);
    expect(e.kelly.full).toBeCloseTo(0.5 - 0.5 / (1.9 / 1.1), 12);
  });

  it("bootstrap edge stats are empirical", () => {
    const e = edgeStats({ kind: "bootstrap", returnsR: [2, -1, 3, -1, 0] });
    expect(e.winRate).toBeCloseTo(0.4, 12);
    expect(e.avgWinR).toBeCloseTo(2.5, 12);
    expect(e.avgLossR).toBeCloseTo(1, 12);
    expect(e.expectancyR).toBeCloseTo(0.6, 12);
  });
});

describe("boundaries", () => {
  it("0% win rate → 100% risk of ruin and no profitable paths", () => {
    const r = simulate(cfg({ src: { winRate: 0 } }));
    expect(r.riskOfRuin).toBe(1);
    expect(r.probProfit).toBe(0);
    // 200 straight 1% losses: 0.99^200 of capital left, drawdown 1 − 0.99^200
    expect(r.medianEnd).toBeCloseTo(500_000 * 0.99 ** 200, 4);
    expect(r.maxDrawdown.p50).toBeCloseTo(1 - 0.99 ** 200, 10);
  });

  it("100% win rate → 0% risk of ruin and 0% max drawdown", () => {
    const r = simulate(cfg({ src: { winRate: 1 } }));
    expect(r.riskOfRuin).toBe(0);
    expect(r.maxDrawdown.mean).toBe(0);
    expect(r.maxDrawdown.p99).toBe(0);
    expect(r.probProfit).toBe(1);
    expect(r.medianEnd).toBeCloseTo(500_000 * 1.02 ** 200, 0);
  });

  it("100% win rate stays drawdown-free with fat-tailed magnitudes too", () => {
    for (const tails of ["normal", "lognormal"] as const) {
      const r = simulate(cfg({ src: { winRate: 1, tails } }));
      expect(r.riskOfRuin).toBe(0);
      expect(r.maxDrawdown.p99).toBe(0);
    }
  });

  it("fixed ₹ risk is non-compounding: all wins add exactly W × amount per trade", () => {
    const r = simulate(cfg({ sizing: "fixed", riskAmount: 1000, src: { winRate: 1 } }));
    expect(r.medianEnd).toBeCloseTo(500_000 + 200 * 2 * 1000, 6);
  });

  it("equity never goes below zero and blown-up paths stop", () => {
    const r = simulate(cfg({ riskFraction: 1.5, src: { winRate: 0 }, trades: 5 }));
    expect(r.bustRate).toBe(1);
    expect(r.percentiles.p95[r.steps.length - 1]).toBe(0);
    expect(r.maxDrawdown.p50).toBe(1);
  });
});

describe("simulation statistics", () => {
  it("is reproducible for a seed and differs across seeds", () => {
    const a = simulate(cfg());
    const b = simulate(cfg());
    const c = simulate(cfg({ seed: 99 }));
    expect(Array.from(a.percentiles.p50)).toEqual(Array.from(b.percentiles.p50));
    expect(a.riskOfRuin).toBe(b.riskOfRuin);
    expect(a.medianEnd).not.toBe(c.medianEnd);
  });

  it("seed lock replays the same trades across sizing: wins/losses line up with fixed ₹ risk", () => {
    // With fixed ₹ risk and binary ±R, ending equity is linear in the amount, so 2× risk → 2× P&L, path by path.
    const a = simulate(cfg({ sizing: "fixed", riskAmount: 1000, samplePaths: 20 }));
    const b = simulate(cfg({ sizing: "fixed", riskAmount: 2000, samplePaths: 20 }));
    const K = a.steps.length;
    for (let s = 0; s < 20; s++) {
      const pa = a.samples[s * K + K - 1] - 500_000;
      const pb = b.samples[s * K + K - 1] - 500_000;
      expect(pb).toBeCloseTo(2 * pa, 6);
    }
  });

  it("median ending equity tracks the theoretical median growth for binary outcomes", () => {
    // ln growth per trade = p ln(1 + fW) + q ln(1 − fL); median log-wealth ≈ T × that.
    const f = 0.02;
    const r = simulate(cfg({ riskFraction: f, paths: 6000, trades: 300 }));
    const g = 0.5 * Math.log(1 + f * 2) + 0.5 * Math.log(1 - f);
    expect(Math.log(r.medianEnd / 500_000) / 300).toBeCloseTo(g, 3);
  });

  it("probability of profit matches the binomial for fixed ₹ risk", () => {
    // P&L > 0 ⇔ 2·wins − (T − wins) > 0 ⇔ wins > T/3. With T = 30, p = 0.3: P(wins ≥ 11).
    const T = 30;
    let p = 0;
    for (let k = 11; k <= T; k++) p += binom(T, k) * 0.3 ** k * 0.7 ** (T - k);
    const r = simulate(cfg({ sizing: "fixed", riskAmount: 1000, trades: T, paths: 20000, src: { winRate: 0.3 } }));
    expect(Math.abs(r.probProfit - p)).toBeLessThan(0.015);
  });

  it("percentile bands are ordered at every step", () => {
    const r = simulate(cfg({ src: { tails: "lognormal" } }));
    const { p5, p25, p50, p75, p95 } = r.percentiles;
    for (let k = 0; k < r.steps.length; k++) {
      expect(p5[k]).toBeLessThanOrEqual(p25[k]);
      expect(p25[k]).toBeLessThanOrEqual(p50[k]);
      expect(p50[k]).toBeLessThanOrEqual(p75[k]);
      expect(p75[k]).toBeLessThanOrEqual(p95[k]);
    }
    expect(p50[0]).toBe(500_000);
  });

  it("returns sample paths and a drawdown histogram that covers every path", () => {
    const r = simulate(cfg({ samplePaths: 60 }));
    expect(r.sampleCount).toBe(60);
    expect(r.samples.length).toBe(60 * r.steps.length);
    expect(r.maxDrawdown.counts.reduce((a, b) => a + b, 0)).toBe(2000);
    expect(r.maxDrawdown.p95).toBeGreaterThanOrEqual(r.maxDrawdown.p50);
    expect(r.maxDrawdown.p99).toBeGreaterThanOrEqual(r.maxDrawdown.p95);
    expect(r.maxDrawdown.edges[r.maxDrawdown.edges.length - 1]).toBeGreaterThanOrEqual(r.maxDrawdown.p99);
  });

  it("negative edge drives risk of ruin towards 100% given enough trades", () => {
    const r = simulate(cfg({ riskFraction: 0.02, trades: 1000, src: { winRate: 0.45, avgWinR: 1 } }));
    expect(r.riskOfRuin).toBeGreaterThan(0.95);
    expect(r.edge.kelly.hasEdge).toBe(false);
  });

  it("drawdown throttle lowers the worst drawdowns", () => {
    const free = simulate(cfg({ riskFraction: 0.05, src: { winRate: 0.45 } }));
    const thr = simulate(cfg({ riskFraction: 0.05, throttle: true, throttleDrawdown: 0.1, src: { winRate: 0.45 } }));
    expect(thr.maxDrawdown.p95).toBeLessThan(free.maxDrawdown.p95);
  });

  it("R costs reduce expectancy and ending equity", () => {
    const a = simulate(cfg());
    const b = simulate(cfg({ drag: 0.2 }));
    expect(b.medianEnd).toBeLessThan(a.medianEnd);
    expect(b.edge.expectancyR).toBeCloseTo(a.edge.expectancyR - 0.2, 12);
  });

  it("% of equity costs compound as a multiplicative drag", () => {
    const r = simulate(cfg({ drag: 0.001, dragUnit: "pctEquity", src: { winRate: 1 }, trades: 10 }));
    expect(r.medianEnd).toBeCloseTo(500_000 * (1.02 * 0.999) ** 10, 6);
  });

  it("bootstrap resamples only the supplied outcomes", () => {
    const r = simulate({ ...base, sizing: "fixed", riskAmount: 1000, trades: 1, paths: 500, source: { kind: "bootstrap", returnsR: [2, -1] } });
    const K = r.steps.length;
    for (let s = 0; s < r.sampleCount; s++) expect([502_000, 499_000]).toContain(r.samples[s * K + K - 1]);
  });
});

describe("sensitivity sweep", () => {
  it("levels run from 0.25% to 2× Kelly", () => {
    const lv = sweepLevels(0.16, 0.01, 10);
    expect(lv[0]).toBeCloseTo(0.0025, 12);
    expect(lv[9]).toBeCloseTo(0.32, 12);
    expect(sweepLevels(0, 0.01, 5).at(-1)).toBeCloseTo(0.05, 12);
    expect(sweepLevels(0.16, 0.5, 5).at(-1)).toBeCloseTo(0.575, 12);
  });

  it("median growth peaks near full Kelly and risk of ruin rises with size", () => {
    const c = cfg({ trades: 400, paths: 3000, src: { winRate: 0.4, avgWinR: 2.5 } }); // f* = 16%
    const levels = [0.02, 0.08, 0.16, 0.24, 0.32];
    const s = sensitivitySweep(c, levels, 3000, 1e9);
    const best = s.reduce((a, b) => (b.medianGrowthPerTrade > a.medianGrowthPerTrade ? b : a));
    expect(best.riskFraction).toBe(0.16);
    for (let i = 1; i < s.length; i++) expect(s[i].riskOfRuin).toBeGreaterThanOrEqual(s[i - 1].riskOfRuin);
  });
});

describe("helpers", () => {
  it("checkpoints include 0 and the last trade", () => {
    expect(Array.from(checkpoints(10, 250))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const c = checkpoints(1000, 250);
    expect(c[0]).toBe(0);
    expect(c[c.length - 1]).toBe(1000);
    expect(c.length).toBeLessThanOrEqual(251);
  });

  it("quickselect percentiles equal sorted percentiles", () => {
    const rnd = mulberry32(7);
    for (const n of [1, 2, 5, 17, 1000, 4001]) {
      const a = Float64Array.from({ length: n }, () => Math.floor(rnd() * 50)); // many ties
      const sorted = a.slice().sort();
      const qs = [0.05, 0.25, 0.5, 0.75, 0.95];
      const got = percentilesInPlace(a.slice(), qs);
      qs.forEach((q, i) => expect(got[i]).toBeCloseTo(sortedPercentile(sorted, q), 12));
    }
  });

  it("inverse normal CDF is accurate", () => {
    expect(normInv(0.5)).toBeCloseTo(0, 9);
    expect(normInv(0.975)).toBeCloseTo(1.959963985, 7);
    expect(normInv(0.01)).toBeCloseTo(-2.326347874, 7);
  });

  it("fat-tail tables preserve the average magnitude", () => {
    for (const m of ["normal", "lognormal"] as const) {
      const t = magnitudeTables(m, 2.5, 1, 0.8);
      const mean = (a: Float64Array) => a.reduce((x, y) => x + y, 0) / a.length;
      expect(mean(t.win)).toBeCloseTo(2.5, 9);
      expect(mean(t.loss)).toBeCloseTo(1, 9);
      expect(Math.min(...t.loss)).toBeGreaterThanOrEqual(0);
    }
  });

  it("per-path RNG stream equals the closure generator", () => {
    const st = new Uint32Array([pathSeed(1, 3)]);
    const g = mulberry32(pathSeed(1, 3));
    for (let i = 0; i < 5; i++) expect(nextUniform(st, 0)).toBe(g());
  });
});

function binom(n: number, k: number) {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

describe("performance", () => {
  it("10,000 paths × 250 trades stays well inside an interactive budget", () => {
    simulate(cfg({ paths: 2000 })); // warm up the JIT
    const t0 = performance.now();
    const r = simulate(cfg({ paths: 10_000, trades: 250 }));
    const ms = performance.now() - t0;
    expect(r.paths).toBe(10_000);
    // ~90 ms on a shared CI vCPU; the bound is loose so slow runners do not flake.
    expect(ms).toBeLessThan(1500);
  });
});
