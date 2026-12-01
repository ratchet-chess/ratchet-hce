/**
 * The eval's error by bucket: for each bucket of a dataset's positions, its count, the mean result and the mean
 * prediction σ(eval) from the side the endgame half favors, their difference (the bias: above 0, the eval
 * over-values that side), and Texel's loss on training and validation (optimize.ts loss). The parts come from the
 * stats build (parts.ts), which checks every position's eval.
 *
 *   bun tools/texel/diag.ts <dataset.bin> [--by <fields>] [--max-phase <n>] [--min <n>] [--k <K>]
 *       [--from <n>] [--limit <n>]
 *
 * --by        the bucket's fields, comma-separated: branch (endgameScale's return), pieces (the pieces besides kings
 *             and pawns, strong side first), diff (strong pawns minus weak), pawns, men, phase, band (the eval in
 *             centipawns from the strong side, in bands from 0 to 500). Default
 *             branch,pieces,diff
 * --max-phase only positions whose phase is below it (default 24: every position whose endgame half weighs)
 * --min       only buckets with at least this many validation positions (default 20)
 * --k         K (default the map's, tools/texel/maps/ratchet.json)
 * --from      start at record n, as at a joined dataset's part (default 0)
 * --limit     read only n records
 *
 * The table goes to stdout as TSV, the largest buckets first.
 */
import { sigma } from "./optimize.ts";
import { UNITS_PER_CP, bucketOf, mapK, parseBy, readParts, recombine } from "./parts.ts";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dataset = args[0];
if (!dataset || dataset.startsWith("--")) throw new Error("usage: bun tools/texel/diag.ts <dataset.bin> [options]");
const by = parseBy(opt("--by") ?? "branch,pieces,diff");
const maxPhase = Number(opt("--max-phase") ?? 24);
const min = Number(opt("--min") ?? 20);
const K = Number(opt("--k") ?? mapK());
const limit = Number(opt("--limit") ?? Infinity);
const from = Number(opt("--from") ?? 0);

const p = await readParts(dataset, maxPhase, limit, from);

interface Sums {
  n: [number, number];
  result: number;
  pred: number;
  loss: [number, number];
  abs: number;
}
const buckets = new Map<string, Sums>();
for (let i = 0; i < p.count; i++) {
  const key = bucketOf(p, i, by);
  let s = buckets.get(key);
  if (!s) buckets.set(key, (s = { n: [0, 0], result: 0, pred: 0, loss: [0, 0], abs: 0 }));
  const cp = recombine(p, i) / UNITS_PER_CP;
  const q = sigma(cp, K);
  const r = p.result[i];
  const v = p.valid[i];
  s.n[v]++;
  s.loss[v] += (r - q) * (r - q);
  // the bias and the means over every position, from the strong side
  s.result += p.strong[i] ? 1 - r : r;
  s.pred += p.strong[i] ? 1 - q : q;
  s.abs += Math.abs(cp);
}

const f = (x: number, d = 4) => x.toFixed(d);
console.log(
  ["bucket", "train", "valid", "result", "predicted", "bias", "loss_train", "loss_valid", "mean_abs_cp"].join("\t"),
);
const rows = [...buckets]
  .filter(([, s]) => s.n[1] >= min)
  .sort((a, b) => b[1].n[0] + b[1].n[1] - a[1].n[0] - a[1].n[1]);
for (const [key, s] of rows) {
  const n = s.n[0] + s.n[1];
  console.log(
    [
      key,
      s.n[0],
      s.n[1],
      f(s.result / n),
      f(s.pred / n),
      f((s.pred - s.result) / n),
      f(s.loss[0] / Math.max(1, s.n[0]), 5),
      f(s.loss[1] / Math.max(1, s.n[1]), 5),
      f(s.abs / n, 0),
    ].join("\t"),
  );
}
console.error(
  `diag: ${p.count} positions read, every eval recombined exactly; ` +
    `${rows.length} buckets of ${buckets.size} shown, K ${K}`,
);
