/**
 * The Ratchet engine's search: iterative deepening with aspiration windows, a
 * principal variation search, and a quiescence search. Scores are for the side
 * to move, in the engine's unit; a mate in n plies is MATE - n.
 *
 * Non-PV nodes cut on a TT bound of enough depth, and on nothing less (boundCuts).
 * The static eval is the raw eval plus the correction history (correction.ts); the
 * TT stores the raw one. Each pruning, reduction and extension names its origin
 * where it is applied. The window gate (test/window.ts) reads the search's exact
 * layer through searchWindow.
 */
import { BISHOP, KING, KNIGHT, MAX_MOVES, MAX_PLY, PAWN, QUEEN, ROOK, movePromo } from "../../core/constants";
import { generateCaptures, generateMoves } from "../../core/movegen";
import { bb, halfmove, hash, inCheck, isRepetition, make, ply, side, unmake } from "../../core/position";
import { contSlot, correction, fillCorrRecord, updateCorrection } from "./correction";
import { upcomingRepetition } from "./cycle";
import { UNITS_PER_CP, evalCached } from "./eval";
import {
  bonusAt,
  butterfly,
  butterflyIndex,
  captureHist,
  captureThreatsAt,
  clampHist,
  contHist,
  gravity,
  gravityFrom,
  killers,
  malusAt,
  pawnHist,
  pawnHistIndex,
  threatsAt,
} from "./history";
import {
  MOVES,
  SCORES,
  STAGE_BAD_NOISY,
  STAGE_GOOD_NOISY,
  STAGE_KILLER,
  STAGE_QUIET,
  STAGE_TT,
  TT_SCORE,
  badNoisyRemaining,
  captureIndex,
  captureScore,
  initPicker,
  isNoisy,
  nextMove,
  pickBest,
  pickedStage,
  pieceTo,
  quietRemaining,
  quietScore,
  resumeAfterTT,
  victimOf,
} from "./movepick";
import {
  C_MULTICUT,
  C_NMP,
  C_NONE,
  C_NO_MOVES,
  C_PROBCUT,
  C_RAZOR,
  C_RFP,
  K_LMR,
  K_LMR_WORK,
  K_MOVE_PRUNE,
  K_NODE_CORR,
  K_NODE_ENTRY,
  K_NODE_EXIT,
  K_QUIET_BEST,
  K_QUIET_REDUCED,
  K_QUIET_TRIED,
  K_REWARD_CONT,
  K_REWARD_QUIET,
  K_SINGULAR,
  L_CUT,
  L_FAIL_HIGH,
  L_GIVES_CHECK,
  L_IMPROVING,
  L_NOISY,
  L_PV,
  L_ROOT,
  L_TT_NOISY,
  L_TT_PV,
  ME_BAD_NOISY_FUT,
  ME_CHECK,
  ME_CUT,
  ME_FUT,
  ME_GIVES_CHECK,
  ME_HIST,
  ME_IMPROVING,
  ME_LMP,
  ME_NOISY,
  ME_PV,
  ME_SEE,
  ME_TT_ADJ,
  MO_BEAT_ALPHA,
  MO_BEAT_BEST,
  MO_BEAT_BETA,
  MO_EXTENDED,
  MO_REDUCED,
  MO_RESEARCH,
  MP_BAD_NOISY_FUT,
  MP_FUTILITY,
  MP_HIST_PRUNE,
  MP_LMP,
  MP_SEARCHED,
  MP_SEE_NOISY,
  MP_SEE_QUIET,
  O_ABOVE_ALPHA,
  O_AT_BETA,
  O_BEAT,
  O_DEEPER,
  O_PV_SEARCH,
  O_REDUCED,
  O_RESEARCH,
  O_RESEARCH_BEAT,
  O_SHALLOWER,
  PF_IIR,
  PF_NMP_FAIL,
  PF_PROBCUT_TRIED,
  PF_RAZOR_DROP,
  PF_RAZOR_FAIL,
  Q_PROBE,
  SEF_CHECK,
  SEF_CUT,
  SEF_MULTICUT,
  SEF_PV,
  SEF_TT_NOISY,
  SEF_TT_PV,
  SH_BAD_NOISY_FUT,
  SH_FUTILITY,
  SH_HIST_PRUNE,
  SH_LMP,
  SH_LOOP_CUT,
  SH_NMP,
  SH_PROBCUT,
  SH_RAZOR,
  SH_RFP,
  SH_SEE_NOISY,
  SH_SEE_QUIET,
  S_BAD_NOISY_FUT,
  S_CUT_STAGE,
  S_FUTILITY,
  S_HIST_PRUNE,
  S_IIR,
  S_LMP,
  S_LMR_DEEPER,
  S_LMR_HISTORY,
  S_LMR_NOISY,
  S_LMR_QUIET,
  S_LMR_RESEARCH,
  S_LMR_SHALLOWER,
  S_LMR_TERM,
  S_NMP,
  S_NMP_CUT,
  S_PROBCUT,
  S_RAZOR,
  S_RAZOR_CUT,
  S_RFP,
  S_SEE_NOISY,
  S_SEE_QUIET,
  S_TT_CHECK,
  S_TT_CUT_EXACT,
  S_TT_CUT_HIGH,
  S_TT_CUT_LOW,
  S_TT_CUT_SURPLUS,
  S_TT_PROBE,
  S_TT_QS,
  T_ALPHA_RAISE,
  T_CUT_NODE,
  T_EARLY_STAGE,
  T_FAIL_HIGH,
  T_NON_PV,
  T_NOT_IMPROVING,
  T_TT_NOISY,
  X_BEST_ORD,
  X_BEST_STAGE,
  X_BUTTERFLY,
  X_GEN,
  X_LMR,
  X_LMR_BITS,
  X_LMR_RED,
  X_LMR_RES,
  X_LMR_SCORE,
  X_MOVE_PRUNE,
  X_NESTED,
  X_NODE,
  X_NODE_NMP_SCORE,
  X_NODE_PRE_NODES,
  X_PAWN,
  X_SE_START,
  X_STAGE_QUIETS,
} from "./stats-slots";
import {
  ASP_DELTA,
  ASP_DEPTH,
  BAD_NOISY_FUT_DEPTH,
  BAD_NOISY_FUT_MARGIN,
  CHECK_EXT,
  CONT6,
  CORR_CONT,
  DRAW_JITTER,
  FUT_BASE,
  FUT_DEPTH,
  FUT_HISTORY,
  FUT_PER_DEPTH,
  HIST_ALPHA_BONUS,
  HIST_DEEP_MARGIN,
  HIST_PRIOR_BONUS_DEPTH,
  HIST_PRIOR_MALUS,
  HIST_PRUNE_DEPTH,
  HIST_PRUNE_LIMIT,
  IIR_DEPTH,
  LMP_BASE,
  LMP_DEPTH,
  LMP_IMPROVING_BASE,
  LMP_IMPROVING_PER_DEPTH,
  LMP_IMPROVING_PER_DEPTH_SQ,
  LMP_PER_DEPTH,
  LMP_PER_DEPTH_SQ,
  LMR_ALPHA_RAISE,
  LMR_BASE,
  LMR_CONT_UPDATE,
  LMR_CUT_NODE,
  LMR_DEEPER,
  LMR_DIV,
  LMR_EARLY_STAGE,
  LMR_FAIL_HIGH,
  LMR_FAIL_HIGH_COUNT,
  LMR_HISTORY_DIV,
  LMR_HISTORY_MAX,
  LMR_HISTORY_STEP,
  LMR_MIN_DEPTH,
  LMR_NOISY_BASE,
  LMR_NOISY_DIV,
  LMR_NOISY_HISTORY_DIV,
  LMR_NOISY_MIN_DEPTH,
  LMR_NON_PV,
  LMR_NOT_IMPROVING,
  LMR_SHALLOWER,
  LMR_TT_NOISY,
  LMR_TT_PV,
  MAT_EG,
  NMP_BASE,
  NMP_CUT_NODE,
  NMP_DEPTH,
  NMP_DEPTH_MUL,
  NMP_EVAL_DIV,
  NMP_EVAL_MARGIN,
  NMP_EVAL_MAX,
  NMP_STATIC,
  NMP_STATIC_BASE,
  NMP_STATIC_PER,
  PAWN_HISTORY,
  PROBCUT_DEPTH,
  PROBCUT_MARGIN,
  PROBCUT_REDUCTION,
  PRUNE_BASE,
  PRUNE_DIV,
  QS_DELTA,
  QS_EVASIONS,
  QS_SEE,
  RAZOR_DEPTH,
  RAZOR_DROP,
  RAZOR_MARGIN,
  RAZOR_QS_DEPTH,
  RFP_DEPTH,
  RFP_IMPROVING,
  RFP_MARGIN,
  RFP_QUAD,
  SEE_DEPTH,
  SEE_HISTORY,
  SEE_NOISY,
  SEE_QUIET,
  SE_DEPTH,
  SE_DOUBLE_MARGIN,
  SE_DOUBLE_MAX,
  SE_MARGIN,
  SE_MARGIN_DIV,
  SE_NEG_ALPHA,
  SE_NEG_CUT,
  SE_SEARCH_ADD,
  SE_TRIPLE_MARGIN,
  SE_TT_DEPTH,
  TT_CUT_NODE,
  UPCOMING_REP,
} from "./params";
import { KB_BASE_EG } from "./psq-tables";
import { seeGe } from "./see";
import { doMove, doNull, majorKey, minorKey, nonPawnKey, pawnKey, undoMove, undoNull } from "./state";
import { mayContinue, mustStop } from "./time";
import {
  BOUND_EXACT,
  BOUND_LOWER,
  BOUND_UPPER,
  ttEntryBound,
  ttEntryDepth,
  ttEntryEval,
  ttEntryMove,
  ttEntryPv,
  ttEntryScore,
  ttMoveOf,
  ttNewSearch,
  ttProbe,
  ttStore,
} from "./tt";
import { hostIteration } from "../../core/host";

export const MATE = 32000;
/** scores beyond this are mates */
export const MATE_IN_MAX = MATE - 256;
export const INF = 32001;
/** no static eval: the node is in check; it fits the TT's i16 */
const EVAL_NONE = -32767;
/** the deepest iteration; the core's ply stack holds MAX_PLY */
export const MAX_DEPTH = 100;
/** the search stops descending this many plies short of the core's stack */
const PLY_GUARD = MAX_PLY - 8;

// ---------------------------------------------------------------- search stack

/** the stack is indexed by ply + SS, so a node reads the six plies above the root */
export const SS = 6;
/** the move made at a ply, NULL_MOVE for a null move, 0 above the root */
export const ssMove = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + SS + 1)));
/** the continuation-history row of the move made at a ply, -1 for none */
export const ssCont = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + SS + 1)));
/** the corrected static eval, EVAL_NONE in check */
export const ssStatic = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + SS + 1)));
/** the raw static eval, the one the TT stores */
export const ssRaw = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + SS + 1)));
/** double extensions on the line to a ply, Stash f91e750 double_extensions. Feature: Singular_Extensions. */
export const ssDouble = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + SS + 1)));
/**
 * Per ply, the number of the move made there when it is quiet, 1 for the node's
 * first move, else 0: what the child reads of its parent's move.
 */
export const ssQuietNumber = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + SS + 1)));
/**
 * How many of a ply's nodes have failed high since their parent's move loop
 * began; a node reads its children's count (Clockwork 641d9f5 fail_high_count).
 * Feature: Late_Move_Reductions.
 */
export const ssFailHigh = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + 2)));
/** the move a ply's singular search leaves out, 0 for none */
const excludedAt = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + 1)));
/** the iteration's depth, which bounds extensions (Stash f91e750 root_depth). Feature: Extensions. */
let rootDepth = 0;
/**
 * mixed into the key of a node searched with a move left out, so its TT entries
 * are its own; Ratchet's multiplier, since the TT checks the key's top bits (tt.ts
 * fragmentOf), which Stash f91e750 search's excluded_move << 16 leaves alone.
 * Feature: Singular_Extensions.
 */
const EXCLUDED_MIX: u64 = 0x9e3779b97f4a7c15;
const NULL_MOVE = 1 << 30;

/** the triangular PV: row p holds the line from ply p, to pvLen[p] */
const pvTable = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY * MAX_PLY));
const pvLen = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + 1)));

/** the moves each ply has searched, for the history malus */
export const QUIETS_MAX = 64;
const CAPTURES_MAX = 32;
export const quietsTried = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY * QUIETS_MAX));
const capturesTried = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY * CAPTURES_MAX));

/** ln(i) * 1024, rounded: shadow-probe and initSearch's pruning/LMR tables read it */
export const LN = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 64));
/** precomputed pruning reduction and LMR base sums by (min(depth, 63) << 6) | min(played, 63) */
const PRUNE_RED = changetype<StaticArray<i16>>(memory.data(sizeof<i16>() * 64 * 64));
const LMR_QUIET_TBL = changetype<StaticArray<i16>>(memory.data(sizeof<i16>() * 64 * 64));
const LMR_NOISY_TBL = changetype<StaticArray<i16>>(memory.data(sizeof<i16>() * 64 * 64));

/**
 * late move pruning's move count by depth, not improving then improving, from the LMP_ values in params.ts. A row has
 * a fixed size and is filled whole, because a tuning build makes LMP_DEPTH a runtime value; LMP_DEPTH stays below
 * LMP_ROW. Depth 0 is never read.
 */
export const LMP_ROW = 64;
export const LMP = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2 * LMP_ROW));
/** precomputed effective endgame piece value (MAT_EG + KB_BASE_EG) for qsearch delta pruning */
const DELTA_VICTIM = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 7));

/** the root's legal moves and the nodes spent under each, for the time rule */
const rootMoves = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_MOVES));
const rootNodes = changetype<StaticArray<f64>>(memory.data(sizeof<f64>() * MAX_MOVES));
let rootCount = 0;

let nodeCount: u64 = 0;
let stopped = false;
let completed = 0;

/** the last finished iteration's line, move and score */
const rootPv = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
export let rootPvLen = 0;
export let bestScore = 0;
/** the score of the root move that last raised alpha in the root search in progress */
let rootRaise = 0;
/** nodeCount before the current root move, avoiding a live u64 local in search() */
let rootBefore: u64 = 0;
/** the line of a root move that failed high in the iteration in progress, for think */
const highPv = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));

// ---------------------------------------------------------------- MultiPV and searchmoves

/** requested PV lines (UCI MultiPV option, 1..MAX_MOVES) */
let multiPvCount = 1;
/** 0-based index of the PV line currently exposed via pvLength()/pvAt(); 0 outside MultiPV emission */
let activePvLine = 0;
/** how many MultiPV moves in curMoves[0..mpvExcludeCount-1] are skipped at ply 0 */
let mpvExcludeCount = 0;
/** previous iteration's move for the MultiPV line currently searching, or 0 */
let mpvSeedMove = 0;
/** true when the active `go` command passed `searchmoves` */
let searchMovesActive = false;
let searchMoveCount = 0;
/**
 * Per-line buffers for MultiPV and `searchmoves`, lazily heap-allocated on first use so unrestricted single-PV play
 * keeps the exact static memory layout of normal builds.
 */
let mpvBlock: usize = 0;
let searchMoves = changetype<StaticArray<i32>>(0);
let curMoves = changetype<StaticArray<i32>>(0);
let curScores = changetype<StaticArray<i32>>(0);
let curPvLens = changetype<StaticArray<i32>>(0);
let curPvLines = changetype<StaticArray<i32>>(0);
let mpvPrevMoves = changetype<StaticArray<i32>>(0);
let mpvPrevScores = changetype<StaticArray<i32>>(0);
let mpvScores = changetype<StaticArray<i32>>(0);
let mpvPvLens = changetype<StaticArray<i32>>(0);
let mpvPvLines = changetype<StaticArray<i32>>(0);
let mpvOrder = changetype<StaticArray<i32>>(0);

function ensureMpv(): void {
  if (mpvBlock != 0) return;
  const rowBytes = <usize>(sizeof<i32>() * MAX_MOVES);
  const pvBytes = <usize>(sizeof<i32>() * MAX_MOVES * MAX_PLY);
  const total = rowBytes * 9 + pvBytes * 2;
  mpvBlock = heap.alloc(total);
  memory.fill(mpvBlock, 0, total);
  let p = mpvBlock;
  searchMoves = changetype<StaticArray<i32>>(p);
  p += rowBytes;
  curMoves = changetype<StaticArray<i32>>(p);
  p += rowBytes;
  curScores = changetype<StaticArray<i32>>(p);
  p += rowBytes;
  curPvLens = changetype<StaticArray<i32>>(p);
  p += rowBytes;
  mpvPrevMoves = changetype<StaticArray<i32>>(p);
  p += rowBytes;
  mpvPrevScores = changetype<StaticArray<i32>>(p);
  p += rowBytes;
  mpvScores = changetype<StaticArray<i32>>(p);
  p += rowBytes;
  mpvPvLens = changetype<StaticArray<i32>>(p);
  p += rowBytes;
  mpvOrder = changetype<StaticArray<i32>>(p);
  p += rowBytes;
  curPvLines = changetype<StaticArray<i32>>(p);
  p += pvBytes;
  mpvPvLines = changetype<StaticArray<i32>>(p);
}

/** sets the requested number of PV lines (UCI MultiPV, 1..MAX_MOVES) */
export function setMultiPv(n: i32): void {
  multiPvCount = min(max(n, 1), MAX_MOVES);
}

/** starts a `go ... searchmoves` root-move allowlist for the next search */
export function beginSearchMoves(): void {
  ensureMpv();
  searchMovesActive = true;
  searchMoveCount = 0;
}

/** clears any `go ... searchmoves` filter */
export function clearSearchMoves(): void {
  searchMovesActive = false;
  searchMoveCount = 0;
}

/** adds one legal move to the active `searchmoves` allowlist, ignoring duplicates */
export function addSearchMove(m: i32): void {
  if (!searchMovesActive || m == 0 || searchMoveCount >= MAX_MOVES) return;
  for (let i = 0; i < searchMoveCount; i++) if (searchMoves[i] == m) return;
  searchMoves[searchMoveCount++] = m;
}

/** whether root move `m` is skipped by MultiPV exclusions or an active `searchmoves` filter */
function isRootSkipped(m: i32): bool {
  for (let i = 0; i < mpvExcludeCount; i++) if (curMoves[i] == m) return true;
  if (searchMovesActive) {
    for (let i = 0; i < searchMoveCount; i++) if (searchMoves[i] == m) return false;
    return true;
  }
  return false;
}

export function initSearch(): void {
  for (let i = 1; i < 64; i++) LN[i] = <i32>Math.round(Math.log(<f64>i) * 1024);
  for (let d = 0; d < 64; d++) {
    const ld = LN[d];
    const row = d << 6;
    for (let m = 0; m < 64; m++) {
      const logs = ld * LN[m];
      PRUNE_RED[row | m] = <i16>((PRUNE_BASE + logs / PRUNE_DIV) >> 10);
      LMR_QUIET_TBL[row | m] = <i16>(LMR_BASE + logs / LMR_DIV);
      LMR_NOISY_TBL[row | m] = <i16>(LMR_NOISY_BASE + logs / LMR_NOISY_DIV);
    }
  }
  // Floor at 2 keeps depth-1 alpha-beta from collapsing to 1 quiet move under SPSA perturbations.
  for (let d = 1; d < LMP_ROW; d++) {
    LMP[d] = max(2, (LMP_BASE + LMP_PER_DEPTH * d + LMP_PER_DEPTH_SQ * d * d) >> 10);
    LMP[LMP_ROW + d] = max(
      2,
      (LMP_IMPROVING_BASE + LMP_IMPROVING_PER_DEPTH * d + LMP_IMPROVING_PER_DEPTH_SQ * d * d) >> 10,
    );
  }
  for (let t = 0; t < 7; t++) DELTA_VICTIM[t] = MAT_EG[t] + KB_BASE_EG[t];
}

export function nodesSearched(): f64 {
  return <f64>nodeCount;
}

export function completedDepth(): i32 {
  return completed;
}

export function activePvLength(): i32 {
  return activePvLine == 0 ? rootPvLen : mpvPvLens[activePvLine];
}

export function activePvLineIndex(): i32 {
  return activePvLine + 1;
}

export function pvAt(i: i32): i32 {
  if (activePvLine == 0) return i < rootPvLen ? rootPv[i] : 0;
  return i < mpvPvLens[activePvLine] ? mpvPvLines[activePvLine * MAX_PLY + i] : 0;
}

/** a score in the host's terms: centipawns, or a mate score unchanged */
export function hostScore(s: i32): i32 {
  return abs(s) >= MATE_IN_MAX ? s : s / UNITS_PER_CP;
}

// ---------------------------------------------------------------- helpers

/** a mate score made relative to this node, for the TT */
@inline function scoreToTT(s: i32, p: i32): i32 {
  if (<u32>(s + (MATE_IN_MAX - 1)) <= <u32>(2 * (MATE_IN_MAX - 1))) return s;
  return s > 0 ? s + p : s - p;
}

/**
 * A TT score made relative to the root. A mate further away than the fifty-move
 * count allows is returned as the best non-mate score (Stockfish 5ae195ee value_from_tt). Feature: Score#Mate_Scores.
 */
@inline function scoreFromTT(s: i32, p: i32): i32 {
  if (<u32>(s + (MATE_IN_MAX - 1)) <= <u32>(2 * (MATE_IN_MAX - 1))) return s;
  if (s > 0) return MATE - s > 100 - halfmove ? MATE_IN_MAX - 1 : s - p;
  return MATE + s > 100 - halfmove ? -MATE_IN_MAX + 1 : s + p;
}

/**
 * Whether a TT bound settles a score against alpha and beta: an exact bound, a lower
 * bound at or above beta, or an upper bound at or below alpha. A hit either cuts at
 * once or is left alone; the window is never tightened from a stored bound. That is
 * the form Huizing and van de Wetering verified (Formal Verification of Minimax
 * Algorithms, 2025): the result is an alpha-beta result of some expansion of the
 * tree, and the table stays valid. Marsland's form, raising alpha from a stored lower
 * bound, is rejected: with an entry from a deeper search it returns a value no
 * expansion of the tree has. The table score that replaces the static eval the
 * pruning reads, and the stand pat in qsearch, is a heuristic outside this rule.
 */
@inline function boundCuts(bound: i32, s: i32, alpha: i32, beta: i32): bool {
  return bound == BOUND_EXACT || (bound == BOUND_LOWER ? s >= beta : s <= alpha);
}

/** whether the side to move has a piece besides pawns and its king */
@inline function hasPieces(): bool {
  const c = side << 3;
  return (bb[c] & ~(bb[c | PAWN] | bb[c | KING])) != 0;
}

export function getRootDepth(): i32 {
  return rootDepth;
}

export function setRootDepth(d: i32): void {
  rootDepth = d;
}

export function setKnownCheck(chk: bool, key: u64): void {
  knownCheck = chk;
  knownCheckKey = key;
}

@inline function checkStop(): bool {
  if (isDefined(SHADOW)) {
    if (shadowVerifyCapHit(nodeCount)) {
      stopped = true;
      return true;
    }
  }
  if ((nodeCount & 1023) == 0 && completed >= 1 && mustStop(<f64>nodeCount)) {
    stopped = true;
    return true;
  }
  return false;
}

/**
 * Decoupled Tier-2 clamped-logit quiet history (Ratchet's own form): Tier 1 (`bf`, `c1`, `c2`, which search's `hist`
 * reads for LMR and pruning) keeps gravity and continuation gravityFrom (Ethereal 0e47e9b update_history,
 * Stash 93a6d5f update_piece_hist_entry), while Tier 2 (`pawn`, `c4`, `c6`, ordering only) learns the clamped-logit
 * residual on `s6` with decoupled per-table steps and ridge decay. Not taken: independent per-table gravity on Tier 2
 * and updating Tier 1 via joint logit (which shifts search's tuned LMR and pruning distribution).
 * Features: History_Heuristic, Threat_History, Pawn_History, History_Heuristic#Continuation_History.
 */
function rewardQuiet(m: i32, bonus: i32, threats: u64, cm: i32, fm: i32, f4: i32, f6: i32): void {
  if (isDefined(SHADOW)) {
    if (shadowActive()) return;
  }
  const pt = pieceTo(m);
  const bfIdx = butterflyIndex(m, threats);
  const pwIdx = pawnHistIndex(pt);
  if (isDefined(STATS)) {
    const at = statRecord(K_REWARD_QUIET, 0);
    if (at >= 0) {
      statWord(at, 1, bfIdx);
      statWord(at, 2, pwIdx);
      statWord(at, 3, pt);
      statWord(at, 4, cm);
      statWord(at, 5, fm);
      statWord(at, 6, f4);
      statWord(at, 7, f6);
      statWord(at, 8, bonus);
    }
  }
  const eBf = <i32>butterfly[bfIdx];
  const ePw = PAWN_HISTORY != 0 ? <i32>pawnHist[pwIdx] : 0;
  const eC1 = cm >= 0 ? <i32>contHist[cm + pt] : 0;
  const eC2 = fm >= 0 ? <i32>contHist[fm + pt] : 0;
  const eC4 = f4 >= 0 ? <i32>contHist[f4 + pt] : 0;
  const eC6 = f6 >= 0 ? <i32>contHist[f6 + pt] : 0;
  const ab = abs(bonus);
  const base = (eC1 + eC2 + eC4) / 3;
  const decProd = base * ab;
  const decay = (decProd + ((decProd >> 31) & 16383)) >> 14;
  const bfProd = eBf * ab;
  butterfly[bfIdx] = <i16>(eBf + bonus - ((bfProd + ((bfProd >> 31) & 16383)) >> 14));
  if (cm >= 0) contHist[cm + pt] = clampHist(eC1 + bonus - decay);
  if (fm >= 0) contHist[fm + pt] = clampHist(eC2 + bonus - decay);
  const s6 = eBf + eC1 + eC2 + ePw + eC4 + eC6;
  const p6 = max(64, min(960, 512 + (s6 >> 6)));
  const d6 = bonus > 0 ? (bonus * (1024 - p6)) >> 9 : -((ab * p6) >> 9);
  const mag = ab >> 3;
  const mag54 = mag + (mag >> 2);
  if (PAWN_HISTORY != 0) pawnHist[pwIdx] = clampHist(ePw + (d6 << 1) - ((ePw * (mag >> 1)) >> 14));
  if (f4 >= 0) contHist[f4 + pt] = clampHist(eC4 + (d6 >> 1) - ((eC4 * mag54) >> 14));
  if (f6 >= 0) contHist[f6 + pt] = clampHist(eC6 + ((d6 * 3) >> 3) - ((eC6 * mag54) >> 14));
}

/**
 * Applies `bonus` to `best` and `malus` to each other quiet in `quietsTried[p]` (`quiets == 0` rewards `best` alone),
 * hoisting node threat and continuation rows out of the loop while keeping `search()` free of history-loop inlining.
 */
function rewardQuietLoop(best: i32, bonus: i32, malus: i32, p: i32, quiets: i32): void {
  const threats = threatsAt(p);
  const cm = ssCont[p + SS - 1];
  const fm = ssCont[p + SS - 2];
  const f4 = ssCont[p + SS - 4];
  const f6 = CONT6 != 0 ? ssCont[p + SS - 6] : -1;
  rewardQuiet(best, bonus, threats, cm, fm, f4, f6);
  const qBase = p * QUIETS_MAX;
  for (let i = 0; i < quiets; i++) {
    const q = quietsTried[qBase + i];
    if (q != best) rewardQuiet(q, malus, threats, cm, fm, f4, f6);
  }
}

/** the continuation part of rewardQuiet, for a piece and square after the moves 1, 2, 4 and 6 plies back */
function rewardCont(pt: i32, cm: i32, fm: i32, f4: i32, f6: i32, bonus: i32): void {
  if (isDefined(SHADOW)) {
    if (shadowActive()) return;
  }
  if (isDefined(STATS)) {
    const at = statGet(X_NESTED) ? -1 : statRecord(K_REWARD_CONT, 0);
    if (at >= 0) {
      statWord(at, 1, pt);
      statWord(at, 2, cm);
      statWord(at, 3, fm);
      statWord(at, 4, f4);
      statWord(at, 5, f6);
      statWord(at, 6, bonus);
    }
  }
  const eC1 = cm >= 0 ? <i32>contHist[cm + pt] : 0;
  const eC2 = fm >= 0 ? <i32>contHist[fm + pt] : 0;
  const eC4 = f4 >= 0 ? <i32>contHist[f4 + pt] : 0;
  const eC6 = f6 >= 0 ? <i32>contHist[f6 + pt] : 0;
  const ab = abs(bonus);
  const base = (eC1 + eC2 + eC4) / 3;
  const decProd = base * ab;
  const decay = (decProd + ((decProd >> 31) & 16383)) >> 14;
  if (cm >= 0) contHist[cm + pt] = clampHist(eC1 + bonus - decay);
  if (fm >= 0) contHist[fm + pt] = clampHist(eC2 + bonus - decay);
  const scAll = eC1 + eC2 + eC4 + eC6;
  const pAll = max(64, min(960, 512 + (scAll >> 6)));
  const d46 = bonus > 0 ? (bonus * (1024 - pAll)) >> 9 : -((ab * pAll) >> 9);
  const mag = ab >> 3;
  const mag54 = mag + (mag >> 2);
  if (f4 >= 0) contHist[f4 + pt] = clampHist(eC4 + (d46 >> 1) - ((eC4 * mag54) >> 14));
  if (f6 >= 0) contHist[f6 + pt] = clampHist(eC6 + ((d46 * 3) >> 3) - ((eC6 * mag54) >> 14));
}

/**
 * Moves the continuation entries of the parent's move by `bonus`: the rows are the moves 1, 2, 4 and 6 plies before
 * that move (Stockfish 11 update_continuation_histories on ss-1). The caller has checked that the parent's move is
 * quiet. Feature: History_Heuristic#Continuation_History.
 */
function rewardPrior(p: i32, bonus: i32): void {
  rewardCont(
    ssCont[p + SS - 1] >> 10,
    ssCont[p + SS - 2],
    ssCont[p + SS - 3],
    ssCont[p + SS - 5],
    CONT6 != 0 ? ssCont[p + SS - 7] : -1,
    bonus,
  );
}

/**
 * A draw's score, DRAW_JITTER above or below zero by a bit of the node count
 * (Stash f91e750 worker_draw_score). Feature: Draw_Score_Randomization.
 */
@inline function drawScore(): i32 {
  return DRAW_JITTER == 0 ? 0 : (nodeCount & 2) != 0 ? DRAW_JITTER : -DRAW_JITTER;
}

/** the last check test made after a move, keyed by the position, so the child need not repeat it */
let knownCheckKey: u64 = 0;
let knownCheck = false;

/**
 * The history update after a cut by `best` at `depth` (Weiss 95b0951 UpdateHistory): a
 * bonus to it and a malus to each move of its kind tried before it; captures
 * tried before it lose either way. A quiet that cut as the only quiet tried at
 * depth 3 or less leaves the quiet histories alone (Ethereal 0e47e9b update_quiet_histories).
 * Features: Killer_Heuristic, History_Heuristic, History_Heuristic#History_Maluses, History_Heuristic#Capture_History.
 */
function updateHistories(best: i32, depth: i32, bonusDepth: i32, p: i32, quiets: i32, captures: i32): void {
  const bonus = bonusAt(bonusDepth);
  const malus = -malusAt(bonusDepth);
  if (!isNoisy(best)) {
    killers[p] = best;
    if (depth > 3 || quiets > 1) rewardQuietLoop(best, bonus, malus, p, quiets);
  } else if ((best & (7 << 12)) == 0) {
    gravity(captureHist, captureIndex(best, captureThreatsAt(p)), bonus);
  }
  if (captures != 0) {
    const ct = captureThreatsAt(p);
    const cBase = p * CAPTURES_MAX;
    for (let i = 0; i < captures; i++) {
      const c = capturesTried[cBase + i];
      if (c != best) gravity(captureHist, captureIndex(c, ct), malus);
    }
  }
}

/**
 * Replaces `evalScore` with the TT score when TT cutoffs are allowed and the
 * stored bound says the TT score is tighter (Clockwork 6bf993b tt_adjusted_eval).
 * The halfmove < 90 guard is Ratchet's own, matching the TT cutoff rule.
 * Feature: TT_Adjusted_Eval.
 */
@inline function ttAdjustedEval(evalScore: i32, hit: bool, tBound: i32, tScore: i32): i32 {
  if (
    hit &&
    halfmove < 90 &&
    (tBound == BOUND_EXACT || (tBound == BOUND_LOWER ? tScore > evalScore : tScore < evalScore))
  ) {
    return tScore;
  }
  return evalScore;
}

/** copies `m` and the child PV at `p + 1` into the PV row at `p` */
@inline function updatePv(p: i32, m: i32): void {
  if (isDefined(SHADOW)) {
    if (shadowActive()) return;
  }
  const row = p * MAX_PLY;
  const child = (p + 1) * MAX_PLY;
  pvTable[row + p] = m;
  const n = pvLen[p + 1];
  for (let i = p + 1; i < n; i++) pvTable[row + i] = pvTable[child + i];
  pvLen[p] = max(n, p + 1);
}

/**
 * The history update at a node that ends below beta with the quiet best move `best`, which raised alpha:
 * HIST_ALPHA_BONUS of 1024 of the cut's bonus to it and of the malus to every other quiet tried, under
 * updateHistories' test for a lone quiet (Stockfish 11 update_all_stats). Feature: History_Heuristic.
 */
function raiseHistories(best: i32, depth: i32, p: i32, quiets: i32): void {
  if (depth <= 3 && quiets <= 1) return;
  rewardQuietLoop(
    best,
    (bonusAt(depth) * HIST_ALPHA_BONUS) >> 10,
    -((malusAt(depth) * HIST_ALPHA_BONUS) >> 10),
    p,
    quiets,
  );
}

/** stats-only: current board game phase in 0..24 */
@inline function currentPhase(): i32 {
  return min(
    24,
    <i32>popcnt(bb[KNIGHT] | bb[8 | KNIGHT] | bb[BISHOP] | bb[8 | BISHOP]) +
      2 * <i32>popcnt(bb[ROOK] | bb[8 | ROOK]) +
      4 * <i32>popcnt(bb[QUEEN] | bb[8 | QUEEN]),
  );
}

/** writes one K_SINGULAR record when STATS and K_SINGULAR logging are active */
@inline function logSingular(
  p: i32,
  depth: i32,
  tDepth: i32,
  check: bool,
  pvNode: bool,
  cutNode: bool,
  tPv: bool,
  tNoisy: bool,
  multicut: bool,
  ext: i32,
  tScore: i32,
  sBeta: i32,
  sv: i32,
  alpha: i32,
  beta: i32,
  doubleBefore: i32,
  exclNodes: i32,
): void {
  if (isDefined(STATS)) {
    const at = statRecord(K_SINGULAR, 0);
    if (at >= 0) {
      const phase = currentPhase();
      let flags = (pvNode ? SEF_PV : 0) | (cutNode ? SEF_CUT : 0) | (tPv ? SEF_TT_PV : 0);
      flags |= (tNoisy ? SEF_TT_NOISY : 0) | (multicut ? SEF_MULTICUT : 0) | (check ? SEF_CHECK : 0);
      statWord(at, 1, check ? -1 : statGet(X_NODE + p));
      statWord(
        at,
        2,
        min(depth, 127) | (min(max(tDepth, 0), 127) << 7) | (phase << 14) | (flags << 19) | ((ext + 8) << 25),
      );
      statWord(at, 3, tScore);
      statWord(at, 4, sBeta);
      statWord(at, 5, sv);
      statWord(at, 6, alpha);
      statWord(at, 7, beta);
      statWord(at, 8, doubleBefore);
      statWord(at, 9, exclNodes);
      statWord(at, 10, rootDepth);
      statWord(at, 11, p);
    }
  }
}

/** writes one K_NODE_EXIT record when STATS and K_NODE_EXIT logging are active */
@inline function logNodeExit(
  p: i32,
  excl: i32,
  best: i32,
  bound: i32,
  noisyBest: bool,
  mateBest: bool,
  upd: bool,
  depth: i32,
  played: i32,
  cutType: i32,
  raises: i32,
  staticEval: i32,
  alpha: i32,
  beta: i32,
  nodeStart: u64,
  preNodes: i32,
  nmpScore: i32,
): void {
  if (isDefined(STATS)) {
    const slot = p + (excl != 0 ? 128 : 0);
    const at = statRecord(K_NODE_EXIT, 0);
    if (at >= 0) {
      let flags = bound | (noisyBest ? 4 : 0) | (mateBest ? 8 : 0) | (upd ? 16 : 0) | (excl != 0 ? 32 : 0);
      flags |= (min(depth, 63) << 8) | (min(played, 255) << 16) | ((cutType & 15) << 24) | (min(raises, 15) << 28);
      statWord(at, 1, statGet(X_NODE + slot));
      statWord(at, 2, best);
      statWord(at, 3, flags);
      statWord(at, 4, staticEval);
      statWord(at, 5, alpha);
      statWord(at, 6, beta);
      statWord(at, 7, ssRaw[p + SS - 1]);
      statWord(at, 8, <i32>min<u64>(0x7fffffff, nodeCount - nodeStart));
      statWord(at, 9, preNodes);
      statWord(at, 10, nmpScore);
      statWord(at, 11, <i32>(hash & 0xffffffff));
    }
  }
}

// ---------------------------------------------------------------- search

export function search(alpha: i32, beta: i32, depth: i32, cutNode: bool): i32 {
  const p = ply;
  if (depth <= 0) {
    // UPCOMING_REP 2: the horizon node takes the raise too, before its quiescence search (Stockfish e4f8a4fa search).
    // Feature: Upcoming_Repetition_Detection.
    if (UPCOMING_REP == 2 && p != 0 && halfmove >= 3) {
      const draw = drawScore();
      if (alpha < draw && upcomingRepetition(excludedAt[p])) {
        alpha = draw;
        if (alpha >= beta) return alpha;
      }
    }
    return qsearch(alpha, beta);
  }
  const pvNode = beta - alpha > 1;
  if (pvNode) {
    if (isDefined(SHADOW)) {
      if (!shadowActive()) pvLen[p] = p;
    } else pvLen[p] = p;
  }
  let nodeStart: u64 = 0;
  if (isDefined(STATS)) nodeStart = nodeCount;
  if (isDefined(SHADOW)) {
    if (shadowActive()) {
      if (shadowNodeTick()) return 0;
    } else {
      nodeCount++;
      if (checkStop()) return 0;
    }
  } else {
    nodeCount++;
    if ((nodeCount & 1023) == 0) {
      if (completed >= 1 && mustStop(<f64>nodeCount)) {
        stopped = true;
        return 0;
      }
    }
  }

  if (p != 0) {
    // Ratchet's guard: a fifty-move draw is returned before a mate on the hundredth ply is found;
    // halfmove < 4 guarantees isRepetition()'s scan (cur - 4 >= cur - halfmove) is empty.
    if (halfmove >= 4 && (halfmove >= 100 || isRepetition())) return drawScore();
    if (p >= PLY_GUARD) return inCheck() ? 0 : evalCached();
    // mate distance pruning, Stockfish 11 search's Step 3; Fruit 2.1 full_search bounds by a mate test instead.
    // Feature: Mate_Distance_Pruning.
    alpha = max(alpha, -MATE + p);
    beta = min(beta, MATE - p - 1);
    if (alpha >= beta) return alpha;
    // a move into an earlier position makes this node worth a draw at least (Stockfish 91a76331 search's Step 3);
    // a singular search does not count the move it excludes: Ratchet's guard. Feature: Upcoming_Repetition_Detection.
    if (UPCOMING_REP != 0 && halfmove >= 3) {
      const draw = drawScore();
      if (alpha < draw && upcomingRepetition(excludedAt[p])) {
        alpha = draw;
        if (alpha >= beta) return alpha;
      }
    }
  }

  const check = hash == knownCheckKey ? knownCheck : inCheck();
  const excl = excludedAt[p];
  const tt = ttProbe(excl ? hash ^ (<u64>excl * EXCLUDED_MIX) : hash);
  if (isDefined(STATS)) statHit(statBin(S_TT_PROBE, depth), tt != 0);
  let tMove = 0;
  let tScore = 0;
  if (tt != 0) {
    tScore = scoreFromTT(ttEntryScore(tt), p);
    // no cut at PV nodes (Stockfish 4739037f search), nor late in the fifty-move count (Stockfish bae019b5 search);
    // a node not expected to cut takes a fail low only (Ethereal 311d110 search).
    // Feature: Transposition_Table#Transposition_Table_Cutoffs.
    if (
      !pvNode &&
      ttEntryDepth(tt) >= depth &&
      halfmove < 90 &&
      boundCuts(ttEntryBound(tt), tScore, alpha, beta) &&
      (TT_CUT_NODE == 0 || cutNode || tScore <= alpha)
    ) {
      // Weiss 5168a50 AlphaBeta: a quiet TT move that cuts earns its bonus; the killer is Ratchet's addition, after
      // Stockfish 11 update_quiet_stats. Features: History_Heuristic, Killer_Heuristic.
      if (isDefined(SHADOW)) {
        if (shadowActive()) return tScore;
      }
      if (isDefined(STATS)) {
        const high = tScore >= beta;
        statHit(statBin(high ? S_TT_CUT_HIGH : S_TT_CUT_LOW, depth), cutNode);
        if (ttEntryBound(tt) == BOUND_EXACT) statHit(statBin(S_TT_CUT_EXACT, depth), high);
        statHit(statBin(S_TT_CUT_SURPLUS, ttEntryDepth(tt) - depth), !high && cutNode);
      }
      if (tScore >= beta) {
        const rawM = ttEntryMove(tt);
        const cutMove = rawM ? ttMoveOf(rawM) : 0;
        if (cutMove && !isNoisy(cutMove)) {
          rewardQuietLoop(cutMove, bonusAt(depth), 0, p, 0);
          killers[p] = cutMove;
        }
        // the parent's early quiet move is refuted from the table, Stockfish 11 search.
        // Feature: History_Heuristic#Continuation_History.
        const prior = ssQuietNumber[p + SS - 1];
        if (HIST_PRIOR_MALUS != 0 && prior >= 1 && prior <= 2) rewardPrior(p, -malusAt(depth + 1));
      }
      return tScore;
    }
    if (isDefined(STATS)) {
      const rawM = ttEntryMove(tt);
      tMove = rawM ? ttMoveOf(rawM) : 0;
    }
  }

  // the static eval and the pruning eval (correction.ts + ttAdjustedEval).
  // Feature: Static_Evaluation_Correction_History.
  let staticEval = EVAL_NONE;
  let raw = EVAL_NONE;
  let pruneEval = EVAL_NONE;
  let improving = false;
  if (!check) {
    const te = tt != 0 ? ttEntryEval(tt) : EVAL_NONE;
    raw = te != EVAL_NONE ? te : evalCached();
    staticEval = raw + correction(side, contSlot(ssCont[p + SS - 1], ssCont[p + SS - 2]));
    // fifty-move damping outside evalCached and ttEval, Weiss a7d7783 CorrectEval (Stockfish 3af083a7).
    // Feature: Fifty-move_Eval_Scaling.
    if (halfmove > 12) {
      const d = staticEval * (256 - halfmove);
      staticEval = (d + ((d >> 31) & 255)) >> 8;
    }
    pruneEval = tt != 0 ? ttAdjustedEval(staticEval, true, ttEntryBound(tt), tScore) : staticEval;
    // improving, Alexandria 829daf4 Negamax: against two plies up, else four, else true. Feature: Improving.
    const s2 = ssStatic[p + SS - 2];
    const s4 = ssStatic[p + SS - 4];
    improving = s2 != EVAL_NONE ? staticEval > s2 : s4 != EVAL_NONE ? staticEval > s4 : true;
  }
  let preFlags = 0;
  if (isDefined(STATS)) {
    if (check) statHit(statBin(S_TT_CHECK, depth), tt != 0);
    const nSlot = p + (excl != 0 ? 128 : 0);
    statSet(X_NODE_PRE_NODES + nSlot, 0);
    statSet(X_NODE_NMP_SCORE + nSlot, 0);
    if (!check && statLogs(K_NODE_ENTRY)) {
      const at = statRecord(K_NODE_ENTRY, 0);
      statSet(X_NODE + nSlot, at);
      if (at >= 0) {
        let flags = side | (pvNode ? 2 : 0) | (cutNode ? 4 : 0) | (tt != 0 ? 8 : 0);
        flags |= ((tt != 0 ? ttEntryBound(tt) : 0) << 4) | (excl != 0 ? 64 : 0) | (improving ? 128 : 0);
        flags |= (min(halfmove, 127) << 8) | (min(depth, 63) << 15) | (min(p, 63) << 21);
        if (tMove != 0) flags |= 1 << 27;
        if (p == 0) flags |= 1 << 28;
        if (ssMove[p + SS - 1] == NULL_MOVE) flags |= 1 << 29;
        if (ssStatic[p + SS - 1] == EVAL_NONE) flags |= 1 << 30;
        if (hasPieces()) flags |= 1 << 31;
        let w2 = (<i32>pawnKey & 16383) | ((<i32>nonPawnKey[0] & 16383) << 14);
        if (ttEntryPv(tt)) w2 |= 1 << 28;
        if (ssStatic[p + SS - 2] == EVAL_NONE) w2 |= 1 << 29;
        if (ssMove[p + SS - 2] == NULL_MOVE) w2 |= 1 << 30;
        const phase = min(
          24,
          <i32>popcnt(bb[KNIGHT] | bb[8 | KNIGHT] | bb[BISHOP] | bb[8 | BISHOP]) +
            2 * <i32>popcnt(bb[ROOK] | bb[8 | ROOK]) +
            4 * <i32>popcnt(bb[QUEEN] | bb[8 | QUEEN]),
        );
        const c = side << 3;
        const stmPieces = min(15, <i32>popcnt(bb[c] & ~(bb[c | PAWN] | bb[c | KING])));
        const corrCont = contSlot(ssCont[p + SS - 1], ssCont[p + SS - 2]);
        const cv = correction(side, corrCont);
        statWord(at, 1, flags);
        statWord(at, 2, w2);
        statWord(at, 3, (<i32>nonPawnKey[1] & 16383) | ((<i32>minorKey & 16383) << 14));
        statWord(at, 4, (<i32>majorKey & 16383) | (raw << 16));
        statWord(at, 5, corrCont);
        statWord(at, 6, alpha);
        statWord(at, 7, beta);
        statWord(at, 8, (staticEval & 0xffff) | (pruneEval << 16));
        statWord(at, 9, ((tt != 0 ? tScore : 0) & 0xffff) | (ssStatic[p + SS - 1] << 16));
        statWord(
          at,
          10,
          (phase & 31) |
            ((tt != 0 ? min(max(ttEntryDepth(tt), 0), 127) : 0) << 5) |
            (stmPieces << 12) |
            (cv << 16),
        );
        if (statLogs(K_NODE_CORR)) {
          const cAt = statRecord(K_NODE_CORR, 0);
          if (cAt >= 0) {
            const s2 = ssStatic[p + SS - 2];
            const s4 = ssStatic[p + SS - 4];
            const diffSrc = s2 != EVAL_NONE ? 1 : s4 != EVAL_NONE ? 2 : 0;
            const evalDiff = diffSrc == 1 ? staticEval - s2 : diffSrc == 2 ? staticEval - s4 : 0;
            const refRaw = diffSrc == 1 ? ssRaw[p + SS - 2] : diffSrc == 2 ? ssRaw[p + SS - 4] : raw;
            const rawDiff = diffSrc != 0 && refRaw != EVAL_NONE ? raw - refRaw : 0;
            fillCorrRecord(cAt, at, side, corrCont, diffSrc, evalDiff, rawDiff);
          }
        }
      }
    } else statSet(X_NODE + nSlot, -1);
  }
  ssStatic[p + SS] = staticEval;
  if (isDefined(STATS)) ssRaw[p + SS] = raw;
  ssDouble[p + SS] = ssDouble[p + SS - 1];
  if (isDefined(SHADOW)) {
    if (!shadowActive()) killers[p + 1] = 0;
  } else killers[p + 1] = 0;

  if (isDefined(SHADOW) ? !pvNode && !check && !shadowSkipPre(p) : !pvNode && !check) {
    // reverse futility, Stash f91e750 search, skipped inside a singular search as Weiss c735b8f AlphaBeta skips its
    // pruning there; Stash f91e750 runs it there too. The margin per ply grows with depth, Lynx f87f5d5f NegaMax; not
    // taken: Stockfish 7da31a1f search, whose margin per ply stops growing at a cap. Feature: Reverse_Futility_Pruning.
    if (isDefined(STATS)) statReach(statBin(S_RFP, depth));
    if (
      (isDefined(SHADOW) ? excl == 0 && !shadowSkipSiteAt(p, SH_RFP) : excl == 0) &&
      depth <= RFP_DEPTH &&
      pruneEval < MATE_IN_MAX &&
      pruneEval - ((RFP_MARGIN + RFP_QUAD * depth) * depth - (improving ? RFP_IMPROVING : 0)) >= beta
    ) {
      if (isDefined(STATS)) {
        statFire(statBin(S_RFP, depth));
        const at = statGet(X_NODE + p);
        if (at >= 0) statWord(at, 11, C_RFP | preFlags | (pruneEval << 16));
        logNodeExit(
          p, 0, pruneEval, 0, false, false, false, depth, 0, C_RFP, 0, staticEval, alpha, beta, nodeStart, 0, 0,
        );
      }
      if (isDefined(SHADOW)) {
        if (!stopped) {
          if (depth <= 4) runEntryShadow(SH_RFP, p, 0, depth, alpha, beta, cutNode, pruneEval, pruneEval);
          else {
            logShadowDeep(
              SH_RFP, p, 0, depth, cutNode, pvNode, improving, alpha, beta, pruneEval, staticEval, pruneEval, 0,
              tt != 0, tMove, tScore, ttEntryBound(tt), ttEntryDepth(tt), 0,
            );
          }
        }
      }
      return pruneEval;
    }

    // razoring, Stash 13ac9e7 search: to qsearch at depth 2 or less, a null-window qsearch below alpha at depth 3,
    // and a ply less for the node when that qsearch beats beta by a ply's margin. Feature: Razoring.
    if (isDefined(STATS)) statReach(statBin(S_RAZOR, depth));
    if (
      (isDefined(SHADOW) ? excl == 0 && !shadowSkipSiteAt(p, SH_RAZOR) : excl == 0) &&
      depth <= RAZOR_DEPTH &&
      staticEval + RAZOR_MARGIN * depth <= alpha
    ) {
      if (isDefined(STATS)) {
        statFire(statBin(S_RAZOR, depth));
        statHit(statBin(S_RAZOR_CUT, depth), depth <= RAZOR_QS_DEPTH);
      }
      if (depth <= RAZOR_QS_DEPTH) {
        if (isDefined(STATS)) {
          const rb = nodeCount;
          const rv = qsearch(alpha, beta);
          const rn = <i32>min<u64>(0x7fffffff, nodeCount - rb);
          const at = statGet(X_NODE + p);
          if (at >= 0) statWord(at, 11, C_RAZOR | preFlags | (rv << 16));
          logNodeExit(
            p, 0, rv, 0, false, false, false, depth, 0, C_RAZOR, 0, staticEval, alpha, beta, nodeStart, rn, 0,
          );
          if (isDefined(SHADOW)) {
            if (!stopped) runEntryShadow(SH_RAZOR, p, 0, depth, alpha, beta, cutNode, rv, pruneEval);
          }
          return rv;
        }
        return qsearch(alpha, beta);
      }
      const ra = alpha - RAZOR_MARGIN * depth;
      let rb: u64 = 0;
      if (isDefined(STATS)) rb = nodeCount;
      const v = qsearch(ra, ra + 1);
      if (isDefined(STATS)) {
        statSet(X_NODE_PRE_NODES + p, statGet(X_NODE_PRE_NODES + p) + <i32>min<u64>(0x7fffffff, nodeCount - rb));
      }
      if (v <= ra) {
        if (isDefined(STATS)) {
          statFire(statBin(S_RAZOR_CUT, depth));
          const at = statGet(X_NODE + p);
          if (at >= 0) statWord(at, 11, C_RAZOR | preFlags | (v << 16));
          const pn = statGet(X_NODE_PRE_NODES + p);
          logNodeExit(
            p, 0, v, 0, false, false, false, depth, 0, C_RAZOR, 0, staticEval, alpha, beta, nodeStart, pn, 0,
          );
        }
        if (isDefined(SHADOW)) {
          if (!stopped) runEntryShadow(SH_RAZOR, p, 0, depth, alpha, beta, cutNode, v, pruneEval);
        }
        return v;
      }
      if (isDefined(STATS)) {
        preFlags |= PF_RAZOR_FAIL;
        const at = statGet(X_NODE + p);
        if (at >= 0) statWord(at, 11, preFlags);
      }
      if (RAZOR_DROP != 0 && v >= beta + RAZOR_MARGIN) {
        depth = max(1, depth - 1);
        if (isDefined(STATS)) {
          preFlags |= PF_RAZOR_DROP;
          const at = statGet(X_NODE + p);
          if (at >= 0) statWord(at, 11, preFlags);
        }
      }
    }

    // null move, Ethereal 12.75 search's base and eval term, granular depth slope seeded at depth / 4
    // (Clockwork 641d9f5 Worker::search, Weiss 95b0951 AlphaBeta; Stockfish 15 search's depth / 3 not taken),
    // with the eval >= static eval gate of Stash f91e750 search, at an expected cut node only, as Stash does;
    // it returns the search's score, as Stash does, where Ethereal returns beta.
    // Features: Null_Move_Pruning, Depth_Reduction_R.
    if (isDefined(STATS)) statReach(statBin(S_NMP, depth));
    if (
      excl == 0 &&
      (NMP_CUT_NODE == 0 || cutNode) &&
      depth >= NMP_DEPTH &&
      pruneEval >= beta + NMP_EVAL_MARGIN &&
      pruneEval >= staticEval &&
      (NMP_STATIC == 0 || staticEval >= beta + NMP_STATIC_BASE - NMP_STATIC_PER * depth) &&
      ssMove[p + SS - 1] != NULL_MOVE &&
      ssMove[p + SS - 2] != NULL_MOVE &&
      hasPieces()
    ) {
      let nb: u64 = 0;
      if (isDefined(STATS)) {
        statFire(statBin(S_NMP, depth));
        statReach(statBin(S_NMP_CUT, depth));
        nb = nodeCount;
      }
      const r = NMP_BASE + ((depth * NMP_DEPTH_MUL) >> 8) + min(NMP_EVAL_MAX, (pruneEval - beta) / NMP_EVAL_DIV);
      ssMove[p + SS] = NULL_MOVE;
      ssCont[p + SS] = -1;
      ssQuietNumber[p + SS] = 0;
      doNull();
      const v = -search(-beta, -beta + 1, depth - r, !cutNode);
      undoNull();
      if (isDefined(SHADOW) ? stopped || shadowStoppedNow() : stopped) return 0;
      if (isDefined(STATS)) {
        statSet(X_NODE_PRE_NODES + p, statGet(X_NODE_PRE_NODES + p) + <i32>min<u64>(0x7fffffff, nodeCount - nb));
      }
      if (v >= beta) {
        if (isDefined(STATS)) {
          statFire(statBin(S_NMP_CUT, depth));
          const ret = v >= MATE_IN_MAX ? beta : v;
          const at = statGet(X_NODE + p);
          if (at >= 0) statWord(at, 11, C_NMP | preFlags | (ret << 16));
          const pn = statGet(X_NODE_PRE_NODES + p);
          logNodeExit(
            p, 0, ret, 0, false, false, false, depth, 0, C_NMP, 0, staticEval, alpha, beta, nodeStart, pn, 0,
          );
          if (isDefined(SHADOW)) {
            logShadowDeep(
              SH_NMP, p, 0, depth, cutNode, pvNode, improving, alpha, beta, ret, staticEval, pruneEval, 0, tt != 0,
              tMove, tScore, ttEntryBound(tt), ttEntryDepth(tt), pn,
            );
          }
        }
        return v >= MATE_IN_MAX ? beta : v;
      }
      if (isDefined(STATS)) {
        preFlags |= PF_NMP_FAIL;
        statSet(X_NODE_NMP_SCORE + p, v);
        const at = statGet(X_NODE + p);
        if (at >= 0) statWord(at, 11, preFlags | (v << 16));
      }
    }
  }

  // defer ttMoveOf + isLegal past RFP, razoring and NMP in non-STATS builds
  if (!isDefined(STATS) && tt != 0) {
    const rawM = ttEntryMove(tt);
    if (rawM) tMove = ttMoveOf(rawM);
  }

  // ProbCut, Stash f91e750 search: a capture that passes SEE by the margin, and whose qsearch and
  // reduced search both clear beta + PROBCUT_MARGIN, cuts the node; PV nodes too, as in Stash.
  // The bar's gap is in the eval's unit, and SEE_VALUE is about half that scale, so the bar is stricter than its
  // source's. It stands because easing it showed no gain in games. Feature: ProbCut.
  if (isDefined(STATS)) statReach(statBin(S_PROBCUT, depth));
  if (
    (isDefined(SHADOW) ? p != 0 && !check && !shadowSkipProbcut(p) : p != 0 && !check) &&
    depth >= PROBCUT_DEPTH &&
    abs(beta) < MATE_IN_MAX
  ) {
    const probcutBeta = beta + PROBCUT_MARGIN;
    if (!(tt != 0 && ttEntryDepth(tt) >= depth - PROBCUT_REDUCTION && tScore < probcutBeta)) {
      const bar = probcutBeta - staticEval;
      const base = p * MAX_MOVES;
      const e = generateCaptures(MOVES, base);
      if (e - base > 1) {
        const ct = captureThreatsAt(p);
        for (let i = base; i < e; i++) SCORES[i] = MOVES[i] == tMove ? TT_SCORE : captureScore(MOVES[i], ct);
      }
      for (let i = base; i < e; i++) {
        const m = pickBest(i, e);
        if (m == excl || !seeGe(m, bar)) continue;
        let pb: u64 = 0;
        if (isDefined(STATS)) {
          pb = nodeCount;
          preFlags |= PF_PROBCUT_TRIED;
        }
        ssMove[p + SS] = m;
        ssCont[p + SS] = pieceTo(m) << 10;
        ssQuietNumber[p + SS] = 0;
        doMove(m);
        let v = -qsearch(-probcutBeta, -probcutBeta + 1);
        if (isDefined(SHADOW) ? v >= probcutBeta && !shadowStoppedNow() : v >= probcutBeta) {
          v = -search(-probcutBeta, -probcutBeta + 1, depth - PROBCUT_REDUCTION, !cutNode);
        }
        undoMove(m);
        if (isDefined(SHADOW) ? stopped || shadowStoppedNow() : stopped) return 0;
        if (isDefined(STATS)) {
          const nSlot = p + (excl != 0 ? 128 : 0);
          const dt = <i32>min<u64>(0x7fffffff, nodeCount - pb);
          statSet(X_NODE_PRE_NODES + nSlot, statGet(X_NODE_PRE_NODES + nSlot) + dt);
        }
        if (v >= probcutBeta) {
          ttStore(
            excl ? hash ^ (<u64>excl * EXCLUDED_MIX) : hash,
            m,
            scoreToTT(v, p),
            raw,
            depth - PROBCUT_REDUCTION + 1,
            BOUND_LOWER,
            pvNode || ttEntryPv(tt),
          );
          if (isDefined(STATS)) {
            statFire(statBin(S_PROBCUT, depth));
            const nSlot = p + (excl != 0 ? 128 : 0);
            const at = statGet(X_NODE + nSlot);
            if (at >= 0) statWord(at, 11, C_PROBCUT | preFlags | (v << 16));
            const pn = statGet(X_NODE_PRE_NODES + nSlot);
            const ns = statGet(X_NODE_NMP_SCORE + nSlot);
            logNodeExit(
              p, excl, v, 0, false, false, false, depth, 0, C_PROBCUT, 0, staticEval, alpha, beta, nodeStart, pn, ns,
            );
            if (isDefined(SHADOW)) {
              logShadowDeep(
                SH_PROBCUT, p, excl, depth, cutNode, pvNode, improving, alpha, beta, v, staticEval, pruneEval, m,
                tt != 0, tMove, tScore, ttEntryBound(tt), ttEntryDepth(tt), pn,
              );
            }
          }
          return v;
        }
      }
      if (isDefined(STATS) && (preFlags & PF_PROBCUT_TRIED) != 0) {
        const nSlot = p + (excl != 0 ? 128 : 0);
        const at = statGet(X_NODE + nSlot);
        if (at >= 0) statWord(at, 11, preFlags | (statGet(X_NODE_NMP_SCORE + nSlot) << 16));
      }
    }
  }
  if (isDefined(SHADOW)) shadowClearSkip(p);

  // internal iterative reduction, Berserk 03cebd6 Negamax; skipped in an excluded search as Clockwork 641d9f5
  // Worker::search does, where Stockfish 15 search and Weiss 95b0951 AlphaBeta reduce excluded cut nodes too.
  // Feature: Internal_Iterative_Reductions.
  if (isDefined(STATS)) statReach(statBin(S_IIR, depth));
  if (
    isDefined(SHADOW)
      ? (pvNode || cutNode) && depth >= IIR_DEPTH && !tMove && excl == 0 && !shadowSkipIir(p)
      : (pvNode || cutNode) && depth >= IIR_DEPTH && !tMove && excl == 0
  ) {
    if (isDefined(STATS)) {
      statFire(statBin(S_IIR, depth));
      preFlags |= PF_IIR;
      const at = statGet(X_NODE + p);
      if (at >= 0) statWord(at, 11, preFlags | (statGet(X_NODE_NMP_SCORE + p) << 16));
    }
    depth--;
  }

  const cm = ssCont[p + SS - 1];
  const fm = ssCont[p + SS - 2];
  initPicker(p, tMove, killers[p], cm, fm, ssCont[p + SS - 4], CONT6 != 0 ? ssCont[p + SS - 6] : -1);
  const tNoisy = tMove != 0 && isNoisy(tMove);
  ssFailHigh[p + 1] = 0;
  let best = -INF;
  let bestMove = 0;
  let played = 0;
  let raises = 0;
  let quiets = 0;
  let captures = 0;
  let skipQuiets = false;
  if (isDefined(STATS)) {
    statSet(X_STAGE_QUIETS + p, 0);
    statSet(X_BEST_STAGE + p, 0);
    statSet(X_BEST_ORD + p, 0);
  }
  let m = 0;
  while ((m = nextMove(p, skipQuiets)) != 0) {
    if (m == excl) continue;
    if (isDefined(STATS)) statSet(X_MOVE_PRUNE + p, -1);
    // the picker's stage for this move, read now: the singular search and every child run the picker again
    const picked = pickedStage;
    const noisy =
      picked == STAGE_QUIET
        ? (m & (7 << 12)) != 0
        : picked == STAGE_KILLER
          ? false
          : picked != STAGE_TT || tNoisy;
    let pt = 0;
    let hist = 0;
    if (isDefined(STATS)) {
      pt = pieceTo(m);
      if (played != 0) {
        if (noisy) hist = <i32>captureHist[captureIndex(m, captureThreatsAt(p))];
        else {
          let cmh = 0;
          let fmh = 0;
          if (cm >= 0) cmh = <i32>contHist[cm + pt];
          if (fm >= 0) fmh = <i32>contHist[fm + pt];
          hist = <i32>butterfly[butterflyIndex(m, threatsAt(p))] + cmh + fmh;
          statSet(X_BUTTERFLY + p, butterflyIndex(m, threatsAt(p)));
          statSet(X_PAWN + p, pawnHistIndex(pt));
        }
      }
      // pruning, once a move has kept the node from a mated score; the root is spared, Ratchet's guard
      if (p != 0 && best > -MATE_IN_MAX) {
        const lmrDepth = max(0, depth - 1 - <i32>PRUNE_RED[(min(depth, 63) << 6) | min(played, 63)]);
        let mpWord2 = 0;
        if (statLogs(K_MOVE_PRUNE)) {
          const at = statRecord(K_MOVE_PRUNE, 0);
          statSet(X_MOVE_PRUNE + p, at);
          if (at >= 0) {
            const imp = improving ? 1 : 0;
            mpWord2 = min(depth, 63) | (min(lmrDepth, 63) << 6) | (min(played, 255) << 12) | ((picked & 15) << 20);
            let me = (noisy ? ME_NOISY : 0) | (check ? ME_CHECK : 0) | (pvNode ? ME_PV : 0);
            me |= (improving ? ME_IMPROVING : 0) | (cutNode ? ME_CUT : 0) | (pruneEval != staticEval ? ME_TT_ADJ : 0);
            if (givesCheck(m)) me |= ME_GIVES_CHECK;
            if (!noisy) {
              if (depth <= LMP_DEPTH && played >= LMP[(improving ? LMP_ROW : 0) + depth]) me |= ME_LMP;
              if (
                !check &&
                lmrDepth <= FUT_DEPTH &&
                pruneEval + FUT_BASE + FUT_PER_DEPTH * lmrDepth <= alpha &&
                hist < FUT_HISTORY[imp]
              ) me |= ME_FUT;
              if (lmrDepth <= HIST_PRUNE_DEPTH[imp] && hist < HIST_PRUNE_LIMIT[imp] * max(1, lmrDepth)) me |= ME_HIST;
            }
            if (
              depth <= SEE_DEPTH &&
              picked > STAGE_GOOD_NOISY &&
              !seeGe(m, noisy ? -SEE_NOISY * depth * depth : -SEE_QUIET * depth - ((hist * SEE_HISTORY) >> 10))
            ) me |= ME_SEE;
            if (
              !check &&
              depth <= BAD_NOISY_FUT_DEPTH &&
              picked == STAGE_BAD_NOISY &&
              staticEval + BAD_NOISY_FUT_MARGIN * depth <= alpha
            ) me |= ME_BAD_NOISY_FUT;
            statWord(at, 1, statGet(X_NODE + p + (excl != 0 ? 128 : 0)));
            statWord(at, 2, mpWord2 | (MP_SEARCHED << 24));
            statWord(at, 3, me);
            statWord(at, 4, m);
            statWord(at, 5, hist);
            statWord(at, 6, pruneEval - alpha);
            statWord(at, 7, staticEval - alpha);
            statWord(at, 8, best - alpha);
          }
        }
        if (!noisy) {
          // late move pruning, Ethereal 12.75 LateMovePruningCounts: it counts moves played and drops the move that
          // triggers it, as Weiss 2.0 AlphaBeta does, where Ethereal counts quiets seen and searches that move.
          // Feature: Futility_Pruning#Move_Count_Based_Pruning.
          statReach(statBin(S_LMP, depth));
          if (depth <= LMP_DEPTH && played >= LMP[(improving ? LMP_ROW : 0) + depth]) {
            statFire(statBin(S_LMP, depth));
            const at = statGet(X_MOVE_PRUNE + p);
            if (at >= 0) {
              statWord(at, 2, mpWord2 | (MP_LMP << 24));
              statWord(at, 10, max(0, quietRemaining(p)) << 16);
              statSet(X_MOVE_PRUNE + p, -1);
            }
            if (isDefined(SHADOW)) {
              runQuietTailShadow(
                SH_LMP, p, excl, at, depth, alpha, beta, cutNode, pvNode, check, improving, tNoisy, ttEntryPv(tt),
                raises, best, pruneEval, m, tMove, picked, hist, cm, fm, ssCont[p + SS - 4],
                CONT6 != 0 ? ssCont[p + SS - 6] : -1, quiets, played,
              );
            }
            skipQuiets = true;
            continue;
          }
          const qtAt = statRecord(K_QUIET_TRIED, 0);
          if (qtAt >= 0) {
            const imp = improving ? 1 : 0;
            const fut = !check && lmrDepth <= FUT_DEPTH && pruneEval + FUT_BASE + FUT_PER_DEPTH * lmrDepth <= alpha;
            statWord(qtAt, 1, statGet(X_BUTTERFLY + p));
            statWord(qtAt, 2, pt);
            statWord(qtAt, 3, cm);
            statWord(qtAt, 4, fm);
            statWord(qtAt, 5, ssCont[p + SS - 4]);
            statWord(qtAt, 6, CONT6 != 0 ? ssCont[p + SS - 6] : -1);
            statWord(qtAt, 7, statGet(X_PAWN + p));
            statWord(qtAt, 8, depth | (lmrDepth << 8));
            statWord(
              qtAt,
              9,
              imp | (fut ? 2 : 0) | (lmrDepth <= HIST_PRUNE_DEPTH[imp] ? 4 : 0) | (played == 0 ? 8 : 0),
            );
            statWord(qtAt, 10, hist);
          }
          // futility on the reduced depth, Ethereal 0e47e9b fmpMargin. Feature: Futility_Pruning.
          statReach(statBin(S_FUTILITY, lmrDepth));
          if (
            !check &&
            lmrDepth <= FUT_DEPTH &&
            pruneEval + FUT_BASE + FUT_PER_DEPTH * lmrDepth <= alpha &&
            hist < FUT_HISTORY[improving ? 1 : 0]
          ) {
            statFire(statBin(S_FUTILITY, lmrDepth));
            const at = statGet(X_MOVE_PRUNE + p);
            if (at >= 0) {
              statWord(at, 2, mpWord2 | (MP_FUTILITY << 24));
              statWord(at, 10, max(0, quietRemaining(p)) << 16);
              statSet(X_MOVE_PRUNE + p, -1);
            }
            if (isDefined(SHADOW)) {
              runQuietTailShadow(
                SH_FUTILITY, p, excl, at, depth, alpha, beta, cutNode, pvNode, check, improving, tNoisy, ttEntryPv(tt),
                raises, best, pruneEval, m, tMove, picked, hist, cm, fm, ssCont[p + SS - 4],
                CONT6 != 0 ? ssCont[p + SS - 6] : -1, quiets, played,
              );
            }
            skipQuiets = true;
            continue;
          }
          // history pruning at Ethereal 0e47e9b search's depths (params.ts HIST_PRUNE_DEPTH), with the killer not
          // exempt, where Ethereal exempts it and the counter move: `hist`, the three tables' sum, under a limit per
          // reduced ply, as Berserk d7e1f05 and Weiss c735b8f search test their quiet history's sum against a limit
          // per ply. Ethereal's smaller of the two continuation tables under a flat limit is the form not taken.
          // Feature: History_Leaf_Pruning.
          const imp = improving ? 1 : 0;
          statReach(statBin(S_HIST_PRUNE, lmrDepth));
          if (lmrDepth <= HIST_PRUNE_DEPTH[imp] && hist < HIST_PRUNE_LIMIT[imp] * max(1, lmrDepth)) {
            statFire(statBin(S_HIST_PRUNE, lmrDepth));
            const at = statGet(X_MOVE_PRUNE + p);
            if (at >= 0) {
              statWord(at, 2, mpWord2 | (MP_HIST_PRUNE << 24));
              statSet(X_MOVE_PRUNE + p, -1);
            }
            if (isDefined(SHADOW)) {
              runMoveShadow(
                SH_HIST_PRUNE, p, excl, at, depth, alpha, beta, cutNode, pvNode, check, improving, tNoisy,
                ttEntryPv(tt), raises, best, staticEval, pruneEval, m, false, picked, hist, played,
              );
            }
            continue;
          }
        }
        // SEE pruning, Ethereal 12.75 SEEPruningDepth: past the good captures; a quiet's bar moves by its history,
        // Clockwork f236181 Worker::search. Feature: Static_Exchange_Evaluation#Pruning.
        statReach(statBin(noisy ? S_SEE_NOISY : S_SEE_QUIET, depth));
        if (
          depth <= SEE_DEPTH &&
          picked > STAGE_GOOD_NOISY &&
          !seeGe(m, noisy ? -SEE_NOISY * depth * depth : -SEE_QUIET * depth - ((hist * SEE_HISTORY) >> 10))
        ) {
          statFire(statBin(noisy ? S_SEE_NOISY : S_SEE_QUIET, depth));
          const at = statGet(X_MOVE_PRUNE + p);
          if (at >= 0) {
            statWord(at, 2, mpWord2 | ((noisy ? MP_SEE_NOISY : MP_SEE_QUIET) << 24));
            statSet(X_MOVE_PRUNE + p, -1);
          }
          if (isDefined(SHADOW)) {
            runMoveShadow(
              noisy ? SH_SEE_NOISY : SH_SEE_QUIET, p, excl, at, depth, alpha, beta, cutNode, pvNode, check, improving,
              tNoisy, ttEntryPv(tt), raises, best, staticEval, pruneEval, m, noisy, picked, hist, played,
            );
          }
          continue;
        }
        // futility for the bad captures, Clockwork 662c568 Worker::search: they are the picker's last stage, so the
        // loop ends, and the score rises to the test's estimate. Feature: Futility_Pruning.
        statReach(statBin(S_BAD_NOISY_FUT, depth));
        if (
          !check &&
          depth <= BAD_NOISY_FUT_DEPTH &&
          picked == STAGE_BAD_NOISY &&
          staticEval + BAD_NOISY_FUT_MARGIN * depth <= alpha
        ) {
          statFire(statBin(S_BAD_NOISY_FUT, depth));
          const at = statGet(X_MOVE_PRUNE + p);
          if (at >= 0) {
            statWord(at, 2, mpWord2 | (MP_BAD_NOISY_FUT << 24));
            statWord(at, 10, max(0, badNoisyRemaining(p)) << 16);
            statSet(X_MOVE_PRUNE + p, -1);
          }
          if (isDefined(SHADOW)) {
            runBadNoisyTailShadow(
              SH_BAD_NOISY_FUT, p, excl, at, depth, alpha, beta, cutNode, pvNode, improving, ttEntryPv(tt), raises,
              best, pruneEval, m, tMove, played,
            );
          }
          const estimate = staticEval + BAD_NOISY_FUT_MARGIN * depth;
          if (abs(beta) < MATE_IN_MAX && best < estimate) best = estimate;
          break;
        }
      }
    } else if (!noisy) {
      // best > -MATE_IN_MAX implies played != 0; check LMP first so the LMP cutoff skips history and lmrDepth reads
      if (played != 0) {
        const canPrune = p != 0 && best > -MATE_IN_MAX;
        if (canPrune && depth <= LMP_DEPTH && played >= LMP[(improving ? LMP_ROW : 0) + depth]) {
          skipQuiets = true;
          continue;
        }
        pt = pieceTo(m);
        // three tables, the sum of Ethereal 12.75 getHistory, which Ethereal's limits and divisor are written for;
        // the 4-ply table orders moves (movepick.ts).
        // Features: History_Heuristic, Threat_History, History_Heuristic#Continuation_History.
        hist = <i32>butterfly[butterflyIndex(m, threatsAt(p))];
        if (cm >= 0) hist += <i32>contHist[cm + pt];
        if (fm >= 0) hist += <i32>contHist[fm + pt];
        if (canPrune) {
          const lmrDepth = max(0, depth - 1 - <i32>PRUNE_RED[(min(depth, 63) << 6) | min(played, 63)]);
          const imp = improving ? 1 : 0;
          if (
            !check &&
            lmrDepth <= FUT_DEPTH &&
            pruneEval + FUT_BASE + FUT_PER_DEPTH * lmrDepth <= alpha &&
            hist < FUT_HISTORY[imp]
          ) {
            skipQuiets = true;
            continue;
          }
          if (lmrDepth <= HIST_PRUNE_DEPTH[imp] && hist < HIST_PRUNE_LIMIT[imp] * max(1, lmrDepth)) continue;
          if (depth <= SEE_DEPTH && !seeGe(m, -SEE_QUIET * depth - ((hist * SEE_HISTORY) >> 10))) continue;
        }
      } else {
        pt = pieceTo(m);
      }
    } else {
      if (p != 0 && best > -MATE_IN_MAX && picked > STAGE_GOOD_NOISY) {
        if (depth <= SEE_DEPTH && !seeGe(m, -SEE_NOISY * depth * depth)) continue;
        if (
          !check &&
          depth <= BAD_NOISY_FUT_DEPTH &&
          picked == STAGE_BAD_NOISY &&
          staticEval + BAD_NOISY_FUT_MARGIN * depth <= alpha
        ) {
          const estimate = staticEval + BAD_NOISY_FUT_MARGIN * depth;
          if (abs(beta) < MATE_IN_MAX && best < estimate) best = estimate;
          break;
        }
      }
      pt = pieceTo(m);
      // singular search only runs when m == tMove (played == 0), so captureHist is safe to read here before doMove
      if (played != 0 && depth >= LMR_NOISY_MIN_DEPTH) hist = <i32>captureHist[captureIndex(m, captureThreatsAt(p))];
    }

    // extensions, Stash f91e750 search: none at the root, and none once the line is twice the
    // iteration's depth or has double-extended for half of it. Feature: Extensions.
    let ext = 0;
    let singular = false;
    if (
      m == tMove &&
      excl == 0 &&
      depth >= SE_DEPTH &&
      p != 0 &&
      p < 2 * rootDepth &&
      2 * ssDouble[p + SS] < rootDepth &&
      (ttEntryBound(tt) & BOUND_LOWER) != 0 &&
      abs(tScore) < MATE_IN_MAX &&
      ttEntryDepth(tt) >= depth - SE_TT_DEPTH
    ) {
      // singular extension: the node without its TT move, searched shallow below the TT score
      singular = true;
      const savedKiller = killers[p];
      const sBeta = tScore - (SE_MARGIN * depth) / SE_MARGIN_DIV;
      if (isDefined(STATS)) statSet(X_SE_START + p, <i32>nodeCount);
      excludedAt[p] = m;
      const sv = search(sBeta - 1, sBeta, depth / 2 + SE_SEARCH_ADD, cutNode);
      excludedAt[p] = 0;
      if (isDefined(SHADOW) ? stopped || shadowStoppedNow() : stopped) return 0;
      // the singular search reran this ply: put back its picker and its stack entries
      resumeAfterTT(p, tMove, savedKiller, cm, fm, ssCont[p + SS - 4], CONT6 != 0 ? ssCont[p + SS - 6] : -1);
      // the singular search ran this ply's hooks too; the TT move is the node's first, so nothing was counted yet
      if (isDefined(STATS)) {
        statSet(X_STAGE_QUIETS + p, 0);
        statSet(X_BEST_STAGE + p, 0);
        statSet(X_BEST_ORD + p, 0);
        statSet(X_MOVE_PRUNE + p, -1);
      }
      ssStatic[p + SS] = staticEval;
      if (isDefined(STATS)) ssRaw[p + SS] = raw;
      // Ratchet's guard: the count is of this move loop's children, not of the singular search's, which
      // Clockwork 641d9f5 Worker::search keeps. Feature: Late_Move_Reductions.
      ssFailHigh[p + 1] = 0;
      if (sv < sBeta) {
        // double extension, Stash f91e750 search, and its triple for a quiet TT move, which counts once against the
        // line's limit. Feature: Singular_Extensions.
        if (!pvNode && sBeta - sv > SE_DOUBLE_MARGIN && ssDouble[p + SS] <= SE_DOUBLE_MAX) {
          ext = !tNoisy && sBeta - sv > SE_TRIPLE_MARGIN ? 3 : 2;
          ssDouble[p + SS]++;
        } else ext = 1;
      } else if (sBeta >= beta) {
        // multicut: another move also clears beta
        if (isDefined(STATS)) {
          logSingular(
            p, depth, ttEntryDepth(tt), check, pvNode, cutNode, ttEntryPv(tt), tNoisy, true, 0, tScore, sBeta, sv,
            alpha, beta, ssDouble[p + SS], <i32>nodeCount - statGet(X_SE_START + p),
          );
          if (!check) {
            const at = statGet(X_NODE + p);
            if (at >= 0) statWord(at, 11, C_MULTICUT | preFlags | (sBeta << 16));
            const pn = statGet(X_NODE_PRE_NODES + p);
            const ns = statGet(X_NODE_NMP_SCORE + p);
            logNodeExit(
              p, 0, sBeta, 0, false, false, false, depth, 0, C_MULTICUT, 0, staticEval, alpha, beta, nodeStart, pn, ns,
            );
          }
        }
        return sBeta;
      } else if (tScore >= beta) {
        // negative extension
        ext = -1;
      } else if (cutNode) {
        // another move does as well at a node expected to cut, Weiss c735b8f AlphaBeta. Feature: Singular_Extensions.
        ext = -SE_NEG_CUT;
      } else if (tScore <= alpha) {
        // another move does as well and the TT move is not expected to raise alpha, Ethereal f71ac47 singularity.
        // Feature: Singular_Extensions.
        ext = -SE_NEG_ALPHA;
      }
      if (isDefined(STATS)) {
        logSingular(
          p, depth, ttEntryDepth(tt), check, pvNode, cutNode, ttEntryPv(tt), tNoisy, false, ext, tScore, sBeta, sv,
          alpha, beta, ext >= 2 ? ssDouble[p + SS] - 1 : ssDouble[p + SS], <i32>nodeCount - statGet(X_SE_START + p),
        );
      }
    }

    ssMove[p + SS] = m;
    ssCont[p + SS] = pt << 10;
    let before: u64 = 0;
    if (isDefined(STATS)) before = nodeCount;
    else if (p == 0) rootBefore = nodeCount;
    doMove(m);
    played++;
    ssQuietNumber[p + SS] = noisy ? 0 : played;
    // the check extension, on the move in the parent, under the same limits
    if (!singular && p != 0 && p < 2 * rootDepth && 2 * ssDouble[p + SS] < rootDepth) {
      knownCheck = inCheck();
      knownCheckKey = hash;
      if (knownCheck) ext = CHECK_EXT;
    }
    let newDepth = depth - 1 + ext;
    let v = 0;
    if (played == 1) {
      v = -search(-beta, -alpha, newDepth, pvNode ? false : !cutNode);
    } else {
      let full = true;
      let reSearch = false;
      if (isDefined(STATS)) {
        statSet(X_LMR + p, -1);
        statSet(X_LMR_BITS + p, 0);
        statSet(X_LMR_RED + p, 0);
        statSet(X_LMR_RES + p, 0);
        statSet(X_LMR_SCORE + p, 0);
      }
      // late move reductions, Ethereal 12.75 search's Step 15A, with r counted past the move's own ply, so 0 is no
      // reduction where Ethereal's R = 1 is. Its extension and king-evasion terms are left out, so an extension stays
      // in the reduced search, as in Weiss 2.0 AlphaBeta. A move that gives check gets no term of its own, where
      // Ethereal fcb6f77 search reduces it less, because the check extension already searches it a ply deeper here.
      // Feature: Late_Move_Reductions.
      if (depth >= (noisy ? LMR_NOISY_MIN_DEPTH : LMR_MIN_DEPTH)) {
        const lmrIdx = (min(depth, 63) << 6) | min(played, 63);
        let sum = 0;
        if (noisy) {
          // noisy moves, Weiss 95b0951 InitReductions's table with the quiets' node terms; Ethereal 12.75 search's
          // Step 15B reads capture history alone. Feature: Late_Move_Reductions.
          sum = <i32>LMR_NOISY_TBL[lmrIdx];
          sum -= LMR_HISTORY_STEP * max(-LMR_HISTORY_MAX, min(LMR_HISTORY_MAX, hist / LMR_NOISY_HISTORY_DIV));
        } else {
          sum = <i32>LMR_QUIET_TBL[lmrIdx];
          if (picked < STAGE_QUIET) sum -= LMR_EARLY_STAGE;
          // a noisy TT move, Stockfish 11 ttCapture. Feature: Late_Move_Reductions.
          if (tNoisy) sum += LMR_TT_NOISY;
          // history as a fraction of a ply, as Stockfish 96b1f64e search's statScore and Clockwork 2bc672f
          // Worker::search read it, capped at LMR_HISTORY_MAX steps; Weiss c735b8f AlphaBeta's whole steps are the
          // form not taken. Feature: Late_Move_Reductions.
          const histCap = LMR_HISTORY_STEP * LMR_HISTORY_MAX;
          const histTerm = max(-histCap, min(histCap, (LMR_HISTORY_STEP * hist) / LMR_HISTORY_DIV));
          if (isDefined(STATS)) {
            const at = statRecord(K_QUIET_REDUCED, 0);
            if (at >= 0) {
              statWord(at, 1, statGet(X_BUTTERFLY + p));
              statWord(at, 2, pt);
              statWord(at, 3, cm);
              statWord(at, 4, fm);
              statWord(at, 5, ssCont[p + SS - 4]);
              statWord(at, 6, CONT6 != 0 ? ssCont[p + SS - 6] : -1);
              statWord(at, 7, statGet(X_PAWN + p));
              statWord(at, 8, depth);
              statWord(at, 9, played);
              statWord(at, 10, hist);
            }
            statAdd(statBin(S_LMR_HISTORY, depth), <f64>histTerm);
          }
          sum -= histTerm;
        }
        // a node that is or was on a PV is spared the non-PV term, Berserk f05f9dc Negamax.
        // Feature: Late_Move_Reductions.
        if (!pvNode && !(LMR_TT_PV != 0 && ttEntryPv(tt))) sum += LMR_NON_PV;
        if (!improving) sum += LMR_NOT_IMPROVING;
        if (cutNode) sum += LMR_CUT_NODE;
        // this node's children keep failing high, Clockwork 641d9f5 fail_high_count; Stockfish a32d2086 cutoffCnt
        // counts over the parent's whole subtree. Feature: Late_Move_Reductions.
        if (ssFailHigh[p + 1] > LMR_FAIL_HIGH_COUNT) sum += LMR_FAIL_HIGH;
        // each raise of alpha here, Clockwork 641d9f5 alpha_raises; Stockfish 9eb7b607 search lowers the node's depth
        // instead. Feature: Late_Move_Reductions.
        sum += raises * LMR_ALPHA_RAISE;
        const r = min(depth - 2, max(sum >> 10, 0));
        if (isDefined(STATS)) {
          statAdd(statBin(noisy ? S_LMR_NOISY : S_LMR_QUIET, depth), <f64>r);
          if (!noisy) {
            statHit(S_LMR_TERM + T_EARLY_STAGE, picked < STAGE_QUIET);
            statHit(S_LMR_TERM + T_TT_NOISY, tNoisy);
          }
          statHit(S_LMR_TERM + T_NON_PV, !pvNode && !(LMR_TT_PV != 0 && ttEntryPv(tt)));
          statHit(S_LMR_TERM + T_NOT_IMPROVING, !improving);
          statHit(S_LMR_TERM + T_CUT_NODE, cutNode);
          statHit(S_LMR_TERM + T_FAIL_HIGH, ssFailHigh[p + 1] > LMR_FAIL_HIGH_COUNT);
          statHit(S_LMR_TERM + T_ALPHA_RAISE, raises > 0);
          const at = statRecord(K_LMR, 0);
          statSet(X_LMR + p, at);
          statSet(X_LMR_BITS + p, 0);
          if (at >= 0) {
            let flags = noisy ? L_NOISY : 0;
            if (pvNode) flags |= L_PV;
            if (ttEntryPv(tt)) flags |= L_TT_PV;
            if (improving) flags |= L_IMPROVING;
            if (cutNode) flags |= L_CUT;
            if (ssFailHigh[p + 1] > LMR_FAIL_HIGH_COUNT) flags |= L_FAIL_HIGH;
            if (tNoisy) flags |= L_TT_NOISY;
            if (inCheck()) flags |= L_GIVES_CHECK;
            if (p == 0) flags |= L_ROOT;
            statWord(at, 1, depth | (played << 8) | (picked << 16));
            statWord(at, 2, ext);
            statWord(at, 3, flags);
            statWord(at, 4, raises | (ssFailHigh[p + 1] << 16));
            statWord(at, 5, sum);
            const cap = LMR_HISTORY_STEP * LMR_HISTORY_MAX;
            const steps = max(-LMR_HISTORY_MAX, min(LMR_HISTORY_MAX, hist / LMR_NOISY_HISTORY_DIV));
            const stepped = LMR_HISTORY_STEP * steps;
            statWord(at, 6, noisy ? stepped : max(-cap, min(cap, (LMR_HISTORY_STEP * hist) / LMR_HISTORY_DIV)));
            statWord(at, 7, hist);
            statWord(at, 8, r);
            statWord(at, 10, alpha - best);
          }
        }
        if (r > 0) {
          if (isDefined(STATS)) {
            statReach(statBin(S_LMR_RESEARCH, depth));
            statSet(X_LMR_RED + p, <i32>nodeCount);
          }
          const reduced = newDepth - r;
          v = -search(-alpha - 1, -alpha, reduced, true);
          full = v > alpha;
          if (isDefined(STATS)) {
            statSet(X_LMR_RED + p, <i32>nodeCount - statGet(X_LMR_RED + p));
            statSet(X_LMR_SCORE + p, v);
            const at = statGet(X_LMR + p);
            if (at >= 0) statWord(at, 9, v - alpha);
            statSet(X_LMR_BITS + p, O_REDUCED | (full ? O_BEAT : 0));
          }
          if (full) {
            if (isDefined(STATS)) {
              statReach(statBin(S_LMR_DEEPER, depth));
              statReach(statBin(S_LMR_SHALLOWER, depth));
            }
            // the re-search's depth follows how far the reduced search beat the best, Stockfish c228f319
            // doDeeperSearch in Clockwork 641d9f5 Worker::search's form: a fixed margin. Weiss 95b0951 AlphaBeta's
            // margin grows with the reduction, and it has no shallower step.
            // Feature: Late_Move_Reductions#Re-searches.
            if (v > best + LMR_DEEPER) {
              if (isDefined(STATS)) {
                statFire(statBin(S_LMR_DEEPER, depth));
                statSet(X_LMR_BITS + p, statGet(X_LMR_BITS + p) | O_DEEPER);
              }
              newDepth++;
            } else if (newDepth > 1 && v < best + LMR_SHALLOWER * newDepth) {
              if (isDefined(STATS)) {
                statFire(statBin(S_LMR_SHALLOWER, depth));
                statSet(X_LMR_BITS + p, statGet(X_LMR_BITS + p) | O_SHALLOWER);
              }
              newDepth--;
            }
            full = reduced < newDepth;
            reSearch = full;
            if (isDefined(STATS)) {
              if (full) statFire(statBin(S_LMR_RESEARCH, depth));
            }
          }
        }
      }
      if (isDefined(SHADOW) ? full && !shadowStoppedNow() : full) {
        if (isDefined(STATS) && reSearch) statSet(X_LMR_RES + p, <i32>nodeCount);
        v = -search(-alpha - 1, -alpha, newDepth, !cutNode);
        if (isDefined(STATS)) {
          if (reSearch) {
            statSet(X_LMR_RES + p, <i32>nodeCount - statGet(X_LMR_RES + p));
            const bits = O_RESEARCH | (v > alpha ? O_RESEARCH_BEAT : 0);
            statSet(X_LMR_BITS + p, statGet(X_LMR_BITS + p) | bits);
          }
        }
        // a quiet's continuation history takes a re-search that failed low or high, Clockwork 641d9f5 Worker::search.
        // Feature: History_Heuristic#Continuation_History.
        if (
          reSearch &&
          !noisy &&
          LMR_CONT_UPDATE != 0 &&
          !(isDefined(SHADOW) ? stopped || shadowStoppedNow() : stopped)
        ) {
          const f4 = ssCont[p + SS - 4];
          const f6 = CONT6 != 0 ? ssCont[p + SS - 6] : -1;
          if (v <= alpha) rewardCont(pt, cm, fm, f4, f6, -malusAt(newDepth));
          else if (v >= beta) rewardCont(pt, cm, fm, f4, f6, bonusAt(newDepth));
        }
      }
      if (
        isDefined(SHADOW) ? pvNode && v > alpha && v < beta && !shadowStoppedNow() : pvNode && v > alpha && v < beta
      ) {
        v = -search(-beta, -alpha, newDepth, false);
        if (isDefined(STATS)) statSet(X_LMR_BITS + p, statGet(X_LMR_BITS + p) | O_PV_SEARCH);
      }
      if (isDefined(STATS)) {
        const at = statGet(X_LMR + p);
        if (at >= 0)
          statWord(at, 11, statGet(X_LMR_BITS + p) | (v > alpha ? O_ABOVE_ALPHA : 0) | (v >= beta ? O_AT_BETA : 0));
      }
    }
    undoMove(m);
    if (isDefined(STATS) && played > 1 && statLogs(K_LMR_WORK)) {
      const lmrAt = statGet(X_LMR + p);
      if (lmrAt >= 0) {
        const lwAt = statRecord(K_LMR_WORK, 0);
        if (lwAt >= 0) {
          const w6 = currentPhase() | (stopped ? 32 : 0) | (excl != 0 ? 64 : 0) | (check ? 128 : 0);
          statWord(lwAt, 1, lmrAt);
          statWord(lwAt, 2, check ? -1 : statGet(X_NODE + p + (excl != 0 ? 128 : 0)));
          statWord(lwAt, 3, statGet(X_LMR_RED + p));
          statWord(lwAt, 4, statGet(X_LMR_RES + p));
          statWord(lwAt, 5, <i32>min<u64>(0x7fffffff, nodeCount - before));
          statWord(lwAt, 6, w6);
          statWord(lwAt, 7, newDepth);
          statWord(lwAt, 8, depth - 1 + ext);
          statWord(lwAt, 9, best);
          statWord(lwAt, 10, statGet(X_LMR_SCORE + p));
          statWord(lwAt, 11, alpha);
        }
      }
    }
    if (ext >= 2) ssDouble[p + SS] = ssDouble[p + SS - 1];
    if (isDefined(SHADOW) ? stopped || shadowStoppedNow() : stopped) return 0;

    if (p == 0) {
      for (let i = 0; i < rootCount; i++) {
        if (rootMoves[i] == m) {
          rootNodes[i] += <f64>(nodeCount - (isDefined(STATS) ? before : rootBefore));
          break;
        }
      }
    }
    if (noisy) {
      if (captures < CAPTURES_MAX && (m & (7 << 12)) == 0) capturesTried[p * CAPTURES_MAX + captures++] = m;
    } else if (quiets < QUIETS_MAX) quietsTried[p * QUIETS_MAX + quiets++] = m;
    if (isDefined(STATS)) {
      if (!noisy && picked == STAGE_QUIET) statSet(X_STAGE_QUIETS + p, statGet(X_STAGE_QUIETS + p) + 1);
      const mpAt = statGet(X_MOVE_PRUNE + p);
      if (mpAt >= 0) {
        const lmrBits = statGet(X_LMR_BITS + p);
        let mo = (v > best ? MO_BEAT_BEST : 0) | (v > alpha ? MO_BEAT_ALPHA : 0) | (v >= beta ? MO_BEAT_BETA : 0);
        if ((lmrBits & O_REDUCED) != 0) mo |= MO_REDUCED;
        if ((lmrBits & O_RESEARCH) != 0) mo |= MO_RESEARCH;
        if (ext > 0) mo |= MO_EXTENDED;
        statWord(mpAt, 9, v - alpha);
        statWord(mpAt, 10, mo);
        statWord(mpAt, 11, <i32>min<u64>(0x7fffffff, nodeCount - before));
      }
    }

    if (v > best) {
      best = v;
      if (v > alpha) {
        bestMove = m;
        if (isDefined(STATS)) {
          statSet(X_BEST_STAGE + p, picked);
          statSet(X_BEST_ORD + p, statGet(X_STAGE_QUIETS + p));
        }
        if (pvNode) {
          updatePv(p, m);
          if (p == 0) rootRaise = v;
        }
        if (v >= beta) {
          if (isDefined(STATS)) statAdd(statBin(S_CUT_STAGE, picked), <f64>played);
          ssFailHigh[p]++;
          break;
        }
        alpha = v;
        raises++;
      }
    }
  }

  // with its one move left out, a node with no other move fails low (Stash f91e750 search).
  // Feature: Singular_Extensions.
  if (played == 0) {
    if (isDefined(STATS) && !check) {
      const ret = excl ? alpha : 0;
      const nSlot = p + (excl != 0 ? 128 : 0);
      const at = statGet(X_NODE + nSlot);
      if (at >= 0) statWord(at, 11, C_NO_MOVES | preFlags | (ret << 16));
      const pn = statGet(X_NODE_PRE_NODES + nSlot);
      const ns = statGet(X_NODE_NMP_SCORE + nSlot);
      logNodeExit(
        p, excl, ret, 0, false, false, false, depth, 0, C_NO_MOVES, 0, staticEval, alpha, beta, nodeStart, pn, ns,
      );
    }
    return excl ? alpha : check ? -MATE + p : 0;
  }
  if (isDefined(SHADOW)) {
    if (shadowActive()) return best;
    if (best >= beta && !pvNode && !check && excl == 0 && depth >= NMP_DEPTH) {
      logShadowDeep(
        SH_LOOP_CUT, p, 0, depth, cutNode, pvNode, improving, alpha, beta, best, staticEval, pruneEval, preFlags,
        tt != 0, tMove, tScore, ttEntryBound(tt), ttEntryDepth(tt), statGet(X_NODE_PRE_NODES + p),
      );
    }
  }
  // a cut far above beta counts as one from a ply deeper, for the bonus and the malus, Clockwork 641d9f5 bonus_depth.
  // Feature: History_Heuristic.
  if (best >= beta) {
    updateHistories(bestMove, depth, depth + (best - beta >= HIST_DEEP_MARGIN ? 1 : 0), p, quiets, captures);
    // the parent's first move, a quiet, is refuted here, Stockfish 11 update_all_stats.
    // Feature: History_Heuristic#Continuation_History.
    if (HIST_PRIOR_MALUS != 0 && ssQuietNumber[p + SS - 1] == 1) rewardPrior(p, -malusAt(depth + 1));
  } else if (
    !bestMove &&
    HIST_PRIOR_BONUS_DEPTH != 0 &&
    (depth >= HIST_PRIOR_BONUS_DEPTH || pvNode) &&
    ssQuietNumber[p + SS - 1] != 0
  ) {
    // no move raised alpha: the parent's quiet move caused the fail low, Stockfish 8fd34d77 search.
    // Feature: History_Heuristic#Continuation_History.
    rewardPrior(p, bonusAt(depth));
  } else if (HIST_ALPHA_BONUS != 0 && bestMove && !isNoisy(bestMove)) raiseHistories(bestMove, depth, p, quiets);
  const bound = best >= beta ? BOUND_LOWER : bestMove ? BOUND_EXACT : BOUND_UPPER;
  if (isDefined(STATS)) {
    const at = bestMove != 0 && !isNoisy(bestMove) ? statRecord(K_QUIET_BEST, quiets) : -1;
    if (at >= 0) {
      statWord(at, 1, statGet(X_GEN + p));
      statWord(at, 2, (bestMove & 4095) | (movePromo(bestMove) ? 1 << 25 : 0));
      statWord(at, 3, bound == BOUND_LOWER ? 1 : 0);
      statWord(at, 4, depth);
      statWord(at, 5, statGet(X_BEST_STAGE + p));
      statWord(at, 6, statGet(X_BEST_ORD + p));
      statWord(at, 7, quiets);
      statWord(at, 8, played);
      statWord(at, 9, excl != 0 ? 1 : 0);
      statWord(at, 10, STAGE_QUIET);
      for (let i = 0; i < quiets; i++) {
        const q = quietsTried[p * QUIETS_MAX + i];
        statWord(at, 12 + i, (q & 4095) | (movePromo(q) ? 1 << 25 : 0));
      }
    }
    if (!check) {
      const nSlot = p + (excl != 0 ? 128 : 0);
      const noisyBest = bestMove != 0 && isNoisy(bestMove);
      const mateBest = abs(best) >= MATE_IN_MAX;
      const upd =
        excl == 0 &&
        !mateBest &&
        !noisyBest &&
        !(bound == BOUND_LOWER && best <= staticEval) &&
        !(bound == BOUND_UPPER && best >= staticEval);
      const pn = statGet(X_NODE_PRE_NODES + nSlot);
      const ns = statGet(X_NODE_NMP_SCORE + nSlot);
      logNodeExit(
        p, excl, best, bound, noisyBest, mateBest, upd, depth, played, C_NONE, raises, staticEval, alpha, beta,
        nodeStart, pn, ns,
      );
    }
  }
  // correction history, Stash 302136d search: not in check, not an excluded search (Clockwork 641d9f5 Worker::search;
  // Stash f91e750 search updates there too), non-mate score (Ratchet's own guard: Stockfish 17 search and Stash
  // 302136d have none), no noisy best move, and the bound says the eval was wrong in that direction.
  // Feature: Static_Evaluation_Correction_History.
  if (
    !check &&
    excl == 0 &&
    abs(best) < MATE_IN_MAX &&
    !(bestMove && isNoisy(bestMove)) &&
    !(bound == BOUND_LOWER && best <= staticEval) &&
    !(bound == BOUND_UPPER && best >= staticEval)
  ) updateCorrection(side, depth, best - staticEval, contSlot(cm, fm));
  ttStore(
    excl ? hash ^ (<u64>excl * EXCLUDED_MIX) : hash,
    bestMove,
    scoreToTT(best, p),
    raw,
    depth,
    bound,
    pvNode || ttEntryPv(tt),
  );
  return best;
}

/** whether a move gives check: the core's make and unmake alone, since no eval state is read */
@inline function givesCheck(m: i32): bool {
  make(m);
  const given = inCheck();
  unmake(m);
  return given;
}

/**
 * The quiescence search: stand pat, then captures and queen promotions that pass
 * SEE >= 0 (Weiss 2568fb7 Quiescence); in check, every evasion until one scores
 * above a mate, then only those (QS_EVASIONS). Delta pruning skips a capture
 * that gives no check and whose victim cannot lift stand pat to alpha, and the
 * skip raises the score to that estimate, so the upper bound holds for the skipped
 * capture too (Stash f91e750 qsearch). It probes and stores the TT at depth 0, never
 * as an exact bound (Stockfish 45e5e65a qsearch).
 * Features: Quiescence_Search, Delta_Pruning, Static_Exchange_Evaluation#Pruning, Transposition_Table.
 */
function qsearch(alpha: i32, beta: i32): i32 {
  const p = ply;
  const pvNode = beta - alpha > 1;
  if (pvNode) {
    if (isDefined(SHADOW)) {
      if (!shadowActive()) pvLen[p] = p;
    } else pvLen[p] = p;
  }
  if (isDefined(SHADOW)) {
    if (shadowActive()) {
      if (shadowNodeTick()) return 0;
    } else {
      nodeCount++;
      if (checkStop()) return 0;
    }
  } else {
    nodeCount++;
    if ((nodeCount & 1023) == 0) {
      if (completed >= 1 && mustStop(<f64>nodeCount)) {
        stopped = true;
        return 0;
      }
    }
  }
  if (halfmove >= 4 && (halfmove >= 100 || isRepetition())) return drawScore();
  const check = hash == knownCheckKey ? knownCheck : inCheck();
  if (p >= PLY_GUARD) return check ? 0 : evalCached();

  const tt = ttProbe(hash);
  if (isDefined(STATS)) statHit(S_TT_QS + Q_PROBE, tt != 0);
  let tScore = 0;
  let ttPvFlag = pvNode;
  if (tt != 0) {
    tScore = scoreFromTT(ttEntryScore(tt), p);
    if (!pvNode && halfmove < 90 && boundCuts(ttEntryBound(tt), tScore, alpha, beta)) {
      if (isDefined(STATS)) statHit(S_TT_QS + ttEntryBound(tt), ttEntryDepth(tt) > 0);
      return tScore;
    }
    if (LMR_TT_PV != 0 && ttEntryPv(tt)) ttPvFlag = true;
  }

  let best = -MATE + p;
  let raw = EVAL_NONE;
  if (!check) {
    const te = tt != 0 ? ttEntryEval(tt) : EVAL_NONE;
    raw = te != EVAL_NONE ? te : evalCached();
    best = raw + correction(side, contSlot(ssCont[p + SS - 1], ssCont[p + SS - 2]));
    if (halfmove > 12) {
      const d = best * (256 - halfmove);
      best = (d + ((d >> 31) & 255)) >> 8;
    }
    if (tt != 0) best = ttAdjustedEval(best, true, ttEntryBound(tt), tScore);
    if (best >= beta) return best;
    if (best > alpha) alpha = best;
  }

  // fixed before the loop, as Stash f91e750 qsearch does: a skip raises best, and a running base would read that raise.
  // Feature: Delta_Pruning.
  const deltaBase = best;
  const base = p * MAX_MOVES;
  const end = generateMoves(MOVES, base, check);
  if (check && end == base) return -MATE + p;
  // a single move needs no ordering, so skip ttMoveOf, threat generation and scoring; out of check every move is noisy
  if (end - base > 1) {
    const rawM = ttEntryMove(tt);
    const tMove = rawM ? ttMoveOf(rawM) : 0;
    const ct = captureThreatsAt(p);
    if (!check) {
      for (let i = base; i < end; i++) {
        const m = MOVES[i];
        SCORES[i] = m == tMove ? TT_SCORE : captureScore(m, ct);
      }
    } else {
      const threats = threatsAt(p);
      for (let i = base; i < end; i++) {
        const m = MOVES[i];
        SCORES[i] =
          m == tMove
            ? TT_SCORE
            : isNoisy(m)
              ? captureScore(m, ct) + (1 << 18)
              : quietScore(m, -1, -1, -1, -1, threats);
      }
    }
  }
  let bestMove = 0;
  for (let i = base; i < end; i++) {
    const m = pickBest(i, end);
    if (!check) {
      if (!seeGe(m, 0)) continue;
      if ((m & (7 << 12)) == 0 && deltaBase > -MATE_IN_MAX) {
        // Stash 007850d qsearch's second test: when stand pat is that far below alpha without a victim, only a
        // capture that wins material is searched. Feature: Delta_Pruning.
        const low = deltaBase + QS_DELTA;
        let estimate = low + DELTA_VICTIM[victimOf(m)];
        if (estimate > alpha && QS_SEE != 0 && low <= alpha && !seeGe(m, 1)) estimate = low;
        if (estimate <= alpha && !givesCheck(m)) {
          if (estimate > best) best = estimate;
          continue;
        }
      }
    } else if (QS_EVASIONS != 0 && best > -MATE_IN_MAX && (!isNoisy(m) || !seeGe(m, 0))) {
      // Weiss 95b0951 Quiescence: one evasion that is not mated answers the check, and the rest are held to
      // qsearch's moves. Feature: Quiescence_Search.
      continue;
    }
    // the main search's rows end at the horizon; the sixth correction table reads on through qsearch
    if (CORR_CONT != 0) ssCont[p + SS] = pieceTo(m) << 10;
    doMove(m);
    const v = -qsearch(-beta, -alpha);
    undoMove(m);
    if (isDefined(SHADOW) ? stopped || shadowStoppedNow() : stopped) return 0;
    if (v > best) {
      best = v;
      if (v > alpha) {
        bestMove = m;
        if (v >= beta) break;
        alpha = v;
      }
    }
  }
  ttStore(hash, bestMove, scoreToTT(best, p), raw, 0, best >= beta ? BOUND_LOWER : BOUND_UPPER, ttPvFlag);
  return best;
}

// ---------------------------------------------------------------- iterative deepening

/**
 * The state a search starts from: the counters at zero, the stack empty, the
 * root's moves listed with no nodes spent.
 */
export function startSearch(): void {
  stopped = false;
  nodeCount = 0;
  completed = 0;
  rootPvLen = 0;
  bestScore = 0;
  ttNewSearch();
  for (let i = 0; i < MAX_PLY + SS + 1; i++) {
    ssMove[i] = 0;
    ssCont[i] = -1;
    ssStatic[i] = EVAL_NONE;
    ssRaw[i] = EVAL_NONE;
    ssDouble[i] = 0;
    ssQuietNumber[i] = 0;
  }
  for (let i = 0; i < MAX_PLY + 1; i++) excludedAt[i] = 0;
  for (let i = 0; i < MAX_PLY + 2; i++) ssFailHigh[i] = 0;
  rootCount = generateMoves(rootMoves, 0, true);
  for (let i = 0; i < rootCount; i++) rootNodes[i] = 0;
  activePvLine = 0;
  mpvExcludeCount = 0;
  mpvSeedMove = 0;
}

/**
 * One search of the root at `depth` with the window (alpha, beta), for the window
 * gate: no deepening, no aspiration and no clock. Returns the fail-soft score in
 * the engine's unit; a root with no legal move scores as any such node does.
 */
export function searchWindow(alpha: i32, beta: i32, depth: i32): i32 {
  startSearch();
  rootDepth = depth;
  return search(alpha, beta, depth, false);
}

/**
 * Searches the core's position by iterative deepening to `maxDepth`, or until the
 * time rules or the host stop it once an iteration has finished. Returns the best
 * move, or 0 when the position has no legal move.
 *
 * A stop inside an iteration keeps what that iteration found, Stockfish 11 Thread::search, where a root move that
 * finishes as the new best takes its score at once and a stop keeps the sorted root moves: the line of a root move
 * that the cut search finished above its alpha is returned and reported, at the cut iteration's depth. Rejected:
 * Ethereal 12.75 iterativeDeepening, which takes an iteration's move only when the iteration finishes, so the nodes
 * after the last finished iteration change no move. A cut search in which no root move finished above alpha changes
 * nothing, and `completed` stays the last finished depth.
 * Feature: Iterative_Deepening.
 */
/**
 * Filtered ply-0 root search used only when MultiPV exclusions or `go ... searchmoves` are active, keeping the hot
 * `search()` function completely untouched in single-PV unrestricted games (Ethereal 12.75 search root filtering;
 * rejected: Stash 37 RootMoveList replacing ply-0 picking unconditionally). Feature: Principal_Variation#MultiPV.
 */
function searchRoot(alpha: i32, beta: i32, depth: i32): i32 {
  pvLen[0] = 0;
  nodeCount++;
  if ((nodeCount & 1023) == 0) {
    if (completed >= 1 && mustStop(<f64>nodeCount)) {
      stopped = true;
      return 0;
    }
  }
  const check = inCheck();
  const tt = ttProbe(hash);
  let tMove = mpvSeedMove;
  if (tMove == 0 && tt != 0) {
    const rawM = ttEntryMove(tt);
    if (rawM) {
      const m = ttMoveOf(rawM);
      if (m != 0 && !isRootSkipped(m)) tMove = m;
    }
  }
  let staticEval = EVAL_NONE;
  let raw = EVAL_NONE;
  const improving = !check;
  if (!check) {
    const te = tt != 0 ? ttEntryEval(tt) : EVAL_NONE;
    raw = te != EVAL_NONE ? te : evalCached();
    staticEval = raw + correction(side, contSlot(-1, -1));
    if (halfmove > 12) {
      const d = staticEval * (256 - halfmove);
      staticEval = (d + ((d >> 31) & 255)) >> 8;
    }
  }
  ssStatic[SS] = staticEval;
  if (isDefined(STATS)) ssRaw[SS] = raw;
  if (depth >= IIR_DEPTH && !tMove) depth--;

  initPicker(0, tMove, killers[0], -1, -1, -1, -1);
  const tNoisy = tMove != 0 && isNoisy(tMove);
  ssFailHigh[1] = 0;
  let best = -INF;
  let bestMove = 0;
  let played = 0;
  let raises = 0;
  let quiets = 0;
  let captures = 0;
  let m = 0;
  while ((m = nextMove(0, false)) != 0) {
    if (isRootSkipped(m)) continue;
    const picked = pickedStage;
    const noisy =
      picked == STAGE_QUIET
        ? (m & (7 << 12)) != 0
        : picked == STAGE_KILLER
          ? false
          : picked != STAGE_TT || tNoisy;
    const pt = pieceTo(m);
    let hist = 0;
    if (played != 0) {
      if (noisy) {
        if (depth >= LMR_NOISY_MIN_DEPTH) hist = <i32>captureHist[captureIndex(m, captureThreatsAt(0))];
      } else {
        hist = <i32>butterfly[butterflyIndex(m, threatsAt(0))];
      }
    }
    ssMove[SS] = m;
    ssCont[SS] = pt << 10;
    const before = nodeCount;
    doMove(m);
    played++;
    ssQuietNumber[SS] = noisy ? 0 : played;
    let newDepth = depth - 1;
    let v = 0;
    if (played == 1) {
      v = -search(-beta, -alpha, newDepth, false);
    } else {
      let full = true;
      if (depth >= (noisy ? LMR_NOISY_MIN_DEPTH : LMR_MIN_DEPTH)) {
        const lmrIdx = (min(depth, 63) << 6) | min(played, 63);
        let sum = 0;
        if (noisy) {
          sum = <i32>LMR_NOISY_TBL[lmrIdx];
          sum -= LMR_HISTORY_STEP * max(-LMR_HISTORY_MAX, min(LMR_HISTORY_MAX, hist / LMR_NOISY_HISTORY_DIV));
        } else {
          sum = <i32>LMR_QUIET_TBL[lmrIdx];
          if (picked < STAGE_QUIET) sum -= LMR_EARLY_STAGE;
          if (tNoisy) sum += LMR_TT_NOISY;
          const histCap = LMR_HISTORY_STEP * LMR_HISTORY_MAX;
          sum -= max(-histCap, min(histCap, (LMR_HISTORY_STEP * hist) / LMR_HISTORY_DIV));
        }
        if (!improving) sum += LMR_NOT_IMPROVING;
        if (ssFailHigh[1] > LMR_FAIL_HIGH_COUNT) sum += LMR_FAIL_HIGH;
        sum += raises * LMR_ALPHA_RAISE;
        const r = min(depth - 2, max(sum >> 10, 0));
        if (r > 0) {
          const reduced = newDepth - r;
          v = -search(-alpha - 1, -alpha, reduced, true);
          full = v > alpha;
          if (full) {
            if (v > best + LMR_DEEPER) newDepth++;
            else if (newDepth > 1 && v < best + LMR_SHALLOWER * newDepth) newDepth--;
            full = reduced < newDepth;
          }
        }
      }
      if (full) v = -search(-alpha - 1, -alpha, newDepth, true);
      if (v > alpha && v < beta) v = -search(-beta, -alpha, newDepth, false);
    }
    undoMove(m);
    if (stopped) return 0;

    for (let i = 0; i < rootCount; i++) {
      if (rootMoves[i] == m) {
        rootNodes[i] += <f64>(nodeCount - before);
        break;
      }
    }
    if (noisy) {
      if (captures < CAPTURES_MAX && (m & (7 << 12)) == 0) capturesTried[captures++] = m;
    } else if (quiets < QUIETS_MAX) quietsTried[quiets++] = m;

    if (v > best) {
      best = v;
      if (v > alpha) {
        bestMove = m;
        updatePv(0, m);
        rootRaise = v;
        if (v >= beta) {
          ssFailHigh[0]++;
          break;
        }
        alpha = v;
        raises++;
      }
    }
  }
  if (played == 0) return check ? -MATE : 0;
  if (best >= beta) {
    updateHistories(bestMove, depth, depth + (best - beta >= HIST_DEEP_MARGIN ? 1 : 0), 0, quiets, captures);
  } else if (HIST_ALPHA_BONUS != 0 && bestMove && !isNoisy(bestMove) && (depth > 3 || quiets > 1)) {
    rewardQuietLoop(
      bestMove,
      (bonusAt(depth) * HIST_ALPHA_BONUS) >> 10,
      -((malusAt(depth) * HIST_ALPHA_BONUS) >> 10),
      0,
      quiets,
    );
  }
  return best;
}

/**
 * MultiPV iterative deepening (CPW "Principal Variation#MultiPV"): searches `kCount` distinct root lines per
 * iteration, skipping previously selected lines at ply 0 (Ethereal 12.75 search), centering each line's
 * aspiration window on its own previous score (Stockfish 11 Thread::search; rejected: Ethereal 12.75 using
 * line 0's score for every PV line, and Stash 37 sorting a full RootMove array even when MultiPV is 1),
 * sorting completed lines by score descending, and emitting `multipv 1..kCount`.
 * Feature: Principal_Variation#MultiPV.
 */
function thinkMultiPv(maxDepth: i32, kCount: i32): i32 {
  ensureMpv();
  let prevCount = 0;
  let previous = 0;
  for (let depth = 1; depth <= maxDepth; depth++) {
    rootDepth = depth;
    let done = 0;
    for (let pvIdx = 0; pvIdx < kCount; pvIdx++) {
      mpvExcludeCount = pvIdx;
      const filtered = pvIdx != 0 || searchMovesActive;
      mpvSeedMove = depth > 1 && pvIdx < prevCount && !isRootSkipped(mpvPrevMoves[pvIdx]) ? mpvPrevMoves[pvIdx] : 0;
      let delta = ASP_DELTA;
      let alpha = -INF;
      let beta = INF;
      if (depth >= ASP_DEPTH && pvIdx < prevCount) {
        const prevS = mpvPrevScores[pvIdx];
        alpha = max(prevS - delta, -INF);
        beta = min(prevS + delta, INF);
      }
      let d = depth;
      let v = 0;
      let highLen = 0;
      let highScore = 0;
      while (true) {
        v = filtered ? searchRoot(alpha, beta, d) : search(alpha, beta, d, false);
        if (stopped) break;
        if (v <= alpha) {
          beta = (alpha + beta) / 2;
          alpha = max(v - delta, -INF);
          d = depth;
          highLen = 0;
        } else if (v >= beta) {
          beta = min(v + delta, INF);
          if (abs(v) < MATE_IN_MAX) d = max(1, d - 1);
          highLen = pvLen[0];
          for (let i = 0; i < highLen; i++) highPv[i] = pvTable[i];
          highScore = v;
        } else break;
        delta += delta / 2;
      }
      if (stopped) {
        if (pvIdx == 0 && completed == 0) {
          if (pvLen[0] > 0) {
            rootPvLen = pvLen[0];
            for (let i = 0; i < rootPvLen; i++) rootPv[i] = pvTable[i];
            bestScore = rootRaise;
            activePvLine = 0;
            hostIteration(depth, hostScore(bestScore), <f64>nodeCount);
          } else if (highLen > 0) {
            rootPvLen = highLen;
            for (let i = 0; i < rootPvLen; i++) rootPv[i] = highPv[i];
            bestScore = highScore;
            activePvLine = 0;
            hostIteration(depth, hostScore(bestScore), <f64>nodeCount);
          }
        }
        break;
      }
      if (pvLen[0] == 0) break;
      curMoves[pvIdx] = pvTable[0];
      curScores[pvIdx] = v;
      curPvLens[pvIdx] = pvLen[0];
      const base = pvIdx * MAX_PLY;
      for (let i = 0; i < pvLen[0]; i++) curPvLines[base + i] = pvTable[i];
      done++;
    }

    if (done > 0) {
      // stable insertion sort by descending score across the completed lines of this iteration
      for (let i = 0; i < done; i++) mpvOrder[i] = i;
      for (let i = 1; i < done; i++) {
        const idx = mpvOrder[i];
        const sc = curScores[idx];
        let j = i - 1;
        while (j >= 0 && curScores[mpvOrder[j]] < sc) {
          mpvOrder[j + 1] = mpvOrder[j];
          j--;
        }
        mpvOrder[j + 1] = idx;
      }
      for (let k = 0; k < done; k++) {
        const src = mpvOrder[k];
        mpvPrevMoves[k] = curMoves[src];
        mpvPrevScores[k] = curScores[src];
        mpvScores[k] = curScores[src];
        const len = curPvLens[src];
        mpvPvLens[k] = len;
        const dstBase = k * MAX_PLY;
        const srcBase = src * MAX_PLY;
        for (let i = 0; i < len; i++) mpvPvLines[dstBase + i] = curPvLines[srcBase + i];
      }
      rootPvLen = mpvPvLens[0];
      for (let i = 0; i < rootPvLen; i++) rootPv[i] = mpvPvLines[i];
      bestScore = mpvScores[0];
      for (let k = 0; k < done; k++) {
        activePvLine = k;
        hostIteration(depth, hostScore(mpvScores[k]), <f64>nodeCount);
      }
      activePvLine = 0;
    }

    if (stopped) break;
    prevCount = done;
    completed = depth;

    const best = rootPv[0];
    let share: f64 = 0;
    for (let i = 0; i < rootCount; i++) if (rootMoves[i] == best) share = rootNodes[i] / max<f64>(1, <f64>nodeCount);
    const uncertain = depth > 1 && best != previous;
    previous = best;
    if (!mayContinue(<f64>nodeCount, share, uncertain, bestScore)) break;
  }
  mpvExcludeCount = 0;
  mpvSeedMove = 0;
  activePvLine = 0;
  return rootPvLen ? rootPv[0] : searchMovesActive ? searchMoves[0] : rootMoves[0];
}

export function think(maxDepth: i32): i32 {
  startSearch();
  const avail = searchMovesActive ? searchMoveCount : rootCount;
  if (avail == 0) return 0;
  const kCount = min(multiPvCount, avail);
  if (kCount > 1) return thinkMultiPv(maxDepth, kCount);
  const filtered = searchMovesActive;

  let score = 0;
  let previous = 0;
  for (let depth = 1; depth <= maxDepth; depth++) {
    rootDepth = depth;
    // aspiration, Ethereal 12.75 aspirationWindow: fail low halves beta down, fail high searches one ply less; the
    // failed bound widens from the score, as in Stockfish 11 Thread::search, where Ethereal widens from the old bound.
    // Feature: Aspiration_Windows.
    let delta = ASP_DELTA;
    let alpha = -INF;
    let beta = INF;
    if (depth >= ASP_DEPTH) {
      alpha = max(score - delta, -INF);
      beta = min(score + delta, INF);
    }
    let d = depth;
    let v = 0;
    // a root move that failed high in this iteration: its line stands if the wider search is cut before any root move
    // finishes, and a fail low after it drops it
    let highLen = 0;
    let highScore = 0;
    while (true) {
      v = filtered ? searchRoot(alpha, beta, d) : search(alpha, beta, d, false);
      if (stopped) break;
      if (v <= alpha) {
        beta = (alpha + beta) / 2;
        alpha = max(v - delta, -INF);
        d = depth;
        highLen = 0;
      } else if (v >= beta) {
        beta = min(v + delta, INF);
        if (abs(v) < MATE_IN_MAX) d = max(1, d - 1);
        highLen = pvLen[0];
        for (let i = 0; i < highLen; i++) highPv[i] = pvTable[i];
        highScore = v;
      } else break;
      delta += delta / 2;
    }
    if (stopped) {
      // the root's row of the PV table is written only after a root move's search has finished above alpha, so at a
      // stop it holds a finished move's line or nothing
      if (pvLen[0] > 0) {
        rootPvLen = pvLen[0];
        for (let i = 0; i < rootPvLen; i++) rootPv[i] = pvTable[i];
        bestScore = rootRaise;
        hostIteration(depth, hostScore(bestScore), <f64>nodeCount);
      } else if (highLen > 0) {
        rootPvLen = highLen;
        for (let i = 0; i < rootPvLen; i++) rootPv[i] = highPv[i];
        bestScore = highScore;
        hostIteration(depth, hostScore(bestScore), <f64>nodeCount);
      }
      break;
    }

    score = v;
    completed = depth;
    rootPvLen = pvLen[0];
    for (let i = 0; i < rootPvLen; i++) rootPv[i] = pvTable[i];
    bestScore = v;
    hostIteration(depth, hostScore(v), <f64>nodeCount);

    const best = rootPv[0];
    let share: f64 = 0;
    for (let i = 0; i < rootCount; i++) if (rootMoves[i] == best) share = rootNodes[i] / max<f64>(1, <f64>nodeCount);
    const uncertain = depth > 1 && best != previous;
    previous = best;
    if (!mayContinue(<f64>nodeCount, share, uncertain, v)) break;
  }
  return rootPvLen ? rootPv[0] : searchMovesActive ? searchMoves[0] : rootMoves[0];
}

