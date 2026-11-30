import { describe, expect, it } from "vitest";
import { niceStep, ticksFor } from "../chart";

describe("niceStep", () => {
  it("picks 1/2/2.5/5 x 10^n", () => {
    expect(niceStep(10_000, 5)).toBe(2000);
    expect(niceStep(560, 6)).toBe(100);
    expect(niceStep(1200, 5)).toBe(250);
    expect(niceStep(37, 5)).toBe(10);
  });
});

describe("ticksFor", () => {
  it("returns round ticks inside the range", () => {
    expect(ticksFor(25_652, 26_247, 100)).toEqual([25_700, 25_800, 25_900, 26_000, 26_100, 26_200]);
    expect(ticksFor(-6000, 4000, 2000)).toEqual([-6000, -4000, -2000, 0, 2000, 4000]);
  });
});
