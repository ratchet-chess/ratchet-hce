/**
 * The search's make and unmake: the core's, with lazy per-king-perspective packed PSQT
 * sums (Lynx 251e2b12 Position.cs IsIncrementalEval) over direct-indexed queen-state
 * king tables and the correction keys kept beside them. A king move or a queen-presence
 * transition invalidates only the affected perspective(s), refreshed lazily on eval
 * cache miss; unmake restores what was saved at the ply. Rejected: deferred move-log
 * replay (slower for scalar sums) and on-demand bitboard scans on every eval (Caissa 1.2
 * Evaluate.cpp).
 * Feature: Piece-Square_Tables.
 */
import {
  BISHOP,
  FLAG_CASTLE,
  FLAG_EP,
  KING,
  KNIGHT,
  MAX_PLY,
  PAWN,
  QUEEN,
  ROOK,
  moveFrom,
  movePromo,
  moveTo,
} from "../../core/constants";
import { bb, board, make, makeNull, ply, unmake, unmakeNull } from "../../core/position";
import { Z_PIECE } from "../../core/zobrist";
import {
  KB_B,
  KB_W,
  MAT_SIGNED,
  STATE_B,
  STATE_W,
  bQState,
  refreshPsqB,
  refreshPsqW,
  scratchMat,
  wQState,
} from "./psq";
import { KB_QSTATES } from "./psq-tables";

/** signed packed material, White's view */
let mat: i32 = 0;
/** White's and pre-negated Black's king-perspective sums (including king PSQT); wBase/bBase < 0 marks dirty */
let psqW: i32 = 0;
let psqB: i32 = 0;
let wBase: i32 = -1;
let bBase: i32 = -1;

const PSQ_WORDS = 5;
const psqStack = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * PSQ_WORDS * (MAX_PLY + 1)));

/**
 * The pawns of both colors, hashed with the core's piece keys (Stockfish 15
 * Position::set_state pawnKey). Feature: Static_Evaluation_Correction_History.
 */
export let pawnKey: u64 = 0;
/**
 * By color, that color's knights, bishops, rooks and queens (Stash dcc25ed
 * nonpawn_key; Stockfish 7cdd5e89 Position::set_state nonPawnKey also hashes
 * the king). Feature: Static_Evaluation_Correction_History.
 */
export const nonPawnKey = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
/**
 * Both colors' knights and bishops, and both kings (Stash ba73642 minor_key,
 * the kings added where it reads the key).
 * Feature: Static_Evaluation_Correction_History.
 */
export let minorKey: u64 = 0;
/**
 * Both colors' rooks and queens, and both kings (Stash ea9fd72 major_key,
 * likewise). Feature: Static_Evaluation_Correction_History.
 */
export let majorKey: u64 = 0;
/** the pawn key, the two non-pawn keys, the minor and the major key, saved per ply */
const KEYS = 5;
const keyStack = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * (KEYS * (MAX_PLY + 1))));

/** piece-type bits: knights, bishops and kings; rooks, queens and kings */
const MINOR_TYPES = (1 << KNIGHT) | (1 << BISHOP) | (1 << KING);
const MAJOR_TYPES = (1 << ROOK) | (1 << QUEEN) | (1 << KING);

/** returns the packed material + queen-state king-bucketed PSQT sum, refreshing any dirty perspective */
export function resolvePsq(wKing: i32, bKing: i32): i32 {
  if (wBase < 0) {
    wBase = STATE_W[wKing] + (wQState() << 16);
    psqW = refreshPsqW(wBase);
  }
  if (bBase < 0) {
    bBase = STATE_B[bKing] + (bQState() << 16);
    psqB = refreshPsqB(bBase);
  }
  return mat + psqW + psqB;
}

/** sets the accumulators and the keys from the board, at a search's root */
export function refresh(): void {
  mat = scratchMat();
  wBase = STATE_W[<i32>ctz(bb[KING])] + (wQState() << 16);
  psqW = refreshPsqW(wBase);
  bBase = STATE_B[<i32>ctz(bb[8 | KING])] + (bQState() << 16);
  psqB = refreshPsqB(bBase);
  pawnKey = scratchPawnKey();
  nonPawnKey[0] = scratchNonPawnKey(0);
  nonPawnKey[1] = scratchNonPawnKey(1);
  minorKey = scratchTypesKey(MINOR_TYPES);
  majorKey = scratchTypesKey(MAJOR_TYPES);
}

/** sets the pawn key to one saved from this position, for the eval bench */
export function setPawnKey(key: u64): void {
  pawnKey = key;
}

/** loads a precomputed packed PSQ sum with clean perspectives, for the eval bench */
export function setBenchPsq(packed: i32): void {
  mat = packed;
  psqW = 0;
  psqB = 0;
  wBase = 0;
  bBase = 0;
}

/** the minor key, from the board */
export function scratchMinorKey(): u64 {
  return scratchTypesKey(MINOR_TYPES);
}

/** the major key, from the board */
export function scratchMajorKey(): u64 {
  return scratchTypesKey(MAJOR_TYPES);
}

/** both colors' pieces of the types set in `types`, hashed */
function scratchTypesKey(types: i32): u64 {
  let k: u64 = 0;
  for (let s = 0; s < 64; s++) {
    const p = <i32>board[s];
    if (p && (types >> (p & 7)) & 1) k ^= Z_PIECE[(p << 6) + s];
  }
  return k;
}

/** the pawn key, from the board */
export function scratchPawnKey(): u64 {
  let k: u64 = 0;
  for (let s = 0; s < 64; s++) {
    const p = <i32>board[s];
    if ((p & 7) == PAWN) k ^= Z_PIECE[(p << 6) + s];
  }
  return k;
}

/** a color's non-pawn key, from the board */
export function scratchNonPawnKey(color: i32): u64 {
  let k: u64 = 0;
  for (let s = 0; s < 64; s++) {
    const p = <i32>board[s];
    const t = p & 7;
    if (t != 0 && t != PAWN && t != KING && p >> 3 == color) k ^= Z_PIECE[(p << 6) + s];
  }
  return k;
}

/** applies Zobrist delta `z` for piece `p` to each key that holds it */
@inline function xorKey(p: i32, z: u64): void {
  const t = p & 7;
  if (t == PAWN) pawnKey ^= z;
  else if (t != KING) nonPawnKey[p >> 3] ^= z;
  if ((MINOR_TYPES >> t) & 1) minorKey ^= z;
  if ((MAJOR_TYPES >> t) & 1) majorKey ^= z;
}

/** adds or removes piece `p` on square `s` in each key that holds it */
@inline function toggleKey(p: i32, s: i32): void {
  xorKey(p, Z_PIECE[(p << 6) + s]);
}

@inline function saveState(): void {
  const pi = ply * PSQ_WORDS;
  psqStack[pi] = mat;
  psqStack[pi + 1] = psqW;
  psqStack[pi + 2] = psqB;
  psqStack[pi + 3] = wBase;
  psqStack[pi + 4] = bBase;
  const ki = ply * KEYS;
  keyStack[ki] = pawnKey;
  keyStack[ki + 1] = nonPawnKey[0];
  keyStack[ki + 2] = nonPawnKey[1];
  keyStack[ki + 3] = minorKey;
  keyStack[ki + 4] = majorKey;
}

@inline function restoreState(): void {
  const pi = ply * PSQ_WORDS;
  mat = psqStack[pi];
  psqW = psqStack[pi + 1];
  psqB = psqStack[pi + 2];
  wBase = psqStack[pi + 3];
  bBase = psqStack[pi + 4];
  const ki = ply * KEYS;
  pawnKey = keyStack[ki];
  nonPawnKey[0] = keyStack[ki + 1];
  nonPawnKey[1] = keyStack[ki + 2];
  minorKey = keyStack[ki + 3];
  majorKey = keyStack[ki + 4];
}

/** invalidates perspective(s) whose queen-presence state changes when `color` gains or loses its only queen */
@inline function invalidateQueen(color: i32): void {
  if (KB_QSTATES == 4) {
    wBase = -1;
    bBase = -1;
  } else if (color == 0) {
    bBase = -1;
  } else {
    wBase = -1;
  }
}

export function doMove(m: i32): void {
  saveState();
  const from = moveFrom(m);
  const to = moveTo(m);
  const piece = <i32>board[from];
  const kbW = KB_W;
  const kbB = KB_B;

  if (m & FLAG_CASTLE) {
    // the core's castling (core/position.ts make): the rook from the corner to the square the king crossed
    const rf = to > from ? from + 3 : from - 4;
    const rt = to > from ? from + 1 : from - 1;
    const rook = <i32>board[rf];
    const pBase = piece << 6;
    const rBase = rook << 6;
    if ((piece & 8) == 0) {
      wBase = -1;
      if (bBase >= 0) psqB += kbB[bBase + rBase + rt] - kbB[bBase + rBase + rf];
    } else {
      bBase = -1;
      if (wBase >= 0) psqW += kbW[wBase + rBase + rt] - kbW[wBase + rBase + rf];
    }
    xorKey(piece, Z_PIECE[pBase + from] ^ Z_PIECE[pBase + to]);
    xorKey(rook, Z_PIECE[rBase + rf] ^ Z_PIECE[rBase + rt]);
    make(m);
    return;
  }

  const captured = <i32>board[to];
  if ((piece & 7) == KING) {
    const pBase = piece << 6;
    if ((piece & 8) == 0) {
      wBase = -1;
      if (captured) {
        if (KB_QSTATES == 4 && (captured & 7) == QUEEN && bb[captured] == (<u64>1) << <u64>to) bBase = -1;
        else if (bBase >= 0) psqB -= kbB[bBase + (captured << 6) + to];
      }
    } else {
      bBase = -1;
      if (captured) {
        if (KB_QSTATES == 4 && (captured & 7) == QUEEN && bb[captured] == (<u64>1) << <u64>to) wBase = -1;
        else if (wBase >= 0) psqW -= kbW[wBase + (captured << 6) + to];
      }
    }
    if (captured) {
      mat -= MAT_SIGNED[captured];
      toggleKey(captured, to);
    }
    xorKey(piece, Z_PIECE[pBase + from] ^ Z_PIECE[pBase + to]);
    make(m);
    return;
  }

  const promo = movePromo(m);
  if (promo) {
    const arrives = (piece & 8) | promo;
    if (promo == QUEEN && bb[arrives] == 0) invalidateQueen(piece >> 3);
    const pFrom = (piece << 6) + from;
    const pTo = (arrives << 6) + to;
    mat += MAT_SIGNED[arrives] - MAT_SIGNED[piece];
    if (wBase >= 0) psqW += kbW[wBase + pTo] - kbW[wBase + pFrom];
    if (bBase >= 0) psqB += kbB[bBase + pTo] - kbB[bBase + pFrom];
    toggleKey(piece, from);
    toggleKey(arrives, to);
  } else {
    const pBase = piece << 6;
    const pFrom = pBase + from;
    const pTo = pBase + to;
    if ((wBase | bBase) >= 0) {
      psqW += kbW[wBase + pTo] - kbW[wBase + pFrom];
      psqB += kbB[bBase + pTo] - kbB[bBase + pFrom];
    } else {
      if (wBase >= 0) psqW += kbW[wBase + pTo] - kbW[wBase + pFrom];
      if (bBase >= 0) psqB += kbB[bBase + pTo] - kbB[bBase + pFrom];
    }
    xorKey(piece, Z_PIECE[pFrom] ^ Z_PIECE[pTo]);
  }
  if (captured) {
    if ((captured & 7) == QUEEN && bb[captured] == (<u64>1) << <u64>to) invalidateQueen(captured >> 3);
    const cAt = (captured << 6) + to;
    mat -= MAT_SIGNED[captured];
    if (wBase >= 0) psqW -= kbW[wBase + cAt];
    if (bBase >= 0) psqB -= kbB[bBase + cAt];
    toggleKey(captured, to);
  }
  if (m & FLAG_EP) {
    const cs = to ^ 8;
    const victim = <i32>board[cs];
    const vAt = (victim << 6) + cs;
    mat -= MAT_SIGNED[victim];
    if (wBase >= 0) psqW -= kbW[wBase + vAt];
    if (bBase >= 0) psqB -= kbB[bBase + vAt];
    toggleKey(victim, cs);
  }
  make(m);
}

export function undoMove(m: i32): void {
  unmake(m);
  restoreState();
}

/** a null move changes no piece, so the accumulators and the keys stand */
export function doNull(): void {
  makeNull();
}

export function undoNull(): void {
  unmakeNull();
}
