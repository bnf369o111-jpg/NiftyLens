"use client";

import { useEffect, useRef, useState } from "react";
import { niceStep, ticksFor } from "@/lib/chart";
import { fmtInt, fmtLakh } from "@/lib/format";
import type { SimResult } from "@/lib/montecarlo/engine";

// Literal colours for Canvas (tokens from globals.css plus the lab's cyan).
export const MC = {
  up: "#22c55e",
  median: "#22d3ee",
  coral: "#f87171",
  ruin: "#ef4444",
  grid: "#232c3d",
  axis: "#7d8aa3",
  fg: "#e6ebf5",
  path: "rgba(148, 163, 196, 0.13)",
  band: "rgba(34, 211, 238, 0.10)",
  bandOuter: "rgba(34, 211, 238, 0.05)",
};

const PAD = { l: 64, r: 14, t: 12, b: 28 };

const rupees = (n: number) => `₹${fmtLakh(n)}`;

function logTicks(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
    for (const m of [1, 2, 5]) {
      const v = m * 10 ** e;
      if (v >= lo && v <= hi) out.push(v);
    }
  }
  if (out.length >= 3) return out;
  // Narrow range: round linear steps, still placed on the log scale.
  return ticksFor(lo, hi, niceStep(hi - lo, 4)).filter((v) => v > 0);
}

interface Hover {
  k: number;
  x: number;
}

export function FanChart({ result, startCapital, logScale }: { result: SimResult; startCapital: number; logScale: boolean }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<Hover | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { steps, percentiles: P, samples, sampleCount: S, ruinLevel } = result;
  const K = steps.length;
  const T = steps[K - 1];

  // Y domain from the 5th–95th band, the ruin line and the start; sample paths outside it are clipped.
  let lo = Math.min(ruinLevel, startCapital);
  let hi = startCapital;
  for (let k = 0; k < K; k++) {
    if (P.p5[k] < lo) lo = P.p5[k];
    if (P.p95[k] > hi) hi = P.p95[k];
  }
  if (logScale) {
    lo = Math.max(lo, startCapital * 1e-3, 1);
    lo /= 1.15;
    hi *= 1.15;
  } else {
    const pad = (hi - lo) * 0.06;
    lo = Math.max(0, lo - pad);
    hi += pad;
  }
  if (hi <= lo) hi = lo + 1;
  const yTicks = logScale ? logTicks(lo, hi) : ticksFor(lo, hi, niceStep(hi - lo, 5));
  const xTicks = ticksFor(0, T, niceStep(T, 6));

  const plotW = Math.max(1, size.w - PAD.l - PAD.r);
  const plotH = Math.max(1, size.h - PAD.t - PAD.b);
  const xOf = (t: number) => PAD.l + (t / T) * plotW;
  const yOf = (v: number) => {
    if (logScale) {
      const lv = Math.log(Math.max(v, lo * 0.5));
      return PAD.t + (1 - (lv - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * plotH;
    }
    return PAD.t + (1 - (v - lo) / (hi - lo)) * plotH;
  };

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || size.w === 0) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = size.w * dpr;
    cv.height = size.h * dpr;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";

    // Grid + axes
    ctx.strokeStyle = MC.grid;
    ctx.lineWidth = 1;
    ctx.fillStyle = MC.axis;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const v of yTicks) {
      const y = Math.round(yOf(v)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(PAD.l, y);
      ctx.lineTo(PAD.l + plotW, y);
      ctx.stroke();
      ctx.fillText(rupees(v), PAD.l - 6, y);
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const t of xTicks) ctx.fillText(fmtInt(t), xOf(t), PAD.t + plotH + 8);

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.l, PAD.t, plotW, plotH);
    ctx.clip();

    const band = (a: Float64Array, b: Float64Array, fill: string) => {
      ctx.beginPath();
      for (let k = 0; k < K; k++) ctx.lineTo(xOf(steps[k]), yOf(a[k]));
      for (let k = K - 1; k >= 0; k--) ctx.lineTo(xOf(steps[k]), yOf(b[k]));
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    };
    band(P.p5, P.p95, MC.bandOuter);
    band(P.p25, P.p75, MC.band);

    // Sample paths
    ctx.strokeStyle = MC.path;
    ctx.lineWidth = 1;
    for (let s = 0; s < S; s++) {
      ctx.beginPath();
      for (let k = 0; k < K; k++) ctx.lineTo(xOf(steps[k]), yOf(samples[s * K + k]));
      ctx.stroke();
    }

    // Ruin threshold
    if (ruinLevel > 0 || !logScale) {
      const y = Math.round(yOf(ruinLevel)) + 0.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = MC.ruin;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(PAD.l, y);
      ctx.lineTo(PAD.l + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // Starting capital
    ctx.strokeStyle = "rgba(230,235,245,0.25)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.l, Math.round(yOf(startCapital)) + 0.5);
    ctx.lineTo(PAD.l + plotW, Math.round(yOf(startCapital)) + 0.5);
    ctx.stroke();

    const line = (a: Float64Array, color: string, w: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.lineJoin = "round";
      ctx.beginPath();
      for (let k = 0; k < K; k++) ctx.lineTo(xOf(steps[k]), yOf(a[k]));
      ctx.stroke();
    };
    line(P.p95, MC.up, 2);
    line(P.p5, MC.coral, 2);
    line(P.p50, MC.median, 2.5);
    ctx.restore();

    // Ruin label
    ctx.fillStyle = MC.ruin;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    const ry = yOf(ruinLevel);
    if (ry > PAD.t + 10 && ry < PAD.t + plotH) ctx.fillText(`Ruin ${rupees(ruinLevel)}`, PAD.l + 6, ry - 3);

    // Hover crosshair
    if (hover) {
      const x = xOf(steps[hover.k]);
      ctx.strokeStyle = "rgba(230,235,245,0.4)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, PAD.t);
      ctx.lineTo(Math.round(x) + 0.5, PAD.t + plotH);
      ctx.stroke();
      for (const [a, c] of [
        [P.p95, MC.up],
        [P.p50, MC.median],
        [P.p5, MC.coral],
      ] as const) {
        ctx.beginPath();
        ctx.arc(x, yOf(a[hover.k]), 4, 0, Math.PI * 2);
        ctx.fillStyle = c;
        ctx.fill();
        ctx.strokeStyle = "#121722";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, size, logScale, hover, startCapital]);

  const onMove = (e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const px = e.clientX - rect.left;
    if (px < PAD.l - 4 || px > PAD.l + plotW + 4) return setHover(null);
    const t = ((px - PAD.l) / plotW) * T;
    // Nearest checkpoint (steps are evenly spaced except possibly the last).
    let k = 0;
    let best = Infinity;
    for (let i = 0; i < K; i++) {
      const d = Math.abs(steps[i] - t);
      if (d < best) {
        best = d;
        k = i;
      }
    }
    setHover({ k, x: xOf(steps[k]) });
  };

  const tip = hover
    ? [
        { label: "95th pct", v: P.p95[hover.k], c: MC.up },
        { label: "75th pct", v: P.p75[hover.k], c: "rgba(34,211,238,0.5)" },
        { label: "Median", v: P.p50[hover.k], c: MC.median },
        { label: "25th pct", v: P.p25[hover.k], c: "rgba(34,211,238,0.5)" },
        { label: "5th pct", v: P.p5[hover.k], c: MC.coral },
      ]
    : null;

  return (
    <div ref={wrapRef} className="relative h-full w-full touch-pan-y" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full"
        role="img"
        aria-label={`Equity fan chart over ${T} trades: median ${rupees(P.p50[K - 1])}, 5th percentile ${rupees(P.p5[K - 1])}, 95th percentile ${rupees(P.p95[K - 1])}`}
      />
      {hover && tip && (
        <div
          className="num pointer-events-none absolute top-2 z-10 min-w-48 rounded-lg border border-line bg-panel/95 px-3 py-2 text-xs shadow-xl"
          style={hover.x > size.w / 2 ? { right: size.w - hover.x + 12 } : { left: hover.x + 12 }}
        >
          <div className="mb-1 font-semibold text-fg">Trade #{fmtInt(steps[hover.k])}</div>
          {tip.map((r) => (
            <div key={r.label} className="flex justify-between gap-4">
              <span className="flex items-center gap-1.5 text-muted">
                <span className="h-0.5 w-3 rounded" style={{ background: r.c }} />
                {r.label}
              </span>
              <span className={r.v < startCapital ? "text-down" : "text-fg"}>₹{fmtInt(Math.round(r.v))}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
