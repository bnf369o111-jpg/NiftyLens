/**
 * Monte Carlo strategy & position-sizing engine. Pure, framework-agnostic and synchronous: the Web Worker
 * in ./worker.ts wraps it, and the unit tests call it directly.
 *
 * Units
 * - Every trade outcome is an R-multiple: +W means the trade made W times the amount risked, −L means it lost
 *   L times the amount risked. "Risk per trade" is what a −1R trade loses.
 * - Equity is in rupees. It never goes below 0, and a path at 0 stops trading (blown up).
 * - Ruin threshold is a drawdown from starting capital, so it is one horizontal line on the fan chart:
 *   a 50% threshold means equity touching 0.5 × C0 at any point.
 *
 * Reproducibility: each path has its own Mulberry32 stream seeded from (seed, path index), and every trade
 * consumes the same number of draws whatever the sizing. With the seed locked, changing the sizing model,
 * risk or throttle replays exactly the same trade sequences.
 */

import { pathSeed } from "./rng";

export type SizingModel = "fractional" | "fixed";
export type TailModel = "none" | "normal" | "lognormal";
export type DragUnit = "R" | "pctEquity";

export interface ParametricSource {
  kind: "parametric";
  /** Win probability, 0…1. */
  winRate: number;
  /** Average win in R (> 0). */
  avgWinR: number;
  /** Average loss in R, as a positive number (default 1). */
  avgLossR: number;
  /** Fixed outcomes, or magnitudes sampled around the averages. */
  tails: TailModel;
  /** Coefficient of variation (σ / mean) of win and loss magnitudes when tails ≠ "none". */
  tailCv: number;
}

export interface BootstrapSource {
  kind: "bootstrap";
  /** Historical trade outcomes in R, resampled with replacement. */
  returnsR: ArrayLike<number>;
}

export type TradeSource = ParametricSource | BootstrapSource;

export interface SimConfig {
  source: TradeSource;
  /** Starting capital C0 in ₹. */
  startCapital: number;
  sizing: SizingModel;
  /** Fixed fractional: fraction of current equity risked per trade (0.01 = 1%). */
  riskFraction: number;
  /** Fixed ₹ risk per trade (non-compounding). */
  riskAmount: number;
  /** Cost per trade: in R (subtracted from every outcome) or as a fraction of equity. */
  drag: number;
  dragUnit: DragUnit;
  /** Halve risk while equity is more than `throttleDrawdown` below its running peak. */
  throttle: boolean;
  throttleDrawdown: number;
  /** Ruin = equity ≤ C0 × (1 − ruinDrawdown) at any point. */
  ruinDrawdown: number;
  trades: number;
  paths: number;
  seed: number;
  /** Raw paths returned for the fan background (default 80). */
  samplePaths?: number;
  /** Maximum points per curve; percentiles are taken at evenly spaced trade numbers (default 250). */
  maxPoints?: number;
  /** Bins for the max-drawdown histogram (default 40). */
  histBins?: number;
}

export interface Kelly {
  /** Full Kelly f* = p − (1 − p) / (W / L), uncapped (may be negative). */
  full: number;
  /** Capped at 0 when there is no edge. */
  half: number;
  quarter: number;
  hasEdge: boolean;
  /**
   * Full Kelly as "risk per trade" in this engine's units (equity lost on a −1R trade): f* / L.
   * Equals `full` when the average loss is 1R.
   */
  riskFraction: number;
}

export interface EdgeStats {
  winRate: number;
  avgWinR: number;
  avgLossR: number;
  /** Expected R per trade after R-denominated costs. */
  expectancyR: number;
  kelly: Kelly;
}

export interface Percentiles {
  p5: Float64Array;
  p25: Float64Array;
  p50: Float64Array;
  p75: Float64Array;
  p95: Float64Array;
}

export interface SimResult {
  /** Trade number of each curve point (0 … trades). */
  steps: Int32Array;
  percentiles: Percentiles;
  /** `sampleCount` raw paths, each `steps.length` long, stored back to back. */
  samples: Float64Array;
  sampleCount: number;
  ruinLevel: number;
  riskOfRuin: number;
  /** Share of paths that hit zero equity. */
  bustRate: number;
  maxDrawdown: {
    mean: number;
    p50: number;
    p95: number;
    p99: number;
    /** Histogram: bin i covers [edges[i], edges[i+1]). Fractions, 0…1. */
    edges: Float64Array;
    counts: Int32Array;
  };
  probProfit: number;
  medianEnd: number;
  meanEnd: number;
  medianReturn: number;
  /** Median geometric growth per trade, (medianEnd / C0)^(1/T) − 1. */
  medianGrowthPerTrade: number;
  edge: EdgeStats;
  paths: number;
  trades: number;
  seed: number;
  elapsedMs: number;
}

export interface SweepPoint {
  riskFraction: number;
  medianGrowthPerTrade: number;
  riskOfRuin: number;
  medianEnd: number;
}

// ---------------------------------------------------------------------------------------------------------
// Kelly & edge statistics
// ---------------------------------------------------------------------------------------------------------

/**
 * Kelly criterion for a binary bet: win W, lose L (both R, L > 0), win probability p.
 * f* = p − (1 − p) / (W / L). Negative or zero means no statistical edge; half and quarter are capped at 0.
 */
export function kellyCriterion(p: number, avgWin: number, avgLoss: number): Kelly {
  const q = 1 - p;
  let full: number;
  if (!(avgWin > 0)) full = p >= 1 ? 0 : -Infinity; // nothing to win
  else if (!(avgLoss > 0)) full = q > 0 ? p : 1; // losses cost nothing: b = ∞
  else if (q <= 0) full = 1;
  else full = p - q / (avgWin / avgLoss);
  const hasEdge = full > 0;
  const capped = hasEdge ? full : 0;
  return {
    full,
    half: 0.5 * capped,
    quarter: 0.25 * capped,
    hasEdge,
    riskFraction: hasEdge ? capped / (avgLoss > 0 ? avgLoss : 1) : 0,
  };
}

/** Win rate, average win / loss and expectancy of a trade source, after R-denominated costs. */
export function edgeStats(source: TradeSource, drag = 0, dragUnit: DragUnit = "R"): EdgeStats {
  const d = dragUnit === "R" ? drag : 0;
  if (source.kind === "parametric") {
    const p = clamp01(source.winRate);
    const w = Math.max(0, source.avgWinR - d);
    const l = source.avgLossR + d;
    const expectancyR = p * source.avgWinR - (1 - p) * source.avgLossR - d;
    return { winRate: p, avgWinR: w, avgLossR: l, expectancyR, kelly: kellyCriterion(p, w, l) };
  }
  const r = source.returnsR;
  let wins = 0,
    sumW = 0,
    losses = 0,
    sumL = 0,
    sum = 0;
  for (let i = 0; i < r.length; i++) {
    const x = r[i] - d;
    sum += x;
    if (x > 0) {
      wins++;
      sumW += x;
    } else if (x < 0) {
      losses++;
      sumL -= x;
    }
  }
  const n = r.length;
  const p = n ? wins / n : 0;
  const w = wins ? sumW / wins : 0;
  const l = losses ? sumL / losses : 0;
  return { winRate: p, avgWinR: w, avgLossR: l, expectancyR: n ? sum / n : 0, kelly: kellyCriterion(p, w, l) };
}

// ---------------------------------------------------------------------------------------------------------
// Simulation core
// ---------------------------------------------------------------------------------------------------------

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

interface CoreOut {
  ending: Float64Array;
  maxDD: Float64Array;
  ruined: number;
  bust: number;
  steps?: Int32Array;
  pct?: Percentiles;
  samples?: Float64Array;
  sampleCount?: number;
}

/** Checkpoint trade numbers: 0, s, 2s, … and always the last trade, with at most ~maxPoints entries. */
export function checkpoints(trades: number, maxPoints: number): Int32Array {
  const stride = Math.max(1, Math.ceil(trades / Math.max(1, maxPoints - 1)));
  const out: number[] = [];
  for (let t = 0; t < trades; t += stride) out.push(t);
  out.push(trades);
  return Int32Array.from(out);
}

/** Linear-interpolated percentile (type 7) of an ascending-sorted array. q in 0…1. */
export function sortedPercentile(sorted: ArrayLike<number>, q: number, n = sorted.length): number {
  if (n === 0) return NaN;
  const h = (n - 1) * clamp01(q);
  const lo = Math.floor(h);
  const hi = Math.min(n - 1, lo + 1);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

const PCT_QS = [0.05, 0.25, 0.5, 0.75, 0.95];

/** Hoare quickselect: afterwards a[k] is the k-th smallest of a[lo..hi], smaller ones left of it, larger right. */
function quickselect(a: Float64Array, lo: number, hi: number, k: number): void {
  while (hi > lo) {
    if (hi - lo < 16) {
      for (let i = lo + 1; i <= hi; i++) {
        const v = a[i];
        let j = i - 1;
        while (j >= lo && a[j] > v) {
          a[j + 1] = a[j];
          j--;
        }
        a[j + 1] = v;
      }
      return;
    }
    const mid = (lo + hi) >> 1;
    if (a[mid] < a[lo]) swap(a, mid, lo);
    if (a[hi] < a[lo]) swap(a, hi, lo);
    if (a[hi] < a[mid]) swap(a, hi, mid);
    const pivot = a[mid];
    let i = lo,
      j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) {
        swap(a, i, j);
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return;
  }
}

function swap(a: Float64Array, i: number, j: number) {
  const t = a[i];
  a[i] = a[j];
  a[j] = t;
}

function multiSelect(a: Float64Array, lo: number, hi: number, ranks: number[], rlo: number, rhi: number): void {
  if (rlo > rhi || lo > hi) return;
  const mid = (rlo + rhi) >> 1;
  const k = ranks[mid];
  quickselect(a, lo, hi, k);
  multiSelect(a, lo, k - 1, ranks, rlo, mid - 1);
  multiSelect(a, k + 1, hi, ranks, mid + 1, rhi);
}

/**
 * Type-7 percentiles of `a` (any order) in O(n) expected time, without a full sort. Reorders `a`.
 * Same values as `sortedPercentile` on a sorted copy.
 */
export function percentilesInPlace(a: Float64Array, qs: readonly number[], out: Float64Array = new Float64Array(qs.length)): Float64Array {
  const n = a.length;
  if (n === 0) return out.fill(NaN);
  const set = new Set<number>();
  for (const q of qs) {
    const lo = Math.floor((n - 1) * clamp01(q));
    set.add(lo);
    if (lo + 1 < n) set.add(lo + 1);
  }
  const ranks = [...set].sort((x, y) => x - y);
  multiSelect(a, 0, n - 1, ranks, 0, ranks.length - 1);
  qs.forEach((q, idx) => {
    const h = (n - 1) * clamp01(q);
    const lo = Math.floor(h);
    const hi = Math.min(n - 1, lo + 1);
    out[idx] = a[lo] + (h - lo) * (a[hi] - a[lo]);
  });
  return out;
}

/** Acklam's rational approximation of the standard normal quantile (relative error < 1.2e-9). */
export function normInv(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

const TABLE_BITS = 14;
const TABLE_SIZE = 1 << TABLE_BITS;
const TABLE_SHIFT = 32 - TABLE_BITS;

/**
 * Fat-tail magnitudes as quantile tables (16,384 equal-probability levels), so a draw is one uniform and one
 * array read instead of Box–Muller plus exp. Each table is rescaled so its mean is exactly the requested
 * average, which keeps expectancy unchanged (and undoes the bias from clipping normal draws at zero).
 */
export function magnitudeTables(model: Exclude<TailModel, "none">, avgWin: number, avgLoss: number, cv: number) {
  const make = (mean: number) => {
    const t = new Float64Array(TABLE_SIZE);
    if (!(mean > 0)) return t;
    const s2 = Math.log(1 + cv * cv);
    const s = Math.sqrt(s2);
    let sum = 0;
    for (let j = 0; j < TABLE_SIZE; j++) {
      const z = normInv((j + 0.5) / TABLE_SIZE);
      const m = model === "lognormal" ? Math.exp(-s2 / 2 + s * z) : Math.max(0, 1 + cv * z);
      t[j] = m;
      sum += m;
    }
    const k = (mean * TABLE_SIZE) / sum;
    for (let j = 0; j < TABLE_SIZE; j++) t[j] *= k;
    return t;
  };
  return { win: make(avgWin), loss: make(avgLoss) };
}

function runCore(cfg: SimConfig, record: boolean): CoreOut {
  const N = Math.max(1, Math.floor(cfg.paths));
  const T = Math.max(1, Math.floor(cfg.trades));
  const C0 = cfg.startCapital;
  const src = cfg.source;
  const ruinLevel = C0 * (1 - clamp01(cfg.ruinDrawdown));
  const dragR = cfg.dragUnit === "R" ? cfg.drag : 0;
  const dragEq = cfg.dragUnit === "pctEquity" ? clamp01(cfg.drag) : 0;
  const fractional = cfg.sizing === "fractional";
  const f = Math.max(0, cfg.riskFraction);
  const amount = Math.max(0, cfg.riskAmount);
  const throttleDD = cfg.throttle ? clamp01(cfg.throttleDrawdown) : Infinity;

  // Trade outcome model, resolved once.
  const isBoot = src.kind === "bootstrap";
  let boot = isBoot ? Float64Array.from(src.returnsR) : new Float64Array(0);
  const bootN = boot.length;
  if (isBoot && bootN === 0) boot = new Float64Array(1);
  const p = isBoot ? 0 : clamp01(src.winRate);
  const W = isBoot ? 0 : Math.max(0, src.avgWinR);
  const L = isBoot ? 0 : Math.max(0, src.avgLossR);
  const tables = isBoot || src.tails === "none" ? null : magnitudeTables(src.tails, W, L, Math.max(0, src.tailCv));

  const ending = new Float64Array(N);
  const maxDD = new Float64Array(N);
  let ruinedCount = 0;
  let bustCount = 0;

  // Recording: equity at each checkpoint for every path, stored checkpoint-major so each column is contiguous.
  const steps = record ? checkpoints(T, cfg.maxPoints ?? 250) : undefined;
  const K = steps ? steps.length : 0;
  const grid = record ? new Float64Array(K * N) : undefined;
  const S = record ? Math.min(N, Math.max(0, Math.floor(cfg.samplePaths ?? 80))) : 0;

  // Path-major loop: all per-path state lives in locals, which is several times faster than stepping
  // every path in lock-step through typed arrays.
  for (let i = 0; i < N; i++) {
    let st = pathSeed(cfg.seed >>> 0, i);
    let e = C0;
    let pk = C0;
    let mdd = 0;
    let ruined = C0 <= ruinLevel + 1e-9;
    let cp = 1;
    let nextCp = steps && K > 1 ? steps[1] : -1;
    if (grid) grid[i] = C0;
    for (let t = 1; t <= T; t++) {
      // Mulberry32, inlined. Every trade consumes the same number of draws whatever the sizing,
      // so a locked seed replays identical trade sequences.
      st = (st + 0x6d2b79f5) | 0;
      let z = Math.imul(st ^ (st >>> 15), 1 | st);
      z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
      const u = ((z ^ (z >>> 14)) >>> 0) / 4294967296;
      let r: number;
      if (isBoot) r = boot[(u * bootN) | 0];
      else if (!tables) r = u < p ? W : -L;
      else {
        st = (st + 0x6d2b79f5) | 0;
        let y = Math.imul(st ^ (st >>> 15), 1 | st);
        y = (y + Math.imul(y ^ (y >>> 7), 61 | y)) ^ y;
        const j = ((y ^ (y >>> 14)) >>> 0) >>> TABLE_SHIFT;
        r = u < p ? tables.win[j] : -tables.loss[j];
      }
      if (e > 0) {
        let risk = fractional ? f * e : amount < e ? amount : e;
        if ((pk - e) > throttleDD * pk) risk *= 0.5;
        e += risk * (r - dragR);
        if (dragEq > 0) e -= e * dragEq;
        if (e <= 1e-9) {
          e = 0;
          bustCount++;
        }
        if (e > pk) pk = e;
        else if (pk - e > mdd * pk) mdd = (pk - e) / pk;
        if (!ruined && e <= ruinLevel + 1e-9) ruined = true;
      }
      if (t === nextCp) {
        grid![cp * N + i] = e;
        cp++;
        nextCp = cp < K ? steps![cp] : -1;
      }
    }
    ending[i] = e;
    maxDD[i] = mdd;
    if (ruined) {
      ruinedCount++;
    }
  }

  let pct: Percentiles | undefined;
  let samples: Float64Array | undefined;
  if (record && grid && steps) {
    pct = { p5: new Float64Array(K), p25: new Float64Array(K), p50: new Float64Array(K), p75: new Float64Array(K), p95: new Float64Array(K) };
    samples = new Float64Array(S * K);
    const out = new Float64Array(PCT_QS.length);
    for (let k = 0; k < K; k++) {
      const col = grid.subarray(k * N, (k + 1) * N);
      for (let s = 0; s < S; s++) samples[s * K + k] = col[s];
      percentilesInPlace(col, PCT_QS, out);
      pct.p5[k] = out[0];
      pct.p25[k] = out[1];
      pct.p50[k] = out[2];
      pct.p75[k] = out[3];
      pct.p95[k] = out[4];
    }
  }

  return { ending, maxDD, ruined: ruinedCount, bust: bustCount, steps, pct, samples, sampleCount: S };

}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** Run the full simulation: percentile bands, sample paths, ruin, drawdown and profitability statistics. */
export function simulate(cfg: SimConfig): SimResult {
  const t0 = now();
  const N = Math.max(1, Math.floor(cfg.paths));
  const T = Math.max(1, Math.floor(cfg.trades));
  const C0 = cfg.startCapital;
  const core = runCore(cfg, true);

  const ending = core.ending.slice().sort();
  const dd = core.maxDD.slice().sort();
  let sumDD = 0;
  for (let i = 0; i < N; i++) sumDD += dd[i];
  let sumEnd = 0;
  let profit = 0;
  for (let i = 0; i < N; i++) {
    sumEnd += ending[i];
    if (ending[i] > C0) profit++;
  }
  const medianEnd = sortedPercentile(ending, 0.5);

  // Histogram over [0, max] rounded up to a whole percent (at least 5%), so the bins have clean edges.
  const bins = Math.max(1, Math.floor(cfg.histBins ?? 40));
  const top = Math.min(1, Math.max(0.05, Math.ceil(dd[N - 1] * 100 + 1e-9) / 100));
  const edges = new Float64Array(bins + 1);
  for (let b = 0; b <= bins; b++) edges[b] = (top * b) / bins;
  const counts = new Int32Array(bins);
  for (let i = 0; i < N; i++) counts[Math.min(bins - 1, Math.floor((dd[i] / top) * bins))]++;

  return {
    steps: core.steps!,
    percentiles: core.pct!,
    samples: core.samples!,
    sampleCount: core.sampleCount!,
    ruinLevel: C0 * (1 - clamp01(cfg.ruinDrawdown)),
    riskOfRuin: core.ruined / N,
    bustRate: core.bust / N,
    maxDrawdown: {
      mean: sumDD / N,
      p50: sortedPercentile(dd, 0.5),
      p95: sortedPercentile(dd, 0.95),
      p99: sortedPercentile(dd, 0.99),
      edges,
      counts,
    },
    probProfit: profit / N,
    medianEnd,
    meanEnd: sumEnd / N,
    medianReturn: medianEnd / C0 - 1,
    medianGrowthPerTrade: growth(medianEnd, C0, T),
    edge: edgeStats(cfg.source, cfg.drag, cfg.dragUnit),
    paths: N,
    trades: T,
    seed: cfg.seed >>> 0,
    elapsedMs: now() - t0,
  };
}

const growth = (end: number, c0: number, T: number) => (end > 0 && c0 > 0 ? Math.pow(end / c0, 1 / T) - 1 : -1);

// ---------------------------------------------------------------------------------------------------------
// Position-sizing sensitivity sweep
// ---------------------------------------------------------------------------------------------------------

/**
 * Risk-per-trade levels for the sweep: 0.25% up to 2 × full Kelly (at least 1%, at most 100%), extended so the
 * current choice is on the chart. With no edge, the sweep goes to 5% (or past the current risk).
 */
export function sweepLevels(kellyRisk: number, current: number, count = 24): number[] {
  const lo = 0.0025;
  let hi = kellyRisk > 0 ? Math.max(2 * kellyRisk, 0.01) : 0.05;
  if (current * 1.15 > hi) hi = current * 1.15;
  hi = Math.min(1, Math.max(hi, lo * 2));
  const out: number[] = [];
  for (let k = 0; k < count; k++) out.push(lo + ((hi - lo) * k) / (count - 1));
  return out;
}

/**
 * Fixed-fractional sweep across risk levels with common random numbers (same seed, same trade sequences),
 * so differences between levels come from sizing alone. Uses at most `pathsCap` paths per level and keeps
 * total work near `budget` trade-steps.
 */
export function sensitivitySweep(cfg: SimConfig, levels?: number[], pathsCap = 2000, budget = 1e7): SweepPoint[] {
  const T = Math.max(1, Math.floor(cfg.trades));
  const edge = edgeStats(cfg.source, cfg.drag, cfg.dragUnit);
  const current = cfg.sizing === "fractional" ? cfg.riskFraction : cfg.riskAmount / cfg.startCapital;
  const lv = levels ?? sweepLevels(edge.kelly.riskFraction, current);
  const paths = Math.max(200, Math.min(pathsCap, Math.floor(cfg.paths), Math.floor(budget / (lv.length * T))));
  return lv.map((riskFraction) => {
    const core = runCore({ ...cfg, sizing: "fractional", riskFraction, paths }, false);
    const end = core.ending.sort();
    const medianEnd = sortedPercentile(end, 0.5);
    return { riskFraction, medianEnd, medianGrowthPerTrade: growth(medianEnd, cfg.startCapital, T), riskOfRuin: core.ruined / paths };
  });
}

// ---------------------------------------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------------------------------------

export const STRATEGY_PRESETS = [
  { id: "trend", label: "Trend Follower", winRate: 0.4, avgWinR: 2.5, note: "Low hit rate, big winners" },
  { id: "swing", label: "Swing Momentum", winRate: 0.54, avgWinR: 1.8, note: "Balanced swing profile" },
  { id: "meanrev", label: "Mean Reversion", winRate: 0.68, avgWinR: 0.85, note: "High hit rate, small winners" },
  { id: "negative", label: "Negative Edge", winRate: 0.45, avgWinR: 1.0, note: "Shows inevitable ruin" },
] as const;
export type PresetId = (typeof STRATEGY_PRESETS)[number]["id"];
