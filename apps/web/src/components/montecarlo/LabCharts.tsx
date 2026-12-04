"use client";

import { memo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from "recharts";
import { fmtInt } from "@/lib/format";
import type { SimResult, SweepPoint } from "@/lib/montecarlo/engine";
import { MC } from "./FanChart";

const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
const axisTick = { fill: MC.axis, fontSize: 10 };

interface Bin {
  mid: number;
  lo: number;
  hi: number;
  count: number;
  share: number;
  tail: boolean;
}

function HistTip({ active, payload }: TooltipContentProps<number, string>) {
  if (!active || !payload?.length) return null;
  const b = payload[0].payload as Bin;
  return (
    <div className="num rounded-lg border border-line bg-panel/95 px-3 py-2 text-xs shadow-xl">
      <div className="font-semibold text-fg">
        Max drawdown {pct(b.lo, 1)} – {pct(b.hi, 1)}
      </div>
      <div className="text-muted">
        {fmtInt(b.count)} paths · {pct(b.share, 1)}
      </div>
    </div>
  );
}

export const DrawdownHistogram = memo(function DrawdownHistogram({ result }: { result: SimResult }) {
  const { edges, counts, p95 } = result.maxDrawdown;
  const n = result.paths;
  const data: Bin[] = Array.from(counts, (c, i) => ({
    lo: edges[i],
    hi: edges[i + 1],
    mid: (edges[i] + edges[i + 1]) / 2,
    count: c,
    share: c / n,
    tail: (edges[i] + edges[i + 1]) / 2 >= p95,
  }));
  const top = edges[edges.length - 1];
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 18, right: 12, bottom: 4, left: 0 }} barCategoryGap={1}>
        <CartesianGrid stroke={MC.grid} vertical={false} />
        <XAxis
          dataKey="mid"
          type="number"
          domain={[0, top]}
          tickFormatter={(v) => pct(v, 0)}
          tick={axisTick}
          stroke={MC.grid}
          tickCount={6}
        />
        <YAxis tickFormatter={(v) => pct(v / n, 0)} tick={axisTick} stroke={MC.grid} width={40} />
        <Tooltip content={(p) => <HistTip {...(p as TooltipContentProps<number, string>)} />} cursor={{ fill: "rgba(230,235,245,0.06)" }} />
        <Bar dataKey="count" radius={[2, 2, 0, 0]} isAnimationActive={false}>
          {data.map((b, i) => (
            <Cell key={i} fill={b.tail ? MC.coral : MC.median} fillOpacity={b.tail ? 0.85 : 0.6} />
          ))}
        </Bar>
        <ReferenceLine
          x={p95}
          stroke={MC.ruin}
          strokeDasharray="4 3"
          strokeWidth={1.5}
          label={{ value: `95th: ${pct(p95)}`, position: "insideTopRight", fill: MC.fg, fontSize: 10, offset: 4 }}
        />
      </BarChart>
    </ResponsiveContainer>
  );
});

function SweepTip({ active, payload }: TooltipContentProps<number, string>) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload as SweepPoint;
  return (
    <div className="num min-w-44 rounded-lg border border-line bg-panel/95 px-3 py-2 text-xs shadow-xl">
      <div className="mb-1 font-semibold text-fg">Risk {pct(p.riskFraction, 2)} / trade</div>
      <div className="flex justify-between gap-4">
        <span className="flex items-center gap-1.5 text-muted">
          <span className="h-0.5 w-3 rounded" style={{ background: MC.up }} />
          Median growth
        </span>
        <span className="text-fg">{p.medianGrowthPerTrade <= -1 ? "−100%" : `${(p.medianGrowthPerTrade * 100).toFixed(3)}%`}</span>
      </div>
      <div className="flex justify-between gap-4">
        <span className="flex items-center gap-1.5 text-muted">
          <span className="h-0.5 w-3 rounded" style={{ background: MC.ruin }} />
          Risk of ruin
        </span>
        <span className="text-fg">{pct(p.riskOfRuin)}</span>
      </div>
    </div>
  );
}

export const SensitivityChart = memo(function SensitivityChart({
  sweep,
  current,
  kelly,
  halfKelly,
}: {
  sweep: SweepPoint[];
  current: number;
  kelly: number;
  halfKelly: number;
}) {
  const lo = sweep[0]?.riskFraction ?? 0;
  const hi = sweep[sweep.length - 1]?.riskFraction ?? 1;
  // Ruined medians (−100%) would flatten the curve; floor the plotted growth at the worst finite value seen.
  const finite = sweep.map((s) => s.medianGrowthPerTrade).filter((g) => g > -1);
  const floor = finite.length ? Math.min(...finite) : -0.01;
  const data = sweep.map((s) => ({ ...s, g: Math.max(s.medianGrowthPerTrade, floor) * 100, ror: s.riskOfRuin * 100 }));
  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={data} margin={{ top: 18, right: 4, bottom: 4, left: 0 }}>
        <CartesianGrid stroke={MC.grid} vertical={false} />
        <XAxis
          dataKey="riskFraction"
          type="number"
          domain={[lo, hi]}
          tickFormatter={(v) => pct(v, v < 0.1 ? 1 : 0)}
          tick={axisTick}
          stroke={MC.grid}
          tickCount={7}
        />
        <YAxis
          yAxisId="g"
          tick={{ ...axisTick, fill: MC.up }}
          stroke={MC.grid}
          width={52}
          tickFormatter={(v) => `${Number(v).toFixed(2)}%`}
        />
        <YAxis
          yAxisId="r"
          orientation="right"
          domain={[0, 100]}
          tick={{ ...axisTick, fill: MC.coral }}
          stroke={MC.grid}
          width={40}
          tickFormatter={(v) => `${v}%`}
        />
        <Tooltip content={(p) => <SweepTip {...(p as TooltipContentProps<number, string>)} />} cursor={{ stroke: "rgba(230,235,245,0.35)" }} />
        {kelly > 0 && kelly >= lo && kelly <= hi && (
          <ReferenceLine yAxisId="g" x={kelly} stroke="#fbbf24" strokeDasharray="4 3" label={{ value: "Full Kelly", position: "insideTopLeft", fill: MC.fg, fontSize: 10 }} />
        )}
        {halfKelly > 0 && halfKelly >= lo && halfKelly <= hi && (
          <ReferenceLine yAxisId="g" x={halfKelly} stroke="#fbbf24" strokeOpacity={0.5} strokeDasharray="2 3" label={{ value: "½K", position: "insideTopLeft", fill: MC.axis, fontSize: 10 }} />
        )}
        <ReferenceLine yAxisId="g" x={Math.min(Math.max(current, lo), hi)} stroke="#4f8cff" strokeWidth={2} label={{ value: "You", position: "top", fill: "#4f8cff", fontSize: 10 }} />
        <Line yAxisId="g" type="monotone" dataKey="g" stroke={MC.up} strokeWidth={2} dot={false} isAnimationActive={false} />
        <Line yAxisId="r" type="monotone" dataKey="ror" stroke={MC.ruin} strokeWidth={2} dot={false} isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
});
