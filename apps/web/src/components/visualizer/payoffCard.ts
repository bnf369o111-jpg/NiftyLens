/**
 * Social share card: a 1200×675 (16:9) dark PNG drawn directly on a Canvas, so the export needs no
 * DOM-to-image library and looks identical on every browser. Rendered at 2× for sharp text.
 */

import { niceStep, ticksFor } from "@/lib/chart";
import { fmtInt, fmtPnl } from "@/lib/format";
import type { CurvePoint } from "@/lib/options/portfolio";

export interface CardMetric {
  label: string;
  value: string;
  sub?: string;
  tone?: "up" | "down" | "fg" | "warn";
}

export interface CardInput {
  title: string;
  subtitle: string;
  curve: CurvePoint[];
  simLabel: string;
  spot: number;
  breakevens: number[];
  /** Centre and 1σ size of the probability bands (sd = 0 hides them). */
  sdCenter: number;
  sd: number;
  metrics: CardMetric[];
  legs: string[];
}

export const CARD_W = 1200;
export const CARD_H = 675;

const C = {
  bg: "#0b0e14",
  panel: "#121722",
  line: "#232c3d",
  muted: "#7d8aa3",
  fg: "#e6ebf5",
  accent: "#4f8cff",
  up: "#22c55e",
  down: "#ef4444",
  spot: "#fbbf24",
  warn: "#fbbf24",
};
const SANS = 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

function drawChart(ctx: CanvasRenderingContext2D, d: CardInput, x0: number, y0: number, w: number, h: number) {
  const pad = { l: 64, r: 14, t: 26, b: 30 };
  const px = x0 + pad.l;
  const py = y0 + pad.t;
  const pw = w - pad.l - pad.r;
  const ph = h - pad.t - pad.b;
  const pts = d.curve;
  if (pts.length < 2) return;

  const xLo = pts[0].spot;
  const xHi = pts[pts.length - 1].spot;
  const ys = pts.flatMap((p) => [p.expiry, p.sim]);
  const yLo0 = Math.min(0, ...ys);
  const yHi0 = Math.max(0, ...ys);
  const span = yHi0 - yLo0 || 100;
  const yStep = niceStep(span * 1.1, 5);
  const yLo = Math.floor((yLo0 - span * 0.04) / yStep) * yStep;
  const yHi = Math.ceil((yHi0 + span * 0.04) / yStep) * yStep;
  const X = (v: number) => px + ((v - xLo) / (xHi - xLo)) * pw;
  const Y = (v: number) => py + (1 - (v - yLo) / (yHi - yLo)) * ph;
  const zeroY = Y(0);

  ctx.save();
  ctx.beginPath();
  ctx.rect(px, py, pw, ph);
  ctx.clip();

  // Probability bands: ±2σ (fainter) then ±1σ.
  if (d.sd > 0) {
    for (const [k, alpha] of [[2, 0.07], [1, 0.1]] as const) {
      const a = Math.max(X(d.sdCenter - k * d.sd), px);
      const b = Math.min(X(d.sdCenter + k * d.sd), px + pw);
      if (b > a) {
        ctx.fillStyle = `rgba(79,140,255,${alpha})`;
        ctx.fillRect(a, py, b - a, ph);
      }
    }
  }

  // Grid.
  ctx.strokeStyle = C.line;
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 4]);
  for (const t of ticksFor(yLo, yHi, yStep)) {
    ctx.beginPath();
    ctx.moveTo(px, Y(t));
    ctx.lineTo(px + pw, Y(t));
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Expiry area + line, green above zero and red below.
  const path = () => {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(X(p.spot), Y(p.expiry)) : ctx.moveTo(X(p.spot), Y(p.expiry))));
  };
  for (const [above, color, fill] of [
    [true, C.up, "rgba(34,197,94,0.20)"],
    [false, C.down, "rgba(239,68,68,0.18)"],
  ] as const) {
    ctx.save();
    ctx.beginPath();
    if (above) ctx.rect(px, py, pw, zeroY - py);
    else ctx.rect(px, zeroY, pw, py + ph - zeroY);
    ctx.clip();
    path();
    ctx.lineTo(X(xHi), zeroY);
    ctx.lineTo(X(xLo), zeroY);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    path();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.restore();
  }

  // Zero line.
  ctx.strokeStyle = "#4a5670";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(px, zeroY);
  ctx.lineTo(px + pw, zeroY);
  ctx.stroke();

  // Simulated / T+0 curve.
  ctx.setLineDash([7, 5]);
  ctx.strokeStyle = C.accent;
  ctx.lineWidth = 2;
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(X(p.spot), Y(p.sim)) : ctx.moveTo(X(p.spot), Y(p.sim))));
  ctx.stroke();

  // Spot.
  ctx.strokeStyle = C.spot;
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(X(d.spot), py);
  ctx.lineTo(X(d.spot), py + ph);
  ctx.stroke();
  ctx.setLineDash([]);

  // Breakevens.
  for (const b of d.breakevens) {
    if (b < xLo || b > xHi) continue;
    ctx.beginPath();
    ctx.arc(X(b), zeroY, 5, 0, Math.PI * 2);
    ctx.fillStyle = C.bg;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = C.fg;
    ctx.stroke();
  }
  ctx.restore();

  // Labels outside the clip.
  ctx.font = `500 11px ${MONO}`;
  ctx.fillStyle = C.muted;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const t of ticksFor(yLo, yHi, yStep)) ctx.fillText(fmtPnl(t, false), px - 8, Y(t));
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const t of ticksFor(xLo, xHi, niceStep(xHi - xLo, 6))) ctx.fillText(fmtInt(t), X(t), py + ph + 9);

  ctx.textBaseline = "bottom";
  ctx.font = `600 11px ${MONO}`;
  ctx.fillStyle = C.spot;
  if (d.spot >= xLo && d.spot <= xHi) ctx.fillText(`Spot ${fmtInt(d.spot)}`, X(d.spot), py - 6);
  if (d.sd > 0) {
    ctx.fillStyle = "rgba(160,190,255,0.85)";
    ctx.font = `500 10px ${SANS}`;
    ctx.textAlign = "left";
    for (const k of [1, 2]) {
      const a = X(d.sdCenter + k * d.sd);
      if (a > px + 4 && a < px + pw - 60) ctx.fillText(`${k}σ · ${k === 1 ? "68" : "95"}%`, a + 4, py + 14 + (k - 1) * 13);
    }
  }
}

export async function renderPayoffCard(d: CardInput, scale = 2): Promise<HTMLCanvasElement> {
  if (typeof document !== "undefined" && document.fonts?.ready) await document.fonts.ready;
  const canvas = document.createElement("canvas");
  canvas.width = CARD_W * scale;
  canvas.height = CARD_H * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available");
  ctx.scale(scale, scale);

  // Background with a soft accent glow.
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  const glow = ctx.createRadialGradient(CARD_W * 0.15, 0, 0, CARD_W * 0.15, 0, 700);
  glow.addColorStop(0, "rgba(79,140,255,0.12)");
  glow.addColorStop(1, "rgba(79,140,255,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  // Header.
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = C.fg;
  ctx.font = `700 30px ${SANS}`;
  ctx.fillText(fit(ctx, d.title, 820), 40, 58);
  ctx.fillStyle = C.muted;
  ctx.font = `500 15px ${SANS}`;
  ctx.fillText(fit(ctx, d.subtitle, 820), 40, 86);

  ctx.textAlign = "right";
  ctx.font = `700 24px ${SANS}`;
  const lens = "Lens";
  const lensW = ctx.measureText(lens).width;
  ctx.fillStyle = C.accent;
  ctx.fillText(lens, CARD_W - 40, 56);
  ctx.fillStyle = C.fg;
  ctx.fillText("Nifty", CARD_W - 40 - lensW, 56);
  ctx.font = `500 12px ${SANS}`;
  ctx.fillStyle = C.muted;
  ctx.fillText("Options Lab · BSM simulator", CARD_W - 40, 80);

  // Chart panel.
  const cx = 32;
  const cy = 108;
  const cw = 770;
  const ch = 510;
  ctx.fillStyle = C.panel;
  roundRect(ctx, cx, cy, cw, ch, 14);
  ctx.fill();
  ctx.strokeStyle = C.line;
  ctx.lineWidth = 1;
  ctx.stroke();
  // Legend.
  ctx.font = `500 12px ${SANS}`;
  ctx.textAlign = "left";
  let lx = cx + 18;
  const ly = cy + 26;
  const legend: [string, string, boolean][] = [
    [C.up, "At expiry", false],
    [C.accent, d.simLabel, true],
  ];
  for (const [color, label, dashed] of legend) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.setLineDash(dashed ? [5, 4] : []);
    ctx.beginPath();
    ctx.moveTo(lx, ly - 4);
    ctx.lineTo(lx + 18, ly - 4);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = C.muted;
    ctx.fillText(label, lx + 24, ly);
    lx += 34 + ctx.measureText(label).width;
  }
  if (d.sd > 0) {
    ctx.fillStyle = "rgba(79,140,255,0.25)";
    ctx.fillRect(lx, ly - 10, 14, 10);
    ctx.fillStyle = C.muted;
    ctx.fillText("±1σ / ±2σ range", lx + 20, ly);
  }
  drawChart(ctx, d, cx + 6, cy + 36, cw - 12, ch - 44);

  // Metrics column.
  const mx = 830;
  let my = 132;
  for (const m of d.metrics) {
    ctx.textAlign = "left";
    ctx.fillStyle = C.muted;
    ctx.font = `600 11px ${SANS}`;
    ctx.fillText(m.label.toUpperCase(), mx, my);
    ctx.font = `700 22px ${MONO}`;
    ctx.fillStyle = m.tone === "up" ? C.up : m.tone === "down" ? C.down : m.tone === "warn" ? C.warn : C.fg;
    ctx.fillText(fit(ctx, m.value, 330), mx, my + 27);
    if (m.sub) {
      const vw = Math.min(ctx.measureText(m.value).width, 330);
      ctx.font = `500 12px ${SANS}`;
      ctx.fillStyle = C.muted;
      ctx.fillText(fit(ctx, m.sub, 330 - vw - 10), mx + vw + 10, my + 26);
    }
    my += 58;
  }

  // Legs.
  my += 6;
  ctx.strokeStyle = C.line;
  ctx.beginPath();
  ctx.moveTo(mx, my - 18);
  ctx.lineTo(CARD_W - 40, my - 18);
  ctx.stroke();
  ctx.fillStyle = C.muted;
  ctx.font = `600 11px ${SANS}`;
  ctx.fillText("LEGS", mx, my);
  my += 22;
  const shown = d.legs.slice(0, 5);
  ctx.font = `500 13px ${MONO}`;
  for (const l of shown) {
    ctx.fillStyle = l.startsWith("SELL") ? "#fca5a5" : "#86efac";
    ctx.fillText(fit(ctx, l, 330), mx, my);
    my += 20;
  }
  if (d.legs.length > shown.length) {
    ctx.fillStyle = C.muted;
    ctx.fillText(`+${d.legs.length - shown.length} more`, mx, my);
  }

  // Footer.
  ctx.font = `500 12px ${SANS}`;
  ctx.fillStyle = C.muted;
  ctx.textAlign = "left";
  ctx.fillText("Black-Scholes model estimates. For analysis only, not investment advice.", 40, CARD_H - 24);
  ctx.textAlign = "right";
  ctx.font = `700 15px ${SANS}`;
  ctx.fillStyle = C.fg;
  ctx.globalAlpha = 0.75;
  ctx.fillText("nifty-lens.com", CARD_W - 40, CARD_H - 23);
  ctx.globalAlpha = 1;
  return canvas;
}

export async function downloadPayoffCard(d: CardInput, fileName: string): Promise<void> {
  const canvas = await renderPayoffCard(d);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
  if (!blob) throw new Error("Could not create the image");
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
