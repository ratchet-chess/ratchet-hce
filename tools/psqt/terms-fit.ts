/**
 * Multi-threaded sparse linear fit of the linear eval terms in engines/ratchet/params.ts (holding
 * TEMPO_*, SCALE_*, COMPLEXITY_*, and SAFETY_* fixed), either standalone or jointly with kb32-oppq PSQTs
 * (engines/ratchet/psq-tables.ts, MAT_MG/EG, KING_MG/EG), pawnpair-kmir (engines/ratchet/kp-tables.ts), and
 * pnp-pmir (engines/ratchet/pnp-tables.ts).
 *
 *   bun tools/psqt/terms-fit.ts <positions-dir> <meta-dir> <out-prefix> [options]
 *
 *   <positions-dir>       the folder meta.ts read: train.pos and valid.pos
 *   <meta-dir>            meta.ts's output for this tree's eval
 *   <out-prefix>          writes <out-prefix>.json (eval terms) and <out-prefix>.f32 (when --joint-tables)
 *   --joint-tables        jointly refit kb32-oppq PSQT + MAT + KING + pawnpair-kmir + pnp-pmir + KP_FM_EG
 *   --fm-only             fit KP_FM_EG additively while holding all other tables and params.ts fixed
 *   --zero-pnp-cur        treat current pnp-pmir tables as zero (when fitting against pre-pnp metadata)
 *   --zero-t3a-cur        treat current Track 3-A tables as zero (when fitting against pre-T3A metadata)
 *   --k <x>               held K (default: K of tools/texel/maps/ratchet.json)
 *   --score-k <x>         K for main set search scores (default: --k)
 *   --eg-pos <dir>        optional endgame positions folder to mix into training batches and report on
 *   --eg-meta <dir>       meta.ts's output for --eg-pos
 *   --eg-share <x>        batch share from --eg-pos (default 0)
 *   --eg-score-k <x>      K for --eg-pos search scores (default: --score-k)
 *   --blend-score-k <x>   K for blend scored positions (default: --k)
 *   --wdl <x>             result weight in scored target (default 0.5)
 *   --l2 <x>              weight decay on PSQT and KP_FM_EG hierarchical leaves (default 0.01)
 *   --l2-pair-mul <x>     multiplier on --l2 for high-multiplicity PP and PNP tables (default 4)
 *   --terms-l2 <x>        weight decay on eval-term leaves and shelter/storm parents (default 0.01)
 *   --scored <x>          batch share from blend scored positions (default 0.05)
 *   --unscored <x>        batch share from blend unscored positions (default 0.1)
 *   --threads <n>         worker threads (default 24)
 *   --superbatches <n>    superbatches (default 36)
 *   --batches <n>         batches of 16,384 positions per superbatch (default 406)
 *   --lr <x>              peak AdamW learning rate (default 0.008 cold, 0.002 with --warm-start)
 *   --phase-score-k       fit per-phase (0..24) search-score K on each source's valid split
 *   --warm-start          initialize terms and (with --joint-tables) all tables from current engine values
 *   --prior-l2            shrink weights toward current engine prior instead of zero (implies --warm-start)
 *   --eg-only             freeze middlegame at current engine values and fit endgame only (implies --warm-start)
 *   --mg-only             freeze endgame at current engine values and fit middlegame only (implies --warm-start)
 *   --mob-zero-mean       keep MOB_* curves zero-mean by folding mean shifts into J_FLAT (requires --joint-tables)
 *   --pnp-zero-mean       keep PNP slices zero-mean by projecting means into PIECE_*_PAWN + J_FLAT (--joint-tables)
 *   --mob-smooth <x>      second-difference roughness penalty on MOB_* curves (default 0)
 *   --kb-layout <name>    target KB_PSQ bucket layout: full64, compact44, or compact36 (default: engine's)
 *   --no-live-complexity  disable live complexity() even when *.eg raw endgame files exist beside *.meta
 *   --diff-against <json> compare fitted params.ts deltas against this fit JSON instead of current params.ts
 *   --audit               skip training; run phase-K, block/sign, and STM-censoring diagnostics on valid.pos
 *   --check               verify exact feature parity vs evaluateScratch, gradients, fold parity, and antisymmetry
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { readPawnPairTables } from "./kp-tables.ts";
import { PNP_LEN, readPnpTables } from "./pnp-tables.ts";
import { readPpRelTables, zeroPpRelTables } from "./pprel-tables.ts";
import { readShSt9Tables, zeroShSt9Tables } from "./shst9-tables.ts";
import { KP_FM_LEN, KP_FM_PAR_LEN, kpFmSum, readT3aTables, zeroT3aTables } from "./t3a-tables.ts";
import { fitK, lossAt } from "./loss.ts";
import {
  CHUNK_MASK,
  CHUNK_SHIFT,
  type KbLayoutSpec,
  META,
  RECORD,
  STRIDE,
  UNITS_PER_CP,
  blankPieces,
  loadSharedChunks,
  parseKbLayout,
  queenFlags,
  readPieces,
} from "./records.ts";
import { readEngineTables } from "./tables.ts";
import { runTermsCheck } from "./terms-check.ts";
import {
  type ComplexityParams,
  MOB_BLOCKS,
  type TermsKernel,
  auditStmDataset,
  buildFrozenMask,
  buildPriorWeights,
  evaluateDataset,
  fitPhaseScoreK,
  foldFmOnly,
  foldJointTables,
  loadTermsKernel,
  measureTableBounds,
  packFoldedFlat,
  readComplexityParams,
  readMatParams,
  zeroMeanPpRel,
} from "./terms-joint.ts";
import { type TermsSpec, auditTermBlocks, foldTermWeights, loadTermsSpec } from "./terms-map.ts";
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
  jointPpRel: boolean;
  ppRelOoOnly: boolean;
  ppRelZeroMean: boolean;
  jointShSt9: boolean;
  shSt9MgOnly: boolean;
  shSt9ZeroEmpty: boolean;
  shSt9GradL2: number;
  fmOnly: boolean;
  kbLayout: KbLayoutSpec;
  zeroPnpCur: boolean;
  zeroT3aCur: boolean;
  zeroPpRelCur: boolean;
  zeroShSt9Cur: boolean;
  priorL2: boolean;
  phaseMask: number;
  mobZeroMean: boolean;
  pnpZeroMean: boolean;
  mobSmooth: number;
  liveComplexity: boolean;
  comp: ComplexityParams;
  weights: number;
  unitsPerLogit: number;
  scorePerCp: Float32Array;
  egScorePerCp: Float32Array;
  blendScorePerCp: Float32Array;
  wdl: number;
  l2: number;
  l2PairMul: number;
  l2PpRelMul: number;
  l2ShSt9Mul: number;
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

function copySlice(
  dstRec: Uint8Array,
  dstMeta: Int16Array,
  dstEgRaw: Int16Array | null,
  recChunks: Uint8Array[],
  metaChunks: Int16Array[],
  egRawChunks: Int16Array[] | null,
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
      if (dstEgRaw && egRawChunks) dstEgRaw.set(egRawChunks[ci].subarray(lp, lp + take), dst);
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
    if (dstEgRaw && egRawChunks) dstEgRaw[i] = egRawChunks[ci][lp];
  }
  return n;
}

// ---------------------------------------------------------------- worker

interface ChunkSet {
  records: SharedArrayBuffer[];
  meta: SharedArrayBuffer[];
  egRaw: SharedArrayBuffer[] | null;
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
  prior: SharedArrayBuffer;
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
  const pnp = settings.zeroPnpCur ? { mg: new Int16Array(PNP_LEN), eg: new Int16Array(PNP_LEN) } : readPnpTables();
  const t3a = settings.zeroT3aCur ? zeroT3aTables() : readT3aTables();
  const ppRel = !settings.jointPpRel || settings.zeroPpRelCur ? zeroPpRelTables() : readPpRelTables();
  const shSt9 = !settings.jointShSt9 || settings.zeroShSt9Cur ? zeroShSt9Tables() : readShSt9Tables();
  const unpack = (s: ChunkSet) =>
    [
      s.records.map((b) => new Uint8Array(b)),
      s.meta.map((b) => new Int16Array(b)),
      s.egRaw ? s.egRaw.map((b) => new Int16Array(b)) : null,
    ] as const;
  const [train, valid, blend, egTrain] = [
    unpack(data.train),
    unpack(data.valid),
    unpack(data.blend),
    unpack(data.egTrain),
  ];
  const orders = [new Int32Array(data.scored), new Int32Array(data.unscored)];
  const sync = new Int32Array(data.sync);
  const w = new Float32Array(data.weights);
  const wPrior = new Float32Array(data.prior);
  const frozen = buildFrozenMask(
    settings.weights,
    settings.phaseMask,
    settings.mobZeroMean,
    settings.fmOnly,
    settings.jointPpRel,
    settings.ppRelOoOnly,
    settings.shSt9MgOnly,
    settings.shSt9ZeroEmpty,
  );
  const m = new Float32Array(data.moments, 0, settings.weights);
  const v = new Float32Array(data.moments, settings.weights * 4, settings.weights);
  const grads = Array.from(
    { length: threads },
    (_, t) => new Float32Array(data.grads, t * settings.weights * 4, settings.weights),
  );
  const lo = Math.floor((settings.weights * thread) / threads);
  const hi = Math.floor((settings.weights * (thread + 1)) / threads);
  const chunk = Math.ceil(BATCH / threads) + 64;
  const k = loadTermsKernel(
    data.kernel,
    settings.weights,
    chunk,
    { terms: spec.currentVec, psq, pp, pnp, t3a, ppRel, shSt9 },
    settings.kbLayout,
  );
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
      const useEgRaw = settings.liveComplexity && valid[2] !== null;
      k.w.set(w);
      for (let at = from; at < to; at += chunk) {
        const end = Math.min(at + chunk, to);
        const n = copySlice(k.rec, k.meta, useEgRaw ? k.egRaw : null, valid[0], valid[1], valid[2], null, at, end);
        loss += k.stepBatch(
          n,
          settings.unitsPerLogit,
          settings.scorePerCp,
          settings.wdl,
          settings.phaseMask,
          useEgRaw,
          settings.comp,
          settings.jointTables,
          settings.fmOnly,
          false,
          false,
          false,
          false,
          settings.jointPpRel,
          settings.ppRelOoOnly,
          settings.jointShSt9,
        );
      }
      parentPort!.postMessage(loss);
      return;
    }
    const keepTerms = 1 - settings.termsL2 * order.rate;
    const keepTbl = 1 - settings.l2 * order.rate;
    const keepPair = 1 - settings.l2 * settings.l2PairMul * order.rate;
    const keepPpRel = 1 - settings.l2 * settings.l2PpRelMul * order.rate;
    const keepShSt9 = 1 - settings.l2 * settings.l2ShSt9Mul * order.rate;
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
        const [records, meta, egRaw] = source === 0 ? train : source === 3 ? egTrain : blend;
        const useEgRaw = settings.liveComplexity && egRaw !== null;
        const by = source === 1 ? orders[0] : source === 2 ? orders[1] : null;
        const spc =
          source === 0 ? settings.scorePerCp : source === 3 ? settings.egScorePerCp : settings.blendScorePerCp;
        const n = copySlice(
          k.rec,
          k.meta,
          useEgRaw ? k.egRaw : null,
          records,
          meta,
          egRaw,
          by,
          first + from,
          first + to,
        );
        loss += k.stepBatch(
          n,
          settings.unitsPerLogit,
          spc,
          settings.wdl,
          settings.phaseMask,
          useEgRaw,
          settings.comp,
          settings.jointTables,
          settings.fmOnly,
          true,
          firstSource,
          !settings.fmOnly,
          false,
          settings.jointPpRel,
          settings.ppRelOoOnly,
          settings.jointShSt9,
        );
        firstSource = false;
      }
      grads[thread].set(k.grad);
      if (thread === 0 && !settings.fmOnly && settings.mobSmooth > 0) {
        const g0 = grads[0];
        const scale = settings.mobSmooth * BATCH;
        for (let ph = 0; ph < 2; ph++) {
          if ((settings.phaseMask === 2 && ph === 0) || (settings.phaseMask === 1 && ph === 1)) continue;
          for (const [basePair, len] of MOB_BLOCKS) {
            for (let j = 1; j < len - 1; j++) {
              const s0 = (basePair + j - 1) * 2 + ph;
              const s1 = (basePair + j) * 2 + ph;
              const s2 = (basePair + j + 1) * 2 + ph;
              const d2 = (w[s0] - 2 * w[s1] + w[s2]) * scale;
              g0[s0] += d2;
              g0[s1] -= 2 * d2;
              g0[s2] += d2;
            }
          }
        }
      }
      barrier(sync, threads);
      for (let i = lo; i < hi; i++) {
        if (frozen[i]) continue;
        let sum = 0;
        for (let t = 0; t < threads; t++) sum = Math.fround(sum + grads[t][i]);
        let g = sum / BATCH;
        if (i >= ts.J_SHST9_PAR_OFF && settings.shSt9GradL2 > 0) g += settings.shSt9GradL2 * w[i];
        m[i] = BETA1 * m[i] + (1 - BETA1) * g;
        v[i] = BETA2 * v[i] + (1 - BETA2) * g * g;
        let decay: number;
        if (settings.fmOnly) {
          decay = keepTbl;
        } else if (i < ts.TERM_WEIGHTS) {
          // in terms-only mode, mobility piece means stay unregularized; in joint mode J_FLAT_OFF owns piece means
          decay = !settings.jointTables && i >= ts.T_MOB_PAR_OFF ? 1 : keepTerms;
        } else if (i < flatEnd || (i >= kbStart && i < kbEnd)) {
          decay = 1;
        } else if (i >= ts.J_PP_PAR_OFF && i < ts.J_FM_PAR_OFF) {
          decay = keepPair;
        } else if (i >= ts.J_PPREL_LEAF_OFF && i < ts.J_SHST9_PAR_OFF) {
          decay = keepPpRel;
        } else if (i >= ts.J_SHST9_PAR_OFF) {
          decay = keepShSt9;
        } else {
          decay = keepTbl;
        }
        const anchor = settings.priorL2 ? wPrior[i] : 0;
        const x = anchor + (w[i] - anchor) * decay - (rate * m[i]) / (Math.sqrt(v[i]) + EPS);
        w[i] = x > CLIP ? CLIP : x < -CLIP ? -CLIP : x;
      }
      barrier(sync, threads);
      if (settings.mobZeroMean || settings.pnpZeroMean || (settings.jointPpRel && settings.ppRelZeroMean)) {
        if (thread === 0) {
          if (settings.mobZeroMean) {
            for (let ph = 0; ph < 2; ph++) {
              if ((settings.phaseMask === 2 && ph === 0) || (settings.phaseMask === 1 && ph === 1)) continue;
              const phOff = ts.J_FLAT_OFF + ph * STRIDE;
              for (const [basePair, len, pieceType] of MOB_BLOCKS) {
                let sum = 0;
                for (let j = 0; j < len; j++) sum += w[(basePair + j) * 2 + ph];
                const mean = sum / len;
                for (let j = 0; j < len; j++) w[(basePair + j) * 2 + ph] -= mean;
                const half = 0.5 * mean;
                const ownOff = phOff + pieceType * 64;
                const eneOff = phOff + (5 + pieceType) * 64;
                for (let sq = 0; sq < 64; sq++) {
                  w[ownOff + sq] += half;
                  w[eneOff + sq] -= half;
                }
              }
            }
          }
          if (settings.pnpZeroMean) {
            for (let ph = 0; ph < 2; ph++) {
              if ((settings.phaseMask === 2 && ph === 0) || (settings.phaseMask === 1 && ph === 1)) continue;
              const phOff = ts.J_FLAT_OFF + ph * STRIDE;
              for (let t = 0; t < 4; t++) {
                const pieceType = t + 1;
                const ownOff = phOff + pieceType * 64;
                const eneOff = phOff + (5 + pieceType) * 64;
                for (let pIsEne = 0; pIsEne < 2; pIsEne++) {
                  const base = (t * 2 + pIsEne) * 1536;
                  let sum = 0;
                  for (let j = 0; j < 1536; j++) sum += w[ts.J_PNP_LEAF_OFF + (base + j) * 2 + ph];
                  const mean = sum / 1536;
                  for (let j = 0; j < 1536; j++) w[ts.J_PNP_LEAF_OFF + (base + j) * 2 + ph] -= mean;
                  const parSlot = ((pIsEne === 0 ? ts.F_PIECE_OWN_PAWN : ts.F_PIECE_ENE_PAWN) + t) * 2 + ph;
                  w[parSlot] += mean;
                  const half4 = 2.0 * mean;
                  for (let sq = 0; sq < 64; sq++) {
                    w[ownOff + sq] += half4;
                    w[eneOff + sq] -= half4;
                  }
                }
              }
            }
          }
          if (settings.jointPpRel && settings.ppRelZeroMean) {
            zeroMeanPpRel(w, settings.phaseMask, settings.ppRelOoOnly);
          }
        }
        barrier(sync, threads);
      }
    }
    parentPort!.postMessage(loss);
  });
  parentPort!.postMessage("ready");
}

// ---------------------------------------------------------------- validation helpers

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

function meanAbsCp(evals: Float64Array, meta: Int16Array, pred: (p: number) => boolean): number {
  let sum = 0;
  let n = 0;
  for (let p = 0; p < evals.length; p++) {
    if (meta[p * META + 3] < 0 || !pred(p)) continue;
    sum += Math.abs(evals[p]);
    n++;
  }
  return n > 0 ? sum / (n * UNITS_PER_CP) : 0;
}

/** prints per-phase bestK / |eval| drift, per-block sign/range summary, and STM censoring audit */
function printTermDiagnostics(
  evalKernel: TermsKernel,
  spec: TermsSpec,
  vRec: Uint8Array,
  vMeta: Int16Array,
  baseEvals: Float64Array,
  fitEvals: Float64Array,
  termValues: Record<string, number>,
  unitsPerLogit: number,
  touches?: Float64Array,
): void {
  const bands: ReadonlyArray<readonly [string, number, number]> = [
    ["open(ph>=20)", 20, 24],
    ["mid(12-19)", 12, 19],
    ["late(6-11)", 6, 11],
    ["end(0-5)", 0, 5],
  ];
  console.log("\nPhase scale & |eval| check (valid.pos, pure result bestK):");
  for (const [label, lo, hi] of bands) {
    const pred = (p: number) => {
      const ph = vMeta[p * META + 2] & 31;
      return ((vMeta[p * META + 2] >> 6) & 1) === 0 && ph >= lo && ph <= hi;
    };
    const bK = fitK(baseEvals, vMeta, pred);
    const fK = fitK(fitEvals, vMeta, pred);
    const bAbs = meanAbsCp(baseEvals, vMeta, pred);
    const fAbs = meanAbsCp(fitEvals, vMeta, pred);
    const kPct = bK > 0 ? ((fK - bK) / bK) * 100 : 0;
    const kSign = kPct >= 0 ? "+" : "";
    console.log(
      `  ${label.padEnd(14)} bestK=${bK.toFixed(4)}->${fK.toFixed(4)} (${kSign}${kPct.toFixed(1)}%)  ` +
        `mean|ev|=${bAbs.toFixed(1)}->${fAbs.toFixed(1)} cp`,
    );
  }

  const { blocks, violations } = auditTermBlocks(spec, termValues, touches);
  const shownBlocks = blocks.filter((b) => b.count > 1 || b.signViols > 0 || b.phaseFlips > 0);
  console.log("\nTerm block summary (multi-element blocks, sign violations, or MG/EG flips >= 5 cp):");
  for (const b of shownBlocks) {
    const sgn = b.expectedSign > 0 ? "+" : b.expectedSign < 0 ? "-" : ".";
    const mg = b.hasMg
      ? `MG[${String(b.mgMin).padStart(5)}..${String(b.mgMax).padStart(5)}](${b.mgNeg}neg)`
      : "MG[   --..   --]      ";
    const eg = `EG[${String(b.egMin).padStart(5)}..${String(b.egMax).padStart(5)}](${b.egNeg}neg)`;
    const warn = `${b.signViols > 0 ? ` VIOL=${b.signViols}` : ""}${b.phaseFlips > 0 ? ` FLIP=${b.phaseFlips}` : ""}`;
    console.log(`  ${b.stem.padEnd(24)} (${sgn}) n=${String(b.count).padStart(3)}  ${mg}  ${eg}${warn}`);
  }
  if (violations.length > 0) {
    console.log(`\nSign-inversion warnings (${violations.length} elements opposite expected chess sign):`);
    for (const v of violations.slice(0, 20)) {
      const exp = v.expectedSign > 0 ? ">0" : "<0";
      const tStr = touches ? ` touches=${v.touches}` : "";
      console.log(`  ${v.name.padEnd(28)} val=${String(v.value).padStart(6)} (expected ${exp})${tStr}`);
    }
  } else {
    console.log("\nSign-inversion warnings: 0");
  }

  const stmRows = auditStmDataset(evalKernel, spec, vRec, vMeta, fitEvals, unitsPerLogit);
  const flaggedStm = stmRows
    .filter((r) => r.totalW >= 500 && (Math.abs(r.pAligned - 0.5) >= 0.04 || Math.abs(r.resGap) >= 0.02))
    .sort((a, b) => Math.abs(b.pAligned - 0.5) - Math.abs(a.pAligned - 0.5));
  console.log(`\nSTM censoring & residual-asymmetry audit (valid.pos, |P(stmAligned)-0.5|>=0.04 or |resGap|>=0.02):`);
  if (flaggedStm.length === 0) {
    console.log("  none flagged");
  } else {
    for (const r of flaggedStm.slice(0, 20)) {
      const pPct = (r.pAligned * 100).toFixed(1).padStart(5);
      const rA = (r.resAligned * 100).toFixed(2).padStart(6);
      const rO = (r.resAnti * 100).toFixed(2).padStart(6);
      const gap = (r.resGap * 100).toFixed(2).padStart(6);
      console.log(
        `  ${r.name.padEnd(26)} P(stm)=${pPct}%  resOwn=${rA}  resOpp=${rO}  gap=${gap}  w=${Math.round(r.totalW)}`,
      );
    }
  }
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
    "--l2-pair-mul",
    "--l2-pprel-mul",
    "--l2-shst9-mul",
    "--shst9-grad-l2",
    "--terms-l2",
    "--lr",
    "--mob-smooth",
    "--kb-layout",
    "--diff-against",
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
  const audit = args.includes("--audit");
  const diffAgainstPath = opt("--diff-against");
  const fmOnly = args.includes("--fm-only");
  const jointTables = !fmOnly && args.includes("--joint-tables");
  const jointPpRel = jointTables && args.includes("--joint-pprel");
  const ppRelOoOnly = jointPpRel && args.includes("--pprel-oo-only");
  const ppRelZeroMean = jointPpRel && args.includes("--pprel-zero-mean");
  const jointShSt9 = jointTables && args.includes("--joint-shst9");
  const shSt9MgOnly = jointShSt9 && args.includes("--shst9-mg-only");
  const shSt9ZeroEmpty = jointShSt9 && args.includes("--shst9-zero-empty");
  const shSt9GradL2 = jointShSt9 ? Number(opt("--shst9-grad-l2") ?? 0) : 0;
  const zeroPnpCur = args.includes("--zero-pnp-cur");
  const zeroT3aCur = args.includes("--zero-t3a-cur");
  const zeroPpRelCur = args.includes("--zero-pprel-cur");
  const zeroShSt9Cur = args.includes("--zero-shst9-cur");
  const priorL2 = args.includes("--prior-l2");
  const egOnly = args.includes("--eg-only");
  const mgOnly = args.includes("--mg-only");
  if (egOnly && mgOnly) throw new Error("--eg-only and --mg-only cannot be combined");
  if (fmOnly && mgOnly) throw new Error("--fm-only cannot be combined with --mg-only");
  const phaseMask = egOnly ? 2 : mgOnly ? 1 : 0;
  const warmStart = args.includes("--warm-start") || priorL2 || phaseMask !== 0;
  const mobZeroMean = args.includes("--mob-zero-mean");
  if (mobZeroMean && !jointTables) throw new Error("--mob-zero-mean requires --joint-tables");
  const pnpZeroMean = args.includes("--pnp-zero-mean");
  if (pnpZeroMean && !jointTables) throw new Error("--pnp-zero-mean requires --joint-tables");
  const mobSmooth = Number(opt("--mob-smooth") ?? 0);
  const liveComplexity = !args.includes("--no-live-complexity");
  const phaseScoreK = args.includes("--phase-score-k");
  const peakLr = Number(opt("--lr") ?? (warmStart ? 0.002 : RATE_LOW + RATE_SPAN));
  const rateLow = Math.min(RATE_LOW, peakLr * 0.05);
  const rateSpan = Math.max(0, peakLr - rateLow);

  if (!posDir || !metaDir || (!outPrefix && !check && !audit)) {
    console.error("usage: bun tools/psqt/terms-fit.ts <positions-dir> <meta-dir> <out-prefix> [options]");
    process.exit(1);
  }

  const spec = loadTermsSpec();
  const comp = readComplexityParams(spec);
  const curMat = readMatParams(spec);
  const psq = readEngineTables();
  if (psq.qstates !== 2) throw new Error(`terms-fit requires KB_QSTATES=2, got ${psq.qstates}`);
  const kbLayoutArg = opt("--kb-layout");
  const targetLayout = kbLayoutArg ? parseKbLayout(kbLayoutArg) : psq.kbLayout;
  const pp = readPawnPairTables();
  const pnp = zeroPnpCur ? { mg: new Int16Array(PNP_LEN), eg: new Int16Array(PNP_LEN) } : readPnpTables();
  const t3a = zeroT3aCur ? zeroT3aTables() : readT3aTables();
  const ppRel = !jointPpRel || zeroPpRelCur ? zeroPpRelTables() : readPpRelTables();
  const shSt9 = !jointShSt9 || zeroShSt9Cur ? zeroShSt9Tables() : readShSt9Tables();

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
  const l2PairMul = Number(opt("--l2-pair-mul") ?? 4);
  const l2PpRelMul = Number(opt("--l2-pprel-mul") ?? l2PairMul);
  const l2ShSt9Mul = Number(opt("--l2-shst9-mul") ?? 1);
  const termsL2 = Number(opt("--terms-l2") ?? 0.01);
  const threads = Number(opt("--threads") ?? 24);
  const superbatches = Number(opt("--superbatches") ?? 36);
  const batches = Number(opt("--batches") ?? 406);

  const build = spawnSync("sh", ["tools/build.sh", "terms-kernel"], { cwd: root, stdio: "inherit" });
  if (build.status !== 0) throw new Error("terms-kernel did not build");
  const kernelBytes = new Uint8Array(readFileSync(join(root, "build/terms-kernel.wasm")));

  if (check) {
    await runTermsCheck(
      kernelBytes,
      spec,
      comp,
      psq,
      pp,
      pnp,
      t3a,
      readPpRelTables(),
      readShSt9Tables(),
      posDir,
      metaDir,
      egPosDir,
      k,
      scoreK,
      targetLayout,
    );
    return;
  }

  if (audit) {
    const vRec = readFileSync(join(posDir, "valid.pos"));
    const vMetaBuf = readFileSync(join(metaDir, "valid.meta"));
    const vMeta = new Int16Array(vMetaBuf.buffer, vMetaBuf.byteOffset, vMetaBuf.byteLength / 2);
    const vCount = vRec.byteLength / RECORD;
    const baseEvals = new Float64Array(vCount);
    for (let i = 0; i < vCount; i++) baseEvals[i] = vMeta[i * META];
    const unitsPerLogit = (400 * UNITS_PER_CP) / (k * Math.LN10);
    const evalKernel = loadTermsKernel(
      kernelBytes,
      ts.TERM_WEIGHTS,
      4096,
      { terms: spec.currentVec, psq, pp, pnp, t3a, ppRel: zeroPpRelTables(), shSt9: zeroShSt9Tables() },
      targetLayout,
    );
    const curValues: Record<string, number> = {};
    for (const e of spec.entries) curValues[e.name] = e.current;
    console.log(
      `terms-fit --audit: valid=${vCount} K=${k} validLoss=${lossAt(baseEvals, vMeta, k).toFixed(6)} ` +
        `bestK=${fitK(baseEvals, vMeta).toFixed(4)}`,
    );
    printTermDiagnostics(evalKernel, spec, vRec, vMeta, baseEvals, baseEvals, curValues, unitsPerLogit);
    return;
  }

  const metaInfo = JSON.parse(readFileSync(join(metaDir, "meta.json"), "utf8")) as {
    stats: string;
    blend?: { file: string };
  };
  const hasBlend = Boolean(metaInfo.blend) && existsSync(join(metaDir, "blend-train.pos"));
  const scored = hasBlend ? Number(opt("--scored") ?? 0.05) : 0;
  const unscored = hasBlend ? Number(opt("--unscored") ?? 0.1) : 0;
  const weightsCount = fmOnly
    ? KP_FM_PAR_LEN + KP_FM_LEN
    : jointShSt9
      ? ts.JOINT_SHST9_WEIGHTS
      : jointPpRel
        ? ts.JOINT_PPREL_WEIGHTS
        : jointTables
          ? ts.JOINT_WEIGHTS
          : ts.TERM_WEIGHTS;
  const unitsPerLogit = (400 * UNITS_PER_CP) / (k * Math.LN10);

  const loadChunks = (pPath: string, mPath: string, egPath: string): ChunkSet => {
    const p = loadSharedChunks(pPath, RECORD);
    const m = loadSharedChunks(mPath, META * 2);
    if (p.count !== m.count) throw new Error(`${pPath} (${p.count}) and ${mPath} (${m.count}) differ`);
    let egRaw: SharedArrayBuffer[] | null = null;
    if (liveComplexity && existsSync(egPath)) {
      const e = loadSharedChunks(egPath, 2);
      if (e.count !== p.count) throw new Error(`${egPath} (${e.count}) and ${pPath} (${p.count}) differ`);
      egRaw = e.chunks;
    }
    return { records: p.chunks, meta: m.chunks, egRaw, count: p.count };
  };
  const emptyChunks: ChunkSet = { records: [], meta: [], egRaw: null, count: 0 };

  const train = loadChunks(join(posDir, "train.pos"), join(metaDir, "train.meta"), join(metaDir, "train.eg"));
  const valid = loadChunks(join(posDir, "valid.pos"), join(metaDir, "valid.meta"), join(metaDir, "valid.eg"));
  const blend = hasBlend
    ? loadChunks(join(metaDir, "blend-train.pos"), join(metaDir, "blend-train.meta"), join(metaDir, "blend-train.eg"))
    : emptyChunks;
  const egTrain =
    egPosDir && egMetaDir && egShare > 0
      ? loadChunks(join(egPosDir, "train.pos"), join(egMetaDir, "train.meta"), join(egMetaDir, "train.eg"))
      : emptyChunks;
  const hasLiveEg = liveComplexity && train.egRaw !== null && valid.egRaw !== null;

  const flatPerCp = (kVal: number) => new Float32Array(25).fill((kVal * Math.LN10) / 400);
  const mainSpc = phaseScoreK
    ? fitPhaseScoreK(new Uint8Array(valid.records[0]), new Int16Array(valid.meta[0]), scoreK)
    : { ks: new Float64Array(25).fill(scoreK), perCp: flatPerCp(scoreK) };
  let egSpc = { ks: new Float64Array(25).fill(egScoreK), perCp: flatPerCp(egScoreK) };
  if (phaseScoreK && egPosDir && egMetaDir && existsSync(join(egPosDir, "valid.pos"))) {
    const egVR = readFileSync(join(egPosDir, "valid.pos"));
    const egVMB = readFileSync(join(egMetaDir, "valid.meta"));
    const egVM = new Int16Array(egVMB.buffer, egVMB.byteOffset, egVMB.byteLength / 2);
    egSpc = fitPhaseScoreK(egVR, egVM, egScoreK);
  }
  let blendSpc = { ks: new Float64Array(25).fill(blendScoreK), perCp: flatPerCp(blendScoreK) };
  if (phaseScoreK && hasBlend && existsSync(join(metaDir, "blend-valid.pos"))) {
    const bVR = readFileSync(join(metaDir, "blend-valid.pos"));
    const bVMB = readFileSync(join(metaDir, "blend-valid.meta"));
    const bVM = new Int16Array(bVMB.buffer, bVMB.byteOffset, bVMB.byteLength / 2);
    blendSpc = fitPhaseScoreK(bVR, bVM, blendScoreK);
  }

  const settings: Settings = {
    jointTables,
    jointPpRel,
    ppRelOoOnly,
    ppRelZeroMean,
    jointShSt9,
    shSt9MgOnly,
    shSt9ZeroEmpty,
    shSt9GradL2,
    fmOnly,
    kbLayout: targetLayout,
    zeroPnpCur,
    zeroT3aCur,
    zeroPpRelCur,
    zeroShSt9Cur,
    priorL2,
    phaseMask,
    mobZeroMean,
    pnpZeroMean,
    mobSmooth,
    liveComplexity: hasLiveEg,
    comp,
    weights: weightsCount,
    unitsPerLogit,
    scorePerCp: mainSpc.perCp,
    egScorePerCp: egSpc.perCp,
    blendScorePerCp: blendSpc.perCp,
    wdl,
    l2,
    l2PairMul,
    l2PpRelMul,
    l2ShSt9Mul,
    termsL2,
    scored,
    unscored,
    egShare: egPosDir ? egShare : 0,
  };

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
  const priorBuf = new SharedArrayBuffer(weightsCount * 4);
  const momentsBuf = new SharedArrayBuffer(weightsCount * 8);
  const gradsBuf = new SharedArrayBuffer(threads * weightsCount * 4);
  const syncBuf = new SharedArrayBuffer(8);
  const wMain = new Float32Array(weightsBuf);
  const wPrior = new Float32Array(priorBuf);
  if (warmStart || priorL2) {
    wPrior.set(
      buildPriorWeights(
        spec,
        psq,
        pp,
        pnp,
        t3a,
        unitsPerLogit,
        weightsCount,
        jointTables,
        fmOnly,
        mobZeroMean,
        pnpZeroMean,
        phaseMask,
        targetLayout,
        ppRel,
        jointPpRel,
        shSt9,
        jointShSt9,
      ),
    );
    if (warmStart) wMain.set(wPrior);
  }

  const phaseLabel = phaseMask === 2 ? "eg-only" : phaseMask === 1 ? "mg-only" : "both";
  const ppRelTag = jointPpRel ? (ppRelOoOnly ? "+pprel-oo" : "+pprel") : "";
  const shSt9Tag = jointShSt9 ? (shSt9MgOnly ? "+shst9-mg" : "+shst9") : "";
  const modeLabel = fmOnly
    ? "fm-only(KP_FM_EG)"
    : jointTables
      ? `joint(terms+kb:${psq.kbLayout.name}->${targetLayout.name}+pp+pnp+fm${ppRelTag}${shSt9Tag})`
      : "terms-only";
  console.log(
    `terms-fit: mode=${modeLabel} ` +
      `weights=${weightsCount} train=${train.count} valid=${valid.count} ` +
      `eg=${egTrain.count}(share=${settings.egShare}) ` +
      `blend=${blend.count}(s=${scoredIdx.length},u=${unscoredIdx.length}) ` +
      `K=${k} scoreK=${phaseScoreK ? "phase" : `${scoreK}/${egScoreK}/${blendScoreK}`} wdl=${wdl} ` +
      `l2=${l2}(pairMul=${l2PairMul}${jointPpRel ? `,ppRelMul=${l2PpRelMul}` : ""}` +
      `${jointShSt9 ? `,shSt9Mul=${l2ShSt9Mul}` : ""}` +
      `${jointShSt9 && shSt9GradL2 > 0 ? `,shSt9GradL2=${shSt9GradL2}` : ""}` +
      `${jointShSt9 && shSt9ZeroEmpty ? ",zeroEmpty" : ""}) ` +
      `termsL2=${termsL2} lr=${peakLr} sb=${superbatches} ` +
      `warm=${warmStart} priorL2=${priorL2} phase=${phaseLabel} mobZM=${mobZeroMean} pnpZM=${pnpZeroMean}` +
      `${jointPpRel ? ` ppRelZM=${ppRelZeroMean}` : ""} ` +
      `mobSm=${mobSmooth} egRaw=${hasLiveEg ? "live" : "off"} stats=${metaInfo.stats.slice(0, 12)}`,
  );
  if (phaseScoreK) {
    console.log(
      `  main phase scoreK[0,4,8,12,16,20,24]=` +
        [0, 4, 8, 12, 16, 20, 24].map((ph) => mainSpc.ks[ph].toFixed(3)).join("/"),
    );
    if (egShare > 0) {
      console.log(`  eg   phase scoreK[0,2,4,6,8]=` + [0, 2, 4, 6, 8].map((ph) => egSpc.ks[ph].toFixed(3)).join("/"));
    }
  }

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
      prior: priorBuf,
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
    const rate = rateLow + 0.5 * rateSpan * (1 + Math.cos(Math.PI * frac));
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

  const { folded: foldedTerms, values: termValues } = fmOnly
    ? { folded: new Float32Array(ts.TERM_PAIRS * 2), values: {} as Record<string, number> }
    : foldTermWeights(spec, wMain, unitsPerLogit, touches, {
        phaseMask,
        forceMob: mobZeroMean || mobSmooth > 0,
      });
  const foldedTbl = fmOnly
    ? foldFmOnly(wMain, unitsPerLogit)
    : jointTables
      ? foldJointTables(wMain, unitsPerLogit, phaseMask, targetLayout, jointPpRel, jointShSt9)
      : null;

  const flatW = fmOnly
    ? (() => {
        const w = new Float32Array(weightsCount);
        const inv = 1 / unitsPerLogit;
        const clamp = (x: number) => Math.max(-32767, Math.min(32767, Math.round(x)));
        for (let i = 0; i < KP_FM_LEN; i++) w[KP_FM_PAR_LEN + i] = clamp(foldedTbl![i]) * inv;
        return w;
      })()
    : packFoldedFlat(foldedTerms, foldedTbl, unitsPerLogit, weightsCount, targetLayout, jointPpRel, jointShSt9);
  const evalKernel = loadTermsKernel(
    kernelBytes,
    weightsCount,
    4096,
    {
      terms: spec.currentVec,
      psq,
      pp,
      pnp,
      t3a,
      ppRel,
      shSt9,
    },
    targetLayout,
  );

  const vRec = new Uint8Array(valid.records[0]);
  const vMeta = new Int16Array(valid.meta[0]);
  const vEgRaw = hasLiveEg && valid.egRaw ? new Int16Array(valid.egRaw[0]) : null;
  const baseEvals = new Float64Array(valid.count);
  for (let i = 0; i < valid.count; i++) baseEvals[i] = vMeta[i * META];
  const fitEvals = evaluateDataset(
    evalKernel,
    flatW,
    vRec,
    vMeta,
    vEgRaw,
    unitsPerLogit,
    comp,
    jointTables,
    fmOnly,
    jointPpRel,
    ppRelOoOnly,
    jointShSt9,
  );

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
    const egVRawPath = join(egMetaDir, "valid.eg");
    const egVRawBuf = hasLiveEg && existsSync(egVRawPath) ? readFileSync(egVRawPath) : null;
    const egVRaw = egVRawBuf ? new Int16Array(egVRawBuf.buffer, egVRawBuf.byteOffset, egVRawBuf.byteLength / 2) : null;
    const egBase = new Float64Array(egVRec.byteLength / RECORD);
    for (let i = 0; i < egBase.length; i++) egBase[i] = egVMeta[i * META];
    const egFit = evaluateDataset(
      evalKernel,
      flatW,
      egVRec,
      egVMeta,
      egVRaw,
      unitsPerLogit,
      comp,
      jointTables,
      fmOnly,
      jointPpRel,
      ppRelOoOnly,
      jointShSt9,
    );
    showSlice("eg valid", egBase, egFit, egVMeta);
  }

  if (hasBlend && existsSync(join(metaDir, "blend-valid.pos"))) {
    const bVRec = readFileSync(join(metaDir, "blend-valid.pos"));
    const bVMetaBuf = readFileSync(join(metaDir, "blend-valid.meta"));
    const bVMeta = new Int16Array(bVMetaBuf.buffer, bVMetaBuf.byteOffset, bVMetaBuf.byteLength / 2);
    const bVEgPath = join(metaDir, "blend-valid.eg");
    const bVEgBuf = hasLiveEg && existsSync(bVEgPath) ? readFileSync(bVEgPath) : null;
    const bVEg = bVEgBuf ? new Int16Array(bVEgBuf.buffer, bVEgBuf.byteOffset, bVEgBuf.byteLength / 2) : null;
    const bBase = new Float64Array(bVRec.byteLength / RECORD);
    for (let i = 0; i < bBase.length; i++) bBase[i] = bVMeta[i * META];
    const bFit = evaluateDataset(
      evalKernel,
      flatW,
      bVRec,
      bVMeta,
      bVEg,
      unitsPerLogit,
      comp,
      jointTables,
      fmOnly,
      jointPpRel,
      ppRelOoOnly,
      jointShSt9,
    );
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

  let fittedMatMg: number[] | null = null;
  let fittedMatEg: number[] | null = null;
  if (foldedTbl && !fmOnly) {
    const bounds = measureTableBounds(foldedTbl, vRec, targetLayout, jointPpRel, jointShSt9);
    fittedMatMg = curMat.mg.map((v, t) => v + bounds.matMgDelta[t]);
    fittedMatEg = curMat.eg.map((v, t) => v + bounds.matEgDelta[t]);
    const maxLegalEg =
      fittedMatEg[0] * 8 + fittedMatEg[1] * 2 + fittedMatEg[2] * 2 + fittedMatEg[3] * 2 + fittedMatEg[4] * 9;
    const ppRelStr = jointPpRel ? ` maxPpRelEntry=${bounds.maxPpRelEntry} maxPpRel=${bounds.maxPpRel}` : "";
    const shSt9Str = jointShSt9 ? ` maxShSt9Entry=${bounds.maxShSt9Entry} maxShSt9=${bounds.maxShSt9}` : "";
    console.log(
      `\nTable bounds on valid.pos: maxEntry=${bounds.maxEntry} maxKingState=${bounds.maxKingState} ` +
        `maxView=${bounds.maxView} maxKp=${bounds.maxKp} maxPnpEntry=${bounds.maxPnpEntry} maxPnp=${bounds.maxPnp} ` +
        `maxFmEntry=${bounds.maxFmEntry} maxFm=${bounds.maxFm}${ppRelStr}${shSt9Str}`,
    );
    console.log(
      `Fitted MAT_MG=[0, ${fittedMatMg.join(", ")}, 0]  MAT_EG=[0, ${fittedMatEg.join(", ")}, 0]  ` +
        `maxLegalEg=${maxLegalEg}`,
    );
  } else if (foldedTbl && fmOnly) {
    const clamp = (x: number) => Math.max(-32767, Math.min(32767, Math.round(x)));
    const fmEg = Int16Array.from(foldedTbl, clamp);
    let maxFmEntry = 0;
    for (let i = 0; i < KP_FM_LEN; i++) maxFmEntry = Math.max(maxFmEntry, Math.abs(fmEg[i]));
    let maxFm = 0;
    const fmOut = new Float64Array(2);
    const pCount = vRec.byteLength / RECORD;
    for (let p = 0; p < pCount; p++) {
      readPieces(vRec, p * RECORD, pieces);
      kpFmSum(pieces, { fmEg }, fmOut);
      maxFm = Math.max(maxFm, Math.abs(fmOut[1]));
    }
    console.log(`\nTable bounds on valid.pos: maxFmEntry=${maxFmEntry} maxFm=${maxFm}`);
  }

  if (fmOnly) {
    writeFileSync(`${outPrefix}.f32`, new Uint8Array(foldedTbl!.buffer, foldedTbl!.byteOffset, foldedTbl!.byteLength));
    console.log(`\nwrote ${outPrefix}.f32 (${foldedTbl!.length} floats, compatible with tools/psqt/write.ts)`);
    return;
  }

  const diffBaseValues: Record<string, number> | null = diffAgainstPath
    ? ((JSON.parse(readFileSync(diffAgainstPath, "utf8")) as { values?: Record<string, number> }).values ?? null)
    : null;
  if (diffAgainstPath && !diffBaseValues) {
    throw new Error(`--diff-against ${diffAgainstPath} has no values object`);
  }

  const diffs = spec.entries
    .map((e) => {
      const oldVal = diffBaseValues && diffBaseValues[e.name] !== undefined ? diffBaseValues[e.name] : e.current;
      const nextVal = termValues[e.name] ?? e.current;
      return {
        name: e.name,
        old: oldVal,
        next: nextVal,
        delta: nextVal - oldVal,
        touches: touches[e.pair],
      };
    })
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  const diffLabel = diffAgainstPath ? ` vs ${diffAgainstPath}` : "";
  console.log(`\nTop 20 largest params.ts deltas${diffLabel} (centipawns):`);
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

  printTermDiagnostics(evalKernel, spec, vRec, vMeta, baseEvals, fitEvals, termValues, unitsPerLogit, touches);

  const touchMap: Record<string, number> = {};
  for (const e of spec.entries) touchMap[e.name] = touches[e.pair];
  const record = {
    format: "ratchet-terms-fit-v1",
    jointTables,
    jointPpRel,
    ppRelOoOnly,
    ppRelZeroMean,
    jointShSt9,
    kbLayout: targetLayout.name,
    k,
    scoreK,
    egScoreK,
    blendScoreK,
    wdl,
    l2,
    l2PairMul,
    l2PpRelMul,
    l2ShSt9Mul,
    termsL2,
    superbatches,
    peakLr,
    phaseScoreK,
    warmStart,
    priorL2,
    phaseMask,
    mobZeroMean,
    pnpZeroMean,
    mobSmooth,
    liveComplexity: hasLiveEg,
    stats: metaInfo.stats,
    ...(fittedMatMg && fittedMatEg ? { matMg: fittedMatMg, matEg: fittedMatEg } : {}),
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
