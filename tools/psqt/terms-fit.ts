/**
 * Multi-threaded sparse linear fit of the 689 linear eval terms in engines/ratchet/params.ts (holding
 * MAT_*, TEMPO_*, SCALE_*, COMPLEXITY_*, and SAFETY_* fixed), either standalone or jointly with kb32-oppq PSQTs
 * (engines/ratchet/psq-tables.ts, KING_MG/EG) and pawnpair-kmir (engines/ratchet/kp-tables.ts).
 *
 *   bun tools/psqt/terms-fit.ts <positions-dir> <meta-dir> <out-prefix> [options]
 *
 *   <positions-dir>       the folder meta.ts read: train.pos and valid.pos
 *   <meta-dir>            meta.ts's output for this tree's eval
 *   <out-prefix>          writes <out-prefix>.json (eval terms) and <out-prefix>.f32 (when --joint-tables)
 *   --joint-tables        jointly refit kb32-oppq PSQT + KING + pawnpair-kmir alongside params.ts terms
 *   --k <x>               held K (default: K of tools/texel/maps/ratchet.json)
 *   --score-k <x>         K for main set search scores (default: --k)
 *   --eg-pos <dir>        optional endgame positions folder to mix into training batches and report on
 *   --eg-meta <dir>       meta.ts's output for --eg-pos
 *   --eg-share <x>        batch share from --eg-pos (default 0)
 *   --eg-score-k <x>      K for --eg-pos search scores (default: --score-k)
 *   --blend-score-k <x>   K for blend scored positions (default: --k)
 *   --wdl <x>             result weight in scored target (default 0.5)
 *   --l2 <x>              weight decay on PSQT/PP hierarchical leaves (default 0.01)
 *   --terms-l2 <x>        weight decay on eval-term leaves and shelter/storm parents (default 0.01)
 *   --scored <x>          batch share from blend scored positions (default 0.05)
 *   --unscored <x>        batch share from blend unscored positions (default 0.1)
 *   --threads <n>         worker threads (default 24)
 *   --superbatches <n>    superbatches (default 36)
 *   --batches <n>         batches of 16,384 positions per superbatch (default 406)
 *   --warm-start          initialize term leaves from current params.ts instead of zero
 *   --check               verify exact feature parity vs evaluateScratch, gradients, fold parity, and antisymmetry
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import * as slots from "../../engines/ratchet/stats-slots.ts";
import { Engine } from "../../host/wasm.ts";
import { buildTuning } from "../texel/write.ts";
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
  META,
  PHASE_MAX,
  RECORD,
  STRIDE,
  UNITS_PER_CP,
  blankMeta,
  blankPieces,
  boardOf,
  bucketOf,
  compactEntryOff,
  compactLayout,
  loadSharedChunks,
  mirrorOf,
  qStateOf,
  queenFlags,
  readMeta,
  readPieces,
} from "./records.ts";
import { type EnginePsqTables, fitFormatOf, readEngineTables } from "./tables.ts";
import { type TermsSpec, foldTermWeights, loadTermsSpec } from "./terms-map.ts";
import * as ts from "./terms-slots.ts";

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

interface Settings {
  jointTables: boolean;
  weights: number;
  unitsPerLogit: number;
  scorePerCp: number;
  egScorePerCp: number;
  blendScorePerCp: number;
  wdl: number;
  l2: number;
  termsL2: number;
  scored: number;
  unscored: number;
  egShare: number;
}

type Order = { kind: "train"; first: number; batches: number; rate: number } | { kind: "valid" } | { kind: "touches" };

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

// ---------------------------------------------------------------- kernel wrapper

interface CurrentTables {
  terms: Float32Array;
  psq: EnginePsqTables;
  pp: PawnPairTables;
}

interface TermsKernel {
  w: Float32Array;
  grad: Float32Array;
  rec: Uint8Array;
  meta: Int16Array;
  touch: Uint32Array;
  evalOut: Float32Array;
  featMg: Float32Array;
  featEg: Float32Array;
  featCur: Float32Array;
  extractFeatures(): void;
  stepBatch(
    count: number,
    unitsPerLogit: number,
    scorePerCp: number,
    wdl: number,
    jointTables: boolean,
    train: boolean,
    zeroGrad: boolean,
    recordTouch: boolean,
    writeEval: boolean,
  ): number;
}

function loadTermsKernel(
  bytes: Uint8Array<ArrayBuffer>,
  weights: number,
  maxPositions: number,
  cur: CurrentTables,
): TermsKernel {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
    env: {
      abort: () => {
        throw new Error("terms-kernel abort");
      },
    },
  });
  const wasm = instance.exports as unknown as {
    memory: WebAssembly.Memory;
    base(): number;
    init(): void;
    extractFeatures(rec: number, outMg: number, outEg: number, outCur: number, curT: number): void;
    stepBatch(
      w: number,
      grad: number,
      weights: number,
      rec: number,
      meta: number,
      count: number,
      unitsPerLogit: number,
      scorePerCp: number,
      wdl: number,
      jointTables: boolean,
      train: boolean,
      zeroGrad: boolean,
      curT: number,
      curPsqMg: number,
      curPsqEg: number,
      curKingMg: number,
      curKingEg: number,
      curPpOoMg: number,
      curPpOoEg: number,
      curPpOeMg: number,
      curPpOeEg: number,
      touchPtr: number,
      evalOutPtr: number,
    ): number;
  };
  wasm.init();
  const align = (x: number) => (x + 15) & ~15;
  let off = align(wasm.base());
  const alloc = (bytesLen: number) => {
    const p = off;
    off = align(off + bytesLen);
    return p;
  };
  const wPtr = alloc(4 * weights);
  const gradPtr = alloc(4 * weights);
  const recPtr = alloc(RECORD * maxPositions);
  const metaPtr = alloc(META * 2 * maxPositions);
  const touchPtr = alloc(4 * ts.TERM_PAIRS);
  const evalOutPtr = alloc(4 * maxPositions);
  const featMgPtr = alloc(4 * ts.TERM_PAIRS);
  const featEgPtr = alloc(4 * ts.TERM_PAIRS);
  const featCurPtr = alloc(8);
  const curTPtr = alloc(4 * cur.terms.length);
  const curPsqMgPtr = alloc(2 * cur.psq.mg.length);
  const curPsqEgPtr = alloc(2 * cur.psq.eg.length);
  const curKingMgPtr = alloc(2 * (cur.psq.kingMg?.length ?? 128));
  const curKingEgPtr = alloc(2 * (cur.psq.kingEg?.length ?? 128));
  const curPpOoMgPtr = alloc(2 * cur.pp.ooMg.length);
  const curPpOoEgPtr = alloc(2 * cur.pp.ooEg.length);
  const curPpOeMgPtr = alloc(2 * cur.pp.oeMg.length);
  const curPpOeEgPtr = alloc(2 * cur.pp.oeEg.length);

  const pages = Math.ceil((off - wasm.memory.buffer.byteLength) / 65536) + 1;
  if (pages > 0) wasm.memory.grow(pages);
  const buf = wasm.memory.buffer;

  new Float32Array(buf, curTPtr, cur.terms.length).set(cur.terms);
  new Int16Array(buf, curPsqMgPtr, cur.psq.mg.length).set(cur.psq.mg);
  new Int16Array(buf, curPsqEgPtr, cur.psq.eg.length).set(cur.psq.eg);
  if (cur.psq.kingMg) new Int16Array(buf, curKingMgPtr, cur.psq.kingMg.length).set(cur.psq.kingMg);
  if (cur.psq.kingEg) new Int16Array(buf, curKingEgPtr, cur.psq.kingEg.length).set(cur.psq.kingEg);
  new Int16Array(buf, curPpOoMgPtr, cur.pp.ooMg.length).set(cur.pp.ooMg);
  new Int16Array(buf, curPpOoEgPtr, cur.pp.ooEg.length).set(cur.pp.ooEg);
  new Int16Array(buf, curPpOeMgPtr, cur.pp.oeMg.length).set(cur.pp.oeMg);
  new Int16Array(buf, curPpOeEgPtr, cur.pp.oeEg.length).set(cur.pp.oeEg);

  return {
    w: new Float32Array(buf, wPtr, weights),
    grad: new Float32Array(buf, gradPtr, weights),
    rec: new Uint8Array(buf, recPtr, RECORD * maxPositions),
    meta: new Int16Array(buf, metaPtr, META * maxPositions),
    touch: new Uint32Array(buf, touchPtr, ts.TERM_PAIRS),
    evalOut: new Float32Array(buf, evalOutPtr, maxPositions),
    featMg: new Float32Array(buf, featMgPtr, ts.TERM_PAIRS),
    featEg: new Float32Array(buf, featEgPtr, ts.TERM_PAIRS),
    featCur: new Float32Array(buf, featCurPtr, 2),
    extractFeatures: () => wasm.extractFeatures(recPtr, featMgPtr, featEgPtr, featCurPtr, curTPtr),
    stepBatch: (count, unitsPerLogit, scorePerCp, wdl, jointTables, train, zeroGrad, recordTouch, writeEval) =>
      wasm.stepBatch(
        wPtr,
        gradPtr,
        weights,
        recPtr,
        metaPtr,
        count,
        unitsPerLogit,
        scorePerCp,
        wdl,
        jointTables,
        train,
        zeroGrad,
        curTPtr,
        curPsqMgPtr,
        curPsqEgPtr,
        curKingMgPtr,
        curKingEgPtr,
        curPpOoMgPtr,
        curPpOoEgPtr,
        curPpOeMgPtr,
        curPpOeEgPtr,
        recordTouch ? touchPtr : 0,
        writeEval ? evalOutPtr : 0,
      ),
  };
}

function copySlice(
  dstRec: Uint8Array,
  dstMeta: Int16Array,
  recChunks: Uint8Array[],
  metaChunks: Int16Array[],
  order: Int32Array | null,
  start: number,
  end: number,
): number {
  const n = end - start;
  if (!order) {
    let dst = 0;
    let at = start;
    while (at < end) {
      const ci = at >>> CHUNK_SHIFT;
      const lp = at & CHUNK_MASK;
      const take = Math.min(end - at, recChunks[ci].byteLength / RECORD - lp);
      dstRec.set(recChunks[ci].subarray(lp * RECORD, (lp + take) * RECORD), dst * RECORD);
      dstMeta.set(metaChunks[ci].subarray(lp * META, (lp + take) * META), dst * META);
      dst += take;
      at += take;
    }
    return n;
  }
  for (let i = 0; i < n; i++) {
    const p = order[start + i];
    const ci = p >>> CHUNK_SHIFT;
    const lp = p & CHUNK_MASK;
    dstRec.set(recChunks[ci].subarray(lp * RECORD, (lp + 1) * RECORD), i * RECORD);
    dstMeta.set(metaChunks[ci].subarray(lp * META, (lp + 1) * META), i * META);
  }
  return n;
}

// ---------------------------------------------------------------- worker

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
  const spec = loadTermsSpec();
  const psq = readEngineTables();
  if (psq.qstates !== 2) throw new Error(`terms-fit requires KB_QSTATES=2, got ${psq.qstates}`);
  const pp = readPawnPairTables();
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
  const m = new Float32Array(data.moments, 0, settings.weights);
  const v = new Float32Array(data.moments, settings.weights * 4, settings.weights);
  const grads = Array.from(
    { length: threads },
    (_, t) => new Float32Array(data.grads, t * settings.weights * 4, settings.weights),
  );
  const lo = Math.floor((settings.weights * thread) / threads);
  const hi = Math.floor((settings.weights * (thread + 1)) / threads);
  const chunk = Math.ceil(BATCH / threads) + 64;
  const k = loadTermsKernel(data.kernel, settings.weights, chunk, { terms: spec.currentVec, psq, pp });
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
    if (order.kind === "touches") {
      parentPort!.postMessage(Array.from(k.touch));
      return;
    }
    let loss = 0;
    if (order.kind === "valid") {
      const [from, to] = share(data.valid.count);
      k.w.set(w);
      for (let at = from; at < to; at += chunk) {
        const end = Math.min(at + chunk, to);
        const n = copySlice(k.rec, k.meta, valid[0], valid[1], null, at, end);
        loss += k.stepBatch(
          n,
          settings.unitsPerLogit,
          settings.scorePerCp,
          settings.wdl,
          settings.jointTables,
          false,
          false,
          false,
          false,
        );
      }
      parentPort!.postMessage(loss);
      return;
    }
    const keepTerms = 1 - settings.termsL2 * order.rate;
    const keepTbl = 1 - settings.l2 * order.rate;
    const flatEnd = ts.J_FLAT_OFF + ts.J_BUCKET;
    const kbStart = ts.J_KING_BASE_OFF;
    const kbEnd = kbStart + 128;

    for (let b = 0; b < order.batches; b++) {
      const batch = order.first + b;
      const rate = (order.rate * Math.sqrt(1 - BETA2 ** (batch + 1))) / (1 - BETA1 ** (batch + 1));
      k.w.set(w);
      let firstSource = true;
      for (let source = 0; source < 4; source++) {
        if (perBatch[source] === 0) continue;
        const first = (batch % batchesIn[source]) * perBatch[source];
        const [from, to] = share(perBatch[source]);
        const [records, meta] = source === 0 ? train : source === 3 ? egTrain : blend;
        const by = source === 1 ? orders[0] : source === 2 ? orders[1] : null;
        const spc =
          source === 0 ? settings.scorePerCp : source === 3 ? settings.egScorePerCp : settings.blendScorePerCp;
        const n = copySlice(k.rec, k.meta, records, meta, by, first + from, first + to);
        loss += k.stepBatch(
          n,
          settings.unitsPerLogit,
          spc,
          settings.wdl,
          settings.jointTables,
          true,
          firstSource,
          true,
          false,
        );
        firstSource = false;
      }
      grads[thread].set(k.grad);
      barrier(sync, threads);
      for (let i = lo; i < hi; i++) {
        let sum = 0;
        for (let t = 0; t < threads; t++) sum = Math.fround(sum + grads[t][i]);
        const g = sum / BATCH;
        m[i] = BETA1 * m[i] + (1 - BETA1) * g;
        v[i] = BETA2 * v[i] + (1 - BETA2) * g * g;
        let decay: number;
        if (i < ts.TERM_WEIGHTS) {
          // in terms-only mode, mobility piece means stay unregularized; in joint mode J_FLAT_OFF owns piece means
          decay = !settings.jointTables && i >= ts.T_MOB_PAR_OFF ? 1 : keepTerms;
        } else {
          decay = i < flatEnd || (i >= kbStart && i < kbEnd) ? 1 : keepTbl;
        }
        const x = w[i] * decay - (rate * m[i]) / (Math.sqrt(v[i]) + EPS);
        w[i] = x > CLIP ? CLIP : x < -CLIP ? -CLIP : x;
      }
      barrier(sync, threads);
    }
    parentPort!.postMessage(loss);
  });
  parentPort!.postMessage("ready");
}

// ---------------------------------------------------------------- folding & evaluation

/** folds joint PSQT (qstates=2) + pawnpair-kmir weights into the exact tools/psqt/write.ts .f32 layout */
function foldJointTables(w: Float32Array, unitsPerLogit: number): Float32Array {
  const fmt = fitFormatOf(2, true);
  const compact = compactLayout(2);
  const out = new Float32Array(fmt.totalFloats);
  for (let qs = 0; qs < 2; qs++) {
    const stOff = compact.stateOff[qs];
    const bStride = compact.bucketStride[qs];
    const stW = ts.J_STATE_OFF + qs * ts.J_BUCKET;
    for (let bk = 0; bk < BUCKETS; bk++) {
      const kbW = ts.J_KB_OFF + bk * ts.J_BUCKET;
      const lfW = ts.J_LEAF_OFF + (bk * 2 + qs) * ts.J_BUCKET;
      const dstBase = stOff + bk * bStride;
      for (let cls = 0; cls < 10; cls++) {
        for (let sq = 0; sq < 64; sq++) {
          const off = compactEntryOff(compact, qs, cls, sq);
          if (off < 0) continue;
          const entry = cls * 64 + sq;
          const mg = w[ts.J_FLAT_OFF + entry] + w[kbW + entry] + w[stW + entry] + w[lfW + entry];
          const eg =
            w[ts.J_FLAT_OFF + STRIDE + entry] +
            w[kbW + STRIDE + entry] +
            w[stW + STRIDE + entry] +
            w[lfW + STRIDE + entry];
          out[dstBase + off] = mg * unitsPerLogit;
          out[fmt.psqEntries + dstBase + off] = eg * unitsPerLogit;
        }
      }
    }
  }
  for (let ph = 0; ph < 2; ph++) {
    for (let s = 0; s < 64; s++) {
      const base = w[ts.J_KING_BASE_OFF + ph * 64 + s];
      const v0 = base + w[ts.J_KING_STATE_OFF + ph * 64 + s];
      const v1 = base + w[ts.J_KING_STATE_OFF + 128 + ph * 64 + s];
      const mean = 0.5 * (v0 + v1);
      out[fmt.kingBaseOff + ph * 64 + s] = mean * unitsPerLogit;
      out[fmt.kingStateOff + ph * fmt.kingStateEntries + s] = (v0 - mean) * unitsPerLogit;
      out[fmt.kingStateOff + ph * fmt.kingStateEntries + 64 + s] = (v1 - mean) * unitsPerLogit;
    }
  }
  const ooPair = (q1: number, q2: number, ph: number) => {
    const r1 = q1 >> 3;
    const f1 = q1 & 7;
    const mirP = f1 >= 4 ? 7 : 0;
    const p1 = r1 * 4 + ((f1 ^ mirP) & 3);
    const p2 = (q2 >> 3) * 8 + ((q2 & 7) ^ mirP);
    return w[ts.J_PP_PAR_OFF + (p1 * 48 + p2) * 2 + ph] + w[ts.J_PP_LEAF_OFF + (q1 * 48 + q2) * 2 + ph];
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
      const pBase = ts.J_PP_PAR_OFF + (1152 + p1 * 48 + p2) * 2;
      const lBase = ts.J_PP_LEAF_OFF + (2304 + q1 * 48 + q2) * 2;
      const idx = q1 * 48 + q2;
      out[oeOff + idx] = (w[pBase] + w[lBase]) * unitsPerLogit;
      out[oeOff + PP_OE_LEN + idx] = (w[pBase + 1] + w[lBase + 1]) * unitsPerLogit;
    }
  }
  return out;
}

/** evaluates every position in (records, meta) using kernel weights `w`, returning float64 engine-unit evals */
function evaluateDataset(
  kernel: TermsKernel,
  w: Float32Array,
  records: Uint8Array,
  meta: Int16Array,
  unitsPerLogit: number,
  jointTables: boolean,
): Float64Array {
  const count = records.byteLength / RECORD;
  const out = new Float64Array(count);
  const chunk = kernel.evalOut.length;
  kernel.w.set(w);
  for (let at = 0; at < count; at += chunk) {
    const n = Math.min(chunk, count - at);
    kernel.rec.set(records.subarray(at * RECORD, (at + n) * RECORD), 0);
    kernel.meta.set(meta.subarray(at * META, (at + n) * META), 0);
    kernel.stepBatch(n, unitsPerLogit, 0, 1.0, jointTables, false, false, false, true);
    for (let i = 0; i < n; i++) out[at + i] = kernel.evalOut[i];
  }
  return out;
}

/** checks packed i16 table bounds across `records` for folded joint tables */
function measureTableBounds(foldedTbl: Float32Array, records: Uint8Array) {
  const fmt = fitFormatOf(2, true);
  const compact = compactLayout(2);
  const clamp = (x: number) => Math.max(-32767, Math.min(32767, Math.round(x)));
  const mg = Int16Array.from(foldedTbl.subarray(0, fmt.psqEntries), clamp);
  const eg = Int16Array.from(foldedTbl.subarray(fmt.psqEntries, fmt.psqEntries * 2), clamp);
  const kingMg = Int16Array.from(foldedTbl.subarray(fmt.kingStateOff, fmt.kingStateOff + fmt.kingStateEntries), clamp);
  const kingEg = Int16Array.from(
    foldedTbl.subarray(fmt.kingStateOff + fmt.kingStateEntries, fmt.kingStateOff + fmt.kingStateEntries * 2),
    clamp,
  );
  const o0 = fmt.ppOff;
  const o1 = o0 + PP_OO_LEN;
  const o2 = o1 + PP_OO_LEN;
  const o3 = o2 + PP_OE_LEN;
  const pp = expandPawnPairs(
    Int16Array.from(foldedTbl.subarray(o0, o1), clamp),
    Int16Array.from(foldedTbl.subarray(o1, o2), clamp),
    Int16Array.from(foldedTbl.subarray(o2, o3), clamp),
    Int16Array.from(foldedTbl.subarray(o3, o3 + PP_OE_LEN), clamp),
  );
  let maxEntry = 0;
  for (let i = 0; i < mg.length; i++) maxEntry = Math.max(maxEntry, Math.abs(mg[i]), Math.abs(eg[i]));
  let maxKingState = 0;
  for (let i = 0; i < kingMg.length; i++)
    maxKingState = Math.max(maxKingState, Math.abs(kingMg[i]), Math.abs(kingEg[i]));
  let maxView = 0;
  let maxKp = 0;
  const pieces = blankPieces();
  const ppOut = new Float64Array(2);
  const count = records.byteLength / RECORD;
  for (let p = 0; p < count; p++) {
    readPieces(records, p * RECORD, pieces);
    const qf = queenFlags(pieces);
    const wQ = qf & 1;
    const bQ = (qf >> 1) & 1;
    for (let view = 0; view < 2; view++) {
      const king = view === 0 ? pieces.whiteKing : pieces.blackKing ^ 56;
      const mirror = mirrorOf(king);
      const qs = qStateOf(2, view === 0 ? wQ : bQ, view === 0 ? bQ : wQ);
      const base = compact.stateOff[qs] + bucketOf(king, mirror) * compact.bucketStride[qs];
      let vMg = kingMg[qs * 64 + king];
      let vEg = kingEg[qs * 64 + king];
      for (let j = 0; j < pieces.count; j++) {
        const type = pieces.types[j];
        if (type === 5) continue;
        const cls = (pieces.colors[j] === view ? 0 : 5) + type;
        const sq = (view ? pieces.squares[j] ^ 56 : pieces.squares[j]) ^ mirror;
        const off = compactEntryOff(compact, qs, cls, sq);
        if (off < 0) continue;
        vMg += mg[base + off];
        vEg += eg[base + off];
      }
      maxView = Math.max(maxView, Math.abs(vMg), Math.abs(vEg));
    }
    pawnPairSum(pieces, pp, ppOut);
    maxKp = Math.max(maxKp, Math.abs(ppOut[0]), Math.abs(ppOut[1]));
  }
  return { maxEntry, maxKingState, maxView, maxKp };
}

/** packs folded integer-rounded weights back into a flat kernel weight vector for exact rounded-eval checking */
function packFoldedFlat(
  foldedTerms: Float32Array,
  foldedTbl: Float32Array | null,
  unitsPerLogit: number,
  weights: number,
): Float32Array {
  const w = new Float32Array(weights);
  const inv = 1 / unitsPerLogit;
  for (let i = 0; i < ts.TERM_PAIRS * 2; i++) w[i] = Math.round(foldedTerms[i]) * inv;
  if (!foldedTbl) return w;
  const fmt = fitFormatOf(2, true);
  const compact = compactLayout(2);
  const clamp = (x: number) => Math.max(-32767, Math.min(32767, Math.round(x)));
  for (let qs = 0; qs < 2; qs++) {
    const stOff = compact.stateOff[qs];
    const bStride = compact.bucketStride[qs];
    for (let bk = 0; bk < BUCKETS; bk++) {
      const lfW = ts.J_LEAF_OFF + (bk * 2 + qs) * ts.J_BUCKET;
      const srcBase = stOff + bk * bStride;
      for (let cls = 0; cls < 10; cls++) {
        for (let sq = 0; sq < 64; sq++) {
          const off = compactEntryOff(compact, qs, cls, sq);
          if (off < 0) continue;
          const entry = cls * 64 + sq;
          w[lfW + entry] = clamp(foldedTbl[srcBase + off]) * inv;
          w[lfW + STRIDE + entry] = clamp(foldedTbl[fmt.psqEntries + srcBase + off]) * inv;
        }
      }
    }
  }
  for (let i = 0; i < 128; i++) w[ts.J_KING_BASE_OFF + i] = clamp(foldedTbl[fmt.kingBaseOff + i]) * inv;
  for (let qs = 0; qs < 2; qs++) {
    for (let s = 0; s < 64; s++) {
      w[ts.J_KING_STATE_OFF + qs * 128 + s] = clamp(foldedTbl[fmt.kingStateOff + qs * 64 + s]) * inv;
      w[ts.J_KING_STATE_OFF + qs * 128 + 64 + s] =
        clamp(foldedTbl[fmt.kingStateOff + fmt.kingStateEntries + qs * 64 + s]) * inv;
    }
  }
  const o0 = fmt.ppOff;
  const o1 = o0 + PP_OO_LEN;
  const o2 = o1 + PP_OO_LEN;
  const o3 = o2 + PP_OE_LEN;
  let tri = 0;
  for (let a = 0; a < 48; a++) {
    for (let b = a + 1; b < 48; b++) {
      const mVal = clamp(foldedTbl[o0 + tri]) * inv;
      const eVal = clamp(foldedTbl[o1 + tri]) * inv;
      w[ts.J_PP_LEAF_OFF + (a * 48 + b) * 2] = mVal;
      w[ts.J_PP_LEAF_OFF + (b * 48 + a) * 2] = mVal;
      w[ts.J_PP_LEAF_OFF + (a * 48 + b) * 2 + 1] = eVal;
      w[ts.J_PP_LEAF_OFF + (b * 48 + a) * 2 + 1] = eVal;
      tri++;
    }
  }
  for (let i = 0; i < PP_OE_LEN; i++) {
    w[ts.J_PP_LEAF_OFF + (2304 + i) * 2] = clamp(foldedTbl[o2 + i]) * inv;
    w[ts.J_PP_LEAF_OFF + (2304 + i) * 2 + 1] = clamp(foldedTbl[o3 + i]) * inv;
  }
  return w;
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

function colorMirrorRecord(src: Uint8Array, at: number, dst: Uint8Array): void {
  dst.fill(0, 0, RECORD);
  const pieces = blankPieces();
  readPieces(src, at, pieces);
  const items: Array<{ sq: number; nibble: number }> = [];
  for (let i = 0; i < pieces.count; i++) {
    items.push({
      sq: pieces.squares[i] ^ 56,
      nibble: ((pieces.colors[i] ^ 1) << 3) | pieces.types[i],
    });
  }
  items.sort((a, b) => a.sq - b.sq);
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < items.length; i++) {
    const s = items[i].sq;
    if (s < 32) lo |= 1 << s;
    else hi |= 1 << (s - 32);
    const byte = 8 + (i >> 1);
    if (i & 1) dst[byte] |= items[i].nibble << 4;
    else dst[byte] = items[i].nibble;
  }
  for (let i = 0; i < 4; i++) {
    dst[i] = (lo >>> (8 * i)) & 255;
    dst[4 + i] = (hi >>> (8 * i)) & 255;
  }
  dst[24] = src[at + 24] ^ 0x80;
  const sc = ((src[at + 28] | (src[at + 29] << 8)) << 16) >> 16;
  const mSc = sc === -32768 ? -32768 : -sc;
  dst[28] = mSc & 255;
  dst[29] = (mSc >> 8) & 255;
  dst[30] = 2 - src[at + 30];
}

// ---------------------------------------------------------------- verification (--check)

async function runCheck(
  kernelBytes: Uint8Array<ArrayBuffer>,
  spec: TermsSpec,
  psq: EnginePsqTables,
  pp: PawnPairTables,
  posDir: string,
  metaDir: string,
  egPosDir: string | undefined,
  k: number,
  scoreK: number,
): Promise<void> {
  const statsBuild = spawnSync("sh", ["tools/build.sh", "stats"], { cwd: root, stdio: "inherit" });
  if (statsBuild.status !== 0) throw new Error("stats build failed");
  const statsEngine = await Engine.load(join(root, "build/ratchet-stats.wasm"));
  const tuneWasm = buildTuning(spec.map);
  const tuneEngine = await Engine.load(tuneWasm);
  const tuneSet = (id: number, v: number) => tuneEngine.tune(id, v);
  const elemByName = new Map(spec.map.elements.map((e) => [e.name, e]));

  const unitsPerLogit = (400 * UNITS_PER_CP) / (k * Math.LN10);
  const scorePerCp = (scoreK * Math.LN10) / 400;

  const vRecFull = readFileSync(join(posDir, "valid.pos"));
  const vMetaBuf = readFileSync(join(metaDir, "valid.meta"));
  const vMetaFull = new Int16Array(vMetaBuf.buffer, vMetaBuf.byteOffset, vMetaBuf.byteLength / 2);
  const sampleRecs: Uint8Array[] = [];
  const takeFrom = (rec: Uint8Array, meta: Int16Array, limit: number) => {
    const total = rec.byteLength / RECORD;
    const step = Math.max(1, Math.floor(total / limit));
    for (let i = 0; i < total && sampleRecs.length < limit; i += step) {
      const m = readMeta(meta, i, blankMeta());
      if (m.drawn || m.scale === 0) continue;
      sampleRecs.push(rec.subarray(i * RECORD, (i + 1) * RECORD));
    }
  };
  takeFrom(vRecFull, vMetaFull, 1000);
  if (egPosDir && existsSync(join(egPosDir, "valid.pos"))) {
    const egRec = readFileSync(join(egPosDir, "valid.pos"));
    const egMetaDummy = new Int16Array((egRec.byteLength / RECORD) * META);
    for (let i = 0; i < egRec.byteLength / RECORD; i++) {
      egMetaDummy[i * META + 1] = 256;
      egMetaDummy[i * META + 2] = 4;
      egMetaDummy[i * META + 3] = 5000;
    }
    takeFrom(egRec, egMetaDummy, 1500);
  }

  const N = sampleRecs.length;
  const kernel = loadTermsKernel(kernelBytes, ts.JOINT_WEIGHTS, N, { terms: spec.currentVec, psq, pp });
  const board = new Uint8Array(64);
  const pieces = blankPieces();

  interface PosInfo {
    board: Uint8Array;
    side: number;
    baseEval: number;
    mg: number;
    eg: number;
    scale: number;
    phase: number;
    whole: boolean;
    mop: number;
    featMg: Float32Array;
    featEg: Float32Array;
  }
  const infos: PosInfo[] = [];
  const activePositionsByPair: number[][] = Array.from({ length: ts.TERM_PAIRS }, () => []);
  let subDiffs = 0;
  let subChecked = 0;

  const isWhole = (br: number) =>
    br === slots.B_NO_PAWNS_MINOR ||
    br === slots.B_NO_PAWNS_GRADED ||
    br === slots.B_WRONG_BISHOP ||
    br === slots.B_FORTRESS;

  for (let i = 0; i < N; i++) {
    const rec = sampleRecs[i];
    const side = boardOf(rec, 0, pieces, board);
    statsEngine.setBoard(board, side, 0, -1, 0, 1);
    const units = statsEngine.evaluateUnits();
    const baseEval = side ? -units : units;
    const word = (e: number) => statsEngine.stats.statScratch(slots.X_EVAL + e);
    const branch = word(slots.E_BRANCH);
    if (branch === slots.B_DRAWN || branch === slots.B_KPK || branch === slots.B_KNNKP) continue;
    const phase = word(slots.E_PHASE);
    const scale = word(slots.E_SCALE);
    if (scale === 0) continue;

    kernel.rec.set(rec, 0);
    kernel.extractFeatures();
    const featMg = new Float32Array(kernel.featMg);
    const featEg = new Float32Array(kernel.featEg);
    const curMg = kernel.featCur[0];
    const curEg = kernel.featCur[1];

    const sub = (id: number) => {
      const b = slots.E_SUB_BASE + id * 4;
      return [word(b) - word(b + 2), word(b + 1) - word(b + 3)];
    };
    const sPawns = sub(slots.E_SUB_PAWNS);
    const sShelter = sub(slots.E_SUB_SHELTER);
    const sPassers = sub(slots.E_SUB_PASSERS);
    const sMob = sub(slots.E_SUB_MOBILITY);
    const sPieces = sub(slots.E_SUB_PIECES);
    const sSpace = sub(slots.E_SUB_SPACE);
    const sThreats = sub(slots.E_SUB_THREATS);
    const sKs = sub(slots.E_SUB_KING_SAFETY);
    const ppOut = new Float64Array(2);
    pawnPairSum(pieces, pp, ppOut);
    const flankMg = featMg[ts.F_FLANK_ATTACK] * spec.currentVec[ts.F_FLANK_ATTACK * 2];
    const flankEg = featEg[ts.F_FLANK_ATTACK] * spec.currentVec[ts.F_FLANK_ATTACK * 2 + 1];
    if (sKs[0] === flankMg && sKs[1] === flankEg) {
      const engineMg =
        sPawns[0] - ppOut[0] + sShelter[0] + sPassers[0] + sMob[0] + sPieces[0] + sSpace[0] + sThreats[0] + flankMg;
      const engineEg =
        sPawns[1] - ppOut[1] + sShelter[1] + sPassers[1] + sMob[1] + sPieces[1] + sSpace[1] + sThreats[1] + flankEg;
      subChecked++;
      if (Math.abs(engineMg - curMg) > 0.01 || Math.abs(engineEg - curEg) > 0.01) {
        subDiffs++;
        if (subDiffs <= 5) {
          console.error(`sub mismatch pos ${i}: engine=(${engineMg},${engineEg}) kernel=(${curMg},${curEg})`);
        }
      }
    }

    const idx = infos.length;
    infos.push({
      board: new Uint8Array(board),
      side,
      baseEval,
      mg: word(slots.E_MG),
      eg: word(slots.E_EG),
      scale,
      phase,
      whole: isWhole(branch),
      mop: word(slots.E_MOP),
      featMg,
      featEg,
    });
    for (let p = 0; p < ts.TERM_PAIRS; p++) {
      if (featMg[p] !== 0 || featEg[p] !== 0) activePositionsByPair[p].push(idx);
    }
  }
  console.log(`check 1a (E_SUB exact sum on ${subChecked} non-ksAttack positions): ${subDiffs} diffs`);
  if (subDiffs > 0) throw new Error(`E_SUB exact sum failed with ${subDiffs} diffs`);

  let paramTests = 0;
  let paramDiffs = 0;
  let testedParams = 0;
  let zeroCountParams = 0;
  const recombine = (info: PosInfo, dMg: number, dEg: number): number => {
    let v = info.mg + dMg;
    if (info.phase < PHASE_MAX) {
      const eg = Math.trunc(((info.eg + dEg) * info.scale) / 256);
      if (info.whole) v = Math.trunc((v * info.scale) / 256);
      v = Math.trunc((v * info.phase + eg * (PHASE_MAX - info.phase)) / PHASE_MAX);
    }
    return Math.max(-30000, Math.min(30000, v + info.mop));
  };

  for (const e of spec.entries) {
    const el = elemByName.get(e.name)!;
    const active = activePositionsByPair[e.pair];
    if (active.length === 0) {
      zeroCountParams++;
      continue;
    }
    testedParams++;
    const delta = 24;
    tuneSet(el.id, e.current + delta);
    let checkedHere = 0;
    for (let kIdx = 0; kIdx < active.length && checkedHere < 8; kIdx++) {
      const info = infos[active[kIdx]];
      const coef = e.phase === 0 ? info.featMg[e.pair] : info.featEg[e.pair];
      if (coef === 0) continue;
      if (e.phase === 1 && info.phase === PHASE_MAX) continue;
      const dRaw = delta * coef;
      if (e.phase === 1 && Math.abs(info.eg) <= Math.abs(dRaw) + 800) continue;
      if (Math.abs(info.baseEval) > 25000) continue;
      tuneEngine.setBoard(info.board, info.side, 0, -1, 0, 1);
      const u = tuneEngine.evaluateUnits();
      const got = info.side ? -u : u;
      const want = recombine(info, e.phase === 0 ? Math.round(dRaw) : 0, e.phase === 1 ? Math.round(dRaw) : 0);
      const tol = e.pair === ts.F_SPACE ? 2 : 0;
      paramTests++;
      checkedHere++;
      if (Math.abs(got - want) > tol) {
        paramDiffs++;
        if (paramDiffs <= 10) {
          console.error(
            `param diff ${e.name} (pair=${e.pair} ph=${e.phase} coef=${coef}): ` +
              `got=${got} want=${want} base=${info.baseEval}`,
          );
        }
      }
    }
    tuneSet(el.id, e.current);
  }
  console.log(
    `check 1b (per-param buildTuning parity: ${testedParams}/${spec.entries.length} active, ` +
      `${zeroCountParams} unseen in 1.5k sample, ${paramTests} probes): ${paramDiffs} diffs`,
  );
  if (paramDiffs > 0) throw new Error(`per-param buildTuning parity failed with ${paramDiffs} diffs`);

  let seed = 0x12345678;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const gN = 128;
  for (let i = 0; i < gN; i++) {
    kernel.rec.set(vRecFull.subarray(i * RECORD, (i + 1) * RECORD), i * RECORD);
    kernel.meta.set(vMetaFull.subarray(i * META, (i + 1) * META), i * META);
  }
  for (const joint of [false, true]) {
    const nW = joint ? ts.JOINT_WEIGHTS : ts.TERM_WEIGHTS;
    const wTest = new Float32Array(nW);
    for (let i = 0; i < nW; i++) wTest[i] = (rand() - 0.5) * 0.2;
    kernel.w.set(wTest);
    kernel.stepBatch(gN, unitsPerLogit, scorePerCp, 0.5, joint, true, true, false, false);
    const ana = new Float32Array(kernel.grad.subarray(0, nW));
    const nonzero: number[] = [];
    for (let i = 0; i < nW; i++) if (Math.abs(ana[i]) > 1e-6) nonzero.push(i);
    let maxGradErr = 0;
    const eps = 2e-3;
    const probes = Math.min(40, nonzero.length);
    for (let p = 0; p < probes; p++) {
      const idx = nonzero[Math.floor((p * nonzero.length) / probes)];
      const orig = wTest[idx];
      kernel.w.set(wTest);
      kernel.w[idx] = orig + eps;
      const lp = kernel.stepBatch(gN, unitsPerLogit, scorePerCp, 0.5, joint, false, false, false, false);
      kernel.w[idx] = orig - eps;
      const lm = kernel.stepBatch(gN, unitsPerLogit, scorePerCp, 0.5, joint, false, false, false, false);
      const num = (lp - lm) / (2 * eps);
      maxGradErr = Math.max(maxGradErr, Math.abs(num - ana[idx]));
    }
    console.log(
      `check 2 (${joint ? "joint" : "terms-only"} gradient over ${probes} active weights, ` +
        `${nonzero.length} nonzero): maxErr ${maxGradErr.toExponential(2)}`,
    );
    if (maxGradErr > 5e-3) throw new Error(`gradient check failed (${maxGradErr})`);
  }

  const wRand = new Float32Array(ts.JOINT_WEIGHTS);
  for (let i = 0; i < ts.JOINT_WEIGHTS; i++) wRand[i] = (rand() - 0.5) * 0.4;
  const unroundedFlat = new Float32Array(ts.JOINT_WEIGHTS);
  for (const e of spec.entries) {
    unroundedFlat[e.slot] = wRand[e.slot] + (e.parentSlot >= 0 ? wRand[e.parentSlot] : 0);
  }
  const tblFold = foldJointTables(wRand, unitsPerLogit);
  const fmt = fitFormatOf(2, true);
  const compact = compactLayout(2);
  const inv = 1 / unitsPerLogit;
  for (let qs = 0; qs < 2; qs++) {
    const stOff = compact.stateOff[qs];
    const bStride = compact.bucketStride[qs];
    for (let bk = 0; bk < BUCKETS; bk++) {
      const lfW = ts.J_LEAF_OFF + (bk * 2 + qs) * ts.J_BUCKET;
      const srcBase = stOff + bk * bStride;
      for (let cls = 0; cls < 10; cls++) {
        for (let sq = 0; sq < 64; sq++) {
          const off = compactEntryOff(compact, qs, cls, sq);
          if (off < 0) continue;
          const entry = cls * 64 + sq;
          unroundedFlat[lfW + entry] = tblFold[srcBase + off] * inv;
          unroundedFlat[lfW + STRIDE + entry] = tblFold[fmt.psqEntries + srcBase + off] * inv;
        }
      }
    }
  }
  for (let i = 0; i < 128; i++) unroundedFlat[ts.J_KING_BASE_OFF + i] = tblFold[fmt.kingBaseOff + i] * inv;
  for (let qs = 0; qs < 2; qs++) {
    for (let s = 0; s < 64; s++) {
      unroundedFlat[ts.J_KING_STATE_OFF + qs * 128 + s] = tblFold[fmt.kingStateOff + qs * 64 + s] * inv;
      unroundedFlat[ts.J_KING_STATE_OFF + qs * 128 + 64 + s] =
        tblFold[fmt.kingStateOff + fmt.kingStateEntries + qs * 64 + s] * inv;
    }
  }
  const o0 = fmt.ppOff;
  const o1 = o0 + PP_OO_LEN;
  const o2 = o1 + PP_OO_LEN;
  const o3 = o2 + PP_OE_LEN;
  let tri = 0;
  for (let a = 0; a < 48; a++) {
    for (let b = a + 1; b < 48; b++) {
      const mv = tblFold[o0 + tri] * inv;
      const ev = tblFold[o1 + tri] * inv;
      unroundedFlat[ts.J_PP_LEAF_OFF + (a * 48 + b) * 2] = mv;
      unroundedFlat[ts.J_PP_LEAF_OFF + (b * 48 + a) * 2] = mv;
      unroundedFlat[ts.J_PP_LEAF_OFF + (a * 48 + b) * 2 + 1] = ev;
      unroundedFlat[ts.J_PP_LEAF_OFF + (b * 48 + a) * 2 + 1] = ev;
      tri++;
    }
  }
  for (let i = 0; i < PP_OE_LEN; i++) {
    unroundedFlat[ts.J_PP_LEAF_OFF + (2304 + i) * 2] = tblFold[o2 + i] * inv;
    unroundedFlat[ts.J_PP_LEAF_OFF + (2304 + i) * 2 + 1] = tblFold[o3 + i] * inv;
  }

  kernel.w.set(wRand);
  kernel.stepBatch(gN, unitsPerLogit, scorePerCp, 1.0, true, false, false, false, true);
  const hierEval = new Float32Array(kernel.evalOut.subarray(0, gN));
  kernel.w.set(unroundedFlat);
  kernel.stepBatch(gN, unitsPerLogit, scorePerCp, 1.0, true, false, false, false, true);
  let maxFoldErr = 0;
  for (let i = 0; i < gN; i++) maxFoldErr = Math.max(maxFoldErr, Math.abs(hierEval[i] - kernel.evalOut[i]));

  const mirRec = new Uint8Array(RECORD);
  let maxSwapErr = 0;
  for (let i = 0; i < gN; i++) {
    kernel.rec.set(vRecFull.subarray(i * RECORD, (i + 1) * RECORD), 0);
    kernel.extractFeatures();
    const mgA = new Float32Array(kernel.featMg);
    const egA = new Float32Array(kernel.featEg);
    colorMirrorRecord(vRecFull, i * RECORD, mirRec);
    kernel.rec.set(mirRec, 0);
    kernel.extractFeatures();
    for (let p = 0; p < ts.TERM_PAIRS; p++) {
      maxSwapErr = Math.max(maxSwapErr, Math.abs(mgA[p] + kernel.featMg[p]), Math.abs(egA[p] + kernel.featEg[p]));
    }
  }
  console.log(
    `check 3 (fold parity & color-swap): foldErr=${maxFoldErr.toExponential(2)} swapErr=${maxSwapErr.toExponential(2)}`,
  );
  if (maxFoldErr > 1e-2 || maxSwapErr > 1e-5) throw new Error("fold or color-swap parity failed");
}

// ---------------------------------------------------------------- main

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
    "--terms-l2",
    "--scored",
    "--unscored",
    "--threads",
    "--superbatches",
    "--batches",
  ];
  const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const values = new Set(names.map(opt));
  const [posDir, metaDir, outPrefix] = args.filter((a) => !a.startsWith("--") && !values.has(a));
  const check = args.includes("--check");
  const jointTables = args.includes("--joint-tables");
  const warmStart = args.includes("--warm-start");

  if (!posDir || !metaDir || (!outPrefix && !check)) {
    console.error("usage: bun tools/psqt/terms-fit.ts <positions-dir> <meta-dir> <out-prefix> [options]");
    process.exit(1);
  }

  const spec = loadTermsSpec();
  const psq = readEngineTables();
  if (psq.qstates !== 2) throw new Error(`terms-fit requires KB_QSTATES=2, got ${psq.qstates}`);
  const pp = readPawnPairTables();

  const mapK = spec.map.map.k ?? 1.022;
  const k = Number(opt("--k") ?? mapK);
  const scoreK = Number(opt("--score-k") ?? k);
  const egPosDir = opt("--eg-pos");
  const egMetaDir = opt("--eg-meta");
  if ((egPosDir && !egMetaDir) || (!egPosDir && egMetaDir)) {
    throw new Error("--eg-pos and --eg-meta must be given together");
  }
  const egShare = Number(opt("--eg-share") ?? 0);
  const egScoreK = Number(opt("--eg-score-k") ?? scoreK);
  const blendScoreK = Number(opt("--blend-score-k") ?? k);
  const wdl = Number(opt("--wdl") ?? 0.5);
  const l2 = Number(opt("--l2") ?? 0.01);
  const termsL2 = Number(opt("--terms-l2") ?? 0.01);
  const threads = Number(opt("--threads") ?? 24);
  const superbatches = Number(opt("--superbatches") ?? 36);
  const batches = Number(opt("--batches") ?? 406);

  const build = spawnSync("sh", ["tools/build.sh", "terms-kernel"], { cwd: root, stdio: "inherit" });
  if (build.status !== 0) throw new Error("terms-kernel did not build");
  const kernelBytes = new Uint8Array(readFileSync(join(root, "build/terms-kernel.wasm")));

  if (check) {
    await runCheck(kernelBytes, spec, psq, pp, posDir, metaDir, egPosDir, k, scoreK);
    return;
  }

  const metaInfo = JSON.parse(readFileSync(join(metaDir, "meta.json"), "utf8")) as {
    stats: string;
    blend?: { file: string };
  };
  const hasBlend = Boolean(metaInfo.blend) && existsSync(join(metaDir, "blend-train.pos"));
  const scored = hasBlend ? Number(opt("--scored") ?? 0.05) : 0;
  const unscored = hasBlend ? Number(opt("--unscored") ?? 0.1) : 0;
  const weightsCount = jointTables ? ts.JOINT_WEIGHTS : ts.TERM_WEIGHTS;
  const unitsPerLogit = (400 * UNITS_PER_CP) / (k * Math.LN10);

  const settings: Settings = {
    jointTables,
    weights: weightsCount,
    unitsPerLogit,
    scorePerCp: (scoreK * Math.LN10) / 400,
    egScorePerCp: (egScoreK * Math.LN10) / 400,
    blendScorePerCp: (blendScoreK * Math.LN10) / 400,
    wdl,
    l2,
    termsL2,
    scored,
    unscored,
    egShare: egPosDir ? egShare : 0,
  };

  const loadChunks = (pPath: string, mPath: string): ChunkSet => {
    const p = loadSharedChunks(pPath, RECORD);
    const m = loadSharedChunks(mPath, META * 2);
    if (p.count !== m.count) throw new Error(`${pPath} (${p.count}) and ${mPath} (${m.count}) differ`);
    return { records: p.chunks, meta: m.chunks, count: p.count };
  };
  const emptyChunks: ChunkSet = { records: [], meta: [], count: 0 };

  const train = loadChunks(join(posDir, "train.pos"), join(metaDir, "train.meta"));
  const valid = loadChunks(join(posDir, "valid.pos"), join(metaDir, "valid.meta"));
  const blend = hasBlend
    ? loadChunks(join(metaDir, "blend-train.pos"), join(metaDir, "blend-train.meta"))
    : emptyChunks;
  const egTrain =
    egPosDir && egMetaDir && egShare > 0
      ? loadChunks(join(egPosDir, "train.pos"), join(egMetaDir, "train.meta"))
      : emptyChunks;

  const shuffle = (indices: number[], seed: number): SharedArrayBuffer => {
    const sab = new SharedArrayBuffer(indices.length * 4);
    const out = new Int32Array(sab);
    out.set(indices);
    let x = seed >>> 0;
    for (let i = out.length - 1; i > 0; i--) {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      const j = x % (i + 1);
      const t = out[i];
      out[i] = out[j];
      out[j] = t;
    }
    return sab;
  };
  const scoredIdx: number[] = [];
  const unscoredIdx: number[] = [];
  if (hasBlend) {
    for (let ci = 0; ci < blend.meta.length; ci++) {
      const mView = new Int16Array(blend.meta[ci]);
      const n = mView.length / META;
      for (let i = 0; i < n; i++) {
        const flags = mView[i * META + 2];
        if ((flags >> 6) & 1) continue;
        if (mView[i * META + 3] < 0) continue;
        const globalIdx = (ci << CHUNK_SHIFT) + i;
        if ((flags >> 8) & 1) scoredIdx.push(globalIdx);
        else unscoredIdx.push(globalIdx);
      }
    }
  }
  const scoredBuf = shuffle(scoredIdx, SEED_SCORED);
  const unscoredBuf = shuffle(unscoredIdx, SEED_UNSCORED);

  const weightsBuf = new SharedArrayBuffer(weightsCount * 4);
  const momentsBuf = new SharedArrayBuffer(weightsCount * 8);
  const gradsBuf = new SharedArrayBuffer(threads * weightsCount * 4);
  const syncBuf = new SharedArrayBuffer(8);
  const wMain = new Float32Array(weightsBuf);
  if (warmStart) {
    const inv = 1 / unitsPerLogit;
    for (const e of spec.entries) wMain[e.slot] = e.current * inv;
  }

  console.log(
    `terms-fit: mode=${jointTables ? "joint(terms+kb32-oppq+pp)" : "terms-only"} ` +
      `weights=${weightsCount} train=${train.count} valid=${valid.count} ` +
      `eg=${egTrain.count}(share=${settings.egShare}) ` +
      `blend=${blend.count}(s=${scoredIdx.length},u=${unscoredIdx.length}) ` +
      `K=${k} scoreK=${scoreK}/${egScoreK}/${blendScoreK} wdl=${wdl} l2=${l2} termsL2=${termsL2} ` +
      `sb=${superbatches} warm=${warmStart} stats=${metaInfo.stats.slice(0, 12)}`,
  );

  const workers: Worker[] = [];
  const ready: Promise<void>[] = [];
  for (let t = 0; t < threads; t++) {
    const shared: Shared = {
      kernel: kernelBytes,
      settings,
      train,
      valid,
      blend,
      egTrain,
      scored: scoredBuf,
      unscored: unscoredBuf,
      weights: weightsBuf,
      moments: momentsBuf,
      grads: gradsBuf,
      sync: syncBuf,
      thread: t,
      threads,
    };
    const w = new Worker(new URL(import.meta.url), { workerData: shared });
    w.setMaxListeners(0);
    workers.push(w);
    ready.push(
      new Promise<void>((resolve, reject) => {
        w.once("message", (msg) => (msg === "ready" ? resolve() : reject(new Error(String(msg)))));
        w.once("error", reject);
      }),
    );
  }
  await Promise.all(ready);

  const runOrder = (order: Order) =>
    Promise.all(
      workers.map(
        (w) =>
          new Promise<number>((resolve, reject) => {
            w.once("message", resolve);
            w.once("error", reject);
            w.postMessage(order);
          }),
      ),
    );

  const t0 = performance.now();
  const baseValidLoss = (await runOrder({ kind: "valid" })).reduce((a, b) => a + b, 0) / valid.count;
  console.log(`sb  0/${superbatches}: init valid(blended)=${baseValidLoss.toFixed(6)}`);

  for (let sb = 0; sb < superbatches; sb++) {
    const frac = superbatches > 1 ? sb / (superbatches - 1) : 1;
    const rate = RATE_LOW + 0.5 * RATE_SPAN * (1 + Math.cos(Math.PI * frac));
    const trLoss =
      (await runOrder({ kind: "train", first: sb * batches, batches, rate })).reduce((a, b) => a + b, 0) /
      (batches * BATCH);
    if ((sb + 1) % 6 === 0 || sb === superbatches - 1) {
      const vLoss = (await runOrder({ kind: "valid" })).reduce((a, b) => a + b, 0) / valid.count;
      const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
      console.log(
        `sb ${String(sb + 1).padStart(2)}/${superbatches} lr=${rate.toFixed(5)} ` +
          `train=${trLoss.toFixed(6)} valid(blended)=${vLoss.toFixed(6)} [${elapsed}s]`,
      );
    }
  }

  const touchLists = await Promise.all(
    workers.map(
      (w) =>
        new Promise<number[]>((resolve, reject) => {
          w.once("message", resolve);
          w.once("error", reject);
          w.postMessage({ kind: "touches" } satisfies Order);
        }),
    ),
  );
  const touches = new Float64Array(ts.TERM_PAIRS);
  for (const list of touchLists) for (let i = 0; i < ts.TERM_PAIRS; i++) touches[i] += list[i];
  await Promise.all(workers.map((w) => w.terminate()));

  const { folded: foldedTerms, values: termValues } = foldTermWeights(spec, wMain, unitsPerLogit, touches);
  const foldedTbl = jointTables ? foldJointTables(wMain, unitsPerLogit) : null;

  const flatW = packFoldedFlat(foldedTerms, foldedTbl, unitsPerLogit, weightsCount);
  const evalKernel = loadTermsKernel(kernelBytes, weightsCount, 4096, {
    terms: spec.currentVec,
    psq,
    pp,
  });

  const vRec = new Uint8Array(valid.records[0]);
  const vMeta = new Int16Array(valid.meta[0]);
  const baseEvals = new Float64Array(valid.count);
  for (let i = 0; i < valid.count; i++) baseEvals[i] = vMeta[i * META];
  const fitEvals = evaluateDataset(evalKernel, flatW, vRec, vMeta, unitsPerLogit, jointTables);

  const isNe = new Uint8Array(valid.count);
  const isOpen = new Uint8Array(valid.count);
  const isQless = new Uint8Array(valid.count);
  const isMidQ = new Uint8Array(valid.count);
  const isPh00 = new Uint8Array(valid.count);
  const pieces = blankPieces();
  for (let i = 0; i < valid.count; i++) {
    const flags = vMeta[i * META + 2];
    const phase = flags & 31;
    if (Math.abs(vMeta[i * META]) <= 100 * UNITS_PER_CP) isNe[i] = 1;
    if (phase >= 20) isOpen[i] = 1;
    if (phase === 0) isPh00[i] = 1;
    readPieces(vRec, i * RECORD, pieces);
    const qf = queenFlags(pieces);
    if (qf === 0) isQless[i] = 1;
    if (phase >= 10 && phase <= 19 && qf === 3) isMidQ[i] = 1;
  }

  const showSlice = (
    label: string,
    bEv: Float64Array,
    fEv: Float64Array,
    mArr: Int16Array,
    pred?: (p: number) => boolean,
  ) => {
    const bL = pred ? subsetLoss(bEv, mArr, k, pred) : lossAt(bEv, mArr, k);
    const fL = pred ? subsetLoss(fEv, mArr, k, pred) : lossAt(fEv, mArr, k);
    const d = fL - bL;
    console.log(
      `  ${label.padEnd(14)} base=${bL.toFixed(6)} fit=${fL.toFixed(6)} delta=${(d >= 0 ? "+" : "") + d.toFixed(6)}`,
    );
    return { base: bL, fit: fL, delta: d };
  };

  console.log(`\nValidation (rounded folded weights, pure result MSE at pinned K=${k}):`);
  const validBestK = fitK(fitEvals, vMeta);
  const baseBestK = fitK(baseEvals, vMeta);
  showSlice("valid", baseEvals, fitEvals, vMeta);
  console.log(`  ${"valid bestK".padEnd(14)} base=${baseBestK.toFixed(4)} fit=${validBestK.toFixed(4)}`);
  showSlice("ne<=100", baseEvals, fitEvals, vMeta, (p) => isNe[p] === 1);
  showSlice("open(ph>=20)", baseEvals, fitEvals, vMeta, (p) => isOpen[p] === 1);
  showSlice("queenless", baseEvals, fitEvals, vMeta, (p) => isQless[p] === 1);
  showSlice("midQ", baseEvals, fitEvals, vMeta, (p) => isMidQ[p] === 1);
  showSlice("ph00", baseEvals, fitEvals, vMeta, (p) => isPh00[p] === 1);

  if (egPosDir && egMetaDir && existsSync(join(egPosDir, "valid.pos"))) {
    const egVRec = readFileSync(join(egPosDir, "valid.pos"));
    const egVMetaBuf = readFileSync(join(egMetaDir, "valid.meta"));
    const egVMeta = new Int16Array(egVMetaBuf.buffer, egVMetaBuf.byteOffset, egVMetaBuf.byteLength / 2);
    const egBase = new Float64Array(egVRec.byteLength / RECORD);
    for (let i = 0; i < egBase.length; i++) egBase[i] = egVMeta[i * META];
    const egFit = evaluateDataset(evalKernel, flatW, egVRec, egVMeta, unitsPerLogit, jointTables);
    showSlice("eg valid", egBase, egFit, egVMeta);
  }

  if (hasBlend && existsSync(join(metaDir, "blend-valid.pos"))) {
    const bVRec = readFileSync(join(metaDir, "blend-valid.pos"));
    const bVMetaBuf = readFileSync(join(metaDir, "blend-valid.meta"));
    const bVMeta = new Int16Array(bVMetaBuf.buffer, bVMetaBuf.byteOffset, bVMetaBuf.byteLength / 2);
    const bBase = new Float64Array(bVRec.byteLength / RECORD);
    for (let i = 0; i < bBase.length; i++) bBase[i] = bVMeta[i * META];
    const bFit = evaluateDataset(evalKernel, flatW, bVRec, bVMeta, unitsPerLogit, jointTables);
    showSlice("blend valid", bBase, bFit, bVMeta);
    showSlice("da2 (scored)", bBase, bFit, bVMeta, (p) => ((bVMeta[p * META + 2] >> 8) & 1) === 1);
    showSlice("cw5 (unsc)", bBase, bFit, bVMeta, (p) => ((bVMeta[p * META + 2] >> 8) & 1) === 0);
    showSlice(
      "cw5 ne<=100",
      bBase,
      bFit,
      bVMeta,
      (p) => ((bVMeta[p * META + 2] >> 8) & 1) === 0 && Math.abs(bVMeta[p * META]) <= 100 * UNITS_PER_CP,
    );
    const cw5BestK = fitK(bFit, bVMeta, (p) => ((bVMeta[p * META + 2] >> 8) & 1) === 0);
    console.log(`  ${"cw5 bestK".padEnd(14)} fit=${cw5BestK.toFixed(4)}`);
  }

  if (foldedTbl) {
    const bounds = measureTableBounds(foldedTbl, vRec);
    console.log(
      `\nTable bounds on valid.pos: maxEntry=${bounds.maxEntry} maxKingState=${bounds.maxKingState} ` +
        `maxView=${bounds.maxView} maxKp=${bounds.maxKp}`,
    );
  }

  const diffs = spec.entries
    .map((e) => ({
      name: e.name,
      old: e.current,
      next: termValues[e.name] ?? e.current,
      delta: (termValues[e.name] ?? e.current) - e.current,
      touches: touches[e.pair],
    }))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  console.log("\nTop 20 largest params.ts deltas (engine units; 4 units = 1 cp):");
  for (const d of diffs.slice(0, 20)) {
    console.log(
      `  ${d.name.padEnd(28)} ${String(d.old).padStart(6)} -> ${String(d.next).padStart(6)} ` +
        `(${(d.delta >= 0 ? "+" : "") + d.delta}) touches=${d.touches}`,
    );
  }
  const lowTouch = diffs.filter((d) => d.touches < 5000);
  console.log(`\nLow-touch term elements (< 5000 training touches): ${lowTouch.length}`);
  for (const d of lowTouch.slice(0, 15)) {
    console.log(
      `  ${d.name.padEnd(28)} ${String(d.old).padStart(6)} -> ${String(d.next).padStart(6)} touches=${d.touches}`,
    );
  }

  const touchMap: Record<string, number> = {};
  for (const e of spec.entries) touchMap[e.name] = touches[e.pair];
  const record = {
    format: "ratchet-terms-fit-v1",
    jointTables,
    k,
    scoreK,
    egScoreK,
    blendScoreK,
    wdl,
    l2,
    termsL2,
    superbatches,
    warmStart,
    stats: metaInfo.stats,
    values: termValues,
    touches: touchMap,
  };
  writeFileSync(`${outPrefix}.json`, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`\nwrote ${outPrefix}.json (${Object.keys(termValues).length} term values)`);
  if (foldedTbl) {
    writeFileSync(`${outPrefix}.f32`, new Uint8Array(foldedTbl.buffer, foldedTbl.byteOffset, foldedTbl.byteLength));
    console.log(`wrote ${outPrefix}.f32 (${foldedTbl.length} floats, compatible with tools/psqt/write.ts)`);
  }
}

if (!isMainThread) runWorker();
else await main();
