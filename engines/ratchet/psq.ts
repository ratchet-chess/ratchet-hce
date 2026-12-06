/**
 * Material and king-bucketed piece-square tables: horizontally mirrored to files a-d
 * (Caissa 1.2 PSQT.cpp: 32 mirrored king squares x 10 own+enemy non-king classes),
 * expanded at init into direct-indexed per-king-state tables for branchless incremental
 * updates with lazy king-bucket invalidation (Lynx 251e2b12 Position.cs IsIncrementalEval).
 * Rejected: unmirrored 23-bucket layout (Lynx 251e2b12 PSQT.cs PSQTBucketLayout), which
 * trailed horizontally mirrored buckets on held-out loss, and on-demand bitboard scans
 * on every eval (Caissa 1.2 Evaluate.cpp), which were slower on both Bun and Node.
 * Feature: Piece-Square_Tables.
 */
import { BISHOP, KING, KNIGHT, PAWN, QUEEN, ROOK } from "../../core/constants";
import { bb } from "../../core/position";
import { KING_EG, KING_MG, MAT_EG, MAT_MG } from "./params";
import { KB_BASE_EG, KB_BASE_MG, KB_BUCKETS, KB_PSQ_EG, KB_PSQ_MG } from "./psq-tables";
import { S } from "./score";
import { E_SUB_BASE, E_SUB_PSQ, X_EVAL } from "./stats-slots";

/** stride of one source king bucket in psq-tables.ts: 10 piece classes x 64 squares */
const BUCKET_STRIDE = 10 * 64;
/** number of expanded (bucket, flip) king states: 64 for 32 mirrored king squares */
const KB_STATES = KB_BUCKETS * 2;
/** stride of one expanded king state: 16 piece codes x 64 board squares */
const STATE_STRIDE = 16 * 64;

/** packed signed (MAT + KB_BASE) per piece code (0..15): positive for White, negative for Black, 0 for kings */
export const MAT_SIGNED = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
/** packed unmirrored king PSQT by board square (0..63), White positive and Black pre-flipped & negated */
export const KING_W = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 64));
export const KING_B = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 64));
/** expanded direct-indexed packed tables: [state << 10 | pieceCode << 6 | sq]; KB_B is pre-negated */
export const KB_W = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * KB_STATES * STATE_STRIDE));
export const KB_B = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * KB_STATES * STATE_STRIDE));
/** king board square (0..63) -> expanded state base offset (state << 10) for White and Black kings */
export const STATE_W = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 64));
export const STATE_B = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 64));

/** horizontally mirrored king bucket index (0..31) for a relative king square (0..63) */
@inline function bucketOf(relKingSq: i32): i32 {
  const mir = (relKingSq & 7) >= 4 ? relKingSq ^ 7 : relKingSq;
  return ((mir >> 3) << 2) | (mir & 7);
}

/** expands the compact mirrored tables into direct-indexed per-state tables for doMove and refresh */
export function initPsq(): void {
  for (let i = 0; i < 16; i++) MAT_SIGNED[i] = 0;
  for (let type = PAWN; type <= QUEEN; type++) {
    const v = S(MAT_MG[type] + KB_BASE_MG[type], MAT_EG[type] + KB_BASE_EG[type]);
    MAT_SIGNED[type] = v;
    MAT_SIGNED[8 | type] = -v;
  }
  for (let s = 0; s < 64; s++) {
    KING_W[s] = S(KING_MG[s], KING_EG[s]);
    const bRel = s ^ 56;
    KING_B[s] = -S(KING_MG[bRel], KING_EG[bRel]);
    STATE_W[s] = ((bucketOf(s) << 1) | ((s & 7) >= 4 ? 1 : 0)) << 10;
    STATE_B[s] = ((bucketOf(bRel) << 1) | ((bRel & 7) >= 4 ? 1 : 0)) << 10;
  }
  for (let st = 0; st < KB_STATES; st++) {
    const bk = st >> 1;
    const flip = (st & 1) != 0 ? 7 : 0;
    const bXor = 56 ^ flip;
    const srcBase = bk * BUCKET_STRIDE;
    const dstBase = st << 10;
    for (let t = 0; t < 5; t++) {
      const type = t + 1;
      const ownSrc = srcBase + (t << 6);
      const eneSrc = srcBase + ((5 + t) << 6);
      const wDst = dstBase + (type << 6);
      const bDst = dstBase + ((8 | type) << 6);
      for (let s = 0; s < 64; s++) {
        const ws = s ^ flip;
        const bs = s ^ bXor;
        KB_W[wDst + s] = S(<i32>KB_PSQ_MG[ownSrc + ws], <i32>KB_PSQ_EG[ownSrc + ws]);
        KB_W[bDst + s] = S(<i32>KB_PSQ_MG[eneSrc + ws], <i32>KB_PSQ_EG[eneSrc + ws]);
        KB_B[wDst + s] = -S(<i32>KB_PSQ_MG[eneSrc + bs], <i32>KB_PSQ_EG[eneSrc + bs]);
        KB_B[bDst + s] = -S(<i32>KB_PSQ_MG[ownSrc + bs], <i32>KB_PSQ_EG[ownSrc + bs]);
      }
    }
  }
}

/** refreshes White's king-perspective packed sum from the bitboards */
export function refreshPsqW(wBase: i32): i32 {
  const kb = KB_W;
  let acc = 0;
  for (let type = PAWN; type <= QUEEN; type++) {
    let m = bb[type];
    let off = wBase + (type << 6);
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      acc += kb[off + s];
    }
    m = bb[8 | type];
    off = wBase + ((8 | type) << 6);
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      acc += kb[off + s];
    }
  }
  return acc;
}

/** refreshes Black's pre-negated king-perspective packed sum from the bitboards */
export function refreshPsqB(bBase: i32): i32 {
  const kb = KB_B;
  let acc = 0;
  for (let type = PAWN; type <= QUEEN; type++) {
    let m = bb[type];
    let off = bBase + (type << 6);
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      acc += kb[off + s];
    }
    m = bb[8 | type];
    off = bBase + ((8 | type) << 6);
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      acc += kb[off + s];
    }
  }
  return acc;
}

/** signed material + king PSQT from the bitboards */
export function scratchMat(): i32 {
  const wKing = <i32>ctz(bb[KING]);
  const bKing = <i32>ctz(bb[8 | KING]);
  return (
    MAT_SIGNED[PAWN] * (<i32>popcnt(bb[PAWN]) - <i32>popcnt(bb[8 | PAWN])) +
    MAT_SIGNED[KNIGHT] * (<i32>popcnt(bb[KNIGHT]) - <i32>popcnt(bb[8 | KNIGHT])) +
    MAT_SIGNED[BISHOP] * (<i32>popcnt(bb[BISHOP]) - <i32>popcnt(bb[8 | BISHOP])) +
    MAT_SIGNED[ROOK] * (<i32>popcnt(bb[ROOK]) - <i32>popcnt(bb[8 | ROOK])) +
    MAT_SIGNED[QUEEN] * (<i32>popcnt(bb[QUEEN]) - <i32>popcnt(bb[8 | QUEEN])) +
    KING_W[wKing] +
    KING_B[bKing]
  );
}

/** the packed material and PSQT sum of the board, recomputed from params.ts and psq-tables.ts */
export function scratchPsq(): i32 {
  const wKing = <i32>ctz(bb[KING]);
  const bKing = <i32>ctz(bb[8 | KING]);
  let acc =
    S(MAT_MG[PAWN] + KB_BASE_MG[PAWN], MAT_EG[PAWN] + KB_BASE_EG[PAWN]) *
      (<i32>popcnt(bb[PAWN]) - <i32>popcnt(bb[8 | PAWN])) +
    S(MAT_MG[KNIGHT] + KB_BASE_MG[KNIGHT], MAT_EG[KNIGHT] + KB_BASE_EG[KNIGHT]) *
      (<i32>popcnt(bb[KNIGHT]) - <i32>popcnt(bb[8 | KNIGHT])) +
    S(MAT_MG[BISHOP] + KB_BASE_MG[BISHOP], MAT_EG[BISHOP] + KB_BASE_EG[BISHOP]) *
      (<i32>popcnt(bb[BISHOP]) - <i32>popcnt(bb[8 | BISHOP])) +
    S(MAT_MG[ROOK] + KB_BASE_MG[ROOK], MAT_EG[ROOK] + KB_BASE_EG[ROOK]) *
      (<i32>popcnt(bb[ROOK]) - <i32>popcnt(bb[8 | ROOK])) +
    S(MAT_MG[QUEEN] + KB_BASE_MG[QUEEN], MAT_EG[QUEEN] + KB_BASE_EG[QUEEN]) *
      (<i32>popcnt(bb[QUEEN]) - <i32>popcnt(bb[8 | QUEEN])) +
    S(KING_MG[wKing], KING_EG[wKing]) -
    S(KING_MG[bKing ^ 56], KING_EG[bKing ^ 56]);

  const wBase = bucketOf(wKing) * BUCKET_STRIDE;
  const wFlip = (wKing & 7) >= 4 ? 7 : 0;
  const bRel = bKing ^ 56;
  const bBase = bucketOf(bRel) * BUCKET_STRIDE;
  const bXor = (bRel & 7) >= 4 ? 63 : 56;

  for (let t = 0; t < 5; t++) {
    const offOwn = t << 6;
    const offEne = (5 + t) << 6;
    let m = bb[t + 1];
    const wOwn = wBase + offOwn;
    const bEne = bBase + offEne;
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      const wi = wOwn + (s ^ wFlip);
      const bi = bEne + (s ^ bXor);
      acc += S(<i32>KB_PSQ_MG[wi], <i32>KB_PSQ_EG[wi]) - S(<i32>KB_PSQ_MG[bi], <i32>KB_PSQ_EG[bi]);
    }
    m = bb[9 + t];
    const wEne = wBase + offEne;
    const bOwn = bBase + offOwn;
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      const wi = wEne + (s ^ wFlip);
      const bi = bOwn + (s ^ bXor);
      acc += S(<i32>KB_PSQ_MG[wi], <i32>KB_PSQ_EG[wi]) - S(<i32>KB_PSQ_MG[bi], <i32>KB_PSQ_EG[bi]);
    }
  }
  return acc;
}

/** records per-color material + PSQT subtotals into scratch[X_EVAL + E_SUB_BASE + ...]; STATS-only */
export function recordPsqParts(wKing: i32, bKing: i32): void {
  if (!isDefined(STATS)) return;
  let wMg = KING_MG[wKing];
  let wEg = KING_EG[wKing];
  let bMg = KING_MG[bKing ^ 56];
  let bEg = KING_EG[bKing ^ 56];

  const wBase = bucketOf(wKing) * BUCKET_STRIDE;
  const wFlip = (wKing & 7) >= 4 ? 7 : 0;
  const bRel = bKing ^ 56;
  const bBase = bucketOf(bRel) * BUCKET_STRIDE;
  const bXor = (bRel & 7) >= 4 ? 63 : 56;

  for (let t = 0; t < 5; t++) {
    const type = t + 1;
    const offOwn = t << 6;
    const offEne = (5 + t) << 6;
    const matMg = MAT_MG[type] + KB_BASE_MG[type];
    const matEg = MAT_EG[type] + KB_BASE_EG[type];
    let m = bb[type];
    const wOwn = wBase + offOwn;
    const bEne = bBase + offEne;
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      const wi = wOwn + (s ^ wFlip);
      const bi = bEne + (s ^ bXor);
      wMg += matMg + <i32>KB_PSQ_MG[wi];
      wEg += matEg + <i32>KB_PSQ_EG[wi];
      bMg += <i32>KB_PSQ_MG[bi];
      bEg += <i32>KB_PSQ_EG[bi];
    }
    m = bb[8 | type];
    const wEne = wBase + offEne;
    const bOwn = bBase + offOwn;
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      const wi = wEne + (s ^ wFlip);
      const bi = bOwn + (s ^ bXor);
      wMg += <i32>KB_PSQ_MG[wi];
      wEg += <i32>KB_PSQ_EG[wi];
      bMg += matMg + <i32>KB_PSQ_MG[bi];
      bEg += matEg + <i32>KB_PSQ_EG[bi];
    }
  }
  const base = X_EVAL + E_SUB_BASE + E_SUB_PSQ * 4;
  statSet(base, wMg);
  statSet(base + 1, wEg);
  statSet(base + 2, bMg);
  statSet(base + 3, bEg);
}
