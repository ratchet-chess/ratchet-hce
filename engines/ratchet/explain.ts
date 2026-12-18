/**
 * Cold HCE evaluation explanation and quiet-leaf resolution for UCI `eval detail [quiet]` and `eval json [quiet]`.
 * Never called from `evalFast()` or `search()`, and all scratch/output buffers are heap-allocated on first use so
 * normal play keeps zero memory-layout or codegen overhead.
 *
 * The text table follows Stockfish 15 `Eval::trace` (White MG/EG, Black MG/EG, Total MG/EG in pawns, White POV,
 * ending with `Final evaluation ... (white side)` and Ratchet's `eval cp <n>` for side-to-move compatibility with
 * `tools/texel/uci.ts`). Rejected: Stockfish 19 NNUE bucket-only trace (no classical chess terms) and Stockfish 15's
 * leave-one-out piece grid (HCE attributes exact per-piece PSQT, mobility and piece terms directly). Quiet-leaf mode
 * resolves tactical captures and check evasions via a cold triangular-PV quiescence search (`explainQsearch`) before
 * tracing the reached quiet board, then restores the core's position.
 *
 * Features: Evaluation, Quiescence_Search, Tapered_Eval, Draw_Evaluation.
 */
import { MAX_MOVES } from "../../core/constants";
import { generateMoves } from "../../core/movegen";
import { board, halfmove, inCheck, isRepetition, make, side, unmake } from "../../core/position";
import { UNITS_PER_CP, evaluateScratch } from "./eval";
import { analyzePosition } from "./explain-pieces";
import {
  M_BACKWARD_PAWN,
  M_BISHOP_BAD_PAWNS,
  M_BISHOP_KING_RING,
  M_BISHOP_LONG_DIAGONAL,
  M_BISHOP_OUTPOST,
  M_BISHOP_PAIR,
  M_BISHOP_XRAY_PAWNS,
  M_BLOCKED_PAWN,
  M_BURIED_ROOK,
  M_CANDIDATE_PASSER,
  M_CONNECTED_PAWN,
  M_DEFENDED_PASSER_STOP,
  M_DOUBLED_PAWN,
  M_ENEMY_ROOK_BEHIND_PASSER,
  M_FAR_KNIGHT,
  M_FLANK_ATTACKS,
  M_ISOLATED_PAWN,
  M_KING_SHIELD,
  M_KING_ZONE_ATTACK,
  M_KNIGHT_OUTPOST,
  M_MINOR_BEHIND_PAWN,
  M_MINOR_BY_MAJOR_THREAT,
  M_MINOR_BY_MINOR_THREAT,
  M_MINOR_BY_PAWN_THREAT,
  M_OVERLOADED_PIECE,
  M_PASSED_PAWN,
  M_PAWN_FILES,
  M_PAWN_PAIRS,
  M_PAWN_PUSH_THREAT,
  M_PAWN_STORM,
  M_PIECE_BY_KING_THREAT,
  M_QUEEN_THREAT,
  M_ROOK_BEHIND_PASSER,
  M_ROOK_BY_LESSER_THREAT,
  M_ROOK_OPEN_FILE,
  M_ROOK_QUEEN_FILE,
  M_ROOK_SEMI_OPEN_FILE,
  M_SAFE_PASSER_PATH,
  M_TRAPPED_ROOK,
  M_UNSTOPPABLE_PASSER,
  M_WEAK_PAWN_THREAT,
  PHASE_MAX,
  TERM_COUNT,
  T_BISHOPS,
  T_KING_SAFETY,
  T_KNIGHTS,
  T_MATERIAL,
  T_MOBILITY,
  T_PASSED,
  T_PAWNS,
  T_PSQT,
  T_QUEENS,
  T_ROOKS,
  T_SHELTER,
  T_SPACE,
  T_THREATS,
  exBranch,
  exComplexityEg,
  exFinalSide,
  exFinalWhite,
  exLeafInCheck,
  exLeafSide,
  exMopup,
  exPhase,
  exScale,
  exScaleWhole,
  exTaperedWhite,
  exTempoEg,
  exTempoMg,
  exTotalEg,
  exTotalMg,
  leafBoard,
  motifCount,
  motifEg,
  motifExtra,
  motifId,
  motifMask,
  motifMg,
  motifSide,
  motifTarget,
  motifTerm,
  resetAnalysis,
  sqMatEg,
  sqMatMg,
  sqMobCnt,
  sqMobEg,
  sqMobMg,
  sqPsqEg,
  sqPsqMg,
  sqTermEg,
  sqTermMg,
  termVals,
} from "./explain-trace";
import { MOVES, SCORES, isNoisy, victimOf } from "./movepick";
import { INF, MATE, hostScore } from "./search";
import { seeGe } from "./see";
import {
  B_BASE,
  B_DRAWN,
  B_FORTRESS,
  B_FULL_PHASE,
  B_KBNK,
  B_KNNKP,
  B_KPK,
  B_MINORS_ONE_PAWN,
  B_MINOR_PAWN_DRAW,
  B_NO_PAWNS_GRADED,
  B_NO_PAWNS_MINOR,
  B_OCB,
  B_OCB_PIECES,
  B_ONE_QUEEN,
  B_ONE_WING,
  B_ROOK_ONE_WING,
  B_ROOK_PAWN_DRAW,
  B_WRONG_BISHOP,
} from "./stats-slots";

/** explain mode flags passed to `explain(mode)` */
export const EXPLAIN_DETAIL = 0;
export const EXPLAIN_JSON = 1;
export const EXPLAIN_QUIET = 2;

// ---------------------------------------------------------------- lazy output and quiet-PV buffers

const EXPLAIN_CAP = 32768;
const QMAX_PLY = 24;
const QMAX_NODES = 65536;
const TERM_NONE = 0;
const TERM_CHECKMATE = 1;
const TERM_STALEMATE = 2;
const TERM_DRAW = 3;

let outBlock: usize = 0;
let exBuf: usize = 0;
let digitsBuf: usize = 0;
let qPvTable = changetype<StaticArray<i32>>(0);
let qPvLen = changetype<StaticArray<i32>>(0);
let qRootPv = changetype<StaticArray<i32>>(0);
let outLen = 0;
let qRootPvLen = 0;
let qNodes = 0;
let qLeafTerminal = TERM_NONE;
let qScoreUnits = 0;

function ensureOutBuffers(): void {
  if (outBlock != 0) return;
  const pvTableBytes: usize = <usize>(sizeof<i32>() * (QMAX_PLY + 1) * (QMAX_PLY + 1));
  const pvLenBytes: usize = <usize>(sizeof<i32>() * (QMAX_PLY + 2));
  const rootPvBytes: usize = <usize>(sizeof<i32>() * (QMAX_PLY + 1));
  const total: usize = pvTableBytes + pvLenBytes + rootPvBytes + EXPLAIN_CAP + 24;
  outBlock = heap.alloc(total);
  let p = outBlock;
  qPvTable = changetype<StaticArray<i32>>(p); p += pvTableBytes;
  qPvLen = changetype<StaticArray<i32>>(p); p += pvLenBytes;
  qRootPv = changetype<StaticArray<i32>>(p); p += rootPvBytes;
  exBuf = p; p += EXPLAIN_CAP;
  digitsBuf = p;
}

export function explainPtr(): usize {
  ensureOutBuffers();
  return exBuf;
}

function putCh(c: i32): void {
  if (outLen < EXPLAIN_CAP) store<u8>(exBuf + <usize>(outLen++), <u8>c);
}

function putStr(s: string): void {
  const n = s.length;
  const avail = EXPLAIN_CAP - outLen;
  const lim = n < avail ? n : avail;
  const dst = exBuf + <usize>outLen;
  const src = changetype<usize>(s);
  for (let i = 0; i < lim; i++) store<u8>(dst + <usize>i, <u8>load<u16>(src + (<usize>i << 1)));
  outLen += lim;
}

function putSpaces(n: i32): void {
  for (let i = 0; i < n; i++) putCh(32);
}

function putI32(v: i32): void {
  let n: i64 = v;
  if (n < 0) {
    putCh(45);
    n = -n;
  }
  let k = 0;
  do {
    store<u8>(digitsBuf + <usize>(k++), <u8>(n % 10 + 48));
    n /= 10;
  } while (n > 0);
  while (k > 0) putCh(<i32>load<u8>(digitsBuf + <usize>(--k)));
}

/** writes engine units `u` as exact centipawns (quarter-centipawn precision: integer or .25 / .5 / .75) */
function putQcp(u: i32): void {
  if (u < 0) {
    putCh(45);
    u = -u;
  }
  putI32(u >> 2);
  const rem = u & 3;
  if (rem == 1) putStr(".25");
  else if (rem == 2) putStr(".5");
  else if (rem == 3) putStr(".75");
}

/** writes engine units `u` as a 5- or 6-char fixed pawn value (`+0.28`, `-1.15`, ` 0.00`) for aligned pawn tables */
function putPawnsCell(u: i32, signed: bool): void {
  const cp = (abs(u) + 2) >> 2;
  const neg = u < 0 && cp > 0;
  const whole = cp / 100;
  const frac = cp % 100;
  const digits = whole >= 100 ? 3 : whole >= 10 ? 2 : 1;
  const hasSign = neg || (signed && cp > 0);
  const width = (hasSign ? 1 : 0) + digits + 3;
  putSpaces(max(0, 6 - width));
  if (neg) putCh(45);
  else if (signed && cp > 0) putCh(43);
  putI32(whole);
  putCh(46);
  putCh(48 + frac / 10);
  putCh(48 + (frac % 10));
}

function putPawnsInline(u: i32): void {
  const cp = (abs(u) + 2) >> 2;
  if (cp > 0) putCh(u < 0 ? 45 : 43);
  putI32(cp / 100);
  putCh(46);
  const frac = cp % 100;
  putCh(48 + frac / 10);
  putCh(48 + (frac % 10));
}

function putCpAsPawns(cp: i32): void {
  const mag = abs(cp);
  if (mag > 0) putCh(cp < 0 ? 45 : 43);
  putI32(mag / 100);
  putCh(46);
  const frac = mag % 100;
  putCh(48 + frac / 10);
  putCh(48 + (frac % 10));
}

const FILES = "abcdefgh";
const PROMO = " pnbrqk";
const PIECE_CHARS = " PNBRQK  pnbrqk ";

function putSq(s: i32): void {
  putCh(FILES.charCodeAt(s & 7));
  putCh((s >> 3) + 49);
}

function putUciMove(m: i32): void {
  putSq(m & 63);
  putSq((m >>> 6) & 63);
  const promo = (m >>> 12) & 7;
  if (promo != 0) putCh(PROMO.charCodeAt(promo));
}

function putJsonSquares(mask: u64): void {
  putCh(91);
  let first = true;
  let b = mask;
  while (b) {
    if (!first) putCh(44);
    first = false;
    putCh(34);
    putSq(<i32>ctz(b));
    putCh(34);
    b &= b - 1;
  }
  putCh(93);
}

function putJsonPair(mg: i32, eg: i32): void {
  putStr('{"mg":');
  putQcp(mg);
  putStr(',"eg":');
  putQcp(eg);
  putCh(125);
}

// ---------------------------------------------------------------- names and labels

function motifName(id: i32): string {
  switch (id) {
    case M_ISOLATED_PAWN: return "isolatedPawn";
    case M_BACKWARD_PAWN: return "backwardPawn";
    case M_DOUBLED_PAWN: return "doubledPawn";
    case M_BLOCKED_PAWN: return "blockedPawn";
    case M_CONNECTED_PAWN: return "connectedPawn";
    case M_CANDIDATE_PASSER: return "candidatePasser";
    case M_PAWN_PAIRS: return "pawnPairs";
    case M_KING_SHIELD: return "kingShield";
    case M_PAWN_STORM: return "pawnStorm";
    case M_KNIGHT_OUTPOST: return "knightOutpost";
    case M_BISHOP_OUTPOST: return "bishopOutpost";
    case M_MINOR_BEHIND_PAWN: return "minorBehindPawn";
    case M_FAR_KNIGHT: return "farKnight";
    case M_BISHOP_PAIR: return "bishopPair";
    case M_BISHOP_BAD_PAWNS: return "bishopBadPawns";
    case M_BISHOP_XRAY_PAWNS: return "bishopXrayPawns";
    case M_BISHOP_LONG_DIAGONAL: return "bishopLongDiagonal";
    case M_BISHOP_KING_RING: return "bishopKingRing";
    case M_ROOK_OPEN_FILE: return "rookOpenFile";
    case M_ROOK_SEMI_OPEN_FILE: return "rookSemiOpenFile";
    case M_ROOK_QUEEN_FILE: return "rookQueenFile";
    case M_TRAPPED_ROOK: return "trappedRook";
    case M_BURIED_ROOK: return "buriedRook";
    case M_FLANK_ATTACKS: return "flankAttacks";
    case M_KING_ZONE_ATTACK: return "kingZoneAttack";
    case M_PASSED_PAWN: return "passedPawn";
    case M_DEFENDED_PASSER_STOP: return "defendedPasserStop";
    case M_SAFE_PASSER_PATH: return "safePasserPath";
    case M_ROOK_BEHIND_PASSER: return "rookBehindPasser";
    case M_ENEMY_ROOK_BEHIND_PASSER: return "enemyRookBehindPasser";
    case M_UNSTOPPABLE_PASSER: return "unstoppablePasser";
    case M_WEAK_PAWN_THREAT: return "weakPawnThreat";
    case M_MINOR_BY_PAWN_THREAT: return "minorByPawnThreat";
    case M_MINOR_BY_MINOR_THREAT: return "minorByMinorThreat";
    case M_MINOR_BY_MAJOR_THREAT: return "minorByMajorThreat";
    case M_ROOK_BY_LESSER_THREAT: return "rookByLesserThreat";
    case M_PIECE_BY_KING_THREAT: return "pieceByKingThreat";
    case M_QUEEN_THREAT: return "queenThreat";
    case M_OVERLOADED_PIECE: return "overloadedPiece";
    case M_PAWN_PUSH_THREAT: return "pawnPushThreat";
    case M_PAWN_FILES: return "pawnFiles";
    default: return "unknown";
  }
}

function termJsonKey(t: i32): string {
  switch (t) {
    case T_MATERIAL: return "material";
    case T_PSQT: return "psqt";
    case T_PAWNS: return "pawns";
    case T_SHELTER: return "shelter";
    case T_KNIGHTS: return "knights";
    case T_BISHOPS: return "bishops";
    case T_ROOKS: return "rooks";
    case T_QUEENS: return "queens";
    case T_MOBILITY: return "mobility";
    case T_KING_SAFETY: return "kingSafety";
    case T_THREATS: return "threats";
    case T_PASSED: return "passed";
    case T_SPACE: return "space";
    default: return "unknown";
  }
}

function termLabel(t: i32): string {
  switch (t) {
    case T_MATERIAL: return "Material";
    case T_PSQT: return "PSQT";
    case T_PAWNS: return "Pawns";
    case T_SHELTER: return "Shelter";
    case T_KNIGHTS: return "Knights";
    case T_BISHOPS: return "Bishops";
    case T_ROOKS: return "Rooks";
    case T_QUEENS: return "Queens";
    case T_MOBILITY: return "Mobility";
    case T_KING_SAFETY: return "King safety";
    case T_THREATS: return "Threats";
    case T_PASSED: return "Passed";
    case T_SPACE: return "Space";
    default: return "";
  }
}

function branchName(b: i32): string {
  switch (b) {
    case B_DRAWN: return "drawn";
    case B_FULL_PHASE: return "full-phase";
    case B_NO_PAWNS_MINOR: return "no-pawns-minor";
    case B_NO_PAWNS_GRADED: return "no-pawns-graded";
    case B_WRONG_BISHOP: return "wrong-bishop";
    case B_OCB_PIECES: return "ocb-pieces";
    case B_OCB: return "ocb";
    case B_MINORS_ONE_PAWN: return "minors-one-pawn";
    case B_ROOK_ONE_WING: return "rook-one-wing";
    case B_ONE_QUEEN: return "one-queen";
    case B_ONE_WING: return "one-wing";
    case B_BASE: return "base";
    case B_MINOR_PAWN_DRAW: return "minor-pawn-draw";
    case B_ROOK_PAWN_DRAW: return "rook-pawn-draw";
    case B_KPK: return "kpk";
    case B_KNNKP: return "knnkp";
    case B_KBNK: return "kbnk";
    case B_FORTRESS: return "fortress";
    default: return "unknown";
  }
}

function terminalName(t: i32): string {
  if (t == TERM_CHECKMATE) return "checkmate";
  if (t == TERM_STALEMATE) return "stalemate";
  if (t == TERM_DRAW) return "draw";
  return "none";
}

// ---------------------------------------------------------------- quiet-leaf qsearch

function qPick(from: i32, end: i32): i32 {
  let bestIdx = from;
  let bestSc = SCORES[from];
  for (let i = from + 1; i < end; i++) {
    if (SCORES[i] > bestSc) {
      bestSc = SCORES[i];
      bestIdx = i;
    }
  }
  const m = MOVES[bestIdx];
  MOVES[bestIdx] = MOVES[from];
  SCORES[bestIdx] = SCORES[from];
  return m;
}

/**
 * Cold quiescence search with triangular PV collection, used only by `eval detail quiet` / `eval json quiet`.
 * Reuses `movepick.ts`'s `MOVES` and `SCORES` buffers (never concurrent with `search()`) so `generateNoisy()` keeps
 * its single constant destination pointer in normal play. Uses exact `evaluateScratch()` without TT, history, or
 * correction distortion so the returned PV leads directly to the quiet board that achieves `qScoreUnits`.
 * Feature: Quiescence_Search.
 */
function explainQsearch(alpha: i32, beta: i32, qply: i32): i32 {
  qPvLen[qply] = qply;
  qNodes++;
  if (qply > 0 && halfmove >= 4 && (halfmove >= 100 || isRepetition())) return 0;
  const check = inCheck();
  if (qply >= QMAX_PLY || qNodes >= QMAX_NODES) return check ? 0 : evaluateScratch();

  let best = -MATE + qply;
  if (!check) {
    best = evaluateScratch();
    if (best >= beta) return best;
    if (best > alpha) alpha = best;
  }

  const base = qply * MAX_MOVES;
  const end = generateMoves(MOVES, base, check);
  if (check && end == base) return -MATE + qply;

  for (let i = base; i < end; i++) {
    const m = MOVES[i];
    if (isNoisy(m)) {
      const vic = victimOf(m);
      const promo = (m >>> 12) & 7;
      const att = board[m & 63] & 7;
      SCORES[i] = 100000 + vic * 128 + promo * 128 - att;
    } else {
      SCORES[i] = 0;
    }
  }

  for (let i = base; i < end; i++) {
    const m = qPick(i, end);
    if (!check && !seeGe(m, 0)) continue;
    make(m);
    const v = -explainQsearch(-beta, -alpha, qply + 1);
    unmake(m);
    if (v > best) {
      best = v;
      if (v > alpha) {
        qPvTable[qply * QMAX_PLY + qply] = m;
        const nextLen = qPvLen[qply + 1];
        const dst = qply * QMAX_PLY;
        const src = (qply + 1) * QMAX_PLY;
        for (let j = qply + 1; j < nextLen; j++) qPvTable[dst + j] = qPvTable[src + j];
        qPvLen[qply] = max(nextLen, qply + 1);
        if (v >= beta) break;
        alpha = v;
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------- detail output

function formatDetail(quiet: bool, rootSide: i32, rootInCheck: bool, rootSideUnits: i32): void {
  const rootSideCp = hostScore(rootSideUnits);
  const rootWhiteCp = rootSide == 0 ? rootSideCp : -rootSideCp;
  if (quiet) {
    putStr("Quiet leaf: ");
    if (qRootPvLen == 0) {
      putStr("none");
    } else {
      for (let i = 0; i < qRootPvLen; i++) {
        if (i > 0) putCh(32);
        putUciMove(qRootPv[i]);
      }
    }
    putStr(" | Root static: ");
    putCpAsPawns(rootWhiteCp);
    putStr(" -> Quiet: ");
    if (qLeafTerminal == TERM_CHECKMATE) {
      const plies = MATE - abs(qScoreUnits);
      const mateMoves = (plies + 1) / 2;
      const whiteMates = (qScoreUnits > 0) == (rootSide == 0);
      putStr(whiteMates ? "+M" : "-M");
      putI32(mateMoves);
    } else {
      const qSideCp = hostScore(qScoreUnits);
      const qWhiteCp = rootSide == 0 ? qSideCp : -qSideCp;
      putCpAsPawns(qWhiteCp);
    }
    if (qLeafTerminal != TERM_NONE) {
      putStr(" [");
      putStr(terminalName(qLeafTerminal));
      putCh(93);
    }
    putStr(" (white side)\n");
  }

  if (quiet && qLeafTerminal != TERM_NONE) {
    putStr("Final evaluation: ");
    if (qLeafTerminal == TERM_CHECKMATE) {
      const plies = MATE - abs(qScoreUnits);
      const whiteMates = (qScoreUnits > 0) == (rootSide == 0);
      putStr(whiteMates ? "+M" : "-M");
      putI32((plies + 1) / 2);
      putStr(" (white side) [checkmate]\n");
    } else {
      putStr("0.00 (white side) [");
      putStr(terminalName(qLeafTerminal));
      putStr("]\n");
    }
    putStr("eval cp ");
    putI32(hostScore(qScoreUnits));
    putCh(10);
    return;
  }

  // Stockfish 15 Eval::trace table layout (White MG/EG | Black MG/EG | Total MG/EG in pawns, White POV).
  // Feature: Evaluation.
  const border = "+-------------+---------------+---------------+---------------+\n";
  putStr(" Contributing terms for the classical eval:\n");
  putStr(border);
  putStr("|    Term     |     White     |     Black     |     Total     |\n");
  putStr("|             |    MG     EG  |    MG     EG  |    MG     EG  |\n");
  putStr(border);
  for (let t = 0; t < TERM_COUNT; t++) {
    const label = termLabel(t);
    const a = t * 4;
    const wMg = termVals[a], wEg = termVals[a + 1];
    const bMg = termVals[a + 2], bEg = termVals[a + 3];
    putStr("| ");
    putSpaces(max(0, 11 - label.length));
    putStr(label);
    putStr(" | ");
    putPawnsCell(wMg, false);
    putCh(32);
    putPawnsCell(wEg, false);
    putStr(" | ");
    putPawnsCell(bMg, false);
    putCh(32);
    putPawnsCell(bEg, false);
    putStr(" | ");
    putPawnsCell(wMg - bMg, true);
    putCh(32);
    putPawnsCell(wEg - bEg, true);
    putStr(" |\n");
  }
  putStr("|  Complexity |   ----   ---- |   ----   ---- | ");
  putPawnsCell(0, true);
  putCh(32);
  putPawnsCell(exComplexityEg, true);
  putStr(" |\n|       Tempo |   ----   ---- |   ----   ---- | ");
  putPawnsCell(exTempoMg, true);
  putCh(32);
  putPawnsCell(exTempoEg, true);
  putStr(" |\n");
  putStr(border);
  putStr("|       Total |   ----   ---- |   ----   ---- | ");
  putPawnsCell(exTotalMg, true);
  putCh(32);
  putPawnsCell(exTotalEg, true);
  putStr(" |\n");
  putStr(border);

  putStr("Phase: ");
  putI32(exPhase);
  putStr("/24 | Scale: ");
  putI32(exScale);
  putStr("/256 (");
  putStr(branchName(exBranch));
  if (exScaleWhole) putStr(", whole");
  putStr(") | Mop-up: ");
  putPawnsInline(exMopup);
  if (exLeafInCheck) putStr(" | In check");
  putCh(10);

  if (motifCount > 0) {
    putStr("Motifs:\n");
    for (let i = 0; i < motifCount; i++) {
      putStr("  ");
      putCh(motifSide[i] == 0 ? 119 : 98);
      putCh(32);
      putStr(motifName(motifId[i]));
      putStr(" (");
      putStr(termJsonKey(motifTerm[i]));
      putStr("): ");
      let m = motifMask[i];
      if (m == 0) {
        putCh(45);
      } else {
        let first = true;
        while (m) {
          if (!first) putCh(32);
          first = false;
          putSq(<i32>ctz(m));
          m &= m - 1;
        }
      }
      if (motifTarget[i] >= 0) {
        putStr(" -> ");
        putSq(motifTarget[i]);
      }
      putStr(" (");
      putPawnsInline(motifMg[i]);
      putStr(" / ");
      putPawnsInline(motifEg[i]);
      putStr(")\n");
    }
  }

  putStr("Final evaluation: ");
  const finalSideCp = hostScore(exFinalSide);
  const finalWhiteCp = exLeafSide == 0 ? finalSideCp : -finalSideCp;
  putCpAsPawns(finalWhiteCp);
  putStr(" (white side)");
  if (exBranch == B_DRAWN || exBranch == B_KPK || exBranch == B_KNNKP || exBranch == B_KBNK) {
    putStr(" [");
    putStr(branchName(exBranch));
    putCh(93);
  } else if (!quiet && rootInCheck) {
    putStr(" [in check]");
  }
  putCh(10);
  putStr("eval cp ");
  putI32(quiet ? hostScore(qScoreUnits) : hostScore(exFinalSide));
  putCh(10);
}

// ---------------------------------------------------------------- json output

function formatJson(quiet: bool, rootSide: i32, rootInCheck: bool, rootSideUnits: i32): void {
  const rootSideCp = hostScore(rootSideUnits);
  const rootWhiteCp = rootSide == 0 ? rootSideCp : -rootSideCp;
  putStr('{"schema":1,"engine":"RatchetHCE","mode":"');
  putStr(quiet ? "quiet" : "static");
  putStr('","unitsPerCp":');
  putI32(UNITS_PER_CP);
  putStr(',"sideToMove":"');
  putCh(rootSide == 0 ? 119 : 98);
  putStr('","inCheck":');
  putStr(rootInCheck ? "true" : "false");
  putStr(',"rootCp":');
  putI32(rootSideCp);
  putStr(',"rootWhiteCp":');
  putI32(rootWhiteCp);

  if (quiet) {
    putStr(',"quiet":{"pv":[');
    for (let i = 0; i < qRootPvLen; i++) {
      if (i > 0) putCh(44);
      putCh(34);
      putUciMove(qRootPv[i]);
      putCh(34);
    }
    putStr('],"terminal":"');
    putStr(terminalName(qLeafTerminal));
    putStr('","scoreCp":');
    putI32(hostScore(qScoreUnits));
    putStr(',"scoreUnits":');
    putI32(qScoreUnits);
    putStr(',"leafSideToMove":"');
    putCh(exLeafSide == 0 ? 119 : 98);
    putStr('","leafInCheck":');
    putStr(exLeafInCheck ? "true" : "false");
    putCh(125);
  }

  const evalSideCp = hostScore(exFinalSide);
  const evalWhiteCp = exLeafSide == 0 ? evalSideCp : -evalSideCp;
  const termActive = quiet && qLeafTerminal != TERM_NONE;
  const termWhiteCp = rootSide == 0 ? hostScore(qScoreUnits) : -hostScore(qScoreUnits);
  const termWhiteUnits = rootSide == 0 ? qScoreUnits : -qScoreUnits;
  putStr(',"eval":{"whiteCp":');
  putI32(termActive ? termWhiteCp : evalWhiteCp);
  putStr(',"sideCp":');
  putI32(termActive ? hostScore(qScoreUnits) : evalSideCp);
  putStr(',"whiteUnits":');
  putI32(termActive ? termWhiteUnits : exFinalWhite);
  putStr(',"sideUnits":');
  putI32(termActive ? qScoreUnits : exFinalSide);
  putStr(',"taperedWhiteUnits":');
  putI32(exTaperedWhite);
  putStr(',"phase":');
  putI32(exPhase);
  putStr(',"phaseMax":');
  putI32(PHASE_MAX);
  putStr(',"scale":');
  putI32(exScale);
  putStr(',"scaleBase":256,"scaleWhole":');
  putStr(exScaleWhole ? "true" : "false");
  putStr(',"branch":"');
  putStr(termActive ? terminalName(qLeafTerminal) : branchName(exBranch));
  putStr('","mopup":');
  putQcp(exMopup);
  putStr(',"total":');
  putJsonPair(exTotalMg, exTotalEg);
  putCh(125);

  putStr(',"terms":{');
  for (let t = 0; t < TERM_COUNT; t++) {
    if (t > 0) putCh(44);
    const a = t * 4;
    const wMg = termVals[a], wEg = termVals[a + 1];
    const bMg = termVals[a + 2], bEg = termVals[a + 3];
    putCh(34);
    putStr(termJsonKey(t));
    putStr('":{"w":');
    putJsonPair(wMg, wEg);
    putStr(',"b":');
    putJsonPair(bMg, bEg);
    putStr(',"mg":');
    putQcp(wMg - bMg);
    putStr(',"eg":');
    putQcp(wEg - bEg);
    putCh(125);
  }
  putStr(',"complexity":');
  putJsonPair(0, exComplexityEg);
  putStr(',"tempo":');
  putJsonPair(exTempoMg, exTempoEg);
  putCh(125);

  putStr(',"motifs":[');
  for (let i = 0; i < motifCount; i++) {
    if (i > 0) putCh(44);
    putStr('{"id":"');
    putStr(motifName(motifId[i]));
    putStr('","side":"');
    putCh(motifSide[i] == 0 ? 119 : 98);
    putStr('","term":"');
    putStr(termJsonKey(motifTerm[i]));
    putStr('","squares":');
    putJsonSquares(motifMask[i]);
    if (motifTarget[i] >= 0) {
      putStr(',"target":"');
      putSq(motifTarget[i]);
      putCh(34);
    }
    if (motifExtra[i] >= 0) {
      putStr(',"count":');
      putI32(motifExtra[i]);
    }
    putStr(',"mg":');
    putQcp(motifMg[i]);
    putStr(',"eg":');
    putQcp(motifEg[i]);
    putCh(125);
  }
  putStr('],"pieces":[');
  let firstP = true;
  for (let s = 0; s < 64; s++) {
    const p = <i32>leafBoard[s];
    if (p == 0) continue;
    if (!firstP) putCh(44);
    firstP = false;
    putStr('{"sq":"');
    putSq(s);
    putStr('","piece":"');
    putCh(PIECE_CHARS.charCodeAt(p));
    putStr('","side":"');
    putCh((p & 8) == 0 ? 119 : 98);
    putStr('","material":');
    putJsonPair(sqMatMg[s], sqMatEg[s]);
    putStr(',"psqt":');
    putJsonPair(sqPsqMg[s], sqPsqEg[s]);
    putStr(',"mobility":{"mg":');
    putQcp(sqMobMg[s]);
    putStr(',"eg":');
    putQcp(sqMobEg[s]);
    putStr(',"count":');
    putI32(sqMobCnt[s]);
    putStr('},"terms":');
    putJsonPair(sqTermMg[s], sqTermEg[s]);
    putCh(125);
  }
  putStr("]}\n");
}

// ---------------------------------------------------------------- entry point

/**
 * Evaluates the current core position and writes a formatted explanation into the output buffer, returning its byte
 * length. `mode` bit 0 selects `EXPLAIN_JSON` (1) vs `EXPLAIN_DETAIL` (0); bit 1 (`EXPLAIN_QUIET`) resolves tactical
 * captures and check evasions to a quiet leaf first and restores the position afterward.
 */
export function explain(mode: i32): i32 {
  ensureOutBuffers();
  const isJson = (mode & EXPLAIN_JSON) != 0;
  const isQuiet = (mode & EXPLAIN_QUIET) != 0;
  const rootSide = side;
  const rootInCheck = inCheck();
  const rootSideUnits = evaluateScratch();

  qRootPvLen = 0;
  qLeafTerminal = TERM_NONE;
  qScoreUnits = rootSideUnits;

  if (isQuiet) {
    const rootLegal = generateMoves(MOVES, 0, true);
    if (rootLegal == 0) {
      resetAnalysis();
      qLeafTerminal = rootInCheck ? TERM_CHECKMATE : TERM_STALEMATE;
      qScoreUnits = rootInCheck ? -MATE : 0;
    } else {
      qNodes = 0;
      qScoreUnits = explainQsearch(-INF, INF, 0);
      qRootPvLen = qPvLen[0];
      for (let i = 0; i < qRootPvLen; i++) qRootPv[i] = qPvTable[i];
      for (let i = 0; i < qRootPvLen; i++) make(qRootPv[i]);
      const leafLegal = generateMoves(MOVES, 0, true);
      if (leafLegal == 0) {
        resetAnalysis();
        qLeafTerminal = inCheck() ? TERM_CHECKMATE : TERM_STALEMATE;
      } else if (qRootPvLen > 0 && halfmove >= 4 && (halfmove >= 100 || isRepetition())) {
        resetAnalysis();
        qLeafTerminal = TERM_DRAW;
      } else {
        analyzePosition();
      }
      for (let i = qRootPvLen - 1; i >= 0; i--) unmake(qRootPv[i]);
    }
  } else {
    analyzePosition();
  }

  outLen = 0;
  if (isJson) formatJson(isQuiet, rootSide, rootInCheck, rootSideUnits);
  else formatDetail(isQuiet, rootSide, rootInCheck, rootSideUnits);
  return outLen;
}
