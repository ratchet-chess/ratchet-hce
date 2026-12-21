/**
 * Material and queen-state king-bucketed piece-square tables: horizontally mirrored to
 * files a-d (Caissa 1.2 PSQT.cpp: mirrored king squares x 10 own+enemy non-king
 * classes), split by queen-presence state (extending net queen-state buckets in
 * Velvet 478d191 calc_bucket, Caissa 123e8de GetNetworkVariant, and Starzix 92f84f0
 * setInputBucket to linear tables), with rank-clamped compaction on rare upper king
 * ranks, and expanded at init into direct-indexed per-state tables for branchless
 * incremental updates with lazy invalidation (Lynx 251e2b12 Position.cs
 * IsIncrementalEval). Static tables omit pawn ranks 1/8 and absent queen classes.
 * Rejected: unmirrored 23-bucket layout (Lynx 251e2b12 PSQT.cs PSQTBucketLayout),
 * 16 king buckets (regressed endgames), any-queen splits (trailed enemy-queen splits),
 * enemy-king-wing splits on qs=1 ranks 1-2 (sub-2 Elo for extra state and table size),
 * 3-anchor phase (broke single-i32 SWAR), and on-demand bitboard scans on every eval
 * (Caissa 1.2 Evaluate.cpp).
 * Feature: Piece-Square_Tables.
 */
import { BISHOP, KING, KNIGHT, PAWN, QUEEN, ROOK } from "../../core/constants";
import { bb } from "../../core/position";
import { KING_EG, KING_MG, MAT_EG, MAT_MG } from "./params";
import {
  KB_BASE_EG,
  KB_BASE_MG,
  KB_BUCKETS_Q0,
  KB_BUCKETS_Q1,
  KB_KING_EG,
  KB_KING_MG,
  KB_PSQ_EG,
  KB_PSQ_MG,
  KB_QSTATES,
} from "./psq-tables";
import { pnpSideScratch } from "./pnp";
import { ppRelSideScratch } from "./pprel";
import { S, egOf, mgOf } from "./score";
import { E_SUB_BASE, E_SUB_PSQ, X_EVAL } from "./stats-slots";

/** max relative rank stored separately per queen state (higher ranks clamp here) */
const Q0_MAX_RANK: i32 = (KB_BUCKETS_Q0 >> 2) - 1;
const Q1_MAX_RANK: i32 = (KB_BUCKETS_Q1 >> 2) - 1;
/** total static buckets across both queen states and expanded (bucket, flip) states */
const KB_BUCKETS_TOTAL: i32 = KB_BUCKETS_Q0 + KB_BUCKETS_Q1;
const KB_STATES: i32 = KB_BUCKETS_TOTAL * 2;
/** stride of one expanded state: 16 piece codes x 64 board squares */
const STATE_STRIDE = 16 * 64;

/** unpacked signed (MAT + KB_BASE) per piece code (0..15): positive for White, negative for Black, 0 for kings */
export const MAT_SIGNED_MG = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
export const MAT_SIGNED_EG = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
/** packed king PSQT (KING + KB_KING) indexed by (qstate << 6) | kingSq; KING_B is pre-negated */
export const KING_W = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * KB_QSTATES * 64));
export const KING_B = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * KB_QSTATES * 64));
/** expanded direct-indexed packed tables: [state << 10 | pieceCode << 6 | sq]; KB_B is pre-negated */
export const KB_W = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * KB_STATES * STATE_STRIDE));
export const KB_B = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * KB_STATES * STATE_STRIDE));
/** (qstate << 6) | kingSq -> expanded table offset */
export const STATE_W = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * KB_QSTATES * 64));
export const STATE_B = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * KB_QSTATES * 64));
/** compact static-table geometry per queen state, for scratchPsq and recordPsqParts */
const STATE_SRC_OFF = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * KB_QSTATES));
const STATE_BUCKET_STRIDE = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * KB_QSTATES));
const STATE_ENE_OFF = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * KB_QSTATES));

/** horizontally mirrored king bucket index for a relative king square, clamped to `maxRank` */
@inline function clampedBucket(relKingSq: i32, maxRank: i32): i32 {
  const mir = (relKingSq & 7) >= 4 ? relKingSq ^ 7 : relKingSq;
  const r = mir >> 3;
  return ((r > maxRank ? maxRank : r) << 2) | (mir & 3);
}

/** bucket index within `qs` for a view's relative king square */
@inline function qBucketOf(qs: i32, relKingSq: i32): i32 {
  return clampedBucket(relKingSq, qs == 0 ? Q0_MAX_RANK : Q1_MAX_RANK);
}

/** White's queen-presence state (0..KB_QSTATES-1): oppQ for 2-state, (ownQ<<1)|oppQ for 4-state */
@inline export function wQState(): i32 {
  if (KB_QSTATES == 2) return bb[8 | QUEEN] != 0 ? 1 : 0;
  return (bb[QUEEN] != 0 ? 2 : 0) | (bb[8 | QUEEN] != 0 ? 1 : 0);
}

/** Black's queen-presence state (0..KB_QSTATES-1): oppQ for 2-state, (ownQ<<1)|oppQ for 4-state */
@inline export function bQState(): i32 {
  if (KB_QSTATES == 2) return bb[QUEEN] != 0 ? 1 : 0;
  return (bb[8 | QUEEN] != 0 ? 2 : 0) | (bb[QUEEN] != 0 ? 1 : 0);
}

/** expands the compact mirrored queen-state tables into direct-indexed per-state tables for doMove and refresh */
export function initPsq(): void {
  for (let i = 0; i < 16; i++) {
    MAT_SIGNED_MG[i] = 0;
    MAT_SIGNED_EG[i] = 0;
  }
  for (let type = PAWN; type <= QUEEN; type++) {
    const mg = MAT_MG[type] + KB_BASE_MG[type];
    const eg = MAT_EG[type] + KB_BASE_EG[type];
    MAT_SIGNED_MG[type] = mg;
    MAT_SIGNED_MG[8 | type] = -mg;
    MAT_SIGNED_EG[type] = eg;
    MAT_SIGNED_EG[8 | type] = -eg;
  }
  for (let qs = 0; qs < KB_QSTATES; qs++) {
    const kingOff = qs << 6;
    for (let s = 0; s < 64; s++) {
      const wv = S(KING_MG[s] + <i32>KB_KING_MG[kingOff + s], KING_EG[s] + <i32>KB_KING_EG[kingOff + s]);
      KING_W[kingOff + s] = wv;
      const bRel = s ^ 56;
      const bv = S(KING_MG[bRel] + <i32>KB_KING_MG[kingOff + bRel], KING_EG[bRel] + <i32>KB_KING_EG[kingOff + bRel]);
      KING_B[kingOff + s] = -bv;
    }
  }
  for (let s = 0; s < 64; s++) {
    const bRel = s ^ 56;
    const wFlip = (s & 7) >= 4 ? 1 : 0;
    const bFlip = (bRel & 7) >= 4 ? 1 : 0;
    STATE_W[s] = ((clampedBucket(s, Q0_MAX_RANK) << 1) | wFlip) << 10;
    STATE_B[s] = ((clampedBucket(bRel, Q0_MAX_RANK) << 1) | bFlip) << 10;
    STATE_W[64 + s] = (((KB_BUCKETS_Q0 + clampedBucket(s, Q1_MAX_RANK)) << 1) | wFlip) << 10;
    STATE_B[64 + s] = (((KB_BUCKETS_Q0 + clampedBucket(bRel, Q1_MAX_RANK)) << 1) | bFlip) << 10;
  }
  let stateOff = 0;
  let stBucketOff = 0;
  for (let qs = 0; qs < KB_QSTATES; qs++) {
    const nBuckets = qs == 0 ? KB_BUCKETS_Q0 : KB_BUCKETS_Q1;
    const hasOwnQ = KB_QSTATES == 4 ? ((qs >> 1) & 1) != 0 : true;
    const hasOppQ = (qs & 1) != 0;
    const eneOff = hasOwnQ ? 304 : 240;
    const stride = eneOff + (hasOppQ ? 304 : 240);
    STATE_SRC_OFF[qs] = stateOff;
    STATE_BUCKET_STRIDE[qs] = stride;
    STATE_ENE_OFF[qs] = eneOff;
    for (let bk = 0; bk < nBuckets; bk++) {
      const srcBase = stateOff + bk * stride;
      for (let flip = 0; flip < 2; flip++) {
        const st = ((stBucketOff + bk) << 1) | flip;
        const fXor = flip != 0 ? 7 : 0;
        const bXor = 56 ^ fXor;
        const dstBase = st << 10;
        for (let i = 0; i < STATE_STRIDE; i++) {
          KB_W[dstBase + i] = 0;
          KB_B[dstBase + i] = 0;
        }
        const wPawnDst = dstBase + (PAWN << 6);
        const bPawnDst = dstBase + ((8 | PAWN) << 6);
        for (let s = 8; s < 56; s++) {
          const ws = (s ^ fXor) - 8;
          const bs = (s ^ bXor) - 8;
          KB_W[wPawnDst + s] = S(<i32>KB_PSQ_MG[srcBase + ws], <i32>KB_PSQ_EG[srcBase + ws]);
          KB_W[bPawnDst + s] = S(<i32>KB_PSQ_MG[srcBase + eneOff + ws], <i32>KB_PSQ_EG[srcBase + eneOff + ws]);
          KB_B[wPawnDst + s] = -S(<i32>KB_PSQ_MG[srcBase + eneOff + bs], <i32>KB_PSQ_EG[srcBase + eneOff + bs]);
          KB_B[bPawnDst + s] = -S(<i32>KB_PSQ_MG[srcBase + bs], <i32>KB_PSQ_EG[srcBase + bs]);
        }
        for (let t = 1; t <= 3; t++) {
          const type = t + 1;
          const ownSrc = srcBase + 48 + ((t - 1) << 6);
          const eneSrc = srcBase + eneOff + 48 + ((t - 1) << 6);
          const wDst = dstBase + (type << 6);
          const bDst = dstBase + ((8 | type) << 6);
          for (let s = 0; s < 64; s++) {
            const ws = s ^ fXor;
            const bs = s ^ bXor;
            KB_W[wDst + s] = S(<i32>KB_PSQ_MG[ownSrc + ws], <i32>KB_PSQ_EG[ownSrc + ws]);
            KB_W[bDst + s] = S(<i32>KB_PSQ_MG[eneSrc + ws], <i32>KB_PSQ_EG[eneSrc + ws]);
            KB_B[wDst + s] = -S(<i32>KB_PSQ_MG[eneSrc + bs], <i32>KB_PSQ_EG[eneSrc + bs]);
            KB_B[bDst + s] = -S(<i32>KB_PSQ_MG[ownSrc + bs], <i32>KB_PSQ_EG[ownSrc + bs]);
          }
        }
        const wQDst = dstBase + (QUEEN << 6);
        const bQDst = dstBase + ((8 | QUEEN) << 6);
        if (hasOwnQ) {
          const ownQSrc = srcBase + 240;
          for (let s = 0; s < 64; s++) {
            KB_W[wQDst + s] = S(<i32>KB_PSQ_MG[ownQSrc + (s ^ fXor)], <i32>KB_PSQ_EG[ownQSrc + (s ^ fXor)]);
            KB_B[bQDst + s] = -S(<i32>KB_PSQ_MG[ownQSrc + (s ^ bXor)], <i32>KB_PSQ_EG[ownQSrc + (s ^ bXor)]);
          }
        }
        if (hasOppQ) {
          const eneQSrc = srcBase + eneOff + 240;
          for (let s = 0; s < 64; s++) {
            KB_W[bQDst + s] = S(<i32>KB_PSQ_MG[eneQSrc + (s ^ fXor)], <i32>KB_PSQ_EG[eneQSrc + (s ^ fXor)]);
            KB_B[wQDst + s] = -S(<i32>KB_PSQ_MG[eneQSrc + (s ^ bXor)], <i32>KB_PSQ_EG[eneQSrc + (s ^ bXor)]);
          }
        }
      }
    }
    stateOff += nBuckets * stride;
    stBucketOff += nBuckets;
  }
}

/** refreshes White's king-perspective packed sum (including White's king PSQT) from the bitboards */
export function refreshPsqW(wBase: i32, wKingIdx: i32): i32 {
  const kb = KB_W;
  let acc = KING_W[wKingIdx];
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

/** refreshes Black's pre-negated king-perspective packed sum (including Black's king PSQT) from the bitboards */
export function refreshPsqB(bBase: i32, bKingIdx: i32): i32 {
  const kb = KB_B;
  let acc = KING_B[bKingIdx];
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

/** unpacked signed middlegame material from the bitboards (White's view) */
export function scratchMatMg(): i32 {
  return (
    MAT_SIGNED_MG[PAWN] * (<i32>popcnt(bb[PAWN]) - <i32>popcnt(bb[8 | PAWN])) +
    MAT_SIGNED_MG[KNIGHT] * (<i32>popcnt(bb[KNIGHT]) - <i32>popcnt(bb[8 | KNIGHT])) +
    MAT_SIGNED_MG[BISHOP] * (<i32>popcnt(bb[BISHOP]) - <i32>popcnt(bb[8 | BISHOP])) +
    MAT_SIGNED_MG[ROOK] * (<i32>popcnt(bb[ROOK]) - <i32>popcnt(bb[8 | ROOK])) +
    MAT_SIGNED_MG[QUEEN] * (<i32>popcnt(bb[QUEEN]) - <i32>popcnt(bb[8 | QUEEN]))
  );
}

/** unpacked signed endgame material from the bitboards (White's view) */
export function scratchMatEg(): i32 {
  return (
    MAT_SIGNED_EG[PAWN] * (<i32>popcnt(bb[PAWN]) - <i32>popcnt(bb[8 | PAWN])) +
    MAT_SIGNED_EG[KNIGHT] * (<i32>popcnt(bb[KNIGHT]) - <i32>popcnt(bb[8 | KNIGHT])) +
    MAT_SIGNED_EG[BISHOP] * (<i32>popcnt(bb[BISHOP]) - <i32>popcnt(bb[8 | BISHOP])) +
    MAT_SIGNED_EG[ROOK] * (<i32>popcnt(bb[ROOK]) - <i32>popcnt(bb[8 | ROOK])) +
    MAT_SIGNED_EG[QUEEN] * (<i32>popcnt(bb[QUEEN]) - <i32>popcnt(bb[8 | QUEEN]))
  );
}

/** compact static-table offset for piece index t (0..4 = P..Q) and own/enemy view within one bucket */
@inline function compactOff(eneOff: i32, isEne: bool, t: i32, sq: i32): i32 {
  const base = isEne ? eneOff : 0;
  if (t == 0) return base + sq - 8;
  return base + 48 + ((t - 1) << 6) + sq;
}

/** the packed PSQT sum of the board (without material), recomputed live from params.ts and psq-tables.ts */
export function scratchPsq(): i32 {
  const wKing = <i32>ctz(bb[KING]);
  const bKing = <i32>ctz(bb[8 | KING]);
  const bRel = bKing ^ 56;
  const wQs = wQState();
  const bQs = bQState();
  const wkIdx = (wQs << 6) + wKing;
  const bkIdx = (bQs << 6) + bRel;
  let acc =
    S(KING_MG[wKing] + <i32>KB_KING_MG[wkIdx], KING_EG[wKing] + <i32>KB_KING_EG[wkIdx]) -
    S(KING_MG[bRel] + <i32>KB_KING_MG[bkIdx], KING_EG[bRel] + <i32>KB_KING_EG[bkIdx]);

  const wBase = STATE_SRC_OFF[wQs] + qBucketOf(wQs, wKing) * STATE_BUCKET_STRIDE[wQs];
  const wEneOff = STATE_ENE_OFF[wQs];
  const wFlip = (wKing & 7) >= 4 ? 7 : 0;
  const bBase = STATE_SRC_OFF[bQs] + qBucketOf(bQs, bRel) * STATE_BUCKET_STRIDE[bQs];
  const bEneOff = STATE_ENE_OFF[bQs];
  const bXor = (bRel & 7) >= 4 ? 63 : 56;

  for (let t = 0; t < 5; t++) {
    let m = bb[t + 1];
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      const wi = wBase + compactOff(wEneOff, false, t, s ^ wFlip);
      const bi = bBase + compactOff(bEneOff, true, t, s ^ bXor);
      acc += S(<i32>KB_PSQ_MG[wi], <i32>KB_PSQ_EG[wi]) - S(<i32>KB_PSQ_MG[bi], <i32>KB_PSQ_EG[bi]);
    }
    m = bb[9 + t];
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      const wi = wBase + compactOff(wEneOff, true, t, s ^ wFlip);
      const bi = bBase + compactOff(bEneOff, false, t, s ^ bXor);
      acc += S(<i32>KB_PSQ_MG[wi], <i32>KB_PSQ_EG[wi]) - S(<i32>KB_PSQ_MG[bi], <i32>KB_PSQ_EG[bi]);
    }
  }
  return acc;
}

/** records per-color material + PSQT subtotals into scratch[X_EVAL + E_SUB_BASE + ...]; STATS-only */
export function recordPsqParts(wKing: i32, bKing: i32): void {
  if (!isDefined(STATS)) return;
  const bRel = bKing ^ 56;
  const wQs = wQState();
  const bQs = bQState();
  const wkIdx = (wQs << 6) + wKing;
  const bkIdx = (bQs << 6) + bRel;
  let wMg = KING_MG[wKing] + <i32>KB_KING_MG[wkIdx];
  let wEg = KING_EG[wKing] + <i32>KB_KING_EG[wkIdx];
  let bMg = KING_MG[bRel] + <i32>KB_KING_MG[bkIdx];
  let bEg = KING_EG[bRel] + <i32>KB_KING_EG[bkIdx];

  const wBase = STATE_SRC_OFF[wQs] + qBucketOf(wQs, wKing) * STATE_BUCKET_STRIDE[wQs];
  const wEneOff = STATE_ENE_OFF[wQs];
  const wFlip = (wKing & 7) >= 4 ? 7 : 0;
  const bBase = STATE_SRC_OFF[bQs] + qBucketOf(bQs, bRel) * STATE_BUCKET_STRIDE[bQs];
  const bEneOff = STATE_ENE_OFF[bQs];
  const bXor = (bRel & 7) >= 4 ? 63 : 56;

  for (let t = 0; t < 5; t++) {
    const type = t + 1;
    const matMg = MAT_MG[type] + KB_BASE_MG[type];
    const matEg = MAT_EG[type] + KB_BASE_EG[type];
    let m = bb[type];
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      const wi = wBase + compactOff(wEneOff, false, t, s ^ wFlip);
      const bi = bBase + compactOff(bEneOff, true, t, s ^ bXor);
      wMg += matMg + <i32>KB_PSQ_MG[wi];
      wEg += matEg + <i32>KB_PSQ_EG[wi];
      bMg += <i32>KB_PSQ_MG[bi];
      bEg += <i32>KB_PSQ_EG[bi];
    }
    m = bb[8 | type];
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      const wi = wBase + compactOff(wEneOff, true, t, s ^ wFlip);
      const bi = bBase + compactOff(bEneOff, false, t, s ^ bXor);
      wMg += <i32>KB_PSQ_MG[wi];
      wEg += <i32>KB_PSQ_EG[wi];
      bMg += matMg + <i32>KB_PSQ_MG[bi];
      bEg += matEg + <i32>KB_PSQ_EG[bi];
    }
  }
  const wPnp = pnpSideScratch(0) + ppRelSideScratch(0);
  const bPnp = pnpSideScratch(1) + ppRelSideScratch(1);
  wMg += mgOf(wPnp);
  wEg += egOf(wPnp);
  bMg += mgOf(bPnp);
  bEg += egOf(bPnp);
  const base = X_EVAL + E_SUB_BASE + E_SUB_PSQ * 4;
  statSet(base, wMg);
  statSet(base + 1, wEg);
  statSet(base + 2, bMg);
  statSet(base + 3, bEg);
}
