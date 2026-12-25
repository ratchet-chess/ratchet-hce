/**
 * Piece x Pawn evaluation (pnp-pmir): every non-king piece {N, B, R, Q} scored against all own and enemy pawns on
 * ranks 2-7, horizontally mirrored to the piece's own half-board (files a-d), after Fizbo 814cfb9 eval.cpp O_KP
 * and Nalwald 4cb80e3 evaluation.nim pieceRelativePst.
 *
 * Evaluated lazily from the ply move stack (state.ts records only a packed move word in doMove and clears the child
 * ply's valid bit, while evalCache co-stores the packed pnp sum so evalCache hits keep the accumulator warm): on an
 * evalCache miss, a single-ply move updates only the moved piece against pawns (from piece-major PNP_SWAR, 64 KB) or
 * the moved pawn against non-pawn pieces (from transposed pawn-major PNP_BY_PAWN, 96 KB), and up to four consecutive
 * non-pawn plies replay against unchanged pawns before falling back to a full refresh with parent back-propagation.
 *
 * Rejected: full direct rescan on every eval miss, per-side (pawnKey, nonPawnKey) Zobrist caches (high miss rate on
 * piece moves and cache thrashing), 64-slot pawn-keyed lazy piece memo (excessive pawn-slot evictions),
 * own-king-mirrored pnp-kmir (twice the WASM table bytes and king-crossing refresh), and dropping queens
 * (pnp-pmir-NBR, trailing on early-MG slices).
 * Features: Piece-Square_Tables, Pawn_Structure.
 */
import { BISHOP, KING, KNIGHT, MAX_PLY, PAWN, QUEEN, ROOK } from "../../core/constants";
import { bb, ply } from "../../core/position";
import { PNP_EG, PNP_MG } from "./pnp-tables";
import { S } from "./score";

/**
 * Compact piece-major SWAR (mg, eg) table: [((type << 5) | pIdx32) << 7 | (isEne << 6) | relPawnSq], 64 KB total.
 * Ranks 2-7 occupy slots 8..55 directly (eliminating -7 bias), and slot 0 is 0 for 2-wide unrolled u64 byte loads.
 */
const PNP_SWAR = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 4 * 32 * 2 * 64, 64));

/**
 * Transposed pawn-major SWAR (mg, eg) table for pawn moves/captures: [((isEne * 48 + pIdx48) << 8) | (pt << 6) | relS],
 * 96 KB total; all pieces of one color read one contiguous 1 KB block per moved pawn with zero mirroring math.
 */
const PNP_BY_PAWN = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2 * 48 * 4 * 64, 64));

/** per-ply lazy accumulator stack, L1-resident (1.2 KB total); pairValid bit 0 = pnp, bit 1 = ppRel */
const pnpVal = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + 1), 64));
export const pairValid = changetype<StaticArray<u8>>(memory.data(MAX_PLY + 1, 64));
/** packed move transition from ply k -> k+1: piece(0..3) | from(4..9) | to(10..15) | captured(16..19) | kind(20..22) */
export const pnpMove = changetype<StaticArray<u32>>(memory.data(sizeof<u32>() * (MAX_PLY + 1), 64));

export const PNP_KIND_NORMAL: u32 = 0;
export const PNP_KIND_CASTLE: u32 = 1;
export const PNP_KIND_EP: u32 = 2;
export const PNP_KIND_PROMO: u32 = 3;
export const PNP_KIND_NULL: u32 = 4;

export function initPnp(): void {
  for (let t = 0; t < 4; t++) {
    for (let pIsEne = 0; pIsEne < 2; pIsEne++) {
      for (let pIdx32 = 0; pIdx32 < 32; pIdx32++) {
        const src = ((t * 2 + pIsEne) * 32 + pIdx32) * 48;
        const dst = (((t << 5) | pIdx32) << 7) | (pIsEne << 6);
        PNP_SWAR[dst] = 0;
        for (let q = 0; q < 48; q++) {
          PNP_SWAR[dst + q + 8] = S(<i32>PNP_MG[src + q], <i32>PNP_EG[src + q]);
        }
      }
    }
  }
  for (let isEne = 0; isEne < 2; isEne++) {
    for (let pIdx48 = 0; pIdx48 < 48; pIdx48++) {
      const relP = pIdx48 + 8;
      const rowBase = (isEne * 48 + pIdx48) << 8;
      for (let pt = 0; pt < 4; pt++) {
        for (let relS = 0; relS < 64; relS++) {
          const pFlip = (relS & 7) >= 4 ? 7 : 0;
          const mP = relS ^ pFlip;
          const pIdx32 = ((mP >> 3) << 2) | (mP & 3);
          const q = (relP ^ pFlip) - 8;
          const src = ((pt * 2 + isEne) * 32 + pIdx32) * 48 + q;
          PNP_BY_PAWN[rowBase | (pt << 6) | relS] = S(<i32>PNP_MG[src], <i32>PNP_EG[src]);
        }
      }
    }
  }
}

/** records a move transition at `atPly` before make() increments ply; O(1), two L1 stores (clears pnp + ppRel) */
@inline export function pnpOnMove(atPly: i32, info: u32): void {
  unchecked((pnpMove[atPly] = info));
  unchecked((pairValid[atPly + 1] = 0));
}

/** carries validity across a null move before makeNull() increments ply */
@inline export function pnpOnNull(atPly: i32): void {
  unchecked((pnpVal[atPly + 1] = unchecked(pnpVal[atPly])));
  unchecked((pairValid[atPly + 1] = unchecked(pairValid[atPly])));
  unchecked((pnpMove[atPly] = PNP_KIND_NULL << 20));
}

/** refreshes the root accumulator at `ply` */
export function refreshPnp(): void {
  const pawns = bb[PAWN] | bb[8 | PAWN];
  unchecked((pnpVal[ply] = pawns ? evalPnpFull() : 0));
  unchecked((pairValid[ply] |= 1));
}

/** returns true when current ply's pnp accumulator is valid */
@inline export function pnpIsValid(): bool {
  return (unchecked(pairValid[ply]) & 1) != 0;
}

/** returns true when both pnp and ppRel accumulators are valid at current ply */
@inline export function pairBothValid(): bool {
  return (unchecked(pairValid[ply]) & 3) == 3;
}

/**
 * Returns current ply's cached pnp value as raw u32 bits (caller checks validity).
 * Uses `load<u32>` instead of `pnpVal[ply]` because AssemblyScript 0.28 / Binaryen 131 fuses
 * `<u64><u32>i32_load` into sign-extending `i64.load32_s`, corrupting the upper 32 bits.
 */
@inline export function pnpCurrentVal(): u32 {
  return load<u32>(changetype<usize>(pnpVal) + (<usize>ply << 2));
}

/** restores current ply's pnp accumulator on an evalCache hit */
@inline export function pnpRestoreVal(val: i32): void {
  const cur = ply;
  unchecked((pnpVal[cur] = val));
  unchecked((pairValid[cur] |= 1));
}

/** restores pnp value and sets both pnp + ppRel validity bits in one store on a joint evalCache hit */
@inline export function pnpRestoreJoint(val: i32): void {
  const cur = ply;
  unchecked((pnpVal[cur] = val));
  unchecked((pairValid[cur] = 3));
}

/** loads a precomputed packed piece x pawn sum at ply 0, for the eval bench */
export function setBenchPnp(packed: i32): void {
  unchecked((pnpVal[0] = packed));
  unchecked((pairValid[0] |= 1));
}

/** single (piece, pawn) table entry in White's view */
@inline function pairVal(us: i32, pt: i32, pieceSq: i32, pColor: i32, pSq: i32): i32 {
  const vflip = us == 0 ? 0 : 56;
  const relS = pieceSq ^ vflip;
  const pFlip = (relS & 7) >= 4 ? 7 : 0;
  const mP = relS ^ pFlip;
  const pIdx32 = ((mP >> 3) << 2) | (mP & 3);
  const isEne = us == pColor ? 0 : 1;
  const slot = (pSq ^ vflip ^ pFlip) << 2;
  const row = changetype<usize>(PNP_SWAR) + (<usize>(((pt << 5) | pIdx32) << 9) | (<usize>isEne << 8));
  const v = load<i32>(row + <usize>slot);
  return us == 0 ? v : -v;
}

/** one piece `(us, pt)` at `sq` summed over all current pawns, in White's view */
function pieceVsPawns(us: i32, pt: i32, sq: i32): i32 {
  const o = us << 3;
  const t = o ^ 8;
  const vflip = us == 0 ? 0 : 56;
  const relS = sq ^ vflip;
  const pFlip = (relS & 7) >= 4 ? 7 : 0;
  const mP = relS ^ pFlip;
  const pIdx32 = ((mP >> 3) << 2) | (mP & 3);
  const xor = vflip ^ pFlip;
  const rowOwn = changetype<usize>(PNP_SWAR) + (<usize>(((pt << 5) | pIdx32) << 9));
  let v = 0;
  let p = unchecked(bb[o | PAWN]);
  while (p) {
    const s = <i32>ctz(p);
    p &= p - 1;
    v += load<i32>(rowOwn + (<usize>(s ^ xor) << 2));
  }
  const rowEne = rowOwn + 256;
  p = unchecked(bb[t | PAWN]);
  while (p) {
    const s = <i32>ctz(p);
    p &= p - 1;
    v += load<i32>(rowEne + (<usize>(s ^ xor) << 2));
  }
  return us == 0 ? v : -v;
}

/** single-pass delta for moving one piece `(us, pt)` from `from` to `to` against current pawns, in White's view */
function pieceMoveDelta(us: i32, pt: i32, from: i32, to: i32): i32 {
  const o = us << 3;
  const t = o ^ 8;
  const vflip = us == 0 ? 0 : 56;
  const relTo = to ^ vflip;
  const toFlip = (relTo & 7) >= 4 ? 7 : 0;
  const toIdx = (((relTo ^ toFlip) >> 3) << 2) | ((relTo ^ toFlip) & 3);
  const relFr = from ^ vflip;
  const frFlip = (relFr & 7) >= 4 ? 7 : 0;
  const frIdx = (((relFr ^ frFlip) >> 3) << 2) | ((relFr ^ frFlip) & 3);
  const typeBase = changetype<usize>(PNP_SWAR) + (<usize>pt << 14);
  const toRowOwn = typeBase + (<usize>toIdx << 9);
  const frRowOwn = typeBase + (<usize>frIdx << 9);
  const toXor = vflip ^ toFlip;
  let v = 0;
  if (toFlip == frFlip) {
    const diff = frRowOwn - toRowOwn;
    let p = unchecked(bb[o | PAWN]);
    while (p) {
      const ptr = toRowOwn + (<usize>((<i32>ctz(p) ^ toXor) << 2));
      p &= p - 1;
      v += load<i32>(ptr) - load<i32>(ptr + diff);
    }
    const toRowEne = toRowOwn + 256;
    p = unchecked(bb[t | PAWN]);
    while (p) {
      const ptr = toRowEne + (<usize>((<i32>ctz(p) ^ toXor) << 2));
      p &= p - 1;
      v += load<i32>(ptr) - load<i32>(ptr + diff);
    }
  } else {
    const frXor = vflip ^ frFlip;
    let p = unchecked(bb[o | PAWN]);
    while (p) {
      const s = <i32>ctz(p);
      p &= p - 1;
      v += load<i32>(toRowOwn + (<usize>(s ^ toXor) << 2)) - load<i32>(frRowOwn + (<usize>(s ^ frXor) << 2));
    }
    const toRowEne = toRowOwn + 256;
    const frRowEne = frRowOwn + 256;
    p = unchecked(bb[t | PAWN]);
    while (p) {
      const s = <i32>ctz(p);
      p &= p - 1;
      v += load<i32>(toRowEne + (<usize>(s ^ toXor) << 2)) - load<i32>(frRowEne + (<usize>(s ^ frXor) << 2));
    }
  }
  return us == 0 ? v : -v;
}

/** one pawn `(pColor, pSq)` summed over all current non-pawn pieces of both colors, in White's view */
function pawnVsPieces(pColor: i32, pSq: i32): i32 {
  const base = changetype<usize>(PNP_BY_PAWN);
  let v = 0;
  const wRow = base + (<usize>((pColor == 0 ? 0 : 48) + pSq - 8) << 10);
  for (let pt = 0; pt < 4; pt++) {
    let m = bb[pt + KNIGHT];
    if (!m) continue;
    const pBase = wRow + (<usize>pt << 8);
    do {
      const s = <i32>ctz(m);
      m &= m - 1;
      v += load<i32>(pBase + (<usize>s << 2));
    } while (m);
  }
  const bRow = base + (<usize>((pColor == 1 ? 0 : 48) + (pSq ^ 56) - 8) << 10);
  for (let pt = 0; pt < 4; pt++) {
    let m = bb[8 | (pt + KNIGHT)];
    if (!m) continue;
    const pBase = bRow + (<usize>pt << 8);
    do {
      const s = <i32>ctz(m) ^ 56;
      m &= m - 1;
      v -= load<i32>(pBase + (<usize>s << 2));
    } while (m);
  }
  return v;
}

/** single-pass delta for moving one pawn `pColor` from `from` to `to` against current non-pawn pieces, White's view */
function pawnMoveDelta(pColor: i32, from: i32, to: i32): i32 {
  const base = changetype<usize>(PNP_BY_PAWN);
  let v = 0;
  const wEne = pColor == 0 ? 0 : 48;
  const wTo = base + (<usize>(wEne + to - 8) << 10);
  const wDiff = (<usize>from - <usize>to) << 10;
  for (let pt = 0; pt < 4; pt++) {
    let m = unchecked(bb[pt + KNIGHT]);
    if (!m) continue;
    const toP = wTo + (<usize>pt << 8);
    do {
      const ptr = toP + (<usize>ctz(m) << 2);
      m &= m - 1;
      v += load<i32>(ptr) - load<i32>(ptr + wDiff);
    } while (m);
  }
  const bEne = pColor == 1 ? 0 : 48;
  const bTo = base + (<usize>(bEne + (to ^ 56) - 8) << 10);
  const bDiff = (<usize>(from ^ 56) - <usize>(to ^ 56)) << 10;
  for (let pt = 0; pt < 4; pt++) {
    let m = unchecked(bb[8 | (pt + KNIGHT)]);
    if (!m) continue;
    const toP = bTo + (<usize>pt << 8);
    do {
      const ptr = toP + (<usize>(<i32>ctz(m) ^ 56) << 2);
      m &= m - 1;
      v -= load<i32>(ptr) - load<i32>(ptr + bDiff);
    } while (m);
  }
  return v;
}

/** exact delta of a move known to leave pawns unchanged (non-pawn quiet, non-pawn capture, king, castle, null) */
@inline function applyNonPawnDelta(info: u32): i32 {
  const kind = info >> 20;
  if (kind == PNP_KIND_NULL) return 0;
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
  const cap = <i32>((info >> 16) & 15);
  let d = 0;
  if (t != KING) d = pieceMoveDelta(us, t - KNIGHT, from, to);
  if (cap != 0) d -= pieceVsPawns(cap >> 3, (cap & 7) - KNIGHT, to);
  return d;
}

/** exact single-ply delta from `ply - 1` -> `ply` for any non-promotion move, using post-move `bb[]` */
function applyOneMoveDelta(info: u32): i32 {
  const kind = info >> 20;
  if (kind == PNP_KIND_NULL) return 0;
  const piece = <i32>(info & 15);
  const from = <i32>((info >> 4) & 63);
  const to = <i32>((info >> 10) & 63);
  const us = piece >> 3;
  if (kind == PNP_KIND_CASTLE) {
    const rf = to > from ? from + 3 : from - 4;
    const rt = to > from ? from + 1 : from - 1;
    return pieceMoveDelta(us, ROOK - KNIGHT, rf, rt);
  }
  if (kind == PNP_KIND_EP) {
    return pawnMoveDelta(us, from, to) - pawnVsPieces(us ^ 1, to ^ 8);
  }
  const t = piece & 7;
  const cap = <i32>((info >> 16) & 15);
  const ct = cap & 7;
  if (t == PAWN) {
    let d = pawnMoveDelta(us, from, to);
    if (ct == PAWN) {
      d -= pawnVsPieces(us ^ 1, to);
    } else if (ct != 0) {
      const capPt = ct - KNIGHT;
      d -= pieceVsPawns(us ^ 1, capPt, to);
      d += pairVal(us ^ 1, capPt, to, us, to) - pairVal(us ^ 1, capPt, to, us, from);
    }
    return d;
  }
  if (t == KING) {
    if (ct == 0) return 0;
    if (ct == PAWN) return -pawnVsPieces(us ^ 1, to);
    return -pieceVsPawns(us ^ 1, ct - KNIGHT, to);
  }
  const pt = t - KNIGHT;
  let d = pieceMoveDelta(us, pt, from, to);
  if (ct == PAWN) {
    d -= pawnVsPieces(us ^ 1, to);
    d += pairVal(us, pt, to, us ^ 1, to) - pairVal(us, pt, from, us ^ 1, to);
  } else if (ct != 0) {
    d -= pieceVsPawns(us ^ 1, ct - KNIGHT, to);
  }
  return d;
}

/** evaluates one color's non-king pieces against all pawns from `PNP_SWAR`, in `us`'s own view */
@inline function evalPnpSideFull(us: i32): i32 {
  const o = us << 3;
  const t = o ^ 8;
  const nBb = unchecked(bb[o | KNIGHT]);
  const bBb = unchecked(bb[o | BISHOP]);
  const rBb = unchecked(bb[o | ROOK]);
  const qBb = unchecked(bb[o | QUEEN]);
  if (!(nBb | bBb | rBb | qBb)) return 0;

  const vflip = us == 0 ? 0 : 56;
  let ownL: u64 = 0;
  let ownR: u64 = 0;
  let p = unchecked(bb[o | PAWN]);
  while (p) {
    const rp = <i32>ctz(p) ^ vflip;
    p &= p - 1;
    ownL = (ownL << 8) | <u64>(rp << 2);
    ownR = (ownR << 8) | <u64>((rp ^ 7) << 2);
  }
  let eneL: u64 = 0;
  let eneR: u64 = 0;
  p = unchecked(bb[t | PAWN]);
  while (p) {
    const rp = <i32>ctz(p) ^ vflip;
    p &= p - 1;
    eneL = (eneL << 8) | <u64>(rp << 2);
    eneR = (eneR << 8) | <u64>((rp ^ 7) << 2);
  }
  if (!(ownL | eneL)) return 0;

  const base = changetype<usize>(PNP_SWAR);
  let v = 0;
  for (let pt = 0; pt < 4; pt++) {
    let pieces = pt == 0 ? nBb : pt == 1 ? bBb : pt == 2 ? rBb : qBb;
    if (!pieces) continue;
    const typeBase = base + (<usize>pt << 14);
    do {
      const relS = <i32>ctz(pieces) ^ vflip;
      pieces &= pieces - 1;
      const f = relS & 7;
      const right = f >= 4;
      const pIdx32 = ((relS >> 3) << 2) | (right ? 7 - f : f);
      const rowOwn = typeBase + (<usize>pIdx32 << 9);
      let pack = right ? ownR : ownL;
      while (pack) {
        v += load<i32>(rowOwn + (<usize>pack & 0xff)) + load<i32>(rowOwn + (<usize>(pack >> 8) & 0xff));
        pack >>= 16;
      }
      const rowEne = rowOwn + 256;
      pack = right ? eneR : eneL;
      while (pack) {
        v += load<i32>(rowEne + (<usize>pack & 0xff)) + load<i32>(rowEne + (<usize>(pack >> 8) & 0xff));
        pack >>= 16;
      }
    } while (pieces);
  }
  return v;
}

function evalPnpFull(): i32 {
  return evalPnpSideFull(0) - evalPnpSideFull(1);
}

/** resolves the packed piece x pawn sum at current `ply`, White's view, lazily from ancestor plies */
@inline export function pnpEval(pawns: u64): i32 {
  const cur = ply;
  if (!pawns) {
    unchecked((pnpVal[cur] = 0));
    unchecked((pairValid[cur] |= 1));
    return 0;
  }
  if ((unchecked(pairValid[cur]) & 1) != 0) return unchecked(pnpVal[cur]);
  return resolvePnpSlow(cur);
}

function resolvePnpSlow(cur: i32): i32 {
  if (cur > 0) {
    if ((unchecked(pairValid[cur - 1]) & 1) != 0) {
      const info = unchecked(pnpMove[cur - 1]);
      if ((info >> 20) != PNP_KIND_PROMO) {
        const v = unchecked(pnpVal[cur - 1]) + applyOneMoveDelta(info);
        unchecked((pnpVal[cur] = v));
        unchecked((pairValid[cur] |= 1));
        return v;
      }
    } else if (cur >= 2) {
      // Walk up to 4 plies while pawns stayed identical (no pawn move/capture, EP, or promo)
      const minAnc = cur > 4 ? cur - 4 : 0;
      let anc = cur - 1;
      let ok = true;
      while (anc >= minAnc) {
        const info = unchecked(pnpMove[anc]);
        const kind = info >> 20;
        if (kind == PNP_KIND_EP || kind == PNP_KIND_PROMO) {
          ok = false;
          break;
        }
        if (kind != PNP_KIND_NULL) {
          if ((info & 7) == PAWN || ((info >> 16) & 7) == PAWN) {
            ok = false;
            break;
          }
        }
        if ((unchecked(pairValid[anc]) & 1) != 0) break;
        anc--;
      }
      if (ok && anc >= minAnc && (unchecked(pairValid[anc]) & 1) != 0) {
        let v = unchecked(pnpVal[anc]);
        for (let k = anc; k < cur; k++) {
          v += applyNonPawnDelta(unchecked(pnpMove[k]));
          unchecked((pnpVal[k + 1] = v));
          unchecked((pairValid[k + 1] |= 1));
        }
        return v;
      }
    }
  }
  const v = evalPnpFull();
  unchecked((pnpVal[cur] = v));
  unchecked((pairValid[cur] |= 1));
  // Back-propagate to parent ply so remaining siblings at `cur` hit the 1-ply delta path instead of evalPnpFull
  if (cur > 0 && (unchecked(pairValid[cur - 1]) & 1) == 0) {
    const info = unchecked(pnpMove[cur - 1]);
    if ((info >> 20) != PNP_KIND_PROMO) {
      unchecked((pnpVal[cur - 1] = v - applyOneMoveDelta(info)));
      unchecked((pairValid[cur - 1] |= 1));
    }
  }
  return v;
}

/** uncached packed piece x pawn sum for one color `us`, in `us`'s own view, reading PNP_MG/PNP_EG directly */
export function pnpSideScratch(us: i32): i32 {
  const o = us << 3;
  const t = o ^ 8;
  const ownP = bb[o | PAWN] & 0x00ffffffffffff00;
  const eneP = bb[t | PAWN] & 0x00ffffffffffff00;
  if (!(ownP | eneP)) return 0;
  let v = 0;
  for (let pt = 0; pt < 4; pt++) {
    let pieces = bb[o | (pt + KNIGHT)];
    while (pieces) {
      const s = <i32>ctz(pieces);
      pieces &= pieces - 1;
      v += pnpPieceScratch(us, pt, s);
    }
  }
  return v;
}

/** uncached packed piece x pawn sum for one piece (`pt` in 0..3 = N..Q) on board square `sq`, in `us`'s own view */
export function pnpPieceScratch(us: i32, pt: i32, sq: i32): i32 {
  const o = us << 3;
  const t = o ^ 8;
  const vflip = us == 0 ? 0 : 56;
  const relS = sq ^ vflip;
  const pFlip = (relS & 7) >= 4 ? 7 : 0;
  const mP = relS ^ pFlip;
  const pIdx32 = ((mP >> 3) << 2) | (mP & 3);
  const xor = vflip ^ pFlip;
  let v = 0;
  let p = bb[o | PAWN] & 0x00ffffffffffff00;
  const ownBase = ((pt * 2 + 0) * 32 + pIdx32) * 48;
  while (p) {
    const q = (<i32>ctz(p) ^ xor) - 8;
    p &= p - 1;
    v += S(<i32>PNP_MG[ownBase + q], <i32>PNP_EG[ownBase + q]);
  }
  p = bb[t | PAWN] & 0x00ffffffffffff00;
  const eneBase = ((pt * 2 + 1) * 32 + pIdx32) * 48;
  while (p) {
    const q = (<i32>ctz(p) ^ xor) - 8;
    p &= p - 1;
    v += S(<i32>PNP_MG[eneBase + q], <i32>PNP_EG[eneBase + q]);
  }
  return v;
}

/** uncached packed piece x pawn sum, White's view, for evaluateScratch() and gates */
export function pnpScratch(pawns: u64): i32 {
  if (!pawns) return 0;
  return pnpSideScratch(0) - pnpSideScratch(1);
}
