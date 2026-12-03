"use client";

import { fmtInt, fmtPnlFull, fmtPrice } from "@/lib/format";
import type { StrategyAnalysis } from "@/lib/types";

function Tile({ label, value, tone, hint }: { label: string; value: React.ReactNode; tone?: string; hint?: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-line bg-panel px-3 py-2" title={hint}>
      <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
      <div className={`num mt-0.5 truncate text-sm font-semibold ${tone ?? "text-fg"}`}>{value}</div>
    </div>
  );
}

export function MetricsPanel({ data }: { data: StrategyAnalysis }) {
  const m = data.metrics;
  const approx = m.extremes_exact ? "" : "≈ ";
  const maxProfit = m.max_profit_unlimited ? "Unlimited" : `${approx}${fmtPnlFull(m.max_profit ?? 0)}`;
  const maxLoss = m.max_loss_unlimited ? "Unlimited" : `${approx}${fmtPnlFull(m.max_loss ?? 0)}`;
  const rr = m.reward_to_risk === null ? (m.max_profit_unlimited ? "∞" : "–") : `${m.reward_to_risk.toFixed(2)} : 1`;
  const bes = m.breakevens.length
    ? m.breakevens
        .map((b) => {
          const pct = ((b - data.spot) / data.spot) * 100;
          return `${fmtInt(b)} (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)`;
        })
        .join(" · ")
    : "None";
  const what = data.target.days_forward > 0.001 || data.target.iv_shift !== 0 || Math.abs(data.target.spot - data.spot) > 0.01;

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
      <Tile label="Max profit" value={maxProfit} tone="text-up" hint={m.extremes_exact ? undefined : "Approximate: calendar legs are valued with BSM at the near expiry"} />
      <Tile label="Max loss" value={maxLoss} tone="text-down" hint={m.extremes_exact ? undefined : "Approximate: calendar legs are valued with BSM at the near expiry"} />
      <Tile label="Reward : Risk" value={rr} hint="Max profit divided by max loss" />
      <Tile
        label="POP"
        value={`${m.pop.toFixed(1)}%`}
        hint={`Probability the expiry P&L is above zero: lognormal, risk-neutral drift, ATM IV ${data.pop_iv.toFixed(1)}%`}
      />
      <Tile
        label={m.premium_type === "CREDIT" ? "Net credit" : "Net debit"}
        value={`₹${fmtInt(Math.abs(m.net_premium))}`}
        tone={m.premium_type === "CREDIT" ? "text-up" : "text-fg"}
      />
      <Tile
        label={what ? "P&L at target" : "P&L now"}
        value={fmtPnlFull(m.pnl_at_target)}
        tone={m.pnl_at_target > 0 ? "text-up" : m.pnl_at_target < 0 ? "text-down" : "text-fg"}
        hint={`Spot ${fmtPrice(data.target.spot)}`}
      />
      <div className="col-span-2 rounded-lg border border-line bg-panel px-3 py-2 sm:col-span-3 xl:col-span-6">
        <span className="text-[10px] uppercase tracking-wider text-muted">Breakevens</span>
        <span className="num ml-3 text-sm text-fg">{bes}</span>
      </div>
    </div>
  );
}

export function NetGreeks({ data }: { data: StrategyAnalysis }) {
  const g = data.net_greeks;
  const items: [string, string, string][] = [
    ["Delta", g.delta.toFixed(1), "₹ P&L per ₹1 move in spot (≈ units of underlying)"],
    ["Gamma", g.gamma.toFixed(3), "Change in delta per ₹1 move"],
    ["Theta", fmtPnlFull(g.theta), "₹ per calendar day"],
    ["Vega", fmtPnlFull(g.vega), "₹ per 1 vol point"],
    ["Rho", fmtPnlFull(g.rho), "₹ per 1 rate point"],
  ];
  return (
    <div className="grid grid-cols-5 divide-x divide-line rounded-lg border border-line bg-panel">
      {items.map(([k, v, hint]) => (
        <div key={k} className="min-w-0 px-2 py-2 text-center" title={hint}>
          <div className="text-[10px] uppercase tracking-wider text-muted">{k}</div>
          <div className="num truncate text-sm text-fg">{v}</div>
        </div>
      ))}
    </div>
  );
}
