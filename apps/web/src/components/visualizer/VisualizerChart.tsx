"use client";

import { memo, useId } from "react";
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
import { niceStep, ticksFor } from "@/lib/chart";
import { fmtInt, fmtPnl, fmtPnlFull, fmtPrice } from "@/lib/format";
import type { CurvePoint } from "@/lib/options/portfolio";
import { pnlTone } from "./controls";

// Tokens from globals.css: Recharts needs literal colours for SVG attributes.
const C = {
  up: "#22c55e",
  down: "#ef4444",
  sim: "#4f8cff",
  spot: "#fbbf24",
  grid: "#232c3d",
  axis: "#7d8aa3",
  zero: "#4a5670",
};

const g = (n: number, d = 2) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(d)}`;

function ChartTooltip({ active, payload, spot, simLabel }: TooltipContentProps<number, string> & { spot: number; simLabel: string }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload as CurvePoint;
  const pct = ((p.spot - spot) / spot) * 100;
  return (
    <div className="num min-w-52 rounded-lg border border-line bg-panel/95 px-3 py-2 text-xs shadow-xl">
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <span className="font-semibold text-fg">{fmtPrice(p.spot)}</span>
        <span className="text-muted">{`${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`}</span>
      </div>
      <div className="flex justify-between gap-3">
        <span className="flex items-center gap-1.5 text-muted">
          <span className="h-0.5 w-3 rounded" style={{ background: p.expiry >= 0 ? C.up : C.down }} />
          At expiry
        </span>
        <span className={pnlTone(p.expiry)}>{fmtPnlFull(p.expiry)}</span>
      </div>
      <div className="flex justify-between gap-3">
        <span className="flex items-center gap-1.5 text-muted">
          <span className="h-0 w-3 border-t-2 border-dashed" style={{ borderColor: C.sim }} />
          {simLabel}
        </span>
        <span className={pnlTone(p.sim)}>{fmtPnlFull(p.sim)}</span>
      </div>
      <div className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 border-t border-line pt-1.5 text-[11px]">
        <span className="text-muted">Δ Delta</span>
        <span className="text-right">{g(p.delta)}</span>
        <span className="text-muted">Γ Gamma</span>
        <span className="text-right">{g(p.gamma, 4)}</span>
        <span className="text-muted">Θ Theta/day</span>
        <span className="text-right">{fmtPnlFull(p.theta)}</span>
        <span className="text-muted">ν Vega/1%</span>
        <span className="text-right">{fmtPnlFull(p.vega)}</span>
        <span className="text-muted">ρ Rho/1%</span>
        <span className="text-right">{fmtPnlFull(p.rho)}</span>
      </div>
    </div>
  );
}

interface Props {
  curve: CurvePoint[];
  initialSpot: number;
  simSpot: number;
  breakevens: number[];
  simLabel: string;
  /** Centre and size of one standard deviation for the ±1σ / ±2σ bands (0 hides them). */
  sdCenter: number;
  sd: number;
  height?: number;
}

/** Expiration payoff (solid, green/red split at zero) and the simulated T+N curve (dashed). */
export const VisualizerChart = memo(function VisualizerChart({ curve, initialSpot, simSpot, breakevens, simLabel, sdCenter, sd, height = 360 }: Props) {
  const uid = useId().replace(/:/g, "");
  if (!curve.length) return null;

  const max = Math.max(...curve.map((r) => r.expiry));
  const min = Math.min(...curve.map((r) => r.expiry));
  const off = max <= 0 ? 0 : min >= 0 ? 1 : max / (max - min);
  const ys = curve.flatMap((r) => [r.expiry, r.sim]);
  const yLo = Math.min(0, ...ys);
  const yHi = Math.max(0, ...ys);
  const span = yHi - yLo || Math.max(Math.abs(yHi), 100);
  const yStep = niceStep(span * 1.1, 5);
  const yDomain: [number, number] = [Math.floor((yLo - span * 0.04) / yStep) * yStep, Math.ceil((yHi + span * 0.04) / yStep) * yStep];
  const xDomain: [number, number] = [curve[0].spot, curve[curve.length - 1].spot];
  const inView = (x: number) => x >= xDomain[0] && x <= xDomain[1];
  const moved = Math.abs(simSpot - initialSpot) > initialSpot * 1e-6;

  return (
    <div style={{ height }} className="num text-[10px]">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={curve} margin={{ top: 18, right: 12, bottom: 4, left: 4 }}>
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
            ticks={ticksFor(xDomain[0], xDomain[1], niceStep(xDomain[1] - xDomain[0], 6))}
            tickFormatter={(v: number) => fmtInt(v)}
            tick={{ fill: C.axis }}
            tickLine={false}
            axisLine={{ stroke: C.grid }}
            minTickGap={28}
          />
          <YAxis
            domain={yDomain}
            allowDataOverflow
            ticks={ticksFor(yDomain[0], yDomain[1], yStep)}
            tickFormatter={(v: number) => fmtPnl(v, false)}
            tick={{ fill: C.axis }}
            tickLine={false}
            axisLine={false}
            width={60}
          />
          {sd > 0 &&
            ([2, 1] as const).map((k) => {
              const a = Math.max(sdCenter - k * sd, xDomain[0]);
              const b = Math.min(sdCenter + k * sd, xDomain[1]);
              return b > a ? (
                <ReferenceArea
                  key={k}
                  x1={a}
                  x2={b}
                  fill={C.sim}
                  fillOpacity={k === 1 ? 0.09 : 0.06}
                  ifOverflow="hidden"
                  label={{
                    value: k === 1 ? "±1σ · 68%" : "±2σ · 95%",
                    position: k === 1 ? "insideTopRight" : "insideTopLeft",
                    fill: "#9db8f5",
                    fontSize: 9,
                    offset: k === 1 ? 6 : 6,
                  }}
                />
              ) : null;
            })}
          <ReferenceLine y={0} stroke={C.zero} strokeWidth={1.25} />
          <Area
            type="linear"
            dataKey="expiry"
            baseValue={0}
            stroke={`url(#${uid}-stroke)`}
            strokeWidth={2.5}
            fill={`url(#${uid}-fill)`}
            isAnimationActive={false}
            activeDot={{ r: 4, stroke: "#0b0e14", strokeWidth: 2, fill: "#e6ebf5" }}
          />
          <Line
            type="monotone"
            dataKey="sim"
            stroke={C.sim}
            strokeWidth={2}
            strokeDasharray="6 4"
            dot={false}
            isAnimationActive={false}
            activeDot={{ r: 4, stroke: "#0b0e14", strokeWidth: 2, fill: C.sim }}
          />
          {moved && inView(initialSpot) && (
            <ReferenceLine x={initialSpot} stroke={C.axis} strokeOpacity={0.5} strokeDasharray="2 3" />
          )}
          {inView(simSpot) && (
            <ReferenceLine
              x={simSpot}
              stroke={C.spot}
              strokeWidth={1.5}
              strokeDasharray="4 3"
              label={{ value: `${moved ? "Sim spot" : "Spot"} ${fmtInt(simSpot)}`, position: "top", fill: C.spot, fontSize: 10 }}
            />
          )}
          {breakevens.filter(inView).map((b, i) => (
            <ReferenceDot
              key={b}
              x={b}
              y={0}
              r={5}
              fill="#0b0e14"
              stroke="#e6ebf5"
              strokeWidth={2.5}
              label={{ value: `BE ${fmtInt(b)}`, position: i % 2 ? "top" : "bottom", fill: "#e6ebf5", fontSize: 10, offset: 8 }}
            />
          ))}
          <Tooltip
            content={(p) => <ChartTooltip {...(p as TooltipContentProps<number, string>)} spot={initialSpot} simLabel={simLabel} />}
            cursor={{ stroke: C.axis, strokeDasharray: "3 3" }}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
});
