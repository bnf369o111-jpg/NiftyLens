import "server-only";
import { NextResponse } from "next/server";
import { auth, unstable_update } from "@/auth";

export function jsonError(status: number, error: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, ...extra }, { status });
}

/** Returns the signed-in, email-verified user's id, or an error response. */
export async function requireBillingUser(): Promise<{ userId: string; email: string } | NextResponse> {
  const session = await auth();
  if (!session?.user?.id) return jsonError(401, "unauthenticated");
  if (!session.user.verified) return jsonError(403, "email_not_verified");
  return { userId: session.user.id, email: session.user.email ?? "" };
}

/**
 * Re-issues the caller's session cookie so the new tier claim reaches FastAPI immediately
 * (runs the jwt callback with trigger "update", which re-reads the user from the database).
 */
export async function refreshSessionClaims() {
  try {
    await unstable_update({});
  } catch (err) {
    console.error("[billing] could not refresh session claims", err);
  }
}
