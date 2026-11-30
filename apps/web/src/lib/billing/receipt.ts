import type { Payment, Subscription } from "@prisma/client";
import { PLANS, formatINR } from "@/lib/plans";
import { GST_RATE_PERCENT } from "./gst";

export interface Seller {
  legalName: string;
  address: string;
  gstin: string;
  state: string;
  sacCode: string;
  email: string;
}

const esc = (s: string | null | undefined) =>
  (s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const fmtDate = (d: Date | null | undefined) =>
  d ? new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).format(d) : "-";

/** Self-contained, printable GST tax invoice (print to PDF from the browser). */
export function renderReceiptHtml(payment: Payment & { subscription: Subscription | null }, seller: Seller): string {
  const plan = payment.subscription ? PLANS[payment.subscription.plan] : null;
  const intra = payment.cgstPaise > 0 || payment.sgstPaise > 0;
  const half = GST_RATE_PERCENT / 2;
  const rows = intra
    ? `<tr><td>CGST @ ${half}%</td><td class="r">${formatINR(payment.cgstPaise, { decimals: true })}</td></tr>
       <tr><td>SGST @ ${half}%</td><td class="r">${formatINR(payment.sgstPaise, { decimals: true })}</td></tr>`
    : `<tr><td>IGST @ ${GST_RATE_PERCENT}%</td><td class="r">${formatINR(payment.igstPaise, { decimals: true })}</td></tr>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Invoice ${esc(payment.invoiceNumber)}</title>
<style>
  :root{color-scheme:light}
  body{font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111;background:#fff;margin:0;padding:32px}
  .wrap{max-width:760px;margin:0 auto}
  h1{font-size:20px;margin:0 0 4px} .muted{color:#555} .r{text-align:right}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin:24px 0}
  table{width:100%;border-collapse:collapse;margin-top:8px} th,td{padding:8px;border-bottom:1px solid #ddd;text-align:left}
  th{background:#f5f5f5;font-weight:600} .total td{font-weight:700;border-top:2px solid #111}
  .bar{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #111;padding-bottom:16px}
  button{font:inherit;padding:8px 14px;border:1px solid #111;background:#111;color:#fff;border-radius:6px;cursor:pointer}
  @media print{.noprint{display:none} body{padding:0}}
  @media (max-width:560px){.grid{grid-template-columns:1fr}}
</style></head>
<body><div class="wrap">
  <div class="bar">
    <div><h1>Tax Invoice</h1><div class="muted">${seller.gstin ? "" : "Receipt (seller GSTIN not configured)"}</div></div>
    <div class="r"><strong>${esc(payment.invoiceNumber)}</strong><br><span class="muted">Date: ${fmtDate(payment.paidAt ?? payment.createdAt)}</span></div>
  </div>
  <div class="grid">
    <div><div class="muted">Supplier</div><strong>${esc(seller.legalName)}</strong><br>${esc(seller.address)}<br>
      ${seller.gstin ? `GSTIN: ${esc(seller.gstin)}<br>` : ""}State: ${esc(seller.state)}<br>${esc(seller.email)}</div>
    <div><div class="muted">Billed to</div><strong>${esc(payment.buyerName ?? payment.buyerEmail)}</strong><br>${esc(payment.buyerEmail)}<br>
      ${payment.buyerGstin ? `GSTIN: ${esc(payment.buyerGstin)}<br>` : ""}Place of supply: ${esc(payment.buyerState ?? "Not provided")}</div>
  </div>
  <table>
    <thead><tr><th>Description</th><th>SAC</th><th class="r">Amount</th></tr></thead>
    <tbody><tr>
      <td>NiftyLens ${esc(plan?.name ?? "Pro")} subscription<br><span class="muted">Service period ${fmtDate(payment.periodStart)} to ${fmtDate(payment.periodEnd)}</span></td>
      <td>${esc(seller.sacCode)}</td>
      <td class="r">${formatINR(payment.taxablePaise ?? 0, { decimals: true })}</td>
    </tr></tbody>
  </table>
  <table>
    <tr><td>Taxable value</td><td class="r">${formatINR(payment.taxablePaise ?? 0, { decimals: true })}</td></tr>
    ${rows}
    <tr class="total"><td>Total paid (${esc(payment.currency)})</td><td class="r">${formatINR(payment.amountPaise, { decimals: true })}</td></tr>
  </table>
  <p class="muted">Payment ID ${esc(payment.providerPaymentId)} via ${esc((payment.method ?? "").toUpperCase() || "Razorpay")}${payment.provider === "MOCK" ? " (MOCK MODE, not a real payment)" : ""}.
  Prices are inclusive of GST. Tax payable on reverse charge: No.</p>
  <p class="noprint"><button onclick="window.print()">Print / Save as PDF</button></p>
</div></body></html>`;
}
