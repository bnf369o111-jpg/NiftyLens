"use client";

import { memo, useMemo, useState } from "react";
import { fmtInt, fmtPnl, fmtPnlFull } from "@/lib/format";
import { scenarioMatrix, type Leg, type Market } from "@/lib/options/portfolio";
import { Segmented } from "./controls";

type Mode = "dte" | "iv";
const RANGES = [5, 10, 25] as const;
const IV_COLS = [-50, -30, -15, 0, 15, 30, 50, 100];
const ROWS = 15;
const DTE_COLS = 8;

interface Props {
  legs: Leg[];
  market: Market;
  /** Nearest DTE: the day columns run from today to that expiry. */
  horizon: number;
  simSpot: number;
  daysElapsed: number;
  ivShiftPct: number;
}

/** Diverging fill: green for profit, red for loss, opacity by size relative to the grid's largest |P&L|. */
function cellStyle(v: number, scale: number): React.CSSProperties {
  if (!scale || Math.abs(v) < 0.5) return {};
  const a = 0.08 + 0.55 * Math.min(Math.abs(v) / scale, 1);
  return { backgroundColor: v > 0 ? `rgba(34,197,94,${a.toFixed(3)})` : `rgba(239,68,68,${a.toFixed(3)})` };
}

export const ScenarioMatrix = memo(function ScenarioMatrix({ legs, market, horizon, simSpot, daysElapsed, ivShiftPct }: Props) {
  const [mode, setMode] = useState<Mode>("dte");
  const [range, setRange] = useState<(typeof RANGES)[number]>(10);

  const { spots, cols, grid, scale } = useMemo(() => {
    // Rows: spot from +range% (top) to −range% around the initial spot.
    const spots = Array.from({ length: ROWS }, (_, i) => market.spot * (1 + (range / 100) * (1 - (2 * i) / (ROWS - 1))));
    const cols =
      mode === "dte"
        ? Array.from({ length: DTE_COLS }, (_, i) => {
            const d = (horizon * i) / (DTE_COLS - 1);
            return { label: i === DTE_COLS - 1 ? "Expiry" : `${Number((horizon - d).toFixed(1))}d`, sc: { daysElapsed: d, ivShift: ivShiftPct / 100 }, key: d };
          })
        : IV_COLS.map((s) => ({ label: `${s > 0 ? "+" : ""}${s}%`, sc: { daysElapsed, ivShift: s / 100 }, key: s }));
    const grid = scenarioMatrix(legs, market, spots, cols.map((c) => c.sc));
    const scale = Math.max(...grid.flat().map(Math.abs), 0);
    return { spots, cols, grid, scale };
  }, [legs, market, horizon, mode, range, daysElapsed, ivShiftPct]);

  // Highlight the row/column closest to the current simulation.
  const nearest = (xs: number[], x: number) => xs.reduce((bi, v, i) => (Math.abs(v - x) < Math.abs(xs[bi] - x) ? i : bi), 0);
  const hiRow = nearest(spots, simSpot);
  const hiCol = nearest(cols.map((c) => c.key), mode === "dte" ? daysElapsed : ivShiftPct);

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-muted">
        <span>Columns</span>
        <Segmented<Mode> value={mode} options={["dte", "iv"]} labels={{ dte: "Days to expiry", iv: "IV shift %" }} onChange={setMode} ariaLabel="Matrix columns" />
        <span className="ml-2">Spot range</span>
        <Segmented<string>
          value={String(range)}
          options={RANGES.map(String)}
          labels={Object.fromEntries(RANGES.map((r) => [String(r), `±${r}%`]))}
          onChange={(v) => setRange(Number(v) as (typeof RANGES)[number])}
          ariaLabel="Spot range"
        />
        <span className="ml-auto">
          {mode === "dte" ? `IV shift ${ivShiftPct > 0 ? "+" : ""}${ivShiftPct}%` : `After ${Number(daysElapsed.toFixed(2))} days`}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="num w-full border-separate border-spacing-0.5 text-[11px]">
          <thead>
            <tr className="text-muted">
              <th className="px-2 py-1 text-left font-normal">Spot \ {mode === "dte" ? "DTE" : "IV"}</th>
              {cols.map((c, j) => (
                <th key={c.key} className={`px-2 py-1 text-right font-normal ${j === hiCol ? "text-fg" : ""}`}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, i) => {
              const pct = (spots[i] / market.spot - 1) * 100;
              return (
                <tr key={i}>
                  <th className={`whitespace-nowrap px-2 py-1 text-left font-normal ${i === hiRow ? "text-fg" : "text-muted"}`}>
                    {fmtInt(spots[i])} <span className="text-[10px] opacity-70">{`${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`}</span>
                  </th>
                  {row.map((v, j) => (
                    <td
                      key={j}
                      title={fmtPnlFull(v)}
                      style={cellStyle(v, scale)}
                      className={`rounded-sm px-2 py-1 text-right text-fg ${i === hiRow && j === hiCol ? "outline outline-1 outline-amber-300" : ""}`}
                    >
                      {fmtPnl(v)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
});
