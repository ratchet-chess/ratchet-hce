/**
 * Sparse linear fit of the king-bucketed piece-square tables (engines/ratchet/psq-tables.ts), the king's flat tables
 * (engines/ratchet/params.ts), and optionally the king-wing-mirrored pawn-pair tables (engines/ratchet/kp-tables.ts),
 * with every other part of the eval held as the stats build gave it (tools/psqt/meta.ts).
 *
 *   bun tools/psqt/fit.ts <positions-dir> <meta-dir> <out.f32> [options]
 *
 *   <positions-dir>       the folder meta.ts read: train.pos and valid.pos
 *   <meta-dir>            meta.ts's output for this tree's eval
 *   <out.f32>             the fitted tables, for tools/psqt/write.ts
 *   --qstates <1|2|4>     queen-presence states: 1 (none), 2 (enemy queen), 4 (own x enemy queen; default: engine's)
 *   --joint-pp            jointly refit pawnpair-kmir (PP_OO_*, PP_OE_*) alongside KB_PSQ and KING
 *   --k <x>               the K the fit holds (default: the K of tools/texel/maps/ratchet.json)
 *   --score-k <x>         the K that turns the main set's search scores into win probabilities (default: --k)
 *   --eg-pos <dir>        optional endgame positions folder to mix into training batches
 *   --eg-meta <dir>       meta.ts's output for --eg-pos
 *   --eg-share <x>        the share of a batch from --eg-pos (default 0)
 *   --eg-score-k <x>      the K for --eg-pos search scores (default: --score-k)
 *   --blend-score-k <x>   the K for the blend's scored positions (default: --k)
 *   --wdl <x>             the result's weight in a scored position's target (default 0.5)
 *   --l2 <x>              weight decay on hierarchical residuals (default 0.01)
 *   --scored <x>          the share of a batch from the blend's positions with a score (default 0.05)
 *   --unscored <x>        the share of a batch from the blend's positions without one (default 0.1)
 *   --threads <n>         worker threads (default 24)
 *   --superbatches <n>    superbatches (default 36)
 *   --batches <n>         batches of 16,384 positions per superbatch (default 406)
 *   --check               verifies kernel gradient, fold parity, and color-swap antisymmetry, then exits
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import {
  PP_OE_LEN,
  PP_OO_LEN,
  type PawnPairTables,
  expandPawnPairs,
  pawnPairSum,
  readPawnPairTables,
} from "./kp-tables.ts";
import { fitK, lossAt } from "./loss.ts";
import {
  BUCKETS,
  CHUNK_MASK,
  CHUNK_SHIFT,
  type CompactLayout,
  EVAL_MAX,
  META,
  type Pieces,
  type QStates,
  RECORD,
  STRIDE,
  UNITS_PER_CP,
  blankMeta,
  blankPieces,
  bucketOf,
  compactEntryOff,
  compactLayout,
  loadSharedChunks,
  mirrorOf,
  qStateOf,
  queenFlags,
  readMeta,
  readPieces,
  scoreOf,
  shares,
  tableSumQ,
} from "./records.ts";
import { fitFormatOf, readEngineTables, readQStates } from "./tables.ts";

const BATCH = 16384;
const BETA1 = 0.9;
const BETA2 = 0.999;
const EPS = 1e-8;
const CLIP = 8;
const RATE_LOW = 0.0002;
const RATE_SPAN = 0.0078;
const SEED_SCORED = 0x37a10001;
const SEED_UNSCORED = 0x37a10002;
const root = join(import.meta.dirname, "../..");

const BUCKET = 2 * STRIDE;
const PP_ALL_SLOTS = 2304;
const PP_KMIR_SLOTS = 4608;

interface WeightLayout {
  qstates: QStates;
  jointPp: boolean;
  flatOff: number;
  kbOff: number;
  stateOff: number;
  leafOff: number;
  kingBaseOff: number;
  kingStateOff: number;
  ppParentOff: number;
  ppLeafOff: number;
  weights: number;
  maxFeatures: number;
}

function makeLayout(qstates: QStates, jointPp: boolean): WeightLayout {
  const flatOff = 0;
  const kbOff = BUCKET;
  const stateOff = qstates > 1 ? kbOff + BUCKETS * BUCKET : kbOff;
  const leafOff = qstates > 1 ? stateOff + qstates * BUCKET : kbOff;
  const kingBaseOff = qstates > 1 ? leafOff + BUCKETS * qstates * BUCKET : kbOff + BUCKETS * BUCKET;
  const kingStateOff = kingBaseOff + 128;
  const ppParentOff = kingStateOff + (qstates > 1 ? qstates * 128 : 0);
  const ppLeafOff = jointPp ? ppParentOff + PP_ALL_SLOTS * 2 : ppParentOff;
  const weights = jointPp ? ppLeafOff + PP_KMIR_SLOTS * 2 : ppParentOff;
  const maxFeatures = jointPp ? 1536 : 512;
  return {
    qstates,
    jointPp,
    flatOff,
    kbOff,
    stateOff,
    leafOff,
    kingBaseOff,
    kingStateOff,
    ppParentOff,
    ppLeafOff,
    weights,
    maxFeatures,
  };
}

interface Settings {
  qstates: QStates;
  jointPp: boolean;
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

// ---------------------------------------------------------------- the kernel and its buffers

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

function loadKernel(bytes: Uint8Array<ArrayBuffer>, layout: WeightLayout, positions: number): Kernel {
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
  const features = positions * layout.maxFeatures;
  const w = align(wasm.base());
  const grad = align(w + 4 * layout.weights);
  const index = align(grad + 4 * layout.weights);
  const value = align(index + 4 * features);
  const offsets = align(value + 4 * features);
  const bases = align(offsets + 4 * (positions + 1));
  const targets = align(bases + 4 * positions);
  const sample = align(targets + 4 * positions);
  const pages = Math.ceil((sample + 4 * positions - wasm.memory.buffer.byteLength) / 65536) + 1;
  if (pages > 0) wasm.memory.grow(pages);
  const memory = wasm.memory.buffer;
  return {
    w: new Float32Array(memory, w, layout.weights),
    grad: new Float32Array(memory, grad, layout.weights),
    index: new Uint32Array(memory, index, features),
    value: new Float32Array(memory, value, features),
    offsets: new Uint32Array(memory, offsets, positions + 1),
    bases: new Float32Array(memory, bases, positions),
    targets: new Float32Array(memory, targets, positions),
    sample: new Float32Array(memory, sample, positions),
    step: (count, train) =>
      wasm.step(w, grad, layout.weights, index, value, offsets, bases, targets, sample, count, train),
  };
}

// ---------------------------------------------------------------- feature emission

type Present = (pieces: Pieces, out: Float64Array) => void;

function emitPawnPairs(
  layout: WeightLayout,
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
    const mirK = mirrorOf(us === 0 ? pieces.whiteKing : pieces.blackKing);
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
        const s2 = own[j] ^ flip;
        const r2 = (s2 >> 3) - 1;
        if (r2 < 0 || r2 > 5) continue;
        const p2 = r2 * 8 + ((s2 ^ mirP) & 7);
        const q2 = r2 * 8 + ((s2 ^ mirK) & 7);
        const pBase = layout.ppParentOff + (p1 * 48 + p2) * 2;
        const lBase = layout.ppLeafOff + (q1 * 48 + q2) * 2;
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
        const s2 = ene[j] ^ flip;
        const r2 = (s2 >> 3) - 1;
        if (r2 < 0 || r2 > 5) continue;
        const p2 = r2 * 8 + ((s2 ^ mirP) & 7);
        const q2 = r2 * 8 + ((s2 ^ mirK) & 7);
        const pBase = layout.ppParentOff + (1152 + p1 * 48 + p2) * 2;
        const lBase = layout.ppLeafOff + (2304 + q1 * 48 + q2) * 2;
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

function emitPosition(
  layout: WeightLayout,
  pieces: Pieces,
  mg: number,
  eg: number,
  idx: Uint32Array,
  val: Float32Array,
  cursor: number,
): number {
  const qf = queenFlags(pieces);
  const wQ = qf & 1;
  const bQ = (qf >> 1) & 1;
  const multi = layout.qstates > 1;
  for (let view = 0; view < 2; view++) {
    const king = view === 0 ? pieces.whiteKing : pieces.blackKing ^ 56;
    const mirror = mirrorOf(king);
    const bk = bucketOf(king, mirror);
    const qs = qStateOf(layout.qstates, view === 0 ? wQ : bQ, view === 0 ? bQ : wQ);
    const sign = view === 0 ? 1 : -1;
    const kbBase = layout.kbOff + bk * BUCKET;
    const stBase = layout.stateOff + qs * BUCKET;
    const leafBase = layout.leafOff + (bk * layout.qstates + qs) * BUCKET;
    for (let j = 0; j < pieces.count; j++) {
      const type = pieces.types[j];
      if (type === 5) continue;
      const other = pieces.colors[j] === view ? 0 : 5;
      const entry = (other + type) * 64 + ((view ? pieces.squares[j] ^ 56 : pieces.squares[j]) ^ mirror);
      if (mg !== 0) {
        const v = sign * mg;
        idx[cursor] = layout.flatOff + entry;
        val[cursor++] = v;
        idx[cursor] = kbBase + entry;
        val[cursor++] = v;
        if (multi) {
          idx[cursor] = stBase + entry;
          val[cursor++] = v;
          idx[cursor] = leafBase + entry;
          val[cursor++] = v;
        }
      }
      if (eg !== 0) {
        const v = sign * eg;
        const eOff = STRIDE + entry;
        idx[cursor] = layout.flatOff + eOff;
        val[cursor++] = v;
        idx[cursor] = kbBase + eOff;
        val[cursor++] = v;
        if (multi) {
          idx[cursor] = stBase + eOff;
          val[cursor++] = v;
          idx[cursor] = leafBase + eOff;
          val[cursor++] = v;
        }
      }
    }
    const kStOff = layout.kingStateOff + qs * 128;
    if (mg !== 0) {
      const v = sign * mg;
      idx[cursor] = layout.kingBaseOff + king;
      val[cursor++] = v;
      if (multi) {
        idx[cursor] = kStOff + king;
        val[cursor++] = v;
      }
    }
    if (eg !== 0) {
      const v = sign * eg;
      idx[cursor] = layout.kingBaseOff + 64 + king;
      val[cursor++] = v;
      if (multi) {
        idx[cursor] = kStOff + 64 + king;
        val[cursor++] = v;
      }
    }
  }
  if (layout.jointPp) cursor = emitPawnPairs(layout, pieces, mg, eg, idx, val, cursor);
  return cursor;
}

function fill(
  layout: WeightLayout,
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
    cursor = emitPosition(layout, pieces, mg, eg, k.index, k.value, cursor);
  }
  k.offsets[slot] = cursor;
  return cursor;
}

function presentTables(jointPp: boolean): Present {
  const cur = readEngineTables();
  const curLayout = compactLayout(cur.qstates, cur.kbLayout);
  const pp = jointPp ? readPawnPairTables() : null;
  const ppTmp = new Float64Array(2);
  return (pieces, out) => {
    tableSumQ(pieces, curLayout, cur.mg, cur.eg, cur.kingMg, cur.kingEg, out);
    if (pp) {
      pawnPairSum(pieces, pp, ppTmp);
      out[0] += ppTmp[0];
      out[1] += ppTmp[1];
    }
  };
}

// ---------------------------------------------------------------- the worker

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
  const layout = makeLayout(settings.qstates, settings.jointPp);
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
  const m = new Float32Array(data.moments, 0, layout.weights);
  const v = new Float32Array(data.moments, layout.weights * 4, layout.weights);
  const grads = Array.from(
    { length: threads },
    (_, t) => new Float32Array(data.grads, t * layout.weights * 4, layout.weights),
  );
  const lo = Math.floor((layout.weights * thread) / threads);
  const hi = Math.floor((layout.weights * (thread + 1)) / threads);
  const chunk = Math.ceil(BATCH / threads) + 64;
  const k = loadKernel(data.kernel, layout, chunk);
  const present = presentTables(settings.jointPp);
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
        fill(layout, k, valid[0], valid[1], null, at, end, settings, settings.scorePerCp, present, 0, 0);
        loss += k.step(end - at, false);
      }
      parentPort!.postMessage(loss);
      return;
    }
    const keep = 1 - settings.l2 * order.rate;
    const kbStart = layout.kingBaseOff;
    const kbEnd = kbStart + 128;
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
        cursor = fill(layout, k, records, meta, by, first + from, first + to, settings, spc, present, slot, cursor);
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
        const decay = i < BUCKET || (i >= kbStart && i < kbEnd) ? 1 : keep;
        const x = w[i] * decay - (rate * m[i]) / (Math.sqrt(v[i]) + EPS);
        w[i] = x > CLIP ? CLIP : x < -CLIP ? -CLIP : x;
      }
      barrier(sync, threads);
    }
    parentPort!.postMessage(loss);
  });
  parentPort!.postMessage("ready");
}

// ---------------------------------------------------------------- folding and evaluation

/** folds the hierarchical weights into the compact .f32 output layout of tools/psqt/tables.ts */
function fold(layout: WeightLayout, w: Float32Array, unitsPerLogit: number): Float32Array {
  const fmt = fitFormatOf(layout.qstates, layout.jointPp);
  const compact = compactLayout(layout.qstates);
  const out = new Float32Array(fmt.totalFloats);
  const multi = layout.qstates > 1;
  for (let qs = 0; qs < layout.qstates; qs++) {
    const stOff = compact.stateOff[qs];
    const bStride = compact.bucketStride[qs];
    const stW = layout.stateOff + qs * BUCKET;
    for (let bk = 0; bk < BUCKETS; bk++) {
      const kbW = layout.kbOff + bk * BUCKET;
      const lfW = layout.leafOff + (bk * layout.qstates + qs) * BUCKET;
      const dstBase = stOff + bk * bStride;
      for (let cls = 0; cls < 10; cls++) {
        for (let sq = 0; sq < 64; sq++) {
          const off = compactEntryOff(compact, qs, cls, sq);
          if (off < 0) continue;
          const entry = cls * 64 + sq;
          const mg = w[layout.flatOff + entry] + w[kbW + entry] + (multi ? w[stW + entry] + w[lfW + entry] : 0);
          const eg =
            w[layout.flatOff + STRIDE + entry] +
            w[kbW + STRIDE + entry] +
            (multi ? w[stW + STRIDE + entry] + w[lfW + STRIDE + entry] : 0);
          out[dstBase + off] = mg * unitsPerLogit;
          out[fmt.psqEntries + dstBase + off] = eg * unitsPerLogit;
        }
      }
    }
  }
  if (!multi) {
    for (let i = 0; i < 128; i++) out[fmt.kingBaseOff + i] = w[layout.kingBaseOff + i] * unitsPerLogit;
  } else {
    for (let ph = 0; ph < 2; ph++) {
      for (let s = 0; s < 64; s++) {
        const base = w[layout.kingBaseOff + ph * 64 + s];
        let sum = 0;
        for (let qs = 0; qs < layout.qstates; qs++) {
          sum += base + w[layout.kingStateOff + qs * 128 + ph * 64 + s];
        }
        const mean = sum / layout.qstates;
        out[fmt.kingBaseOff + ph * 64 + s] = mean * unitsPerLogit;
        for (let qs = 0; qs < layout.qstates; qs++) {
          const d = base + w[layout.kingStateOff + qs * 128 + ph * 64 + s] - mean;
          out[fmt.kingStateOff + (ph * fmt.kingStateEntries + qs * 64 + s)] = d * unitsPerLogit;
        }
      }
    }
  }
  if (layout.jointPp) {
    const ooPair = (q1: number, q2: number, ph: number) => {
      const r1 = q1 >> 3;
      const f1 = q1 & 7;
      const mirP = f1 >= 4 ? 7 : 0;
      const p1 = r1 * 4 + ((f1 ^ mirP) & 3);
      const p2 = (q2 >> 3) * 8 + ((q2 & 7) ^ mirP);
      return w[layout.ppParentOff + (p1 * 48 + p2) * 2 + ph] + w[layout.ppLeafOff + (q1 * 48 + q2) * 2 + ph];
    };
    let tri = 0;
    for (let a = 0; a < 48; a++) {
      for (let b = a + 1; b < 48; b++) {
        out[fmt.ppOff + tri] = 0.5 * (ooPair(a, b, 0) + ooPair(b, a, 0)) * unitsPerLogit;
        out[fmt.ppOff + PP_OO_LEN + tri] = 0.5 * (ooPair(a, b, 1) + ooPair(b, a, 1)) * unitsPerLogit;
        tri++;
      }
    }
    const oeOff = fmt.ppOff + 2 * PP_OO_LEN;
    for (let q1 = 0; q1 < 48; q1++) {
      const r1 = q1 >> 3;
      const f1 = q1 & 7;
      const mirP = f1 >= 4 ? 7 : 0;
      const p1 = r1 * 4 + ((f1 ^ mirP) & 3);
      for (let q2 = 0; q2 < 48; q2++) {
        const p2 = (q2 >> 3) * 8 + ((q2 & 7) ^ mirP);
        const pBase = layout.ppParentOff + (1152 + p1 * 48 + p2) * 2;
        const lBase = layout.ppLeafOff + (2304 + q1 * 48 + q2) * 2;
        const idx = q1 * 48 + q2;
        out[oeOff + idx] = (w[pBase] + w[lBase]) * unitsPerLogit;
        out[oeOff + PP_OE_LEN + idx] = (w[pBase + 1] + w[lBase + 1]) * unitsPerLogit;
      }
    }
  }
  return out;
}

interface DecodedFit {
  compact: CompactLayout;
  mg: Int16Array;
  eg: Int16Array;
  kingBase: Int16Array;
  kingMg: Int16Array | null;
  kingEg: Int16Array | null;
  pp: PawnPairTables | null;
}

function decodeFit(qstates: QStates, jointPp: boolean, tables: Float32Array): DecodedFit {
  const fmt = fitFormatOf(qstates, jointPp);
  const clamp = (x: number) => Math.max(-32767, Math.min(32767, Math.round(x)));
  const mg = Int16Array.from(tables.subarray(0, fmt.psqEntries), clamp);
  const eg = Int16Array.from(tables.subarray(fmt.psqEntries, fmt.psqEntries * 2), clamp);
  const kingBase = Int16Array.from(tables.subarray(fmt.kingBaseOff, fmt.kingBaseOff + 128), clamp);
  const kingMg =
    fmt.kingStateEntries > 0
      ? Int16Array.from(tables.subarray(fmt.kingStateOff, fmt.kingStateOff + fmt.kingStateEntries), clamp)
      : null;
  const kingEg =
    fmt.kingStateEntries > 0
      ? Int16Array.from(
          tables.subarray(fmt.kingStateOff + fmt.kingStateEntries, fmt.kingStateOff + fmt.kingStateEntries * 2),
          clamp,
        )
      : null;
  let pp: PawnPairTables | null = null;
  if (jointPp) {
    const o0 = fmt.ppOff;
    const o1 = o0 + PP_OO_LEN;
    const o2 = o1 + PP_OO_LEN;
    const o3 = o2 + PP_OE_LEN;
    pp = expandPawnPairs(
      Int16Array.from(tables.subarray(o0, o1), clamp),
      Int16Array.from(tables.subarray(o1, o2), clamp),
      Int16Array.from(tables.subarray(o2, o3), clamp),
      Int16Array.from(tables.subarray(o3, o3 + PP_OE_LEN), clamp),
    );
  }
  return { compact: compactLayout(qstates), mg, eg, kingBase, kingMg, kingEg, pp };
}

function evalsWith(decoded: DecodedFit, records: Uint8Array, meta: Int16Array, present: Present) {
  const count = records.byteLength / RECORD;
  const evals = new Float64Array(count);
  const m = blankMeta();
  const pieces = blankPieces();
  const share = new Float64Array(2);
  const now = new Float64Array(2);
  const next = new Float64Array(2);
  const ppNext = new Float64Array(2);
  let maxView = 0;
  let maxKp = 0;
  for (let p = 0; p < count; p++) {
    readMeta(meta, p, m);
    if (m.drawn) continue;
    readPieces(records, p * RECORD, pieces);
    present(pieces, now);
    tableSumQ(pieces, decoded.compact, decoded.mg, decoded.eg, decoded.kingMg, decoded.kingEg, next);
    const white = pieces.whiteKing;
    const black = pieces.blackKing ^ 56;
    let mg = next[0] - now[0] + decoded.kingBase[white] - decoded.kingBase[black];
    let eg = next[1] - now[1] + decoded.kingBase[64 + white] - decoded.kingBase[64 + black];
    if (decoded.pp) {
      pawnPairSum(pieces, decoded.pp, ppNext);
      mg += ppNext[0];
      eg += ppNext[1];
      maxKp = Math.max(maxKp, Math.abs(ppNext[0]), Math.abs(ppNext[1]));
    }
    // per-view packed magnitude bound (matches refreshPsqW / refreshPsqB)
    const qf = queenFlags(pieces);
    const wQ = qf & 1;
    const bQ = (qf >> 1) & 1;
    for (let view = 0; view < 2; view++) {
      const king = view === 0 ? pieces.whiteKing : pieces.blackKing ^ 56;
      const mirror = mirrorOf(king);
      const qs = qStateOf(decoded.compact.qstates, view === 0 ? wQ : bQ, view === 0 ? bQ : wQ);
      const base = decoded.compact.stateOff[qs] + bucketOf(king, mirror) * decoded.compact.bucketStride[qs];
      let vMg = decoded.kingMg ? decoded.kingMg[qs * 64 + king] : 0;
      let vEg = decoded.kingEg ? decoded.kingEg[qs * 64 + king] : 0;
      for (let j = 0; j < pieces.count; j++) {
        const type = pieces.types[j];
        if (type === 5) continue;
        const cls = (pieces.colors[j] === view ? 0 : 5) + type;
        const sq = (view ? pieces.squares[j] ^ 56 : pieces.squares[j]) ^ mirror;
        const off = compactEntryOff(decoded.compact, qs, cls, sq);
        if (off < 0) continue;
        vMg += decoded.mg[base + off];
        vEg += decoded.eg[base + off];
      }
      maxView = Math.max(maxView, Math.abs(vMg), Math.abs(vEg));
    }
    shares(m, share);
    evals[p] = Math.max(-EVAL_MAX, Math.min(EVAL_MAX, m.eval + share[0] * mg + share[1] * eg));
  }
  return { evals, maxView, maxKp };
}

function subsetLoss(evals: Float64Array, meta: Int16Array, k: number, pred: (p: number) => boolean): number {
  const scale = (k * Math.LN10) / (400 * UNITS_PER_CP);
  let sum = 0;
  let n = 0;
  for (let p = 0; p < evals.length; p++) {
    const res = meta[p * META + 3];
    if (res < 0 || !pred(p)) continue;
    const diff = 1 / (1 + Math.exp(-evals[p] * scale)) - res / 10000;
    sum += diff * diff;
    n++;
  }
  return n > 0 ? sum / n : 0;
}

function colorMirrorPieces(src: Pieces): Pieces {
  const dst = blankPieces();
  dst.count = src.count;
  dst.whiteKing = src.blackKing ^ 56;
  dst.blackKing = src.whiteKing ^ 56;
  for (let i = 0; i < src.count; i++) {
    dst.colors[i] = src.colors[i] ^ 1;
    dst.types[i] = src.types[i];
    dst.squares[i] = src.squares[i] ^ 56;
  }
  return dst;
}

// ---------------------------------------------------------------- the run

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const names = [
    "--qstates",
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
  const jointPp = args.includes("--joint-pp");
  const qArg = opt("--qstates");
  const qstates = (qArg ? Number(qArg) : readQStates()) as QStates;
  if (qstates !== 1 && qstates !== 2 && qstates !== 4) {
    throw new Error(`--qstates must be 1, 2, or 4 (got ${qArg})`);
  }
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
    qstates,
    jointPp,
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
  const layout = makeLayout(qstates, jointPp);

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
  const present = presentTables(jointPp);

  if (check) {
    const count = 1024;
    const kInst = loadKernel(kernel, layout, count);
    fill(layout, kInst, [validRecords], [validMeta], null, 0, count, settings, settings.scorePerCp, present, 0, 0);
    let seed = 1;
    const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
    const w = Float32Array.from({ length: layout.weights }, () => 0.05 * random());
    kInst.w.set(w);
    const loss = kInst.step(count, true);
    const grad = new Float64Array(layout.weights);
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
    for (let i = 0; i < layout.weights; i++) {
      worst = Math.max(worst, Math.abs(kInst.grad[i] - grad[i]));
      largest = Math.max(largest, Math.abs(grad[i]));
    }
    // fold parity & color-swap antisymmetry over 256 positions (exact unrounded Float32 comparison)
    const folded = fold(layout, w, settings.unitsPerLogit);
    const fmt = fitFormatOf(qstates, jointPp);
    const compact = compactLayout(qstates);
    const fMg = folded.subarray(0, fmt.psqEntries);
    const fEg = folded.subarray(fmt.psqEntries, fmt.psqEntries * 2);
    const fKingBase = folded.subarray(fmt.kingBaseOff, fmt.kingBaseOff + 128);
    const fKingMg =
      fmt.kingStateEntries > 0 ? folded.subarray(fmt.kingStateOff, fmt.kingStateOff + fmt.kingStateEntries) : null;
    const fKingEg =
      fmt.kingStateEntries > 0
        ? folded.subarray(fmt.kingStateOff + fmt.kingStateEntries, fmt.kingStateOff + fmt.kingStateEntries * 2)
        : null;
    const fPp = jointPp
      ? {
          ooMg: new Float64Array(PP_OE_LEN),
          ooEg: new Float64Array(PP_OE_LEN),
          oeMg: folded.subarray(fmt.ppOff + 2 * PP_OO_LEN, fmt.ppOff + 2 * PP_OO_LEN + PP_OE_LEN),
          oeEg: folded.subarray(fmt.ppOff + 2 * PP_OO_LEN + PP_OE_LEN, fmt.ppOff + 2 * PP_OO_LEN + 2 * PP_OE_LEN),
        }
      : null;
    if (fPp) {
      let tri = 0;
      for (let a = 0; a < 48; a++) {
        for (let b = a + 1; b < 48; b++) {
          fPp.ooMg[a * 48 + b] = fPp.ooMg[b * 48 + a] = folded[fmt.ppOff + tri];
          fPp.ooEg[a * 48 + b] = fPp.ooEg[b * 48 + a] = folded[fmt.ppOff + PP_OO_LEN + tri];
          tri++;
        }
      }
    }
    const evalFolded = (pieces: Pieces, mg: number, eg: number): number => {
      const psq = new Float64Array(2);
      tableSumQ(pieces, compact, fMg, fEg, fKingMg, fKingEg, psq);
      let sMg = psq[0] + fKingBase[pieces.whiteKing] - fKingBase[pieces.blackKing ^ 56];
      let sEg = psq[1] + fKingBase[64 + pieces.whiteKing] - fKingBase[64 + (pieces.blackKing ^ 56)];
      if (fPp) {
        const wP: number[] = [];
        const bP: number[] = [];
        for (let j = 0; j < pieces.count; j++) {
          if (pieces.types[j] !== 0) continue;
          if (pieces.colors[j] === 0) wP.push(pieces.squares[j]);
          else bP.push(pieces.squares[j]);
        }
        for (let us = 0; us < 2; us++) {
          const own = us === 0 ? wP : bP;
          const ene = us === 0 ? bP : wP;
          const xor = (us === 0 ? 0 : 56) ^ mirrorOf(us === 0 ? pieces.whiteKing : pieces.blackKing);
          const sign = us === 0 ? 1 : -1;
          for (let i = 0; i < own.length; i++) {
            const q1 = (own[i] ^ xor) - 8;
            if (q1 < 0 || q1 >= 48) continue;
            for (let j = i + 1; j < own.length; j++) {
              const q2 = (own[j] ^ xor) - 8;
              if (q2 < 0 || q2 >= 48) continue;
              sMg += sign * fPp.ooMg[q1 * 48 + q2];
              sEg += sign * fPp.ooEg[q1 * 48 + q2];
            }
            for (let j = 0; j < ene.length; j++) {
              const q2 = (ene[j] ^ xor) - 8;
              if (q2 < 0 || q2 >= 48) continue;
              sMg += sign * fPp.oeMg[q1 * 48 + q2];
              sEg += sign * fPp.oeEg[q1 * 48 + q2];
            }
          }
        }
      }
      return mg * sMg + eg * sEg;
    };
    const m = blankMeta();
    const pieces = blankPieces();
    const sh = new Float64Array(2);
    let foldErr = 0;
    let swapErr = 0;
    for (let p = 0; p < 256; p++) {
      readMeta(validMeta, p, m);
      if (m.drawn || m.result < 0) continue;
      shares(m, sh);
      if (sh[0] === 0 && sh[1] === 0) continue;
      readPieces(validRecords, p * RECORD, pieces);
      let dot = 0;
      for (let j = kInst.offsets[p]; j < kInst.offsets[p + 1]; j++) dot += w[kInst.index[j]] * kInst.value[j];
      const linearUnits = dot * settings.unitsPerLogit;
      const foldedUnits = evalFolded(pieces, sh[0], sh[1]);
      const mirrorUnits = evalFolded(colorMirrorPieces(pieces), sh[0], sh[1]);
      foldErr = Math.max(foldErr, Math.abs(linearUnits - foldedUnits));
      swapErr = Math.max(swapErr, Math.abs(foldedUnits + mirrorUnits));
    }
    console.log(
      `qstates=${qstates} jointPp=${jointPp} weights=${layout.weights}` +
        ` | loss ${loss.toFixed(6)} vs ${reference.toFixed(6)}` +
        ` | grad diff ${worst.toExponential(2)}/${largest.toExponential(2)}` +
        ` | foldErr ${foldErr.toExponential(2)} | swapErr ${swapErr.toExponential(2)}`,
    );
    if (Math.abs(loss - reference) > 1e-4 || worst / largest > 1e-5 || foldErr > 1e-2 || swapErr > 1e-2) {
      throw new Error("check failed");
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
    `qstates=${qstates} jointPp=${jointPp} (${layout.weights} weights) | ${train.count} train, ${valid.count} valid,` +
      ` eg ${egTrain.count} (share ${settings.egShare}), blend ${lists[0].length}/${lists[1].length}` +
      ` | K ${k}, l2 ${settings.l2}, wdl ${settings.wdl}, ${threads} threads | stats ${stats.slice(0, 12)}`,
  );

  const weights = new SharedArrayBuffer(layout.weights * 4);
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
    moments: new SharedArrayBuffer(layout.weights * 8),
    grads: new SharedArrayBuffer(threads * layout.weights * 4),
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
  let best = new Float32Array(layout.weights);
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
  const tables = fold(layout, best, settings.unitsPerLogit);
  writeFileSync(outPath, new Uint8Array(tables.buffer));
  console.log(`${((performance.now() - began) / 1000).toFixed(0)} s; wrote ${outPath}`);

  const decoded = decodeFit(qstates, jointPp, tables);
  const sets: [string, Uint8Array, Int16Array][] = [["valid", validRecords, validMeta]];
  if (hasEg) {
    const egVRec = new Uint8Array(readFileSync(join(egPosDir!, "valid.pos")));
    const egVM = readFileSync(join(egMetaDir!, "valid.meta"));
    sets.push(["eg valid", egVRec, new Int16Array(egVM.buffer, egVM.byteOffset, egVM.byteLength / 2)]);
  }
  if (hasBlend) {
    const blendValid = new Uint8Array(readFileSync(join(metaDir, "blend-valid.pos")));
    const file = readFileSync(join(metaDir, "blend-valid.meta"));
    sets.push(["blend valid", blendValid, new Int16Array(file.buffer, file.byteOffset, file.byteLength / 2)]);
  }
  let maxView = 0;
  let maxKp = 0;
  for (const [name, records, meta] of sets) {
    const now = Float64Array.from({ length: meta.length / META }, (_, p) => meta[p * META]);
    const res = evalsWith(decoded, records, meta, present);
    maxView = Math.max(maxView, res.maxView);
    maxKp = Math.max(maxKp, res.maxKp);
    const line = (evals: Float64Array) => {
      const bestK = fitK(evals, meta);
      return `loss ${lossAt(evals, meta, k).toFixed(6)} at K ${k}, best K ${bestK.toFixed(4)}`;
    };
    console.log(`${name}: present ${line(now)}; fitted ${line(res.evals)}`);
    if (name === "valid") {
      const neNow = subsetLoss(now, meta, k, (p) => Math.abs(meta[p * META]) <= 100 * UNITS_PER_CP);
      const neFit = subsetLoss(res.evals, meta, k, (p) => Math.abs(meta[p * META]) <= 100 * UNITS_PER_CP);
      const ph0Now = subsetLoss(now, meta, k, (p) => (meta[p * META + 2] & 31) === 0);
      const ph0Fit = subsetLoss(res.evals, meta, k, (p) => (meta[p * META + 2] & 31) === 0);
      console.log(
        `  slices: ne<=100 ${neNow.toFixed(6)} -> ${neFit.toFixed(6)}` +
          ` | ph00 ${ph0Now.toFixed(6)} -> ${ph0Fit.toFixed(6)}`,
      );
    } else if (name === "blend valid") {
      const cw5Now = subsetLoss(now, meta, k, (p) => ((meta[p * META + 2] >> 8) & 1) === 0);
      const cw5Fit = subsetLoss(res.evals, meta, k, (p) => ((meta[p * META + 2] >> 8) & 1) === 0);
      const cw5NeNow = subsetLoss(
        now,
        meta,
        k,
        (p) => ((meta[p * META + 2] >> 8) & 1) === 0 && Math.abs(meta[p * META]) <= 100 * UNITS_PER_CP,
      );
      const cw5NeFit = subsetLoss(
        res.evals,
        meta,
        k,
        (p) => ((meta[p * META + 2] >> 8) & 1) === 0 && Math.abs(meta[p * META]) <= 100 * UNITS_PER_CP,
      );
      console.log(
        `  cw5: ${cw5Now.toFixed(6)} -> ${cw5Fit.toFixed(6)}` +
          ` | cw5_ne: ${cw5NeNow.toFixed(6)} -> ${cw5NeFit.toFixed(6)}`,
      );
    }
  }
  let maxEntry = 0;
  for (let i = 0; i < decoded.mg.length; i++) {
    maxEntry = Math.max(maxEntry, Math.abs(decoded.mg[i]), Math.abs(decoded.eg[i]));
  }
  let maxKing = 0;
  if (decoded.kingMg && decoded.kingEg) {
    for (let i = 0; i < decoded.kingMg.length; i++) {
      maxKing = Math.max(maxKing, Math.abs(decoded.kingMg[i]), Math.abs(decoded.kingEg[i]));
    }
  }
  console.log(`maxEntry ${maxEntry}; maxKingState ${maxKing}; maxView ${maxView}; maxKp ${maxKp}`);
  if (maxView > 32767) throw new Error("one view's entries pass an i16, which the engine's packed score cannot hold");
  if (maxKp > 32767) throw new Error("pawn-pair entries pass an i16, which the engine's packed score cannot hold");
}

if (isMainThread) await main();
else runWorker();
