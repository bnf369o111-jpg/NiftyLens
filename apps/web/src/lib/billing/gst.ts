/**
 * GST breakup for GST-inclusive prices.
 * Assumption: plan prices are inclusive of 18% GST. Intra-state supply (buyer state == seller state)
 * splits into CGST 9% + SGST 9%; otherwise IGST 18%. Unknown buyer state is treated as inter-state.
 */

export const GST_RATE_PERCENT = 18;

export interface GstBreakup {
  totalPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  intraState: boolean;
}

export function gstBreakup(totalPaise: number, sellerState: string | null | undefined, buyerState: string | null | undefined): GstBreakup {
  const taxablePaise = Math.round((totalPaise * 100) / (100 + GST_RATE_PERCENT));
  const taxPaise = totalPaise - taxablePaise;
  const intraState = !!sellerState && !!buyerState && normalizeState(sellerState) === normalizeState(buyerState);
  if (intraState) {
    const cgstPaise = Math.floor(taxPaise / 2);
    return { totalPaise, taxablePaise, cgstPaise, sgstPaise: taxPaise - cgstPaise, igstPaise: 0, taxPaise, intraState };
  }
  return { totalPaise, taxablePaise, cgstPaise: 0, sgstPaise: 0, igstPaise: taxPaise, taxPaise, intraState };
}

function normalizeState(s: string): string {
  return s.trim().toLowerCase();
}

/** Indian financial year label for a date, e.g. 2026-11-30 -> "2026-27". */
export function financialYear(d: Date): string {
  // Evaluate in IST so a payment at 00:30 IST on 1 April lands in the new FY.
  const ist = new Date(d.getTime() + 5.5 * 3600 * 1000);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** Sequential, FY-scoped invoice number. GST rules cap invoice numbers at 16 chars. */
export function invoiceNumber(seq: number, paidAt: Date): string {
  // e.g. NL2627/000042 (13 chars)
  return `NL${financialYear(paidAt).replace(/^\d\d(\d\d)-/, "$1")}/${String(seq).padStart(6, "0")}`;
}

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export function isValidGstin(v: string): boolean {
  return GSTIN_RE.test(v.trim().toUpperCase());
}
