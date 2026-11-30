"use client";

import { useUpgradeModal } from "@/store/upgrade";
import type { Feature } from "@/lib/plans";

export class ProRequiredError extends Error {
  constructor(public feature: Feature | null) {
    super("PRO_REQUIRED");
  }
}

/**
 * fetch() wrapper for FastAPI calls (proxied under /api/market by next.config rewrites, so the session
 * cookie goes along). A 403 PRO_REQUIRED from the backend opens the Upgrade modal.
 */
export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path.startsWith("/api/") ? path : `/api/market${path}`, { credentials: "include", ...init });
  if (res.status === 403) {
    const body = await res.json().catch(() => null);
    if (body?.detail?.code === "PRO_REQUIRED") {
      useUpgradeModal.getState().show(body.detail.feature ?? null);
      throw new ProRequiredError(body.detail.feature ?? null);
    }
  }
  if (!res.ok) throw new Error(`API ${res.status}: ${await res.text().catch(() => "")}`);
  return res.json() as Promise<T>;
}
