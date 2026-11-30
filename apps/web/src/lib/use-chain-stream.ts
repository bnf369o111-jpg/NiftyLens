"use client";

import { useEffect, useState } from "react";
import { api, chainQuery } from "@/lib/api";
import type { OptionChain } from "@/lib/types";

export type StreamMode = "connecting" | "live" | "polling";

const POLL_MS = 1500;
const RETRY_MS = 5000;

/** ws(s)://<host>/api/market/... by default (the Next.js rewrite proxies WebSocket upgrades too),
 *  or NEXT_PUBLIC_API_WS_URL (e.g. wss://api.example.com) when the API is served elsewhere. */
function wsUrl(path: string): string {
  const base = process.env.NEXT_PUBLIC_API_WS_URL;
  if (base) return `${base.replace(/\/$/, "")}/api/v1${path}`;
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/market${path}`;
}

/**
 * Live option chain. Subscribes to the API's WebSocket (one snapshot per tick) and falls back
 * to HTTP polling if the socket can't connect, retrying the socket in the background.
 * The session cookie rides along on both, so tier gating applies.
 */
export function useChainStream(symbol: string, expiry: string | null, strikes: number | null) {
  const [chain, setChain] = useState<OptionChain | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<StreamMode>("connecting");
  // Reset when the subscription changes (adjusting state during render, not in the effect).
  const subKey = `${symbol}|${expiry}|${strikes}`;
  const [lastKey, setLastKey] = useState(subKey);
  if (lastKey !== subKey) {
    setLastKey(subKey);
    setMode("connecting");
    if (chain && chain.symbol !== symbol) setChain(null);
  }

  useEffect(() => {
    let alive = true;
    let ws: WebSocket | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const path = `/ws/chain/${symbol}${chainQuery(expiry, strikes)}`;

    const accept = (c: OptionChain) => {
      if (!alive) return;
      setChain(c);
      setError(null);
    };
    const pollOnce = () =>
      api.chain(symbol, expiry, strikes).then(accept).catch((e) => alive && setError(String(e)));
    const startPolling = () => {
      if (poll || !alive) return;
      setMode("polling");
      pollOnce();
      poll = setInterval(pollOnce, POLL_MS);
    };
    const stopPolling = () => {
      if (poll) clearInterval(poll);
      poll = null;
    };

    const connect = () => {
      if (!alive) return;
      let opened = false;
      try {
        ws = new WebSocket(wsUrl(path));
      } catch {
        startPolling();
        retry = setTimeout(connect, RETRY_MS);
        return;
      }
      ws.onopen = () => {
        opened = true;
        stopPolling();
        if (alive) setMode("live");
      };
      ws.onmessage = (m) => {
        try {
          const data = JSON.parse(String(m.data));
          if (data && typeof data === "object" && "error" in data) setError(String(data.error));
          else accept(data as OptionChain);
        } catch {
          /* ignore malformed frame */
        }
      };
      ws.onclose = () => {
        if (!alive) return;
        startPolling();
        retry = setTimeout(connect, opened ? 1000 : RETRY_MS);
      };
    };

    // Paint quickly with one HTTP fetch while the socket opens.
    pollOnce();
    connect();

    return () => {
      alive = false;
      stopPolling();
      if (retry) clearTimeout(retry);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    };
  }, [symbol, expiry, strikes]);

  return { chain, error, mode };
}
