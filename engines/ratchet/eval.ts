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
import { DARK, FILE_H, distance, initGeometry, relRank } from "./geometry";
import { initKpk, kpkWins } from "./kpk";
import { FORWARD, initPawns, kingPawn, kingPawnScratch, passedAt } from "./pawns";
import { initPieces, kingSafetyEg, kingSafetyMg, pieceTerms, pieceTermsScratch } from "./pieces";
import { initPsq, recordPsqParts, scratchPsq } from "./psq";
import { resolvePsq } from "./state";
import { S, egOf, mgOf } from "./score";
import {
  B_BASE,
  B_DRAWN,
  B_FULL_PHASE,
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

/** fills the eval's tables from params.ts */
export function initEval(): void {
  initGeometry();
  initKpk();
  initPawns();
  initPieces();
  initPsq();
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
  }
  // its material is at most phase 2, which spares most positions the test
  if (phase <= 2 && wrongBishop(strong, wKing, bKing)) {
    if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_WRONG_BISHOP);
    return 0;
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
      if (sPawnCount == 1 && !bb[(weak << 3) | PAWN]) {
        const held = rookPawnDraw(strong, wKing, bKing);
        if (held >= 0) {
          if (isDefined(STATS)) statSet(X_EVAL + E_BRANCH, B_ROOK_PAWN_DRAW);
          return held;
        }
      }
      // one-wing rook endgame with small pawn lead and defending king near its pawns,
      // Stockfish 16836f39 and 67818ee9, Stash 37 eval_scale_endgame. Feature: Draw_Evaluation.
      if (oneWing) {
        const wPawns = bb[(weak << 3) | PAWN];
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
 * Evaluation"). With a bishop and a knight it is also paid for a corner of the bishop's color, where the mate is
 * (`cornerDistance`); Stockfish 11 Endgame<KBNK>'s 64-entry table is the form not taken. It is paid nothing when its
 * bishops and rook pawns cannot win (`wrongBishop`).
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
    }
  }

  let phase = <i32>popcnt(minors) + 2 * <i32>popcnt(rooks) + 4 * <i32>popcnt(queens);
  if (phase > PHASE_MAX) phase = PHASE_MAX;
  const wKing = <i32>ctz(bb[KING]);
  const bKing = <i32>ctz(bb[8 | KING]);
  const psq = cached ? resolvePsq(wKing, bKing) : scratchPsq();
  const kp = cached ? kingPawn(wKing, bKing) : kingPawnScratch(wKing, bKing);
  const pt = cached ? pieceTerms(wKing, bKing, pawns, phase) : pieceTermsScratch(wKing, bKing, pawns, phase);
  const s = psq + kp + pt + (side == 0 ? S(TEMPO_MG, TEMPO_EG) : -S(TEMPO_MG, TEMPO_EG));
  let v = mgOf(s) + kingSafetyMg;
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
    let eg = egOf(s) + kingSafetyEg;
    eg += complexity(eg, pawns);
    let scale = cannotWin(v, eg, wKing, bKing, phase);
    const whole = scale >= 0;
    if (!whole) scale = endgameScale(eg, wKing, bKing, phase);
    if (isDefined(STATS)) {
      statSet(X_EVAL + E_EG, eg);
      statSet(X_EVAL + E_SCALE, scale);
      statSet(X_EVAL + E_COMPLEXITY_EG, eg - (egOf(s) + kingSafetyEg));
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
      let mop = MOPUP_EDGE * centerDistance(weak) + MOPUP_CLOSE * (14 - dist);
      const bishops = bb[o | BISHOP];
      if (!pawns && popcnt(strongPieces) == 2 && popcnt(bishops) == 1 && bb[o | KNIGHT] != 0) {
        mop += MOPUP_CORNER * (7 - cornerDistance(weak, (bishops & DARK) != 0));
      }
      v += wAlone ? -mop : mop;
      if (isDefined(STATS)) statSet(X_EVAL + E_MOP, wAlone ? -mop : mop);
    }
  }
  // Ratchet's own guard: king safety's square is unbounded, and the TT and mate scores need the eval well inside i16
  v = max(min(v, EVAL_MAX), -EVAL_MAX);
  return side == 0 ? v : -v;
}

/**
 * By low bits of the position's hash: its high 48 bits and its eval in the low
 * 16, Ethereal 12.75 EvalEntry; 0 when empty. Feature: Evaluation_Hash_Table.
 */
const EVAL_CACHE_SIZE = 1 << 14;
const evalCache = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * EVAL_CACHE_SIZE));

export function clearEvalCache(): void {
  for (let i = 0; i < EVAL_CACHE_SIZE; i++) evalCache[i] = 0;
}

/**
 * The eval for the search, from the cache where it can, Ethereal 12.75
 * getCachedEvaluation and storeCachedEvaluation. Feature: Evaluation_Hash_Table.
 */
export function evalCached(): i32 {
  const i = <i32>hash & (EVAL_CACHE_SIZE - 1);
  const entry = evalCache[i];
  if ((entry ^ hash) >> 16 == 0 && entry != 0) return <i32><i16>entry;
  const v = evalFast();
  evalCache[i] = (hash & ~<u64>0xffff) | <u64><u16>v;
  return v;
}

/** the eval recomputed from params.ts, for the host, the tuner and the gates */
export function evaluateScratch(): i32 {
  return evalScratch();
}
