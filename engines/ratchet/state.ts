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
  PNP_KIND_CASTLE,
  PNP_KIND_EP,
  PNP_KIND_PROMO,
  pnpOnMove,
  pnpOnNull,
  refreshPnp,
} from "./pnp";
import { ppRelOnMove, ppRelOnNull, refreshPpRel } from "./pprel";
import {
  KB_B,
  KB_W,
  MAT_SIGNED_EG,
  MAT_SIGNED_MG,
  STATE_B,
  STATE_W,
  bQState,
  refreshPsqB,
  refreshPsqW,
  scratchMatEg,
  scratchMatMg,
  wQState,
} from "./psq";
import { KB_QSTATES } from "./psq-tables";

const FLAG_RARE = FLAG_CASTLE | FLAG_EP | (7 << 12);

/** unpacked signed material in i32, White's view (zero i16 wrap risk even for arbitrary FENs) */
export let matMg: i32 = 0;
export let matEg: i32 = 0;
/** White's and pre-negated Black's king-perspective sums (including king PSQT); wBase/bBase < 0 marks dirty */
let psqW: i32 = 0;
let psqB: i32 = 0;
let wBase: i32 = -1;
let bBase: i32 = -1;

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
/** per-ply saved state, one 64-byte cache line per ply (5 u64 words in slots 0..4, 6 i32 words in slots 10..15) */
const stateMem = memory.data(64 * (MAX_PLY + 1), 64);
const stateU64 = changetype<StaticArray<u64>>(stateMem);
const stateI32 = changetype<StaticArray<i32>>(stateMem);

/** piece-type bits: knights, bishops and kings; rooks, queens and kings */
const MINOR_TYPES = (1 << KNIGHT) | (1 << BISHOP) | (1 << KING);
const MAJOR_TYPES = (1 << ROOK) | (1 << QUEEN) | (1 << KING);

/** returns the packed queen-state king-bucketed PSQT sum (without material), refreshing any dirty perspective */
export function resolvePsq(wKing: i32, bKing: i32): i32 {
  if (wBase < 0) {
    const wIdx = (wQState() << 6) | wKing;
    wBase = STATE_W[wIdx];
    psqW = refreshPsqW(wBase, wIdx);
  }
  if (bBase < 0) {
    const bIdx = (bQState() << 6) | bKing;
    bBase = STATE_B[bIdx];
    psqB = refreshPsqB(bBase, bIdx);
  }
  return psqW + psqB;
}

/** sets the accumulators and the keys from the board, at a search's root */
export function refresh(): void {
  matMg = scratchMatMg();
  matEg = scratchMatEg();
  const wIdx = (wQState() << 6) | <i32>ctz(bb[KING]);
  wBase = STATE_W[wIdx];
  psqW = refreshPsqW(wBase, wIdx);
  const bIdx = (bQState() << 6) | <i32>ctz(bb[8 | KING]);
  bBase = STATE_B[bIdx];
  psqB = refreshPsqB(bBase, bIdx);
  pawnKey = scratchPawnKey();
  nonPawnKey[0] = scratchNonPawnKey(0);
  nonPawnKey[1] = scratchNonPawnKey(1);
  minorKey = scratchTypesKey(MINOR_TYPES);
  majorKey = scratchTypesKey(MAJOR_TYPES);
  refreshPnp();
  refreshPpRel();
}

/** sets the pawn key to one saved from this position, for the eval bench */
export function setPawnKey(key: u64): void {
  pawnKey = key;
}

/** loads precomputed material and PSQ sums with clean perspectives, for the eval bench */
export function setBenchPsq(mMg: i32, mEg: i32, packed: i32): void {
  matMg = mMg;
  matEg = mEg;
  psqW = packed;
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

/** applies Zobrist delta `z` for non-king piece `p` (with type `t = p & 7`) branchlessly to each key that holds it */
@inline function xorNonKing(p: i32, t: i32, z: u64): void {
  const pMask = <u64>(<i64>(t - KNIGHT) >> 63);
  const npZ = z & ~pMask;
  const mMask = <u64>(<i64>(t - ROOK) >> 63);
  pawnKey ^= z & pMask;
  nonPawnKey[p >> 3] ^= npZ;
  minorKey ^= npZ & mMask;
  majorKey ^= npZ & ~mMask;
}

@inline function saveState(): void {
  const k = ply << 3;
  stateU64[k] = pawnKey;
  stateU64[k + 1] = nonPawnKey[0];
  stateU64[k + 2] = nonPawnKey[1];
  stateU64[k + 3] = minorKey;
  stateU64[k + 4] = majorKey;
  const p = ply << 4;
  stateI32[p + 10] = matMg;
  stateI32[p + 11] = matEg;
  stateI32[p + 12] = psqW;
  stateI32[p + 13] = psqB;
  stateI32[p + 14] = wBase;
  stateI32[p + 15] = bBase;
}

@inline function restoreState(): void {
  const k = ply << 3;
  pawnKey = stateU64[k];
  nonPawnKey[0] = stateU64[k + 1];
  nonPawnKey[1] = stateU64[k + 2];
  minorKey = stateU64[k + 3];
  majorKey = stateU64[k + 4];
  const p = ply << 4;
  matMg = stateI32[p + 10];
  matEg = stateI32[p + 11];
  psqW = stateI32[p + 12];
  psqB = stateI32[p + 13];
  wBase = stateI32[p + 14];
  bBase = stateI32[p + 15];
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

function doMoveRare(m: i32, piece: i32, from: i32, to: i32): void {
  if (m & FLAG_CASTLE) {
    // the core's castling (core/position.ts make): the rook from the corner to the square the king crossed
    const rf = to > from ? from + 3 : from - 4;
    const rt = to > from ? from + 1 : from - 1;
    const rook = (piece & 8) | ROOK;
    const pBase = piece << 6;
    const rBase = rook << 6;
    if ((piece & 8) == 0) {
      wBase = -1;
      if (bBase >= 0) psqB += KB_B[bBase + rBase + rt] - KB_B[bBase + rBase + rf];
    } else {
      bBase = -1;
      if (wBase >= 0) psqW += KB_W[wBase + rBase + rt] - KB_W[wBase + rBase + rf];
    }
    const kz = Z_PIECE[pBase + from] ^ Z_PIECE[pBase + to];
    const rz = Z_PIECE[rBase + rf] ^ Z_PIECE[rBase + rt];
    minorKey ^= kz;
    majorKey ^= kz ^ rz;
    nonPawnKey[piece >> 3] ^= rz;
    pnpOnMove(ply, <u32>piece | (<u32>from << 4) | (<u32>to << 10) | (PNP_KIND_CASTLE << 20));
    ppRelOnMove(ply);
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
        else if (bBase >= 0) psqB -= KB_B[bBase + (captured << 6) + to];
      }
    } else {
      bBase = -1;
      if (captured) {
        if (KB_QSTATES == 4 && (captured & 7) == QUEEN && bb[captured] == (<u64>1) << <u64>to) wBase = -1;
        else if (wBase >= 0) psqW -= KB_W[wBase + (captured << 6) + to];
      }
    }
    if (captured) {
      matMg -= MAT_SIGNED_MG[captured];
      matEg -= MAT_SIGNED_EG[captured];
      xorNonKing(captured, captured & 7, Z_PIECE[(captured << 6) + to]);
    }
    const kz = Z_PIECE[pBase + from] ^ Z_PIECE[pBase + to];
    minorKey ^= kz;
    majorKey ^= kz;
    pnpOnMove(ply, <u32>piece | (<u32>from << 4) | (<u32>to << 10) | (<u32>captured << 16));
    ppRelOnMove(ply);
    make(m);
    return;
  }

  const promo = movePromo(m);
  if (promo) {
    const arrives = (piece & 8) | promo;
    if (promo == QUEEN && bb[arrives] == 0) invalidateQueen(piece >> 3);
    const pFrom = (piece << 6) + from;
    const pTo = (arrives << 6) + to;
    matMg += MAT_SIGNED_MG[arrives] - MAT_SIGNED_MG[piece];
    matEg += MAT_SIGNED_EG[arrives] - MAT_SIGNED_EG[piece];
    if (wBase >= 0) psqW += KB_W[wBase + pTo] - KB_W[wBase + pFrom];
    if (bBase >= 0) psqB += KB_B[bBase + pTo] - KB_B[bBase + pFrom];
    pawnKey ^= Z_PIECE[pFrom];
    const az = Z_PIECE[pTo];
    nonPawnKey[piece >> 3] ^= az;
    if (promo <= BISHOP) minorKey ^= az;
    else majorKey ^= az;
    if (captured) {
      const ct = captured & 7;
      if (ct == QUEEN && bb[captured] == (<u64>1) << <u64>to) invalidateQueen(captured >> 3);
      const cAt = (captured << 6) + to;
      matMg -= MAT_SIGNED_MG[captured];
      matEg -= MAT_SIGNED_EG[captured];
      if (wBase >= 0) psqW -= KB_W[wBase + cAt];
      if (bBase >= 0) psqB -= KB_B[bBase + cAt];
      xorNonKing(captured, ct, Z_PIECE[cAt]);
    }
    pnpOnMove(ply, PNP_KIND_PROMO << 20);
    ppRelOnMove(ply);
    make(m);
    return;
  }

  // En passant: pawn moves from -> to and captures enemy pawn on to ^ 8.
  const pBase = piece << 6;
  const pFrom = pBase + from;
  const pTo = pBase + to;
  const cs = to ^ 8;
  const victim = piece ^ 8;
  const vAt = (victim << 6) + cs;
  matMg -= MAT_SIGNED_MG[victim];
  matEg -= MAT_SIGNED_EG[victim];
  if (wBase >= 0) psqW += KB_W[wBase + pTo] - KB_W[wBase + pFrom] - KB_W[wBase + vAt];
  if (bBase >= 0) psqB += KB_B[bBase + pTo] - KB_B[bBase + pFrom] - KB_B[bBase + vAt];
  pawnKey ^= Z_PIECE[pFrom] ^ Z_PIECE[pTo] ^ Z_PIECE[vAt];
  pnpOnMove(ply, <u32>piece | (<u32>from << 4) | (<u32>to << 10) | (PNP_KIND_EP << 20));
  ppRelOnMove(ply);
  make(m);
}

export function doMove(m: i32): void {
  saveState();
  const from = moveFrom(m);
  const to = moveTo(m);
  const piece = <i32>board[from];
  const t = piece & 7;
  if ((m & FLAG_RARE) != 0 || t == KING) {
    doMoveRare(m, piece, from, to);
    return;
  }
  const captured = <i32>board[to];
  const pBase = piece << 6;
  const pFrom = pBase + from;
  const pTo = pBase + to;
  const wb = wBase;
  const bb_ = bBase;
  if ((wb | bb_) >= 0) {
    psqW += KB_W[wb + pTo] - KB_W[wb + pFrom];
    psqB += KB_B[bb_ + pTo] - KB_B[bb_ + pFrom];
  } else {
    if (wb >= 0) psqW += KB_W[wb + pTo] - KB_W[wb + pFrom];
    if (bb_ >= 0) psqB += KB_B[bb_ + pTo] - KB_B[bb_ + pFrom];
  }
  xorNonKing(piece, t, Z_PIECE[pFrom] ^ Z_PIECE[pTo]);
  if (captured) {
    const ct = captured & 7;
    if (ct == QUEEN && bb[captured] == (<u64>1) << <u64>to) invalidateQueen(captured >> 3);
    const cAt = (captured << 6) + to;
    matMg -= MAT_SIGNED_MG[captured];
    matEg -= MAT_SIGNED_EG[captured];
    if (wBase >= 0) psqW -= KB_W[wBase + cAt];
    if (bBase >= 0) psqB -= KB_B[bBase + cAt];
    xorNonKing(captured, ct, Z_PIECE[cAt]);
  }
  pnpOnMove(ply, <u32>piece | (<u32>from << 4) | (<u32>to << 10) | (<u32>captured << 16));
  ppRelOnMove(ply);
  make(m);
}

export function undoMove(m: i32): void {
  unmake(m);
  restoreState();
}

/** a null move changes no piece, so the accumulators and the keys stand */
export function doNull(): void {
  pnpOnNull(ply);
  ppRelOnNull(ply);
  makeNull();
}

export function undoNull(): void {
  unmakeNull();
}
