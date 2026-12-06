/**
 * The Texel loss of a set of evals against the games' results, and the K that minimizes it, for the king-bucketed
 * tables' fit (tools/psqt/meta.ts and fit.ts).
 */
import { sigma } from "../texel/optimize.ts";
import { META, UNITS_PER_CP } from "./records.ts";

/**
 * The mean squared error of sigma(eval) against the result at `k`, over the positions that have a result and that
 * `keep` takes. `evals` are from White's view in the engine's unit; `meta` gives each position's result.
 */
export function lossAt(evals: ArrayLike<number>, meta: Int16Array, k: number, keep?: (p: number) => boolean): number {
  let sum = 0;
  let count = 0;
  for (let p = 0; p < evals.length; p++) {
    const result = meta[p * META + 3];
    if (result < 0 || (keep && !keep(p))) continue;
    const error = result / 10000 - sigma(evals[p] / UNITS_PER_CP, k);
    sum += error * error;
    count++;
  }
  return count ? sum / count : NaN;
}

/** the K that minimizes lossAt: golden-section search over log K */
export function fitK(evals: ArrayLike<number>, meta: Int16Array, keep?: (p: number) => boolean): number {
  const ratio = (Math.sqrt(5) - 1) / 2;
  let lo = Math.log(0.2);
  let hi = Math.log(3);
  let a = hi - ratio * (hi - lo);
  let b = lo + ratio * (hi - lo);
  let lossA = lossAt(evals, meta, Math.exp(a), keep);
  let lossB = lossAt(evals, meta, Math.exp(b), keep);
  for (let i = 0; i < 40; i++) {
    if (lossA < lossB) {
      hi = b;
      b = a;
      lossB = lossA;
      a = hi - ratio * (hi - lo);
      lossA = lossAt(evals, meta, Math.exp(a), keep);
    } else {
      lo = a;
      a = b;
      lossA = lossB;
      b = lo + ratio * (hi - lo);
      lossB = lossAt(evals, meta, Math.exp(b), keep);
    }
  }
  return Math.exp((lo + hi) / 2);
}
