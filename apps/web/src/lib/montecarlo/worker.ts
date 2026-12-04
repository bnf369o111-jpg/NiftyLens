/// <reference lib="webworker" />
/**
 * Web Worker wrapper around the pure engine. Protocol:
 *   in:  { id, config: SimConfig }
 *   out: { id, kind: "result", result: SimResult }   (posted first, so the dashboard updates quickly)
 *        { id, kind: "sweep", sweep: SweepPoint[] }  (the sizing sweep follows)
 *        { id, kind: "error", message }
 * A newer request supersedes older ones: the sweep for a stale id is skipped.
 */
import { sensitivitySweep, simulate, type SimConfig, type SimResult, type SweepPoint } from "./engine";

export type WorkerRequest = { id: number; config: SimConfig };
export type WorkerResponse =
  | { id: number; kind: "result"; result: SimResult }
  | { id: number; kind: "sweep"; sweep: SweepPoint[] }
  | { id: number; kind: "error"; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let latest = 0;

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const { id, config } = ev.data;
  latest = id;
  try {
    const result = simulate(config);
    const transfer = [
      result.steps.buffer,
      result.samples.buffer,
      ...Object.values(result.percentiles).map((a) => a.buffer),
      result.maxDrawdown.edges.buffer,
      result.maxDrawdown.counts.buffer,
    ] as ArrayBuffer[];
    ctx.postMessage({ id, kind: "result", result } satisfies WorkerResponse, transfer);
    // Let a newer request that arrived during the simulation take over before the slower sweep.
    setTimeout(() => {
      if (id !== latest) return;
      try {
        ctx.postMessage({ id, kind: "sweep", sweep: sensitivitySweep(config) } satisfies WorkerResponse);
      } catch (e) {
        ctx.postMessage({ id, kind: "error", message: String(e) } satisfies WorkerResponse);
      }
    }, 0);
  } catch (e) {
    ctx.postMessage({ id, kind: "error", message: String(e) } satisfies WorkerResponse);
  }
};
