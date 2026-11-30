import "server-only";

/**
 * Small fixed-window limiter for email-sending actions. In-memory, so per server instance;
 * swap for Redis/Upstash when running more than one instance.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();

export function allow(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    if (buckets.size > 10_000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    return true;
  }
  if (b.count >= max) return false;
  b.count += 1;
  return true;
}

export const EMAIL_LIMIT = { max: 3, windowMs: 15 * 60 * 1000 };
