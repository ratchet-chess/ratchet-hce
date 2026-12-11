/**
 * Static exchange evaluation against a threshold: whether a move wins at least
 * `threshold` once every capture on its square is played out, least valuable
 * attacker first. The form is Stockfish 15 Position::see_ge: a swap list
 * kept as one running balance, with x-rays added as pieces leave the board.
 * Pins are ignored. Castling, en passant and promotions score as an even trade.
 * Feature: Static_Exchange_Evaluation.
 */
import {
  BISHOP,
  FLAG_CASTLE,
  FLAG_EP,
  KING,
  KNIGHT,
  PAWN,
  QUEEN,
  ROOK,
  moveFrom,
  moveTo,
} from "../../core/constants";
import { bb, board, side } from "../../core/position";
import { KING_ATT, KNIGHT_ATT, PAWN_ATT, bishopAttacks, bit, rookAttacks } from "../../core/tables";
import { SEE_VALUE } from "./params";

const FLAG_SPECIAL = FLAG_CASTLE | FLAG_EP | (7 << 12);

export function seeGe(m: i32, threshold: i32): bool {
  if (m & FLAG_SPECIAL) return threshold <= 0;
  const from = moveFrom(m);
  const to = moveTo(m);
  let swap = SEE_VALUE[<i32>board[to] & 7] - threshold;
  if (swap < 0) return false;
  swap = SEE_VALUE[<i32>board[from] & 7] - swap;
  if (swap <= 0) return true;

  const us = side;
  const them = us ^ 1;
  const us8 = us << 3;
  const them8 = them << 3;
  const themPawn = PAWN_ATT[(us << 6) + to] & bb[them8 | PAWN];
  if (themPawn && SEE_VALUE[PAWN] - swap < 0) return false;
  const themKnight = KNIGHT_ATT[to] & bb[them8 | KNIGHT];
  if (!themPawn && themKnight && SEE_VALUE[KNIGHT] - swap < 0) return false;

  let occ = (bb[0] | bb[8]) ^ bit(from) ^ bit(to);
  const queens = bb[QUEEN] | bb[8 | QUEEN];
  const bishops = bb[BISHOP] | bb[8 | BISHOP] | queens;
  const rooks = bb[ROOK] | bb[8 | ROOK] | queens;
  let attackers =
    themPawn |
    themKnight |
    (PAWN_ATT[(them << 6) + to] & bb[us8 | PAWN]) |
    (KNIGHT_ATT[to] & bb[us8 | KNIGHT]) |
    (KING_ATT[to] & (bb[KING] | bb[8 | KING])) |
    (bishopAttacks(to, occ) & bishops) |
    (rookAttacks(to, occ) & rooks);

  let c8 = us8;
  let res = 1;
  while (true) {
    c8 ^= 8;
    attackers &= occ;
    const mine = attackers & bb[c8];
    if (!mine) break;
    res ^= 1;
    let b: u64;
    if ((b = mine & bb[c8 | PAWN])) {
      if ((swap = SEE_VALUE[PAWN] - swap) < res) break;
      occ ^= b & -b;
      attackers |= bishopAttacks(to, occ) & bishops;
    } else if ((b = mine & bb[c8 | KNIGHT])) {
      if ((swap = SEE_VALUE[KNIGHT] - swap) < res) break;
      occ ^= b & -b;
    } else if ((b = mine & bb[c8 | BISHOP])) {
      if ((swap = SEE_VALUE[BISHOP] - swap) < res) break;
      occ ^= b & -b;
      attackers |= bishopAttacks(to, occ) & bishops;
    } else if ((b = mine & bb[c8 | ROOK])) {
      if ((swap = SEE_VALUE[ROOK] - swap) < res) break;
      occ ^= b & -b;
      attackers |= rookAttacks(to, occ) & rooks;
    } else if ((b = mine & bb[c8 | QUEEN])) {
      if ((swap = SEE_VALUE[QUEEN] - swap) < res) break;
      occ ^= b & -b;
      attackers |= (bishopAttacks(to, occ) & bishops) | (rookAttacks(to, occ) & rooks);
    } else {
      // the king takes last: it cannot if the other side still attacks the square
      return (attackers & ~bb[c8]) != 0 ? res == 0 : res != 0;
    }
  }
  return res != 0;
}
