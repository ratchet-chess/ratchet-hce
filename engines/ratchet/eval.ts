/**
 * The Ratchet engine's eval: material and piece-square tables, the king-pawn terms
 * (pawns.ts), the terms that read attack maps (pieces.ts), complexity, tapered
 * between middlegame and endgame by phase (Fruit 2.1 material_comp_info's form;
 * PeSTO's phase weights) after the endgame half is scaled (Stash 37 eval_scale_endgame), the side
 * to move's tempo, insufficient material, KPK bitbase, the wrong bishop with rook pawns, and KXK mop-up. Scores are
 * for the side to move, in the engine's unit.
 *
 * The search reads the packed (middlegame, endgame) sum that state.ts keeps
 * lazily per king perspective (psq.ts, psq-tables.ts). evaluateScratch() recomputes it from
 * params.ts and psq-tables.ts, so a tuning build that sets a table at run time is scored with its new values.
 * Features: Tapered_Eval, Draw_Evaluation, KPK, Initiative, Tempo, Wrong_Color_Bishop_and_Rook_Pawn, Mop-up_Evaluation.
 */
import { BISHOP, FILE_A, KING, KNIGHT, PAWN, QUEEN, ROOK } from "../../core/constants";
import { bb, hash, side } from "../../core/position";
import { KING_ATT, bishopAttacks } from "../../core/tables";
import {
  COMPLEXITY_ENDGAME,
  COMPLEXITY_FLANKS,
  COMPLEXITY_OFFSET,
  COMPLEXITY_PAWNS,
  KPK_KING,
  KPK_RANK,
  KPK_WIN,
  MAT_EG,
  MAT_MG,
  MOPUP_CLOSE,
  MOPUP_CORNER,
  MOPUP_EDGE,
  SCALE_BASE,
  SCALE_MINOR_PAWN,
  SCALE_OCB,
  SCALE_OCB_PASSED,
  SCALE_OCB_PIECES,
  SCALE_OCB_PIECES_PER,
  SCALE_PER_PAWN,
  SCALE_ROOK_SPAN,
  TEMPO_EG,
  TEMPO_MG,
} from "./params";
import { DARK, FILE_H, distance, initGeometry, pawnAttacks, relRank } from "./geometry";
import { initKpk, kpkWins } from "./kpk";
import { FORWARD, initPawns, kingPawn, kingPawnScratch, passedAt } from "./pawns";
import { initPieces, kingSafetyEg, kingSafetyMg, pieceTerms, pieceTermsScratch } from "./pieces";
import { initPnp, pnpCurrentVal, pnpEval, pnpIsValid, pnpRestoreVal, pnpScratch } from "./pnp";
import {
  initPpRel,
  ppRelCurrentVal,
  ppRelEval,
  ppRelIsValid,
  ppRelRestoreVal,
  ppRelScratch,
} from "./pprel";
import { initPsq, recordPsqParts, scratchMat, scratchPsq } from "./psq";
import { KB_BASE_EG } from "./psq-tables";
import { mat, resolvePsq } from "./state";
import { S, egOf, egOf64, mgOf, mgOf64 } from "./score";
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
  E_BRANCH,
  E_COMPLEXITY_EG,
  E_EG,
  E_MG,
  E_MOP,
  E_PHASE,
  E_SCALE,
  E_SUB_BASE,
  E_SUB_COUNT,
  E_TEMPO_EG,
  E_TEMPO_MG,
  X_EVAL,
} from "./stats-slots";

/** engine units per centipawn; the host reads centipawns */
export const UNITS_PER_CP = 4;

/** phase weights by piece type, PeSTO (CPW "PeSTO's Evaluation Function"): N 1, B 1, R 2, Q 4, out of 24 */
const PHASE_MAX = 24;

// ---------------------------------------------------------------- setup and distance helpers

/** fills the eval's tables from params.ts */
export function initEval(): void {
  initGeometry();
  initKpk();
  initPawns();
  initPieces();
  initPsq();
  initPnp();
  initPpRel();
}

/** the center Manhattan distance of a square, 0 to 6 */
@inline function centerDistance(s: i32): i32 {
  const f = s & 7;
  const r = s >> 3;
  return max(3 - f, f - 4) + max(3 - r, r - 4);
}

/**
 * A square's Manhattan distance to the nearer corner of one color, 0 to 7: the dark corners a1 and h8, or the light
 * corners h1 and a8 (CPW "KBNK Endgame", Corner-Distance; Stash 37 eval_kbnk has it as file minus rank after a flip)
 * Feature: KBNK_Endgame.
 */
@inline function cornerDistance(s: i32, dark: bool): i32 {
  const d = (dark ? s & 7 : 7 - (s & 7)) + (s >> 3);
  return min(d, 14 - d);
}

/**
 * Whether `strong` cannot win with bishops and rook pawns: its other men are its king, its pawns are on one rook
 * file, its bishops miss the queening square, the other side has a king and pawns only, and that king holds the
 * queening square. The king holds it when it is within one step (Stockfish 11 Endgame<KBPsK>), or when it wins the
 * race there against the other king and the front pawn, with the tempo (CPW "Wrong Color Bishop and Rook Pawn", Uri's
 * rule). Stash 37 scale_kbpsk's graded scale beyond one step is not taken: the positions these tests leave are won
 * more often than drawn. Stockfish 11's second rule, the blocked b- or g-pawn, is not taken. Checked against the
 * Syzygy tables: no won position called a draw against a bare king.
 * Feature: Wrong_Color_Bishop_and_Rook_Pawn.
 */
export function wrongBishop(strong: i32, wKing: i32, bKing: i32): bool {
  const o = strong << 3;
  const x = o ^ 8;
  const pawns = bb[o | PAWN];
  const bishops = bb[o | BISHOP];
  if (!pawns || !bishops || bb[o] != (pawns | bishops | bb[o | KING]) || bb[x] != (bb[x | PAWN] | bb[x | KING])) {
    return false;
  }
  const file = !(pawns & ~FILE_A) ? 0 : !(pawns & ~FILE_H) ? 7 : -1;
  if (file < 0) return false;
  const q = strong == 0 ? 56 + file : file;
  if (bishops & (((DARK >> q) & 1) != 0 ? DARK : ~DARK)) return false;
  const sKing = strong == 0 ? wKing : bKing;
  const xKing = strong == 0 ? bKing : wKing;
  const d = distance(xKing, q);
  if (d <= 1) return true;
  const front = strong == 0 ? 63 - <i32>clz(pawns) : <i32>ctz(pawns);
  const dl = d + (side == strong ? 1 : 0);
  const dp = min(distance(front, q), 5) + ((xKing & 7) == file ? 1 : 0);
  return dl < distance(sKing, q) && dl < dp;
}

// ---------------------------------------------------------------- material and endgame scaling

const KINGSIDE: u64 = 0xf0f0f0f0f0f0f0f0;
const QUEENSIDE: u64 = ~KINGSIDE;

/** a color's non-pawn material at the middlegame values, Stash 37 stack->material. Feature: Material. */
@inline function material(c: i32): i32 {
  const o = c << 3;
  return (
    MAT_MG[KNIGHT] * <i32>popcnt(bb[o | KNIGHT]) +
    MAT_MG[BISHOP] * <i32>popcnt(bb[o | BISHOP]) +
    MAT_MG[ROOK] * <i32>popcnt(bb[o | ROOK]) +
    MAT_MG[QUEEN] * <i32>popcnt(bb[o | QUEEN])
  );
}

/** a color's non-pawn material at the endgame values. Feature: Material. */
@inline function materialEg(c: i32): i32 {
  const o = c << 3;
  return (
    MAT_EG[KNIGHT] * <i32>popcnt(bb[o | KNIGHT]) +
    MAT_EG[BISHOP] * <i32>popcnt(bb[o | BISHOP]) +
    MAT_EG[ROOK] * <i32>popcnt(bb[o | ROOK]) +
    MAT_EG[QUEEN] * <i32>popcnt(bb[o | QUEEN])
  );
}

/**
 * The scale out of 256 of both halves, where the side the endgame half favors cannot win, or -1: no pawns and at
 * most a minor ahead at the endgame values (Stash 37 eval_scale_endgame's first case), and the wrong bishop with
 * rook pawns (`wrongBishop`). Both halves take it because the taper still weighs the middlegame half at a low
 * phase: at a rook and a knight against a rook it is 5 of 24, which kept a drawn ending's extra piece in the eval.
 * Stash 37 and Stockfish 11 scale the endgame half alone and make a position of little material pure endgame (Stash
 * 37's phase floor ENDGAME_COUNT, Stockfish 11's EndgameLimit); that form is not taken here, since it moves every small
 * ending's taper and not only the ones these tests hold drawn. Ethereal 12.75 evaluateScaleFactor scales the
 * endgame half alone, with no floor.
 * Features: Draw_Evaluation, Wrong_Color_Bishop_and_Rook_Pawn, Tapered_Eval.
 */
function cannotWin(mg: i32, eg: i32, wKing: i32, bKing: i32, phase: i32): i32 {
  // When complexity clamps eg to 0, only mg is scaled, so pick the side mg favors to stay color-symmetric.
  const strong = eg > 0 || (eg == 0 && mg > 0) ? 0 : 1;
  const weak = strong ^ 1;
  // no pawns, and at most a minor ahead. Stash 37 draws the line at its bishop's middlegame value, which its values
  // make the greater minor; the line here is the greater of the two tuned minors, so a tune that puts the knight
  // above the bishop cannot carry a lone knight past it. It is drawn at the endgame values: the tuned middlegame
  // values put a queen, or two rooks, within a minor of two minors, endings the Syzygy tables call won, and at the
  // endgame values those leave the line while a knight pair against a bishop, which the tables call drawn, enters it.
  // When the stronger side holds a major-piece advantage (exchange up or queen against rooks/minors: R + 3*Q > weak),
  // Stash 37's graded scale collapses won pawnless endings (KRvKN, KRRvKRN, KRNvKNN, KQvKRN, KQBvKRR) to 2-6/256;
  // those take Stockfish 11 material.cpp and Clockwork 641d9f5 apply_eg_scale's split of 16/256 (4/64) at
  // wMat <= minor and 56/256 (14/64) above it (Laser 1.7 PAWNLESS_SCALING uses 24/256 and 56/256). Applying that
  // split to minor-up classes (KRNvKR, KRBvKR, KBNvKB) is the form not taken: Syzygy tables call those ~95% drawn,
  // where Stash 37's graded scale stays near optimal.
  // Feature: Draw_Evaluation.
  if (!bb[(strong << 3) | PAWN]) {
    const minor = max(MAT_EG[KNIGHT], MAT_EG[BISHOP]);
    const sMat = materialEg(strong);
    const wMat = materialEg(weak);
    if (sMat - wMat <= minor) {
      if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, sMat <= minor ? B_NO_PAWNS_MINOR : B_NO_PAWNS_GRADED);
      if (sMat <= minor) return 0;
      if (sMat > wMat) {
        const sO = strong << 3;
        const wO = weak << 3;
        const sMaj = <i32>popcnt(bb[sO | ROOK]) + 3 * <i32>popcnt(bb[sO | QUEEN]);
        const wMaj = <i32>popcnt(bb[wO | ROOK]) + 3 * <i32>popcnt(bb[wO | QUEEN]);
        if (sMaj > wMaj) return wMat <= minor ? 16 : 56;
      }
      return max(((sMat - wMat) * 8) / minor, 0);
    }
    // KBBvKN sits just above minor when MAT_EG[BISHOP] > MAT_EG[KNIGHT]; quarter-scaling keeps the winning gradient
    // while damping 50-move-rule draws. Stockfish 11 material.cpp and Stash 37 endgame.c leave KBBvKN unscaled (not
    // taken: 65% of live-game KBBvKN positions are Syzygy draws). Feature: Draw_Evaluation.
    if (
      phase == 3 &&
      !bb[(weak << 3) | PAWN] &&
      popcnt(bb[(strong << 3) | BISHOP]) == 2 &&
      bb[(weak << 3) | KNIGHT] != 0
    ) {
      if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_NO_PAWNS_GRADED);
      return 64;
    }
  }
  // all remaining recognizers require phase <= 6, sparing middlegame positions five phase checks
  if (phase <= 6) {
    if (phase <= 2 && wrongBishop(strong, wKing, bKing)) {
      if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_WRONG_BISHOP);
      return 0;
    }
    if (phase == 0 && kpskDraw(strong, wKing, bKing)) {
      if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_FORTRESS);
      return 0;
    }
    if (phase == 2 && kbppkbDraw(strong, wKing, bKing)) {
      if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_FORTRESS);
      return 0;
    }
    if (phase == 3) {
      const held = krpkbScale(strong, wKing, bKing);
      if (held >= 0) {
        if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_FORTRESS);
        return held;
      }
    }
    if (phase == 6 && kqkrpFortress(strong, wKing, bKing)) {
      if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_FORTRESS);
      return 0;
    }
  }
  return -1;
}

/**
 * The endgame half's scale out of 256, for the side it favors, where `cannotWin` gives none: Stash 37
 * eval_scale_endgame's other cases, one-wing rook scaling (Stockfish 16836f39 and 67818ee9), single-queen scaling
 * (Stockfish c7194bd9 and 69d3be42), one-minor-one-pawn scaling (Lynx 1d3047b5), and general one-wing strong-pawn
 * damping (Weiss b65b91e). The other narrow endgame-specific functions of Stash 37 endgame.c are not taken.
 * Features: Draw_Evaluation, Bishops_of_Opposite_Colors.
 */
function endgameScale(eg: i32, wKing: i32, bKing: i32, phase: i32): i32 {
  const strong = eg > 0 ? 0 : 1;
  const weak = strong ^ 1;
  const sPawns = bb[(strong << 3) | PAWN];
  const bishop = MAT_MG[BISHOP];
  // opposite bishops
  const wb = bb[BISHOP];
  const bbish = bb[8 | BISHOP];
  if (wb && bbish && !(wb & (wb - 1)) && !(bbish & (bbish - 1)) && ((wb & DARK) != 0) != ((bbish & DARK) != 0)) {
    if (isDefined(STATS)) {
      statSet(X_EVAL + E_BRANCH, material(strong) + material(weak) > 2 * bishop ? B_OCB_PIECES : B_OCB);
    }
    return material(strong) + material(weak) > 2 * bishop
      ? SCALE_OCB_PIECES + SCALE_OCB_PIECES_PER * <i32>popcnt(bb[strong << 3])
      : SCALE_OCB + SCALE_OCB_PASSED * <i32>popcnt(passedAt(strong));
  }
  const sPawnCount = <i32>popcnt(sPawns);
  // one minor vs one minor with a single strong pawn, Lynx 1d3047b5, after Stockfish 11's draws against a pawnless
  // minor (`minorPawnDraw`). Feature: Draw_Evaluation.
  if (phase == 2 && sPawnCount == 1 && (bb[KNIGHT] | wb) != 0 && (bb[8 | KNIGHT] | bbish) != 0) {
    const held = bb[(weak << 3) | PAWN] ? -1 : minorPawnDraw(strong, wKing, bKing);
    if (held >= 0) {
      if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_MINOR_PAWN_DRAW);
      return held;
    }
    if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_MINORS_ONE_PAWN);
    return SCALE_MINOR_PAWN;
  }
  const oneWing = sPawns != 0 && (!(sPawns & KINGSIDE) || !(sPawns & QUEENSIDE));
  if (phase == 4) {
    const wr = bb[ROOK];
    const br = bb[8 | ROOK];
    if (wr && br && !(wr & (wr - 1)) && !(br & (br - 1))) {
      // a rook and a pawn against a rook, Stash 37 eval_krpkr (`rookPawnDraw`). Feature: Draw_Evaluation.
      const wPawns = bb[(weak << 3) | PAWN];
      if (sPawnCount == 1 && !wPawns) {
        const held = rookPawnDraw(strong, wKing, bKing);
        if (held >= 0) {
          if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_ROOK_PAWN_DRAW);
          return held;
        }
      }
      // KRPPvKRP without passers and active defending king (Stockfish 15 Endgame<KRPPKRP>), and doubled-pawn
      // KRPPvKR with the defending king ahead of the pawns. Feature: Draw_Evaluation.
      if (sPawnCount == 2) {
        if (!wPawns) {
          if (krppkrDoubled(strong, wKing, bKing)) {
            if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_ROOK_PAWN_DRAW);
            return 96;
          }
        } else if ((wPawns & (wPawns - 1)) == 0) {
          const held = krppkrpScale(strong, wKing, bKing, passedAt(strong));
          if (held >= 0) {
            if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_ROOK_PAWN_DRAW);
            return held;
          }
        }
      }
      // one-wing rook endgame with small pawn lead and defending king near its pawns,
      // Stockfish 16836f39 and 67818ee9, Stash 37 eval_scale_endgame. Feature: Draw_Evaluation.
      if (oneWing) {
        if (sPawnCount <= <i32>popcnt(wPawns) + 1 && (KING_ATT[weak == 0 ? wKing : bKing] & wPawns) != 0) {
          if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_ROOK_ONE_WING);
          return 130;
        }
      }
    }
  }
  let scale = min(SCALE_BASE + SCALE_PER_PAWN * sPawnCount, 256);
  // single-queen endgame scaled by enemy minor count, Stockfish c7194bd9 and 69d3be42. Feature: Draw_Evaluation.
  const allQueens = bb[QUEEN] | bb[8 | QUEEN];
  if (allQueens && !(allQueens & (allQueens - 1))) {
    const oppMinors = bb[QUEEN] ? <i32>popcnt(bb[8 | KNIGHT] | bbish) : <i32>popcnt(bb[KNIGHT] | wb);
    if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_ONE_QUEEN);
    return min(scale, 148 + 12 * oppMinors);
  }
  // strong pawns on one wing only, Weiss b65b91e ScaleFactor. Feature: Draw_Evaluation.
  if (oneWing) scale = max(scale - 24, 32);
  if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, oneWing ? B_ONE_WING : B_BASE);
  return scale;
}

// ---------------------------------------------------------------- specialized endgame recognizers

/**
 * The scale out of 256 where `strong`'s minor and one pawn cannot beat a pawnless minor, or -1. Stockfish 11
 * Endgame<KBPKB> and Endgame<KBPKN>: with a bishop, a draw when the defending king stands on the pawn's path, on the
 * color the bishop does not cover or no further than the strong side's sixth rank. Stockfish 11 Endgame<KNPKB>: with
 * a knight against a bishop that attacks the pawn's path, the defending king's distance from the pawn, out of 64 there
 * and so times 4 here. Checked against the Syzygy tables over the Texel set's positions of these endings: the tables
 * call nearly every position either rule holds drawn. Lynx 1d3047b5's flat half, which the branch keeps for every
 * other position, is the form not taken for these.
 * Feature: Draw_Evaluation.
 */
@inline export function minorPawnDraw(strong: i32, wKing: i32, bKing: i32): i32 {
  const o = strong << 3;
  const pawn = <i32>ctz(bb[o | PAWN]);
  const king = strong == 0 ? bKing : wKing;
  const path = FORWARD[(strong << 6) + pawn];
  const bishop = bb[o | BISHOP];
  if (bishop) {
    const offColor = ((DARK >> <u64>king) & 1) != 0 != ((bishop & DARK) != 0);
    return ((path >> <u64>king) & 1) != 0 && (offColor || relRank(king, strong) <= 5) ? 0 : -1;
  }
  const theirs = bb[(o ^ 8) | BISHOP];
  if (theirs && bishopAttacks(<i32>ctz(theirs), bb[0] | bb[8]) & path) return 4 * distance(king, pawn);
  return -1;
}

/**
 * The scale out of 256 of `strong`'s rook and pawn against a rook, where the defending king stands in the pawn's
 * passed span, or -1: Stash 37 eval_krpkr. The Philidor defense, with the defending rook on the strong side's fifth or
 * sixth rank, and the back-rank defense of a pawn on the fifth or sixth, give 4; the defending king and rook on the
 * eighth, against a knight or rook pawn or a strong king short of the sixth rank, give 16; any other position in the
 * span gives SCALE_ROOK_SPAN, where Stash halves the score. Stockfish 11 Endgame<KRPKR>'s fuller rules, which also
 * score the wins of a pawn supported from behind, are the form not taken. Checked against the Syzygy tables over the
 * Texel set's positions: the tables call nearly every position in the span drawn.
 * Feature: Draw_Evaluation.
 */
@inline export function rookPawnDraw(strong: i32, wKing: i32, bKing: i32): i32 {
  const o = strong << 3;
  const pawn = <i32>ctz(bb[o | PAWN]);
  const king = strong == 0 ? bKing : wKing;
  const pf = pawn & 7;
  const pr = relRank(pawn, strong);
  const kr = relRank(king, strong);
  if (abs((king & 7) - pf) > 1 || kr <= pr) return -1;
  const skr = relRank(strong == 0 ? wKing : bKing, strong);
  const rr = relRank(<i32>ctz(bb[(o ^ 8) | ROOK]), strong);
  if ((kr == 5 || kr == 6) && ((rr == 4 && skr < 4 && pr < 4) || (rr == 0 && pr == 4))) return 4;
  if (kr >= 6 && ((rr == 5 && skr < 5 && pr < 5) || (rr <= 1 && pr == 5))) return 4;
  if (kr == 7 && rr == 7 && (pf <= 1 || pf >= 6 || skr + (side == strong ? 1 : 0) < 5)) return 16;
  return SCALE_ROOK_SPAN;
}

/**
 * Whether `strong` holds a drawn KPsK ending: two or more pawns confined to one rook file against a bare king ahead
 * of them on that rook file or its neighbor (Stockfish 15 Endgame<KPsK>, CPW "Draw Evaluation"). Stash 37 scale_kpsk's
 * bitbase probe of the frontmost pawn is not taken; exhaustive 4-man Syzygy gives zero false draws on this geometry.
 * Feature: Draw_Evaluation.
 */
export function kpskDraw(strong: i32, wKing: i32, bKing: i32): bool {
  const sO = strong << 3;
  const sPawns = bb[sO | PAWN];
  if (!sPawns || bb[(sO ^ 8) | PAWN] != 0) return false;
  const allA = (sPawns & ~FILE_A) == 0;
  const allH = (sPawns & ~FILE_H) == 0;
  if (!allA && !allH) return false;
  const wk = strong == 0 ? bKing : wKing;
  const wkF = wk & 7;
  if ((allA && wkF > 1) || (allH && wkF < 6)) return false;
  const front = strong == 0 ? 63 - <i32>clz(sPawns) : <i32>ctz(sPawns);
  return relRank(wk, strong) > relRank(front, strong);
}

/**
 * Whether `strong` holds a drawn KQvKR+P fortress: lone queen against rook and pawn(s) with the defending king on its
 * back two ranks, the attacking king at least on the defender's fourth, and the rook on the third defended by a pawn
 * adjacent to the defending king on files b to g (Stockfish 15 Endgame<KQKRPs>, CPW "Fortress"). Stockfish 15's
 * inclusion of rook files a and h is not taken (exhaustive 5-man Syzygy shows 25.8% false draws on a/h vs 0 on b..g),
 * and Stash 37 omits KQKRPs. Both halves scale to 0 in `cannotWin` so phase-6 middlegame score does not leak.
 * Features: Fortress, Draw_Evaluation.
 */
export function kqkrpFortress(strong: i32, wKing: i32, bKing: i32): bool {
  const sO = strong << 3;
  const wO = sO ^ 8;
  const sQueen = bb[sO | QUEEN];
  const wRook = bb[wO | ROOK];
  const wPawns = bb[wO | PAWN];
  if (!sQueen || !wRook || !wPawns) return false;
  if (bb[sO] != (sQueen | bb[sO | KING]) || bb[wO] != (wRook | wPawns | bb[wO | KING])) return false;
  const weak = strong ^ 1;
  const sKing = strong == 0 ? wKing : bKing;
  const wk = strong == 0 ? bKing : wKing;
  const wrSq = <i32>ctz(wRook);
  if (relRank(wk, weak) > 1 || relRank(sKing, weak) < 3 || relRank(wrSq, weak) != 2) return false;
  return (pawnAttacks(wRook, strong) & wPawns & ~(FILE_A | FILE_H) & KING_ATT[wk]) != 0;
}

/**
 * Scale out of 256 for a KRPKB rook-pawn fifth- or sixth-rank fortress (Stockfish 15 Endgame<KRPKB>, CPW "Fortress"),
 * or -1. Stash 37 endgame.c omits KRPKB, and scaling only the endgame half is not taken because phase-3 middlegame
 * weight leaves draw errors above 150 cp. Features: Fortress, Draw_Evaluation.
 */
export function krpkbScale(strong: i32, wKing: i32, bKing: i32): i32 {
  const sO = strong << 3;
  const wO = sO ^ 8;
  const sRook = bb[sO | ROOK];
  const sPawns = bb[sO | PAWN];
  const wBish = bb[wO | BISHOP];
  if (!sRook || !wBish || !sPawns || (sPawns & (sPawns - 1)) != 0) return -1;
  if (bb[sO] != (sRook | sPawns | bb[sO | KING]) || bb[wO] != (wBish | bb[wO | KING])) return -1;
  if ((sPawns & (FILE_A | FILE_H)) == 0) return -1;
  const spSq = <i32>ctz(sPawns);
  const wbSq = <i32>ctz(wBish);
  const pr = relRank(spSq, strong);
  const push = strong == 0 ? 8 : -8;
  const sKing = strong == 0 ? wKing : bKing;
  const wk = strong == 0 ? bKing : wKing;
  if (pr == 4 && ((DARK >> <u64>wbSq) & 1) == ((DARK >> <u64>spSq) & 1)) {
    const d = distance(spSq + 3 * push, wk);
    return d <= 2 && !(d == 0 && wk == sKing + 2 * push) ? 96 : 192;
  }
  if (
    pr == 5 &&
    distance(spSq + 2 * push, wk) <= 1 &&
    abs((wbSq & 7) - (spSq & 7)) >= 2 &&
    (bishopAttacks(wbSq, bb[0] | bb[8]) & (<u64>1 << <u64>(spSq + push))) != 0
  ) {
    return 32;
  }
  return -1;
}

/**
 * Whether `strong` faces an exact opposite-colored-bishop KBPPvKB blockade (Stockfish 15 Endgame<KBPPKB>,
 * CPW "Bishops of Opposite Colors"). Same-rank adjacent pawns check both orderings to preserve file-mirror symmetry;
 * Stockfish 15's single lsb/msb ordering and Stash 37's flat OCB scale without blockade detection are not taken.
 * Features: Fortress, Bishops_of_Opposite_Colors, Draw_Evaluation.
 */
export function kbppkbDraw(strong: i32, wKing: i32, bKing: i32): bool {
  const sO = strong << 3;
  const wO = sO ^ 8;
  const sBish = bb[sO | BISHOP];
  const wBish = bb[wO | BISHOP];
  const sPawns = bb[sO | PAWN];
  if (!sBish || !wBish || !sPawns || bb[wO | PAWN] != 0) return false;
  if (bb[sO] != (sBish | sPawns | bb[sO | KING]) || bb[wO] != (wBish | bb[wO | KING])) return false;
  if (((sBish & DARK) != 0) == ((wBish & DARK) != 0)) return false;
  if (popcnt(sPawns) != 2) return false;
  const wk = strong == 0 ? bKing : wKing;
  if (((DARK >> <u64>wk) & 1) == ((sBish & DARK) != 0 ? 1 : 0)) return false;
  const p1 = <i32>ctz(sPawns);
  const p2 = 63 - <i32>clz(sPawns);
  const df = abs((p1 & 7) - (p2 & 7));
  if (df > 1) return false;
  const r1 = relRank(p1, strong);
  const r2 = relRank(p2, strong);
  const push = strong == 0 ? 8 : -8;
  if (df == 0) {
    const front = r1 > r2 ? p1 : p2;
    const b1 = front + push;
    return (wk & 7) == (b1 & 7) && relRank(wk, strong) >= relRank(b1, strong);
  }
  const occ = bb[0] | bb[8];
  const wbSq = <i32>ctz(wBish);
  const wbAtt = bishopAttacks(wbSq, occ) | wBish;
  const dr = abs(r1 - r2);
  if (r1 != r2) {
    const front = r1 > r2 ? p1 : p2;
    const back = r1 > r2 ? p2 : p1;
    const b1 = front + push;
    const b2 = (front & ~7) | (back & 7);
    if (wk == b1 && ((wbAtt & (<u64>1 << <u64>b2)) != 0 || dr >= 2)) return true;
    return wk == b2 && (wbAtt & (<u64>1 << <u64>b1)) != 0;
  }
  // same rank: symmetric check so horizontal mirroring keeps identical output
  if (wk == p1 + push && (wbAtt & (<u64>1 << <u64>p2)) != 0) return true;
  return wk == p2 + push && (wbAtt & (<u64>1 << <u64>p1)) != 0;
}

/**
 * Scale out of 256 for KRPPvKRP when `strong` has no passed pawns and the defending king stands ahead of and within
 * one file of both strong pawns (Stockfish 15 Endgame<KRPPKRP>, CPW "Draw Evaluation"), or -1. Stash 37 relies only
 * on one-wing rook scaling (not taken: misses split-file c/e pawns and unadjacent defending kings).
 * Feature: Draw_Evaluation.
 */
export function krppkrpScale(strong: i32, wKing: i32, bKing: i32, strongPassed: u64): i32 {
  if (strongPassed != 0) return -1;
  const sPawns = bb[(strong << 3) | PAWN];
  const p1 = <i32>ctz(sPawns);
  const p2 = 63 - <i32>clz(sPawns);
  const maxR = max(relRank(p1, strong), relRank(p2, strong));
  const wk = strong == 0 ? bKing : wKing;
  const wkF = wk & 7;
  if (abs(wkF - (p1 & 7)) <= 1 && abs(wkF - (p2 & 7)) <= 1 && relRank(wk, strong) > maxR) {
    return 28 * maxR;
  }
  return -1;
}

/**
 * Whether a KRPPvKR ending has doubled same-file strong pawns with the defending king ahead of them within one file
 * (CPW "Draw Evaluation"; scaled to 96/256). Scaling non-doubled one-wing KRPPvKR positions is not taken (6-man
 * Syzygy calls 87% of those won); Stash 37 eval_scale_endgame leaves KRPPvKR unscaled. Feature: Draw_Evaluation.
 */
export function krppkrDoubled(strong: i32, wKing: i32, bKing: i32): bool {
  const sPawns = bb[(strong << 3) | PAWN];
  const p1 = <i32>ctz(sPawns);
  const p2 = 63 - <i32>clz(sPawns);
  if ((p1 & 7) != (p2 & 7)) return false;
  const maxR = max(relRank(p1, strong), relRank(p2, strong));
  const wk = strong == 0 ? bKing : wKing;
  return abs((wk & 7) - (p1 & 7)) <= 1 && relRank(wk, strong) > maxR;
}

/**
 * Specialized KNNvKP score in engine units for `strong` (Stockfish 15 Endgame<KNNKP>, Stash 37 eval_knnkp,
 * CPW "Draw Evaluation"): rewards pushing the defending king to the edge and blockading the weak pawn before it
 * crosses the Troitzky line. Leaving KNNvKP in generic tapered eval is not taken (87% of game positions are Syzygy
 * draws yet generic eval scores them above 150 cp). Feature: Draw_Evaluation.
 */
export function knnkpScore(weak: i32, wKing: i32, bKing: i32, wpSq: i32): i32 {
  const wk = weak == 0 ? wKing : bKing;
  return 400 + 32 * centerDistance(wk) - 60 * relRank(wpSq, weak);
}

/** the side with exactly a bishop and a knight against a bare king, or -1, on a board with no pawn, rook or queen */
export function kbnkStrong(): i32 {
  if (bb[8] == bb[8 | KING] && popcnt(bb[BISHOP]) == 1 && popcnt(bb[KNIGHT]) == 1) return 0;
  if (bb[0] == bb[KING] && popcnt(bb[8 | BISHOP]) == 1 && popcnt(bb[8 | KNIGHT]) == 1) return 1;
  return -1;
}

/**
 * The KBNK score in engine units for `strong`: the two pieces' material and the mop-up alone, with the corner of the
 * bishop's color (`cornerDistance`). Stockfish 11 Endgame<KBNK> and Stash 37 eval_kbnk also return a score of their
 * own; Stockfish's 64-entry table is the form not taken. Nor is the mop-up added to the tapered eval: the
 * piece-square and piece terms vary more over the bare king's squares than the mop-up, and can favor the wrong corner.
 * Features: KBNK_Endgame, Mop-up_Evaluation.
 */
export function kbnkScore(strong: i32, wKing: i32, bKing: i32): i32 {
  const weak = strong == 0 ? bKing : wKing;
  const dist = abs((wKing & 7) - (bKing & 7)) + abs((wKing >> 3) - (bKing >> 3));
  const dark = (bb[(strong << 3) | BISHOP] & DARK) != 0;
  return (
    MAT_EG[KNIGHT] +
    KB_BASE_EG[KNIGHT] +
    MAT_EG[BISHOP] +
    KB_BASE_EG[BISHOP] +
    MOPUP_EDGE * centerDistance(weak) +
    MOPUP_CLOSE * (14 - dist) +
    MOPUP_CORNER * (7 - cornerDistance(weak, dark))
  );
}

// ---------------------------------------------------------------- complexity and top-level eval

/** the eval's bound, below the search's mate range by more than the correction history can add */
const EVAL_MAX = 30000;

/**
 * The endgame half's adjustment by how likely the stronger side is to convert,
 * Xiphos 0.6 eval's initiative and Ethereal 12.75 evaluateComplexity. It never changes
 * which side is ahead. Feature: Initiative.
 */
function complexity(eg: i32, pawns: u64): i32 {
  const flanks = pawns & KINGSIDE && pawns & QUEENSIDE ? COMPLEXITY_FLANKS : 0;
  const pure = !(bb[0] ^ bb[KING] ^ bb[PAWN]) && !(bb[8] ^ bb[8 | KING] ^ bb[8 | PAWN]) ? COMPLEXITY_ENDGAME : 0;
  const c = COMPLEXITY_PAWNS * <i32>popcnt(pawns) + flanks + pure + COMPLEXITY_OFFSET;
  const v = max(c, -abs(eg));
  return eg > 0 ? v : eg < 0 ? -v : 0;
}

/**
 * The eval for the side to move. When `cached` is true, it resolves the board's
 * packed material and king-bucketed PSQT sum lazily from state.ts and lets the
 * king-pawn terms use their table; otherwise it recomputes from params.ts and
 * psq-tables.ts. Without pawns, rooks or queens, at most one minor each, or two knights
 * against at most one minor, is a draw (CPW "Draw Evaluation"). Against a bare king, the stronger side is paid for
 * driving it to the edge and bringing its own king close (KXK mop-up, CPW "Mop-up
 * Evaluation"). It is paid nothing when its bishops and rook pawns cannot win (`wrongBishop`). A bishop and a knight
 * against a bare king have a score of their own (`kbnkScore`).
 * Features: Draw_Evaluation, Mop-up_Evaluation, KBNK_Endgame, Wrong_Color_Bishop_and_Rook_Pawn, Tapered_Eval, Tempo.
 */
export function evalWith(cached: bool): i32 {
  return cached ? evalFast() : evalScratch();
}

function evalFast(): i32 {
  return evalBody(true);
}

function evalScratch(): i32 {
  return evalBody(false);
}

@inline function evalBody(cached: bool): i32 {
  const pawns = bb[PAWN] | bb[8 | PAWN];
  const rooks = bb[ROOK] | bb[8 | ROOK];
  const queens = bb[QUEEN] | bb[8 | QUEEN];
  const minors = bb[KNIGHT] | bb[BISHOP] | bb[8 | KNIGHT] | bb[8 | BISHOP];
  if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_DRAWN);
  if (!(rooks | queens)) {
    if (!pawns) {
      const wMinors = <i32>popcnt(bb[KNIGHT] | bb[BISHOP]);
      const bMinors = <i32>popcnt(bb[8 | KNIGHT] | bb[8 | BISHOP]);
      if (wMinors <= 1 && bMinors <= 1) return 0;
      // two knights against a bare king or one minor, CPW "Draw Evaluation"'s simple heuristics. Its other heuristics,
      // two bishops against a bishop and two minors against one without the bishop pair, are not taken: the scale above
      // already holds those endings near a draw
      if (wMinors == 2 && popcnt(bb[KNIGHT]) == 2 && bMinors <= 1) return 0;
      if (bMinors == 2 && popcnt(bb[8 | KNIGHT]) == 2 && wMinors <= 1) return 0;
      const strong = kbnkStrong();
      if (strong >= 0) {
        const sc = kbnkScore(strong, <i32>ctz(bb[KING]), <i32>ctz(bb[8 | KING]));
        if (isDefined(STATS)) {
          statSet(X_EVAL + E_MG, 0);
          statSet(X_EVAL + E_EG, 0);
          statSet(X_EVAL + E_SCALE, 0);
          statSet(X_EVAL + E_PHASE, 0);
          statSet(X_EVAL + E_BRANCH, B_KBNK);
          statSet(X_EVAL + E_MOP, strong == 0 ? sc : -sc);
          for (let i = 0; i < E_SUB_COUNT * 4; i++) statSet(X_EVAL + E_SUB_BASE + i, 0);
          statSet(X_EVAL + E_TEMPO_MG, 0);
          statSet(X_EVAL + E_TEMPO_EG, 0);
          statSet(X_EVAL + E_COMPLEXITY_EG, 0);
        }
        return side == strong ? sc : -sc;
      }
    } else if (!minors && !(pawns & (pawns - 1))) {
      // exact 24 KB KPK bitbase (kpk.ts): drawn KPK returns 0, won KPK returns a known-win progress score
      // (Stockfish 15 Endgame<KPK> and Stash 37 eval_kpk). Feature: KPK.
      const strong = bb[PAWN] != 0 ? 0 : 1;
      const wKing = <i32>ctz(bb[KING]);
      const bKing = <i32>ctz(bb[8 | KING]);
      const psq = <i32>ctz(pawns);
      if (!kpkWins(strong, wKing, bKing, psq, side)) return 0;
      const stop = strong == 0 ? psq + 8 : psq - 8;
      const sKing = strong == 0 ? wKing : bKing;
      const won = KPK_WIN + MAT_EG[PAWN] + relRank(psq, strong) * KPK_RANK + (7 - distance(sKing, stop)) * KPK_KING;
      if (isDefined(STATS)) {
        statSet(X_EVAL + E_MG, 0);
        statSet(X_EVAL + E_EG, 0);
        statSet(X_EVAL + E_SCALE, 0);
        statSet(X_EVAL + E_PHASE, 0);
        statSet(X_EVAL + E_BRANCH, B_KPK);
        statSet(X_EVAL + E_MOP, strong == 0 ? won : -won);
        for (let i = 0; i < E_SUB_COUNT * 4; i++) statSet(X_EVAL + E_SUB_BASE + i, 0);
        statSet(X_EVAL + E_TEMPO_MG, 0);
        statSet(X_EVAL + E_TEMPO_EG, 0);
        statSet(X_EVAL + E_COMPLEXITY_EG, 0);
      }
      return side == strong ? won : -won;
    } else if (
      !(pawns & (pawns - 1)) &&
      popcnt(minors) == 2 &&
      !bb[BISHOP] &&
      !bb[8 | BISHOP]
    ) {
      // KNNvKP (two knights against a lone pawn): Stockfish 15 Endgame<KNNKP> and Stash 37 eval_knnkp.
      // Feature: Draw_Evaluation.
      const wKnights = <i32>popcnt(bb[KNIGHT]);
      const strong = wKnights == 2 && bb[8 | PAWN] != 0 ? 0 : wKnights == 0 && bb[PAWN] != 0 ? 1 : -1;
      if (strong >= 0) {
        const wKing = <i32>ctz(bb[KING]);
        const bKing = <i32>ctz(bb[8 | KING]);
        const sc = knnkpScore(strong ^ 1, wKing, bKing, <i32>ctz(pawns));
        if (isDefined(STATS)) {
          statSet(X_EVAL + E_MG, 0);
          statSet(X_EVAL + E_EG, 0);
          statSet(X_EVAL + E_SCALE, 0);
          statSet(X_EVAL + E_PHASE, 0);
          statSet(X_EVAL + E_BRANCH, B_KNNKP);
          statSet(X_EVAL + E_MOP, strong == 0 ? sc : -sc);
          for (let i = 0; i < E_SUB_COUNT * 4; i++) statSet(X_EVAL + E_SUB_BASE + i, 0);
          statSet(X_EVAL + E_TEMPO_MG, 0);
          statSet(X_EVAL + E_TEMPO_EG, 0);
          statSet(X_EVAL + E_COMPLEXITY_EG, 0);
        }
        return side == strong ? sc : -sc;
      }
    }
  }

  let phase = <i32>popcnt(minors) + 2 * <i32>popcnt(rooks) + 4 * <i32>popcnt(queens);
  if (phase > PHASE_MAX) phase = PHASE_MAX;
  const wKing = <i32>ctz(bb[KING]);
  const bKing = <i32>ctz(bb[8 | KING]);
  const m = cached ? mat : scratchMat();
  const psq = cached ? resolvePsq(wKing, bKing) : scratchPsq();
  const kp = cached ? kingPawn(wKing, bKing) : kingPawnScratch(wKing, bKing);
  const pnp = cached ? pnpEval(pawns) : pnpScratch(pawns);
  const ppr = cached ? ppRelEval(minors | rooks | queens) : ppRelScratch();
  const pt = cached ? pieceTerms(wKing, bKing, pawns, phase) : pieceTermsScratch(wKing, bKing, pawns, phase);
  const s = psq + kp + pnp + ppr + pt + (side == 0 ? S(TEMPO_MG, TEMPO_EG) : -S(TEMPO_MG, TEMPO_EG));
  let v = mgOf64(m) + mgOf(s) + kingSafetyMg;
  if (isDefined(STATS)) {
    statSet(X_EVAL + E_MG, v);
    statSet(X_EVAL + E_EG, 0);
    statSet(X_EVAL + E_SCALE, 256);
    statSet(X_EVAL + E_PHASE, phase);
    statSet(X_EVAL + E_BRANCH, B_FULL_PHASE);
    statSet(X_EVAL + E_MOP, 0);
    recordPsqParts(wKing, bKing);
    statSet(X_EVAL + E_TEMPO_MG, side == 0 ? TEMPO_MG : -TEMPO_MG);
    statSet(X_EVAL + E_TEMPO_EG, side == 0 ? TEMPO_EG : -TEMPO_EG);
    statSet(X_EVAL + E_COMPLEXITY_EG, 0);
  }
  // at the full phase the endgame half weighs nothing
  if (phase < PHASE_MAX) {
    const egRaw = egOf64(m) + egOf(s) + kingSafetyEg;
    let eg = egRaw + complexity(egRaw, pawns);
    let scale = cannotWin(v, eg, wKing, bKing, phase);
    const whole = scale >= 0;
    if (!whole) scale = endgameScale(eg, wKing, bKing, phase);
    if (isDefined(STATS)) {
      statSet(X_EVAL + E_EG, eg);
      statSet(X_EVAL + E_SCALE, scale);
      statSet(X_EVAL + E_COMPLEXITY_EG, eg - egRaw);
    }
    const egScaled = eg * scale;
    eg = (egScaled + ((egScaled >> 31) & 255)) >> 8;
    if (whole) {
      const vScaled = v * scale;
      v = (vScaled + ((vScaled >> 31) & 255)) >> 8;
    }
    v = (v * phase + eg * (PHASE_MAX - phase)) / PHASE_MAX;
  }

  // KXK: one side has its king alone, the other at least one piece
  const wAlone = bb[0] == bb[KING];
  const bAlone = bb[8] == bb[8 | KING];
  if (wAlone != bAlone) {
    const weak = wAlone ? wKing : bKing;
    const o = wAlone ? 8 : 0;
    const strongPieces = bb[o] & ~bb[o | PAWN] & ~bb[o | KING];
    if (strongPieces && !wrongBishop(o >> 3, wKing, bKing)) {
      const dist = abs((wKing & 7) - (bKing & 7)) + abs((wKing >> 3) - (bKing >> 3));
      const mop = MOPUP_EDGE * centerDistance(weak) + MOPUP_CLOSE * (14 - dist);
      v += wAlone ? -mop : mop;
      if (isDefined(STATS)) statSet(X_EVAL + E_MOP, wAlone ? -mop : mop);
    }
  }
  // Ratchet's own guard: king safety's square is unbounded, and the TT and mate scores need the eval well inside i16
  v = max(min(v, EVAL_MAX), -EVAL_MAX);
  return side == 0 ? v : -v;
}

// ---------------------------------------------------------------- evaluation cache

/**
 * By low bits of the position's hash: word 0 holds its high 47 bits, bit 16 as pair-accumulator validity, and its
 * eval in the low 16 (0 when empty, Ethereal 12.75 EvalEntry); word 1 co-stores both packed pnp (low 32) and
 * pp-rel (high 32) accumulators so hits keep both lazy stacks warm. Feature: Evaluation_Hash_Table.
 */
const EVAL_CACHE_SIZE = 1 << 14;
const evalCache = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * EVAL_CACHE_SIZE * 2, 64));

export function clearEvalCache(): void {
  for (let i = 0; i < EVAL_CACHE_SIZE; i++) evalCache[i << 1] = 0;
}

/**
 * The eval for the search, from the cache where it can, Ethereal 12.75
 * getCachedEvaluation and storeCachedEvaluation. Feature: Evaluation_Hash_Table.
 */
export function evalCached(): i32 {
  const slot = (<i32>hash & (EVAL_CACHE_SIZE - 1)) << 1;
  const entry = evalCache[slot];
  if ((entry ^ hash) >> 17 == 0 && entry != 0) {
    if (entry & 0x10000) {
      const w1 = evalCache[slot + 1];
      pnpRestoreVal(<i32>w1);
      ppRelRestoreVal(<i32>(w1 >> 32));
    }
    return <i32><i16>entry;
  }
  const v = evalFast();
  const both = pnpIsValid() && ppRelIsValid();
  evalCache[slot] = (hash & ~<u64>0x1ffff) | (both ? <u64>0x10000 : 0) | <u64><u16>v;
  evalCache[slot + 1] = both ? ((<u64>pnpCurrentVal()) & 0xffffffff) | ((<u64>ppRelCurrentVal()) << 32) : 0;
  return v;
}

/** the eval recomputed from params.ts, for the host, the tuner and the gates */
export function evaluateScratch(): i32 {
  return evalScratch();
}
