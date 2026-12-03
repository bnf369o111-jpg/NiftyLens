/** Daily broker session clock. Every BYOK session ends at 23:59 IST (UTC+5:30, no DST). */

const IST_OFFSET_MS = 5.5 * 3600_000;
const DAY_MS = 86_400_000;

/** Next 23:59:00 IST at or after `now`. Matches app/brokers/sessions.py:session_expiry. */
export function nextIstCutoff(now: Date = new Date()): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const cutoffUtc = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 23, 59) - IST_OFFSET_MS;
  return new Date(now.getTime() < cutoffUtc ? cutoffUtc : cutoffUtc + DAY_MS);
}

/** "5h 04m 09s" / "4m 09s" / "0s". */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (h > 0) return `${h}h ${pad(m)}m ${pad(sec)}s`;
  if (m > 0) return `${m}m ${pad(sec)}s`;
  return `${sec}s`;
}

/** Share of the session already used, 0..1, for the timer bar. */
export function sessionProgress(connectedAt: Date, expiresAt: Date, now: Date = new Date()): number {
  const total = expiresAt.getTime() - connectedAt.getTime();
  if (total <= 0) return 1;
  return Math.min(1, Math.max(0, (now.getTime() - connectedAt.getTime()) / total));
}

export function formatIstTime(d: Date): string {
  return d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true });
}
