/**
 * Verification harness (`--check`) for tools/psqt/terms-fit.ts: checks exact E_SUB feature parity against
 * evaluateScratch(), per-parameter buildTuning parity, finite-difference gradients for terms-only and joint-table
 * modes, hierarchical weight fold parity, and color-swap antisymmetry.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as slots from "../../engines/ratchet/stats-slots.ts";
import { Engine } from "../../host/wasm.ts";
import { buildTuning } from "../texel/write.ts";
import { PP_OE_LEN, PP_OO_LEN, type PawnPairTables, pawnPairSum } from "./kp-tables.ts";
import { PNP_LEN, type PnpTables } from "./pnp-tables.ts";
import { PP_REL_LEN, type PpRelTables } from "./pprel-tables.ts";
import { KP_FM_LEN, type T3aTables, kpFmSum } from "./t3a-tables.ts";
import {
  BUCKETS,
  META,
  PHASE_MAX,
  RECORD,
  STRIDE,
  UNITS_PER_CP,
  blankMeta,
  blankPieces,
  boardOf,
  compactEntryOff,
  compactLayout,
  readMeta,
  readPieces,
} from "./records.ts";
import { type EnginePsqTables, fitFormatOf } from "./tables.ts";
import type { CurrentTables, TermsKernel } from "./terms-fit.ts";
import type { TermsSpec } from "./terms-map.ts";
import * as ts from "./terms-slots.ts";

const root = join(import.meta.dirname, "../..");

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

export interface TermsCheckDeps {
  loadTermsKernel: (
    bytes: Uint8Array<ArrayBuffer>,
    weights: number,
    maxPositions: number,
    cur: CurrentTables,
  ) => TermsKernel;
  foldJointTables: (w: Float32Array, unitsPerLogit: number) => Float32Array;
}

export async function runTermsCheck(
  deps: TermsCheckDeps,
  kernelBytes: Uint8Array<ArrayBuffer>,
  spec: TermsSpec,
  psq: EnginePsqTables,
  pp: PawnPairTables,
  pnp: PnpTables,
  pprel: PpRelTables,
  t3a: T3aTables,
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
  const kernel = deps.loadTermsKernel(kernelBytes, ts.JOINT_WEIGHTS, N, {
    terms: spec.currentVec,
    psq,
    pp,
    pnp,
    pprel,
    t3a,
  });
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
    const fmOut = new Float64Array(2);
    pawnPairSum(pieces, pp, ppOut);
    kpFmSum(pieces, t3a, fmOut);
    const flankMg = featMg[ts.F_FLANK_ATTACK] * spec.currentVec[ts.F_FLANK_ATTACK * 2];
    const flankEg = featEg[ts.F_FLANK_ATTACK] * spec.currentVec[ts.F_FLANK_ATTACK * 2 + 1];
    if (sKs[0] === flankMg && sKs[1] === flankEg) {
      const engineMg =
        sPawns[0] - ppOut[0] + sShelter[0] + sPassers[0] + sMob[0] + sPieces[0] + sSpace[0] + sThreats[0] + flankMg;
      const engineEg =
        sPawns[1] -
        ppOut[1] -
        fmOut[1] +
        sShelter[1] +
        sPassers[1] +
        sMob[1] +
        sPieces[1] +
        sSpace[1] +
        sThreats[1] +
        flankEg;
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
    kernel.stepBatch(gN, unitsPerLogit, scorePerCp, 0.5, joint, false, true, true, false, false);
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
      const lp = kernel.stepBatch(gN, unitsPerLogit, scorePerCp, 0.5, joint, false, false, false, false, false);
      kernel.w[idx] = orig - eps;
      const lm = kernel.stepBatch(gN, unitsPerLogit, scorePerCp, 0.5, joint, false, false, false, false, false);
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
  const tblFold = deps.foldJointTables(wRand, unitsPerLogit);
  const fmt = fitFormatOf(2, true, true, true, true);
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
  for (let i = 0; i < PNP_LEN; i++) {
    unroundedFlat[ts.J_PNP_LEAF_OFF + i * 2] = tblFold[fmt.pnpOff + i] * inv;
    unroundedFlat[ts.J_PNP_LEAF_OFF + i * 2 + 1] = tblFold[fmt.pnpOff + PNP_LEN + i] * inv;
  }
  for (let i = 0; i < PP_REL_LEN; i++) {
    unroundedFlat[ts.J_PPREL_LEAF_OFF + i * 2] = tblFold[fmt.ppRelOff + i] * inv;
    unroundedFlat[ts.J_PPREL_LEAF_OFF + i * 2 + 1] = tblFold[fmt.ppRelOff + PP_REL_LEN + i] * inv;
  }
  for (let i = 0; i < KP_FM_LEN; i++) {
    unroundedFlat[ts.J_FM_LEAF_OFF + i] = tblFold[fmt.t3aOff + i] * inv;
  }

  kernel.w.set(wRand);
  kernel.stepBatch(gN, unitsPerLogit, scorePerCp, 1.0, true, false, false, false, false, true);
  const hierEval = new Float32Array(kernel.evalOut.subarray(0, gN));
  kernel.w.set(unroundedFlat);
  kernel.stepBatch(gN, unitsPerLogit, scorePerCp, 1.0, true, false, false, false, false, true);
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
  if (maxFoldErr > 2e-2 || maxSwapErr > 1e-5) throw new Error("fold or color-swap parity failed");
}
