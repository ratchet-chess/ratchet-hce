/**
 * The endgame half's scale by bucket: for each bucket, the factor on endgameScale's return that minimizes Texel's
 * loss on the training positions, and what that factor does on the validation positions. The eval is recombined
 * from its parts (parts.ts) at the scaled return, with the engine's own arithmetic, so a factor of 1 is the engine's
 * eval exactly. A factor is a size per bucket, not a value to write: endgameScale's returns are a formula, and a
 * bucket whose best factor stands apart from 1 on both splits names a form to test.
 *
 *   bun tools/texel/scale-opt.ts <dataset.bin> [--by <fields>] [--max-phase <n>] [--min <n>] [--k <K>]
 *       [--from <n>] [--limit <n>] [--step <f>] [--top <f>]
 *
 * --by, --max-phase, --min, --k, --from and --limit are diag.ts's. Positions at the full phase, where the endgame half
 * weighs nothing, and the draws by material are left out.
 * --step  the factors' step (default 1/32)
 * --top   the greatest factor tried (default 2)
 *
 * The table goes to stdout as TSV: per bucket its counts, the mean return, the best factor on training and on
 * validation, the validation loss at 1 and at the training's best factor, and the difference.
 */
import * as slots from "../../engines/ratchet/stats-slots.ts";
import { sigma } from "./optimize.ts";
import { UNITS_PER_CP, bucketOf, mapK, parseBy, readParts, recombine } from "./parts.ts";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dataset = args[0];
if (!dataset || dataset.startsWith("--"))
  throw new Error("usage: bun tools/texel/scale-opt.ts <dataset.bin> [options]");
const by = parseBy(opt("--by") ?? "branch,pieces,diff");
const maxPhase = Number(opt("--max-phase") ?? 24);
const min = Number(opt("--min") ?? 20);
const K = Number(opt("--k") ?? mapK());
const limit = Number(opt("--limit") ?? Infinity);
const from = Number(opt("--from") ?? 0);
const step = Number(opt("--step") ?? 1 / 32);
const top = Number(opt("--top") ?? 2);

const p = await readParts(dataset, maxPhase, limit, from);

const buckets = new Map<string, number[]>();
for (let i = 0; i < p.count; i++) {
  if (
    p.branch[i] === slots.B_DRAWN ||
    p.branch[i] === slots.B_FULL_PHASE ||
    p.branch[i] === slots.B_KPK ||
    p.branch[i] === slots.B_KNNKP ||
    p.branch[i] === slots.B_KBNK
  ) {
    continue;
  }
  const key = bucketOf(p, i, by);
  let list = buckets.get(key);
  if (!list) buckets.set(key, (list = []));
  list.push(i);
}

/** the mean loss of `list`'s positions of one split, with each return times `factor` */
function lossAt(list: number[], valid: number, factor: number): number {
  let sum = 0;
  let n = 0;
  for (const i of list) {
    if (p.valid[i] !== valid) continue;
    const cp = recombine(p, i, Math.round(p.scale[i] * factor)) / UNITS_PER_CP;
    const e = p.result[i] - sigma(cp, K);
    sum += e * e;
    n++;
  }
  return n ? sum / n : NaN;
}

const factors: number[] = [];
for (let f = 0; f <= top + 1e-9; f += step) factors.push(f);
const best = (list: number[], valid: number) => {
  let at = 1;
  let low = Infinity;
  for (const f of factors) {
    const l = lossAt(list, valid, f);
    if (l < low) [low, at] = [l, f];
  }
  return at;
};

console.log(
  [
    "bucket",
    "train",
    "valid",
    "mean_scale",
    "best_train",
    "best_valid",
    "loss_valid_at_1",
    "loss_valid_at_best_train",
    "delta",
  ].join("\t"),
);
const rows = [...buckets]
  .map(([key, list]) => ({ key, list, valid: list.filter((i) => p.valid[i]).length }))
  .filter((b) => b.valid >= min)
  .sort((a, b) => b.list.length - a.list.length);
for (const { key, list, valid } of rows) {
  const bt = best(list, 0);
  const bv = best(list, 1);
  const at1 = lossAt(list, 1, 1);
  const atBest = lossAt(list, 1, bt);
  const mean = list.reduce((s, i) => s + p.scale[i], 0) / list.length;
  console.log(
    [
      key,
      list.length - valid,
      valid,
      mean.toFixed(1),
      bt.toFixed(3),
      bv.toFixed(3),
      at1.toFixed(5),
      atBest.toFixed(5),
      (atBest - at1).toFixed(5),
    ].join("\t"),
  );
}
console.error(
  `scale-opt: ${p.count} positions read, every eval recombined exactly; ${rows.length} buckets shown, K ${K}`,
);
