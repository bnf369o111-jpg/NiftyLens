const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const int = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** 26150.5 -> "26,150.50" (Indian digit grouping) */
export const fmtPrice = (n: number) => inr.format(n);
/** 1234567 -> "12,34,567" */
export const fmtInt = (n: number) => int.format(n);
export const fmtRupee = (n: number) => `₹${inr.format(n)}`;
export const fmtPct = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;

/** Compact Indian units: 1.25L, 3.4Cr */
export function fmtLakh(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e7) return `${(n / 1e7).toFixed(2)}Cr`;
  if (a >= 1e5) return `${(n / 1e5).toFixed(2)}L`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return int.format(n);
}

export const fmtExpiry = (iso: string) =>
  new Date(`${iso}T00:00:00+05:30`).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "2-digit",
    timeZone: "Asia/Kolkata",
  });

/** Signed compact rupees for P&L: +₹12.4K, −₹1.25L, ₹0 */
export function fmtPnl(n: number, signed = true): string {
  const a = Math.abs(n);
  const sign = n > 0.004 && signed ? "+" : n < -0.004 ? "−" : "";
  let body: string;
  if (a >= 1e7) body = `${(a / 1e7).toFixed(2)}Cr`;
  else if (a >= 1e5) body = `${(a / 1e5).toFixed(2)}L`;
  else if (a >= 1e4) body = `${(a / 1e3).toFixed(1)}K`;
  else body = int.format(Math.round(a));
  return `${sign}₹${body}`;
}

/** Full-precision signed rupees: +₹12,345 */
export const fmtPnlFull = (n: number) => `${n > 0.004 ? "+" : n < -0.004 ? "−" : ""}₹${int.format(Math.abs(Math.round(n)))}`;
