/**
 * Parser for uploaded or pasted trade histories. Accepts a CSV/TSV with a header, a bare column, or a pasted
 * list ("1.5, -1, 2.2R"). Handles ₹/Rs/INR/$ symbols, Indian and Western digit grouping, unicode minus,
 * accounting negatives "(1,200)", trailing "%" or "R", blank and malformed rows.
 */

export type ReturnFormat = "pct" | "r" | "inr";

export const FORMAT_LABELS: Record<ReturnFormat, string> = { pct: "% return", r: "R-multiple", inr: "₹ P&L" };

export interface ParsedTrades {
  /** Values in the detected (or forced) format: percent points for "pct", R for "r", rupees for "inr". */
  values: number[];
  format: ReturnFormat;
  /** Header of the column used, if the file had one. */
  column: string | null;
  /** Rows that had content but no usable number in the chosen column. */
  skipped: number;
  /** First few skipped rows, for the UI. */
  skippedSamples: string[];
}

export interface TradeSummary {
  count: number;
  winRate: number;
  /** Mean value per trade, in the input format. */
  expectancy: number;
  /** Gross wins / gross losses. Infinity with no losses, 0 with no wins. */
  profitFactor: number;
  avgWin: number;
  /** Positive number. */
  avgLoss: number;
  /** Size of 1R in the input format (the average loss), used to convert to R. 1 for R-multiples. */
  unit: number;
  /** Expectancy in R. */
  expectancyR: number;
}

const CURRENCY = /(₹|rs\.?|inr|\$|usd)/i;
const HEADER_HINTS: { re: RegExp; format: ReturnFormat | null; score: number }[] = [
  { re: /^r$|r[\s_-]*multiple|^r[\s_-]*(mult|value)|rmult/i, format: "r", score: 5 },
  { re: /%|pct|percent|return/i, format: "pct", score: 4 },
  { re: /p\s*&\s*l|p\/l|pnl|profit|net|amount|gain|₹|inr|rs\b/i, format: "inr", score: 4 },
  { re: /result|outcome|trade/i, format: null, score: 1 },
];

/** Parse one cell to a number, or null. */
export function parseNumberCell(raw: string): number | null {
  let s = raw.trim().replace(/^["']|["']$/g, "").trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[−‒–—]/g, "-"); // unicode minus / dashes
  s = s.replace(CURRENCY, "").replace(/\s+/g, "");
  s = s.replace(/%$/, "").replace(/[rR]$/, "");
  s = s.replace(CURRENCY, ""); // "-₹1,200" after the sign
  if (s.startsWith("+")) s = s.slice(1);
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  }
  s = s.replace(CURRENCY, "");
  // Digit grouping: 1,20,000 (Indian) or 120,000 (Western). Reject anything else with commas.
  if (s.includes(",")) {
    if (!/^\d{1,3}(,\d{2})*,\d{3}(\.\d+)?$/.test(s) && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return null;
    s = s.replace(/,/g, "");
  }
  if (!/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

/** Split one CSV line on `delim`, honouring double quotes. */
function splitLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else q = !q;
    } else if (ch === delim && !q) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function detectDelimiter(lines: string[]): string {
  const sample = lines.slice(0, 20).join("\n");
  if (sample.includes("\t")) return "\t";
  if (sample.includes(";")) return ";";
  return ",";
}

function hintFor(cell: string): { format: ReturnFormat | null; score: number } | null {
  const c = cell.trim();
  if (!c || parseNumberCell(c) != null) return null;
  for (const h of HEADER_HINTS) if (h.re.test(c)) return { format: h.format, score: h.score };
  return null;
}

/** Guess the format from the raw cells when the header says nothing. */
function guessFormat(cells: string[], values: number[]): ReturnFormat {
  const pct = cells.filter((c) => /%\s*\)?\s*["']?$/.test(c.trim())).length;
  const cur = cells.filter((c) => CURRENCY.test(c)).length;
  const rr = cells.filter((c) => /\d\s*[rR]\s*\)?["']?$/.test(c.trim())).length;
  const n = Math.max(1, cells.length);
  if (pct / n > 0.5) return "pct";
  if (cur / n > 0.5) return "inr";
  if (rr / n > 0.5) return "r";
  const abs = values.map(Math.abs).sort((a, b) => a - b);
  const med = abs[Math.floor(abs.length / 2)] ?? 0;
  // Rupee P&L is typically hundreds or thousands; R-multiples are single digits.
  return med >= 50 ? "inr" : "r";
}

/**
 * Parse trade returns from text. `force` overrides the detected format (the values are unchanged; only the
 * label and the conversion to R depend on it).
 */
export function parseTrades(text: string, force?: ReturnFormat): ParsedTrades {
  const lines = text
    .replace(/^﻿/, "")
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
  const empty: ParsedTrades = { values: [], format: force ?? "r", column: null, skipped: 0, skippedSamples: [] };
  if (!lines.length) return empty;

  // A bare column: most lines parse whole (this keeps "1,200" from being split on the comma).
  const whole = lines.filter((l) => parseNumberCell(l) != null).length;
  let cells: string[] = [];
  let column: string | null = null;
  let headerFormat: ReturnFormat | null = null;
  let rows: string[];

  if (lines.length > 1 && whole >= (lines.length - 1) * 0.6) {
    const first = hintFor(lines[0]);
    if (parseNumberCell(lines[0]) == null) {
      column = lines[0].replace(/^["']|["']$/g, "");
      headerFormat = first?.format ?? null;
      rows = lines.slice(1);
    } else rows = lines;
    cells = rows;
  } else if (lines.length === 1 || (lines.length === 2 && parseNumberCell(lines[0]) == null && /[,;\t\s]/.test(lines[1]))) {
    // A pasted list on one line (optionally after a header line).
    const body = lines[lines.length - 1];
    if (lines.length === 2) {
      column = lines[0];
      headerFormat = hintFor(lines[0])?.format ?? null;
    }
    // Split on ; or tab or whitespace first; split on commas only when that leaves no grouped numbers.
    let parts = body.split(/[;\t]+|\s+(?=[-+(−₹$\d.])/).filter(Boolean);
    if (parts.length <= 1) parts = body.split(/,\s*/);
    else parts = parts.flatMap((p) => p.split(/,\s+/));
    cells = parts.map((p) => p.replace(/,$/, ""));
    rows = cells;
  } else {
    const delim = detectDelimiter(lines);
    const table = lines.map((l) => splitLine(l, delim));
    const width = Math.max(...table.map((r) => r.length));
    // Header row: the first row where no cell is numeric but at least one is text.
    const hasHeader = table[0].every((c) => parseNumberCell(c) == null);
    const body = hasHeader ? table.slice(1) : table;
    // Choose the column: header hint first, then the column with the most numeric cells
    // (ties prefer the rightmost, where P&L usually sits after dates and symbols).
    let best = -1;
    let bestScore = -Infinity;
    for (let c = 0; c < width; c++) {
      const numeric = body.filter((r) => r[c] != null && parseNumberCell(r[c]) != null).length / Math.max(1, body.length);
      if (numeric < 0.5) continue;
      const hint = hasHeader ? hintFor(table[0][c] ?? "") : null;
      // A date-like or id-like column (all positive integers in order) is unlikely to be returns.
      const vals = body.map((r) => parseNumberCell(r[c] ?? "")).filter((v): v is number => v != null);
      const signed = vals.some((v) => v < 0) && vals.some((v) => v > 0) ? 1 : 0;
      const score = (hint?.score ?? 0) * 10 + signed * 5 + numeric + c * 0.01;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    if (best < 0) return { ...empty, skipped: body.length, skippedSamples: body.slice(0, 3).map((r) => r.join(delim)) };
    if (hasHeader) {
      column = table[0][best].trim().replace(/^"|"$/g, "");
      headerFormat = hintFor(column)?.format ?? null;
    }
    cells = body.map((r) => r[best] ?? "");
    rows = body.map((r) => r.join(delim));
  }

  const values: number[] = [];
  const goodCells: string[] = [];
  const skippedSamples: string[] = [];
  let skipped = 0;
  cells.forEach((c, i) => {
    const v = parseNumberCell(c);
    if (v == null) {
      skipped++;
      if (skippedSamples.length < 3) skippedSamples.push(rows[i]);
    } else {
      values.push(v);
      goodCells.push(c);
    }
  });
  const format = force ?? headerFormat ?? guessFormat(goodCells, values);
  return { values, format, column, skipped, skippedSamples };
}

/** Summary statistics and the 1R unit (average loss) used to convert to R. */
export function summarizeTrades(values: readonly number[], format: ReturnFormat): TradeSummary {
  let wins = 0,
    losses = 0,
    sumW = 0,
    sumL = 0,
    sum = 0;
  for (const v of values) {
    sum += v;
    if (v > 0) {
      wins++;
      sumW += v;
    } else if (v < 0) {
      losses++;
      sumL -= v;
    }
  }
  const n = values.length;
  const avgWin = wins ? sumW / wins : 0;
  const avgLoss = losses ? sumL / losses : 0;
  const unit = format === "r" ? 1 : avgLoss > 0 ? avgLoss : avgWin > 0 ? avgWin : 1;
  const expectancy = n ? sum / n : 0;
  return {
    count: n,
    winRate: n ? wins / n : 0,
    expectancy,
    profitFactor: sumL > 0 ? sumW / sumL : sumW > 0 ? Infinity : 0,
    avgWin,
    avgLoss,
    unit,
    expectancyR: expectancy / unit,
  };
}

/** Convert values to R-multiples by dividing by the 1R unit. */
export const toR = (values: readonly number[], unit: number) => values.map((v) => v / unit);

export const SAMPLE_CSV = [
  "date,symbol,side,pnl_inr,r_multiple",
  ...(() => {
    // Deterministic illustrative swing-trade log: ~52% winners around 1.8R, losers around 1R, risk ₹5,000.
    const rows: string[] = [];
    let s = 20260105;
    const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
    const syms = ["NIFTY", "BANKNIFTY", "RELIANCE", "HDFCBANK", "INFY", "TCS", "SBIN", "ICICIBANK"];
    const d = new Date(Date.UTC(2026, 0, 5));
    for (let i = 0; i < 120; i++) {
      d.setUTCDate(d.getUTCDate() + (rnd() < 0.7 ? 1 : 3));
      const win = rnd() < 0.52;
      const r = win ? 0.4 + rnd() * 2.8 : -(0.5 + rnd() * 0.9);
      const rr = Math.round(r * 100) / 100;
      rows.push(`${d.toISOString().slice(0, 10)},${syms[Math.floor(rnd() * syms.length)]},${rnd() < 0.6 ? "LONG" : "SHORT"},${Math.round(rr * 5000)},${rr}`);
    }
    return rows;
  })(),
].join("\n");
