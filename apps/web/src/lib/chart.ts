/** 1, 2, 2.5 or 5 x 10^n: a round step that splits `range` into about `n` intervals. */
export function niceStep(range: number, n: number): number {
  const raw = Math.max(range, 1e-9) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

export function ticksFor(lo: number, hi: number, step: number): number[] {
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Number(v.toFixed(6)));
  return out;
}
