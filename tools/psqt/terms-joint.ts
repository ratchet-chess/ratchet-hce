/**
 * WASM kernel wrapper, prior-weight builder, phase-freeze mask, hierarchical table folder, packed-bounds checker,
 * and dataset evaluator shared by tools/psqt/terms-fit.ts and tools/psqt/terms-check.ts.
 */
import { PP_OE_LEN, PP_OO_LEN, type PawnPairTables, expandPawnPairs, pawnPairSum } from "./kp-tables.ts";
import { PNP_LEN, type PnpTables, pnpSum } from "./pnp-tables.ts";
import { PP_OO_DIFF_OFF, PP_OE_DIFF_OFF, PP_REL_LEN, type PpRelTables, ppRelSum } from "./pprel-tables.ts";
import { SHST9_LEN, type ShSt9Tables, shSt9Sum } from "./shst9-tables.ts";
import { KP_FM_LEN, KP_FM_PAR_LEN, type T3aTables, kpFmSum } from "./t3a-tables.ts";
import { fitK } from "./loss.ts";
import {
  KB_LAYOUTS,
  type KbLayoutSpec,
  META,
  NO_SCORE,
  PHASE_MAX,
  RECORD,
  STRIDE,
  UNITS_PER_CP,
  blankPieces,
  compactEntryOff,
  compactLayout,
  kbBucketOf,
  mirrorOf,
  qStateOf,
  queenFlags,
  readPieces,
  scoreOf,
} from "./records.ts";
import { type EnginePsqTables, fitFormatOf } from "./tables.ts";
import type { TermsSpec } from "./terms-map.ts";
import * as ts from "./terms-slots.ts";

export interface ComplexityParams {
  pawns: number;
  flanks: number;
  endgame: number;
  offset: number;
}

/** [basePair, binCount, pieceType] for each mobility curve in engines/ratchet/params.ts */
export const MOB_BLOCKS: ReadonlyArray<readonly [pair: number, len: number, pieceType: number]> = [
  [ts.F_MOB_KNIGHT, 9, 1],
  [ts.F_MOB_BISHOP, 14, 2],
  [ts.F_MOB_ROOK, 15, 3],
  [ts.F_MOB_QUEEN, 28, 4],
];

/** [slotOffset, length] for each of the 15 PP_REL v2 pair-type blocks (0..8 = OO, 9..14 = OE) */
export const PPREL_BLOCKS: ReadonlyArray<readonly [off: number, len: number]> = [
  [0, 64],
  [64, 64],
  [128, 64],
  ...Array.from({ length: 6 }, (_, i) => [PP_OO_DIFF_OFF + i * 120, 120] as const),
  ...Array.from({ length: 6 }, (_, i) => [PP_OE_DIFF_OFF + i * 120, 120] as const),
];

/**
 * Projects each active PP_REL v2 pair-type block to exact zero mean over legal offsets so no material imbalance
 * or bishop-pair scalar leaks into PP_REL. Impossible same-square slots stay 0, and BB (block 1) zero-means
 * opposite-color (odd |dr|+|df|, 32 cells) and same-color (even |dr|+|df|, 31 cells) separately so BISHOP_PAIR
 * retains full ownership of the bishop-pair bonus.
 */
export function zeroMeanPpRel(w: Float32Array, phaseMask: number, ooOnly: boolean): void {
  const nBlocks = ooOnly ? 9 : 15;
  for (let ph = 0; ph < 2; ph++) {
    if ((phaseMask === 2 && ph === 0) || (phaseMask === 1 && ph === 1)) continue;
    for (let b = 0; b < nBlocks; b++) {
      const [off, len] = PPREL_BLOCKS[b];
      if (b === 1) {
        w[ts.J_PPREL_LEAF_OFF + off * 2 + ph] = 0;
        for (let parity = 0; parity < 2; parity++) {
          let sum = 0;
          let cnt = 0;
          for (let j = 1; j < 64; j++) {
            if ((((j >> 3) + (j & 7)) & 1) !== parity) continue;
            sum += w[ts.J_PPREL_LEAF_OFF + (off + j) * 2 + ph];
            cnt++;
          }
          const mean = sum / cnt;
          for (let j = 1; j < 64; j++) {
            if ((((j >> 3) + (j & 7)) & 1) !== parity) continue;
            w[ts.J_PPREL_LEAF_OFF + (off + j) * 2 + ph] -= mean;
          }
        }
        continue;
      }
      const skip = len === 64 ? 0 : 56;
      w[ts.J_PPREL_LEAF_OFF + (off + skip) * 2 + ph] = 0;
      let sum = 0;
      for (let j = 0; j < len; j++) {
        if (j === skip) continue;
        sum += w[ts.J_PPREL_LEAF_OFF + (off + j) * 2 + ph];
      }
      const mean = sum / (len - 1);
      for (let j = 0; j < len; j++) {
        if (j === skip) continue;
        w[ts.J_PPREL_LEAF_OFF + (off + j) * 2 + ph] -= mean;
      }
    }
  }
}

export interface CurrentTables {
  terms: Float32Array;
  psq: EnginePsqTables;
  pp: PawnPairTables;
  pnp: PnpTables;
  t3a: T3aTables;
  ppRel: PpRelTables;
  shSt9: ShSt9Tables;
}

export interface TermsKernel {
  w: Float32Array;
  grad: Float32Array;
  rec: Uint8Array;
  meta: Int16Array;
  egRaw: Int16Array;
  touch: Uint32Array;
  evalOut: Float32Array;
  stmAudit: Float64Array;
  featMg: Float32Array;
  featEg: Float32Array;
  featCur: Float32Array;
  extractFeatures(): void;
  auditStmBatch(count: number, unitsPerLogit: number): void;
  stepBatch(
    count: number,
    unitsPerLogit: number,
    scorePerCp: number | Float32Array,
    wdl: number,
    phaseMask: number,
    useEgRaw: boolean,
    comp: ComplexityParams,
    jointTables: boolean,
    fmOnly: boolean,
    train: boolean,
    zeroGrad: boolean,
    recordTouch: boolean,
    writeEval: boolean,
    jointPpRel?: boolean,
    ppRelOoOnly?: boolean,
    jointShSt9?: boolean,
  ): number;
}

// ---------------------------------------------------------------- kernel loader

/** instantiates build/terms-kernel.wasm and maps its linear-memory buffers into typed arrays */
export function loadTermsKernel(
  bytes: Uint8Array<ArrayBuffer>,
  weights: number,
  maxPositions: number,
  cur: CurrentTables,
  fitLayout: KbLayoutSpec = cur.psq.kbLayout,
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
    auditStmBatch(rec: number, meta: number, ev: number, count: number, unitsPerLogit: number, out: number): void;
    stepBatch(
      w: number,
      grad: number,
      weights: number,
      rec: number,
      meta: number,
      egRaw: number,
      count: number,
      unitsPerLogit: number,
      scoreKPtr: number,
      wdl: number,
      phaseMask: number,
      compPawns: number,
      compFlanks: number,
      compEndgame: number,
      compOffset: number,
      jointTables: boolean,
      jointPpRel: boolean,
      ppRelOoOnly: boolean,
      jointShSt9: boolean,
      fmOnly: boolean,
      curKbLayoutId: number,
      fitKbLayoutId: number,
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
      curPnpMg: number,
      curPnpEg: number,
      curFmEg: number,
      curPpRelMg: number,
      curPpRelEg: number,
      curShMg: number,
      curShEg: number,
      curStMg: number,
      curStEg: number,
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
  const egRawPtr = alloc(2 * maxPositions);
  const scoreKPtr = alloc(4 * (PHASE_MAX + 1));
  const touchPtr = alloc(4 * ts.TERM_PAIRS);
  const evalOutPtr = alloc(4 * maxPositions);
  const stmAuditPtr = alloc(8 * 4 * ts.TERM_PAIRS);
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
  const curPnpMgPtr = alloc(2 * cur.pnp.mg.length);
  const curPnpEgPtr = alloc(2 * cur.pnp.eg.length);
  const curFmEgPtr = alloc(2 * cur.t3a.fmEg.length);
  const curPpRelMgPtr = alloc(2 * cur.ppRel.mg.length);
  const curPpRelEgPtr = alloc(2 * cur.ppRel.eg.length);
  const curShMgPtr = alloc(2 * cur.shSt9.shieldMg.length);
  const curShEgPtr = alloc(2 * cur.shSt9.shieldEg.length);
  const curStMgPtr = alloc(2 * cur.shSt9.stormMg.length);
  const curStEgPtr = alloc(2 * cur.shSt9.stormEg.length);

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
  new Int16Array(buf, curPnpMgPtr, cur.pnp.mg.length).set(cur.pnp.mg);
  new Int16Array(buf, curPnpEgPtr, cur.pnp.eg.length).set(cur.pnp.eg);
  new Int16Array(buf, curFmEgPtr, cur.t3a.fmEg.length).set(cur.t3a.fmEg);
  new Int16Array(buf, curPpRelMgPtr, cur.ppRel.mg.length).set(cur.ppRel.mg);
  new Int16Array(buf, curPpRelEgPtr, cur.ppRel.eg.length).set(cur.ppRel.eg);
  new Int16Array(buf, curShMgPtr, cur.shSt9.shieldMg.length).set(cur.shSt9.shieldMg);
  new Int16Array(buf, curShEgPtr, cur.shSt9.shieldEg.length).set(cur.shSt9.shieldEg);
  new Int16Array(buf, curStMgPtr, cur.shSt9.stormMg.length).set(cur.shSt9.stormMg);
  new Int16Array(buf, curStEgPtr, cur.shSt9.stormEg.length).set(cur.shSt9.stormEg);

  const scoreKView = new Float32Array(buf, scoreKPtr, PHASE_MAX + 1);
  return {
    w: new Float32Array(buf, wPtr, weights),
    grad: new Float32Array(buf, gradPtr, weights),
    rec: new Uint8Array(buf, recPtr, RECORD * maxPositions),
    meta: new Int16Array(buf, metaPtr, META * maxPositions),
    egRaw: new Int16Array(buf, egRawPtr, maxPositions),
    touch: new Uint32Array(buf, touchPtr, ts.TERM_PAIRS),
    evalOut: new Float32Array(buf, evalOutPtr, maxPositions),
    stmAudit: new Float64Array(buf, stmAuditPtr, 4 * ts.TERM_PAIRS),
    featMg: new Float32Array(buf, featMgPtr, ts.TERM_PAIRS),
    featEg: new Float32Array(buf, featEgPtr, ts.TERM_PAIRS),
    featCur: new Float32Array(buf, featCurPtr, 2),
    extractFeatures: () => wasm.extractFeatures(recPtr, featMgPtr, featEgPtr, featCurPtr, curTPtr),
    auditStmBatch: (count, unitsPerLogit) =>
      wasm.auditStmBatch(recPtr, metaPtr, evalOutPtr, count, unitsPerLogit, stmAuditPtr),
    stepBatch: (
      count,
      unitsPerLogit,
      scorePerCp,
      wdl,
      phaseMask,
      useEgRaw,
      comp,
      jointTables,
      fmOnly,
      train,
      zeroGrad,
      recordTouch,
      writeEval,
      jointPpRel = false,
      ppRelOoOnly = false,
      jointShSt9 = false,
    ) => {
      if (typeof scorePerCp === "number") scoreKView.fill(scorePerCp);
      else scoreKView.set(scorePerCp);
      return wasm.stepBatch(
        wPtr,
        gradPtr,
        weights,
        recPtr,
        metaPtr,
        useEgRaw ? egRawPtr : 0,
        count,
        unitsPerLogit,
        scoreKPtr,
        wdl,
        phaseMask,
        comp.pawns,
        comp.flanks,
        comp.endgame,
        comp.offset,
        jointTables,
        jointPpRel,
        ppRelOoOnly,
        jointShSt9,
        fmOnly,
        cur.psq.kbLayout.id,
        fitLayout.id,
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
        curPnpMgPtr,
        curPnpEgPtr,
        curFmEgPtr,
        curPpRelMgPtr,
        curPpRelEgPtr,
        curShMgPtr,
        curShEgPtr,
        curStMgPtr,
        curStEgPtr,
        recordTouch ? touchPtr : 0,
        writeEval ? evalOutPtr : 0,
      );
    },
  };
}

// ---------------------------------------------------------------- prior & freeze helpers

/** fits per-phase (0..PHASE_MAX) search-score K on a validation split, falling back when count < minCount */
export function fitPhaseScoreK(
  records: Uint8Array,
  meta: Int16Array,
  fallbackK: number,
  minCount = 500,
): { ks: Float64Array<ArrayBuffer>; perCp: Float32Array<ArrayBuffer> } {
  const n = records.byteLength / RECORD;
  const scUnits = new Float64Array(n);
  const counts = new Int32Array(PHASE_MAX + 1);
  for (let i = 0; i < n; i++) {
    const s = scoreOf(records, i * RECORD);
    scUnits[i] = s === NO_SCORE ? 0 : s * UNITS_PER_CP;
    const fl = meta[i * META + 2];
    if (s !== NO_SCORE && ((fl >> 6) & 1) === 0 && meta[i * META + 3] >= 0) counts[fl & 31]++;
  }
  const ks = new Float64Array(PHASE_MAX + 1);
  const perCp = new Float32Array(PHASE_MAX + 1);
  for (let ph = 0; ph <= PHASE_MAX; ph++) {
    const kVal =
      counts[ph] >= minCount
        ? fitK(
            scUnits,
            meta,
            (i) =>
              (meta[i * META + 2] & 31) === ph &&
              scoreOf(records, i * RECORD) !== NO_SCORE &&
              ((meta[i * META + 2] >> 6) & 1) === 0,
          )
        : fallbackK;
    ks[ph] = kVal;
    perCp[ph] = (kVal * Math.LN10) / 400;
  }
  return { ks, perCp };
}

/** reads COMPLEXITY_* constants from the loaded Texel map */
export function readComplexityParams(spec: TermsSpec): ComplexityParams {
  const byName = new Map(spec.map.elements.map((e) => [e.name, e.default]));
  const get = (name: string) => {
    const v = byName.get(name);
    if (v === undefined) throw new Error(`terms-fit: missing ${name} in ratchet.json`);
    return v;
  };
  return {
    pawns: get("COMPLEXITY_PAWNS"),
    flanks: get("COMPLEXITY_FLANKS"),
    endgame: get("COMPLEXITY_ENDGAME"),
    offset: get("COMPLEXITY_OFFSET"),
  };
}

/** reads MAT_MG[1..5] and MAT_EG[1..5] from the loaded Texel map */
export function readMatParams(spec: TermsSpec): { mg: number[]; eg: number[] } {
  const byName = new Map(spec.map.elements.map((e) => [e.name, e.default]));
  const mg: number[] = [];
  const eg: number[] = [];
  for (let i = 1; i <= 5; i++) {
    const mv = byName.get(`MAT_MG[${i}]`);
    const ev = byName.get(`MAT_EG[${i}]`);
    if (mv === undefined || ev === undefined) throw new Error(`terms-fit: missing MAT_[${i}] in ratchet.json`);
    mg.push(mv);
    eg.push(ev);
  }
  return { mg, eg };
}

/**
 * Builds the exact prior weight vector matching current engine terms and (when jointTables) all four tables.
 * Parent weights stay 0 so prior-centered L2 shrinks shared hierarchical deltas toward 0 and leaves toward current
 * engine values. When `mobZeroMean` or `pnpZeroMean` is true, active-phase means shift cleanly with zero eval change.
 */
export function buildPriorWeights(
  spec: TermsSpec,
  psq: EnginePsqTables,
  pp: PawnPairTables,
  pnp: PnpTables,
  t3a: T3aTables,
  unitsPerLogit: number,
  weightsCount: number,
  jointTables: boolean,
  fmOnly: boolean,
  mobZeroMean: boolean,
  pnpZeroMean: boolean,
  phaseMask: number,
  targetLayout: KbLayoutSpec = psq.kbLayout,
  ppRel?: PpRelTables,
  jointPpRel = false,
  shSt9?: ShSt9Tables,
  jointShSt9 = false,
): Float32Array {
  const w = new Float32Array(weightsCount);
  const inv = 1 / unitsPerLogit;
  if (fmOnly) {
    for (let i = 0; i < KP_FM_LEN; i++) w[KP_FM_PAR_LEN + i] = t3a.fmEg[i] * inv;
    return w;
  }
  for (const e of spec.entries) w[e.slot] = e.current * inv;
  if (!jointTables) return w;

  const curLayout = psq.kbLayout;
  const curCompact = compactLayout(2, curLayout);
  const tgtCompact = compactLayout(2, targetLayout);
  const srcBucketOf = (qs: number, bk: number): number => {
    const maxR = ((qs === 0 ? curLayout.q0Buckets : curLayout.q1Buckets) >> 2) - 1;
    const r = bk >> 2;
    return ((r > maxR ? maxR : r) << 2) | (bk & 3);
  };
  for (let qs = 0; qs < 2; qs++) {
    const stOff = curCompact.stateOff[qs];
    const bStride = curCompact.bucketStride[qs];
    const nBk = tgtCompact.buckets[qs];
    for (let bk = 0; bk < nBk; bk++) {
      const lfW = ts.J_LEAF_OFF + (qs * 32 + bk) * ts.J_BUCKET;
      const srcBase = stOff + srcBucketOf(qs, bk) * bStride;
      for (let cls = 0; cls < 10; cls++) {
        for (let sq = 0; sq < 64; sq++) {
          const off = compactEntryOff(tgtCompact, qs, cls, sq);
          if (off < 0) continue;
          const entry = cls * 64 + sq;
          w[lfW + entry] = psq.mg[srcBase + off] * inv;
          w[lfW + STRIDE + entry] = psq.eg[srcBase + off] * inv;
        }
      }
    }
  }
  if (psq.kingMg && psq.kingEg) {
    for (let qs = 0; qs < 2; qs++) {
      for (let s = 0; s < 64; s++) {
        w[ts.J_KING_STATE_OFF + qs * 128 + s] = psq.kingMg[qs * 64 + s] * inv;
        w[ts.J_KING_STATE_OFF + qs * 128 + 64 + s] = psq.kingEg[qs * 64 + s] * inv;
      }
    }
  }
  for (let i = 0; i < 48 * 48; i++) {
    w[ts.J_PP_LEAF_OFF + i * 2] = pp.ooMg[i] * inv;
    w[ts.J_PP_LEAF_OFF + i * 2 + 1] = pp.ooEg[i] * inv;
  }
  for (let i = 0; i < PP_OE_LEN; i++) {
    w[ts.J_PP_LEAF_OFF + (2304 + i) * 2] = pp.oeMg[i] * inv;
    w[ts.J_PP_LEAF_OFF + (2304 + i) * 2 + 1] = pp.oeEg[i] * inv;
  }
  for (let i = 0; i < PNP_LEN; i++) {
    w[ts.J_PNP_LEAF_OFF + i * 2] = pnp.mg[i] * inv;
    w[ts.J_PNP_LEAF_OFF + i * 2 + 1] = pnp.eg[i] * inv;
  }
  for (let i = 0; i < KP_FM_LEN; i++) w[ts.J_FM_LEAF_OFF + i] = t3a.fmEg[i] * inv;
  if (jointPpRel && ppRel) {
    for (let i = 0; i < PP_REL_LEN; i++) {
      w[ts.J_PPREL_LEAF_OFF + i * 2] = ppRel.mg[i] * inv;
      w[ts.J_PPREL_LEAF_OFF + i * 2 + 1] = ppRel.eg[i] * inv;
    }
  }
  if (jointShSt9 && shSt9) {
    for (let i = 0; i < SHST9_LEN; i++) {
      w[ts.J_SHST9_LEAF_OFF + i * 2] = shSt9.shieldMg[i] * inv;
      w[ts.J_SHST9_LEAF_OFF + i * 2 + 1] = shSt9.shieldEg[i] * inv;
      w[ts.J_SHST9_LEAF_OFF + 2048 + i * 2] = shSt9.stormMg[i] * inv;
      w[ts.J_SHST9_LEAF_OFF + 2048 + i * 2 + 1] = shSt9.stormEg[i] * inv;
    }
  }

  if (mobZeroMean) {
    for (let ph = 0; ph < 2; ph++) {
      if ((phaseMask === 2 && ph === 0) || (phaseMask === 1 && ph === 1)) continue;
      for (const [basePair, len, pieceType] of MOB_BLOCKS) {
        let sum = 0;
        for (let k = 0; k < len; k++) sum += w[(basePair + k) * 2 + ph];
        const mean = sum / len;
        for (let k = 0; k < len; k++) w[(basePair + k) * 2 + ph] -= mean;
        const half = 0.5 * mean;
        const phOff = ph * STRIDE;
        for (let qs = 0; qs < 2; qs++) {
          const nBk = tgtCompact.buckets[qs];
          for (let bk = 0; bk < nBk; bk++) {
            const lfW = ts.J_LEAF_OFF + (qs * 32 + bk) * ts.J_BUCKET + phOff;
            for (let sq = 0; sq < 64; sq++) {
              if (compactEntryOff(tgtCompact, qs, pieceType, sq) >= 0) w[lfW + pieceType * 64 + sq] += half;
              if (compactEntryOff(tgtCompact, qs, 5 + pieceType, sq) >= 0) w[lfW + (5 + pieceType) * 64 + sq] -= half;
            }
          }
        }
      }
    }
  }
  if (pnpZeroMean) {
    for (let ph = 0; ph < 2; ph++) {
      if ((phaseMask === 2 && ph === 0) || (phaseMask === 1 && ph === 1)) continue;
      const phOff = ph * STRIDE;
      for (let t = 0; t < 4; t++) {
        const pieceType = t + 1;
        for (let pIsEne = 0; pIsEne < 2; pIsEne++) {
          const base = (t * 2 + pIsEne) * 1536;
          let sum = 0;
          for (let i = 0; i < 1536; i++) sum += w[ts.J_PNP_LEAF_OFF + (base + i) * 2 + ph];
          const mean = sum / 1536;
          for (let i = 0; i < 1536; i++) w[ts.J_PNP_LEAF_OFF + (base + i) * 2 + ph] -= mean;
          const parSlot = ((pIsEne === 0 ? ts.F_PIECE_OWN_PAWN : ts.F_PIECE_ENE_PAWN) + t) * 2 + ph;
          w[parSlot] += mean;
          const half4 = 2.0 * mean;
          for (let qs = 0; qs < 2; qs++) {
            const nBk = tgtCompact.buckets[qs];
            for (let bk = 0; bk < nBk; bk++) {
              const lfW = ts.J_LEAF_OFF + (qs * 32 + bk) * ts.J_BUCKET + phOff;
              for (let sq = 0; sq < 64; sq++) {
                if (compactEntryOff(tgtCompact, qs, pieceType, sq) >= 0) w[lfW + pieceType * 64 + sq] += half4;
                if (compactEntryOff(tgtCompact, qs, 5 + pieceType, sq) >= 0) {
                  w[lfW + (5 + pieceType) * 64 + sq] -= half4;
                }
              }
            }
          }
        }
      }
    }
  }
  return w;
}

/** per-weight freeze mask for phase-locked training and zero-mean mobility parent clamping */
export function buildFrozenMask(
  weightsCount: number,
  phaseMask: number,
  mobZeroMean: boolean,
  fmOnly = false,
  jointPpRel = false,
  ppRelOoOnly = false,
  shSt9MgOnly = false,
  shSt9ZeroEmpty = false,
): Uint8Array {
  const frozen = new Uint8Array(weightsCount);
  if (fmOnly) {
    if (phaseMask === 1) frozen.fill(1);
    return frozen;
  }
  if (phaseMask !== 0) {
    const targetPhase = phaseMask === 1 ? 1 : 0; // 1: mg-only freezes EG (1); 2: eg-only freezes MG (0)
    for (let i = 0; i < weightsCount; i++) {
      let ph: number;
      if (i < ts.TERM_WEIGHTS) {
        ph = i & 1;
      } else if (i < ts.J_KING_BASE_OFF) {
        ph = (i - ts.J_FLAT_OFF) % ts.J_BUCKET >= STRIDE ? 1 : 0;
      } else if (i < ts.J_KING_STATE_OFF) {
        ph = i - ts.J_KING_BASE_OFF >= 64 ? 1 : 0;
      } else if (i < ts.J_PP_PAR_OFF) {
        ph = ((i - ts.J_KING_STATE_OFF) & 127) >= 64 ? 1 : 0;
      } else if (i < ts.J_FM_PAR_OFF) {
        ph = (i - ts.J_PP_PAR_OFF) & 1;
      } else if (i < ts.J_PPREL_LEAF_OFF) {
        ph = 1; // KP_FM_EG is endgame-only
      } else if (i < ts.J_SHST9_PAR_OFF) {
        ph = (i - ts.J_PPREL_LEAF_OFF) & 1;
      } else {
        ph = (i - ts.J_SHST9_PAR_OFF) & 1;
      }
      if (ph === targetPhase) frozen[i] = 1;
    }
  }
  if (mobZeroMean) {
    for (let i = ts.T_MOB_PAR_OFF; i < ts.TERM_WEIGHTS; i++) frozen[i] = 1;
  }
  if (jointPpRel && ppRelOoOnly) {
    const end = Math.min(weightsCount, ts.JOINT_PPREL_WEIGHTS);
    for (let i = ts.J_PPREL_LEAF_OFF + PP_OE_DIFF_OFF * 2; i < end; i++) frozen[i] = 1;
  }
  if (shSt9MgOnly && weightsCount > ts.J_SHST9_PAR_OFF) {
    for (let i = ts.J_SHST9_PAR_OFF + 1; i < weightsCount; i += 2) frozen[i] = 1;
  }
  if (shSt9ZeroEmpty && weightsCount > ts.J_SHST9_PAR_OFF) {
    for (const off of [
      ts.J_SHST9_PAR_OFF,
      ts.J_SHST9_PAR_OFF + 1024,
      ts.J_SHST9_LEAF_OFF,
      ts.J_SHST9_LEAF_OFF + 1024,
      ts.J_SHST9_LEAF_OFF + 2048,
      ts.J_SHST9_LEAF_OFF + 3072,
    ]) {
      frozen[off] = 1;
      frozen[off + 1] = 1;
    }
  }
  return frozen;
}

// ---------------------------------------------------------------- folding, packing & evaluation

/**
 * Folds joint PSQT (zero-meaned per piece class into MAT_MG/MAT_EG deltas), pawnpair-kmir, pnp-pmir, and KP_FM_EG
 * weights into write.ts .f32 layout.
 */
export function foldJointTables(
  w: Float32Array,
  unitsPerLogit: number,
  phaseMask = 0,
  targetLayout: KbLayoutSpec = KB_LAYOUTS.full64,
  jointPpRel = false,
  jointShSt9 = false,
): Float32Array {
  const fmt = fitFormatOf(2, true, true, true, true, targetLayout, jointPpRel, jointShSt9);
  const compact = compactLayout(2, targetLayout);
  const out = new Float32Array(fmt.totalFloats);
  const frozenPh = phaseMask === 1 ? 1 : phaseMask === 2 ? 0 : -1;
  for (let qs = 0; qs < 2; qs++) {
    const stOff = compact.stateOff[qs];
    const bStride = compact.bucketStride[qs];
    const stW = ts.J_STATE_OFF + qs * ts.J_BUCKET;
    const nBk = compact.buckets[qs];
    for (let bk = 0; bk < nBk; bk++) {
      const kbW = ts.J_KB_OFF + bk * ts.J_BUCKET;
      const lfW = ts.J_LEAF_OFF + (qs * 32 + bk) * ts.J_BUCKET;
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
    if (ph === frozenPh) continue;
    const phBase = ph * fmt.psqEntries;
    const clsMean = new Float64Array(10);
    for (let cls = 0; cls < 10; cls++) {
      let sum = 0;
      let cnt = 0;
      for (let qs = 0; qs < 2; qs++) {
        const stOff = compact.stateOff[qs];
        const bStride = compact.bucketStride[qs];
        const nBk = compact.buckets[qs];
        for (let bk = 0; bk < nBk; bk++) {
          const dstBase = stOff + bk * bStride;
          for (let sq = 0; sq < 64; sq++) {
            const off = compactEntryOff(compact, qs, cls, sq);
            if (off < 0) continue;
            sum += out[phBase + dstBase + off];
            cnt++;
          }
        }
      }
      const mean = cnt > 0 ? sum / cnt : 0;
      clsMean[cls] = mean;
      for (let qs = 0; qs < 2; qs++) {
        const stOff = compact.stateOff[qs];
        const bStride = compact.bucketStride[qs];
        const nBk = compact.buckets[qs];
        for (let bk = 0; bk < nBk; bk++) {
          const dstBase = stOff + bk * bStride;
          for (let sq = 0; sq < 64; sq++) {
            const off = compactEntryOff(compact, qs, cls, sq);
            if (off < 0) continue;
            out[phBase + dstBase + off] -= mean;
          }
        }
      }
    }
    for (let t = 0; t < 5; t++) out[fmt.matOff + ph * 5 + t] = clsMean[t] - clsMean[5 + t];
  }
  for (let ph = 0; ph < 2; ph++) {
    for (let s = 0; s < 64; s++) {
      const base = w[ts.J_KING_BASE_OFF + ph * 64 + s];
      const v0 = base + w[ts.J_KING_STATE_OFF + ph * 64 + s];
      const v1 = base + w[ts.J_KING_STATE_OFF + 128 + ph * 64 + s];
      const mean = ph === frozenPh ? 0 : 0.5 * (v0 + v1);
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
  const pnpMgOff = fmt.pnpOff;
  const pnpEgOff = pnpMgOff + PNP_LEN;
  for (let i = 0; i < PNP_LEN; i++) {
    out[pnpMgOff + i] = w[ts.J_PNP_LEAF_OFF + i * 2] * unitsPerLogit;
    out[pnpEgOff + i] = w[ts.J_PNP_LEAF_OFF + i * 2 + 1] * unitsPerLogit;
  }
  for (let g = 0; g < 4; g++) {
    for (let kf = 0; kf < 4; kf++) {
      const lBase = ((g << 2) | kf) << 8;
      const pBase = g << 8;
      for (let m = 0; m < 256; m++) {
        out[fmt.t3aOff + lBase + m] =
          (w[ts.J_FM_PAR_OFF + pBase + m] + w[ts.J_FM_LEAF_OFF + lBase + m]) * unitsPerLogit;
      }
    }
  }
  if (jointPpRel) {
    const o0 = fmt.ppRelOff;
    const o1 = o0 + PP_REL_LEN;
    for (let i = 0; i < PP_REL_LEN; i++) {
      out[o0 + i] = w[ts.J_PPREL_LEAF_OFF + i * 2] * unitsPerLogit;
      out[o1 + i] = w[ts.J_PPREL_LEAF_OFF + i * 2 + 1] * unitsPerLogit;
    }
  }
  if (jointShSt9) {
    const o0 = fmt.shSt9Off;
    const o1 = o0 + SHST9_LEN;
    const o2 = o1 + SHST9_LEN;
    const o3 = o2 + SHST9_LEN;
    for (let flank = 0; flank < 2; flank++) {
      const fOff = flank << 9;
      for (let m = 0; m < 512; m++) {
        const idx = fOff | m;
        out[o0 + idx] = (w[ts.J_SHST9_PAR_OFF + m * 2] + w[ts.J_SHST9_LEAF_OFF + idx * 2]) * unitsPerLogit;
        out[o1 + idx] = (w[ts.J_SHST9_PAR_OFF + m * 2 + 1] + w[ts.J_SHST9_LEAF_OFF + idx * 2 + 1]) * unitsPerLogit;
        out[o2 + idx] =
          (w[ts.J_SHST9_PAR_OFF + 1024 + m * 2] + w[ts.J_SHST9_LEAF_OFF + 2048 + idx * 2]) * unitsPerLogit;
        out[o3 + idx] =
          (w[ts.J_SHST9_PAR_OFF + 1024 + m * 2 + 1] + w[ts.J_SHST9_LEAF_OFF + 2048 + idx * 2 + 1]) * unitsPerLogit;
      }
    }
  }
  return out;
}

/** folds additive KP_FM_EG parent + leaf weights into a 4,096-float write.ts .f32 layout */
export function foldFmOnly(w: Float32Array, unitsPerLogit: number): Float32Array {
  const out = new Float32Array(KP_FM_LEN);
  for (let g = 0; g < 4; g++) {
    for (let kf = 0; kf < 4; kf++) {
      const lBase = ((g << 2) | kf) << 8;
      const pBase = g << 8;
      for (let m = 0; m < 256; m++) {
        out[lBase + m] = (w[pBase + m] + w[KP_FM_PAR_LEN + lBase + m]) * unitsPerLogit;
      }
    }
  }
  return out;
}

/** evaluates every position in (records, meta) using kernel weights `w`, returning float64 engine-unit evals */
export function evaluateDataset(
  kernel: TermsKernel,
  w: Float32Array,
  records: Uint8Array,
  meta: Int16Array,
  egRaw: Int16Array | null,
  unitsPerLogit: number,
  comp: ComplexityParams,
  jointTables: boolean,
  fmOnly = false,
  jointPpRel = false,
  ppRelOoOnly = false,
  jointShSt9 = false,
): Float64Array {
  const count = records.byteLength / RECORD;
  const out = new Float64Array(count);
  const chunk = kernel.evalOut.length;
  const useEgRaw = egRaw !== null;
  kernel.w.set(w);
  for (let at = 0; at < count; at += chunk) {
    const n = Math.min(chunk, count - at);
    kernel.rec.set(records.subarray(at * RECORD, (at + n) * RECORD), 0);
    kernel.meta.set(meta.subarray(at * META, (at + n) * META), 0);
    if (useEgRaw) kernel.egRaw.set(egRaw.subarray(at, at + n), 0);
    kernel.stepBatch(
      n,
      unitsPerLogit,
      0,
      1.0,
      0,
      useEgRaw,
      comp,
      jointTables,
      fmOnly,
      false,
      false,
      false,
      true,
      jointPpRel,
      ppRelOoOnly,
      jointShSt9,
    );
    for (let i = 0; i < n; i++) out[at + i] = kernel.evalOut[i];
  }
  return out;
}

export interface StmAuditRow {
  pair: number;
  name: string;
  alignedW: number;
  antiW: number;
  totalW: number;
  pAligned: number;
  resAligned: number;
  resAnti: number;
  resGap: number;
}

/** runs a single validation-set pass collecting per-pair STM skew and owner-oriented residual asymmetry */
export function auditStmDataset(
  kernel: TermsKernel,
  spec: TermsSpec,
  records: Uint8Array,
  meta: Int16Array,
  evals: Float64Array,
  unitsPerLogit: number,
): StmAuditRow[] {
  const count = records.byteLength / RECORD;
  const chunk = kernel.evalOut.length;
  kernel.stmAudit.fill(0);
  for (let at = 0; at < count; at += chunk) {
    const n = Math.min(chunk, count - at);
    kernel.rec.set(records.subarray(at * RECORD, (at + n) * RECORD), 0);
    kernel.meta.set(meta.subarray(at * META, (at + n) * META), 0);
    for (let i = 0; i < n; i++) kernel.evalOut[i] = evals[at + i];
    kernel.auditStmBatch(n, unitsPerLogit);
  }
  const pairName = new Map<number, string>();
  for (const e of spec.entries) {
    if (!pairName.has(e.pair)) {
      pairName.set(e.pair, e.name.replace(/_(MG|EG)(?=\[|$)/, ""));
    }
  }
  const rows: StmAuditRow[] = [];
  const raw = kernel.stmAudit;
  for (let p = 0; p < ts.TERM_PAIRS; p++) {
    const alignedW = raw[p * 4];
    const antiW = raw[p * 4 + 1];
    const totalW = alignedW + antiW;
    if (totalW === 0) continue;
    const resAligned = alignedW > 0 ? raw[p * 4 + 2] / alignedW : 0;
    const resAnti = antiW > 0 ? raw[p * 4 + 3] / antiW : 0;
    rows.push({
      pair: p,
      name: pairName.get(p) ?? `pair_${p}`,
      alignedW,
      antiW,
      totalW,
      pAligned: alignedW / totalW,
      resAligned,
      resAnti,
      resGap: resAligned - resAnti,
    });
  }
  return rows;
}

/** checks packed i16 table bounds across `records` for folded joint tables */
export function measureTableBounds(
  foldedTbl: Float32Array,
  records: Uint8Array,
  targetLayout: KbLayoutSpec = KB_LAYOUTS.full64,
  jointPpRel = false,
  jointShSt9 = false,
) {
  const fmt = fitFormatOf(2, true, true, true, true, targetLayout, jointPpRel, jointShSt9);
  const compact = compactLayout(2, targetLayout);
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
  const pnpTables: PnpTables = {
    mg: Int16Array.from(foldedTbl.subarray(fmt.pnpOff, fmt.pnpOff + PNP_LEN), clamp),
    eg: Int16Array.from(foldedTbl.subarray(fmt.pnpOff + PNP_LEN, fmt.pnpOff + 2 * PNP_LEN), clamp),
  };
  const t3aTables: T3aTables = {
    fmEg: Int16Array.from(foldedTbl.subarray(fmt.t3aOff, fmt.t3aOff + KP_FM_LEN), clamp),
  };
  const ppRelTables: PpRelTables | null = jointPpRel
    ? {
        mg: Int16Array.from(foldedTbl.subarray(fmt.ppRelOff, fmt.ppRelOff + PP_REL_LEN), clamp),
        eg: Int16Array.from(foldedTbl.subarray(fmt.ppRelOff + PP_REL_LEN, fmt.ppRelOff + 2 * PP_REL_LEN), clamp),
      }
    : null;
  const shSt9Tables: ShSt9Tables | null = jointShSt9
    ? {
        shieldMg: Int16Array.from(foldedTbl.subarray(fmt.shSt9Off, fmt.shSt9Off + SHST9_LEN), clamp),
        shieldEg: Int16Array.from(foldedTbl.subarray(fmt.shSt9Off + SHST9_LEN, fmt.shSt9Off + 2 * SHST9_LEN), clamp),
        stormMg: Int16Array.from(foldedTbl.subarray(fmt.shSt9Off + 2 * SHST9_LEN, fmt.shSt9Off + 3 * SHST9_LEN), clamp),
        stormEg: Int16Array.from(foldedTbl.subarray(fmt.shSt9Off + 3 * SHST9_LEN, fmt.shSt9Off + 4 * SHST9_LEN), clamp),
      }
    : null;
  let maxEntry = 0;
  for (let i = 0; i < mg.length; i++) maxEntry = Math.max(maxEntry, Math.abs(mg[i]), Math.abs(eg[i]));
  let maxPnpEntry = 0;
  for (let i = 0; i < pnpTables.mg.length; i++) {
    maxPnpEntry = Math.max(maxPnpEntry, Math.abs(pnpTables.mg[i]), Math.abs(pnpTables.eg[i]));
  }
  let maxFmEntry = 0;
  for (let i = 0; i < KP_FM_LEN; i++) maxFmEntry = Math.max(maxFmEntry, Math.abs(t3aTables.fmEg[i]));
  let maxPpRelEntry = 0;
  if (ppRelTables) {
    for (let i = 0; i < PP_REL_LEN; i++) {
      maxPpRelEntry = Math.max(maxPpRelEntry, Math.abs(ppRelTables.mg[i]), Math.abs(ppRelTables.eg[i]));
    }
  }
  let maxShSt9Entry = 0;
  if (shSt9Tables) {
    for (let i = 0; i < SHST9_LEN; i++) {
      maxShSt9Entry = Math.max(
        maxShSt9Entry,
        Math.abs(shSt9Tables.shieldMg[i]),
        Math.abs(shSt9Tables.shieldEg[i]),
        Math.abs(shSt9Tables.stormMg[i]),
        Math.abs(shSt9Tables.stormEg[i]),
      );
    }
  }
  let maxKingState = 0;
  for (let i = 0; i < kingMg.length; i++) {
    maxKingState = Math.max(maxKingState, Math.abs(kingMg[i]), Math.abs(kingEg[i]));
  }
  let maxView = 0;
  let maxKp = 0;
  let maxPnp = 0;
  let maxFm = 0;
  let maxPpRel = 0;
  let maxShSt9 = 0;
  const pieces = blankPieces();
  const ppOut = new Float64Array(2);
  const pnpOut = new Float64Array(2);
  const fmOut = new Float64Array(2);
  const ppRelOut = new Float64Array(2);
  const shSt9Out = new Float64Array(2);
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
      const base = compact.stateOff[qs] + kbBucketOf(targetLayout, qs, king) * compact.bucketStride[qs];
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
    pnpSum(pieces, pnpTables, pnpOut);
    maxPnp = Math.max(maxPnp, Math.abs(pnpOut[0]), Math.abs(pnpOut[1]));
    kpFmSum(pieces, t3aTables, fmOut);
    maxFm = Math.max(maxFm, Math.abs(fmOut[1]));
    if (ppRelTables) {
      ppRelSum(pieces, ppRelTables, ppRelOut);
      maxPpRel = Math.max(maxPpRel, Math.abs(ppRelOut[0]), Math.abs(ppRelOut[1]));
    }
    if (shSt9Tables) {
      shSt9Sum(pieces, shSt9Tables, shSt9Out);
      maxShSt9 = Math.max(maxShSt9, Math.abs(shSt9Out[0]), Math.abs(shSt9Out[1]));
    }
  }
  const matMgDelta = Array.from({ length: 5 }, (_, t) => Math.round(foldedTbl[fmt.matOff + t]));
  const matEgDelta = Array.from({ length: 5 }, (_, t) => Math.round(foldedTbl[fmt.matOff + 5 + t]));
  return {
    maxEntry,
    maxKingState,
    maxView,
    maxKp,
    maxPnpEntry,
    maxPnp,
    maxFmEntry,
    maxFm,
    maxPpRelEntry,
    maxPpRel,
    maxShSt9Entry,
    maxShSt9,
    matMgDelta,
    matEgDelta,
  };
}

/** packs folded integer-rounded weights back into a flat kernel weight vector for exact rounded-eval checking */
export function packFoldedFlat(
  foldedTerms: Float32Array,
  foldedTbl: Float32Array | null,
  unitsPerLogit: number,
  weights: number,
  targetLayout: KbLayoutSpec = KB_LAYOUTS.full64,
  jointPpRel = false,
  jointShSt9 = false,
): Float32Array {
  const w = new Float32Array(weights);
  const inv = 1 / unitsPerLogit;
  for (let i = 0; i < ts.TERM_PAIRS * 2; i++) w[i] = Math.round(foldedTerms[i]) * inv;
  if (!foldedTbl) return w;
  const fmt = fitFormatOf(2, true, true, true, true, targetLayout, jointPpRel, jointShSt9);
  const compact = compactLayout(2, targetLayout);
  const clamp = (x: number) => Math.max(-32767, Math.min(32767, Math.round(x)));
  for (let qs = 0; qs < 2; qs++) {
    const stOff = compact.stateOff[qs];
    const bStride = compact.bucketStride[qs];
    const nBk = compact.buckets[qs];
    for (let bk = 0; bk < nBk; bk++) {
      const lfW = ts.J_LEAF_OFF + (qs * 32 + bk) * ts.J_BUCKET;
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
  for (let ph = 0; ph < 2; ph++) {
    const phOff = ts.J_FLAT_OFF + ph * STRIDE;
    for (let t = 0; t < 5; t++) {
      const dm = Math.round(foldedTbl[fmt.matOff + ph * 5 + t]) * inv;
      for (let sq = 0; sq < 64; sq++) w[phOff + t * 64 + sq] = dm;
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
  for (let i = 0; i < PNP_LEN; i++) {
    w[ts.J_PNP_LEAF_OFF + i * 2] = clamp(foldedTbl[fmt.pnpOff + i]) * inv;
    w[ts.J_PNP_LEAF_OFF + i * 2 + 1] = clamp(foldedTbl[fmt.pnpOff + PNP_LEN + i]) * inv;
  }
  for (let i = 0; i < KP_FM_LEN; i++) w[ts.J_FM_LEAF_OFF + i] = clamp(foldedTbl[fmt.t3aOff + i]) * inv;
  if (jointPpRel) {
    for (let i = 0; i < PP_REL_LEN; i++) {
      w[ts.J_PPREL_LEAF_OFF + i * 2] = clamp(foldedTbl[fmt.ppRelOff + i]) * inv;
      w[ts.J_PPREL_LEAF_OFF + i * 2 + 1] = clamp(foldedTbl[fmt.ppRelOff + PP_REL_LEN + i]) * inv;
    }
  }
  if (jointShSt9) {
    const o0 = fmt.shSt9Off;
    const o1 = o0 + SHST9_LEN;
    const o2 = o1 + SHST9_LEN;
    const o3 = o2 + SHST9_LEN;
    for (let i = 0; i < SHST9_LEN; i++) {
      w[ts.J_SHST9_LEAF_OFF + i * 2] = clamp(foldedTbl[o0 + i]) * inv;
      w[ts.J_SHST9_LEAF_OFF + i * 2 + 1] = clamp(foldedTbl[o1 + i]) * inv;
      w[ts.J_SHST9_LEAF_OFF + 2048 + i * 2] = clamp(foldedTbl[o2 + i]) * inv;
      w[ts.J_SHST9_LEAF_OFF + 2048 + i * 2 + 1] = clamp(foldedTbl[o3 + i]) * inv;
    }
  }
  return w;
}
