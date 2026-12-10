/**
 * Sparse linear fit of the king-pawn tables (engines/ratchet/kp-tables.ts): king-wing-mirrored own-own and own-enemy
 * pawn pairs, with every other part of the eval held fixed as tools/psqt/meta.ts recorded it. Uses a hierarchical
 * parameterization (pawn-file-mirrored parent plus king-wing-mirrored residual) folded and symmetrized at export into
 * the 1,128 upper-triangle own-own entries and 2,304 own-enemy entries per phase.
 *
 *   bun tools/psqt/kp-fit.ts <positions-dir> <meta-dir> <out.f32> [options]
 *
 *   --k <x>               the K the fit holds (default: tools/texel/maps/ratchet.json)
 *   --score-k <x>         the K for main search-score targets (default: --k)
 *   --eg-pos <dir>        optional endgame positions folder to mix into training batches
 *   --eg-meta <dir>       meta.ts's output for --eg-pos
 *   --eg-share <x>        the share of a batch from --eg-pos (default 0)
 *   --eg-score-k <x>      the K for --eg-pos search scores (default: --score-k)
 *   --blend-score-k <x>   the K for the blend's scored positions (default: --k)
 *   --wdl <x>             the result's weight in a scored position's target (default 0.5)
 *   --l2 <x>              weight decay on all residual pawn-pair weights (default 0.01)
 *   --scored <x>          blend scored batch share (default 0.05)
 *   --unscored <x>        blend unscored batch share (default 0.1)
 *   --threads <n>         worker threads (default 24)
 *   --superbatches <n>    superbatches (default 36)
 *   --batches <n>         batches of 16,384 positions per superbatch (default 406)
 *   --check               checks kernel gradient parity and horizontal/color symmetries, then exits
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import {
  KP_PP_TABLE,
  PP_OE_LEN,
  PP_OO_LEN,
  type PawnPairTables,
  expandPawnPairs,
  pawnPairSum,
  readPawnPairTables,
} from "./kp-tables.ts";
import { fitK, lossAt } from "./loss.ts";
import {
  CHUNK_MASK,
  CHUNK_SHIFT,
  EVAL_MAX,
  META,
  type Pieces,
  RECORD,
  UNITS_PER_CP,
  blankMeta,
  blankPieces,
  loadSharedChunks,
  mirrorOf,
  readMeta,
  readPieces,
  scoreOf,
  shares,
} from "./records.ts";

const BATCH = 16384;
/** up to 16 own pawns x (15 own + 16 enemy) x 2 sides x 2 phases x 2 levels (parent + leaf) */
const MAX_FEATURES = 1536;
const BETA1 = 0.9;
const BETA2 = 0.999;
const EPS = 1e-8;
const CLIP = 8;
const RATE_LOW = 0.0002;
const RATE_SPAN = 0.0078;
const SEED_SCORED = 0x37a10001;
const SEED_UNSCORED = 0x37a10002;
const root = join(import.meta.dirname, "../..");

/** shared pawn-file-mirrored parent slots: 24 x 48 own-own + 24 x 48 own-enemy */
const PP_ALL_SLOTS = 2304;
/** king-wing-mirrored residual slots: 48 x 48 own-own + 48 x 48 own-enemy */
const PP_KMIR_SLOTS = 4608;
const LEAF_OFF = PP_ALL_SLOTS * 2;
const WEIGHTS = (PP_ALL_SLOTS + PP_KMIR_SLOTS) * 2;

interface Settings {
  unitsPerLogit: number;
  scorePerCp: number;
  egScorePerCp: number;
  blendScorePerCp: number;
  wdl: number;
  l2: number;
  scored: number;
  unscored: number;
  egShare: number;
}

type Order = { kind: "train"; first: number; batches: number; rate: number } | { kind: "valid" };
const ARRIVED = 0;
const GENERATION = 1;

function barrier(sync: Int32Array, parties: number): void {
  const generation = Atomics.load(sync, GENERATION);
  if (Atomics.add(sync, ARRIVED, 1) === parties - 1) {
    Atomics.store(sync, ARRIVED, 0);
    Atomics.add(sync, GENERATION, 1);
    Atomics.notify(sync, GENERATION);
  } else {
    while (Atomics.load(sync, GENERATION) === generation) Atomics.wait(sync, GENERATION, generation);
  }
}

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

function loadKernel(bytes: Uint8Array<ArrayBuffer>, positions: number): Kernel {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
    env: {
      abort: () => {
        throw new Error("the kernel aborted");
      },
    },
  });
  const wasm = instance.exports as unknown as {
    memory: WebAssembly.Memory;
    base(): number;
    step(...args: (number | boolean)[]): number;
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
  const need = sample + 4 * positions;
  const pages = Math.ceil((need - wasm.memory.buffer.byteLength) / 65536) + 1;
  if (pages > 0) wasm.memory.grow(pages);
  const mem = wasm.memory.buffer;
  return {
    w: new Float32Array(mem, w, WEIGHTS),
    grad: new Float32Array(mem, grad, WEIGHTS),
    index: new Uint32Array(mem, index, features),
    value: new Float32Array(mem, value, features),
    offsets: new Uint32Array(mem, offsets, positions + 1),
    bases: new Float32Array(mem, bases, positions),
    targets: new Float32Array(mem, targets, positions),
    sample: new Float32Array(mem, sample, positions),
    step: (count, train) => wasm.step(w, grad, WEIGHTS, index, value, offsets, bases, targets, sample, count, train),
  };
}

function emitPawnPairs(
  pieces: Pieces,
  mg: number,
  eg: number,
  idx: Uint32Array,
  val: Float32Array,
  cursor: number,
): number {
  const wP: number[] = [];
  const bP: number[] = [];
  for (let k = 0; k < pieces.count; k++) {
    if (pieces.types[k] !== 0) continue;
    if (pieces.colors[k] === 0) wP.push(pieces.squares[k]);
    else bP.push(pieces.squares[k]);
  }
  for (let us = 0; us < 2; us++) {
    const own = us === 0 ? wP : bP;
    if (own.length === 0) continue;
    const ene = us === 0 ? bP : wP;
    const flip = us === 0 ? 0 : 56;
    const ourKing = us === 0 ? pieces.whiteKing : pieces.blackKing;
    const mirK = mirrorOf(ourKing);
    const sign = us === 0 ? 1 : -1;
    for (let i = 0; i < own.length; i++) {
      const s1 = own[i] ^ flip;
      const r1 = (s1 >> 3) - 1;
      if (r1 < 0 || r1 > 5) continue;
      const mirP = (s1 & 7) >= 4 ? 7 : 0;
      const p1 = r1 * 4 + ((s1 ^ mirP) & 3);
      const q1 = r1 * 8 + ((s1 ^ mirK) & 7);
      for (let j = 0; j < own.length; j++) {
        if (i === j) continue;
        const s2Raw = own[j] ^ flip;
        const r2 = (s2Raw >> 3) - 1;
        if (r2 < 0 || r2 > 5) continue;
        const p2 = r2 * 8 + ((s2Raw ^ mirP) & 7);
        const q2 = r2 * 8 + ((s2Raw ^ mirK) & 7);
        const pBase = (p1 * 48 + p2) * 2;
        const lBase = LEAF_OFF + (q1 * 48 + q2) * 2;
        if (mg !== 0) {
          idx[cursor] = pBase;
          val[cursor++] = sign * 0.5 * mg;
          idx[cursor] = lBase;
          val[cursor++] = sign * 0.5 * mg;
        }
        if (eg !== 0) {
          idx[cursor] = pBase + 1;
          val[cursor++] = sign * 0.5 * eg;
          idx[cursor] = lBase + 1;
          val[cursor++] = sign * 0.5 * eg;
        }
      }
      for (let j = 0; j < ene.length; j++) {
        const s2Raw = ene[j] ^ flip;
        const r2 = (s2Raw >> 3) - 1;
        if (r2 < 0 || r2 > 5) continue;
        const p2 = r2 * 8 + ((s2Raw ^ mirP) & 7);
        const q2 = r2 * 8 + ((s2Raw ^ mirK) & 7);
        const pBase = (1152 + p1 * 48 + p2) * 2;
        const lBase = LEAF_OFF + (2304 + q1 * 48 + q2) * 2;
        if (mg !== 0) {
          idx[cursor] = pBase;
          val[cursor++] = sign * mg;
          idx[cursor] = lBase;
          val[cursor++] = sign * mg;
        }
        if (eg !== 0) {
          idx[cursor] = pBase + 1;
          val[cursor++] = sign * eg;
          idx[cursor] = lBase + 1;
          val[cursor++] = sign * eg;
        }
      }
    }
  }
  return cursor;
}

function fill(
  k: Kernel,
  recordChunks: Uint8Array[],
  metaChunks: Int16Array[],
  order: Int32Array | null,
  start: number,
  end: number,
  s: Settings,
  scorePerCp: number,
  present: PawnPairTables,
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
    pawnPairSum(pieces, present, now);
    k.bases[slot] = (m.eval - (mg * now[0] + eg * now[1])) * perUnit;
    cursor = emitPawnPairs(pieces, mg, eg, k.index, k.value, cursor);
  }
  k.offsets[slot] = cursor;
  return cursor;
}

interface ChunkSet {
  records: SharedArrayBuffer[];
  meta: SharedArrayBuffer[];
  count: number;
}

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
  const present = readPawnPairTables();
  const share = (count: number) => [
    Math.floor((count * thread) / threads),
    Math.floor((count * (thread + 1)) / threads),
  ];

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
        const x = w[i] * keep - (rate * m[i]) / (Math.sqrt(v[i]) + EPS);
        w[i] = x > CLIP ? CLIP : x < -CLIP ? -CLIP : x;
      }
      barrier(sync, threads);
    }
    parentPort!.postMessage(loss);
  });
  parentPort!.postMessage("ready");
}

/** folds parent + leaf weights into [ooMg[1128], ooEg[1128], oeMg[2304], oeEg[2304]] in engine units */
function fold(w: Float32Array, unitsPerLogit: number): Float32Array {
  const out = new Float32Array(KP_PP_TABLE);
  const ooPair = (q1: number, q2: number, ph: number) => {
    const r1 = q1 >> 3;
    const f1 = q1 & 7;
    const mirP = f1 >= 4 ? 7 : 0;
    const p1 = r1 * 4 + ((f1 ^ mirP) & 3);
    const p2 = (q2 >> 3) * 8 + ((q2 & 7) ^ mirP);
    return w[(p1 * 48 + p2) * 2 + ph] + w[LEAF_OFF + (q1 * 48 + q2) * 2 + ph];
  };
  let tri = 0;
  for (let a = 0; a < 48; a++) {
    for (let b = a + 1; b < 48; b++) {
      out[tri] = 0.5 * (ooPair(a, b, 0) + ooPair(b, a, 0)) * unitsPerLogit;
      out[PP_OO_LEN + tri] = 0.5 * (ooPair(a, b, 1) + ooPair(b, a, 1)) * unitsPerLogit;
      tri++;
    }
  }
  const oeOff = 2 * PP_OO_LEN;
  for (let q1 = 0; q1 < 48; q1++) {
    const r1 = q1 >> 3;
    const f1 = q1 & 7;
    const mirP = f1 >= 4 ? 7 : 0;
    const p1 = r1 * 4 + ((f1 ^ mirP) & 3);
    for (let q2 = 0; q2 < 48; q2++) {
      const p2 = (q2 >> 3) * 8 + ((q2 & 7) ^ mirP);
      const pBase = (1152 + p1 * 48 + p2) * 2;
      const lBase = LEAF_OFF + (2304 + q1 * 48 + q2) * 2;
      const idx = q1 * 48 + q2;
      out[oeOff + idx] = (w[pBase] + w[lBase]) * unitsPerLogit;
      out[oeOff + PP_OE_LEN + idx] = (w[pBase + 1] + w[lBase + 1]) * unitsPerLogit;
    }
  }
  return out;
}

function quantizeTables(folded: Float32Array): PawnPairTables {
  const clamp = (x: number) => Math.max(-32767, Math.min(32767, Math.round(x)));
  const ooMg = Int16Array.from(folded.subarray(0, PP_OO_LEN), clamp);
  const ooEg = Int16Array.from(folded.subarray(PP_OO_LEN, 2 * PP_OO_LEN), clamp);
  const oeMg = Int16Array.from(folded.subarray(2 * PP_OO_LEN, 2 * PP_OO_LEN + PP_OE_LEN), clamp);
  const oeEg = Int16Array.from(folded.subarray(2 * PP_OO_LEN + PP_OE_LEN), clamp);
  return expandPawnPairs(ooMg, ooEg, oeMg, oeEg);
}

function evalsWith(
  tables: PawnPairTables,
  records: Uint8Array,
  meta: Int16Array,
  present: PawnPairTables,
): { evals: Float64Array; maxKp: number } {
  const count = records.byteLength / RECORD;
  const evals = new Float64Array(count);
  const m = blankMeta();
  const pieces = blankPieces();
  const share = new Float64Array(2);
  const now = new Float64Array(2);
  const next = new Float64Array(2);
  let maxKp = 0;
  for (let p = 0; p < count; p++) {
    readMeta(meta, p, m);
    if (m.drawn) continue;
    readPieces(records, p * RECORD, pieces);
    pawnPairSum(pieces, present, now);
    pawnPairSum(pieces, tables, next);
    maxKp = Math.max(maxKp, Math.abs(next[0]), Math.abs(next[1]));
    const [mg, eg] = shares(m, share);
    const value = m.eval + mg * (next[0] - now[0]) + eg * (next[1] - now[1]);
    evals[p] = Math.max(-EVAL_MAX, Math.min(EVAL_MAX, value));
  }
  return { evals, maxKp };
}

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
    console.error("usage: bun tools/psqt/kp-fit.ts <positions-dir> <meta-dir> <out.f32> [options]");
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
  const present = readPawnPairTables();

  if (check) {
    const count = 512;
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
    const folded = fold(w, settings.unitsPerLogit);
    const qTables = quantizeTables(folded);
    const pieces = blankPieces();
    const mirP = blankPieces();
    const swpP = blankPieces();
    const s0 = new Float64Array(2);
    const s1 = new Float64Array(2);
    const s2 = new Float64Array(2);
    let maxMir = 0;
    let maxSwp = 0;
    for (let p = 0; p < count; p++) {
      readPieces(validRecords, p * RECORD, pieces);
      pawnPairSum(pieces, qTables, s0);
      mirP.count = pieces.count;
      mirP.whiteKing = pieces.whiteKing ^ 7;
      mirP.blackKing = pieces.blackKing ^ 7;
      swpP.count = pieces.count;
      swpP.whiteKing = pieces.blackKing ^ 56;
      swpP.blackKing = pieces.whiteKing ^ 56;
      for (let j = 0; j < pieces.count; j++) {
        mirP.colors[j] = pieces.colors[j];
        mirP.types[j] = pieces.types[j];
        mirP.squares[j] = pieces.squares[j] ^ 7;
        swpP.colors[j] = 1 - pieces.colors[j];
        swpP.types[j] = pieces.types[j];
        swpP.squares[j] = pieces.squares[j] ^ 56;
      }
      pawnPairSum(mirP, qTables, s1);
      pawnPairSum(swpP, qTables, s2);
      maxMir = Math.max(maxMir, Math.abs(s0[0] - s1[0]), Math.abs(s0[1] - s1[1]));
      maxSwp = Math.max(maxSwp, Math.abs(s0[0] + s2[0]), Math.abs(s0[1] + s2[1]));
    }
    console.log(
      `loss ${loss.toFixed(6)} against ${reference.toFixed(6)}; ` +
        `grad diff ${(worst / largest).toExponential(2)}; mir=${maxMir} swp=${maxSwp}`,
    );
    if (Math.abs(loss - reference) > 1e-4 || worst / largest > 1e-5 || maxMir > 0 || maxSwp > 0) {
      throw new Error("kp-fit check failed");
    }
    return;
  }

  const train = loadSet(join(posDir, "train.pos"), join(metaDir, "train.meta"));
  const blend = hasBlend ? loadSet(join(metaDir, "blend-train.pos"), join(metaDir, "blend-train.meta")) : empty;
  const egTrain =
    hasEg && settings.egShare > 0 ? loadSet(join(egPosDir!, "train.pos"), join(egMetaDir!, "train.meta")) : empty;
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
    `${train.count} train, ${valid.count} valid, ${lists[0].length}+${lists[1].length} blend, ` +
      `${egTrain.count} eg (${settings.egShare}); K ${k}, scoreK ${scoreK}, wdl ${settings.wdl}, ` +
      `l2 ${settings.l2}, ${threads} threads; stats ${stats.slice(0, 12)}`,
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
  let bestLoss = Infinity;
  let best = new Float32Array(WEIGHTS);
  for (let sb = 0; sb < superbatches; sb++) {
    const done = sb / Math.max(1, superbatches - 1);
    const rate = RATE_LOW + RATE_SPAN * 0.5 * (1 + Math.cos(Math.PI * done));
    const loss = (await run({ kind: "train", first: sb * batches, batches, rate })) / (batches * BATCH);
    if ((sb + 1) % 6 !== 0 && sb !== superbatches - 1) continue;
    const validLoss = (await run({ kind: "valid" })) / valid.count;
    console.log(`superbatch ${sb + 1} | train loss ${loss.toFixed(6)} | valid loss ${validLoss.toFixed(6)}`);
    if (validLoss < bestLoss) {
      bestLoss = validLoss;
      best = new Float32Array(weights).slice();
    }
  }
  for (const worker of workers) await worker.terminate();
  const folded = fold(best, settings.unitsPerLogit);
  writeFileSync(outPath, new Uint8Array(folded.buffer));
  console.log(`${((performance.now() - began) / 1000).toFixed(0)} s; wrote ${outPath}`);

  const qTables = quantizeTables(folded);
  const sets: [string, Uint8Array, Int16Array][] = [["valid", validRecords, validMeta]];
  if (hasBlend) {
    const bv = new Uint8Array(readFileSync(join(metaDir, "blend-valid.pos")));
    const bm = readFileSync(join(metaDir, "blend-valid.meta"));
    sets.push(["blend valid", bv, new Int16Array(bm.buffer, bm.byteOffset, bm.byteLength / 2)]);
  }
  let maxKp = 0;
  for (const [name, records, meta] of sets) {
    const now = Float64Array.from({ length: meta.length / META }, (_, p) => meta[p * META]);
    const res = evalsWith(qTables, records, meta, present);
    maxKp = Math.max(maxKp, res.maxKp);
    const line = (evals: Float64Array) => {
      const bestK = fitK(evals, meta);
      return `loss ${lossAt(evals, meta, k).toFixed(6)} at K ${k}, best K ${bestK.toFixed(4)}`;
    };
    console.log(`${name}: present ${line(now)}; fitted ${line(res.evals)}`);
  }
  let maxEntry = 0;
  for (let i = 0; i < folded.length; i++) maxEntry = Math.max(maxEntry, Math.abs(Math.round(folded[i])));
  console.log(`largest entry ${maxEntry}; largest pawn-pair phase sum ${maxKp}`);
  if (maxKp > 16384) throw new Error("pawn-pair phase sum risks packed i16 overflow");
}

if (isMainThread) await main();
else runWorker();
