import { describe, expect, it } from "vitest";
import { financialYear, gstBreakup, invoiceNumber, isValidGstin } from "@/lib/billing/gst";

describe("gst", () => {
  it("splits ₹99 inclusive of 18% GST as IGST for inter-state", () => {
    const b = gstBreakup(9_900, "Karnataka", "Maharashtra");
    expect(b.taxablePaise).toBe(8_390);
    expect(b.igstPaise).toBe(1_510);
    expect(b.cgstPaise + b.sgstPaise).toBe(0);
    expect(b.taxablePaise + b.taxPaise).toBe(9_900);
  });

  it("splits into CGST + SGST for intra-state and always sums to the total", () => {
    const b = gstBreakup(49_900, "Karnataka", " karnataka ");
    expect(b.intraState).toBe(true);
    expect(b.taxablePaise).toBe(42_288);
    expect(b.cgstPaise + b.sgstPaise).toBe(7_612);
    expect(b.cgstPaise).toBe(3_806);
    expect(b.taxablePaise + b.cgstPaise + b.sgstPaise).toBe(49_900);
  });

  it("treats unknown buyer state as inter-state", () => {
    expect(gstBreakup(9_900, "Karnataka", null).intraState).toBe(false);
  });

  it("uses the Indian financial year in IST", () => {
    expect(financialYear(new Date("2026-11-30T10:00:00Z"))).toBe("2026-27");
    expect(financialYear(new Date("2027-03-31T18:30:00Z"))).toBe("2027-28"); // 00:00 IST on 1 Apr 2027
    expect(financialYear(new Date("2027-03-31T18:29:00Z"))).toBe("2026-27"); // 23:59 IST on 31 Mar
  });

  it("formats invoice numbers within the 16-char GST limit", () => {
    const n = invoiceNumber(42, new Date("2026-11-30T10:00:00Z"));
    expect(n).toBe("NL2627/000042");
    expect(n.length).toBeLessThanOrEqual(16);
  });

  it("validates GSTIN shape", () => {
    expect(isValidGstin("29ABCDE1234F1Z5")).toBe(true);
    expect(isValidGstin("29abcde1234f1z5")).toBe(true);
    expect(isValidGstin("29ABCDE1234F1X5")).toBe(false);
    expect(isValidGstin("123")).toBe(false);
  });
});
