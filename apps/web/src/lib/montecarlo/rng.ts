/**
 * Seedable PRNG helpers. Mulberry32 is a tiny 32-bit generator with a single uint32 of state, so the
 * engine can keep one independent stream per simulated path in a Uint32Array.
 */

/** Mulberry32 as a closure: returns uniforms in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Advance the Mulberry32 state stored at `states[i]` and return a uniform in [0, 1).
 * Same output sequence as `mulberry32(states[i])`.
 */
export function nextUniform(states: Uint32Array, i: number): number {
  const a = (states[i] + 0x6d2b79f5) >>> 0;
  states[i] = a;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Derive a well-mixed 32-bit seed for path `i` from the run seed (SplitMix32-style finaliser). */
export function pathSeed(seed: number, i: number): number {
  let z = (seed ^ Math.imul(i + 1, 0x9e3779b9)) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  return (z ^ (z >>> 16)) >>> 0;
}

/** A fresh random seed (used when the seed is not locked). */
export const randomSeed = () => (Math.random() * 4294967296) >>> 0;
