import { apiFetch } from "./api-client";
import type {
  Instrument,
  LegIn,
  OptionChain,
  StrategyAnalysis,
  StrategyTemplate,
  TemplateLegs,
  WhatIfIn,
} from "./types";

// Browser calls go through the Next.js rewrite (/api/market/* -> FastAPI /api/v1/*).
const BASE = "/api/market";

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

const post = <T>(path: string, body: unknown, signal?: AbortSignal) =>
  apiFetch<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });

export function chainQuery(expiry?: string | null, strikes?: number | null) {
  const q = new URLSearchParams();
  if (expiry) q.set("expiry", expiry);
  if (strikes) q.set("strikes", String(strikes));
  return q.size ? `?${q}` : "";
}

export const api = {
  instruments: () => get<Instrument[]>("/instruments"),
  chain: (symbol: string, expiry?: string | null, strikes?: number | null) =>
    get<OptionChain>(`/chain/${symbol}${chainQuery(expiry, strikes)}`),
  templates: () => get<StrategyTemplate[]>("/strategy/templates"),
  template: (symbol: string, template: string, lots: number, expiry?: string | null) =>
    post<TemplateLegs>("/strategy/template", { symbol, template, lots, expiry: expiry ?? undefined }),
  analyze: (symbol: string, legs: LegIn[], whatIf: WhatIfIn | null, signal?: AbortSignal) =>
    post<StrategyAnalysis>(
      "/strategy/analyze",
      { symbol, legs, ...(whatIf ? { what_if: whatIf } : {}), points: 301 },
      signal,
    ),
};
