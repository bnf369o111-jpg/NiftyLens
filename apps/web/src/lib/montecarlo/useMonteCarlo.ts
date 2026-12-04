"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { sensitivitySweep, simulate, type SimConfig, type SimResult, type SweepPoint } from "./engine";
import type { WorkerRequest, WorkerResponse } from "./worker";

export interface MonteCarloState {
  result: SimResult | null;
  sweep: SweepPoint[] | null;
  running: boolean;
  sweeping: boolean;
  error: string | null;
  /** Config the shown result was computed from. */
  config: SimConfig | null;
}

/**
 * Runs simulations in a Web Worker (falls back to the main thread if workers are unavailable).
 * Only the latest request's results are applied.
 */
export function useMonteCarlo() {
  const workerRef = useRef<Worker | null>(null);
  const seq = useRef(0);
  const pending = useRef(new Map<number, SimConfig>());
  const [state, setState] = useState<MonteCarloState>({ result: null, sweep: null, running: false, sweeping: false, error: null, config: null });

  useEffect(() => {
    let w: Worker | null = null;
    try {
      w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    } catch {
      w = null;
    }
    if (w) {
      w.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const msg = ev.data;
        if (msg.id !== seq.current) return; // stale
        const config = pending.current.get(msg.id) ?? null;
        if (msg.kind === "result") setState((s) => ({ ...s, result: msg.result, config, running: false, sweeping: true, error: null }));
        else if (msg.kind === "sweep") {
          pending.current.delete(msg.id);
          setState((s) => ({ ...s, sweep: msg.sweep, sweeping: false }));
        } else setState((s) => ({ ...s, running: false, sweeping: false, error: msg.message }));
      };
      w.onerror = (e) => setState((s) => ({ ...s, running: false, sweeping: false, error: e.message || "Simulation worker failed" }));
    }
    workerRef.current = w;
    return () => w?.terminate();
  }, []);

  const run = useCallback((config: SimConfig) => {
    const id = ++seq.current;
    for (const k of pending.current.keys()) if (k < id) pending.current.delete(k);
    pending.current.set(id, config);
    setState((s) => ({ ...s, running: true, error: null }));
    const w = workerRef.current;
    if (w) {
      w.postMessage({ id, config } satisfies WorkerRequest);
      return;
    }
    // Main-thread fallback, deferred so the "running" state can paint first.
    setTimeout(() => {
      if (id !== seq.current) return;
      try {
        const result = simulate(config);
        setState((s) => ({ ...s, result, config, running: false, sweeping: true }));
        setTimeout(() => {
          if (id !== seq.current) return;
          setState((s) => ({ ...s, sweep: sensitivitySweep(config), sweeping: false }));
        }, 0);
      } catch (e) {
        setState((s) => ({ ...s, running: false, error: String(e) }));
      }
    }, 0);
  }, []);

  return { ...state, run };
}
