/**
 * The eval's packed score: a (middlegame, endgame) pair in one i32, the endgame in the
 * high half (Stockfish 11 Score). Sums and differences of packed pairs stay exact while
 * each half stays within i16. Wide i64 pairs (`S64`) keep material sums exact beyond i16
 * when extreme material imbalances exceed +/-32,767 quarter-cp. Feature: Tapered_Eval.
 */

const HALF_I64: i64 = (<i64>1) << 31;

/** a packed pair */
@inline export function S(mg: i32, eg: i32): i32 {
  return (eg << 16) + mg;
}

@inline export function mgOf(s: i32): i32 {
  return <i32><i16>s;
}

@inline export function egOf(s: i32): i32 {
  return <i32><i16>((s + 0x8000) >> 16);
}

/** a wide packed pair, exact while each half stays within i32 */
@inline export function S64(mg: i32, eg: i32): i64 {
  return (<i64>eg << 32) + <i64>mg;
}

@inline export function mgOf64(s: i64): i32 {
  return <i32>s;
}

@inline export function egOf64(s: i64): i32 {
  return <i32>((s + HALF_I64) >> 32);
}
