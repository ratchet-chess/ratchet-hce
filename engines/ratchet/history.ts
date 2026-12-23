/**
 * Move-ordering memory: one killer per ply (Weiss 0d00a00 UpdateQuietHistory), butterfly history by
 * side, from and to and by whether each of those squares is attacked, 1-, 2-, 4- and
 * 6-ply continuation history by the previous moves' piece and square, pawn history
 * by pawn structure, piece and square, and capture history by piece, square and
 * victim. A history entry moves by gravity, entry += bonus - entry * |bonus| / 16384
 * (Ethereal 0e47e9b update_history), so it stays within +-16384; 1- and 2-ply continuation
 * entries decay against their move's average entry, and Tier-2 entries (pawn, 4-ply and
 * 6-ply continuation) use the clamped-logit residual update in search.ts within +-16384.
 *
 * The tables last between moves of a game (Stockfish 946fa476 id_loop) and are emptied
 * by newGame; a fresh go() empties them too, so a node signature starts clean.
 *
 * Features: Killer_Heuristic, History_Heuristic, Threat_History, Pawn_History.
 * Features: History_Heuristic#Continuation_History, History_Heuristic#Capture_History.
 */
import { BISHOP, KING, KNIGHT, MAX_PLY, PAWN, QUEEN, ROOK, moveFrom, moveTo } from "../../core/constants";
import { bb, hash, side } from "../../core/position";
import { KING_ATT, bishopAttacks, rookAttacks } from "../../core/tables";
import {
  CAPTURE_THREATS,
  HIST_BONUS_MAX,
  HIST_BONUS_MUL,
  HIST_BONUS_SUB,
  HIST_MALUS_MAX,
  HIST_MALUS_MUL,
  HIST_MALUS_SUB,
  THREAT_HISTORY,
} from "./params";
import { pawnAttacks } from "./geometry";
import { pawnKey } from "./state";

const HIST_MAX = 16384;
/**
 * Online running-EMA mean and MAD normalizers: 8192-sample quiet window (widest shift fitting i32 at worst-case
 * |h - mu| <= 12 * HIST_MAX) and 2048-sample capture window, 1/256 output scale clamped to ±4x MAD.
 */
const QUIET_EMA_SHIFT = 13;
const CAP_EMA_SHIFT = 11;
const HIST_EMA_INIT = 2048;
const HIST_EMA_FLOOR = 1024;
const HIST_NORM_MAX = 1024;
let quietHistMean: i32 = 0;
let quietHistEma: i32 = HIST_EMA_INIT << QUIET_EMA_SHIFT;
let capHistMean: i32 = 0;
let capHistEma: i32 = HIST_EMA_INIT << CAP_EMA_SHIFT;

/** (from attacked << 1 | to attacked) * 8192 + side * 4096 + (from | to << 6); butterflyIndex gives it */
export const butterfly = changetype<StaticArray<i16>>(memory.data(sizeof<i16>() * 4 * 2 * 4096));
/** pawn structures told apart, Stockfish b0658f09 PAWN_HISTORY_SIZE. Feature: Pawn_History. */
const PAWN_STRUCTURES = 512;
/** (pawn key's low bits) << 10 | (piece << 6 | square); pawnHistIndex gives it. 1 MiB */
export const pawnHist = changetype<StaticArray<i16>>(memory.data(sizeof<i16>() * PAWN_STRUCTURES * 1024));
/** a ply's (hash key, attacked squares) cache pair, 16 bytes per ply so probe hits one cache line */
const threatCache = memory.data(16 * (MAX_PLY + 2), 64);
/** (previous piece << 6 | its square) << 10 | (piece << 6 | square): 16 piece codes, so 2 MiB */
export const contHist = changetype<StaticArray<i16>>(memory.data(sizeof<i16>() * 1024 * 1024));
/**
 * (from attacked << 1 | to attacked) << 13 | (piece << 6 | square) << 3 | victim type;
 * the attacked bits are 0 without CAPTURE_THREATS.
 */
export const captureHist = changetype<StaticArray<i16>>(memory.data(sizeof<i16>() * 4 * 16 * 64 * 8));
/** one killer per ply, with room for the child of the deepest ply */
export const killers = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * (MAX_PLY + 2)));

export function clearHistory(): void {
  for (let i = 0; i < 4 * 2 * 4096; i++) butterfly[i] = 0;
  for (let i = 0; i < PAWN_STRUCTURES * 1024; i++) pawnHist[i] = 0;
  // no position hashes to all ones in practice, and a false match would only reuse a stale set for one node
  for (let i = 0; i < MAX_PLY + 2; i++) store<u64>(threatCache + (<usize>i << 4), ~(<u64>0));
  for (let i = 0; i < 1024 * 1024; i++) contHist[i] = 0;
  for (let i = 0; i < 4 * 16 * 64 * 8; i++) captureHist[i] = 0;
  for (let i = 0; i < MAX_PLY + 2; i++) killers[i] = 0;
  quietHistMean = 0;
  quietHistEma = HIST_EMA_INIT << QUIET_EMA_SHIFT;
  capHistMean = 0;
  capHistEma = HIST_EMA_INIT << CAP_EMA_SHIFT;
}

/** the bonus for the move that cut at `depth`, Weiss c735b8f Bonus. Feature: History_Heuristic. */
@inline export function bonusAt(depth: i32): i32 {
  return min(HIST_BONUS_MAX, max(0, HIST_BONUS_MUL * depth - HIST_BONUS_SUB));
}

/** the malus for each move tried before it */
@inline export function malusAt(depth: i32): i32 {
  return min(HIST_MALUS_MAX, max(0, HIST_MALUS_MUL * depth - HIST_MALUS_SUB));
}

@inline export function gravity(table: StaticArray<i16>, i: i32, bonus: i32): void {
  const e = <i32>table[i];
  table[i] = <i16>(e + bonus - (e * abs(bonus)) / HIST_MAX);
}

/**
 * Every square the opponent attacks, x-rays not counted (Ethereal 341c43f allAttackedSquares), for the node at `p`:
 * made on first use and kept while the ply stays at this position, so its singular search and each later move reuse it.
 * Feature: Threat_History.
 */
@inline export function attackedAt(p: i32): u64 {
  const slot = threatCache + (<usize>p << 4);
  if (load<u64>(slot) == hash) return load<u64>(slot, 8);
  return makeThreats(p);
}

/** the set that keys the butterfly table: attackedAt, or 0 when THREAT_HISTORY is off. Feature: Threat_History. */
@inline export function threatsAt(p: i32): u64 {
  return THREAT_HISTORY == 0 ? 0 : attackedAt(p);
}

/**
 * The set that keys capture history: attackedAt, or 0 when CAPTURE_THREATS is off.
 * Feature: History_Heuristic#Capture_History.
 */
@inline export function captureThreatsAt(p: i32): u64 {
  return CAPTURE_THREATS == 0 ? 0 : attackedAt(p);
}

/** makes and keeps the set attackedAt returns; apart from it so that a kept set costs its callers no call */
function makeThreats(p: i32): u64 {
  const them = side ^ 1;
  const bbBase = changetype<usize>(bb);
  const occ = load<u64>(bbBase) | load<u64>(bbBase, 64);
  const cBase = bbBase + (<usize>them << 6);
  let t = pawnAttacks(load<u64>(cBase, PAWN << 3), them) | KING_ATT[<i32>ctz(load<u64>(cBase, KING << 3))];
  // parallel all-knight attacks without a per-knight ctz loop or table lookup
  const n = load<u64>(cBase, KNIGHT << 3);
  const h1 = ((n >> 1) & 0x7f7f7f7f7f7f7f7f) | ((n << 1) & 0xfefefefefefefefe);
  const h2 = ((n >> 2) & 0x3f3f3f3f3f3f3f3f) | ((n << 2) & 0xfcfcfcfcfcfcfcfc);
  t |= (h1 << 16) | (h1 >> 16) | (h2 << 8) | (h2 >> 8);
  const queens = load<u64>(cBase, QUEEN << 3);
  let d = load<u64>(cBase, BISHOP << 3) | queens;
  if (d) {
    do {
      t |= bishopAttacks(<i32>ctz(d), occ);
      d &= d - 1;
    } while (d);
  }
  let r = load<u64>(cBase, ROOK << 3) | queens;
  if (r) {
    do {
      t |= rookAttacks(<i32>ctz(r), occ);
      r &= r - 1;
    } while (r);
  }
  const slot = threatCache + (<usize>p << 4);
  store<u64>(slot, hash);
  store<u64>(slot, t, 8);
  return t;
}

/** a quiet's butterfly entry for the side to move, given the node's attacked squares */
@inline export function butterflyIndex(m: i32, threats: u64): i32 {
  const bits = (<i32>((threats >> <u64>moveFrom(m)) & 1) << 1) | <i32>((threats >> <u64>moveTo(m)) & 1);
  return (bits << 13) | (side << 12) | (m & 4095);
}

/** the node's pawn-history row offset */
@inline export function pawnHistRow(): i32 {
  return (<i32>pawnKey & (PAWN_STRUCTURES - 1)) << 10;
}

/** a quiet's pawn-history entry: `pt` is its piece and square, as pieceTo gives them */
@inline export function pawnHistIndex(pt: i32): i32 {
  return pawnHistRow() | pt;
}

/** ridge-damped clamped step on a preloaded history entry `e`, avoiding a second table load */
@inline export function clampHist(v: i32): i16 {
  return <i16>max(-HIST_MAX, min(HIST_MAX, v));
}

/** read-only z-score normalization of a quiet ordering score into [-1024, +1024] (256 = 1x running MAD) */
@inline export function normQuietHist(h: i32): i32 {
  const mu = quietHistMean >> QUIET_EMA_SHIFT;
  const scale = max(HIST_EMA_FLOOR, quietHistEma >> QUIET_EMA_SHIFT);
  return max(-HIST_NORM_MAX, min(HIST_NORM_MAX, ((h - mu) << 8) / scale));
}

/**
 * Deterministic online mean-centered EMA z-score normalization for quiet search readers (Ratchet's own form;
 * uncentered |hist| normalization drifts negative across warm games as maluses accumulate, and raw unnormalized
 * multi-table sums in Ethereal 12.75 and Clockwork 641d9f5 drift across depths and time controls). Returns a
 * clamped 1/256-scale score in [-1024, +1024], where 0 is the running mean and 256 is one running MAD.
 * Feature: History_Heuristic.
 */
@inline export function observeQuietHist(h: i32): i32 {
  const mu = quietHistMean >> QUIET_EMA_SHIFT;
  const diff = h - mu;
  if (isDefined(SHADOW)) {
    if (!shadowActive()) {
      quietHistMean += diff;
      quietHistEma += abs(diff) - (quietHistEma >> QUIET_EMA_SHIFT);
    }
  } else {
    quietHistMean += diff;
    quietHistEma += abs(diff) - (quietHistEma >> QUIET_EMA_SHIFT);
  }
  const scale = max(HIST_EMA_FLOOR, quietHistEma >> QUIET_EMA_SHIFT);
  return max(-HIST_NORM_MAX, min(HIST_NORM_MAX, (diff << 8) / scale));
}

/** read-only z-score normalization of a capture history score into [-1024, +1024] (256 = 1x running MAD) */
@inline export function normCapHist(h: i32): i32 {
  const mu = capHistMean >> CAP_EMA_SHIFT;
  const scale = max(HIST_EMA_FLOOR, capHistEma >> CAP_EMA_SHIFT);
  return max(-HIST_NORM_MAX, min(HIST_NORM_MAX, ((h - mu) << 8) / scale));
}

/** current online quiet-history EMA mean, for end-of-search telemetry */
export function quietHistMeanNow(): i32 {
  return quietHistMean >> QUIET_EMA_SHIFT;
}

/** current online quiet-history EMA MAD scale, for end-of-search telemetry */
export function quietHistScaleNow(): i32 {
  return max(HIST_EMA_FLOOR, quietHistEma >> QUIET_EMA_SHIFT);
}

/** current online capture-history EMA mean, for end-of-search telemetry */
export function capHistMeanNow(): i32 {
  return capHistMean >> CAP_EMA_SHIFT;
}

/** current online capture-history EMA MAD scale, for end-of-search telemetry */
export function capHistScaleNow(): i32 {
  return max(HIST_EMA_FLOOR, capHistEma >> CAP_EMA_SHIFT);
}

/** observes one capture history score in the online mean/MAD EMA and returns its z-score in [-1024, +1024] */
@inline export function observeCapHist(h: i32): i32 {
  const mu = capHistMean >> CAP_EMA_SHIFT;
  const diff = h - mu;
  if (isDefined(SHADOW)) {
    if (!shadowActive()) {
      capHistMean += diff;
      capHistEma += abs(diff) - (capHistEma >> CAP_EMA_SHIFT);
    }
  } else {
    capHistMean += diff;
    capHistEma += abs(diff) - (capHistEma >> CAP_EMA_SHIFT);
  }
  const scale = max(HIST_EMA_FLOOR, capHistEma >> CAP_EMA_SHIFT);
  return max(-HIST_NORM_MAX, min(HIST_NORM_MAX, (diff << 8) / scale));
}
