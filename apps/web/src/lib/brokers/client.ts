"use client";

import { apiFetch } from "@/lib/api-client";
import type { OptionChain } from "@/lib/types";
import type {
  BrokerCredentials,
  BrokerInfo,
  BrokerReadAdapter,
  EodInputs,
  Position,
  SessionState,
  SessionStatus,
  Tick,
  Trade,
} from "@/lib/brokers/types";

function wsUrl(path: string): string {
  const base = process.env.NEXT_PUBLIC_API_WS_URL;
  if (base) return `${base.replace(/\/$/, "")}/api/v1${path}`;
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/market${path}`;
}

/** Thrown when /brokers/connect fails; `message` is safe to show (the API never echoes secrets). */
export class BrokerConnectError extends Error {}

async function connectRequest(credentials: BrokerCredentials): Promise<SessionStatus> {
  const res = await fetch("/api/market/brokers/connect", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(credentials),
  });
  if (res.ok) return res.json();
  const body = await res.json().catch(() => null);
  const detail = body?.detail;
  if (res.status === 401) throw new BrokerConnectError("Sign in to NiftyLens first.");
  if (Array.isArray(detail)) {
    throw new BrokerConnectError(detail.map((d: { loc: string[]; msg: string }) => `${d.loc.at(-1)}: ${d.msg}`).join("; "));
  }
  throw new BrokerConnectError(detail?.message ?? `Could not connect (HTTP ${res.status}).`);
}

/**
 * BrokerReadAdapter backed by the NiftyLens API. The browser never talks to a broker directly
 * (apart from Upstox's own login page): the API holds the day's token and normalizes everything.
 */
export const brokerApi: BrokerReadAdapter & { catalog(): Promise<BrokerInfo[]> } = {
  catalog: () => apiFetch<BrokerInfo[]>("/brokers"),
  connect: connectRequest,
  status: () => apiFetch<SessionStatus>("/brokers/session"),
  getOptionChain(symbol, expiry, strikes, eod?: EodInputs) {
    const q = new URLSearchParams();
    if (expiry) q.set("expiry", expiry);
    if (strikes) q.set("strikes", String(strikes));
    for (const [k, v] of Object.entries(eod ?? {})) if (v != null) q.set(k, String(v));
    const qs = q.toString();
    return apiFetch<OptionChain>(`/brokers/chain/${encodeURIComponent(symbol)}${qs ? `?${qs}` : ""}`);
  },
  subscribeTicks(keys: string[], onTick: (t: Tick) => void, onStatus?: (s: SessionState) => void) {
    let ws: WebSocket | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let backoff = 1000;
    const open = () => {
      if (closed || keys.length === 0) return;
      ws = new WebSocket(wsUrl(`/ws/brokers/ticks?keys=${encodeURIComponent(keys.join(","))}`));
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.type === "tick") onTick(msg as Tick);
        else if (msg.type === "status") {
          backoff = 1000;
          onStatus?.(msg.state);
        }
      };
      ws.onclose = (e) => {
        if (closed || e.code === 4400) return;
        retry = setTimeout(open, backoff);
        backoff = Math.min(backoff * 2, 30_000);
      };
    };
    open();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      ws?.close();
    };
  },
  getOpenPositions: () => apiFetch<Position[]>("/brokers/positions"),
  getTradebook: () => apiFetch<Trade[]>("/brokers/tradebook"),
  disconnect: () => apiFetch<SessionStatus>("/brokers/session", { method: "DELETE" }),
};

export const UPSTOX_AUTHORIZE_URL = "https://api.upstox.com/v2/login/authorization/dialog";

export function upstoxRedirectUri(): string {
  return process.env.NEXT_PUBLIC_UPSTOX_REDIRECT_URI || `${window.location.origin}/brokers/upstox/callback`;
}

export function upstoxAuthorizeUrl(apiKey: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({ response_type: "code", client_id: apiKey, redirect_uri: redirectUri, state });
  return `${UPSTOX_AUTHORIZE_URL}?${q.toString()}`;
}
