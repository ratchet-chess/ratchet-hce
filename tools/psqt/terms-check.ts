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
import { SHST9_LEN, type ShSt9Tables, shSt9Sum } from "./shst9-tables.ts";
import { KP_FM_LEN, type T3aTables, kpFmSum } from "./t3a-tables.ts";
import {
  EVAL_MAX,
  type KbLayoutSpec,
  META,
  NO_SCORE,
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
  scoreOf,
} from "./records.ts";
import { type EnginePsqTables, fitFormatOf } from "./tables.ts";
import {
  type ComplexityParams,
  buildFrozenMask,
  buildPriorWeights,
  foldJointTables,
  loadTermsKernel,
} from "./terms-joint.ts";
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

// ---------------------------------------------------------------- verification suite

export async function runTermsCheck(
  kernelBytes: Uint8Array<ArrayBuffer>,
  spec: TermsSpec,
  comp: ComplexityParams,
  psq: EnginePsqTables,
  pp: PawnPairTables,
  pnp: PnpTables,
  t3a: T3aTables,
  ppRel: PpRelTables,
  shSt9: ShSt9Tables,
  posDir: string,
  metaDir: string,
  egPosDir: string | undefined,
  k: number,
  scoreK: number,
  targetLayout: KbLayoutSpec = psq.kbLayout,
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
  const kernel = loadTermsKernel(
    kernelBytes,
    ts.JOINT_SHST9_WEIGHTS,
    N,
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
  const board = new Uint8Array(64);
  const pieces = blankPieces();

  interface PosInfo {
    rec: Uint8Array;
    board: Uint8Array;
    side: number;
    baseEval: number;
    mg: number;
    eg: number;
    egRaw: number;
    compVal: number;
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
    if (branch === slots.B_DRAWN || branch === slots.B_KPK || branch === slots.B_KNNKP || branch === slots.B_KBNK)
      continue;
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
    const shSt9Out = new Float64Array(2);
    pawnPairSum(pieces, pp, ppOut);
    kpFmSum(pieces, t3a, fmOut);
    shSt9Sum(pieces, shSt9, shSt9Out);
    const flankMg = featMg[ts.F_FLANK_ATTACK] * spec.currentVec[ts.F_FLANK_ATTACK * 2];
    const flankEg = featEg[ts.F_FLANK_ATTACK] * spec.currentVec[ts.F_FLANK_ATTACK * 2 + 1];
    if (sKs[0] === flankMg && sKs[1] === flankEg) {
      const engineMg =
        sPawns[0] -
        ppOut[0] +
        sShelter[0] -
        shSt9Out[0] +
        sPassers[0] +
        sMob[0] +
        sPieces[0] +
        sSpace[0] +
        sThreats[0] +
        flankMg;
      const engineEg =
        sPawns[1] -
        ppOut[1] -
        fmOut[1] +
        sShelter[1] -
        shSt9Out[1] +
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

    let nPawns = 0;
    let kSide = false;
    let qSide = false;
    let pure = true;
    for (let j = 0; j < pieces.count; j++) {
      const t = pieces.types[j];
      if (t === 0) {
        nPawns++;
        if ((pieces.squares[j] & 7) >= 4) kSide = true;
        else qSide = true;
      } else if (t !== 5) {
        pure = false;
      }
    }
    const compVal = comp.pawns * nPawns + (kSide && qSide ? comp.flanks : 0) + (pure ? comp.endgame : 0) + comp.offset;
    const eg = word(slots.E_EG);
    const egRaw = phase < PHASE_MAX ? eg - word(slots.E_COMPLEXITY_EG) : 0;

    const idx = infos.length;
    infos.push({
      rec,
      board: new Uint8Array(board),
      side,
      baseEval,
      mg: word(slots.E_MG),
      eg,
      egRaw,
      compVal,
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
    return Math.max(-EVAL_MAX, Math.min(EVAL_MAX, v + info.mop));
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
      if (e.phase === 1 && Math.abs(info.eg) <= Math.abs(dRaw) + 200) continue;
      if (e.phase === 0 && info.eg === 0 && Math.abs(info.mg) <= Math.abs(dRaw)) continue;
      if (Math.abs(info.baseEval) > 12000) continue;
      tuneEngine.setBoard(info.board, info.side, 0, -1, 0, 1);
      const u = tuneEngine.evaluateUnits();
      const got = info.side ? -u : u;
      const want = recombine(info, e.phase === 0 ? Math.round(dRaw) : 0, e.phase === 1 ? Math.round(dRaw) : 0);
      paramTests++;
      checkedHere++;
      if (Math.abs(got - want) > 0) {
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

  const fillKernelBatch = (list: PosInfo[]) => {
    for (let i = 0; i < list.length; i++) {
      const info = list[i];
      kernel.rec.set(info.rec, i * RECORD);
      const scored = scoreOf(info.rec, 0) !== NO_SCORE ? 1 : 0;
      const mAt = i * META;
      kernel.meta[mAt] = info.baseEval;
      kernel.meta[mAt + 1] = info.scale;
      kernel.meta[mAt + 2] = info.phase | ((info.whole ? 1 : 0) << 5) | (info.side << 7) | (scored << 8);
      kernel.meta[mAt + 3] = info.rec[30] * 5000;
      kernel.egRaw[i] = info.egRaw;
    }
  };

  // ---------------------------------------------------------------- check 1c: warm-start prior & live complexity
  const sameLayout = targetLayout.name === psq.kbLayout.name;
  const priorSample = infos.slice(0, Math.min(256, infos.length));
  fillKernelBatch(priorSample);
  let maxPriorErr = 0;
  const checkPriorOut = () => {
    for (let i = 0; i < priorSample.length; i++) {
      maxPriorErr = Math.max(maxPriorErr, Math.abs(kernel.evalOut[i] - priorSample[i].baseEval));
    }
  };
  const wPriorEgOnly = buildPriorWeights(
    spec,
    psq,
    pp,
    pnp,
    t3a,
    unitsPerLogit,
    ts.JOINT_SHST9_WEIGHTS,
    true,
    false,
    true,
    true,
    2,
    targetLayout,
    ppRel,
    true,
    shSt9,
    true,
  );
  const invUpl = 1 / unitsPerLogit;
  for (let kIdx = 0; kIdx < 9; kIdx++) {
    const mgSlot = (ts.F_MOB_KNIGHT + kIdx) * 2;
    const diff = Math.abs(wPriorEgOnly[mgSlot] - spec.currentVec[mgSlot] * invUpl);
    if (diff > 1e-6) throw new Error(`eg-only mobZeroMean altered MG MOB_KNIGHT[${kIdx}] by ${diff}`);
  }
  if (sameLayout) {
    for (const mobZM of [false, true]) {
      for (const pnpZM of [false, true]) {
        const wPrior = buildPriorWeights(
          spec,
          psq,
          pp,
          pnp,
          t3a,
          unitsPerLogit,
          ts.JOINT_SHST9_WEIGHTS,
          true,
          false,
          mobZM,
          pnpZM,
          0,
          targetLayout,
          ppRel,
          true,
          shSt9,
          true,
        );
        kernel.w.set(wPrior);
        for (const useEgRaw of [false, true]) {
          kernel.stepBatch(
            priorSample.length,
            unitsPerLogit,
            scorePerCp,
            1.0,
            0,
            useEgRaw,
            comp,
            true,
            false,
            false,
            false,
            false,
            true,
            true,
            false,
            true,
          );
          checkPriorOut();
        }
      }
    }
    kernel.w.set(wPriorEgOnly);
    kernel.stepBatch(
      priorSample.length,
      unitsPerLogit,
      scorePerCp,
      1.0,
      2,
      true,
      comp,
      true,
      false,
      false,
      false,
      false,
      true,
      true,
      false,
      true,
    );
    checkPriorOut();

    // live complexity forward parity against tuneEngine on large EG shifts crossing or inside the dead zone
    const compTestTerms = ["BISHOP_PAIR_EG", "PAWN_ISOLATED_EG", "ROOK_FILE_EG[0]", "PAWN_PASSED_EG[4]"];
    const compDelta = 100;
    const wShift = buildPriorWeights(
      spec,
      psq,
      pp,
      pnp,
      t3a,
      unitsPerLogit,
      ts.JOINT_SHST9_WEIGHTS,
      true,
      false,
      false,
      false,
      0,
      targetLayout,
      ppRel,
      true,
      shSt9,
      true,
    );
    const shiftEntries = compTestTerms.map((name) => {
      const entry = spec.entries.find((e) => e.name === name)!;
      const el = elemByName.get(name)!;
      wShift[entry.slot] += compDelta * invUpl;
      tuneSet(el.id, entry.current + compDelta);
      return { entry, el };
    });
    kernel.w.set(wShift);
    kernel.stepBatch(
      priorSample.length,
      unitsPerLogit,
      scorePerCp,
      1.0,
      0,
      true,
      comp,
      true,
      false,
      false,
      false,
      false,
      true,
      true,
      false,
      true,
    );
    let compChecked = 0;
    let compDeadTested = 0;
    let maxCompErr = 0;
    for (let i = 0; i < priorSample.length; i++) {
      const info = priorSample[i];
      if (info.phase === PHASE_MAX || Math.abs(info.baseEval) > 12000) continue;
      let dEg = 0;
      for (const { entry } of shiftEntries) dEg += info.featEg[entry.pair] * compDelta;
      if (dEg === 0) continue;
      const egNewRaw = info.egRaw + dEg;
      if ((info.egRaw > 0 && egNewRaw <= 0) || (info.egRaw < 0 && egNewRaw >= 0) || info.egRaw === 0) continue;
      const egOldEff = info.egRaw > 0 ? Math.max(info.egRaw + info.compVal, 0) : Math.min(info.egRaw - info.compVal, 0);
      const egNewEff = egNewRaw > 0 ? Math.max(egNewRaw + info.compVal, 0) : Math.min(egNewRaw - info.compVal, 0);
      if ((egOldEff === 0) !== (egNewEff === 0) || egOldEff === 0) {
        // endgameScale uses `eg > 0 ? 0 : 1`, so crossing 0 -> >0 flips which side supplies `scale`
        if ((egOldEff === 0 && egNewEff > 0) || (egOldEff > 0 && egNewEff === 0 && info.whole)) continue;
        if ((info.mg > 0 && info.egRaw < 0) || (info.mg < 0 && info.egRaw > 0)) continue;
        compDeadTested++;
      }
      tuneEngine.setBoard(info.board, info.side, 0, -1, 0, 1);
      const u = tuneEngine.evaluateUnits();
      const got = info.side ? -u : u;
      const err = Math.abs(kernel.evalOut[i] - got);
      if (err > 2.0) {
        console.error(
          `comp mismatch i=${i}: got=${got} kern=${kernel.evalOut[i].toFixed(2)} ` +
            `egRaw=${info.egRaw} dEg=${dEg} comp=${info.compVal} oldEff=${egOldEff} newEff=${egNewEff} ` +
            `ph=${info.phase} sc=${info.scale} whole=${info.whole} mg=${info.mg}`,
        );
      }
      maxCompErr = Math.max(maxCompErr, err);
      compChecked++;
    }
    for (const { entry, el } of shiftEntries) tuneSet(el.id, entry.current);
    console.log(
      `check 1c (prior & live complexity [${targetLayout.name}]: priorErr=${maxPriorErr.toExponential(2)}, ` +
        `compErr=${maxCompErr.toFixed(2)} over ${compChecked} shifted / ${compDeadTested} dead-zone probes)`,
    );
    if (maxPriorErr > 5e-2) throw new Error(`warm-start prior parity failed (${maxPriorErr})`);
    if (compChecked === 0 || maxCompErr > 2.0) {
      throw new Error(`live complexity parity failed (err=${maxCompErr}, checked=${compChecked})`);
    }
  } else {
    console.log(`check 1c (cross-layout ${psq.kbLayout.name}->${targetLayout.name}: skipped same-engine prior parity)`);
  }

  // ---------------------------------------------------------------- check 2: finite-difference gradients
  let seed = 0x12345678;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const gN = 128;
  const wPriorFull = buildPriorWeights(
    spec,
    psq,
    pp,
    pnp,
    t3a,
    unitsPerLogit,
    ts.JOINT_SHST9_WEIGHTS,
    true,
    false,
    false,
    false,
    0,
    targetLayout,
    ppRel,
    true,
    shSt9,
    true,
  );
  const gradConfigs: Array<{
    label: string;
    joint: boolean;
    ppRel: boolean;
    shSt9: boolean;
    phaseMask: number;
    useEgRaw: boolean;
  }> = [
    { label: "terms-only", joint: false, ppRel: false, shSt9: false, phaseMask: 0, useEgRaw: false },
    { label: "joint", joint: true, ppRel: false, shSt9: false, phaseMask: 0, useEgRaw: false },
    { label: "joint+ppRel+shSt9+liveComp", joint: true, ppRel: true, shSt9: true, phaseMask: 0, useEgRaw: true },
    { label: "joint+mg-only", joint: true, ppRel: true, shSt9: true, phaseMask: 1, useEgRaw: true },
    { label: "joint+eg-only", joint: true, ppRel: true, shSt9: true, phaseMask: 2, useEgRaw: true },
  ];
  for (const cfg of gradConfigs) {
    const nW = cfg.shSt9
      ? ts.JOINT_SHST9_WEIGHTS
      : cfg.ppRel
        ? ts.JOINT_PPREL_WEIGHTS
        : cfg.joint
          ? ts.JOINT_WEIGHTS
          : ts.TERM_WEIGHTS;
    const wTest = new Float32Array(nW);
    for (let i = 0; i < nW; i++) {
      wTest[i] = cfg.useEgRaw ? wPriorFull[i] + (rand() - 0.5) * 0.04 : (rand() - 0.5) * 0.2;
    }

    let batchList = infos.slice(0, Math.min(gN, infos.length));
    let deadZoneInBatch = 0;
    if (cfg.useEgRaw) {
      // keep only positions away from applyComplexity's piecewise kinks at wTest so central FD is strictly smooth
      const cand = infos.slice(0, Math.min(256, infos.length));
      fillKernelBatch(cand);
      kernel.w.set(wTest);
      kernel.stepBatch(
        cand.length,
        unitsPerLogit,
        scorePerCp,
        1.0,
        2,
        false,
        comp,
        cfg.joint,
        false,
        false,
        false,
        false,
        true,
        cfg.ppRel,
        false,
        cfg.shSt9,
      );
      batchList = [];
      for (let i = 0; i < cand.length && batchList.length < gN; i++) {
        const info = cand[i];
        if (info.phase < PHASE_MAX) {
          const emitEg = (info.scale / 256) * ((PHASE_MAX - info.phase) / PHASE_MAX);
          const dEgRaw = emitEg > 0 ? (kernel.evalOut[i] - info.baseEval) / emitEg : 0;
          const egRawNew = info.egRaw + dEgRaw;
          const c = info.compVal;
          if (c < 0 && Math.abs(Math.abs(egRawNew) - -c) < 15) continue;
          if (c > 0 && Math.abs(egRawNew) < 15) continue;
          if (c < 0 && Math.abs(egRawNew) < -c - 15) deadZoneInBatch++;
        }
        batchList.push(info);
      }
    }
    fillKernelBatch(batchList);

    const phaseSpc = new Float32Array(PHASE_MAX + 1);
    for (let ph = 0; ph <= PHASE_MAX; ph++) phaseSpc[ph] = scorePerCp * (0.4 + (0.7 * ph) / PHASE_MAX);
    const spcArg = cfg.useEgRaw ? phaseSpc : scorePerCp;

    kernel.w.set(wTest);
    kernel.stepBatch(
      batchList.length,
      unitsPerLogit,
      spcArg,
      0.5,
      cfg.phaseMask,
      cfg.useEgRaw,
      comp,
      cfg.joint,
      false,
      true,
      true,
      false,
      false,
      cfg.ppRel,
      false,
      cfg.shSt9,
    );
    const ana = new Float32Array(kernel.grad.subarray(0, nW));

    if (cfg.phaseMask !== 0) {
      const frozen = buildFrozenMask(nW, cfg.phaseMask, false, false, cfg.ppRel);
      let maxFrozenGrad = 0;
      for (let i = 0; i < nW; i++) if (frozen[i]) maxFrozenGrad = Math.max(maxFrozenGrad, Math.abs(ana[i]));
      if (maxFrozenGrad > 0) throw new Error(`${cfg.label}: frozen phase had nonzero grad ${maxFrozenGrad}`);
    }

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
      const lp = kernel.stepBatch(
        batchList.length,
        unitsPerLogit,
        spcArg,
        0.5,
        cfg.phaseMask,
        cfg.useEgRaw,
        comp,
        cfg.joint,
        false,
        false,
        false,
        false,
        false,
        cfg.ppRel,
        false,
        cfg.shSt9,
      );
      kernel.w[idx] = orig - eps;
      const lm = kernel.stepBatch(
        batchList.length,
        unitsPerLogit,
        spcArg,
        0.5,
        cfg.phaseMask,
        cfg.useEgRaw,
        comp,
        cfg.joint,
        false,
        false,
        false,
        false,
        false,
        cfg.ppRel,
        false,
        cfg.shSt9,
      );
      const num = (lp - lm) / (2 * eps);
      maxGradErr = Math.max(maxGradErr, Math.abs(num - ana[idx]));
    }
    const dzNote = cfg.useEgRaw ? ` deadZone=${deadZoneInBatch}` : "";
    console.log(
      `check 2 (${cfg.label} gradient over ${probes} active weights, ` +
        `${nonzero.length} nonzero${dzNote}): maxErr ${maxGradErr.toExponential(2)}`,
    );
    if (maxGradErr > 5e-3) throw new Error(`${cfg.label} gradient check failed (${maxGradErr})`);
  }

  for (let i = 0; i < gN; i++) {
    kernel.rec.set(vRecFull.subarray(i * RECORD, (i + 1) * RECORD), i * RECORD);
    kernel.meta.set(vMetaFull.subarray(i * META, (i + 1) * META), i * META);
  }

  // ---------------------------------------------------------------- check 3: fold parity & color-swap
  const wRand = new Float32Array(ts.JOINT_SHST9_WEIGHTS);
  for (let i = 0; i < ts.JOINT_SHST9_WEIGHTS; i++) wRand[i] = (rand() - 0.5) * 0.4;
  const unroundedFlat = new Float32Array(ts.JOINT_SHST9_WEIGHTS);
  for (const e of spec.entries) {
    unroundedFlat[e.slot] = wRand[e.slot] + (e.parentSlot >= 0 ? wRand[e.parentSlot] : 0);
  }
  const tblFold = foldJointTables(wRand, unitsPerLogit, 0, targetLayout, true, true);
  const fmt = fitFormatOf(2, true, true, true, true, targetLayout, true, true);
  const compact = compactLayout(2, targetLayout);
  const inv = 1 / unitsPerLogit;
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
          unroundedFlat[lfW + entry] = tblFold[srcBase + off] * inv;
          unroundedFlat[lfW + STRIDE + entry] = tblFold[fmt.psqEntries + srcBase + off] * inv;
        }
      }
    }
  }
  for (let ph = 0; ph < 2; ph++) {
    const phOff = ts.J_FLAT_OFF + ph * STRIDE;
    for (let t = 0; t < 5; t++) {
      const dm = tblFold[fmt.matOff + ph * 5 + t] * inv;
      for (let sq = 0; sq < 64; sq++) unroundedFlat[phOff + t * 64 + sq] = dm;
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
  for (let i = 0; i < KP_FM_LEN; i++) unroundedFlat[ts.J_FM_LEAF_OFF + i] = tblFold[fmt.t3aOff + i] * inv;
  for (let i = 0; i < PP_REL_LEN; i++) {
    unroundedFlat[ts.J_PPREL_LEAF_OFF + i * 2] = tblFold[fmt.ppRelOff + i] * inv;
    unroundedFlat[ts.J_PPREL_LEAF_OFF + i * 2 + 1] = tblFold[fmt.ppRelOff + PP_REL_LEN + i] * inv;
  }
  for (let i = 0; i < SHST9_LEN; i++) {
    unroundedFlat[ts.J_SHST9_LEAF_OFF + i * 2] = tblFold[fmt.shSt9Off + i] * inv;
    unroundedFlat[ts.J_SHST9_LEAF_OFF + i * 2 + 1] = tblFold[fmt.shSt9Off + SHST9_LEN + i] * inv;
    unroundedFlat[ts.J_SHST9_LEAF_OFF + 2048 + i * 2] = tblFold[fmt.shSt9Off + 2 * SHST9_LEN + i] * inv;
    unroundedFlat[ts.J_SHST9_LEAF_OFF + 2048 + i * 2 + 1] = tblFold[fmt.shSt9Off + 3 * SHST9_LEN + i] * inv;
  }

  // verify zero-mean KB_PSQ per piece class after folding
  let maxKbMean = 0;
  for (let ph = 0; ph < 2; ph++) {
    const phBase = ph * fmt.psqEntries;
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
            sum += tblFold[phBase + dstBase + off];
            cnt++;
          }
        }
      }
      if (cnt > 0) maxKbMean = Math.max(maxKbMean, Math.abs(sum / cnt));
    }
  }
  if (maxKbMean > 1e-3) throw new Error(`KB_PSQ zero-mean check failed: maxClsMean=${maxKbMean}`);

  kernel.w.set(wRand);
  kernel.stepBatch(
    gN,
    unitsPerLogit,
    scorePerCp,
    1.0,
    0,
    false,
    comp,
    true,
    false,
    false,
    false,
    false,
    true,
    true,
    false,
    true,
  );
  const hierEval = new Float32Array(kernel.evalOut.subarray(0, gN));
  kernel.w.set(unroundedFlat);
  kernel.stepBatch(
    gN,
    unitsPerLogit,
    scorePerCp,
    1.0,
    0,
    false,
    comp,
    true,
    false,
    false,
    false,
    false,
    true,
    true,
    false,
    true,
  );
  let maxFoldErr = 0;
  for (let i = 0; i < gN; i++) maxFoldErr = Math.max(maxFoldErr, Math.abs(hierEval[i] - kernel.evalOut[i]));

  // verify phase-locked foldJointTables keeps frozen MG king base delta == 0, MG mat delta == 0, and KB_KING_MG exact
  const egOnlyFold = foldJointTables(wPriorEgOnly, unitsPerLogit, 2, targetLayout, true, true);
  for (let t = 0; t < 5; t++) {
    if (egOnlyFold[fmt.matOff + t] !== 0) {
      throw new Error(`eg-only foldJointTables altered MG matDelta[${t}] = ${egOnlyFold[fmt.matOff + t]}`);
    }
  }
  for (let s = 0; s < 64; s++) {
    if (egOnlyFold[fmt.kingBaseOff + s] !== 0) {
      throw new Error(`eg-only foldJointTables altered MG kingBase[${s}] = ${egOnlyFold[fmt.kingBaseOff + s]}`);
    }
    if (psq.kingMg) {
      const got0 = Math.round(egOnlyFold[fmt.kingStateOff + s]);
      const got1 = Math.round(egOnlyFold[fmt.kingStateOff + 64 + s]);
      if (got0 !== psq.kingMg[s] || got1 !== psq.kingMg[64 + s]) {
        throw new Error(`eg-only foldJointTables altered MG KB_KING[${s}]`);
      }
    }
  }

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
