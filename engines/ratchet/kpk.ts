/**
 * Exact 24 KB king-and-pawn-versus-king bitbase (196,608 states: 24 pawn squares on files a to d, 64 strong-king
 * squares, 64 weak-king squares and 2 sides to move). Built once at startup by retrograde iteration, ordered from
 * rank 7 downward so classification converges in fifteen passes (Glaurung g070804 generate_kpk_bitbase, Stockfish 15
 * Bitbases::init, Stash 37 kpk_bitbase_init). CPW "KPK"'s imperfect rule recognizers are the form not taken because
 * they leave holes in corresponding-square and key-square positions.
 * Feature: KPK.
 */
import { KING_ATT, PAWN_ATT, bit } from "../../core/tables";
import { distance } from "./geometry";

const KPK_SIZE = 2 * 24 * 64 * 64;
const KPK_INVALID: u8 = 0;
const KPK_UNKNOWN: u8 = 1;
const KPK_DRAW: u8 = 2;
const KPK_WIN: u8 = 4;

const KPK_BITS = changetype<StaticArray<u32>>(memory.data(sizeof<u32>() * (KPK_SIZE >> 5)));
const KPK_WORK = changetype<StaticArray<u8>>(memory.data(KPK_SIZE));
let kpkReady = false;

/** encodes a normalized White-strong, files a..d state; rank 7 maps to 0 so retrograde sweeps converge quickly */
@inline function kpkIndex(wk: i32, bk: i32, psq: i32, us: i32): i32 {
  return wk | (bk << 6) | (us << 12) | ((psq & 7) << 13) | ((6 - (psq >> 3)) << 15);
}

/** builds the 24 KB KPK bitbase once per module instance; requires core tables (KING_ATT, PAWN_ATT) */
export function initKpk(): void {
  if (kpkReady) return;
  kpkReady = true;

  for (let idx = 0; idx < KPK_SIZE; idx++) {
    const wk = idx & 63;
    const bk = (idx >> 6) & 63;
    const us = (idx >> 12) & 1;
    const pf = (idx >> 13) & 3;
    const pr = 6 - (idx >> 15);
    const psq = (pr << 3) | pf;

    let res: u8 = KPK_UNKNOWN;
    if (distance(wk, bk) <= 1 || wk == psq || bk == psq) {
      res = KPK_INVALID;
    } else if (us == 0) {
      if ((PAWN_ATT[psq] & bit(bk)) != 0) {
        res = KPK_INVALID;
      } else if (pr == 6 && wk != psq + 8 && (distance(bk, psq + 8) > 1 || distance(wk, psq + 8) == 1)) {
        res = KPK_WIN;
      }
    } else {
      const bkMoves = KING_ATT[bk];
      if (!(bkMoves & ~(KING_ATT[wk] | PAWN_ATT[psq]))) {
        res = KPK_DRAW;
      } else if ((bkMoves & ~KING_ATT[wk] & bit(psq)) != 0) {
        res = KPK_DRAW;
      }
    }
    KPK_WORK[idx] = res;
  }

  let repeat = true;
  while (repeat) {
    repeat = false;
    for (let idx = 0; idx < KPK_SIZE; idx++) {
      if (KPK_WORK[idx] != KPK_UNKNOWN) continue;
      const wk = idx & 63;
      const bk = (idx >> 6) & 63;
      const us = (idx >> 12) & 1;
      const pf = (idx >> 13) & 3;
      const pr = 6 - (idx >> 15);
      const psq = (pr << 3) | pf;
      const good: u8 = us == 0 ? KPK_WIN : KPK_DRAW;
      const bad: u8 = us == 0 ? KPK_DRAW : KPK_WIN;

      let r: u8 = KPK_INVALID;
      let b = KING_ATT[us == 0 ? wk : bk];
      while (b) {
        const to = <i32>ctz(b);
        b &= b - 1;
        r |= us == 0 ? KPK_WORK[kpkIndex(to, bk, psq, 1)] : KPK_WORK[kpkIndex(wk, to, psq, 0)];
      }
      if (us == 0) {
        if (pr < 6) r |= KPK_WORK[kpkIndex(wk, bk, psq + 8, 1)];
        if (pr == 1 && psq + 8 != wk && psq + 8 != bk) r |= KPK_WORK[kpkIndex(wk, bk, psq + 16, 1)];
      }

      if ((r & good) != 0) {
        KPK_WORK[idx] = good;
        repeat = true;
      } else if ((r & KPK_UNKNOWN) == 0) {
        KPK_WORK[idx] = bad;
        repeat = true;
      }
    }
  }

  for (let i = 0; i < KPK_SIZE >> 5; i++) KPK_BITS[i] = 0;
  for (let idx = 0; idx < KPK_SIZE; idx++) {
    if (KPK_WORK[idx] == KPK_WIN) KPK_BITS[idx >> 5] |= <u32>1 << (idx & 31);
  }
}

/** whether `strong` wins a KPK ending with the pawn on `psq` and side to move `stm` */
@inline export function kpkWins(strong: i32, wKing: i32, bKing: i32, psq: i32, stm: i32): bool {
  let sk = strong == 0 ? wKing : bKing;
  let wk = strong == 0 ? bKing : wKing;
  let p = psq;
  if (strong != 0) {
    sk ^= 56;
    wk ^= 56;
    p ^= 56;
  }
  if ((p & 7) >= 4) {
    sk ^= 7;
    wk ^= 7;
    p ^= 7;
  }
  const idx = kpkIndex(sk, wk, p, stm == strong ? 0 : 1);
  return ((KPK_BITS[idx >> 5] >> (idx & 31)) & 1) != 0;
}
