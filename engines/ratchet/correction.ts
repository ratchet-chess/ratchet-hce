/**
 * Static-eval correction history, Stash 302136d add_correction_history (pawns),
 * dcc25ed correction_hist_update (non-pawn pieces), ba73642 board_minor_key (minor
 * pieces) and ea9fd72 board_major_key (major pieces): five tables, by
 * the pawn key, each color's non-pawn key, the minor key and the major key, each
 * per side to move. Each entry tracks how far the search's score fell from the
 * static eval in 1/256 of the engine's unit, updated by decoupled Ridge-LMS with
 * separate slow and fast timescales and slow-table residual clipping.
 * The search adds the weighted entries of all six tables to the raw eval; the TT keeps the raw one, so
 * a probe corrects it again with the tables as they stand.
 *
 * A sixth table is by the last two moves (Clockwork e774be4 get_cont_corr_slot): the continuation
 * row of the move two plies back, then the piece and square of the last move.
 * A null move or the root's edge on either ply leaves it out.
 *
 * The tables last between moves of a game and are emptied by newGame; a fresh
 * go() empties them too, so a node signature starts clean. Feature: Static_Evaluation_Correction_History.
 */
import {
  CORR_CONT,
  CORR_GAMMA_CONT,
  CORR_GAMMA_PAWN,
  CORR_GAMMA_PIECE,
  CORR_HUBER,
  CORR_MAX,
  CORR_STEP_CONT,
  CORR_STEP_PAWN,
  CORR_STEP_PIECE,
  CORR_W_CONT,
  CORR_W_MAJOR,
  CORR_W_MINOR,
  CORR_W_NONPAWN_THEM,
  CORR_W_NONPAWN_US,
  CORR_W_PAWN,
} from "./params";
import { majorKey, minorKey, nonPawnKey, pawnKey } from "./state";

const SIZE = 16384;
const GRAIN = 256;
const WEIGHT_SCALE = 256;
/** concave depth step base: min(28, round(9 * sqrt(depth))) for depth 0..10 */
const SQRT_W: StaticArray<i32> = [0, 9, 13, 16, 18, 20, 22, 24, 25, 27, 28];

/**
 * (table * 2 + side to move) * SIZE + the key's low bits; table 0 by pawns, 1
 * and 2 by White's and Black's non-pawn pieces, 3 by minor and 4 by major pieces
 */
const corr = changetype<StaticArray<i16>>(memory.data(sizeof<i16>() * 5 * 2 * SIZE));

/** by the last two moves: a continuation row (piece and square, times 1024) plus the last move's piece and square */
const contCorr = changetype<StaticArray<i16>>(memory.data(sizeof<i16>() * 1024 * 1024));

export function clearCorrection(): void {
  for (let i = 0; i < 5 * 2 * SIZE; i++) corr[i] = 0;
  if (CORR_CONT != 0) for (let i = 0; i < 1024 * 1024; i++) contCorr[i] = 0;
}

/**
 * the sixth table's entry for a node, or -1 for none: `cm` and `fm` are the continuation rows of the moves one ply and
 * two plies back, -1 where there is no such move
 */
@inline export function contSlot(cm: i32, fm: i32): i32 {
  return CORR_CONT != 0 && (fm | cm) >= 0 ? fm + (cm >> 10) : -1;
}

@inline function slot(table: i32, stm: i32, key: u64): i32 {
  return (table * 2 + stm) * SIZE + (<i32>key & (SIZE - 1));
}

/**
 * The weighted sum of the six correction tables for the side to move, in the
 * engine's unit (Weiss 2a3f84c GetCorrectionHistory; unweighted Stash dcc25ed
 * sum not taken). Feature: Static_Evaluation_Correction_History.
 */
@inline export function correction(stm: i32, cont: i32): i32 {
  const sum =
    (cont >= 0 ? CORR_W_CONT * <i32>contCorr[cont] : 0) +
    CORR_W_PAWN * <i32>corr[slot(0, stm, pawnKey)] +
    (stm ? CORR_W_NONPAWN_THEM : CORR_W_NONPAWN_US) * <i32>corr[slot(1, stm, nonPawnKey[0])] +
    (stm ? CORR_W_NONPAWN_US : CORR_W_NONPAWN_THEM) * <i32>corr[slot(2, stm, nonPawnKey[1])] +
    CORR_W_MINOR * <i32>corr[slot(3, stm, minorKey)] +
    CORR_W_MAJOR * <i32>corr[slot(4, stm, majorKey)];
  return (sum + ((sum >> 31) & (GRAIN * WEIGHT_SCALE - 1))) >> 16;
}

/**
 * Stats-only read of the six correction tables at the current node, writing weighted absolute sum, cold slow-table
 * count, evalDiff/rawDiff, and per-table contributions into a K_NODE_CORR record. Compiled away outside STATS.
 */
export function fillCorrRecord(
  at: i32,
  entryAt: i32,
  stm: i32,
  cont: i32,
  diffSrc: i32,
  evalDiff: i32,
  rawDiff: i32,
): void {
  if (isDefined(STATS)) {
    const c0 = cont >= 0 ? <i32>contCorr[cont] : 0;
    const c1 = <i32>corr[slot(0, stm, pawnKey)];
    const c2 = <i32>corr[slot(1, stm, nonPawnKey[0])];
    const c3 = <i32>corr[slot(2, stm, nonPawnKey[1])];
    const c4 = <i32>corr[slot(3, stm, minorKey)];
    const c5 = <i32>corr[slot(4, stm, majorKey)];
    let coldSlow = 0;
    if (c1 == 0) coldSlow++;
    if (c2 == 0) coldSlow++;
    if (c3 == 0) coldSlow++;
    if (c4 == 0) coldSlow++;
    if (c5 == 0) coldSlow++;
    const contWarm = cont >= 0 && c0 != 0 ? 1 : 0;
    const hasCont = cont >= 0 ? 1 : 0;
    const p0 = CORR_W_CONT * c0;
    const p1 = CORR_W_PAWN * c1;
    const p2 = (stm ? CORR_W_NONPAWN_THEM : CORR_W_NONPAWN_US) * c2;
    const p3 = (stm ? CORR_W_NONPAWN_US : CORR_W_NONPAWN_THEM) * c3;
    const p4 = CORR_W_MINOR * c4;
    const p5 = CORR_W_MAJOR * c5;
    const absSum = (abs(p0) + abs(p1) + abs(p2) + abs(p3) + abs(p4) + abs(p5)) >> 16;
    const fastAbs = abs(p0) >> 16;
    const pNp = p2 + p3;
    statWord(at, 1, entryAt);
    statWord(at, 2, absSum);
    statWord(at, 3, fastAbs);
    statWord(at, 4, coldSlow | (contWarm << 3) | (hasCont << 4) | (diffSrc << 5));
    statWord(at, 5, evalDiff);
    statWord(at, 6, rawDiff);
    statWord(at, 7, (p1 + ((p1 >> 31) & 65535)) >> 16);
    statWord(at, 8, (pNp + ((pNp >> 31) & 65535)) >> 16);
    statWord(at, 9, (p4 + ((p4 >> 31) & 65535)) >> 16);
    statWord(at, 10, (p5 + ((p5 >> 31) & 65535)) >> 16);
    statWord(at, 11, (p0 + ((p0 >> 31) & 65535)) >> 16);
  }
}

/**
 * Decoupled Ridge-LMS update on one entry within CORR_MAX (Ratchet's own form; coupled EMA of Stash dcc25ed
 * correction_hist_update not taken): decays by gamma / 256 and adds diff * step (since GRAIN == WEIGHT_SCALE).
 * Feature: Static_Evaluation_Correction_History.
 */
@inline function update(table: StaticArray<i16>, i: i32, gamma: i32, step: i32, diff: i32): void {
  const old = <i32>table[i];
  const lim = min(32767, CORR_MAX * GRAIN);
  const prod = old * gamma;
  const v = old - ((prod + ((prod >> 31) & (WEIGHT_SCALE - 1))) >> 8) + diff * step;
  table[i] = <i16>max(-lim, min(lim, v));
}

/**
 * Updates the side to move's entries by decoupled Ridge-LMS with concave sqrt(depth) step weights and separate
 * slow/fast timescales (Ratchet's own form; coupled EMA of Stash 302136d add_correction_history and Lynx ae1c2768
 * UpdateCorrectionHistory not taken). Slow tables clip diff to ±CORR_HUBER; cont takes raw diff.
 * Feature: Static_Evaluation_Correction_History.
 */
export function updateCorrection(stm: i32, depth: i32, diff: i32, cont: i32): void {
  const bw = SQRT_W[min(10, depth)];
  const slowDiff = max(-CORR_HUBER, min(CORR_HUBER, diff));
  const wPawn = max(1, (bw * CORR_STEP_PAWN + 8) >> 4);
  const wPiece = max(1, (bw * CORR_STEP_PIECE + 8) >> 4);
  update(corr, slot(0, stm, pawnKey), CORR_GAMMA_PAWN, wPawn, slowDiff);
  update(corr, slot(1, stm, nonPawnKey[0]), CORR_GAMMA_PIECE, wPiece, slowDiff);
  update(corr, slot(2, stm, nonPawnKey[1]), CORR_GAMMA_PIECE, wPiece, slowDiff);
  update(corr, slot(3, stm, minorKey), CORR_GAMMA_PIECE, wPiece, slowDiff);
  update(corr, slot(4, stm, majorKey), CORR_GAMMA_PIECE, wPiece, slowDiff);
  if (cont >= 0) {
    const wCont = max(1, (bw * CORR_STEP_CONT + 8) >> 4);
    update(contCorr, cont, CORR_GAMMA_CONT, wCont, diff);
  }
}
