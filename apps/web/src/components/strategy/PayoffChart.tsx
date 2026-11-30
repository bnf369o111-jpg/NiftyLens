"use client";

import { useId, useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from "recharts";
import { fmtExpiry, fmtInt, fmtPnl, fmtPnlFull, fmtPrice } from "@/lib/format";
import { niceStep, ticksFor } from "@/lib/chart";
import type { StrategyAnalysis } from "@/lib/types";

// Tokens (globals.css). Recharts needs literal values for SVG attributes.
const C = {
  up: "#22c55e",
  down: "#ef4444",
  target: "#4f8cff",
  spot: "#fbbf24",
  grid: "#232c3d",
  axis: "#7d8aa3",
  zero: "#4a5670",
};

type Zoom = 1 | 2 | 0; // ±σ multiples; 0 = full range from the API
const ZOOMS: { k: Zoom; label: string }[] = [
  { k: 1, label: "±1σ" },
  { k: 2, label: "±2σ" },
  { k: 0, label: "Full" },
];

interface Row {
  spot: number;
  expiry: number;
  target: number;
}

const pnlTone = (n: number) => (n > 0 ? "text-up" : n < 0 ? "text-down" : "text-fg");

function PayoffTooltip({ active, payload, spot, targetLabel }: TooltipContentProps<number, string> & { spot: number; targetLabel: string }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload as Row;
  const pct = ((row.spot - spot) / spot) * 100;
  return (
    <div className="num min-w-44 rounded-lg border border-line bg-panel/95 px-3 py-2 text-xs shadow-xl">
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <span className="font-semibold text-fg">{fmtPrice(row.spot)}</span>
        <span className="text-muted">{`${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`}</span>
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-1.5 text-muted">
          <span className="h-0.5 w-3 rounded" style={{ background: row.expiry >= 0 ? C.up : C.down }} />
          At expiry
        </span>
        <span className={pnlTone(row.expiry)}>{fmtPnlFull(row.expiry)}</span>
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-1.5 text-muted">
          <span className="h-0.5 w-3 rounded" style={{ background: C.target }} />
          {targetLabel}
        </span>
        <span className={pnlTone(row.target)}>{fmtPnlFull(row.target)}</span>
      </div>
    </div>
  );
}

export function PayoffChart({ data, height = 340 }: { data: StrategyAnalysis; height?: number }) {
  const uid = useId().replace(/:/g, "");
  const [zoom, setZoom] = useState<Zoom>(2);

  const sigmaMove = (data.pop_iv / 100) * Math.sqrt(Math.max(data.days_to_expiry, 0.01) / 365);
  const oneSd: [number, number] = [data.spot * Math.exp(-sigmaMove), data.spot * Math.exp(sigmaMove)];
  const targetDays = data.target.days_forward;
  const targetLabel =
    targetDays > 0.001
      ? `On ${new Date(data.target.datetime).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" })}`
      : "Today (T+0)";

  const rows: Row[] = useMemo(() => {
    const all = data.payoff.spots.map((s, i) => ({ spot: s, expiry: data.payoff.expiry[i], target: data.payoff.target[i] }));
    if (zoom === 0) return all;
    // Window of ±kσ around spot, widened to keep every strike and breakeven in view.
    const strikes = data.legs.map((l) => l.strike);
    const keep = [...strikes, ...data.metrics.breakevens, data.target.spot];
    const pad = data.spot * 0.004;
    const lo = Math.min(data.spot * Math.exp(-zoom * sigmaMove), ...keep.map((x) => x - pad));
    const hi = Math.max(data.spot * Math.exp(zoom * sigmaMove), ...keep.map((x) => x + pad));
    const sub = all.filter((r) => r.spot >= lo && r.spot <= hi);
    return sub.length > 10 ? sub : all;
  }, [data, zoom, sigmaMove]);

  // Split colouring at P&L = 0: gradients in the bounding box of the expiry series.
  const max = Math.max(...rows.map((r) => r.expiry));
  const min = Math.min(...rows.map((r) => r.expiry));
  const off = max <= 0 ? 0 : min >= 0 ? 1 : max / (max - min);
  const yAll = rows.flatMap((r) => [r.expiry, r.target]);
  const yLo = Math.min(0, ...yAll);
  const yHi = Math.max(0, ...yAll);
  const yStep = niceStep((yHi - yLo) * 1.1 || 100, 5);
  const yDomain: [number, number] = [Math.floor((yLo - (yHi - yLo) * 0.04) / yStep) * yStep, Math.ceil((yHi + (yHi - yLo) * 0.04) / yStep) * yStep];
  const yTicks = ticksFor(yDomain[0], yDomain[1], yStep);
  const xDomain: [number, number] = [rows[0].spot, rows[rows.length - 1].spot];
  const xTicks = ticksFor(xDomain[0], xDomain[1], niceStep(xDomain[1] - xDomain[0], 6));
  const inView = (x: number) => x >= xDomain[0] && x <= xDomain[1];
  const showTarget = Math.abs(data.target.spot - data.spot) > 0.01;

  return (
    <figure className="flex flex-col" aria-label="Strategy payoff chart">
      <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 pb-2 text-[11px] text-muted">
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded" style={{ background: `linear-gradient(90deg, ${C.down} 50%, ${C.up} 50%)` }} />
          At expiry ({fmtExpiry(data.expiry)})
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded" style={{ background: C.target }} />
          {targetLabel}
          {data.target.iv_shift !== 0 && ` · IV ${data.target.iv_shift > 0 ? "+" : ""}${data.target.iv_shift} pts`}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-0 border-l border-dashed" style={{ borderColor: C.spot }} />
          Spot
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-3 rounded-sm bg-white/[0.06]" />
          ±1σ to expiry
        </span>
        <div className="ml-auto flex overflow-hidden rounded border border-line" role="group" aria-label="Zoom">
          {ZOOMS.map((z) => (
            <button
              key={z.k}
              type="button"
              aria-pressed={zoom === z.k}
              onClick={() => setZoom(z.k)}
              className={`px-2 py-0.5 ${zoom === z.k ? "bg-panel-2 text-fg" : "hover:text-fg"}`}
            >
              {z.label}
            </button>
          ))}
        </div>
      </figcaption>

      <div style={{ height }} className="num text-[10px]">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 18, right: 12, bottom: 4, left: 4 }}>
            <defs>
              <linearGradient id={`${uid}-stroke`} x1="0" y1="0" x2="0" y2="1">
                <stop offset={off} stopColor={C.up} />
                <stop offset={off} stopColor={C.down} />
              </linearGradient>
              <linearGradient id={`${uid}-fill`} x1="0" y1="0" x2="0" y2="1">
                <stop offset={0} stopColor={C.up} stopOpacity={0.28} />
                <stop offset={off} stopColor={C.up} stopOpacity={0.06} />
                <stop offset={off} stopColor={C.down} stopOpacity={0.06} />
                <stop offset={1} stopColor={C.down} stopOpacity={0.28} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={C.grid} strokeDasharray="2 4" vertical={false} />
            <XAxis
              dataKey="spot"
              type="number"
              domain={xDomain}
              allowDataOverflow
              ticks={xTicks}
              tickFormatter={(v: number) => fmtInt(v)}
              tick={{ fill: C.axis }}
              tickLine={false}
              axisLine={{ stroke: C.grid }}
              minTickGap={28}
            />
            <YAxis
              domain={yDomain}
              allowDataOverflow
              ticks={yTicks}
              tickFormatter={(v: number) => fmtPnl(v, false)}
              tick={{ fill: C.axis }}
              tickLine={false}
              axisLine={false}
              width={58}
            />
            <ReferenceArea x1={Math.max(oneSd[0], xDomain[0])} x2={Math.min(oneSd[1], xDomain[1])} fill="#ffffff" fillOpacity={0.035} ifOverflow="hidden" />
            <ReferenceLine y={0} stroke={C.zero} />
            <Area
              type="linear"
              dataKey="expiry"
              baseValue={0}
              stroke={`url(#${uid}-stroke)`}
              strokeWidth={2}
              fill={`url(#${uid}-fill)`}
              isAnimationActive={false}
              activeDot={{ r: 4, stroke: "#0b0e14", strokeWidth: 2, fill: "#e6ebf5" }}
            />
            <Line
              type="monotone"
              dataKey="target"
              stroke={C.target}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
              activeDot={{ r: 4, stroke: "#0b0e14", strokeWidth: 2, fill: C.target }}
            />
            <ReferenceLine
              x={data.spot}
              stroke={C.spot}
              strokeDasharray="4 3"
              label={{ value: `Spot ${fmtInt(data.spot)}`, position: "top", fill: C.spot, fontSize: 10 }}
            />
            {showTarget && inView(data.target.spot) && (
              <ReferenceLine
                x={data.target.spot}
                stroke={C.target}
                strokeDasharray="4 3"
                label={{ value: `Target ${fmtInt(data.target.spot)}`, position: "insideTopRight", fill: C.target, fontSize: 10 }}
              />
            )}
            {data.metrics.breakevens.filter(inView).map((b, i) => (
              <ReferenceDot
                key={b}
                x={b}
                y={0}
                r={4}
                fill="#0b0e14"
                stroke="#e6ebf5"
                strokeWidth={2}
                label={{ value: fmtInt(b), position: i % 2 ? "top" : "bottom", fill: "#e6ebf5", fontSize: 10, offset: 8 }}
              />
            ))}
            <Tooltip
              content={(p) => <PayoffTooltip {...(p as TooltipContentProps<number, string>)} spot={data.spot} targetLabel={targetLabel} />}
              cursor={{ stroke: "#7d8aa3", strokeDasharray: "3 3" }}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}
