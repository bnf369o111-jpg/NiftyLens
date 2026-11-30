import { createHash, randomBytes } from "node:crypto";

/** URL-safe random token; only its SHA-256 hash is stored in the database. */
export function newToken(): { raw: string; hash: string } {
  const raw = randomBytes(32).toString("base64url");
  return { raw, hash: hashToken(raw) };
}

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export const EMAIL_VERIFY_TTL_MS = 24 * 3600 * 1000;
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
