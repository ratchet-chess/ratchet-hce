/**
 * Piece x Piece relative-offset evaluation (pp-rel): every pair of non-king, non-pawn pieces {N, B, R, Q} scored
 * by relative rank delta (dr) and absolute file delta (df), after Nalwald 4cb80e3 evaluation.nim pieceRelativePst
 * and Fizbo 814cfb9 eval.cpp O_KP.
 *
 * Pre-combines own-own and net White-Black opposite-color perspectives into a single 16 KB L1-resident SWAR table
 * (PP_TBL, indexed by moving piece type, relative target piece code, and (dr, |df|)) and evaluates lazily from
 * pnp.ts's shared packed per-ply move stack (evalCache co-stores both pnp and pp-rel sums in its 64-bit payload):
 * pawn quiets, king quiets, en passant, and null moves carry zero delta and skip straight across multiple plies;
 * single piece-changing moves scan one merged non-pawn bitboard via board[s2] with bit-arithmetic row offsets
 * before falling back to a full scan with parent back-propagation.
 *
 * Rejected: full direct pair rescan on every evalCache miss, 40 KB separate White/Black tables with a 4 KB REL_OFF
 * table (0.922 SPEED), 128 KB nonPawnKey Zobrist cache (0.920-0.925 SPEED), u64 F_ABS_PACK + 2-move replay
 * (0.914-0.924 SPEED), absolute square-by-square piece-pair tables (64x larger), and unsplit own-enemy same-type
 * pairs (cancels identically across colors).
 * Feature: Piece-Square_Tables.
 */
import { KING, KNIGHT, MAX_PLY, PAWN, ROOK } from "../../core/constants";
import { bb, board, ply } from "../../core/position";
import { bit } from "../../core/tables";
import { PNP_KIND_CASTLE, PNP_KIND_EP, PNP_KIND_NULL, PNP_KIND_PROMO, pnpMove } from "./pnp";
import {
  PP_OE_DIFF_OFF,
  PP_OE_SAME_OFF,
  PP_OO_DIFF_OFF,
  PP_OO_SAME_OFF,
  PP_REL_EG,
  PP_REL_MG,
} from "./pprel-tables";
import { S } from "./score";

// ---------------------------------------------------------------- static lookup tables and lazy stack

/**
 * Unified 16 KB L1-resident SWAR table: [((pt << 3) | slot3) << 7 | (dr << 3) | df].
 * slot3 = 0..3 holds own-own pairs (White's own-view sign; negated for Black with dr flipped);
 * slot3 = 4..7 holds net White-Black opposite-color diff-type pairs (t2 != pt, antisymmetric under swap)
 * and same-type half-board contrast (OE_SAME[pt, 1] - OE_SAME[pt, 0]) in the diagonal slot (t2 == pt).
 */
const PP_TBL = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 32 * 128, 64));

/** maps a * 4 + b (a < b in 0..3) -> 0..5 */
const DIFF_OO_IDX = changetype<StaticArray<i8>>(memory.data(16, 64));

/** per-ply lazy accumulator stack, L1-resident */
const ppRelVal = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + 1), 64));
const ppRelValid = changetype<StaticArray<u8>>(memory.data(MAX_PLY + 1, 64));

@inline function ppRaw(idx: i32): i32 {
  return S(<i32>PP_REL_MG[idx], <i32>PP_REL_EG[idx]);
}

@inline function diffOeIdx(a: i32, b: i32): i32 {
  return a * 3 + (b > a ? b - 1 : b);
}

/** maps relative non-pawn piece code `p = board[s] ^ (us << 3)` in {2..5, 10..13} -> byte offset (slot3 << 9) */
@inline function relPieceRowOff(p: i32): usize {
  return <usize>(((p - 2) & 3) | ((p >> 1) & 4)) << 9;
}

// ---------------------------------------------------------------- table initialization and lifecycle

export function initPpRel(): void {
  let kOo = 0;
  for (let a = 0; a < 4; a++) {
    for (let b = 0; b < 4; b++) {
      DIFF_OO_IDX[a * 4 + b] = <i8>(a < b ? kOo++ : -1);
    }
  }
  for (let t1 = 0; t1 < 4; t1++) {
    for (let t2 = 0; t2 < 4; t2++) {
      const ooDst = ((t1 << 3) | t2) << 7;
      const oeDst = ((t1 << 3) | 4 | t2) << 7;
      for (let dr = 0; dr < 15; dr++) {
        for (let df = 0; df < 8; df++) {
          const rel = (dr << 3) | df;
          let oo = 0;
          if (t1 == t2) {
            oo = ppRaw(PP_OO_SAME_OFF + t1 * 64 + abs(dr - 7) * 8 + df);
          } else if (t1 < t2) {
            const pIdx = <i32>DIFF_OO_IDX[t1 * 4 + t2];
            oo = ppRaw(PP_OO_DIFF_OFF + pIdx * 120 + dr * 8 + df);
          } else {
            const pIdx = <i32>DIFF_OO_IDX[t2 * 4 + t1];
            oo = ppRaw(PP_OO_DIFF_OFF + pIdx * 120 + (14 - dr) * 8 + df);
          }
          PP_TBL[ooDst | rel] = oo;
          if (t1 != t2) {
            PP_TBL[oeDst | rel] =
              ppRaw(PP_OE_DIFF_OFF + diffOeIdx(t1, t2) * 120 + dr * 8 + df) -
              ppRaw(PP_OE_DIFF_OFF + diffOeIdx(t2, t1) * 120 + dr * 8 + df);
          } else {
            PP_TBL[oeDst | rel] =
              ppRaw(PP_OE_SAME_OFF + (t1 * 2 + 1) * 120 + dr * 8 + df) -
              ppRaw(PP_OE_SAME_OFF + (t1 * 2 + 0) * 120 + dr * 8 + df);
          }
        }
      }
    }
  }
}

/** clears child ply's validity on a move transition; called alongside pnpOnMove() */
@inline export function ppRelOnMove(atPly: i32): void {
  unchecked((ppRelValid[atPly + 1] = 0));
}

/** carries validity across a null move; called alongside pnpOnNull() */
@inline export function ppRelOnNull(atPly: i32): void {
  unchecked((ppRelVal[atPly + 1] = unchecked(ppRelVal[atPly])));
  unchecked((ppRelValid[atPly + 1] = unchecked(ppRelValid[atPly])));
}

/** refreshes the root accumulator at `ply` */
export function refreshPpRel(): void {
  unchecked((ppRelVal[ply] = evalPpRelFull()));
  unchecked((ppRelValid[ply] = 1));
}

/** returns true when current ply's pp-rel accumulator is valid */
@inline export function ppRelIsValid(): bool {
  return unchecked(ppRelValid[ply]) != 0;
}

/** returns current ply's cached pp-rel value (caller checks validity) */
@inline export function ppRelCurrentVal(): i32 {
  return unchecked(ppRelVal[ply]);
}

/** restores current ply's pp-rel accumulator on an evalCache hit */
@inline export function ppRelRestoreVal(val: i32): void {
  const cur = ply;
  unchecked((ppRelVal[cur] = val));
  unchecked((ppRelValid[cur] = 1));
}

/** loads a precomputed packed piece x piece sum at ply 0, for the eval bench */
export function setBenchPpRel(packed: i32): void {
  unchecked((ppRelVal[0] = packed));
  unchecked((ppRelValid[0] = 1));
}

// ---------------------------------------------------------------- incremental delta helpers

/** net contribution of one opposite-color pair `((c1, pt1, s1), (c2, pt2, s2))` in White's view */
@inline function ppRelOppPair(c1: i32, pt1: i32, s1: i32, pt2: i32, s2: i32): i32 {
  const sW = c1 == 0 ? s1 : s2;
  const sB = c1 == 0 ? s2 : s1;
  const tW = c1 == 0 ? pt1 : pt2;
  const tB = c1 == 0 ? pt2 : pt1;
  const rel = (((sB >> 3) - (sW >> 3) + 7) << 3) | abs((sB & 7) - (sW & 7));
  const v = unchecked(PP_TBL[(((tW << 3) | 4 | tB) << 7) | rel]);
  if (tW != tB) return v;
  const h = (sW >= 32 ? 1 : 0) - (sB < 32 ? 1 : 0);
  return h == 0 ? 0 : h > 0 ? v : -v;
}

/**
 * One piece `(us, pt)` at `sq` summed against all current non-pawn/non-king pieces (skipping `skipMask`), White's view.
 */
function pieceVsCurrent(us: i32, pt: i32, sq: i32, skipMask: u64): i32 {
  const o = us << 3;
  const t = o ^ 8;
  const notSkip = ~skipMask;
  const base = changetype<usize>(PP_TBL) + (<usize>pt << 12);
  const f1 = sq & 7;
  const enemySame = unchecked(bb[t | (pt + KNIGHT)]);

  let m =
    ((unchecked(bb[0]) | unchecked(bb[8])) &
      ~(unchecked(bb[PAWN]) | unchecked(bb[8 | PAWN]) | unchecked(bb[KING]) | unchecked(bb[8 | KING]) | enemySame)) &
    notSkip;
  let v = 0;
  if (us == 0) {
    const r7 = 7 - (sq >> 3);
    while (m) {
      const s2 = <i32>ctz(m);
      m &= m - 1;
      const row = base + relPieceRowOff(<i32>unchecked(board[s2]));
      const rel = ((r7 + (s2 >> 3)) << 3) | abs((s2 & 7) - f1);
      v += load<i32>(row + (<usize>rel << 2));
    }
    const hi = sq >= 32;
    let ms = enemySame & (hi ? 0xffffffff00000000 : 0x00000000ffffffff) & notSkip;
    if (ms) {
      const sameRow = base + (<usize>(4 | pt) << 9);
      let sAcc = 0;
      do {
        const s2 = <i32>ctz(ms);
        ms &= ms - 1;
        const rel = ((r7 + (s2 >> 3)) << 3) | abs((s2 & 7) - f1);
        sAcc += load<i32>(sameRow + (<usize>rel << 2));
      } while (ms);
      v += hi ? sAcc : -sAcc;
    }
  } else {
    const r7 = 7 + (sq >> 3);
    let acc = 0;
    while (m) {
      const s2 = <i32>ctz(m);
      m &= m - 1;
      const row = base + relPieceRowOff(<i32>unchecked(board[s2]) ^ 8);
      const rel = ((r7 - (s2 >> 3)) << 3) | abs((s2 & 7) - f1);
      acc += load<i32>(row + (<usize>rel << 2));
    }
    v = -acc;
    const hi = sq >= 32;
    let ms = enemySame & (hi ? 0xffffffff00000000 : 0x00000000ffffffff) & notSkip;
    if (ms) {
      const sameRow = base + (<usize>(4 | pt) << 9);
      let sAcc = 0;
      do {
        const s2 = <i32>ctz(ms);
        ms &= ms - 1;
        const rel = ((r7 - (s2 >> 3)) << 3) | abs((s2 & 7) - f1);
        sAcc += load<i32>(sameRow + (<usize>rel << 2));
      } while (ms);
      v += hi ? sAcc : -sAcc;
    }
  }
  return v;
}

/**
 * Single-pass delta for moving one piece `(us, pt)` from `from` to `to` against all other current pieces, White's view.
 */
function pieceMoveDelta(us: i32, pt: i32, from: i32, to: i32): i32 {
  const t = (us ^ 1) << 3;
  const notTo = ~bit(to);
  const base = changetype<usize>(PP_TBL) + (<usize>pt << 12);
  const toF = to & 7;
  const frF = from & 7;
  const enemySame = unchecked(bb[t | (pt + KNIGHT)]);

  let m =
    ((unchecked(bb[0]) | unchecked(bb[8])) &
      ~(unchecked(bb[PAWN]) | unchecked(bb[8 | PAWN]) | unchecked(bb[KING]) | unchecked(bb[8 | KING]) | enemySame)) &
    notTo;
  let v = 0;
  if (us == 0) {
    const toR7 = 7 - (to >> 3);
    const frR7 = 7 - (from >> 3);
    while (m) {
      const s2 = <i32>ctz(m);
      m &= m - 1;
      const row = base + relPieceRowOff(<i32>unchecked(board[s2]));
      const r2 = s2 >> 3;
      const f2 = s2 & 7;
      const relTo = ((toR7 + r2) << 3) | abs(f2 - toF);
      const relFr = ((frR7 + r2) << 3) | abs(f2 - frF);
      v += load<i32>(row + (<usize>relTo << 2)) - load<i32>(row + (<usize>relFr << 2));
    }
    const eSame = enemySame & notTo;
    if (eSame) {
      const sameRow = base + (<usize>(4 | pt) << 9);
      const hiTo = to >= 32;
      let mt = eSame & (hiTo ? 0xffffffff00000000 : 0x00000000ffffffff);
      if (mt) {
        let sAcc = 0;
        do {
          const s2 = <i32>ctz(mt);
          mt &= mt - 1;
          const rel = ((toR7 + (s2 >> 3)) << 3) | abs((s2 & 7) - toF);
          sAcc += load<i32>(sameRow + (<usize>rel << 2));
        } while (mt);
        v += hiTo ? sAcc : -sAcc;
      }
      const hiFr = from >= 32;
      let mf = eSame & (hiFr ? 0xffffffff00000000 : 0x00000000ffffffff);
      if (mf) {
        let sAcc = 0;
        do {
          const s2 = <i32>ctz(mf);
          mf &= mf - 1;
          const rel = ((frR7 + (s2 >> 3)) << 3) | abs((s2 & 7) - frF);
          sAcc += load<i32>(sameRow + (<usize>rel << 2));
        } while (mf);
        v -= hiFr ? sAcc : -sAcc;
      }
    }
  } else {
    const toR7 = 7 + (to >> 3);
    const frR7 = 7 + (from >> 3);
    let acc = 0;
    while (m) {
      const s2 = <i32>ctz(m);
      m &= m - 1;
      const row = base + relPieceRowOff(<i32>unchecked(board[s2]) ^ 8);
      const r2 = s2 >> 3;
      const f2 = s2 & 7;
      const relTo = ((toR7 - r2) << 3) | abs(f2 - toF);
      const relFr = ((frR7 - r2) << 3) | abs(f2 - frF);
      acc += load<i32>(row + (<usize>relTo << 2)) - load<i32>(row + (<usize>relFr << 2));
    }
    v = -acc;
    const eSame = enemySame & notTo;
    if (eSame) {
      const sameRow = base + (<usize>(4 | pt) << 9);
      const hiTo = to >= 32;
      let mt = eSame & (hiTo ? 0xffffffff00000000 : 0x00000000ffffffff);
      if (mt) {
        let sAcc = 0;
        do {
          const s2 = <i32>ctz(mt);
          mt &= mt - 1;
          const rel = ((toR7 - (s2 >> 3)) << 3) | abs((s2 & 7) - toF);
          sAcc += load<i32>(sameRow + (<usize>rel << 2));
        } while (mt);
        v += hiTo ? sAcc : -sAcc;
      }
      const hiFr = from >= 32;
      let mf = eSame & (hiFr ? 0xffffffff00000000 : 0x00000000ffffffff);
      if (mf) {
        let sAcc = 0;
        do {
          const s2 = <i32>ctz(mf);
          mf &= mf - 1;
          const rel = ((frR7 - (s2 >> 3)) << 3) | abs((s2 & 7) - frF);
          sAcc += load<i32>(sameRow + (<usize>rel << 2));
        } while (mf);
        v -= hiFr ? sAcc : -sAcc;
      }
    }
  }
  return v;
}

/** true when a packed move word leaves all N/B/R/Q bitboards identical */
@inline function isPpRelNoop(info: u32): bool {
  const kind = info >> 20;
  if (kind == PNP_KIND_NULL || kind == PNP_KIND_EP) return true;
  if (kind != 0) return false;
  const t = <i32>(info & 7);
  if (t != PAWN && t != KING) return false;
  const ct = <i32>((info >> 16) & 7);
  return ct < KNIGHT;
}

/** exact single-ply delta from `ply - 1` -> `ply` for any non-promotion move, using post-move `bb[]` */
function applyOnePpRelDelta(info: u32): i32 {
  const kind = info >> 20;
  if (kind == PNP_KIND_NULL || kind == PNP_KIND_EP) return 0;
  const piece = <i32>(info & 15);
  const from = <i32>((info >> 4) & 63);
  const to = <i32>((info >> 10) & 63);
  const us = piece >> 3;
  if (kind == PNP_KIND_CASTLE) {
    const rf = to > from ? from + 3 : from - 4;
    const rt = to > from ? from + 1 : from - 1;
    return pieceMoveDelta(us, ROOK - KNIGHT, rf, rt);
  }
  const t = piece & 7;
  const ct = <i32>((info >> 16) & 7);
  if (t == PAWN || t == KING) {
    return ct >= KNIGHT ? -pieceVsCurrent(us ^ 1, ct - KNIGHT, to, 0) : 0;
  }
  const pt = t - KNIGHT;
  let d = pieceMoveDelta(us, pt, from, to);
  if (ct >= KNIGHT) {
    const capPt = ct - KNIGHT;
    d -= pieceVsCurrent(us ^ 1, capPt, to, bit(to)) + ppRelOppPair(us, pt, from, capPt, to);
  }
  return d;
}

// ---------------------------------------------------------------- full scan and lazy resolver

/** full piece x piece sum from the unified 16 KB SWAR table, White's view */
function evalPpRelFull(): i32 {
  const tblBase = changetype<usize>(PP_TBL);
  let wPieces = unchecked(bb[0]) & ~(unchecked(bb[PAWN]) | unchecked(bb[KING]));
  let bPieces = unchecked(bb[8]) & ~(unchecked(bb[8 | PAWN]) | unchecked(bb[8 | KING]));
  let v = 0;

  // White own-own + all White-vs-Black pairs
  while (wPieces) {
    const s1 = <i32>ctz(wPieces);
    wPieces &= wPieces - 1;
    const pt = <i32>unchecked(board[s1]) - KNIGHT;
    const base = tblBase + (<usize>pt << 12);
    const r7 = 7 - (s1 >> 3);
    const f1 = s1 & 7;
    const enemySame = unchecked(bb[8 | (pt + KNIGHT)]);
    let m2 = wPieces | (bPieces & ~enemySame);
    while (m2) {
      const s2 = <i32>ctz(m2);
      m2 &= m2 - 1;
      const row = base + relPieceRowOff(<i32>unchecked(board[s2]));
      const rel = ((r7 + (s2 >> 3)) << 3) | abs((s2 & 7) - f1);
      v += load<i32>(row + (<usize>rel << 2));
    }
    if (enemySame) {
      const hi = s1 >= 32;
      let ms = enemySame & (hi ? 0xffffffff00000000 : 0x00000000ffffffff);
      if (ms) {
        const sameRow = base + (<usize>(4 | pt) << 9);
        let sAcc = 0;
        do {
          const s2 = <i32>ctz(ms);
          ms &= ms - 1;
          const rel = ((r7 + (s2 >> 3)) << 3) | abs((s2 & 7) - f1);
          sAcc += load<i32>(sameRow + (<usize>rel << 2));
        } while (ms);
        v += hi ? sAcc : -sAcc;
      }
    }
  }

  // Black own-own pairs (negated into White's view)
  let accB = 0;
  while (bPieces) {
    const s1 = <i32>ctz(bPieces);
    bPieces &= bPieces - 1;
    const pt = (<i32>unchecked(board[s1]) & 7) - KNIGHT;
    const base = tblBase + (<usize>pt << 12);
    const r7 = 7 + (s1 >> 3);
    const f1 = s1 & 7;
    let m2 = bPieces;
    while (m2) {
      const s2 = <i32>ctz(m2);
      m2 &= m2 - 1;
      const row = base + relPieceRowOff(<i32>unchecked(board[s2]) ^ 8);
      const rel = ((r7 - (s2 >> 3)) << 3) | abs((s2 & 7) - f1);
      accB += load<i32>(row + (<usize>rel << 2));
    }
  }
  return v - accB;
}

/** resolves the packed piece x piece sum at current `ply`, White's view, lazily from ancestor plies */
@inline export function ppRelEval(pieces: u64): i32 {
  const cur = ply;
  if (!(pieces & (pieces - 1))) {
    unchecked((ppRelVal[cur] = 0));
    unchecked((ppRelValid[cur] = 1));
    return 0;
  }
  if (unchecked(ppRelValid[cur]) != 0) return unchecked(ppRelVal[cur]);
  return resolvePpRelSlow(cur);
}

function resolvePpRelSlow(cur: i32): i32 {
  if (cur > 0) {
    // Fast path: parent ply valid (most evalCache misses in search)
    if (unchecked(ppRelValid[cur - 1]) != 0) {
      const info = unchecked(pnpMove[cur - 1]);
      if (isPpRelNoop(info)) {
        const v = unchecked(ppRelVal[cur - 1]);
        unchecked((ppRelVal[cur] = v));
        unchecked((ppRelValid[cur] = 1));
        return v;
      }
      if ((info >> 20) != PNP_KIND_PROMO) {
        const v = unchecked(ppRelVal[cur - 1]) + applyOnePpRelDelta(info);
        unchecked((ppRelVal[cur] = v));
        unchecked((ppRelValid[cur] = 1));
        return v;
      }
    } else if (cur >= 2) {
      // Walk up to 8 plies allowing any number of N/B/R/Q-invariant moves and at most one piece-changing non-promo move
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
        if (unchecked(ppRelValid[anc]) != 0) break;
        anc--;
      }
      if (ok && anc >= minAnc && unchecked(ppRelValid[anc]) != 0) {
        const baseV = unchecked(ppRelVal[anc]);
        const v = changePly < 0 ? baseV : baseV + applyOnePpRelDelta(unchecked(pnpMove[changePly]));
        const split = changePly < 0 ? cur : changePly;
        for (let k = anc + 1; k <= split; k++) {
          unchecked((ppRelVal[k] = baseV));
          unchecked((ppRelValid[k] = 1));
        }
        for (let k = split + 1; k <= cur; k++) {
          unchecked((ppRelVal[k] = v));
          unchecked((ppRelValid[k] = 1));
        }
        return v;
      }
    }
  }
  const v = evalPpRelFull();
  unchecked((ppRelVal[cur] = v));
  unchecked((ppRelValid[cur] = 1));
  if (cur > 0 && unchecked(ppRelValid[cur - 1]) == 0) {
    const info = unchecked(pnpMove[cur - 1]);
    if (isPpRelNoop(info)) {
      unchecked((ppRelVal[cur - 1] = v));
      unchecked((ppRelValid[cur - 1] = 1));
    } else if ((info >> 20) != PNP_KIND_PROMO) {
      unchecked((ppRelVal[cur - 1] = v - applyOnePpRelDelta(info)));
      unchecked((ppRelValid[cur - 1] = 1));
    }
  }
  return v;
}

// ---------------------------------------------------------------- scratch and explain attribution

/** uncached piece x piece contribution of one piece `(us, pt, sq)`, in `us`'s own view, for explain attribution */
export function ppRelPieceScratch(us: i32, pt: i32, sq: i32): i32 {
  const o = us << 3;
  const t = o ^ 8;
  const vflip = us == 0 ? 0 : 56;
  const s1 = sq ^ vflip;
  const r1 = s1 >> 3;
  const f1 = s1 & 7;
  const ownHalf = r1 >= 4 ? 1 : 0;
  let mg = 0;
  let eg = 0;

  // Own-own pairs: split 50/50 by canonical ordering so per-piece sum equals ppRelSideScratch(us) exactly
  for (let t2 = 0; t2 < 4; t2++) {
    let m = bb[o | (t2 + KNIGHT)];
    while (m) {
      const sq2 = <i32>ctz(m);
      m &= m - 1;
      if (sq2 == sq) continue;
      const s2 = sq2 ^ vflip;
      let idx = 0;
      if (pt == t2) {
        const dr = abs((s2 >> 3) - r1);
        const df = abs((s2 & 7) - f1);
        idx = PP_OO_SAME_OFF + pt * 64 + dr * 8 + df;
      } else {
        const a = pt < t2 ? pt : t2;
        const b = pt < t2 ? t2 : pt;
        const sa = pt < t2 ? s1 : s2;
        const sb = pt < t2 ? s2 : s1;
        const dr = (sb >> 3) - (sa >> 3) + 7;
        const df = abs((sb & 7) - (sa & 7));
        idx = PP_OO_DIFF_OFF + (<i32>DIFF_OO_IDX[a * 4 + b]) * 120 + dr * 8 + df;
      }
      const pm = <i32>PP_REL_MG[idx];
      const pe = <i32>PP_REL_EG[idx];
      const first = pt < t2 || (pt == t2 && s1 < s2);
      mg += first ? pm >> 1 : pm - (pm >> 1);
      eg += first ? pe >> 1 : pe - (pe >> 1);
    }
  }
  // Own-enemy pairs
  for (let t2 = 0; t2 < 4; t2++) {
    let m = bb[t | (t2 + KNIGHT)];
    while (m) {
      const s2 = <i32>ctz(m) ^ vflip;
      m &= m - 1;
      const dr = (s2 >> 3) - r1 + 7;
      const df = abs((s2 & 7) - f1);
      const idx =
        pt != t2
          ? PP_OE_DIFF_OFF + diffOeIdx(pt, t2) * 120 + dr * 8 + df
          : PP_OE_SAME_OFF + (pt * 2 + ownHalf) * 120 + dr * 8 + df;
      mg += <i32>PP_REL_MG[idx];
      eg += <i32>PP_REL_EG[idx];
    }
  }
  return S(mg, eg);
}

/** uncached piece x piece sum for one color `us`, in `us`'s own view, reading PP_REL_MG/EG directly */
export function ppRelSideScratch(us: i32): i32 {
  const o = us << 3;
  const t = o ^ 8;
  const vflip = us == 0 ? 0 : 56;
  let v = 0;

  for (let t1 = 0; t1 < 4; t1++) {
    let m1 = bb[o | (t1 + KNIGHT)];
    while (m1) {
      const s1 = <i32>ctz(m1) ^ vflip;
      m1 &= m1 - 1;
      const r1 = s1 >> 3;
      const f1 = s1 & 7;
      const ownHalf = r1 >= 4 ? 1 : 0;

      // Same-type own-own (remaining bits in m1)
      let ms = m1;
      while (ms) {
        const s2 = <i32>ctz(ms) ^ vflip;
        ms &= ms - 1;
        const dr = abs((s2 >> 3) - r1);
        const df = abs((s2 & 7) - f1);
        v += ppRaw(PP_OO_SAME_OFF + t1 * 64 + dr * 8 + df);
      }
      // Higher-type own-own (t1 < t2)
      for (let t2 = t1 + 1; t2 < 4; t2++) {
        let m2 = bb[o | (t2 + KNIGHT)];
        const pIdx = <i32>DIFF_OO_IDX[t1 * 4 + t2];
        while (m2) {
          const s2 = <i32>ctz(m2) ^ vflip;
          m2 &= m2 - 1;
          const dr = (s2 >> 3) - r1 + 7;
          const df = abs((s2 & 7) - f1);
          v += ppRaw(PP_OO_DIFF_OFF + pIdx * 120 + dr * 8 + df);
        }
      }
      // Own-enemy
      for (let t2 = 0; t2 < 4; t2++) {
        let m2 = bb[t | (t2 + KNIGHT)];
        while (m2) {
          const s2 = <i32>ctz(m2) ^ vflip;
          m2 &= m2 - 1;
          const dr = (s2 >> 3) - r1 + 7;
          const df = abs((s2 & 7) - f1);
          const idx =
            t1 != t2
              ? PP_OE_DIFF_OFF + diffOeIdx(t1, t2) * 120 + dr * 8 + df
              : PP_OE_SAME_OFF + (t1 * 2 + ownHalf) * 120 + dr * 8 + df;
          v += ppRaw(idx);
        }
      }
    }
  }
  return v;
}

/** uncached piece x piece sum, White's view, for evaluateScratch() and gates */
export function ppRelScratch(): i32 {
  return ppRelSideScratch(0) - ppRelSideScratch(1);
}
