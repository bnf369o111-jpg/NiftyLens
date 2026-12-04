import { describe, expect, it } from "vitest";
import { parseNumberCell, parseTrades, SAMPLE_CSV, summarizeTrades, toR } from "../csv";

describe("parseNumberCell", () => {
  it.each([
    ["1.5", 1.5],
    ["-2", -2],
    ["+0.75", 0.75],
    ["−1.2", -1.2], // unicode minus
    ["₹1,200", 1200],
    ["-₹1,20,000.50", -120000.5],
    ["₹ -3,450", -3450],
    ["Rs. 2,500", 2500],
    ["INR -900", -900],
    ["$1,234.5", 1234.5],
    ["(1,200)", -1200],
    ["(₹450)", -450],
    ["2.5%", 2.5],
    ["-0.8 %", -0.8],
    ["1.8R", 1.8],
    ["-1r", -1],
    ['"-1,500"', -1500],
    [".5", 0.5],
  ])("%s → %d", (s, v) => expect(parseNumberCell(s)).toBeCloseTo(v, 9));

  it.each(["", "abc", "1,2", "12,34", "2026-01-05", "--1", "1.2.3", "N/A", "₹"])("rejects %j", (s) => expect(parseNumberCell(s)).toBeNull());
});

describe("parseTrades", () => {
  it("picks the R column from a multi-column CSV with a header", () => {
    const p = parseTrades("date,symbol,pnl,R\n2026-01-05,NIFTY,5000,1.0\n2026-01-06,INFY,-2500,-0.5\n");
    expect(p.column).toBe("R");
    expect(p.format).toBe("r");
    expect(p.values).toEqual([1, -0.5]);
  });

  it("reads a ₹ P&L column with quoted grouped numbers, currency symbols and accounting negatives", () => {
    const csv = 'Date,Symbol,Net P&L\n2026-01-05,NIFTY,"₹12,500"\n2026-01-06,BANKNIFTY,"(4,000)"\n2026-01-07,SBIN,"-₹2,150.50"\n';
    const p = parseTrades(csv);
    expect(p.format).toBe("inr");
    expect(p.values).toEqual([12500, -4000, -2150.5]);
    expect(p.skipped).toBe(0);
  });

  it("strips malformed and blank rows, counting them as skipped", () => {
    const csv = "return %\n1.2%\n\noops\n-0.8%\n#comment\nN/A\n3%\n";
    const p = parseTrades(csv);
    expect(p.format).toBe("pct");
    expect(p.values).toEqual([1.2, -0.8, 3]);
    expect(p.skipped).toBe(2);
    expect(p.skippedSamples).toEqual(["oops", "N/A"]);
  });

  it("handles a bare column of grouped rupee values without splitting on commas", () => {
    const p = parseTrades("1,200\n-3,450\n12,00,000\n-500");
    expect(p.values).toEqual([1200, -3450, 1200000, -500]);
    expect(p.format).toBe("inr");
  });

  it("handles a pasted one-line list", () => {
    expect(parseTrades("1.5, -1, 2.2R, -1, 0.4").values).toEqual([1.5, -1, 2.2, -1, 0.4]);
    expect(parseTrades("1.5 -1 2.2 -1").values).toEqual([1.5, -1, 2.2, -1]);
    expect(parseTrades("2%; -1%; 3.5%").format).toBe("pct");
  });

  it("handles semicolon and tab separated files and Windows line endings", () => {
    expect(parseTrades("id;pnl\r\n1;-200\r\n2;450\r\n").values).toEqual([-200, 450]);
    expect(parseTrades("id\tr\n1\t-1\n2\t2.5\n").values).toEqual([-1, 2.5]);
  });

  it("guesses R for small headerless numbers and ₹ for large ones", () => {
    expect(parseTrades("1.2\n-1\n0.5").format).toBe("r");
    expect(parseTrades("1200\n-1000\n500").format).toBe("inr");
  });

  it("honours a forced format", () => {
    expect(parseTrades("1.2\n-1", "pct").format).toBe("pct");
  });

  it("returns nothing for empty input", () => {
    expect(parseTrades("  \n\n").values).toEqual([]);
  });

  it("parses the bundled sample CSV", () => {
    const p = parseTrades(SAMPLE_CSV);
    expect(p.values.length).toBe(120);
    expect(p.format).toBe("r");
    expect(p.skipped).toBe(0);
  });
});

describe("summarizeTrades", () => {
  it("computes win rate, expectancy, profit factor and the 1R unit", () => {
    const s = summarizeTrades([5000, -2500, 7500, -2500, 0], "inr");
    expect(s.count).toBe(5);
    expect(s.winRate).toBeCloseTo(0.4, 12);
    expect(s.expectancy).toBeCloseTo(1500, 12);
    expect(s.profitFactor).toBeCloseTo(12500 / 5000, 12);
    expect(s.unit).toBe(2500);
    expect(s.expectancyR).toBeCloseTo(0.6, 12);
    expect(toR([5000, -2500], s.unit)).toEqual([2, -1]);
  });

  it("R input keeps a unit of 1; no losses gives an infinite profit factor", () => {
    const s = summarizeTrades([1, 2], "r");
    expect(s.unit).toBe(1);
    expect(s.profitFactor).toBe(Infinity);
    expect(summarizeTrades([-1, -2], "r").profitFactor).toBe(0);
  });
});
