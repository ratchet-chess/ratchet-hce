/**
 * Piece x Piece relative-offset evaluation (PP_REL v2): every pair of non-king, non-pawn pieces {N, B, R, Q}
 * scored by relative rank delta (dr) and absolute file delta (df), after Nalwald 4cb80e3 evaluation.nim
 * pieceRelativePst and Fizbo 814cfb9 eval.cpp O_KP.
 *
 * Uses a compact 1,632-entry zero-mean table (192 OO_SAME + 720 OO_DIFF + 720 exact antisymmetric net OE_DIFF)
 * expanded into a single 32 KB L1-resident SWAR table (PP_TBL) indexed by moving piece type, raw relative piece
 * bits `(p & 3) | ((p >> 1) & 4)`, and signed 0x88 square difference. Lazy evaluation shares `pnp.ts`'s
 * `pnpMove` and 2-bit `pairValid` mask (zero extra `doMove` stores), co-stores its packed sum in the upper 32 bits
 * of `evalCache[slot + 1]`, and fuses piece-captures-piece deltas into one pass over remaining pieces.
 *
 * Rejected: full direct scan on evalCache miss (0.850 SPEED), 16 KB packed (i8, i8) table (0.954 SPEED, unpacking
 * outweighed L1 savings), per-type bitboard inner loops (0.933-0.958 SPEED), 8-16 KB nonPawnKey Zobrist caches
 * (0.909-0.947 SPEED for full OO+OE), own-own-only OO tables (saved ~1.1% SPEED while dropping ~70% of Open/Mid
 * RFP gain and leaving binary threat cliffs high), and unsplit 12-block OE tables (redundant antisymmetric pairs).
 * Feature: Piece-Square_Tables.
 */
import { KING, KNIGHT, MAX_PLY, PAWN, ROOK } from "../../core/constants";
import { bb, board, ply } from "../../core/position";
import { bit } from "../../core/tables";
import {
  PNP_KIND_CASTLE,
  PNP_KIND_EP,
  PNP_KIND_NULL,
  PNP_KIND_PROMO,
  pairValid,
  pnpMove,
} from "./pnp";
import { PP_OE_DIFF_OFF, PP_OO_DIFF_OFF, PP_OO_SAME_OFF, PP_REL_EG, PP_REL_MG } from "./pprel-tables";
import { S } from "./score";

// ---------------------------------------------------------------- static lookup tables and lazy stack

/**
 * Unified 32 KB L1-resident SWAR table: [((pt << 3) | slot3) << 8 | ((dr << 4) | (df_signed + 7))].
 * Indexing by signed 0x88 delta `x(s2) - x(s1) + 119` (`x(s) = s + (s & 56)`) and `slot3 = (p & 3) | ((p >> 1) & 4)`
 * eliminates rank/file unpacking, `abs(df)`, and `p - 2` subtraction inside every pair loop.
 */
const PP_TBL = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 32 * 256, 64));

/** maps a * 4 + b (a < b in 0..3) -> 0..5 */
const DIFF_PAIR_IDX = changetype<StaticArray<i8>>(memory.data(16, 64));

/** per-ply lazy accumulator stack, L1-resident (shared validity bit 1 in pnp.ts `pairValid`) */
const ppRelVal = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + 1), 64));

@inline function ppRaw(idx: i32): i32 {
  return S(<i32>PP_REL_MG[idx], <i32>PP_REL_EG[idx]);
}

/** maps non-pawn piece code `p` in {2..5, 10..13} -> byte offset (slot3 << 10) in PP_TBL */
@inline function relRowOff(p: i32): usize {
  return <usize>((p & 3) | ((p >> 1) & 4)) << 10;
}

// ---------------------------------------------------------------- table initialization and lifecycle

export function initPpRel(): void {
  let k = 0;
  for (let a = 0; a < 4; a++) {
    for (let b = 0; b < 4; b++) {
      DIFF_PAIR_IDX[a * 4 + b] = <i8>(a < b ? k++ : -1);
    }
  }
  for (let t1 = 0; t1 < 4; t1++) {
    for (let t2 = 0; t2 < 4; t2++) {
      // Slot index matches `(pieceCode & 3)`: N(2)->2, B(3)->3, R(4)->0, Q(5)->1
      const s2 = (t2 + 2) & 3;
      const ooDst = ((t1 << 3) | s2) << 8;
      const oeDst = ((t1 << 3) | 4 | s2) << 8;
      for (let dr = 0; dr < 15; dr++) {
        for (let dfs = -7; dfs <= 7; dfs++) {
          const df = abs(dfs);
          const rel = (dr << 4) | (dfs + 7);
          let oo = 0;
          if (t1 == t2) {
            oo = t1 < 3 ? ppRaw(PP_OO_SAME_OFF + t1 * 64 + abs(dr - 7) * 8 + df) : 0;
          } else if (t1 < t2) {
            oo = ppRaw(PP_OO_DIFF_OFF + (<i32>DIFF_PAIR_IDX[t1 * 4 + t2]) * 120 + dr * 8 + df);
          } else {
            oo = ppRaw(PP_OO_DIFF_OFF + (<i32>DIFF_PAIR_IDX[t2 * 4 + t1]) * 120 + (14 - dr) * 8 + df);
          }
          PP_TBL[ooDst | rel] = oo;
          let oe = 0;
          if (t1 < t2) {
            oe = ppRaw(PP_OE_DIFF_OFF + (<i32>DIFF_PAIR_IDX[t1 * 4 + t2]) * 120 + dr * 8 + df);
          } else if (t1 > t2) {
            oe = -ppRaw(PP_OE_DIFF_OFF + (<i32>DIFF_PAIR_IDX[t2 * 4 + t1]) * 120 + dr * 8 + df);
          }
          PP_TBL[oeDst | rel] = oe;
        }
      }
    }
  }
}

/** carries pp-rel accumulator across a null move; validity bit is carried by pnpOnNull() */
@inline export function ppRelOnNull(atPly: i32): void {
  unchecked((ppRelVal[atPly + 1] = unchecked(ppRelVal[atPly])));
}

/** refreshes the root accumulator at `ply` */
export function refreshPpRel(): void {
  const pieces =
    (unchecked(bb[0]) | unchecked(bb[8])) &
    ~(unchecked(bb[PAWN]) | unchecked(bb[8 | PAWN]) | unchecked(bb[KING]) | unchecked(bb[8 | KING]));
  unchecked((ppRelVal[ply] = evalPpRelFull(pieces)));
  unchecked((pairValid[ply] |= 2));
}

/**
 * Returns current ply's cached pp-rel value as raw u32 bits (caller checks validity).
 * Uses `load<u32>` for the same Binaryen 131 `i64.load32_s` fusion bug noted on `pnpCurrentVal`.
 */
@inline export function ppRelCurrentVal(): u32 {
  return load<u32>(changetype<usize>(ppRelVal) + (<usize>ply << 2));
}

/** restores current ply's pp-rel accumulator on an evalCache hit (caller sets bit 1 in pairValid) */
@inline export function ppRelRestoreVal(val: i32): void {
  unchecked((ppRelVal[ply] = val));
}

/** loads a precomputed packed piece x piece sum at ply 0, for the eval bench */
export function setBenchPpRel(packed: i32): void {
  unchecked((ppRelVal[0] = packed));
  unchecked((pairValid[0] |= 2));
}

// ---------------------------------------------------------------- incremental delta helpers

/** net contribution of one opposite-color pair `((c1, pt1, s1), (c2, pt2, s2))` in White's view */
@inline function ppRelOppPair(c1: i32, pt1: i32, s1: i32, pt2: i32, s2: i32): i32 {
  if (pt1 == pt2) return 0;
  const sW = c1 == 0 ? s1 : s2;
  const sB = c1 == 0 ? s2 : s1;
  const tW = c1 == 0 ? pt1 : pt2;
  const tB = c1 == 0 ? pt2 : pt1;
  const rel = sB + (sB & 56) - (sW + (sW & 56)) + 119;
  return unchecked(PP_TBL[(((tW << 3) | 4 | ((tB + 2) & 3)) << 8) | rel]);
}

/** one piece `(us, pt)` at `sq` summed against all current pieces (skipping `skipMask`), White's view */
function pieceVsCurrent(us: i32, pt: i32, sq: i32, skipMask: u64, pieces: u64): i32 {
  const enemySame = unchecked(bb[((us ^ 1) << 3) | (pt + KNIGHT)]);
  let m = pieces & ~enemySame & ~skipMask;
  if (!m) return 0;
  const xSq = sq + (sq & 56);
  const base = changetype<usize>(PP_TBL) + (<usize>pt << 13);
  if (us == 0) {
    const baseSq = base + (<usize>(119 - xSq) << 2);
    let v = 0;
    do {
      const s2 = <i32>ctz(m);
      m &= m - 1;
      v += load<i32>(baseSq + relRowOff(<i32>unchecked(board[s2])) + (<usize>(s2 + (s2 & 56)) << 2));
    } while (m);
    return v;
  }
  const baseSq = base + (<usize>(119 + xSq) << 2);
  let acc = 0;
  do {
    const s2 = <i32>ctz(m);
    m &= m - 1;
    acc += load<i32>(baseSq + relRowOff(<i32>unchecked(board[s2]) ^ 8) - (<usize>(s2 + (s2 & 56)) << 2));
  } while (m);
  return -acc;
}

/** single-pass delta for moving one piece `(us, pt)` from `from` to `to` against other current pieces, White's view */
function pieceMoveDelta(us: i32, pt: i32, from: i32, to: i32, pieces: u64): i32 {
  const enemySame = unchecked(bb[((us ^ 1) << 3) | (pt + KNIGHT)]);
  let m = pieces & ~enemySame & ~bit(to);
  if (!m) return 0;
  const xTo = to + (to & 56);
  const xFr = from + (from & 56);
  const base = changetype<usize>(PP_TBL) + (<usize>pt << 13);
  if (us == 0) {
    const baseTo = base + (<usize>(119 - xTo) << 2);
    const diff = <usize>((xTo - xFr) << 2);
    let v = 0;
    do {
      const s2 = <i32>ctz(m);
      m &= m - 1;
      const ptr = baseTo + relRowOff(<i32>unchecked(board[s2])) + (<usize>(s2 + (s2 & 56)) << 2);
      v += load<i32>(ptr) - load<i32>(ptr + diff);
    } while (m);
    return v;
  }
  const baseTo = base + (<usize>(119 + xTo) << 2);
  const diff = <usize>((xFr - xTo) << 2);
  let acc = 0;
  do {
    const s2 = <i32>ctz(m);
    m &= m - 1;
    const ptr = baseTo + relRowOff(<i32>unchecked(board[s2]) ^ 8) - (<usize>(s2 + (s2 & 56)) << 2);
    acc += load<i32>(ptr) - load<i32>(ptr + diff);
  } while (m);
  return -acc;
}

/** single-pass fused capture delta: piece `(us, pt)` moves `from -> to` and captures `(us ^ 1, capPt)` at `to` */
function pieceCaptureDelta(us: i32, pt: i32, from: i32, to: i32, capPt: i32, pieces: u64): i32 {
  let m = pieces & ~bit(to);
  const opp = ppRelOppPair(us, pt, from, capPt, to);
  if (!m) return -opp;
  const xTo = to + (to & 56);
  const xFr = from + (from & 56);
  const tbl = changetype<usize>(PP_TBL);
  const moveBase = tbl + (<usize>pt << 13);
  const capBase = tbl + (<usize>capPt << 13);
  if (us == 0) {
    const mTo = moveBase + (<usize>(119 - xTo) << 2);
    const mDiff = <usize>((xTo - xFr) << 2);
    const cTo = capBase + (<usize>(119 + xTo) << 2);
    let v = 0;
    do {
      const s2 = <i32>ctz(m);
      m &= m - 1;
      const rW = relRowOff(<i32>unchecked(board[s2]));
      const x2 = <usize>(s2 + (s2 & 56)) << 2;
      const mp = mTo + rW + x2;
      v += load<i32>(mp) - load<i32>(mp + mDiff) + load<i32>(cTo + (rW ^ 4096) - x2);
    } while (m);
    return v - opp;
  }
  const mTo = moveBase + (<usize>(119 + xTo) << 2);
  const mDiff = <usize>((xFr - xTo) << 2);
  const cTo = capBase + (<usize>(119 - xTo) << 2);
  let acc = 0;
  do {
    const s2 = <i32>ctz(m);
    m &= m - 1;
    const rW = relRowOff(<i32>unchecked(board[s2]));
    const x2 = <usize>(s2 + (s2 & 56)) << 2;
    const mp = mTo + (rW ^ 4096) - x2;
    acc += load<i32>(mp) - load<i32>(mp + mDiff) + load<i32>(cTo + rW + x2);
  } while (m);
  return -acc - opp;
}

/** true when a packed move word leaves all N/B/R/Q bitboards identical */
@inline function isPpRelNoop(info: u32): bool {
  const kind = info >> 20;
  if (kind == PNP_KIND_NULL || kind == PNP_KIND_EP) return true;
  if (kind != 0) return false;
  const t = <i32>(info & 7);
  if (t != PAWN && t != KING) return false;
  return <i32>((info >> 16) & 7) < KNIGHT;
}

/** exact single-ply delta from `ply - 1` -> `ply` for any non-promotion move, using post-move `bb[]` */
function applyOnePpRelDelta(info: u32, pieces: u64): i32 {
  const kind = info >> 20;
  if (kind == PNP_KIND_NULL || kind == PNP_KIND_EP) return 0;
  const piece = <i32>(info & 15);
  const from = <i32>((info >> 4) & 63);
  const to = <i32>((info >> 10) & 63);
  const us = piece >> 3;
  if (kind == PNP_KIND_CASTLE) {
    const rf = to > from ? from + 3 : from - 4;
    const rt = to > from ? from + 1 : from - 1;
    return pieceMoveDelta(us, ROOK - KNIGHT, rf, rt, pieces);
  }
  const t = piece & 7;
  const ct = <i32>((info >> 16) & 7);
  if (t == PAWN || t == KING) {
    return ct >= KNIGHT ? -pieceVsCurrent(us ^ 1, ct - KNIGHT, to, 0, pieces) : 0;
  }
  const pt = t - KNIGHT;
  if (ct >= KNIGHT) return pieceCaptureDelta(us, pt, from, to, ct - KNIGHT, pieces);
  return pieceMoveDelta(us, pt, from, to, pieces);
}

// ---------------------------------------------------------------- full scan and lazy resolver

/** full piece x piece sum from the unified 32 KB SWAR table, White's view */
function evalPpRelFull(pieces: u64): i32 {
  const tbl = changetype<usize>(PP_TBL);
  let wPieces = unchecked(bb[0]) & pieces;
  let bPieces = unchecked(bb[8]) & pieces;

  let v = 0;
  while (wPieces) {
    const s1 = <i32>ctz(wPieces);
    wPieces &= wPieces - 1;
    const pt = <i32>unchecked(board[s1]) - KNIGHT;
    const baseS1 = tbl + (<usize>pt << 13) + (<usize>(119 - (s1 + (s1 & 56))) << 2);
    let m2 = wPieces | (bPieces & ~unchecked(bb[8 | (pt + KNIGHT)]));
    while (m2) {
      const s2 = <i32>ctz(m2);
      m2 &= m2 - 1;
      v += load<i32>(baseS1 + relRowOff(<i32>unchecked(board[s2])) + (<usize>(s2 + (s2 & 56)) << 2));
    }
  }
  let accB = 0;
  if (bPieces & (bPieces - 1)) {
    do {
      const s1 = <i32>ctz(bPieces);
      bPieces &= bPieces - 1;
      if (!bPieces) break;
      const pt = (<i32>unchecked(board[s1]) & 7) - KNIGHT;
      const baseS1 = tbl + (<usize>pt << 13) + (<usize>(119 + (s1 + (s1 & 56))) << 2);
      let m2 = bPieces;
      do {
        const s2 = <i32>ctz(m2);
        m2 &= m2 - 1;
        accB += load<i32>(baseS1 + relRowOff(<i32>unchecked(board[s2]) ^ 8) - (<usize>(s2 + (s2 & 56)) << 2));
      } while (m2);
    } while (bPieces);
  }
  return v - accB;
}

/** resolves the packed piece x piece sum at current `ply`, White's view, lazily from ancestor plies */
@inline export function ppRelEval(pieces: u64): i32 {
  const cur = ply;
  if (!(pieces & (pieces - 1))) {
    unchecked((ppRelVal[cur] = 0));
    unchecked((pairValid[cur] |= 2));
    return 0;
  }
  if ((unchecked(pairValid[cur]) & 2) != 0) return unchecked(ppRelVal[cur]);
  return resolvePpRelSlow(cur, pieces);
}

function resolvePpRelSlow(cur: i32, pieces: u64): i32 {
  if (cur > 0) {
    if ((unchecked(pairValid[cur - 1]) & 2) != 0) {
      const info = unchecked(pnpMove[cur - 1]);
      if (isPpRelNoop(info)) {
        const v = unchecked(ppRelVal[cur - 1]);
        unchecked((ppRelVal[cur] = v));
        unchecked((pairValid[cur] |= 2));
        return v;
      }
      if ((info >> 20) != PNP_KIND_PROMO) {
        const v = unchecked(ppRelVal[cur - 1]) + applyOnePpRelDelta(info, pieces);
        unchecked((ppRelVal[cur] = v));
        unchecked((pairValid[cur] |= 2));
        return v;
      }
    } else if (cur >= 2) {
      // Walk up to 8 plies allowing any number of N/B/R/Q-invariant moves and at most one piece-changing non-promo
      const minAnc = cur > 8 ? cur - 8 : 0;
      let anc = cur - 1;
      let changePly = -1;
      let ok = true;
      while (anc >= minAnc) {
        const info = unchecked(pnpMove[anc]);
        if (!isPpRelNoop(info)) {
          if (changePly >= 0 || (info >> 20) == PNP_KIND_PROMO) {
            ok = false;
            break;
          }
          changePly = anc;
        }
        if ((unchecked(pairValid[anc]) & 2) != 0) break;
        anc--;
      }
      if (ok && anc >= minAnc && (unchecked(pairValid[anc]) & 2) != 0) {
        const baseV = unchecked(ppRelVal[anc]);
        const v = changePly < 0 ? baseV : baseV + applyOnePpRelDelta(unchecked(pnpMove[changePly]), pieces);
        const split = changePly < 0 ? cur : changePly;
        for (let k = anc + 1; k <= split; k++) {
          unchecked((ppRelVal[k] = baseV));
          unchecked((pairValid[k] |= 2));
        }
        for (let k = split + 1; k <= cur; k++) {
          unchecked((ppRelVal[k] = v));
          unchecked((pairValid[k] |= 2));
        }
        return v;
      }
    }
  }
  const v = evalPpRelFull(pieces);
  unchecked((ppRelVal[cur] = v));
  unchecked((pairValid[cur] |= 2));
  if (cur > 0 && (unchecked(pairValid[cur - 1]) & 2) == 0) {
    const info = unchecked(pnpMove[cur - 1]);
    if (isPpRelNoop(info)) {
      unchecked((ppRelVal[cur - 1] = v));
      unchecked((pairValid[cur - 1] |= 2));
    } else if ((info >> 20) != PNP_KIND_PROMO) {
      unchecked((ppRelVal[cur - 1] = v - applyOnePpRelDelta(info, pieces)));
      unchecked((pairValid[cur - 1] |= 2));
    }
  }
  return v;
}

// ---------------------------------------------------------------- scratch and explain attribution

/**
 * Uncached piece x piece contribution of one piece `(us, pt, sq)`, in `us`'s own view, for `explain` attribution.
 * Splits both own-own and antisymmetric opposite-color pairs 50/50 by canonical ordering so per-piece sums equal
 * `ppRelScratch()` exactly and stay color-symmetric even on odd entries.
 */
export function ppRelPieceScratch(us: i32, pt: i32, sq: i32): i32 {
  const o = us << 3;
  const t = o ^ 8;
  const vflip = us == 0 ? 0 : 56;
  const s1 = sq ^ vflip;
  const r1 = s1 >> 3;
  const f1 = s1 & 7;
  let mg = 0;
  let eg = 0;

  for (let t2 = 0; t2 < 4; t2++) {
    if (pt == t2 && pt == 3) continue;
    let m = bb[o | (t2 + KNIGHT)];
    while (m) {
      const sq2 = <i32>ctz(m);
      m &= m - 1;
      if (sq2 == sq) continue;
      const s2 = sq2 ^ vflip;
      let idx = 0;
      if (pt == t2) {
        idx = PP_OO_SAME_OFF + pt * 64 + abs((s2 >> 3) - r1) * 8 + abs((s2 & 7) - f1);
      } else {
        const a = pt < t2 ? pt : t2;
        const b = pt < t2 ? t2 : pt;
        const sa = pt < t2 ? s1 : s2;
        const sb = pt < t2 ? s2 : s1;
        idx =
          PP_OO_DIFF_OFF +
          (<i32>DIFF_PAIR_IDX[a * 4 + b]) * 120 +
          ((sb >> 3) - (sa >> 3) + 7) * 8 +
          abs((sb & 7) - (sa & 7));
      }
      const pm = <i32>PP_REL_MG[idx];
      const pe = <i32>PP_REL_EG[idx];
      const first = pt < t2 || (pt == t2 && s1 < s2);
      mg += first ? pm >> 1 : pm - (pm >> 1);
      eg += first ? pe >> 1 : pe - (pe >> 1);
    }
  }
  for (let t2 = 0; t2 < 4; t2++) {
    if (pt == t2) continue;
    let m = bb[t | (t2 + KNIGHT)];
    if (!m) continue;
    const a = pt < t2 ? pt : t2;
    const b = pt < t2 ? t2 : pt;
    const pOff = PP_OE_DIFF_OFF + (<i32>DIFF_PAIR_IDX[a * 4 + b]) * 120;
    const smaller = pt < t2;
    do {
      const sq2 = <i32>ctz(m);
      m &= m - 1;
      const sW = us == 0 ? sq : sq2;
      const sB = us == 0 ? sq2 : sq;
      const idx = pOff + ((sB >> 3) - (sW >> 3) + 7) * 8 + abs((sB & 7) - (sW & 7));
      const pm = <i32>PP_REL_MG[idx];
      const pe = <i32>PP_REL_EG[idx];
      mg += smaller ? pm >> 1 : -(pm - (pm >> 1));
      eg += smaller ? pe >> 1 : -(pe - (pe >> 1));
    } while (m);
  }
  return S(mg, eg);
}

/** uncached piece x piece sum for one color `us`, in `us`'s own view, matching `ppRelPieceScratch` */
export function ppRelSideScratch(us: i32): i32 {
  const o = us << 3;
  let v = 0;
  for (let pt = 0; pt < 4; pt++) {
    let m = bb[o | (pt + KNIGHT)];
    while (m) {
      const s = <i32>ctz(m);
      m &= m - 1;
      v += ppRelPieceScratch(us, pt, s);
    }
  }
  return v;
}

/** uncached piece x piece sum, White's view, for evaluateScratch() and gates */
export function ppRelScratch(): i32 {
  return ppRelSideScratch(0) - ppRelSideScratch(1);
}
