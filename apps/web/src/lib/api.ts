import type { Instrument, OptionChain } from "./types";

// Browser calls go through the Next.js rewrite (/api/market/* -> FastAPI /api/v1/*).
const BASE = "/api/market";

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

export const api = {
  instruments: () => get<Instrument[]>("/instruments"),
  chain: (symbol: string, expiry?: string, strikes?: number) => {
    const q = new URLSearchParams();
    if (expiry) q.set("expiry", expiry);
    if (strikes) q.set("strikes", String(strikes));
    return get<OptionChain>(`/chain/${symbol}${q.size ? `?${q}` : ""}`);
  },
};
