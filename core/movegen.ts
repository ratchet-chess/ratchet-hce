/**
 * Legal move generation for native 64-bit bitboards: check and pin masks
 * restrict targets, and en passant is tested by making it.
 *
 * With quiets = false only noisy moves are generated: captures, en passant and
 * queen promotions, which a quiescence search can use out of check. For a
 * staged search, generateCaptures() lists the captures, every
 * promotion of a capture included, and generateQuiets() the other moves; each
 * keeps the order the moves have in generateMoves(), so a stage's sort sees the
 * same list a filter of the whole one would give.
 */
import {
  BISHOP,
  FILE_A,
  FLAG_CASTLE,
  FLAG_DOUBLE,
  FLAG_EP,
  KING,
  KNIGHT,
  NO_SQ,
  PAWN,
  QUEEN,
  ROOK,
  movePromo,
} from "./constants";
import { attackedWith, bb, board, castling, ep, make, side, unmake } from "./position";
import {
  BETWEEN,
  BISHOP_RAYS,
  KING_ATT,
  KNIGHT_ATT,
  LINE,
  PAWN_ATT,
  ROOK_RAYS,
  bishopAttacks,
  bit,
  rookAttacks,
} from "./tables";

@inline function pushPromos(out: StaticArray<i32>, n: i32, base: i32): i32 {
  out[n] = base | (QUEEN << 12);
  out[n + 1] = base | (ROOK << 12);
  out[n + 2] = base | (BISHOP << 12);
  out[n + 3] = base | (KNIGHT << 12);
  return n + 4;
}

const FILE_H: u64 = FILE_A << 7;
const RANK_2: u64 = 0xff00;
const RANK_7: u64 = 0xff000000000000;
const WK_EMPTY: u64 = 0x60;
const WQ_EMPTY: u64 = 0x0e;
const BK_EMPTY: u64 = 0x6000000000000000;
const BQ_EMPTY: u64 = 0x0e00000000000000;

const GEN_ALL = 0;
const GEN_NOISY = 1;
const GEN_CAPTURES = 2;
const GEN_QUIETS = 3;

/** Writes legal moves into `out` from index `start`; returns the index past the last move. */
export function generateMoves(out: StaticArray<i32>, start: i32, quiets: bool): i32 {
  return quiets ? generateAll(out, start) : generateNoisy(out, start);
}

function generateAll(out: StaticArray<i32>, start: i32): i32 {
  return side == 0 ? generate(out, start, GEN_ALL, 0) : generate(out, start, GEN_ALL, 1);
}

function generateNoisy(out: StaticArray<i32>, start: i32): i32 {
  return side == 0 ? generate(out, start, GEN_NOISY, 0) : generate(out, start, GEN_NOISY, 1);
}

/** Writes the legal captures, en passant and every promotion of a capture included, from `start`; returns the end. */
export function generateCaptures(out: StaticArray<i32>, start: i32): i32 {
  return side == 0 ? generate(out, start, GEN_CAPTURES, 0) : generate(out, start, GEN_CAPTURES, 1);
}

/** Writes the legal moves that capture nothing, from `start`; returns the end. */
export function generateQuiets(out: StaticArray<i32>, start: i32): i32 {
  return side == 0 ? generate(out, start, GEN_QUIETS, 0) : generate(out, start, GEN_QUIETS, 1);
}

@inline function generate(out: StaticArray<i32>, start: i32, mode: i32, us: i32): i32 {
  const quiets = mode == GEN_ALL || mode == GEN_QUIETS;
  const captures = mode != GEN_QUIETS;
  const them = us ^ 1;
  const us8 = us << 3;
  const th8 = them << 3;
  const usOcc = bb[us8];
  const thOcc = bb[th8];
  const occ = usOcc | thOcc;
  const ksq = <i32>ctz(bb[us8 | KING]);
  const kRow = ksq << 6;
  let n = start;

  const thP = bb[th8 | PAWN];
  const thN = bb[th8 | KNIGHT];
  const thQ = bb[th8 | QUEEN];
  const thRQ = bb[th8 | ROOK] | thQ;
  const thBQ = bb[th8 | BISHOP] | thQ;

  // King moves, tested against occupancy without the king; enemy king and pawn attacks are masked off once.
  {
    let t = KING_ATT[ksq] & (mode == GEN_ALL ? ~usOcc : mode == GEN_QUIETS ? ~occ : thOcc);
    if (t) {
      const thPawnAtt =
        them == 0
          ? ((thP & ~FILE_A) << 7) | ((thP & ~FILE_H) << 9)
          : ((thP & ~FILE_A) >> 9) | ((thP & ~FILE_H) >> 7);
      t &= ~KING_ATT[<i32>ctz(bb[th8 | KING])] & ~thPawnAtt;
      if (t) {
        const o = occ ^ bit(ksq);
        do {
          const to = <i32>ctz(t);
          t &= t - 1;
          if (KNIGHT_ATT[to] & thN) continue;
          if (BISHOP_RAYS[to] & thBQ && bishopAttacks(to, o) & thBQ) continue;
          if (ROOK_RAYS[to] & thRQ && rookAttacks(to, o) & thRQ) continue;
          out[n++] = ksq | (to << 6);
        } while (t);
      }
    }
  }

  // Checkers and pinned pieces together from enemy sliders against enemy occupancy alone:
  // a sniper with 0 friendly pieces between gives check; with exactly 1 pins that piece.
  let checkers = (PAWN_ATT[(us << 6) + ksq] & thP) | (KNIGHT_ATT[ksq] & thN);
  let pinned: u64 = 0;
  {
    const rqRay = ROOK_RAYS[ksq] & thRQ;
    const bqRay = BISHOP_RAYS[ksq] & thBQ;
    let snipers = (rqRay ? rookAttacks(ksq, thOcc) & rqRay : 0) | (bqRay ? bishopAttacks(ksq, thOcc) & bqRay : 0);
    while (snipers) {
      const s = <i32>ctz(snipers);
      snipers &= snipers - 1;
      const b = BETWEEN[kRow + s] & usOcc;
      if (!b) checkers |= bit(s);
      else if (!(b & (b - 1))) pinned |= b;
    }
  }

  let target = ~usOcc;
  const notPinned = ~pinned;
  let movable = ~(<u64>0);
  if (checkers) {
    if (checkers & (checkers - 1)) return n; // double check
    target = BETWEEN[kRow + <i32>ctz(checkers)] | checkers;
    movable = notPinned;
    pinned = 0;
  }
  const pieceTarget = mode == GEN_ALL ? target : mode == GEN_QUIETS ? target & ~occ : target & thOcc;

  // Knights (pinned knights cannot move), then bishops, rooks, queens.
  if (pieceTarget) {
    let knights = bb[us8 | KNIGHT] & notPinned;
    while (knights) {
      const from = <i32>ctz(knights);
      knights &= knights - 1;
      let a = KNIGHT_ATT[from] & pieceTarget;
      while (a) {
        const to = <i32>ctz(a);
        a &= a - 1;
        out[n++] = from | (to << 6);
      }
    }
    for (let type = BISHOP; type <= QUEEN; type++) {
      let pieces = bb[us8 | type] & movable;
      while (pieces) {
        const from = <i32>ctz(pieces);
        pieces &= pieces - 1;
        let a: u64;
        if (type == BISHOP) a = bishopAttacks(from, occ);
        else if (type == ROOK) a = rookAttacks(from, occ);
        else a = bishopAttacks(from, occ) | rookAttacks(from, occ);
        a &= pieceTarget;
        if (pinned & bit(from)) a &= LINE[kRow + from];
        while (a) {
          const to = <i32>ctz(a);
          a &= a - 1;
          out[n++] = from | (to << 6);
        }
      }
    }
  }

  // Pawns, one at a time.
  {
    const fwd = us == 0 ? 8 : -8;
    const startRank = us == 0 ? 1 : 6;
    let pawns = bb[us8 | PAWN] & movable;
    // Noisy and quiet modes skip pawns with no candidate move, keeping square order.
    if (!quiets) {
      const reach = us == 0
        ? ((thOcc & ~FILE_H) >> 7) | ((thOcc & ~FILE_A) >> 9)
        : ((thOcc & ~FILE_A) << 7) | ((thOcc & ~FILE_H) << 9);
      let able = reach;
      if (ep != NO_SQ) able |= PAWN_ATT[(them << 6) + ep];
      if (mode == GEN_NOISY) able |= us == 0 ? RANK_7 & ~(occ >> 8) : RANK_2 & ~(occ << 8);
      pawns &= able;
    } else if (mode == GEN_QUIETS) {
      pawns &= us == 0 ? ~(occ >> 8) : ~(occ << 8);
    }
    const paBase = us << 6;
    if (mode == GEN_QUIETS && !checkers && !pinned) {
      while (pawns) {
        const from = <i32>ctz(pawns);
        pawns &= pawns - 1;
        const to = from + fwd;
        if (us == 0 ? from >= 48 : from < 16) n = pushPromos(out, n, from | (to << 6));
        else out[n++] = from | (to << 6);
        if (from >> 3 == startRank) {
          const to2 = to + fwd;
          if (!(occ & bit(to2))) out[n++] = from | (to2 << 6) | FLAG_DOUBLE;
        }
      }
    } else
      while (pawns) {
      const from = <i32>ctz(pawns);
      pawns &= pawns - 1;
      let ok = target;
      if (pinned & bit(from)) ok &= LINE[kRow + from];
      const promo = us == 0 ? from >= 48 : from < 16;
      if (mode == GEN_QUIETS) {
        const to = from + fwd;
        if (ok & bit(to)) {
          if (promo) n = pushPromos(out, n, from | (to << 6));
          else out[n++] = from | (to << 6);
        }
        if (from >> 3 == startRank) {
          const to2 = to + fwd;
          if (!(occ & bit(to2)) && ok & bit(to2)) out[n++] = from | (to2 << 6) | FLAG_DOUBLE;
        }
      } else if (mode == GEN_ALL) {
        const to = from + fwd;
        if (!(occ & bit(to))) {
          if (ok & bit(to)) {
            if (promo) n = pushPromos(out, n, from | (to << 6));
            else out[n++] = from | (to << 6);
          }
          if (from >> 3 == startRank) {
            const to2 = to + fwd;
            if (!(occ & bit(to2)) && ok & bit(to2)) out[n++] = from | (to2 << 6) | FLAG_DOUBLE;
          }
        }
      } else if (mode == GEN_NOISY) {
        if (promo) {
          const to = from + fwd;
          if (!(occ & bit(to)) && ok & bit(to)) out[n++] = from | (to << 6) | (QUEEN << 12);
        }
      }
      if (captures) {
        const pa = PAWN_ATT[paBase + from];
        let caps = pa & thOcc & ok;
        while (caps) {
          const t = <i32>ctz(caps);
          caps &= caps - 1;
          if (promo) {
            if (mode != GEN_NOISY) n = pushPromos(out, n, from | (t << 6));
            else out[n++] = from | (t << 6) | (QUEEN << 12);
          } else {
            out[n++] = from | (t << 6);
          }
        }
        if (ep != NO_SQ && pa & bit(ep)) {
          const m = from | (ep << 6) | FLAG_EP;
          make(m);
          if (!attackedWith(ksq, them, bb[0] | bb[8])) out[n++] = m;
          unmake(m);
        }
      }
    }
  }

  // Castling: rights imply king and rook are home; not out of, through or into check.
  if (quiets && !checkers) {
    const cr = castling;
    if (us == 0) {
      if (cr & 3) {
        if (cr & 1 && !(occ & WK_EMPTY) && !attackedWith(5, them, occ) && !attackedWith(6, them, occ)) {
          out[n++] = 4 | (6 << 6) | FLAG_CASTLE;
        }
        if (cr & 2 && !(occ & WQ_EMPTY) && !attackedWith(3, them, occ) && !attackedWith(2, them, occ)) {
          out[n++] = 4 | (2 << 6) | FLAG_CASTLE;
        }
      }
    } else if (cr & 12) {
      if (cr & 4 && !(occ & BK_EMPTY) && !attackedWith(61, them, occ) && !attackedWith(62, them, occ)) {
        out[n++] = 60 | (62 << 6) | FLAG_CASTLE;
      }
      if (cr & 8 && !(occ & BQ_EMPTY) && !attackedWith(59, them, occ) && !attackedWith(58, them, occ)) {
        out[n++] = 60 | (58 << 6) | FLAG_CASTLE;
      }
    }
  }

  return n;
}

/**
 * Whether m is a legal move here: one generateMoves() would list. It checks a
 * move from elsewhere in the tree, such as a table move or a killer, before
 * any generation.
 */
export function isLegal(m: i32): bool {
  if (m <= 0 || m >= 1 << 18) return false;
  const from = m & 63;
  const to = (m >>> 6) & 63;
  const promo = movePromo(m);
  const us = side;
  const us8 = us << 3;
  const p = <i32>board[from];
  if (!p || (p & 8) != us8) return false;
  const type = p & 7;
  const victim = <i32>board[to];
  if (victim && ((victim & 8) == us8 || (victim & 7) == KING)) return false;
  const occ = bb[0] | bb[8];
  if (m & FLAG_CASTLE) return type == KING && castleLegal(m, occ);
  if (type == PAWN) {
    const fwd = us == 0 ? 8 : -8;
    if ((to >= 56 || to < 8) != (promo != 0)) return false;
    if (promo && (promo < KNIGHT || promo > QUEEN)) return false;
    const pa = PAWN_ATT[(us << 6) + from];
    if (m & FLAG_EP) {
      if (m & FLAG_DOUBLE || to != ep || !(pa & bit(to))) return false;
    } else if (m & FLAG_DOUBLE) {
      if (from >> 3 != (us == 0 ? 1 : 6) || to != from + 2 * fwd || board[from + fwd] || victim) return false;
    } else if (to == from + fwd) {
      if (victim) return false;
    } else if (!(pa & bit(to)) || !victim) {
      return false;
    }
  } else {
    if (promo || m & (FLAG_EP | FLAG_DOUBLE)) return false;
    const toBit = bit(to);
    if (type == KNIGHT) {
      if (!(KNIGHT_ATT[from] & toBit)) return false;
    } else if (type == BISHOP) {
      if (!(BISHOP_RAYS[from] & toBit) || BETWEEN[(from << 6) + to] & occ) return false;
    } else if (type == ROOK) {
      if (!(ROOK_RAYS[from] & toBit) || BETWEEN[(from << 6) + to] & occ) return false;
    } else if (type == QUEEN) {
      if (!((BISHOP_RAYS[from] | ROOK_RAYS[from]) & toBit) || BETWEEN[(from << 6) + to] & occ) return false;
    } else {
      if (!(KING_ATT[from] & toBit)) return false;
    }
  }
  if (m & FLAG_EP) {
    make(m);
    const ok = !attackedWith(<i32>ctz(bb[us8 | KING]), us ^ 1, bb[0] | bb[8]);
    unmake(m);
    return ok;
  }
  // The board after the move, without making it: a piece on `to` is captured.
  const th8 = (us ^ 1) << 3;
  const after = (occ ^ bit(from)) | bit(to);
  const left = ~bit(to);
  const ksq = type == KING ? to : <i32>ctz(bb[us8 | KING]);
  if (PAWN_ATT[(us << 6) + ksq] & bb[th8 | PAWN] & left) return false;
  if (KNIGHT_ATT[ksq] & bb[th8 | KNIGHT] & left) return false;
  if (KING_ATT[ksq] & bb[th8 | KING]) return false;
  const q = bb[th8 | QUEEN];
  const bq = (bb[th8 | BISHOP] | q) & left;
  if (BISHOP_RAYS[ksq] & bq && bishopAttacks(ksq, after) & bq) return false;
  const rq = (bb[th8 | ROOK] | q) & left;
  return (ROOK_RAYS[ksq] & rq) == 0 || (rookAttacks(ksq, after) & rq) == 0;
}

/** whether castling move m is legal: generateMoves()'s castling test */
function castleLegal(m: i32, occ: u64): bool {
  const them = side ^ 1;
  const cr = castling;
  if (attackedWith(<i32>ctz(bb[(side << 3) | KING]), them, occ)) return false;
  if (side == 0) {
    if (m == (4 | (6 << 6) | FLAG_CASTLE)) {
      return (cr & 1) != 0 && !(occ & WK_EMPTY) && !attackedWith(5, them, occ) && !attackedWith(6, them, occ);
    }
    if (m == (4 | (2 << 6) | FLAG_CASTLE)) {
      return (cr & 2) != 0 && !(occ & WQ_EMPTY) && !attackedWith(3, them, occ) && !attackedWith(2, them, occ);
    }
  } else {
    if (m == (60 | (62 << 6) | FLAG_CASTLE)) {
      return (cr & 4) != 0 && !(occ & BK_EMPTY) && !attackedWith(61, them, occ) && !attackedWith(62, them, occ);
    }
    if (m == (60 | (58 << 6) | FLAG_CASTLE)) {
      return (cr & 8) != 0 && !(occ & BQ_EMPTY) && !attackedWith(59, them, occ) && !attackedWith(58, them, occ);
    }
  }
  return false;
}
