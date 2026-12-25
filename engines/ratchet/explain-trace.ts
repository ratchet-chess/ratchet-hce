/**
 * Trace buffers, material/PSQT breakdown, pawn structure and king shelter breakdown, and endgame scaling/tapering/
 * mop-up for RatchetHCE's cold `eval detail` / `eval json` commands. All scratch arrays are heap-allocated on first
 * `explain()` call so normal play keeps the exact static memory layout of a plain build.
 * Features: Evaluation, Tapered_Eval, Draw_Evaluation, KPK, Initiative, Tempo.
 * Features: Wrong_Color_Bishop_and_Rook_Pawn, Mop-up_Evaluation.
 */
import { BISHOP, FILE_A, KING, KNIGHT, PAWN, QUEEN, ROOK } from "../../core/constants";
import { bb, board, inCheck, side } from "../../core/position";
import { KING_ATT, bit } from "../../core/tables";
import {
  kbnkScore,
  kbnkStrong,
  kbppkbDraw,
  knnkpScore,
  kpskDraw,
  kqkrpFortress,
  krpkbScale,
  krppkrDoubled,
  krppkrpScale,
  minorPawnDraw,
  rookPawnDraw,
  wrongBishop,
} from "./eval";
import { DARK, DIST, FILE_H, RANK_1, distance, pawnAttacks, pawnAttacks2, relRank } from "./geometry";
import { kpkWins } from "./kpk";
import {
  COMPLEXITY_ENDGAME,
  COMPLEXITY_FLANKS,
  COMPLEXITY_OFFSET,
  COMPLEXITY_PAWNS,
  KING_EG,
  KING_MG,
  KPK_KING,
  KPK_RANK,
  KPK_WIN,
  MAT_EG,
  MAT_MG,
  MOPUP_CLOSE,
  MOPUP_EDGE,
  PASSED_ENEMY_KING_AHEAD_EG,
  PASSED_ENEMY_KING_AHEAD_MG,
  PASSED_MULTI_CONN_EG,
  PASSED_MULTI_CONN_MG,
  PASSED_MULTI_SPLIT_EG,
  PASSED_MULTI_SPLIT_MG,
  PASSED_OUR_KING_AHEAD_EG,
  PASSED_OUR_KING_AHEAD_MG,
  PASSED_OUR_KING_EG,
  PASSED_OUR_KING_MG,
  PASSED_OUR_KING_PROMO_EG,
  PASSED_OUR_KING_PROMO_MG,
  PASSED_THEIR_KING_EG,
  PASSED_THEIR_KING_MG,
  PASSED_THEIR_KING_PROMO_EG,
  PASSED_THEIR_KING_PROMO_MG,
  PAWN_BACKWARD_EG,
  PAWN_BACKWARD_MG,
  PAWN_BACKWARD_OPEN_EG,
  PAWN_BACKWARD_OPEN_MG,
  PAWN_BLOCKED_5_EG,
  PAWN_BLOCKED_5_MG,
  PAWN_BLOCKED_6_EG,
  PAWN_BLOCKED_6_MG,
  PAWN_CANDIDATE_EG,
  PAWN_CANDIDATE_MG,
  PAWN_DEFENDER_EG,
  PAWN_DEFENDER_MG,
  PAWN_DOUBLED2_EG,
  PAWN_DOUBLED2_MG,
  PAWN_DOUBLED_EG,
  PAWN_DOUBLED_MG,
  PAWN_ISOLATED_EG,
  PAWN_ISOLATED_MG,
  PAWN_ISOLATED_OPEN_EG,
  PAWN_ISOLATED_OPEN_MG,
  PAWN_PASSED_EG,
  PAWN_PASSED_MG,
  PAWN_PHALANX_EG,
  PAWN_PHALANX_MG,
  SAFETY_SHELTER_EG,
  SAFETY_SHELTER_MG,
  SAFETY_STORM_EG,
  SAFETY_STORM_MG,
  SCALE_BASE,
  SCALE_MINOR_PAWN,
  SCALE_OCB,
  SCALE_OCB_PASSED,
  SCALE_OCB_PIECES,
  SCALE_OCB_PIECES_PER,
  SCALE_PER_PAWN,
  SHELTER_EG,
  SHELTER_MG,
  STORM_EG,
  STORM_MG,
  TEMPO_EG,
  TEMPO_MG,
} from "./params";
import { KP_FM_EG, KP_SHIELD9_MG, KP_STORM9_MG } from "./kp-tables";
import { BITREV8, FORWARD, PP_OE, PP_OO, REV3 } from "./pawns";
import { pnpPieceScratch } from "./pnp";
import { ppRelPieceScratch } from "./pprel";
import { KB_KING_EG, KB_KING_MG } from "./psq-tables";
import { KB_B, KB_W, STATE_B, STATE_W, bQState, wQState } from "./psq";
import { egOf, mgOf } from "./score";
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

export const PHASE_MAX = 24;
export const EVAL_MAX = 15000;
export const KINGSIDE: u64 = 0xf0f0f0f0f0f0f0f0;
export const QUEENSIDE: u64 = ~KINGSIDE;
export const CENTER: u64 = 0x0000001818000000;
export const CENTRAL_FILES: u64 = (FILE_A << 2) | (FILE_A << 3) | (FILE_A << 4) | (FILE_A << 5);
export const LONG_DIAGONALS: u64 = 0x8142241818244281;

// ---------------------------------------------------------------- term and motif IDs

export const TERM_COUNT = 13;
export const T_MATERIAL = 0;
export const T_PSQT = 1;
export const T_PAWNS = 2;
export const T_SHELTER = 3;
export const T_KNIGHTS = 4;
export const T_BISHOPS = 5;
export const T_ROOKS = 6;
export const T_QUEENS = 7;
export const T_MOBILITY = 8;
export const T_KING_SAFETY = 9;
export const T_THREATS = 10;
export const T_PASSED = 11;
export const T_SPACE = 12;

export const MAX_MOTIFS = 96;
export const M_ISOLATED_PAWN = 0;
export const M_BACKWARD_PAWN = 1;
export const M_DOUBLED_PAWN = 2;
export const M_BLOCKED_PAWN = 3;
export const M_CONNECTED_PAWN = 4;
export const M_CANDIDATE_PASSER = 5;
export const M_PAWN_PAIRS = 6;
export const M_KING_SHIELD = 7;
export const M_PAWN_STORM = 8;
export const M_KNIGHT_OUTPOST = 9;
export const M_BISHOP_OUTPOST = 10;
export const M_MINOR_BEHIND_PAWN = 11;
export const M_BISHOP_PAIR = 12;
export const M_BISHOP_BAD_PAWNS = 13;
export const M_BISHOP_XRAY_PAWNS = 14;
export const M_BISHOP_LONG_DIAGONAL = 15;
export const M_ROOK_OPEN_FILE = 16;
export const M_ROOK_SEMI_OPEN_FILE = 17;
export const M_FLANK_ATTACKS = 18;
export const M_KING_ZONE_ATTACK = 19;
export const M_PASSED_PAWN = 20;
export const M_DEFENDED_PASSER_STOP = 21;
export const M_SAFE_PASSER_PATH = 22;
export const M_ROOK_BEHIND_PASSER = 23;
export const M_ENEMY_ROOK_BEHIND_PASSER = 24;
export const M_UNSTOPPABLE_PASSER = 25;
export const M_WEAK_PAWN_THREAT = 26;
export const M_MINOR_BY_PAWN_THREAT = 27;
export const M_MINOR_BY_MINOR_THREAT = 28;
export const M_MINOR_BY_MAJOR_THREAT = 29;
export const M_ROOK_BY_LESSER_THREAT = 30;
export const M_PIECE_BY_KING_THREAT = 31;
export const M_QUEEN_THREAT = 32;
export const M_OVERLOADED_PIECE = 33;
export const M_PAWN_PUSH_THREAT = 34;
export const M_PAWN_FILES = 35;
export const M_PIECE_PAWN_COUNT = 36;
export const M_ROOK_QUEEN_FILE = 37;

// ---------------------------------------------------------------- lazy trace buffers and scalars

let traceBlock: usize = 0;

/** per-color MG/EG totals in engine units: term * 4 + [wMg, wEg, bMg, bEg] */
export let termVals = changetype<StaticArray<i32>>(0);
/** per-square piece attribution arrays (0..63), each in that piece's own color view */
export let sqMatMg = changetype<StaticArray<i32>>(0);
export let sqMatEg = changetype<StaticArray<i32>>(0);
export let sqPsqMg = changetype<StaticArray<i32>>(0);
export let sqPsqEg = changetype<StaticArray<i32>>(0);
export let sqMobMg = changetype<StaticArray<i32>>(0);
export let sqMobEg = changetype<StaticArray<i32>>(0);
export let sqMobCnt = changetype<StaticArray<i32>>(0);
export let sqTermMg = changetype<StaticArray<i32>>(0);
export let sqTermEg = changetype<StaticArray<i32>>(0);

/** named motif list (up to MAX_MOTIFS entries per position) */
export let motifCount = 0;
export let motifId = changetype<StaticArray<i32>>(0);
export let motifSide = changetype<StaticArray<i32>>(0);
export let motifTerm = changetype<StaticArray<i32>>(0);
export let motifMg = changetype<StaticArray<i32>>(0);
export let motifEg = changetype<StaticArray<i32>>(0);
export let motifMask = changetype<StaticArray<u64>>(0);
export let motifTarget = changetype<StaticArray<i32>>(0);
export let motifExtra = changetype<StaticArray<i32>>(0);

/** snapshot of pieces at evaluated board (preserved after unmaking a quiet PV) */
export let leafBoard = changetype<StaticArray<u8>>(0);

/** scratch attack and pawn maps shared with `explain-pieces.ts` */
export let exSpan = changetype<StaticArray<u64>>(0);
export let exPassed = changetype<StaticArray<u64>>(0);
export let exSafetyMg = changetype<StaticArray<i32>>(0);
export let exSafetyEg = changetype<StaticArray<i32>>(0);
export let exAtt = changetype<StaticArray<u64>>(0);
export let exAtt2 = changetype<StaticArray<u64>>(0);
export let exAttBy = changetype<StaticArray<u64>>(0);
export let exMobArea = changetype<StaticArray<u64>>(0);
export let exRammed = changetype<StaticArray<u64>>(0);
export let exBehind = changetype<StaticArray<u64>>(0);
export let exKArea = changetype<StaticArray<u64>>(0);
export let exKZone = changetype<StaticArray<u64>>(0);
export let exZoneAtts = changetype<StaticArray<i32>>(0);
export let exZoneCnt = changetype<StaticArray<i32>>(0);
export let exZoneWtMg = changetype<StaticArray<i32>>(0);
export let exZoneWtEg = changetype<StaticArray<i32>>(0);
export let exZoneSrc = changetype<StaticArray<u64>>(0);

/** per-analysis scalars */
export let exTempoMg = 0;
export let exTempoEg = 0;
export let exComplexityEg = 0;
export let exTotalMg = 0;
export let exTotalEg = 0;
export let exPhase = 0;
export let exScale = 256;
export let exScaleWhole = false;
export let exBranch = B_DRAWN;
export let exMopup = 0;
export let exTaperedWhite = 0;
export let exFinalWhite = 0;
export let exFinalSide = 0;
export let exLeafSide = 0;
export let exLeafInCheck = false;

/** allocates all trace arrays once on first explain call */
export function ensureTraceBuffers(): void {
  if (traceBlock != 0) return;
  const u64Bytes: usize = <usize>(sizeof<u64>() * (MAX_MOTIFS + 10 * 2 + 16));
  const i32Bytes: usize = <usize>(sizeof<i32>() * (TERM_COUNT * 4 + 9 * 64 + 7 * MAX_MOTIFS + 6 * 2));
  const total = u64Bytes + i32Bytes + 64;
  traceBlock = heap.alloc(total);
  memory.fill(traceBlock, 0, total);
  let p = traceBlock;
  motifMask = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * MAX_MOTIFS);
  exSpan = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * 2);
  exPassed = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * 2);
  exAtt = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * 2);
  exAtt2 = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * 2);
  exMobArea = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * 2);
  exRammed = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * 2);
  exBehind = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * 2);
  exKArea = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * 2);
  exKZone = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * 2);
  exZoneSrc = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * 2);
  exAttBy = changetype<StaticArray<u64>>(p); p += <usize>(sizeof<u64>() * 16);

  termVals = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * TERM_COUNT * 4);
  sqMatMg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 64);
  sqMatEg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 64);
  sqPsqMg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 64);
  sqPsqEg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 64);
  sqMobMg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 64);
  sqMobEg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 64);
  sqMobCnt = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 64);
  sqTermMg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 64);
  sqTermEg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 64);
  motifId = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * MAX_MOTIFS);
  motifSide = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * MAX_MOTIFS);
  motifTerm = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * MAX_MOTIFS);
  motifMg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * MAX_MOTIFS);
  motifEg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * MAX_MOTIFS);
  motifTarget = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * MAX_MOTIFS);
  motifExtra = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * MAX_MOTIFS);
  exSafetyMg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 2);
  exSafetyEg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 2);
  exZoneAtts = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 2);
  exZoneCnt = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 2);
  exZoneWtMg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 2);
  exZoneWtEg = changetype<StaticArray<i32>>(p); p += <usize>(sizeof<i32>() * 2);

  leafBoard = changetype<StaticArray<u8>>(p);
}

// ---------------------------------------------------------------- shared trace helpers

export function addTerm(term: i32, us: i32, mg: i32, eg: i32): void {
  const at = term * 4 + (us << 1);
  termVals[at] += mg;
  termVals[at + 1] += eg;
}

export function addMotif(
  id: i32,
  us: i32,
  term: i32,
  mask: u64,
  mg: i32,
  eg: i32,
  target: i32 = -1,
  extra: i32 = -1,
): void {
  if (mg == 0 && eg == 0 && mask == 0) return;
  if (motifCount >= MAX_MOTIFS) return;
  const k = motifCount++;
  motifId[k] = id;
  motifSide[k] = us;
  motifTerm[k] = term;
  motifMask[k] = mask;
  motifMg[k] = mg;
  motifEg[k] = eg;
  motifTarget[k] = target;
  motifExtra[k] = extra;
}

@inline export function northFill(b: u64): u64 {
  b |= b << 8;
  b |= b << 16;
  return b | (b << 32);
}

@inline export function southFill(b: u64): u64 {
  b |= b >> 8;
  b |= b >> 16;
  return b | (b >> 32);
}

@inline export function rearFill(b: u64, us: i32): u64 {
  return us == 0 ? southFill(b >> 8) : northFill(b << 8);
}

@inline export function up(b: u64, us: i32): u64 {
  return us == 0 ? b << 8 : b >> 8;
}

@inline function rankDistance(pawns: u64, us: i32, kingRank: i32): i32 {
  if (!pawns) return 7;
  return us == 0 ? (<i32>ctz(pawns) >> 3) - kingRank : kingRank - ((63 - <i32>clz(pawns)) >> 3);
}

@inline function centerDistance(s: i32): i32 {
  const f = s & 7;
  const r = s >> 3;
  return max(3 - f, f - 4) + max(3 - r, r - 4);
}

const EX_PAWNLESS_MINOR = 320;

function exPawnlessMat(c: i32): i32 {
  const o = c << 3;
  return (
    300 * <i32>popcnt(bb[o | KNIGHT]) +
    320 * <i32>popcnt(bb[o | BISHOP]) +
    500 * <i32>popcnt(bb[o | ROOK]) +
    1000 * <i32>popcnt(bb[o | QUEEN])
  );
}

export function exRecordAttack(us: i32, type: i32, sq: i32, att: u64, weightMg: i32, weightEg: i32): u64 {
  const them = us ^ 1;
  const prev = exAtt[us];
  exAtt2[us] |= att & prev;
  exAtt[us] = prev | att;
  exAttBy[(us << 3) | type] |= att;
  const zone = att & exKZone[them];
  if (zone) {
    exZoneAtts[them] += <i32>popcnt(zone);
    exZoneCnt[them] += 1;
    exZoneWtMg[them] += weightMg;
    exZoneWtEg[them] += weightEg;
    exZoneSrc[them] |= bit(sq);
  }
  return zone;
}

export function exOutpostCell(us: i32, b: u64): i32 {
  const outside = (b & (FILE_A | FILE_H)) != 0 ? 2 : 0;
  return outside + ((b & exAttBy[(us << 3) | PAWN]) != 0 ? 1 : 0);
}

// ---------------------------------------------------------------- reset, PSQT, pawns and endgame scaling

export function resetAnalysis(): void {
  ensureTraceBuffers();
  for (let i = 0; i < TERM_COUNT * 4; i++) termVals[i] = 0;
  for (let s = 0; s < 64; s++) {
    leafBoard[s] = board[s];
    sqMatMg[s] = 0;
    sqMatEg[s] = 0;
    sqPsqMg[s] = 0;
    sqPsqEg[s] = 0;
    sqMobMg[s] = 0;
    sqMobEg[s] = 0;
    sqMobCnt[s] = 0;
    sqTermMg[s] = 0;
    sqTermEg[s] = 0;
  }
  motifCount = 0;
  exTempoMg = 0;
  exTempoEg = 0;
  exComplexityEg = 0;
  exTotalMg = 0;
  exTotalEg = 0;
  exPhase = 0;
  exScale = 256;
  exScaleWhole = false;
  exBranch = B_DRAWN;
  exMopup = 0;
  exTaperedWhite = 0;
  exFinalWhite = 0;
  exFinalSide = 0;
  exLeafSide = side;
  exLeafInCheck = inCheck();
}

/** checks the insufficient material, KBNK and KPK bitbase short-circuits; returns true when analysis finished early */
export function checkEarlyEndgame(pawns: u64, rooks: u64, queens: u64, minors: u64): bool {
  if (rooks | queens) return false;
  if (!pawns) {
    const wMinors = <i32>popcnt(bb[KNIGHT] | bb[BISHOP]);
    const bMinors = <i32>popcnt(bb[8 | KNIGHT] | bb[8 | BISHOP]);
    if (
      (wMinors <= 1 && bMinors <= 1) ||
      (wMinors == 2 && popcnt(bb[KNIGHT]) == 2 && bMinors <= 1) ||
      (bMinors == 2 && popcnt(bb[8 | KNIGHT]) == 2 && wMinors <= 1)
    ) {
      exBranch = B_DRAWN;
      return true;
    }
    const strong = kbnkStrong();
    if (strong < 0) return false;
    const sc = kbnkScore(strong, <i32>ctz(bb[KING]), <i32>ctz(bb[8 | KING]));
    exBranch = B_KBNK;
    exScale = 0;
    exMopup = strong == 0 ? sc : -sc;
    exTaperedWhite = exMopup;
    exFinalWhite = exMopup;
    exFinalSide = side == strong ? sc : -sc;
    return true;
  }
  if (!minors && !(pawns & (pawns - 1))) {
    const strong = bb[PAWN] != 0 ? 0 : 1;
    const wKing = <i32>ctz(bb[KING]);
    const bKing = <i32>ctz(bb[8 | KING]);
    const psq = <i32>ctz(pawns);
    if (!kpkWins(strong, wKing, bKing, psq, side)) {
      exBranch = B_DRAWN;
      return true;
    }
    const stop = strong == 0 ? psq + 8 : psq - 8;
    const sKing = strong == 0 ? wKing : bKing;
    const won = KPK_WIN + relRank(psq, strong) * KPK_RANK + (7 - distance(sKing, stop)) * KPK_KING;
    exBranch = B_KPK;
    exScale = 0;
    exMopup = strong == 0 ? won : -won;
    exTaperedWhite = exMopup;
    exFinalWhite = exMopup;
    exFinalSide = side == strong ? won : -won;
    return true;
  }
  if (!(pawns & (pawns - 1)) && popcnt(minors) == 2 && !bb[BISHOP] && !bb[8 | BISHOP]) {
    const wKnights = <i32>popcnt(bb[KNIGHT]);
    const strong = wKnights == 2 && bb[8 | PAWN] != 0 ? 0 : wKnights == 0 && bb[PAWN] != 0 ? 1 : -1;
    if (strong >= 0) {
      const wKing = <i32>ctz(bb[KING]);
      const bKing = <i32>ctz(bb[8 | KING]);
      const sc = knnkpScore(strong ^ 1, wKing, bKing, <i32>ctz(pawns));
      exBranch = B_KNNKP;
      exScale = 0;
      exMopup = strong == 0 ? sc : -sc;
      exTaperedWhite = exMopup;
      exFinalWhite = exMopup;
      exFinalSide = side == strong ? sc : -sc;
      return true;
    }
  }
  return false;
}

export function setTracePhase(phase: i32): void {
  exPhase = phase;
}

export function analyzePsq(wKing: i32, bKing: i32): void {
  const wQs = wQState();
  const bQs = bQState();
  const wBase = STATE_W[(wQs << 6) | wKing];
  const bBase = STATE_B[(bQs << 6) | bKing];
  const bRel = bKing ^ 56;
  const wkMg = KING_MG[wKing] + <i32>KB_KING_MG[(wQs << 6) + wKing];
  const wkEg = KING_EG[wKing] + <i32>KB_KING_EG[(wQs << 6) + wKing];
  const bkMg = KING_MG[bRel] + <i32>KB_KING_MG[(bQs << 6) + bRel];
  const bkEg = KING_EG[bRel] + <i32>KB_KING_EG[(bQs << 6) + bRel];
  sqPsqMg[wKing] = wkMg;
  sqPsqEg[wKing] = wkEg;
  sqPsqMg[bKing] = bkMg;
  sqPsqEg[bKing] = bkEg;
  addTerm(T_PSQT, 0, wkMg, wkEg);
  addTerm(T_PSQT, 1, bkMg, bkEg);

  for (let type = PAWN; type <= QUEEN; type++) {
    const matMg = MAT_MG[type];
    const matEg = MAT_EG[type];
    let m = bb[type];
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      const psq =
        KB_W[wBase + (type << 6) + s] +
        KB_B[bBase + (type << 6) + s] +
        (type >= KNIGHT ? pnpPieceScratch(0, type - KNIGHT, s) + ppRelPieceScratch(0, type - KNIGHT, s) : 0);
      const pMg = mgOf(psq);
      const pEg = egOf(psq);
      sqMatMg[s] = matMg;
      sqMatEg[s] = matEg;
      sqPsqMg[s] = pMg;
      sqPsqEg[s] = pEg;
      addTerm(T_MATERIAL, 0, matMg, matEg);
      addTerm(T_PSQT, 0, pMg, pEg);
    }
    m = bb[8 | type];
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      const psq =
        -(KB_W[wBase + ((8 | type) << 6) + s] + KB_B[bBase + ((8 | type) << 6) + s]) +
        (type >= KNIGHT ? pnpPieceScratch(1, type - KNIGHT, s) + ppRelPieceScratch(1, type - KNIGHT, s) : 0);
      const pMg = mgOf(psq);
      const pEg = egOf(psq);
      sqMatMg[s] = matMg;
      sqMatEg[s] = matEg;
      sqPsqMg[s] = pMg;
      sqPsqEg[s] = pEg;
      addTerm(T_MATERIAL, 1, matMg, matEg);
      addTerm(T_PSQT, 1, pMg, pEg);
    }
  }
}

export function analyzePawnsSide(us: i32, ourKing: i32, theirKing: i32, ourAtt: u64, theirAtt: u64): void {
  const them = us ^ 1;
  const ours = bb[(us << 3) | PAWN];
  const theirs = bb[(them << 3) | PAWN];
  const kFlip = (ourKing & 7) >= 4 ? 7 : 0;
  const kf = (ourKing ^ kFlip) & 7;

  let oFiles = ours | (ours >> 8);
  oFiles |= oFiles >> 16;
  const oRaw = <i32>((oFiles | (oFiles >> 32)) & 0xff);
  let eFiles = theirs | (theirs >> 8);
  eFiles |= eFiles >> 16;
  const eRaw = <i32>((eFiles | (eFiles >> 32)) & 0xff);
  const oMask = kFlip != 0 ? <i32>BITREV8[oRaw] : oRaw;
  const eMask = kFlip != 0 ? <i32>BITREV8[eRaw] : eRaw;
  const openM = ~(oMask | eMask) & 0xff;
  const semiM = ~oMask & eMask & 0xff;
  const fmEg =
    <i32>KP_FM_EG[(kf << 8) | oMask] +
    <i32>KP_FM_EG[((4 | kf) << 8) | eMask] +
    <i32>KP_FM_EG[((8 | kf) << 8) | openM] +
    <i32>KP_FM_EG[((12 | kf) << 8) | semiM];
  if (fmEg != 0) {
    addTerm(T_PAWNS, us, 0, fmEg);
    addMotif(M_PAWN_FILES, us, T_PAWNS, 0, 0, fmEg);
  }

  if (ours) {
    const adjFiles = (<u64>(((oRaw << 1) & 0xfe) | (oRaw >> 1))) * 0x0101010101010101;
    const isolated = ours & ~adjFiles;

    const d1 = ours & (ours << 8);
    const d2 = ours & (ours << 16);
    if (d1 | d2) {
      const dMg = PAWN_DOUBLED_MG * <i32>popcnt(d1) + PAWN_DOUBLED2_MG * <i32>popcnt(d2);
      const dEg = PAWN_DOUBLED_EG * <i32>popcnt(d1) + PAWN_DOUBLED2_EG * <i32>popcnt(d2);
      addTerm(T_PAWNS, us, dMg, dEg);
      addMotif(M_DOUBLED_PAWN, us, T_PAWNS, d1 | d2, dMg, dEg);
    }

    const blocked = ours & (us == 0 ? theirs >> 8 : theirs << 8);
    if (blocked) {
      const r5 = us == 0 ? RANK_1 << 32 : RANK_1 << 24;
      const r6 = us == 0 ? RANK_1 << 40 : RANK_1 << 16;
      const b5 = blocked & r5;
      const b6 = blocked & r6;
      if (b5 | b6) {
        const bMg = PAWN_BLOCKED_5_MG * <i32>popcnt(b5) + PAWN_BLOCKED_6_MG * <i32>popcnt(b6);
        const bEg = PAWN_BLOCKED_5_EG * <i32>popcnt(b5) + PAWN_BLOCKED_6_EG * <i32>popcnt(b6);
        addTerm(T_PAWNS, us, bMg, bEg);
        addMotif(M_BLOCKED_PAWN, us, T_PAWNS, b5 | b6, bMg, bEg);
      }
    }

    const ourSpan = exSpan[us];
    const stops = us == 0 ? ours << 8 : ours >> 8;
    const stuck = stops & theirAtt & ~ourSpan;
    const backward = (us == 0 ? stuck >> 8 : stuck << 8) & ~isolated;
    if (isolated | backward) {
      const closed = rearFill(theirs, us);
      if (isolated) {
        const iMg =
          PAWN_ISOLATED_MG * <i32>popcnt(isolated & closed) + PAWN_ISOLATED_OPEN_MG * <i32>popcnt(isolated & ~closed);
        const iEg =
          PAWN_ISOLATED_EG * <i32>popcnt(isolated & closed) + PAWN_ISOLATED_OPEN_EG * <i32>popcnt(isolated & ~closed);
        addTerm(T_PAWNS, us, iMg, iEg);
        addMotif(M_ISOLATED_PAWN, us, T_PAWNS, isolated, iMg, iEg);
      }
      if (backward) {
        const bkMg =
          PAWN_BACKWARD_MG * <i32>popcnt(backward & closed) + PAWN_BACKWARD_OPEN_MG * <i32>popcnt(backward & ~closed);
        const bkEg =
          PAWN_BACKWARD_EG * <i32>popcnt(backward & closed) + PAWN_BACKWARD_OPEN_EG * <i32>popcnt(backward & ~closed);
        addTerm(T_PAWNS, us, bkMg, bkEg);
        addMotif(M_BACKWARD_PAWN, us, T_PAWNS, backward, bkMg, bkEg);
      }
    }

    let phalanx = ours & ((ours >> 1) & ~FILE_H);
    const phMask = phalanx | (phalanx << 1);
    let cMg = 0;
    let cEg = 0;
    while (phalanx) {
      const r = relRank(<i32>ctz(phalanx), us);
      cMg += PAWN_PHALANX_MG[r];
      cEg += PAWN_PHALANX_EG[r];
      phalanx &= phalanx - 1;
    }
    let defenders = ours & pawnAttacks(ours, them);
    const defMask = defenders;
    while (defenders) {
      const r = relRank(<i32>ctz(defenders), us);
      cMg += PAWN_DEFENDER_MG[r];
      cEg += PAWN_DEFENDER_EG[r];
      defenders &= defenders - 1;
    }
    if (phMask | defMask) {
      addTerm(T_PAWNS, us, cMg, cEg);
      addMotif(M_CONNECTED_PAWN, us, T_PAWNS, phMask | defMask, cMg, cEg);
    }

    // king-wing-mirrored pawn pairs (PP_OO, PP_OE)
    const xor = (us != 0 ? 56 : 0) ^ ((ourKing & 7) >= 4 ? 7 : 0);
    let ownPack: u64 = 0;
    let b = ours & 0x00ffffffffffff00;
    while (b) {
      ownPack = (ownPack << 8) | <u64>(((<i32>ctz(b) ^ xor) - 7) << 2);
      b &= b - 1;
    }
    if (ownPack) {
      let enePack: u64 = 0;
      b = theirs & 0x00ffffffffffff00;
      while (b) {
        enePack = (enePack << 8) | <u64>(((<i32>ctz(b) ^ xor) - 7) << 2);
        b &= b - 1;
      }
      const ooBase = changetype<usize>(PP_OO);
      const oeBase = changetype<usize>(PP_OE);
      let pairPacked = 0;
      let o = ownPack;
      do {
        const rowOff = (<usize>o & 0xff) << 6;
        o >>= 8;
        if (o) {
          const ooRow = ooBase + rowOff;
          let o2 = o;
          do {
            pairPacked += load<i32>(ooRow + (<usize>o2 & 0xff)) + load<i32>(ooRow + (<usize>(o2 >> 8) & 0xff));
            o2 >>= 16;
          } while (o2);
        }
        if (enePack) {
          const oeRow = oeBase + rowOff;
          let e = enePack;
          do {
            pairPacked += load<i32>(oeRow + (<usize>e & 0xff)) + load<i32>(oeRow + (<usize>(e >> 8) & 0xff));
            e >>= 16;
          } while (e);
        }
      } while (o);
      const ppMg = mgOf(pairPacked);
      const ppEg = egOf(pairPacked);
      if (ppMg != 0 || ppEg != 0) {
        addTerm(T_PAWNS, us, ppMg, ppEg);
        addMotif(M_PAWN_PAIRS, us, T_PAWNS, 0, ppMg, ppEg);
      }
    }

    // passed and candidate passers
    const theirSpan = exSpan[them];
    const front = ours & ~rearFill(ours | theirs, us);
    const passed = front & ~theirSpan;
    exPassed[us] = passed;
    if (passed) {
      const ourDist = ourKing << 6;
      const theirDist = theirKing << 6;
      const ourKingBit = bit(ourKing);
      const theirKingBit = bit(theirKing);
      let pMg = 0;
      let pEg = 0;
      b = passed;
      do {
        const s = <i32>ctz(b);
        const r = relRank(s, us);
        const rw = r - 1;
        const stopSq = us == 0 ? s + 8 : s - 8;
        const ourD = min(<i32>DIST[ourDist | stopSq], 5);
        const theirD = min(<i32>DIST[theirDist | stopSq], 5);
        let smg = PAWN_PASSED_MG[r] + PASSED_OUR_KING_MG[r] * ourD + PASSED_THEIR_KING_MG[r] * theirD;
        let seg = PAWN_PASSED_EG[r] + PASSED_OUR_KING_EG[r] * ourD + PASSED_THEIR_KING_EG[r] * theirD;
        if (rw) {
          const promoSq = us == 0 ? 56 + (s & 7) : s & 7;
          const ahead = FORWARD[(us << 6) + s];
          const ourP = <i32>DIST[ourDist | promoSq] * rw;
          const theirP = <i32>DIST[theirDist | promoSq] * rw;
          smg += PASSED_OUR_KING_PROMO_MG * ourP + PASSED_THEIR_KING_PROMO_MG * theirP;
          seg += PASSED_OUR_KING_PROMO_EG * ourP + PASSED_THEIR_KING_PROMO_EG * theirP;
          if (ourKingBit & ahead) {
            smg += PASSED_OUR_KING_AHEAD_MG * rw;
            seg += PASSED_OUR_KING_AHEAD_EG * rw;
          }
          if (theirKingBit & ahead) {
            smg += PASSED_ENEMY_KING_AHEAD_MG * rw;
            seg += PASSED_ENEMY_KING_AHEAD_EG * rw;
          }
        }
        pMg += smg;
        pEg += seg;
        sqTermMg[s] += smg;
        sqTermEg[s] += seg;
        b &= b - 1;
      } while (b);
      if (passed & (passed - 1)) {
        let pf = passed | (passed >> 8);
        pf |= pf >> 16;
        const pFiles = <i32>((pf | (pf >> 32)) & 0xff);
        if (pFiles & (pFiles << 1)) {
          pMg += PASSED_MULTI_CONN_MG;
          pEg += PASSED_MULTI_CONN_EG;
        } else {
          pMg += PASSED_MULTI_SPLIT_MG;
          pEg += PASSED_MULTI_SPLIT_EG;
        }
      }
      addTerm(T_PASSED, us, pMg, pEg);
      addMotif(M_PASSED_PAWN, us, T_PASSED, passed, pMg, pEg);
    }
    const semi = front & theirSpan;
    if (semi) {
      const bad = (theirAtt & ~ourAtt) | (pawnAttacks2(theirs, them) & ~pawnAttacks2(ours, us));
      let cand = semi & ~rearFill(bad, us);
      const candMask = cand;
      let cdMg = 0;
      let cdEg = 0;
      while (cand) {
        const r = relRank(<i32>ctz(cand), us);
        cdMg += PAWN_CANDIDATE_MG[r];
        cdEg += PAWN_CANDIDATE_EG[r];
        cand &= cand - 1;
      }
      if (candMask) {
        addTerm(T_PAWNS, us, cdMg, cdEg);
        addMotif(M_CANDIDATE_PASSER, us, T_PAWNS, candMask, cdMg, cdEg);
      }
    }
  } else {
    exPassed[us] = 0;
  }

  // king pawn shield and storm
  const shOurs = ours & ~theirAtt;
  const shTheirs = theirs & ~ourAtt;
  const kingFile = ourKing & 7;
  const kingRank = ourKing >> 3;
  const ahead: u64 = us == 0 ? <u64>-1 << <u64>(kingRank * 8) : <u64>-1 >> <u64>((7 - kingRank) * 8);
  let shieldMg = 0;
  let shieldEg = 0;
  let stormMg = 0;
  let stormEg = 0;
  let shieldMask: u64 = 0;
  let stormMask: u64 = 0;
  let safetyMg = 0;
  let safetyEg = 0;
  for (let f = max(kingFile - 1, 0), last = min(kingFile + 1, 7); f <= last; f++) {
    const file = (FILE_A << <u64>f) & ahead;
    const ownFile = shOurs & file;
    const theirFile = shTheirs & file;
    const ownDist = rankDistance(ownFile, us, kingRank);
    const theirDist = rankDistance(theirFile, us, kingRank);
    if (ownDist < 7) shieldMask |= bit((kingRank + (us == 0 ? ownDist : -ownDist)) * 8 + f);
    if (theirDist < 7) stormMask |= bit((kingRank + (us == 0 ? theirDist : -theirDist)) * 8 + f);
    const onKing = f == kingFile ? 1 : 0;
    const sh = (onKing << 6) | (f << 3) | ownDist;
    shieldMg += SHELTER_MG[sh];
    shieldEg += SHELTER_EG[sh];
    const sa = (onKing << 3) | ownDist;
    safetyMg += SAFETY_SHELTER_MG[sa];
    safetyEg += SAFETY_SHELTER_EG[sa];
    const blocked = theirDist != 7 && ownDist == theirDist - 1 ? 1 : 0;
    const st = (blocked << 5) | (min(f, 7 - f) << 3) | theirDist;
    stormMg += STORM_MG[st];
    stormEg += STORM_EG[st];
    const ss = (blocked << 3) | theirDist;
    safetyMg += SAFETY_STORM_MG[ss];
    safetyEg += SAFETY_STORM_EG[ss];
  }
  const relK = us == 0 ? ourKing : ourKing ^ 56;
  if (relK >> 3 <= 2) {
    const f0 = kf == 0 ? 0 : kf - 1;
    const flankOff = kf <= 1 ? 0 : 512;
    const rawStart = kFlip == 0 ? f0 : 5 - f0;
    const step = us == 0 ? 8 : -8;
    const rowBase = kingRank * 8 + rawStart;
    let s0 = <i32>((ours >> <u64>(rowBase + step)) & 7);
    let s1 = <i32>((ours >> <u64>(rowBase + step * 2)) & 7);
    let s2 = <i32>((ours >> <u64>(rowBase + step * 3)) & 7);
    let t0 = <i32>((theirs >> <u64>(rowBase + step * 2)) & 7);
    let t1 = <i32>((theirs >> <u64>(rowBase + step * 3)) & 7);
    let t2 = <i32>((theirs >> <u64>(rowBase + step * 4)) & 7);
    if (kFlip != 0) {
      s0 = <i32>REV3[s0];
      s1 = <i32>REV3[s1];
      s2 = <i32>REV3[s2];
      t0 = <i32>REV3[t0];
      t1 = <i32>REV3[t1];
      t2 = <i32>REV3[t2];
    }
    const shIdx = flankOff | (s2 << 6) | (s1 << 3) | s0;
    const stIdx = flankOff | (t2 << 6) | (t1 << 3) | t0;
    shieldMg += <i32>KP_SHIELD9_MG[shIdx];
    stormMg += <i32>KP_STORM9_MG[stIdx];
  }
  exSafetyMg[us] = safetyMg;
  exSafetyEg[us] = safetyEg;
  addTerm(T_SHELTER, us, shieldMg + stormMg, shieldEg + stormEg);
  if (shieldMg != 0 || shieldEg != 0) addMotif(M_KING_SHIELD, us, T_SHELTER, shieldMask, shieldMg, shieldEg, ourKing);
  if (stormMg != 0 || stormEg != 0) addMotif(M_PAWN_STORM, us, T_SHELTER, stormMask, stormMg, stormEg, ourKing);
}

/** combines all traced terms with tempo, complexity, endgame scaling, tapering, and mop-up */
export function finishScalingAndMopup(wk: i32, bk: i32, pawns: u64, phase: i32): void {
  exTempoMg = side == 0 ? TEMPO_MG : -TEMPO_MG;
  exTempoEg = side == 0 ? TEMPO_EG : -TEMPO_EG;

  let mgSum = exTempoMg;
  let egSum = exTempoEg;
  for (let t = 0; t < TERM_COUNT; t++) {
    const a = t * 4;
    mgSum += termVals[a] - termVals[a + 2];
    egSum += termVals[a + 1] - termVals[a + 3];
  }
  exTotalMg = mgSum;

  let v = mgSum;
  exBranch = B_FULL_PHASE;
  exScale = 256;
  exScaleWhole = false;
  if (phase < PHASE_MAX) {
    const flanks = pawns & KINGSIDE && pawns & QUEENSIDE ? COMPLEXITY_FLANKS : 0;
    const pure = !(bb[0] ^ bb[KING] ^ bb[PAWN]) && !(bb[8] ^ bb[8 | KING] ^ bb[8 | PAWN]) ? COMPLEXITY_ENDGAME : 0;
    const cRaw = COMPLEXITY_PAWNS * <i32>popcnt(pawns) + flanks + pure + COMPLEXITY_OFFSET;
    const cVal = max(cRaw, -abs(egSum));
    exComplexityEg = egSum > 0 ? cVal : egSum < 0 ? -cVal : 0;
    let eg = egSum + exComplexityEg;
    exTotalEg = eg;

    let scale = -1;
    const cStrong = eg > 0 || (eg == 0 && mgSum > 0) ? 0 : 1;
    const cWeak = cStrong ^ 1;
    if (!bb[(cStrong << 3) | PAWN]) {
      const sMat = exPawnlessMat(cStrong);
      const wMat = exPawnlessMat(cWeak);
      if (sMat - wMat <= EX_PAWNLESS_MINOR) {
        exBranch = sMat <= EX_PAWNLESS_MINOR ? B_NO_PAWNS_MINOR : B_NO_PAWNS_GRADED;
        if (sMat <= EX_PAWNLESS_MINOR) scale = 0;
        else if (sMat > wMat) {
          const sO = cStrong << 3;
          const wO = cWeak << 3;
          const sMaj = <i32>popcnt(bb[sO | ROOK]) + 3 * <i32>popcnt(bb[sO | QUEEN]);
          const wMaj = <i32>popcnt(bb[wO | ROOK]) + 3 * <i32>popcnt(bb[wO | QUEEN]);
          if (sMaj > wMaj) scale = wMat <= EX_PAWNLESS_MINOR ? 16 : 56;
          else scale = max(((sMat - wMat) * 8) / EX_PAWNLESS_MINOR, 0);
        } else {
          scale = max(((sMat - wMat) * 8) / EX_PAWNLESS_MINOR, 0);
        }
      } else if (
        phase == 3 &&
        !bb[(cWeak << 3) | PAWN] &&
        popcnt(bb[(cStrong << 3) | BISHOP]) == 2 &&
        bb[(cWeak << 3) | KNIGHT] != 0
      ) {
        exBranch = B_NO_PAWNS_GRADED;
        scale = 64;
      }
    }
    if (scale < 0 && phase <= 6) {
      if (phase <= 2 && wrongBishop(cStrong, wk, bk)) {
        exBranch = B_WRONG_BISHOP;
        scale = 0;
      } else if (phase == 0 && kpskDraw(cStrong, wk, bk)) {
        exBranch = B_FORTRESS;
        scale = 0;
      } else if (phase == 2 && kbppkbDraw(cStrong, wk, bk)) {
        exBranch = B_FORTRESS;
        scale = 0;
      } else if (phase == 3) {
        const held = krpkbScale(cStrong, wk, bk);
        if (held >= 0) {
          exBranch = B_FORTRESS;
          scale = held;
        }
      } else if (phase == 6 && kqkrpFortress(cStrong, wk, bk)) {
        exBranch = B_FORTRESS;
        scale = 0;
      }
    }
    const whole = scale >= 0;
    exScaleWhole = whole;

    if (!whole) {
      const strong = eg > 0 ? 0 : 1;
      const weak = strong ^ 1;
      const sPawns = bb[(strong << 3) | PAWN];
      const wb = bb[BISHOP];
      const bbish = bb[8 | BISHOP];
      const sPawnCount = <i32>popcnt(sPawns);
      const oneWing = sPawns != 0 && (!(sPawns & KINGSIDE) || !(sPawns & QUEENSIDE));
      if (wb && bbish && !(wb & (wb - 1)) && !(bbish & (bbish - 1)) && ((wb & DARK) != 0) != ((bbish & DARK) != 0)) {
        const more = (bb[KNIGHT] | bb[8 | KNIGHT] | bb[ROOK] | bb[8 | ROOK] | bb[QUEEN] | bb[8 | QUEEN]) != 0;
        exBranch = more ? B_OCB_PIECES : B_OCB;
        scale = more
          ? SCALE_OCB_PIECES + SCALE_OCB_PIECES_PER * <i32>popcnt(bb[strong << 3])
          : SCALE_OCB + SCALE_OCB_PASSED * <i32>popcnt(exPassed[strong]);
      } else if (phase == 2 && sPawnCount == 1 && (bb[KNIGHT] | wb) != 0 && (bb[8 | KNIGHT] | bbish) != 0) {
        const held = bb[(weak << 3) | PAWN] ? -1 : minorPawnDraw(strong, wk, bk);
        if (held >= 0) {
          exBranch = B_MINOR_PAWN_DRAW;
          scale = held;
        } else {
          exBranch = B_MINORS_ONE_PAWN;
          scale = SCALE_MINOR_PAWN;
        }
      } else {
        let doneScale = false;
        if (phase == 4) {
          const wr = bb[ROOK];
          const br = bb[8 | ROOK];
          if (wr && br && !(wr & (wr - 1)) && !(br & (br - 1))) {
            const wPawns = bb[(weak << 3) | PAWN];
            if (sPawnCount == 1 && !wPawns) {
              const held = rookPawnDraw(strong, wk, bk);
              if (held >= 0) {
                exBranch = B_ROOK_PAWN_DRAW;
                scale = held;
                doneScale = true;
              }
            }
            if (!doneScale && sPawnCount == 2) {
              if (!wPawns) {
                if (krppkrDoubled(strong, wk, bk)) {
                  exBranch = B_ROOK_PAWN_DRAW;
                  scale = 96;
                  doneScale = true;
                }
              } else if ((wPawns & (wPawns - 1)) == 0) {
                const held = krppkrpScale(strong, wk, bk, exPassed[strong]);
                if (held >= 0) {
                  exBranch = B_ROOK_PAWN_DRAW;
                  scale = held;
                  doneScale = true;
                }
              }
            }
            if (!doneScale && oneWing) {
              if (sPawnCount <= <i32>popcnt(wPawns) + 1 && (KING_ATT[weak == 0 ? wk : bk] & wPawns) != 0) {
                exBranch = B_ROOK_ONE_WING;
                scale = 130;
                doneScale = true;
              }
            }
          }
        }
        if (!doneScale) {
          let sc = min(SCALE_BASE + SCALE_PER_PAWN * sPawnCount, 256);
          const allQueens = bb[QUEEN] | bb[8 | QUEEN];
          if (allQueens && !(allQueens & (allQueens - 1))) {
            const oppMinors = bb[QUEEN] ? <i32>popcnt(bb[8 | KNIGHT] | bbish) : <i32>popcnt(bb[KNIGHT] | wb);
            exBranch = B_ONE_QUEEN;
            scale = min(sc, 148 + 12 * oppMinors);
          } else {
            if (oneWing) sc = max(sc - 24, 32);
            exBranch = oneWing ? B_ONE_WING : B_BASE;
            scale = sc;
          }
        }
      }
    }

    exScale = scale;
    const egScaled = eg * scale;
    eg = (egScaled + ((egScaled >> 31) & 255)) >> 8;
    if (whole) {
      const vScaled = v * scale;
      v = (vScaled + ((vScaled >> 31) & 255)) >> 8;
    }
    v = (v * phase + eg * (PHASE_MAX - phase)) / PHASE_MAX;
  } else {
    exTotalEg = egSum;
  }

  // KXK mop-up
  const wAlone = bb[0] == bb[KING];
  const bAlone = bb[8] == bb[8 | KING];
  if (wAlone != bAlone) {
    const weak = wAlone ? wk : bk;
    const o = wAlone ? 8 : 0;
    const strongPieces = bb[o] & ~bb[o | PAWN] & ~bb[o | KING];
    if (strongPieces && !wrongBishop(o >> 3, wk, bk)) {
      const dist = abs((wk & 7) - (bk & 7)) + abs((wk >> 3) - (bk >> 3));
      const mop = MOPUP_EDGE * centerDistance(weak) + MOPUP_CLOSE * (14 - dist);
      exMopup = wAlone ? -mop : mop;
      v += exMopup;
    }
  }

  exTaperedWhite = v;
  exFinalWhite = max(min(v, EVAL_MAX), -EVAL_MAX);
  exFinalSide = side == 0 ? exFinalWhite : -exFinalWhite;
}
