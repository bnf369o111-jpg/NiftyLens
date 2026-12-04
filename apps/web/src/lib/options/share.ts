/**
 * Compact, URL-safe serialisation of a visualizer setup for share links.
 *
 *   ?u=NIFTY&spot=26150&r=6&lot=65&step=50&dte=14&iv=12&legs=BP-25150-1-14-12_SP-25650-1-14-12
 *
 * Each leg is `<B|S><C|P>-strike-lots-dte-iv%[-premium][-off]`, legs joined by `_`. Only
 * characters that need no percent-encoding are used, so links stay readable in chat apps.
 */

import type { Leg } from "./portfolio";

export interface SharedSetup {
  underlying: string;
  spot: number;
  ratePct: number;
  multiplier: number;
  step: number;
  newDte: number;
  newIvPct: number;
  legs: Omit<Leg, "id">[];
  /** Preset the setup was built from, if any (names the strategy). */
  preset?: string | null;
}

export const MAX_SHARED_LEGS = 20;

const num = (n: number) => String(Number(n.toFixed(4)));

export function encodeLeg(l: Omit<Leg, "id">): string {
  const parts = [`${l.action === "BUY" ? "B" : "S"}${l.type === "CALL" ? "C" : "P"}`, num(l.strike), num(l.lots), num(l.dte), num(l.iv * 100)];
  if (l.premium != null) parts.push(num(l.premium));
  if (!l.enabled) parts.push("off");
  return parts.join("-");
}

export function decodeLeg(token: string): Omit<Leg, "id"> | null {
  const parts = token.split("-");
  if (parts.length < 5 || parts.length > 7) return null;
  const head = parts[0].toUpperCase();
  if (!/^[BS][CP]$/.test(head)) return null;
  let enabled = true;
  if (parts[parts.length - 1] === "off") {
    enabled = false;
    parts.pop();
  }
  if (parts.length < 5 || parts.length > 6) return null;
  const [strike, lots, dte, ivPct, premium] = parts.slice(1).map(Number);
  const ok = (n: number, lo: number, hi: number) => Number.isFinite(n) && n >= lo && n <= hi;
  if (!ok(strike, 0.0001, 1e8) || !ok(lots, 0, 10000) || !ok(dte, 0, 3650) || !ok(ivPct, 0, 500)) return null;
  if (parts.length === 6 && !ok(premium, 0, 1e8)) return null;
  return {
    enabled,
    action: head[0] === "B" ? "BUY" : "SELL",
    type: head[1] === "C" ? "CALL" : "PUT",
    strike,
    lots: Math.round(lots),
    dte,
    iv: ivPct / 100,
    premium: parts.length === 6 ? premium : null,
  };
}

export function encodeSetup(s: SharedSetup): string {
  const q = new URLSearchParams({
    u: s.underlying,
    spot: num(s.spot),
    r: num(s.ratePct),
    lot: num(s.multiplier),
    step: num(s.step),
    dte: num(s.newDte),
    iv: num(s.newIvPct),
    legs: s.legs.slice(0, MAX_SHARED_LEGS).map(encodeLeg).join("_"),
  });
  if (s.preset) q.set("p", s.preset);
  return q.toString();
}

/** Parse a query string. Returns null unless it holds a valid spot and at least one valid leg. */
export function decodeSetup(search: string | URLSearchParams, defaults: Omit<SharedSetup, "legs" | "spot" | "preset">): SharedSetup | null {
  const q = typeof search === "string" ? new URLSearchParams(search) : search;
  const spot = Number(q.get("spot"));
  const raw = q.get("legs");
  if (!raw || !(spot > 0) || spot > 1e8) return null;
  const legs = raw
    .split("_")
    .slice(0, MAX_SHARED_LEGS)
    .map(decodeLeg)
    .filter((l): l is Omit<Leg, "id"> => l !== null);
  if (!legs.length) return null;
  const pick = (key: string, fallback: number, lo: number, hi: number) => {
    const v = q.get(key);
    const n = v == null || v === "" ? NaN : Number(v);
    return Number.isFinite(n) && n >= lo && n <= hi ? n : fallback;
  };
  const u = (q.get("u") ?? "").toUpperCase();
  return {
    underlying: /^[A-Z0-9&_-]{1,20}$/.test(u) ? u : defaults.underlying,
    spot,
    ratePct: pick("r", defaults.ratePct, -5, 50),
    multiplier: Math.round(pick("lot", defaults.multiplier, 1, 1e6)),
    step: pick("step", defaults.step, 0.01, 1e6),
    newDte: pick("dte", defaults.newDte, 0, 3650),
    newIvPct: pick("iv", defaults.newIvPct, 0.01, 500),
    legs,
    preset: /^[a-z_]{1,32}$/.test(q.get("p") ?? "") ? q.get("p") : null,
  };
}
