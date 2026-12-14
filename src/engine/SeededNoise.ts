export const WORLD_SEED = 20261208;

/**
 * Deterministic 32-bit integer hash (SplitMix-style) for seeded gradient noise.
 */
function hash1D(i: number, seed: number): number {
  let h = Math.imul(i ^ seed, 0x27d4eb2d);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h = h ^ (h >>> 16);
  // Map to [-1, 1]
  return ((h >>> 0) / 0xffffffff) * 2 - 1;
}

/** Quintic smoothstep (Perlin fade curve) */
function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Deterministic 1D gradient noise in [-1, 1].
 */
export function noise1D(x: number, seed: number = WORLD_SEED): number {
  const xi = Math.floor(x);
  const xf = x - xi;
  const g0 = hash1D(xi, seed);
  const g1 = hash1D(xi + 1, seed);
  const d0 = g0 * xf;
  const d1 = g1 * (xf - 1);
  const u = fade(xf);
  return (d0 + (d1 - d0) * u) * 2;
}

/**
 * Multi-octave Fractal Brownian Motion (FBM) in approximately [-1, 1].
 */
export function fbm1D(
  x: number,
  octaves = 4,
  lacunarity = 2.0,
  gain = 0.5,
  seed: number = WORLD_SEED
): number {
  let sum = 0;
  let amplitude = 1;
  let frequency = 1;
  let maxAmp = 0;

  for (let i = 0; i < octaves; i++) {
    sum += noise1D(x * frequency, seed + i * 1013) * amplitude;
    maxAmp += amplitude;
    frequency *= lacunarity;
    amplitude *= gain;
  }

  return maxAmp > 0 ? sum / maxAmp : 0;
}
