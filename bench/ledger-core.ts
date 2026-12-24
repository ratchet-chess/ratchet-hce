/**
 * Streaming term-ledger accumulator and fail-closed verifier for RatchetHCE's search decisions (Pre-loop, LMR,
 * Singular) and cold/warm phase-stratified Regime-1 shadow records.
 *
 * Imported by `bench/read.ts` (inside worker threads and main) to aggregate log buffers in RAM per search without
 * writing multi-gigabyte binary logs, and by `bench/ledger.ts` to produce multi-budget reports and predictions.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as S from "../engines/ratchet/stats-slots.ts";
import { root } from "./common.ts";
import { recordWords } from "./log.ts";

// ---------------------------------------------------------------- constants

export const LEDGER_VERSION = 1;
export const MATE_IN_MAX = 32000 - 256;
export const STAGE_QUIET = 4;
export const BOUND_LOWER = 2;
/** Pinned Texel sigmoid scale (tools/texel/maps/ratchet.json); 100 engine units = 100 cp. */
export const WDL_K = 1.022;
export const UNITS_PER_PAWN = 100;

export const PHASE_NAMES = ["Open", "Mid", "Late", "End"] as const;
export const WARMTH_NAMES = ["cold", "warming", "warm"] as const;
export const NODE_TYPE_NAMES = ["PV", "Cut", "All"] as const;
export const DEPTH_BAND_NAMES = ["d1-2", "d3-4", "d5-7", "d8+"] as const;
export const EVAL_DIFF_NAMES = ["none", "<-50", "-50..-20", "-20..0", "0..20", "20..50", ">50"] as const;
export const CORR_ABS_NAMES = ["0..15", "16..31", "32..63", "64+"] as const;

export const LMR_TERMS = ["base", "ttNoisy", "hist", "nonPv", "notImp", "cutNode", "failHigh"] as const;

export const SE_OUTCOMES = ["ext+1", "ext+2", "ext+3", "multicut", "negBeta", "negCut", "negAlpha", "zero"] as const;

export const PRE_RFP_TERMS = ["rfpQuad", "rfpImproving", "rfpTtAdj", "rfpCorr"] as const;

export const SHADOW_SITE_NAMES = [
  "RFP",
  "RAZOR",
  "NMP",
  "PROBCUT",
  "LMP",
  "FUTILITY",
  "HIST_PRUNE",
  "SEE_QUIET",
  "SEE_NOISY",
  "BAD_NOISY_FUT",
] as const;

/** Histogram geometry for LMR `sum` distance to next ply boundary (`0..255` in 16 bins of 16, + overflow, + sat). */
export const R_BIN_WIDTH = 16;
export const R_BIN_COUNT = 16;
export const R_BIN_OVER = 16;
export const R_BIN_SAT = 17;
export const R_BIN_LEN = 18;

/** Signed margin-gap histogram geometry (32 bins of 8 cp across [-128, +128), + under, + over). */
export const V_BIN_WIDTH = 8;
export const V_BIN_COUNT = 32;
export const V_BIN_LEN = 34; // 0 = under (< -128), 1..32 = [-128..+128), 33 = over (>= +128)

/** Candidate slopes for continuous `evalDiff` RFP ramp zero-search predictions (clamped to ±96 cp). */
export const EVAL_DIFF_SLOPES = [0.25, 0.5, 0.75, 1.0] as const;
export const EVAL_DIFF_CLAMP = 96;

/** Candidate widen-only `corrAbsSum` RFP shifts (units added per 256 of corrAbsSum). */
export const CORR_WIDEN_SCALES = [64, 128, 192, 256] as const;

/** Record kinds needed for a ledger pass (plus K_SHADOW when shadow sampling is active). */
export const LEDGER_KINDS = [
  S.K_LMR,
  S.K_LMR_WORK,
  S.K_NODE_ENTRY,
  S.K_NODE_CORR,
  S.K_NODE_EXIT,
  S.K_SINGULAR,
] as const;

// ---------------------------------------------------------------- params parsing

export interface SearchParams {
  RFP_DEPTH: number;
  RFP_MARGIN: number;
  RFP_QUAD: number;
  RFP_IMPROVING: number;
  RFP_TREND_D2: number;
  RFP_TREND_D1: number;
  RFP_MARGIN_MIN: number;
  TEMPO_MG: number;
  RAZOR_DEPTH: number;
  RAZOR_QS_DEPTH: number;
  RAZOR_MARGIN: number;
  NMP_DEPTH: number;
  NMP_BASE: number;
  NMP_DEPTH_MUL: number;
  NMP_EVAL_DIV: number;
  NMP_EVAL_MARGIN: number;
  NMP_EVAL_MAX: number;
  NMP_CUT_NODE: number;
  NMP_STATIC: number;
  NMP_STATIC_BASE: number;
  NMP_STATIC_PER: number;
  PROBCUT_DEPTH: number;
  PROBCUT_MARGIN: number;
  PROBCUT_REDUCTION: number;
  IIR_DEPTH: number;
  SE_DEPTH: number;
  SE_SEARCH_ADD: number;
  SE_TT_DEPTH: number;
  SE_MARGIN: number;
  SE_MARGIN_DIV: number;
  SE_DOUBLE_MARGIN: number;
  SE_TRIPLE_MARGIN: number;
  SE_NEG_CUT: number;
  SE_NEG_ALPHA: number;
  BUDGET_BASE: number;
  BUDGET_RANK_SCALE: number;
  BUDGET_NOISY_BASE: number;
  BUDGET_NOISY_SCALE: number;
  BUDGET_NON_PV: number;
  LMR_TT_PV: number;
  BUDGET_NOT_IMP: number;
  BUDGET_CUT: number;
  BUDGET_TT_NOISY: number;
  BUDGET_FAIL_HIGH: number;
  BUDGET_FH_COUNT: number;
  BUDGET_HIST_STEP: number;
  BUDGET_NOISY_HIST_STEP: number;
  BUDGET_HIST_MAX: number;
  BUDGET_SCORE_BASE: number;
  BUDGET_SCORE_PER: number;
  BUDGET_SCORE_DIV: number;
  BUDGET_SCORE_MAX: number;
  LMR_DEEPER: number;
  LMR_SHALLOWER: number;
}

const REQUIRED_PARAMS: (keyof SearchParams)[] = [
  "RFP_DEPTH",
  "RFP_MARGIN",
  "RFP_QUAD",
  "RFP_IMPROVING",
  "RFP_TREND_D2",
  "RFP_TREND_D1",
  "RFP_MARGIN_MIN",
  "TEMPO_MG",
  "RAZOR_DEPTH",
  "RAZOR_QS_DEPTH",
  "RAZOR_MARGIN",
  "NMP_DEPTH",
  "NMP_BASE",
  "NMP_DEPTH_MUL",
  "NMP_EVAL_DIV",
  "NMP_EVAL_MARGIN",
  "NMP_EVAL_MAX",
  "NMP_CUT_NODE",
  "NMP_STATIC",
  "NMP_STATIC_BASE",
  "NMP_STATIC_PER",
  "PROBCUT_DEPTH",
  "PROBCUT_MARGIN",
  "PROBCUT_REDUCTION",
  "IIR_DEPTH",
  "SE_DEPTH",
  "SE_SEARCH_ADD",
  "SE_TT_DEPTH",
  "SE_MARGIN",
  "SE_MARGIN_DIV",
  "SE_DOUBLE_MARGIN",
  "SE_TRIPLE_MARGIN",
  "SE_NEG_CUT",
  "SE_NEG_ALPHA",
  "BUDGET_BASE",
  "BUDGET_RANK_SCALE",
  "BUDGET_NOISY_BASE",
  "BUDGET_NOISY_SCALE",
  "BUDGET_NON_PV",
  "LMR_TT_PV",
  "BUDGET_NOT_IMP",
  "BUDGET_CUT",
  "BUDGET_TT_NOISY",
  "BUDGET_FAIL_HIGH",
  "BUDGET_FH_COUNT",
  "BUDGET_HIST_STEP",
  "BUDGET_NOISY_HIST_STEP",
  "BUDGET_HIST_MAX",
  "BUDGET_SCORE_BASE",
  "BUDGET_SCORE_PER",
  "BUDGET_SCORE_DIV",
  "BUDGET_SCORE_MAX",
  "LMR_DEEPER",
  "LMR_SHALLOWER",
];

/** reads all live search scalar constants from engines/ratchet/params.ts */
export function loadSearchParams(paramsPath = join(root, "engines/ratchet/params.ts")): SearchParams {
  const text = readFileSync(paramsPath, "utf8");
  const found = new Map<string, number>();
  for (const m of text.matchAll(/^export const ([A-Z0-9_]+)\s*=\s*(-?\d+)\s*;/gm)) {
    found.set(m[1], Number(m[2]));
  }
  const out = {} as Record<keyof SearchParams, number>;
  for (const k of REQUIRED_PARAMS) {
    const v = found.get(k);
    if (v === undefined) throw new Error(`missing ${k} in ${paramsPath}`);
    out[k] = v;
  }
  return out;
}

interface BudgetTables {
  log2: Int32Array;
  logH: Int32Array;
}

/** builds exact mirrors of search.ts initSearch() log2 and harmonic LUTs */
function buildBudgetTables(): BudgetTables {
  const log2 = new Int32Array(64);
  const logH = new Int32Array(64);
  let harmonic = 0;
  for (let i = 1; i < 64; i++) {
    log2[i] = Math.round((Math.log(i) / Math.LN2) * 256);
    harmonic += 1 / i;
    logH[i] = Math.round((Math.log(harmonic) / Math.LN2) * 256);
  }
  return { log2, logH };
}

// ---------------------------------------------------------------- types

/** [sum, absSum, dPlies, flips, flipNodes] for one LMR term */
export type LmrTermRow = [number, number, number, number, number];

export interface LmrCell {
  depth: number;
  type: number;
  ttPv: number;
  noisy: number;
  phase: number;
  n: number;
  sumR: number;
  redPly: number;
  redN: number;
  resN: number;
  moveN: number;
  reduced: number;
  beat: number;
  reSearch: number;
  deeper: number;
  shallower: number;
  atFloor: number;
  atCap: number;
  histClampedPos: number;
  histClampedNeg: number;
  histAbsSum: number;
  terms: LmrTermRow[];
  up: number[];
  down: number[];
}

export interface SeCell {
  depth: number;
  type: number;
  ttPv: number;
  tNoisy: number;
  phase: number;
  n: number;
  singular: number;
  exclN: number;
  out: number[];
  doubleCapHits: number;
  gapSingularSum: number;
  gapDouble: number[];
  gapTriple: number[];
  gapSingular: number[];
}

export interface PreCell {
  depth: number;
  type: number;
  phase: number;
  warmth: number;
  n: number;
  completedN: number;
  subtreeNodes: number;
  preNodes: number;
  rfpElig: number;
  rfpFire: number;
  rfpFlips: number[]; // per PRE_RFP_TERMS
  rfpGap: number[]; // V_BIN_LEN
  /** RFP decision flip counts under continuous evalDiff slopes [slopeIdx][0=addedFire, 1=removedFire] */
  rfpEvalDiffFlips: [number, number][];
  /** RFP removed-fire counts under widen-only corrAbsSum scales */
  rfpCorrWidenRemoved: number[];
  razorElig: number;
  razorTrig: number;
  razorCut: number;
  razorFail: number;
  razorDrop: number;
  razorPreNodes: number;
  razorLowerBoundTrig: number;
  razorLowerBoundCut: number;
  razorLowerBoundNodes: number;
  nmpElig: number;
  nmpFire: number;
  nmpCut: number;
  nmpFail: number;
  nmpPreNodes: number;
  nmpEvalCap: number;
  nmpEvalZero: number;
  nmpBlockPruneMargin: number;
  nmpBlockStaticEq: number;
  nmpBlockStaticGate: number;
  nmpNearMargin: number; // pruneEval in [beta, beta + NMP_EVAL_MARGIN) while other gates pass
  probcutElig: number;
  probcutTried: number;
  probcutCut: number;
  iirElig: number;
  iirFire: number;
}

export interface StateCell {
  depthBand: number;
  phase: number;
  n: number;
  coldNodes: number;
  warmingNodes: number;
  warmNodes: number;
  contWarmNodes: number;
  hasContNodes: number;
  corrValAbsSum: number;
  corrAbsSumTotal: number;
  corrFastAbsTotal: number;
  corrPawnAbs: number;
  corrNonPawnAbs: number;
  corrMinorAbs: number;
  corrMajorAbs: number;
  corrContAbs: number;
  evalDiffN: number;
  evalDiffAbsSum: number;
  rawDiffAbsSum: number;
  corrAbsHist: number[]; // 16 bins of 8 (0..128+)
  corrValHist: number[]; // 16 bins of 8 (0..128+)
  evalDiffHist: number[]; // 7 EVAL_DIFF_NAMES buckets
}

export interface ShadowBucket {
  n: number;
  capped: number;
  absorbed: number;
  errors: number;
  severeErrors: number;
  shadowNodes: number;
  wdlBpSum: number;
}

export interface ShadowCell {
  site: number;
  depthBand: number;
  phase: number;
  warmth: number;
  improving: number;
  cut: number;
  evalDiffBin: number;
  corrAbsBin: number;
  ttLower: number;
  b: ShadowBucket;
}

export interface GameRollup {
  unitIndex: number;
  pgnIndex: number;
  source: string;
  subset: string;
  corpusId: string;
  searches: number;
  nodes: number;
  depthSum: number;
  lmrN: number;
  lmrRedPly: number;
  lmrRedN: number;
  lmrResN: number;
  lmrAtFloor: number;
  lmrAtCap: number;
  lmrHistClamped: number;
  lmrHistAbsSum: number;
  seN: number;
  seSingular: number;
  seExclN: number;
  seExt1: number;
  seExt2: number;
  seExt3: number;
  seMulticut: number;
  preN: number;
  rfpElig: number;
  rfpFire: number;
  razorElig: number;
  razorTrig: number;
  razorCut: number;
  razorLowerTrig: number;
  nmpElig: number;
  nmpFire: number;
  nmpCut: number;
  nmpEvalCap: number;
  probcutCut: number;
  iirFire: number;
  corrN: number;
  corrAbsSumTotal: number;
  corrValAbsTotal: number;
  corrColdNodes: number;
  corrWarmNodes: number;
  evalDiffN: number;
  evalDiffAbsTotal: number;
  shRfpN: number;
  shRfpErr: number;
  shRfpBp: number;
  shRfpNodes: number;
  shRazorN: number;
  shRazorErr: number;
  shRazorBp: number;
  shRazorNodes: number;
}

export interface LedgerInvariants {
  unattributedLmrSum: number;
  lmrHistMismatch: number;
  lmrRMismatch: number;
  lmrResDepthMismatch: number;
  lmrWorkPair: [number, number];
  seBetaMismatch: number;
  seExtMismatch: number;
  rfpMismatch: number;
  razorMismatch: number;
  nmpMismatch: number;
  iirMismatch: number;
  nodeCorrPair: [number, number];
  shadowOrphans: number;
}

export interface LedgerMeta {
  version: number;
  commit: string;
  mode: string;
  nodesLimit: number;
  depthLimit: number;
  hash: number;
  pgn: string;
  searches: number;
  nodes: number;
  meanDepth?: number;
  shadowNodes: number;
  shadowRate: number;
  shadowSites: number;
  wdlK: number;
}

export interface LedgerData {
  meta: LedgerMeta;
  params: SearchParams;
  invariants: LedgerInvariants;
  lmrTerms: string[];
  seOutcomes: string[];
  preRfpTerms: string[];
  lmr: LmrCell[];
  se: SeCell[];
  pre: PreCell[];
  state: StateCell[];
  shadow: ShadowCell[];
  games: GameRollup[];
}

// ---------------------------------------------------------------- helpers

export function phaseBand(phase: number): number {
  if (phase >= 21) return 0;
  if (phase >= 13) return 1;
  if (phase >= 7) return 2;
  return 3;
}

export function warmthBand(coldSlow: number): number {
  if (coldSlow >= 3) return 0;
  if (coldSlow >= 1) return 1;
  return 2;
}

export function depthBandOf(d: number): number {
  if (d <= 2) return 0;
  if (d <= 4) return 1;
  if (d <= 7) return 2;
  return 3;
}

export function evalDiffBucket(diffSrc: number, evalDiff: number): number {
  if (diffSrc === 0) return 0;
  if (evalDiff < -50) return 1;
  if (evalDiff < -20) return 2;
  if (evalDiff < 0) return 3;
  if (evalDiff < 20) return 4;
  if (evalDiff < 50) return 5;
  return 6;
}

export function corrAbsBucket(absSum: number): number {
  if (absSum < 16) return 0;
  if (absSum < 32) return 1;
  if (absSum < 64) return 2;
  return 3;
}

function vBin(gap: number): number {
  if (gap < -128) return 0;
  if (gap >= 128) return V_BIN_LEN - 1;
  return 1 + Math.floor((gap + 128) / V_BIN_WIDTH);
}

function wdl(score: number): number {
  if (score >= MATE_IN_MAX) return 1;
  if (score <= -MATE_IN_MAX) return 0;
  return 1 / (1 + Math.exp((-WDL_K * score) / UNITS_PER_PAWN));
}

function sign16(v: number): number {
  return (v << 16) >> 16;
}

function emptyShadowBucket(): ShadowBucket {
  return { n: 0, capped: 0, absorbed: 0, errors: 0, severeErrors: 0, shadowNodes: 0, wdlBpSum: 0 };
}

function emptyGameRollup(
  unitIndex: number,
  pgnIndex: number,
  source: string,
  subset: string,
  corpusId: string,
): GameRollup {
  return {
    unitIndex,
    pgnIndex,
    source,
    subset,
    corpusId,
    searches: 0,
    nodes: 0,
    depthSum: 0,
    lmrN: 0,
    lmrRedPly: 0,
    lmrRedN: 0,
    lmrResN: 0,
    lmrAtFloor: 0,
    lmrAtCap: 0,
    lmrHistClamped: 0,
    lmrHistAbsSum: 0,
    seN: 0,
    seSingular: 0,
    seExclN: 0,
    seExt1: 0,
    seExt2: 0,
    seExt3: 0,
    seMulticut: 0,
    preN: 0,
    rfpElig: 0,
    rfpFire: 0,
    razorElig: 0,
    razorTrig: 0,
    razorCut: 0,
    razorLowerTrig: 0,
    nmpElig: 0,
    nmpFire: 0,
    nmpCut: 0,
    nmpEvalCap: 0,
    probcutCut: 0,
    iirFire: 0,
    corrN: 0,
    corrAbsSumTotal: 0,
    corrValAbsTotal: 0,
    corrColdNodes: 0,
    corrWarmNodes: 0,
    evalDiffN: 0,
    evalDiffAbsTotal: 0,
    shRfpN: 0,
    shRfpErr: 0,
    shRfpBp: 0,
    shRfpNodes: 0,
    shRazorN: 0,
    shRazorErr: 0,
    shRazorBp: 0,
    shRazorNodes: 0,
  };
}

// ---------------------------------------------------------------- accumulator

export class LedgerAccumulator {
  readonly params: SearchParams;
  private readonly budgetTbl: BudgetTables;
  readonly invariants: LedgerInvariants;
  private readonly lmrMap = new Map<string, LmrCell>();
  private readonly seMap = new Map<string, SeCell>();
  private readonly preMap = new Map<string, PreCell>();
  private readonly stateMap = new Map<string, StateCell>();
  private readonly shadowMap = new Map<string, ShadowCell>();
  readonly game: GameRollup;

  constructor(
    params: SearchParams,
    unitIndex: number,
    pgnIndex: number,
    source: string,
    subset: string,
    corpusId: string,
  ) {
    this.params = params;
    this.budgetTbl = buildBudgetTables();
    this.invariants = {
      unattributedLmrSum: 0,
      lmrHistMismatch: 0,
      lmrRMismatch: 0,
      lmrResDepthMismatch: 0,
      lmrWorkPair: [0, 0],
      seBetaMismatch: 0,
      seExtMismatch: 0,
      rfpMismatch: 0,
      razorMismatch: 0,
      nmpMismatch: 0,
      iirMismatch: 0,
      nodeCorrPair: [0, 0],
      shadowOrphans: 0,
    };
    this.game = emptyGameRollup(unitIndex, pgnIndex, source, subset, corpusId);
  }

  private getLmrCell(depth: number, type: number, ttPv: number, noisy: number, phase: number): LmrCell {
    const k = `${depth},${type},${ttPv},${noisy},${phase}`;
    let c = this.lmrMap.get(k);
    if (!c) {
      c = {
        depth,
        type,
        ttPv,
        noisy,
        phase,
        n: 0,
        sumR: 0,
        redPly: 0,
        redN: 0,
        resN: 0,
        moveN: 0,
        reduced: 0,
        beat: 0,
        reSearch: 0,
        deeper: 0,
        shallower: 0,
        atFloor: 0,
        atCap: 0,
        histClampedPos: 0,
        histClampedNeg: 0,
        histAbsSum: 0,
        terms: LMR_TERMS.map(() => [0, 0, 0, 0, 0]),
        up: new Array<number>(R_BIN_LEN).fill(0),
        down: new Array<number>(R_BIN_LEN).fill(0),
      };
      this.lmrMap.set(k, c);
    }
    return c;
  }

  private getSeCell(depth: number, type: number, ttPv: number, tNoisy: number, phase: number): SeCell {
    const k = `${depth},${type},${ttPv},${tNoisy},${phase}`;
    let c = this.seMap.get(k);
    if (!c) {
      c = {
        depth,
        type,
        ttPv,
        tNoisy,
        phase,
        n: 0,
        singular: 0,
        exclN: 0,
        out: new Array<number>(SE_OUTCOMES.length).fill(0),
        doubleCapHits: 0,
        gapSingularSum: 0,
        gapDouble: new Array<number>(V_BIN_LEN).fill(0),
        gapTriple: new Array<number>(V_BIN_LEN).fill(0),
        gapSingular: new Array<number>(V_BIN_LEN).fill(0),
      };
      this.seMap.set(k, c);
    }
    return c;
  }

  private getPreCell(depth: number, type: number, phase: number, warmth: number): PreCell {
    const k = `${depth},${type},${phase},${warmth}`;
    let c = this.preMap.get(k);
    if (!c) {
      c = {
        depth,
        type,
        phase,
        warmth,
        n: 0,
        completedN: 0,
        subtreeNodes: 0,
        preNodes: 0,
        rfpElig: 0,
        rfpFire: 0,
        rfpFlips: new Array<number>(PRE_RFP_TERMS.length).fill(0),
        rfpGap: new Array<number>(V_BIN_LEN).fill(0),
        rfpEvalDiffFlips: EVAL_DIFF_SLOPES.map(() => [0, 0]),
        rfpCorrWidenRemoved: new Array<number>(CORR_WIDEN_SCALES.length).fill(0),
        razorElig: 0,
        razorTrig: 0,
        razorCut: 0,
        razorFail: 0,
        razorDrop: 0,
        razorPreNodes: 0,
        razorLowerBoundTrig: 0,
        razorLowerBoundCut: 0,
        razorLowerBoundNodes: 0,
        nmpElig: 0,
        nmpFire: 0,
        nmpCut: 0,
        nmpFail: 0,
        nmpPreNodes: 0,
        nmpEvalCap: 0,
        nmpEvalZero: 0,
        nmpBlockPruneMargin: 0,
        nmpBlockStaticEq: 0,
        nmpBlockStaticGate: 0,
        nmpNearMargin: 0,
        probcutElig: 0,
        probcutTried: 0,
        probcutCut: 0,
        iirElig: 0,
        iirFire: 0,
      };
      this.preMap.set(k, c);
    }
    return c;
  }

  private getStateCell(depthBand: number, phase: number): StateCell {
    const k = `${depthBand},${phase}`;
    let c = this.stateMap.get(k);
    if (!c) {
      c = {
        depthBand,
        phase,
        n: 0,
        coldNodes: 0,
        warmingNodes: 0,
        warmNodes: 0,
        contWarmNodes: 0,
        hasContNodes: 0,
        corrValAbsSum: 0,
        corrAbsSumTotal: 0,
        corrFastAbsTotal: 0,
        corrPawnAbs: 0,
        corrNonPawnAbs: 0,
        corrMinorAbs: 0,
        corrMajorAbs: 0,
        corrContAbs: 0,
        evalDiffN: 0,
        evalDiffAbsSum: 0,
        rawDiffAbsSum: 0,
        corrAbsHist: new Array<number>(16).fill(0),
        corrValHist: new Array<number>(16).fill(0),
        evalDiffHist: new Array<number>(EVAL_DIFF_NAMES.length).fill(0),
      };
      this.stateMap.set(k, c);
    }
    return c;
  }

  private getShadowCell(
    site: number,
    depthBand: number,
    phase: number,
    warmth: number,
    improving: number,
    cut: number,
    evalDiffBin: number,
    corrAbsBin: number,
    ttLower: number,
  ): ShadowCell {
    const k = `${site},${depthBand},${phase},${warmth},${improving},${cut},${evalDiffBin},${corrAbsBin},${ttLower}`;
    let c = this.shadowMap.get(k);
    if (!c) {
      c = {
        site,
        depthBand,
        phase,
        warmth,
        improving,
        cut,
        evalDiffBin,
        corrAbsBin,
        ttLower,
        b: emptyShadowBucket(),
      };
      this.shadowMap.set(k, c);
    }
    return c;
  }

  /** consumes one search's full log buffer in RAM, updating all ledger accumulators */
  ingestSearch(w: Int32Array, searchNodes: number, rootDepth = 0): void {
    const words = w.length;
    this.game.searches++;
    this.game.nodes += searchNodes;
    this.game.depthSum += rootDepth;
    // Pass 1: index K_NODE_EXIT by entryAt so pre-loop invariants skip mid-search stopped nodes
    const exitByEntry = new Map<number, number>();
    for (let i = 0; i < words;) {
      const kind = w[i];
      if (kind === S.K_NODE_EXIT) {
        const entryAt = w[i + 1];
        if (entryAt >= 0) exitByEntry.set(entryAt, i);
      }
      i += recordWords(w, i);
    }

    // Pass 2: stream records
    for (let i = 0; i < words;) {
      const kind = w[i];
      if (kind === S.K_NODE_ENTRY) {
        this.invariants.nodeCorrPair[0]++;
        const exitAt = exitByEntry.get(i) ?? -1;
        this.ingestNodeEntry(w, i, exitAt, words);
      } else if (kind === S.K_NODE_CORR) {
        this.invariants.nodeCorrPair[1]++;
      } else if (kind === S.K_LMR) {
        this.invariants.lmrWorkPair[0]++;
      } else if (kind === S.K_LMR_WORK) {
        this.invariants.lmrWorkPair[1]++;
        this.ingestLmrWork(w, i, words);
      } else if (kind === S.K_SINGULAR) {
        this.ingestSingular(w, i);
      } else if (kind === S.K_SHADOW) {
        this.ingestShadow(w, i, words);
      }
      i += recordWords(w, i);
    }
  }

  private ingestNodeEntry(w: Int32Array, at: number, exitAt: number, words: number): void {
    const p = this.params;
    const f1 = w[at + 1];
    const f2 = w[at + 2];
    const pv = (f1 & 2) !== 0;
    const cut = (f1 & 4) !== 0;
    const hit = (f1 & 8) !== 0;
    const tBound = (f1 >>> 4) & 3;
    const excl = (f1 & 64) !== 0;
    const depth = (f1 >>> 15) & 63;
    const hasTMove = (f1 & (1 << 27)) !== 0;
    const root = (f1 & (1 << 28)) !== 0;
    const parentNull = (f1 & (1 << 29)) !== 0;
    const parentCheck = (f1 & (1 << 30)) !== 0;
    const hasPieces = (f1 & (1 << 31)) !== 0;
    const gpNull = (f2 & (1 << 30)) !== 0;

    const raw = w[at + 4] >> 16;
    const rawBudget = w[at + 5] >>> 16;
    const budget = rawBudget > 0 ? rawBudget : depth << 8;
    const alpha = w[at + 6];
    const beta = w[at + 7];
    const staticEval = sign16(w[at + 8]);
    const pruneEval = w[at + 8] >> 16;
    const tScore = sign16(w[at + 9]);
    const parentStatic = w[at + 9] >> 16;
    const w10 = w[at + 10];
    const phase = w10 & 31;
    const tDepth = (w10 >>> 5) & 127;
    const corrVal = w10 >> 16;
    const w11 = w[at + 11];
    const cutType = w11 & 15;
    const preFlags = w11 & 0xfff0;

    const pBand = phaseBand(phase);
    const dBand = depthBandOf(depth);
    const nodeType = pv ? 0 : cut ? 1 : 2;

    // Companion K_NODE_CORR sits immediately after K_NODE_ENTRY when enabled
    let absSum = 0;
    let fastAbs = 0;
    let coldSlow = 5;
    let contWarm = 0;
    let hasCont = 0;
    let diffSrc = 0;
    let evalDiff = 0;
    let rawDiff = 0;
    let corrPawn = 0;
    let corrNonPawn = 0;
    let corrMinor = 0;
    let corrMajor = 0;
    let corrContVal = 0;
    let hasCorrRec = false;
    const cAt = at + 12;
    if (cAt + 12 <= words && w[cAt] === S.K_NODE_CORR && w[cAt + 1] === at) {
      hasCorrRec = true;
      absSum = w[cAt + 2];
      fastAbs = w[cAt + 3];
      const meta = w[cAt + 4];
      coldSlow = meta & 7;
      contWarm = (meta >>> 3) & 1;
      hasCont = (meta >>> 4) & 1;
      diffSrc = (meta >>> 5) & 3;
      evalDiff = w[cAt + 5];
      rawDiff = w[cAt + 6];
      corrPawn = w[cAt + 7];
      corrNonPawn = w[cAt + 8];
      corrMinor = w[cAt + 9];
      corrMajor = w[cAt + 10];
      corrContVal = w[cAt + 11];
    }
    const warm = hasCorrRec ? warmthBand(coldSlow) : 0;

    // State-drift accumulation
    if (hasCorrRec) {
      const sc = this.getStateCell(dBand, pBand);
      sc.n++;
      if (warm === 0) sc.coldNodes++;
      else if (warm === 1) sc.warmingNodes++;
      else sc.warmNodes++;
      sc.contWarmNodes += contWarm;
      sc.hasContNodes += hasCont;
      const cvAbs = Math.abs(corrVal);
      sc.corrValAbsSum += cvAbs;
      sc.corrAbsSumTotal += absSum;
      sc.corrFastAbsTotal += fastAbs;
      sc.corrPawnAbs += Math.abs(corrPawn);
      sc.corrNonPawnAbs += Math.abs(corrNonPawn);
      sc.corrMinorAbs += Math.abs(corrMinor);
      sc.corrMajorAbs += Math.abs(corrMajor);
      sc.corrContAbs += Math.abs(corrContVal);
      sc.corrAbsHist[Math.min(15, absSum >> 3)]++;
      sc.corrValHist[Math.min(15, cvAbs >> 3)]++;
      sc.evalDiffHist[evalDiffBucket(diffSrc, evalDiff)]++;
      if (diffSrc !== 0) {
        sc.evalDiffN++;
        sc.evalDiffAbsSum += Math.abs(evalDiff);
        sc.rawDiffAbsSum += Math.abs(rawDiff);
      }

      this.game.corrN++;
      this.game.corrAbsSumTotal += absSum;
      this.game.corrValAbsTotal += cvAbs;
      if (warm === 0) this.game.corrColdNodes++;
      else if (warm === 2) this.game.corrWarmNodes++;
      if (diffSrc !== 0) {
        this.game.evalDiffN++;
        this.game.evalDiffAbsTotal += Math.abs(evalDiff);
      }
    }

    const pre = this.getPreCell(Math.min(depth, 24), nodeType, pBand, warm);
    pre.n++;
    this.game.preN++;
    const completed = exitAt >= 0;
    const subNodes = completed ? w[exitAt + 8] : 0;
    const preNodes = completed ? w[exitAt + 9] : 0;
    if (completed) {
      pre.completedN++;
      pre.subtreeNodes += subNodes;
      pre.preNodes += preNodes;
    }

    // Pre-loop pruning checks (skip excluded searches for RFP/Razor/NMP; exact fractional-budget mirror)
    let rfpFired = false;
    let razorCut = false;
    if (!pv && !excl) {
      // 1. RFP (fractional budget + continuous 2-ply and tempo-corrected 1-ply trend)
      if (p.RFP_DEPTH > 0 && budget <= p.RFP_DEPTH << 8 && pruneEval < MATE_IN_MAX) {
        const rfpBase = ((p.RFP_MARGIN + ((p.RFP_QUAD * budget) >> 8)) * budget) >> 8;
        const d2 = hasCorrRec && diffSrc !== 0 ? evalDiff : 0;
        const d1 = !parentCheck ? staticEval + parentStatic - (2 * p.TEMPO_MG + (24 - phase)) : 0;
        const t2 = Math.max(-64, Math.min(64, d2));
        const t1 = Math.max(-64, Math.min(64, d1));
        const rfpTrendDed = p.RFP_IMPROVING + ((t2 * p.RFP_TREND_D2 + t1 * p.RFP_TREND_D1) >> 6);
        const margin = Math.max(p.RFP_MARGIN_MIN, rfpBase - rfpTrendDed);
        const gap = pruneEval - beta - margin;
        rfpFired = gap >= 0;
        pre.rfpElig++;
        this.game.rfpElig++;
        if (rfpFired) {
          pre.rfpFire++;
          this.game.rfpFire++;
        }
        pre.rfpGap[vBin(gap)]++;
        if (completed && rfpFired !== (cutType === S.C_RFP)) {
          this.invariants.rfpMismatch++;
        }

        // Exact term flips on RFP
        const mNoQuad = Math.max(p.RFP_MARGIN_MIN, ((p.RFP_MARGIN * budget) >> 8) - rfpTrendDed);
        if (pruneEval - beta - mNoQuad >= 0 !== rfpFired) pre.rfpFlips[0]++;
        const mNoImp = Math.max(p.RFP_MARGIN_MIN, rfpBase);
        if (pruneEval - beta - mNoImp >= 0 !== rfpFired) pre.rfpFlips[1]++;
        if (staticEval - beta - margin >= 0 !== rfpFired) pre.rfpFlips[2]++;
        // Approximate removing correction history from staticEval (adjusting pruneEval when not TT-overridden)
        const noCorrEval = pruneEval === staticEval ? raw : pruneEval;
        if (noCorrEval - beta - margin >= 0 !== rfpFired) pre.rfpFlips[3]++;

        // Zero-search prediction: continuous evalDiff ramp in place of binary improving bonus
        if (hasCorrRec) {
          for (let si = 0; si < EVAL_DIFF_SLOPES.length; si++) {
            const slope = EVAL_DIFF_SLOPES[si];
            const bonus =
              diffSrc === 0
                ? p.RFP_IMPROVING
                : Math.max(-EVAL_DIFF_CLAMP, Math.min(EVAL_DIFF_CLAMP, Math.round(slope * evalDiff)));
            const altMargin = Math.max(p.RFP_MARGIN_MIN, rfpBase - bonus);
            const altFire = pruneEval - beta - altMargin >= 0;
            if (altFire && !rfpFired) pre.rfpEvalDiffFlips[si][0]++;
            else if (!altFire && rfpFired) pre.rfpEvalDiffFlips[si][1]++;
          }
          // Zero-search prediction: widen-only corrAbsSum margin increase
          for (let ci = 0; ci < CORR_WIDEN_SCALES.length; ci++) {
            const extra = (absSum * CORR_WIDEN_SCALES[ci]) >> 8;
            if (rfpFired && gap - extra < 0) pre.rfpCorrWidenRemoved[ci]++;
          }
        }
      }

      // 2. Razoring
      if (!rfpFired && p.RAZOR_DEPTH > 0 && budget <= p.RAZOR_DEPTH << 8) {
        pre.razorElig++;
        this.game.razorElig++;
        const trig = staticEval + ((p.RAZOR_MARGIN * budget) >> 8) <= alpha;
        if (trig) {
          pre.razorTrig++;
          this.game.razorTrig++;
          const isLower = hit && tBound === BOUND_LOWER;
          if (isLower) {
            pre.razorLowerBoundTrig++;
            this.game.razorLowerTrig++;
          }
          if (completed) {
            const didCut = cutType === S.C_RAZOR;
            const didFail = (preFlags & S.PF_RAZOR_FAIL) !== 0;
            if (!didCut && !didFail) this.invariants.razorMismatch++;
            if (didCut) {
              razorCut = true;
              pre.razorCut++;
              this.game.razorCut++;
              pre.razorPreNodes += preNodes;
              if (isLower) {
                pre.razorLowerBoundCut++;
                pre.razorLowerBoundNodes += preNodes;
              }
            } else {
              pre.razorFail++;
            }
          }
        } else if (completed && (cutType === S.C_RAZOR || (preFlags & S.PF_RAZOR_FAIL) !== 0)) {
          this.invariants.razorMismatch++;
        }
      }

      // 3. NMP
      if (
        !rfpFired &&
        !razorCut &&
        (p.NMP_CUT_NODE === 0 || cut) &&
        budget >= p.NMP_DEPTH << 8 &&
        !parentNull &&
        !gpNull &&
        hasPieces
      ) {
        pre.nmpElig++;
        this.game.nmpElig++;
        const gPruneMargin = pruneEval >= beta + p.NMP_EVAL_MARGIN;
        const gStaticEq = pruneEval >= staticEval;
        const gStaticGate =
          p.NMP_STATIC === 0 || staticEval >= beta + p.NMP_STATIC_BASE - ((p.NMP_STATIC_PER * budget) >> 8);
        const fire = gPruneMargin && gStaticEq && gStaticGate;
        if (!fire) {
          if (!gPruneMargin && gStaticEq && gStaticGate) pre.nmpBlockPruneMargin++;
          if (gPruneMargin && !gStaticEq && gStaticGate) pre.nmpBlockStaticEq++;
          if (gPruneMargin && gStaticEq && !gStaticGate) pre.nmpBlockStaticGate++;
        } else {
          pre.nmpFire++;
          this.game.nmpFire++;
          const evalPart = Math.trunc((pruneEval - beta) / p.NMP_EVAL_DIV);
          if (evalPart >= p.NMP_EVAL_MAX) {
            pre.nmpEvalCap++;
            this.game.nmpEvalCap++;
          } else if (evalPart <= 0) {
            pre.nmpEvalZero++;
          }
        }
        if (completed) {
          const loggedFire = cutType === S.C_NMP || (preFlags & S.PF_NMP_FAIL) !== 0;
          if (fire !== loggedFire) this.invariants.nmpMismatch++;
          if (cutType === S.C_NMP) {
            pre.nmpCut++;
            this.game.nmpCut++;
            pre.nmpPreNodes += preNodes;
          } else if ((preFlags & S.PF_NMP_FAIL) !== 0) {
            pre.nmpFail++;
          }
        }
      }
    }

    // 4. ProbCut (non-root, budget >= PROBCUT_DEPTH << 8, abs(beta) < MATE_IN_MAX, not cut by RFP/Razor/NMP)
    const stoppedEarly = cutType === S.C_RFP || cutType === S.C_RAZOR || cutType === S.C_NMP;
    if (!stoppedEarly && !root && budget >= p.PROBCUT_DEPTH << 8 && Math.abs(beta) < MATE_IN_MAX) {
      const probcutBeta = beta + p.PROBCUT_MARGIN;
      const pcTtDepth = Math.max(1, (budget - (p.PROBCUT_REDUCTION << 8)) >> 7);
      if (!(hit && tDepth >= pcTtDepth && tScore < probcutBeta)) {
        pre.probcutElig++;
        if ((preFlags & S.PF_PROBCUT_TRIED) !== 0) pre.probcutTried++;
        if (cutType === S.C_PROBCUT) {
          pre.probcutCut++;
          this.game.probcutCut++;
        }
      }
    }

    // 5. IIR (after ProbCut, !excl, pv || cut, budget >= IIR_DEPTH << 8)
    if (!stoppedEarly && cutType !== S.C_PROBCUT && !excl && (pv || cut) && budget >= p.IIR_DEPTH << 8) {
      pre.iirElig++;
      const fire = !hasTMove;
      if (fire) {
        pre.iirFire++;
        this.game.iirFire++;
      }
      if (completed && fire !== ((preFlags & S.PF_IIR) !== 0)) {
        this.invariants.iirMismatch++;
      }
    }
  }

  private ingestLmrWork(w: Int32Array, lwAt: number, words: number): void {
    const lmrAt = w[lwAt + 1];
    if (lmrAt < 0 || lmrAt + 12 > words || w[lmrAt] !== S.K_LMR) {
      this.invariants.unattributedLmrSum++;
      return;
    }
    const p = this.params;
    const w1 = w[lmrAt + 1];
    const depth = w1 & 255;
    const played = (w1 >>> 8) & 255;
    const flags = w[lmrAt + 3];
    const noisy = (flags & S.L_NOISY) !== 0;
    const pv = (flags & S.L_PV) !== 0;
    const ttPv = (flags & S.L_TT_PV) !== 0;
    const improving = (flags & S.L_IMPROVING) !== 0;
    const cut = (flags & S.L_CUT) !== 0;
    const ttNoisy = (flags & S.L_TT_NOISY) !== 0;
    const w4 = w[lmrAt + 4];
    const fhCount = w4 >>> 16;
    const sumLogged = w[lmrAt + 5];
    const histTermLogged = w[lmrAt + 6];
    const hist = w[lmrAt + 7];
    const rLogged = w[lmrAt + 8];
    const outBits = w[lmrAt + 11];

    const redNodes = w[lwAt + 3];
    const moveNodes = w[lwAt + 5];
    const w6 = w[lwAt + 6];
    const phase = w6 & 31;
    const wasStopped = (w6 & 32) !== 0;
    const baseNewDepth = w[lwAt + 8];
    const bestBefore = w[lwAt + 9];
    const redScore = w[lwAt + 10];
    const resNodes = rLogged > 0 && (outBits & S.O_RESEARCH) !== 0 ? Math.max(0, moveNodes - redNodes) : 0;

    // Exact recomputation of the non-score budget-step terms
    const j = Math.min(Math.max(1, played - 1), 63);
    const tBase = noisy
      ? p.BUDGET_NOISY_BASE + ((p.BUDGET_NOISY_SCALE * this.budgetTbl.log2[j]) >> 8) - 256
      : p.BUDGET_BASE + ((p.BUDGET_RANK_SCALE * this.budgetTbl.log2[j]) >> 8) - 256;
    const tTtNoisy = !noisy && ttNoisy ? p.BUDGET_TT_NOISY : 0;
    const histCap = p.BUDGET_HIST_MAX << 8;
    const histStep = noisy ? p.BUDGET_NOISY_HIST_STEP : p.BUDGET_HIST_STEP;
    const histTermCalc = Math.max(-histCap, Math.min(histCap, (histStep * hist) >> 8));
    const tHist = -histTermCalc;
    const tNonPv = !pv && !(p.LMR_TT_PV !== 0 && ttPv) ? p.BUDGET_NON_PV : 0;
    const tNotImp = !improving ? p.BUDGET_NOT_IMP : 0;
    const tCut = cut ? p.BUDGET_CUT : 0;
    const tFailHigh = fhCount > p.BUDGET_FH_COUNT ? p.BUDGET_FAIL_HIGH : 0;

    const termVals = [tBase, tTtNoisy, tHist, tNonPv, tNotImp, tCut, tFailHigh];
    if (histTermCalc !== histTermLogged) this.invariants.lmrHistMismatch++;

    if (!wasStopped && rLogged > 0 && (outBits & S.O_BEAT) !== 0) {
      const wantDeeper = redScore > bestBefore + p.LMR_DEEPER;
      const wantShallower = !wantDeeper && baseNewDepth > 1 && redScore < bestBefore + p.LMR_SHALLOWER * baseNewDepth;
      if (wantDeeper !== ((outBits & S.O_DEEPER) !== 0) || wantShallower !== ((outBits & S.O_SHALLOWER) !== 0)) {
        this.invariants.lmrResDepthMismatch++;
      }
    }

    const nodeType = pv ? 0 : cut ? 1 : 2;
    const pBand = phaseBand(phase);
    const cell = this.getLmrCell(Math.min(depth, 24), nodeType, ttPv ? 1 : 0, noisy ? 1 : 0, pBand);
    cell.n++;
    cell.sumR += sumLogged;
    cell.redPly += rLogged;
    cell.redN += redNodes;
    cell.resN += resNodes;
    cell.moveN += moveNodes;
    if (rLogged > 0) cell.reduced++;
    if ((outBits & S.O_BEAT) !== 0) cell.beat++;
    if ((outBits & S.O_RESEARCH) !== 0) cell.reSearch++;
    if ((outBits & S.O_DEEPER) !== 0) cell.deeper++;
    if ((outBits & S.O_SHALLOWER) !== 0) cell.shallower++;

    const maxR = Math.max(0, depth);
    const atFloor = rLogged <= 0;
    const atCap = sumLogged >> 8 >= maxR;
    if (atFloor) cell.atFloor++;
    if (atCap) cell.atCap++;
    if (histTermCalc >= histCap) cell.histClampedPos++;
    else if (histTermCalc <= -histCap) cell.histClampedNeg++;
    cell.histAbsSum += Math.abs(hist);

    // Distance to increase r by +1 (`up`) and decrease r by -1 (`down`)
    if (atCap) {
      cell.up[R_BIN_SAT]++;
    } else {
      const needUp = (rLogged + 1) * 256 - sumLogged;
      cell.up[needUp >= 256 ? R_BIN_OVER : Math.max(0, Math.floor(needUp / R_BIN_WIDTH))]++;
    }
    if (atFloor) {
      cell.down[R_BIN_SAT]++;
    } else {
      const needDown = sumLogged - rLogged * 256 + 1;
      cell.down[needDown >= 256 ? R_BIN_OVER : Math.max(0, Math.floor(needDown / R_BIN_WIDTH))]++;
    }

    for (let t = 0; t < termVals.length; t++) {
      const tv = termVals[t];
      const row = cell.terms[t];
      row[0] += tv;
      row[1] += Math.abs(tv);
      if (tv !== 0) {
        const rWithout = Math.min(maxR, Math.max((sumLogged - tv) >> 8, 0));
        if (rWithout !== rLogged) {
          row[2] += rLogged - rWithout;
          row[3]++;
          row[4] += redNodes;
        }
      }
    }

    this.game.lmrN++;
    this.game.lmrRedPly += rLogged;
    this.game.lmrRedN += redNodes;
    this.game.lmrResN += resNodes;
    if (atFloor) this.game.lmrAtFloor++;
    if (atCap) this.game.lmrAtCap++;
    if (Math.abs(histTermCalc) >= histCap) this.game.lmrHistClamped++;
    this.game.lmrHistAbsSum += Math.abs(hist);
  }

  private ingestSingular(w: Int32Array, at: number): void {
    const p = this.params;
    const w2 = w[at + 2];
    const depth = w2 & 127;
    const phase = (w2 >>> 14) & 31;
    const flags = (w2 >>> 19) & 63;
    const extLogged = ((w2 >>> 25) & 15) - 8;
    const pv = (flags & S.SEF_PV) !== 0;
    const cut = (flags & S.SEF_CUT) !== 0;
    const ttPv = (flags & S.SEF_TT_PV) !== 0;
    const tNoisy = (flags & S.SEF_TT_NOISY) !== 0;
    const multicutLogged = (flags & S.SEF_MULTICUT) !== 0;

    const tScore = w[at + 3];
    const sBetaLogged = w[at + 4];
    const sv = w[at + 5];
    const alpha = w[at + 6];
    const beta = w[at + 7];
    const exclNodes = w[at + 9];

    // Fail-closed recomputation (fractional budget + fail-soft multicut)
    const rawBudget = w[at + 10] >>> 8;
    const budget = rawBudget > 0 ? rawBudget : depth << 8;
    const sBetaCalc = tScore - Math.trunc(((p.SE_MARGIN * budget) >> 8) / p.SE_MARGIN_DIV);
    if (sBetaCalc !== sBetaLogged) this.invariants.seBetaMismatch++;

    let multicutCalc = false;
    let extCalc = 0;
    let outIdx = 7; // zero
    if (sv < sBetaLogged) {
      if (!pv && sBetaLogged - sv > p.SE_DOUBLE_MARGIN) {
        extCalc = !tNoisy && sBetaLogged - sv > p.SE_TRIPLE_MARGIN ? 3 : 2;
        outIdx = extCalc === 3 ? 2 : 1;
      } else {
        extCalc = 1;
        outIdx = 0;
      }
    } else if (sv >= beta && Math.abs(sv) < MATE_IN_MAX) {
      multicutCalc = true;
      extCalc = 0;
      outIdx = 3;
    } else if (tScore >= beta) {
      extCalc = -1;
      outIdx = 4;
    } else if (cut) {
      extCalc = -p.SE_NEG_CUT;
      outIdx = 5;
    } else if (tScore <= alpha) {
      extCalc = -p.SE_NEG_ALPHA;
      outIdx = 6;
    }
    if (multicutCalc !== multicutLogged || extCalc !== extLogged) {
      this.invariants.seExtMismatch++;
    }

    const nodeType = pv ? 0 : cut ? 1 : 2;
    const cell = this.getSeCell(Math.min(depth, 24), nodeType, ttPv ? 1 : 0, tNoisy ? 1 : 0, phaseBand(phase));
    cell.n++;
    cell.exclN += exclNodes;
    cell.out[outIdx]++;
    const singGap = sBetaLogged - sv;
    cell.gapSingular[vBin(singGap)]++;
    if (sv < sBetaLogged) {
      cell.singular++;
      cell.gapSingularSum += singGap;
      cell.gapDouble[vBin(singGap - p.SE_DOUBLE_MARGIN)]++;
      cell.gapTriple[vBin(singGap - p.SE_TRIPLE_MARGIN)]++;
    }

    this.game.seN++;
    if (sv < sBetaLogged) this.game.seSingular++;
    this.game.seExclN += exclNodes;
    if (outIdx === 0) this.game.seExt1++;
    else if (outIdx === 1) this.game.seExt2++;
    else if (outIdx === 2) this.game.seExt3++;
    else if (outIdx === 3) this.game.seMulticut++;
  }

  private ingestShadow(w: Int32Array, at: number, words: number): void {
    const entryAt = w[at + 1];
    const w2 = w[at + 2];
    const site = w2 & 15;
    const depth = (w2 >>> 4) & 63;
    const sFlags = (w2 >>> 12) & 255;
    const alpha = w[at + 4];
    const beta = w[at + 5];
    const shadowScore = w[at + 6];
    const shadowNodes = w[at + 7];
    const actualScore = w[at + 8];

    let phase = 1;
    let warm = 0;
    let improving = 0;
    let cut = 0;
    let edBin = 0;
    let caBin = 0;
    let ttLower = 0;
    if (entryAt >= 0 && entryAt + 12 <= words && w[entryAt] === S.K_NODE_ENTRY) {
      const f1 = w[entryAt + 1];
      cut = (f1 & 4) !== 0 ? 1 : 0;
      const hit = (f1 & 8) !== 0;
      const tBound = (f1 >>> 4) & 3;
      ttLower = hit && tBound === BOUND_LOWER ? 1 : 0;
      improving = (f1 & 128) !== 0 ? 1 : 0;
      phase = phaseBand(w[entryAt + 10] & 31);
      const cAt = entryAt + 12;
      if (cAt + 12 <= words && w[cAt] === S.K_NODE_CORR && w[cAt + 1] === entryAt) {
        const absSum = w[cAt + 2];
        const meta = w[cAt + 4];
        warm = warmthBand(meta & 7);
        const diffSrc = (meta >>> 5) & 3;
        edBin = evalDiffBucket(diffSrc, w[cAt + 5]);
        caBin = corrAbsBucket(absSum);
      }
    } else if (entryAt >= 0) {
      this.invariants.shadowOrphans++;
    }

    const capped = (sFlags & S.SF_CAPPED) !== 0;
    const absorbed = (sFlags & S.SF_ABSORBED) !== 0;
    let isErr = false;
    let isSevere = false;
    let bp = 0;
    if (!capped && !absorbed) {
      if (site === S.SH_RFP || site === S.SH_RAZOR || site === S.SH_NMP || site === S.SH_PROBCUT) {
        if (actualScore >= beta && shadowScore < beta) {
          isErr = true;
          if (shadowScore <= alpha) isSevere = true;
          bp = Math.max(0, wdl(beta) - wdl(shadowScore)) * 10000;
        } else if (actualScore <= alpha && shadowScore > alpha) {
          isErr = true;
          if (shadowScore >= beta) isSevere = true;
          bp = Math.max(0, wdl(shadowScore) - wdl(alpha)) * 10000;
        }
      } else if ((sFlags & S.SF_BEAT_ALPHA) !== 0) {
        isErr = true;
        if ((sFlags & S.SF_BEAT_BETA) !== 0) isSevere = true;
        bp = Math.max(0, wdl(shadowScore) - wdl(alpha)) * 10000;
      }
    }

    const cell = this.getShadowCell(site, depthBandOf(depth), phase, warm, improving, cut, edBin, caBin, ttLower);
    cell.b.n++;
    if (capped) cell.b.capped++;
    if (absorbed) cell.b.absorbed++;
    if (isErr) cell.b.errors++;
    if (isSevere) cell.b.severeErrors++;
    cell.b.shadowNodes += shadowNodes;
    cell.b.wdlBpSum += bp;

    if (site === S.SH_RFP) {
      this.game.shRfpN++;
      if (isErr) this.game.shRfpErr++;
      this.game.shRfpBp += bp;
      this.game.shRfpNodes += shadowNodes;
    } else if (site === S.SH_RAZOR) {
      this.game.shRazorN++;
      if (isErr) this.game.shRazorErr++;
      this.game.shRazorBp += bp;
      this.game.shRazorNodes += shadowNodes;
    }
  }

  /** exports this unit's compact serializable ledger slice (sent from worker thread to main) */
  exportUnit(): UnitLedgerSlice {
    return {
      invariants: this.invariants,
      lmr: [...this.lmrMap.values()],
      se: [...this.seMap.values()],
      pre: [...this.preMap.values()],
      state: [...this.stateMap.values()],
      shadow: [...this.shadowMap.values()],
      game: this.game,
    };
  }
}

export interface UnitLedgerSlice {
  invariants: LedgerInvariants;
  lmr: LmrCell[];
  se: SeCell[];
  pre: PreCell[];
  state: StateCell[];
  shadow: ShadowCell[];
  game: GameRollup;
}

// ---------------------------------------------------------------- merging

function addVec(dst: number[], src: number[]): void {
  for (let i = 0; i < src.length; i++) dst[i] += src[i];
}

/** merges ordered per-unit ledger slices into a single LedgerData object */
export function mergeLedgerSlices(meta: LedgerMeta, params: SearchParams, slices: UnitLedgerSlice[]): LedgerData {
  const inv: LedgerInvariants = {
    unattributedLmrSum: 0,
    lmrHistMismatch: 0,
    lmrRMismatch: 0,
    lmrResDepthMismatch: 0,
    lmrWorkPair: [0, 0],
    seBetaMismatch: 0,
    seExtMismatch: 0,
    rfpMismatch: 0,
    razorMismatch: 0,
    nmpMismatch: 0,
    iirMismatch: 0,
    nodeCorrPair: [0, 0],
    shadowOrphans: 0,
  };
  const lmrMap = new Map<string, LmrCell>();
  const seMap = new Map<string, SeCell>();
  const preMap = new Map<string, PreCell>();
  const stateMap = new Map<string, StateCell>();
  const shadowMap = new Map<string, ShadowCell>();
  const games: GameRollup[] = [];

  for (const sl of slices) {
    const si = sl.invariants;
    inv.unattributedLmrSum += si.unattributedLmrSum;
    inv.lmrHistMismatch += si.lmrHistMismatch;
    inv.lmrRMismatch += si.lmrRMismatch;
    inv.lmrResDepthMismatch += si.lmrResDepthMismatch;
    inv.lmrWorkPair[0] += si.lmrWorkPair[0];
    inv.lmrWorkPair[1] += si.lmrWorkPair[1];
    inv.seBetaMismatch += si.seBetaMismatch;
    inv.seExtMismatch += si.seExtMismatch;
    inv.rfpMismatch += si.rfpMismatch;
    inv.razorMismatch += si.razorMismatch;
    inv.nmpMismatch += si.nmpMismatch;
    inv.iirMismatch += si.iirMismatch;
    inv.nodeCorrPair[0] += si.nodeCorrPair[0];
    inv.nodeCorrPair[1] += si.nodeCorrPair[1];
    inv.shadowOrphans += si.shadowOrphans;
    games.push(sl.game);

    for (const c of sl.lmr) {
      const k = `${c.depth},${c.type},${c.ttPv},${c.noisy},${c.phase}`;
      const dst = lmrMap.get(k);
      if (!dst) {
        lmrMap.set(k, {
          ...c,
          terms: c.terms.map((r) => [...r] as LmrTermRow),
          up: [...c.up],
          down: [...c.down],
        });
      } else {
        dst.n += c.n;
        dst.sumR += c.sumR;
        dst.redPly += c.redPly;
        dst.redN += c.redN;
        dst.resN += c.resN;
        dst.moveN += c.moveN;
        dst.reduced += c.reduced;
        dst.beat += c.beat;
        dst.reSearch += c.reSearch;
        dst.deeper += c.deeper;
        dst.shallower += c.shallower;
        dst.atFloor += c.atFloor;
        dst.atCap += c.atCap;
        dst.histClampedPos += c.histClampedPos;
        dst.histClampedNeg += c.histClampedNeg;
        dst.histAbsSum += c.histAbsSum;
        for (let t = 0; t < c.terms.length; t++) addVec(dst.terms[t], c.terms[t]);
        addVec(dst.up, c.up);
        addVec(dst.down, c.down);
      }
    }

    for (const c of sl.se) {
      const k = `${c.depth},${c.type},${c.ttPv},${c.tNoisy},${c.phase}`;
      const dst = seMap.get(k);
      if (!dst) {
        seMap.set(k, {
          ...c,
          out: [...c.out],
          gapDouble: [...c.gapDouble],
          gapTriple: [...c.gapTriple],
          gapSingular: [...c.gapSingular],
        });
      } else {
        dst.n += c.n;
        dst.singular += c.singular;
        dst.exclN += c.exclN;
        addVec(dst.out, c.out);
        dst.doubleCapHits += c.doubleCapHits;
        dst.gapSingularSum += c.gapSingularSum;
        addVec(dst.gapDouble, c.gapDouble);
        addVec(dst.gapTriple, c.gapTriple);
        addVec(dst.gapSingular, c.gapSingular);
      }
    }

    for (const c of sl.pre) {
      const k = `${c.depth},${c.type},${c.phase},${c.warmth}`;
      const dst = preMap.get(k);
      if (!dst) {
        preMap.set(k, {
          ...c,
          rfpFlips: [...c.rfpFlips],
          rfpGap: [...c.rfpGap],
          rfpEvalDiffFlips: c.rfpEvalDiffFlips.map((p) => [p[0], p[1]]),
          rfpCorrWidenRemoved: [...c.rfpCorrWidenRemoved],
        });
      } else {
        dst.n += c.n;
        dst.completedN += c.completedN;
        dst.subtreeNodes += c.subtreeNodes;
        dst.preNodes += c.preNodes;
        dst.rfpElig += c.rfpElig;
        dst.rfpFire += c.rfpFire;
        addVec(dst.rfpFlips, c.rfpFlips);
        addVec(dst.rfpGap, c.rfpGap);
        for (let j = 0; j < c.rfpEvalDiffFlips.length; j++) {
          dst.rfpEvalDiffFlips[j][0] += c.rfpEvalDiffFlips[j][0];
          dst.rfpEvalDiffFlips[j][1] += c.rfpEvalDiffFlips[j][1];
        }
        addVec(dst.rfpCorrWidenRemoved, c.rfpCorrWidenRemoved);
        dst.razorElig += c.razorElig;
        dst.razorTrig += c.razorTrig;
        dst.razorCut += c.razorCut;
        dst.razorFail += c.razorFail;
        dst.razorDrop += c.razorDrop;
        dst.razorPreNodes += c.razorPreNodes;
        dst.razorLowerBoundTrig += c.razorLowerBoundTrig;
        dst.razorLowerBoundCut += c.razorLowerBoundCut;
        dst.razorLowerBoundNodes += c.razorLowerBoundNodes;
        dst.nmpElig += c.nmpElig;
        dst.nmpFire += c.nmpFire;
        dst.nmpCut += c.nmpCut;
        dst.nmpFail += c.nmpFail;
        dst.nmpPreNodes += c.nmpPreNodes;
        dst.nmpEvalCap += c.nmpEvalCap;
        dst.nmpEvalZero += c.nmpEvalZero;
        dst.nmpBlockPruneMargin += c.nmpBlockPruneMargin;
        dst.nmpBlockStaticEq += c.nmpBlockStaticEq;
        dst.nmpBlockStaticGate += c.nmpBlockStaticGate;
        dst.nmpNearMargin += c.nmpNearMargin;
        dst.probcutElig += c.probcutElig;
        dst.probcutTried += c.probcutTried;
        dst.probcutCut += c.probcutCut;
        dst.iirElig += c.iirElig;
        dst.iirFire += c.iirFire;
      }
    }

    for (const c of sl.state) {
      const k = `${c.depthBand},${c.phase}`;
      const dst = stateMap.get(k);
      if (!dst) {
        stateMap.set(k, {
          ...c,
          corrAbsHist: [...c.corrAbsHist],
          corrValHist: [...c.corrValHist],
          evalDiffHist: [...c.evalDiffHist],
        });
      } else {
        dst.n += c.n;
        dst.coldNodes += c.coldNodes;
        dst.warmingNodes += c.warmingNodes;
        dst.warmNodes += c.warmNodes;
        dst.contWarmNodes += c.contWarmNodes;
        dst.hasContNodes += c.hasContNodes;
        dst.corrValAbsSum += c.corrValAbsSum;
        dst.corrAbsSumTotal += c.corrAbsSumTotal;
        dst.corrFastAbsTotal += c.corrFastAbsTotal;
        dst.corrPawnAbs += c.corrPawnAbs;
        dst.corrNonPawnAbs += c.corrNonPawnAbs;
        dst.corrMinorAbs += c.corrMinorAbs;
        dst.corrMajorAbs += c.corrMajorAbs;
        dst.corrContAbs += c.corrContAbs;
        dst.evalDiffN += c.evalDiffN;
        dst.evalDiffAbsSum += c.evalDiffAbsSum;
        dst.rawDiffAbsSum += c.rawDiffAbsSum;
        addVec(dst.corrAbsHist, c.corrAbsHist);
        addVec(dst.corrValHist, c.corrValHist);
        addVec(dst.evalDiffHist, c.evalDiffHist);
      }
    }

    for (const c of sl.shadow) {
      const k = [
        c.site,
        c.depthBand,
        c.phase,
        c.warmth,
        c.improving,
        c.cut,
        c.evalDiffBin,
        c.corrAbsBin,
        c.ttLower,
      ].join(",");
      const dst = shadowMap.get(k);
      if (!dst) {
        shadowMap.set(k, { ...c, b: { ...c.b } });
      } else {
        dst.b.n += c.b.n;
        dst.b.capped += c.b.capped;
        dst.b.absorbed += c.b.absorbed;
        dst.b.errors += c.b.errors;
        dst.b.severeErrors += c.b.severeErrors;
        dst.b.shadowNodes += c.b.shadowNodes;
        dst.b.wdlBpSum += c.b.wdlBpSum;
      }
    }
  }

  return {
    meta,
    params,
    invariants: inv,
    lmrTerms: [...LMR_TERMS],
    seOutcomes: [...SE_OUTCOMES],
    preRfpTerms: [...PRE_RFP_TERMS],
    lmr: [...lmrMap.values()],
    se: [...seMap.values()],
    pre: [...preMap.values()],
    state: [...stateMap.values()],
    shadow: [...shadowMap.values()],
    games,
  };
}
