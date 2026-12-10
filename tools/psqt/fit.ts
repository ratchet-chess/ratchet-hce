/**
 * The fit of the king-bucketed piece-square tables (engines/ratchet/psq-tables.ts) and the king's flat tables: a
 * sparse linear fit on labeled positions, with every other part of the eval held as the stats build gave it
 * (tools/psqt/meta.ts). It runs in Bun worker threads that each run the step of tools/psqt/kernel.ts.
 *
 *   bun tools/psqt/fit.ts <positions-dir> <meta-dir> <out.f32> [options]
 *
 *   <positions-dir>       the folder meta.ts read: train.pos and valid.pos
 *   <meta-dir>            meta.ts's output for this tree's eval
 *   <out.f32>             the fitted tables, for tools/psqt/write.ts
 *   --k <x>               the K the fit holds (default: the K of tools/texel/maps/ratchet.json)
 *   --score-k <x>         the K that turns the main set's search scores into win probabilities (default: --k)
 *   --eg-pos <dir>        optional endgame positions folder to mix into training batches
 *   --eg-meta <dir>       meta.ts's output for --eg-pos
 *   --eg-share <x>        the share of a batch from --eg-pos (default 0)
 *   --eg-score-k <x>      the K for --eg-pos search scores (default: --score-k)
 *   --blend-score-k <x>   the K for the blend's scored positions (default: --k)
 *   --wdl <x>             the result's weight in a scored position's target (default 0.5)
 *   --l2 <x>              the decay that pulls a bucket toward the shared table (default 0.01)
 *   --scored <x>          the share of a batch from the blend's positions with a score (default 0.05)
 *   --unscored <x>        the share of a batch from the blend's positions without one (default 0.1)
 *   --threads <n>         worker threads (default 24)
 *   --superbatches <n>    superbatches (default 36)
 *   --batches <n>         batches of 16,384 positions per superbatch (default 406)
 *   --check               compares the kernel's gradient with a typed-array step's on one batch, and exits
 *
 * The defaults are the settings the committed tables were fitted with; <artifacts>/runs/hce-reads/kb-psqt/ holds
 * the reads that chose them. Without a blend in <meta-dir>, every batch is from the positions folder.
 *
 * The model. A position's eval is its eval from meta.ts, less the tables' present entries, plus the fitted ones,
 * each tapered and scaled as engines/ratchet/eval.ts does it for that position (records.ts `shares`). So the fit
 * replaces the tables and holds K: no free multiplier stands before the rest of the eval. The fitted weights are a
 * table shared by every bucket, a difference per bucket, and a difference for each of the king's flat squares. The
 * shared table is not decayed, so a bucket with few positions falls back to it. The output folds the shared table
 * into each bucket.
 *
 * The model is linear and the eval is not: a changed table can change the side the endgame scale calls stronger,
 * and the complexity term's bound. So the report is the model's loss. `meta.ts --valid` after a write reads the
 * eval's own.
 *
 * The target of a position with a score is wdl·result + (1 − wdl)·sigmoid(score at K); without a score it is the
 * result. The loss is the squared error of sigmoid(eval at K). The optimizer is AdamW with bias correction, its rate
 * a half cosine over the superbatches, every weight clipped. The weights kept are those of the lowest validation
 * loss, read every sixth superbatch and at the end.
 *
 * A run is exact for a thread count: each batch takes fixed slices of the files in their order, and each weight's
 * gradient is summed in thread order. Workers wait at two barriers a batch, as the net trainer's do.
 *
 * <out.f32> holds, in the engine's unit: [bucket][phase][class][square] for the buckets, then the differences for
 * the king's middlegame and endgame squares. The report beside it scores the rounded tables on the validation sets.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fitK, lossAt } from "./loss.ts";
import {
  BUCKETS,
  CHUNK_MASK,
  CHUNK_SHIFT,
  EVAL_MAX,
  META,
  type Pieces,
  RECORD,
  STRIDE,
  TABLE,
  UNITS_PER_CP,
  blankMeta,
  blankPieces,
  bucketOf,
  loadSharedChunks,
  mirrorOf,
  readMeta,
  readPieces,
  scoreOf,
  shares,
  tableSum,
} from "./records.ts";
import { readTables } from "./tables.ts";

const BATCH = 16384;
/** the most features a position gives: 30 pieces, two views, two phases, bucket and shared; then the kings */
const MAX_FEATURES = 256;
const BETA1 = 0.9,
  BETA2 = 0.999,
  EPS = 1e-8,
  CLIP = 8;
/** the rate's low end and its span above it: the rate starts at their sum */
const RATE_LOW = 0.0002,
  RATE_SPAN = 0.0078;
/** seeds of the two shuffles that order the blend's positions */
const SEED_SCORED = 0x37a10001,
  SEED_UNSCORED = 0x37a10002;
const root = join(import.meta.dirname, "../..");

/** one bucket's weights: both phases */
const BUCKET = 2 * STRIDE;
/** where the king's weights start: after the shared table and every bucket */
const KING = (BUCKETS + 1) * BUCKET;
/** the weights the fit trains */
const WEIGHTS = KING + 128;

/** what a run holds fixed */
interface Settings {
  /** the engine's units in one unit of the sigmoid's input, at the held K */
  unitsPerLogit: number;
  /** logit-per-centipawn multipliers for the main, endgame and blend search-score targets */
  scorePerCp: number;
  egScorePerCp: number;
  blendScorePerCp: number;
  wdl: number;
  l2: number;
  scored: number;
  unscored: number;
  egShare: number;
}

/** a worker's order: play `batches` batches from batch `first` at `rate`, or read the validation set's loss */
type Order = { kind: "train"; first: number; batches: number; rate: number } | { kind: "valid" };

/** the order of the shared counters in `sync` */
const ARRIVED = 0,
  GENERATION = 1;

// ---------------------------------------------------------------- the kernel and its buffers

/** blocks until all `parties` threads have called it */
function barrier(sync: Int32Array, parties: number): void {
  const generation = Atomics.load(sync, GENERATION);
  if (Atomics.add(sync, ARRIVED, 1) === parties - 1) {
    Atomics.store(sync, ARRIVED, 0);
    Atomics.add(sync, GENERATION, 1);
    Atomics.notify(sync, GENERATION);
  } else while (Atomics.load(sync, GENERATION) === generation) Atomics.wait(sync, GENERATION, generation);
}

/** the kernel's buffers for one share of a batch, as views of its memory */
interface Kernel {
  w: Float32Array;
  grad: Float32Array;
  index: Uint32Array;
  value: Float32Array;
  offsets: Uint32Array;
  bases: Float32Array;
  targets: Float32Array;
  sample: Float32Array;
  step(positions: number, train: boolean): number;
}

/** the kernel in its own instance, with buffers for `positions` positions */
function loadKernel(bytes: Uint8Array<ArrayBuffer>, positions: number): Kernel {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
    env: {
      abort: () => {
        throw new Error("kernel abort");
      },
    },
  });
  const wasm = instance.exports as unknown as {
    memory: WebAssembly.Memory;
    base(): number;
    step(...pointers: (number | boolean)[]): number;
  };
  const align = (x: number) => (x + 15) & ~15;
  const features = positions * MAX_FEATURES;
  const w = align(wasm.base());
  const grad = align(w + 4 * WEIGHTS);
  const index = align(grad + 4 * WEIGHTS);
  const value = align(index + 4 * features);
  const offsets = align(value + 4 * features);
  const bases = align(offsets + 4 * (positions + 1));
  const targets = align(bases + 4 * positions);
  const sample = align(targets + 4 * positions);
  const pages = Math.ceil((sample + 4 * positions - wasm.memory.buffer.byteLength) / 65536) + 1;
  if (pages > 0) wasm.memory.grow(pages);
  const memory = wasm.memory.buffer;
  return {
    w: new Float32Array(memory, w, WEIGHTS),
    grad: new Float32Array(memory, grad, WEIGHTS),
    index: new Uint32Array(memory, index, features),
    value: new Float32Array(memory, value, features),
    offsets: new Uint32Array(memory, offsets, positions + 1),
    bases: new Float32Array(memory, bases, positions),
    targets: new Float32Array(memory, targets, positions),
    sample: new Float32Array(memory, sample, positions),
    step: (count, train) => wasm.step(w, grad, WEIGHTS, index, value, offsets, bases, targets, sample, count, train),
  };
}

// ---------------------------------------------------------------- a position's base, target and features

/** the tables' present entries, which a position's base leaves out: [middlegame, endgame] */
type Present = (pieces: Pieces, out: Float64Array) => void;

/**
 * Writes positions `start` to `end` of a set into the kernel's buffers from slot `slot` and feature `cursor`: each
 * one's base, target, weight and features. `order` maps a position's place to its record, or is null for the
 * file's order. Returns the next feature.
 */
function fill(
  k: Kernel,
  recordChunks: Uint8Array[],
  metaChunks: Int16Array[],
  order: Int32Array | null,
  start: number,
  end: number,
  s: Settings,
  scorePerCp: number,
  present: Present,
  slot: number,
  cursor: number,
): number {
  const perUnit = 1 / s.unitsPerLogit;
  const m = blankMeta();
  const pieces = blankPieces();
  const share = new Float64Array(2);
  const now = new Float64Array(2);
  for (let i = start; i < end; i++, slot++) {
    const p = order ? order[i] : i;
    const ci = p >>> CHUNK_SHIFT;
    const lp = p & CHUNK_MASK;
    const records = recordChunks[ci];
    const meta = metaChunks[ci];
    const at = lp * RECORD;
    readMeta(meta, lp, m);
    k.offsets[slot] = cursor;
    k.bases[slot] = m.eval * perUnit;
    k.sample[slot] = m.result >= 0 ? 1 : 0;
    const result = m.result >= 0 ? m.result : 0.5;
    if (m.scored && s.wdl < 1) {
      const score = 1 / (1 + Math.exp(-scoreOf(records, at) * scorePerCp));
      k.targets[slot] = s.wdl * result + (1 - s.wdl) * score;
    } else k.targets[slot] = result;
    if (m.drawn || m.result < 0) continue;
    const [mg, eg] = shares(m, share);
    if (mg === 0 && eg === 0) continue;
    readPieces(records, at, pieces);
    present(pieces, now);
    k.bases[slot] = (m.eval - (mg * now[0] + eg * now[1])) * perUnit;

    for (let view = 0; view < 2; view++) {
      const king = view === 0 ? pieces.whiteKing : pieces.blackKing ^ 56;
      const mirror = mirrorOf(king);
      const bucket = (bucketOf(king, mirror) + 1) * BUCKET;
      const sign = view === 0 ? 1 : -1;
      for (let j = 0; j < pieces.count; j++) {
        const type = pieces.types[j];
        if (type === 5) continue;
        const other = pieces.colors[j] === view ? 0 : 5;
        const entry = (other + type) * 64 + ((view ? pieces.squares[j] ^ 56 : pieces.squares[j]) ^ mirror);
        // the bucket's two phases, then the shared table's
        if (mg > 0) {
          k.index[cursor] = bucket + entry;
          k.value[cursor++] = sign * mg;
        }
        if (eg > 0) {
          k.index[cursor] = bucket + STRIDE + entry;
          k.value[cursor++] = sign * eg;
        }
        if (mg > 0) {
          k.index[cursor] = entry;
          k.value[cursor++] = sign * mg;
        }
        if (eg > 0) {
          k.index[cursor] = STRIDE + entry;
          k.value[cursor++] = sign * eg;
        }
      }
    }
    // the kings' flat squares: White's less Black's, each from its own side
    if (mg > 0) {
      k.index[cursor] = KING + pieces.whiteKing;
      k.value[cursor++] = mg;
      k.index[cursor] = KING + (pieces.blackKing ^ 56);
      k.value[cursor++] = -mg;
    }
    if (eg > 0) {
      k.index[cursor] = KING + 64 + pieces.whiteKing;
      k.value[cursor++] = eg;
      k.index[cursor] = KING + 64 + (pieces.blackKing ^ 56);
      k.value[cursor++] = -eg;
    }
  }
  k.offsets[slot] = cursor;
  return cursor;
}

/** the engine's present tables as `fill` leaves them out */
function presentTables(): Present {
  const [mg, eg] = readTables();
  return (pieces, out) => tableSum(pieces, mg, eg, out);
}

// ---------------------------------------------------------------- the worker

interface ChunkSet {
  records: SharedArrayBuffer[];
  meta: SharedArrayBuffer[];
  count: number;
}

/** what the main thread shares with a worker */
interface Shared {
  kernel: Uint8Array<ArrayBuffer>;
  settings: Settings;
  train: ChunkSet;
  valid: ChunkSet;
  blend: ChunkSet;
  egTrain: ChunkSet;
  scored: SharedArrayBuffer;
  unscored: SharedArrayBuffer;
  weights: SharedArrayBuffer;
  moments: SharedArrayBuffer;
  grads: SharedArrayBuffer;
  sync: SharedArrayBuffer;
  thread: number;
  threads: number;
}

function runWorker(): void {
  const data = workerData as Shared;
  const { thread, threads, settings } = data;
  const unpack = (s: ChunkSet) =>
    [s.records.map((b) => new Uint8Array(b)), s.meta.map((b) => new Int16Array(b))] as const;
  const [train, valid, blend, egTrain] = [
    unpack(data.train),
    unpack(data.valid),
    unpack(data.blend),
    unpack(data.egTrain),
  ];
  const orders = [new Int32Array(data.scored), new Int32Array(data.unscored)];
  const sync = new Int32Array(data.sync);
  const w = new Float32Array(data.weights);
  const m = new Float32Array(data.moments, 0, WEIGHTS);
  const v = new Float32Array(data.moments, WEIGHTS * 4, WEIGHTS);
  const grads = Array.from({ length: threads }, (_, t) => new Float32Array(data.grads, t * WEIGHTS * 4, WEIGHTS));
  const lo = Math.floor((WEIGHTS * thread) / threads);
  const hi = Math.floor((WEIGHTS * (thread + 1)) / threads);
  const chunk = Math.ceil(BATCH / threads) + 64;
  const k = loadKernel(data.kernel, chunk);
  const present = presentTables();
  const share = (count: number) => [
    Math.floor((count * thread) / threads),
    Math.floor((count * (thread + 1)) / threads),
  ];

  // a batch's positions by source: main train, blend scored, blend unscored, and optional endgame blend
  const nScored = Math.round(BATCH * settings.scored);
  const nUnscored = Math.round(BATCH * settings.unscored);
  const nEg = data.egTrain.count > 0 ? Math.round(BATCH * settings.egShare) : 0;
  const perBatch = [BATCH - nScored - nUnscored - nEg, nScored, nUnscored, nEg];
  const counts = [data.train.count, orders[0].length, orders[1].length, data.egTrain.count];
  const batchesIn = perBatch.map((n, i) => (n > 0 ? Math.floor(counts[i] / n) : 1));

  parentPort!.on("message", (order: Order) => {
    let loss = 0;
    if (order.kind === "valid") {
      const [from, to] = share(data.valid.count);
      k.w.set(w);
      for (let at = from; at < to; at += chunk) {
        const end = Math.min(at + chunk, to);
        fill(k, valid[0], valid[1], null, at, end, settings, settings.scorePerCp, present, 0, 0);
        loss += k.step(end - at, false);
      }
      parentPort!.postMessage(loss);
      return;
    }
    const keep = 1 - settings.l2 * order.rate;
    for (let b = 0; b < order.batches; b++) {
      const batch = order.first + b;
      const rate = (order.rate * Math.sqrt(1 - BETA2 ** (batch + 1))) / (1 - BETA1 ** (batch + 1));
      let slot = 0;
      let cursor = 0;
      for (let source = 0; source < 4; source++) {
        if (perBatch[source] === 0) continue;
        const first = (batch % batchesIn[source]) * perBatch[source];
        const [from, to] = share(perBatch[source]);
        const [records, meta] = source === 0 ? train : source === 3 ? egTrain : blend;
        const by = source === 1 ? orders[0] : source === 2 ? orders[1] : null;
        const spc =
          source === 0 ? settings.scorePerCp : source === 3 ? settings.egScorePerCp : settings.blendScorePerCp;
        cursor = fill(k, records, meta, by, first + from, first + to, settings, spc, present, slot, cursor);
        slot += to - from;
      }
      k.w.set(w);
      loss += k.step(slot, true);
      grads[thread].set(k.grad);
      barrier(sync, threads);
      for (let i = lo; i < hi; i++) {
        let sum = 0;
        for (let t = 0; t < threads; t++) sum = Math.fround(sum + grads[t][i]);
        const g = sum / BATCH;
        m[i] = BETA1 * m[i] + (1 - BETA1) * g;
        v[i] = BETA2 * v[i] + (1 - BETA2) * g * g;
        // the shared table and the king's squares are not decayed
        const decay = i < BUCKET || i >= KING ? 1 : keep;
        const x = w[i] * decay - (rate * m[i]) / (Math.sqrt(v[i]) + EPS);
        w[i] = x > CLIP ? CLIP : x < -CLIP ? -CLIP : x;
      }
      barrier(sync, threads);
    }
    parentPort!.postMessage(loss);
  });
  parentPort!.postMessage("ready");
}

// ---------------------------------------------------------------- the fitted tables and their report

/** the fitted weights as the engine's tables hold them: the shared table folded into each bucket, in its unit */
function fold(w: Float32Array, unitsPerLogit: number): Float32Array {
  const out = new Float32Array(TABLE);
  for (let b = 0; b < BUCKETS; b++) {
    for (let i = 0; i < BUCKET; i++) out[b * BUCKET + i] = (w[(b + 1) * BUCKET + i] + w[i]) * unitsPerLogit;
  }
  for (let i = 0; i < 128; i++) out[BUCKETS * BUCKET + i] = w[KING + i] * unitsPerLogit;
  return out;
}

/** a validation set's evals with `tables` in place of the present ones, rounded as the engine stores them */
function evalsWith(tables: Float32Array, records: Uint8Array, meta: Int16Array, present: Present) {
  const stored = Float64Array.from(tables, (x) => Math.max(-32767, Math.min(32767, Math.round(x))));
  const mgOf = new Float64Array(BUCKETS * STRIDE);
  const egOf = new Float64Array(BUCKETS * STRIDE);
  for (let b = 0; b < BUCKETS; b++) {
    mgOf.set(stored.subarray(b * BUCKET, b * BUCKET + STRIDE), b * STRIDE);
    egOf.set(stored.subarray(b * BUCKET + STRIDE, (b + 1) * BUCKET), b * STRIDE);
  }
  const king = BUCKETS * BUCKET;
  const count = records.byteLength / RECORD;
  const evals = new Float64Array(count);
  const m = blankMeta();
  const pieces = blankPieces();
  const share = new Float64Array(2);
  const now = new Float64Array(2);
  const next = new Float64Array(2);
  for (let p = 0; p < count; p++) {
    readMeta(meta, p, m);
    if (m.drawn) continue;
    readPieces(records, p * RECORD, pieces);
    present(pieces, now);
    tableSum(pieces, mgOf, egOf, next);
    const white = pieces.whiteKing;
    const black = pieces.blackKing ^ 56;
    const mg = next[0] - now[0] + stored[king + white] - stored[king + black];
    const eg = next[1] - now[1] + stored[king + 64 + white] - stored[king + 64 + black];
    shares(m, share);
    evals[p] = Math.max(-EVAL_MAX, Math.min(EVAL_MAX, m.eval + share[0] * mg + share[1] * eg));
  }
  return evals;
}

/** the largest sum that one view's entries of `tables` reach in a phase, over a set's positions */
function largestViewSum(tables: Float32Array, records: Uint8Array): number {
  const stored = Float64Array.from(tables, (x) => Math.max(-32767, Math.min(32767, Math.round(x))));
  const pieces = blankPieces();
  let largest = 0;
  for (let p = 0; p < records.byteLength / RECORD; p++) {
    readPieces(records, p * RECORD, pieces);
    for (let view = 0; view < 2; view++) {
      const king = view === 0 ? pieces.whiteKing : pieces.blackKing ^ 56;
      const mirror = mirrorOf(king);
      const bucket = bucketOf(king, mirror) * BUCKET;
      for (let phase = 0; phase < 2; phase++) {
        let sum = 0;
        for (let j = 0; j < pieces.count; j++) {
          const type = pieces.types[j];
          if (type === 5) continue;
          const other = pieces.colors[j] === view ? 0 : 5;
          const square = (view ? pieces.squares[j] ^ 56 : pieces.squares[j]) ^ mirror;
          sum += stored[bucket + phase * STRIDE + (other + type) * 64 + square];
        }
        largest = Math.max(largest, Math.abs(sum));
      }
    }
  }
  return largest;
}

// ---------------------------------------------------------------- the run

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const names = [
    "--k",
    "--score-k",
    "--eg-pos",
    "--eg-meta",
    "--eg-share",
    "--eg-score-k",
    "--blend-score-k",
    "--wdl",
    "--l2",
    "--scored",
    "--unscored",
    "--threads",
    "--superbatches",
    "--batches",
  ];
  const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const values = new Set(names.map(opt));
  const [posDir, metaDir, outPath] = args.filter((a) => !a.startsWith("--") && !values.has(a));
  const check = args.includes("--check");
  if (!posDir || !metaDir || (!outPath && !check)) {
    console.error("usage: bun tools/psqt/fit.ts <positions-dir> <meta-dir> <out.f32> [options]");
    process.exit(1);
  }
  const mapK = (JSON.parse(readFileSync(join(root, "tools/texel/maps/ratchet.json"), "utf8")) as { k: number }).k;
  const k = Number(opt("--k") ?? mapK);
  const scoreK = Number(opt("--score-k") ?? k);
  const egPosDir = opt("--eg-pos");
  const egMetaDir = opt("--eg-meta");
  const egScoreK = Number(opt("--eg-score-k") ?? scoreK);
  const blendScoreK = Number(opt("--blend-score-k") ?? k);
  const cpToLogit = (sk: number) => (sk * Math.LN10) / 400;
  const threads = Number(opt("--threads") ?? 24);
  const superbatches = Number(opt("--superbatches") ?? 36);
  const batches = Number(opt("--batches") ?? 406);
  const hasBlend = existsSync(join(metaDir, "blend-train.pos"));
  const hasEg = Boolean(egPosDir && egMetaDir);
  const settings: Settings = {
    unitsPerLogit: (400 * UNITS_PER_CP) / (k * Math.LN10),
    scorePerCp: cpToLogit(scoreK),
    egScorePerCp: cpToLogit(egScoreK),
    blendScorePerCp: cpToLogit(blendScoreK),
    wdl: Number(opt("--wdl") ?? 0.5),
    l2: Number(opt("--l2") ?? 0.01),
    scored: hasBlend ? Number(opt("--scored") ?? 0.05) : 0,
    unscored: hasBlend ? Number(opt("--unscored") ?? 0.1) : 0,
    egShare: hasEg ? Number(opt("--eg-share") ?? 0) : 0,
  };

  const build = spawnSync("sh", ["tools/build.sh", "psqt-kernel"], { cwd: root, stdio: "inherit" });
  if (build.status !== 0) throw new Error("the kernel did not build");
  const kernel = new Uint8Array(readFileSync(join(root, "build/psqt-kernel.wasm")));
  const loadSet = (posPath: string, metaPath: string): ChunkSet => {
    const pos = loadSharedChunks(posPath, RECORD);
    const meta = loadSharedChunks(metaPath, META * 2);
    if (pos.count !== meta.count) throw new Error(`${posPath} (${pos.count}) and ${metaPath} (${meta.count}) differ`);
    return { records: pos.chunks, meta: meta.chunks, count: pos.count };
  };
  const empty: ChunkSet = { records: [], meta: [], count: 0 };
  const valid = loadSet(join(posDir, "valid.pos"), join(metaDir, "valid.meta"));
  const validRecords = new Uint8Array(valid.records[0]);
  const validMeta = new Int16Array(valid.meta[0]);
  const present = presentTables();

  if (check) {
    const count = 1024;
    const kInst = loadKernel(kernel, count);
    fill(kInst, [validRecords], [validMeta], null, 0, count, settings, settings.scorePerCp, present, 0, 0);
    let seed = 1;
    const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
    const w = Float32Array.from({ length: WEIGHTS }, () => 0.05 * random());
    kInst.w.set(w);
    const loss = kInst.step(count, true);
    const grad = new Float64Array(WEIGHTS);
    let reference = 0;
    for (let p = 0; p < count; p++) {
      let out = kInst.bases[p];
      for (let j = kInst.offsets[p]; j < kInst.offsets[p + 1]; j++) out += w[kInst.index[j]] * kInst.value[j];
      const predicted = 1 / (1 + Math.exp(-out));
      const error = predicted - kInst.targets[p];
      reference += kInst.sample[p] * error * error;
      const dOut = 2 * kInst.sample[p] * error * predicted * (1 - predicted);
      for (let j = kInst.offsets[p]; j < kInst.offsets[p + 1]; j++) grad[kInst.index[j]] += dOut * kInst.value[j];
    }
    let worst = 0;
    let largest = 0;
    for (let i = 0; i < WEIGHTS; i++) {
      worst = Math.max(worst, Math.abs(kInst.grad[i] - grad[i]));
      largest = Math.max(largest, Math.abs(grad[i]));
    }
    console.log(
      `loss ${loss.toFixed(6)} against ${reference.toFixed(6)}; ` +
        `the gradient differs by at most ${worst.toExponential(2)} of ${largest.toExponential(2)}`,
    );
    if (Math.abs(loss - reference) > 1e-4 || worst / largest > 1e-5) throw new Error("the kernel and the step differ");
    return;
  }

  const train = loadSet(join(posDir, "train.pos"), join(metaDir, "train.meta"));
  const blend = hasBlend ? loadSet(join(metaDir, "blend-train.pos"), join(metaDir, "blend-train.meta")) : empty;
  const egTrain =
    hasEg && settings.egShare > 0 ? loadSet(join(egPosDir!, "train.pos"), join(egMetaDir!, "train.meta")) : empty;
  // the blend's positions with a result, by whether they have a score, each list shuffled
  const blendMetaChunks = blend.meta.map((b) => new Int16Array(b));
  const lists: number[][] = [[], []];
  for (let p = 0; p < blend.count; p++) {
    const bm = blendMetaChunks[p >>> CHUNK_SHIFT];
    const lp = p & CHUNK_MASK;
    if (bm[lp * META + 3] >= 0) lists[(bm[lp * META + 2] >> 8) & 1 ? 0 : 1].push(p);
  }
  const orders = lists.map((list, i) => {
    let s = (i === 0 ? SEED_SCORED : SEED_UNSCORED) >>> 0;
    for (let j = list.length - 1; j > 0; j--) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const other = s % (j + 1);
      [list[j], list[other]] = [list[other], list[j]];
    }
    const buffer = new SharedArrayBuffer(list.length * 4);
    new Int32Array(buffer).set(list);
    return buffer;
  });
  const stats = (JSON.parse(readFileSync(join(metaDir, "meta.json"), "utf8")) as { stats: string }).stats;
  console.log(
    `${train.count} training and ${valid.count} validation positions; ` +
      `the blend's ${lists[0].length} with a score and ${lists[1].length} without; ` +
      `K ${k}, ${threads} threads; metadata of stats build ${stats.slice(0, 12)}`,
  );

  const weights = new SharedArrayBuffer(WEIGHTS * 4);
  const common = {
    kernel,
    settings,
    train,
    valid,
    blend,
    egTrain,
    scored: orders[0],
    unscored: orders[1],
    weights,
    moments: new SharedArrayBuffer(WEIGHTS * 8),
    grads: new SharedArrayBuffer(threads * WEIGHTS * 4),
    sync: new SharedArrayBuffer(16),
    threads,
  };
  const workers = await Promise.all(
    Array.from({ length: threads }, (_, thread) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { ...common, thread } satisfies Shared });
      return new Promise<Worker>((resolve) => worker.once("message", () => resolve(worker)));
    }),
  );
  const run = (order: Order): Promise<number> =>
    Promise.all(
      workers.map(
        (worker) =>
          new Promise<number>((resolve) => {
            worker.once("message", resolve);
            worker.postMessage(order);
          }),
      ),
    ).then((losses) => losses.reduce((a, b) => a + b, 0));

  const began = performance.now();
  const validCount = valid.count;
  let bestLoss = Infinity;
  let best = new Float32Array(WEIGHTS);
  for (let sb = 0; sb < superbatches; sb++) {
    const done = sb / Math.max(1, superbatches - 1);
    const rate = RATE_LOW + RATE_SPAN * 0.5 * (1 + Math.cos(Math.PI * done));
    const loss = (await run({ kind: "train", first: sb * batches, batches, rate })) / (batches * BATCH);
    if ((sb + 1) % 6 !== 0 && sb !== superbatches - 1) continue;
    const validLoss = (await run({ kind: "valid" })) / validCount;
    console.log(`superbatch ${sb + 1} | train loss ${loss.toFixed(6)} | valid loss ${validLoss.toFixed(6)}`);
    if (validLoss < bestLoss) {
      bestLoss = validLoss;
      best = new Float32Array(weights).slice();
    }
  }
  for (const worker of workers) await worker.terminate();
  const tables = fold(best, settings.unitsPerLogit);
  writeFileSync(outPath, new Uint8Array(tables.buffer));
  console.log(`${((performance.now() - began) / 1000).toFixed(0)} s; wrote ${outPath}`);

  // the report: the Texel loss of the rounded tables, beside the present ones', on each validation set
  const sets: [string, Uint8Array, Int16Array][] = [["valid", validRecords, validMeta]];
  if (hasBlend) {
    const blendValid = new Uint8Array(readFileSync(join(metaDir, "blend-valid.pos")));
    const file = readFileSync(join(metaDir, "blend-valid.meta"));
    sets.push(["blend valid", blendValid, new Int16Array(file.buffer, file.byteOffset, file.byteLength / 2)]);
  }
  for (const [name, records, meta] of sets) {
    const now = Float64Array.from({ length: meta.length / META }, (_, p) => meta[p * META]);
    const fitted = evalsWith(tables, records, meta, present);
    const line = (evals: Float64Array) => {
      const bestK = fitK(evals, meta);
      return `loss ${lossAt(evals, meta, k).toFixed(6)} at K ${k}, best K ${bestK.toFixed(4)}`;
    };
    console.log(`${name}: present tables ${line(now)}; fitted tables ${line(fitted)}`);
  }
  let largestEntry = 0;
  for (let i = 0; i < BUCKETS * BUCKET; i++) largestEntry = Math.max(largestEntry, Math.abs(Math.round(tables[i])));
  const viewSum = Math.max(...sets.map(([, records]) => largestViewSum(tables, records)));
  console.log(`largest entry ${largestEntry}; largest sum of one view's entries in a phase ${viewSum}`);
  if (viewSum > 32767) throw new Error("one view's entries pass an i16, which the engine's packed score cannot hold");
}

if (isMainThread) await main();
else runWorker();
