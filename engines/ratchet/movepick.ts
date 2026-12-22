/**
 * The main search's staged move picker (Fruit 2.1 sort.cpp sort_init and sort_next for
 * the stages, Weiss c735b8f NextMove for the order): the TT move, captures that pass SEE,
 * the killer, quiets by history, then the captures that failed SEE. A queen promotion without a capture is
 * picked among the captures. The core generates legal moves only, so a
 * stage's moves need no legality test; the TT move and the killer, which come
 * from elsewhere in the tree, are tested before they are picked.
 *
 * Each ply owns a slice of MOVES and SCORES and a row of picker state, so a node
 * keeps its picker while its children run theirs.
 *
 * Features: Move_Generation#Staged_Move_Generation, Move_Ordering, Hash_Move.
 * Features: Static_Exchange_Evaluation#Move_Ordering, Killer_Heuristic, History_Heuristic.
 */
import { FLAG_EP, MAX_MOVES, MAX_PLY, PAWN, QUEEN, moveFrom, movePromo, moveTo } from "../../core/constants";
import { generateCaptures, generateQuiets, isLegal } from "../../core/movegen";
import { bb, board, side } from "../../core/position";
import {
  butterfly,
  butterflyIndex,
  captureHist,
  captureThreatsAt,
  contHist,
  pawnHist,
  pawnHistIndex,
  pawnHistRow,
  threatsAt,
} from "./history";
import { CAPTURE_THREATS, GOOD_CAPTURE_DIV, MVV, PAWN_HISTORY, PROMO_NOISY } from "./params";
import { seeGe } from "./see";
import { K_QUIET_GEN, X_GEN } from "./stats-slots";

export const STAGE_TT = 0;
const STAGE_GEN_NOISY = 1;
export const STAGE_GOOD_NOISY = 2;
export const STAGE_KILLER = 3;
const STAGE_GEN_QUIET = 4;
export const STAGE_QUIET = 5;
export const STAGE_BAD_NOISY = 6;
const STAGE_DONE = 7;

/** a quiet promotion sorts first among quiets, an underpromotion last */
const PROMO_SCORE = 1 << 20;
/** TT move score in qsearch and ProbCut, above every capture, promotion and history score */
export const TT_SCORE = 1 << 30;
/** the ranks a pawn promotes from, White's then Black's */
const RANK_7: u64 = 0xff000000000000;
const RANK_2: u64 = 0xff00;

export const MOVES = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY * MAX_MOVES));
export const SCORES = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY * MAX_MOVES));
const stage = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
const cur = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
const end = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
const badEnd = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
const ttOf = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
const killerOf = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
const cmOf = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
const fmOf = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
const f4Of = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
const f6Of = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
/** legal noisy count generated at `ply`, and legal quiet count (-1 until STAGE_GEN_QUIET runs) */
const noisyCount = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));
const quietCount = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_PLY));

/** estimated legal branching factor at `ply` for probability-normalized budget steps */
@inline export function nodeBranchEst(ply: i32, played: i32): i32 {
  const q = quietCount[ply];
  const n = q >= 0 ? noisyCount[ply] + q : max(24, noisyCount[ply] + 16);
  return max(played + 1, n);
}

/** the stage that gave the last move picked, by any ply: a caller reads it before it searches the move */
export let pickedStage = 0;
/**
 * Unified ordering history of the last move picked (6-table quiet score for quiets, captureHist for plain captures, 0
 * for TT moves and promotions): lets search.ts read move history without redundant table reloads.
 * Feature: Move_Ordering.
 */
export let pickedHist = 0;

/** remaining unpicked quiets at `ply` during STAGE_QUIET, or -1 outside STAGE_QUIET; read only by STATS/SHADOW */
@inline export function quietRemaining(ply: i32): i32 {
  return stage[ply] == STAGE_QUIET ? end[ply] - cur[ply] : -1;
}

/** remaining unpicked bad captures at `ply` during STAGE_BAD_NOISY, or 0 outside it; read only by STATS/SHADOW */
@inline export function badNoisyRemaining(ply: i32): i32 {
  return stage[ply] == STAGE_BAD_NOISY ? badEnd[ply] - cur[ply] : 0;
}

/** start index of remaining unpicked bad captures in MOVES at `ply`; read only by SHADOW */
@inline export function badNoisyCur(ply: i32): i32 {
  return cur[ply];
}

/** end index (exclusive) of bad captures in MOVES at `ply`; read only by SHADOW */
@inline export function badNoisyEnd(ply: i32): i32 {
  return badEnd[ply];
}

/** whether `ply`'s picker is currently in STAGE_QUIET; read only by SHADOW */
@inline export function quietStageActive(ply: i32): bool {
  return stage[ply] == STAGE_QUIET;
}

/** start index of remaining unpicked quiets in MOVES/SCORES at `ply`; read only by SHADOW */
@inline export function quietCur(ply: i32): i32 {
  return cur[ply];
}

/** end index (exclusive) of quiets in MOVES/SCORES at `ply`; read only by SHADOW */
@inline export function quietEnd(ply: i32): i32 {
  return end[ply];
}

/** killer move recorded on `ply`'s picker; read only by SHADOW */
@inline export function killerAt(ply: i32): i32 {
  return killerOf[ply];
}

/** the piece type a capture takes */
@inline export function victimOf(m: i32): i32 {
  return m & FLAG_EP ? PAWN : <i32>board[moveTo(m)] & 7;
}

/** whether a move captures or promotes */
@inline export function isNoisy(m: i32): bool {
  return (m & (FLAG_EP | (7 << 12))) != 0 || board[moveTo(m)] != 0;
}

/**
 * a capture's index in captureHist; `threats` is captureThreatsAt of its node, whose bits for the from and to squares
 * join the index (Ethereal b0e3d52 underlying_capture_history). Feature: History_Heuristic#Capture_History.
 */
@inline export function captureIndex(m: i32, threats: u64): i32 {
  const from = moveFrom(m);
  const to = moveTo(m);
  const v = m & FLAG_EP ? PAWN : <i32>board[to] & 7;
  const i = ((((<i32>board[from]) << 6) | to) << 3) | v;
  if (CAPTURE_THREATS == 0) return i;
  return (<i32>((threats >> <u64>from) & 1) << 14) | (<i32>((threats >> <u64>to) & 1) << 13) | i;
}

/** a move's piece and square, the low half of a continuation-history index */
@inline export function pieceTo(m: i32): i32 {
  return ((<i32>board[moveFrom(m)]) << 6) | moveTo(m);
}

/**
 * A capture's order: the victim's value plus capture history; a queen promotion
 * adds a queen. `threats` is captureIndex's.
 */
@inline export function captureScore(m: i32, threats: u64): i32 {
  const from = moveFrom(m);
  const to = moveTo(m);
  const v = m & FLAG_EP ? PAWN : <i32>board[to] & 7;
  let idx = ((((<i32>board[from]) << 6) | to) << 3) | v;
  if (CAPTURE_THREATS != 0) {
    idx |= (<i32>((threats >> <u64>from) & 1) << 14) | (<i32>((threats >> <u64>to) & 1) << 13);
  }
  let s = MVV[v] + <i32>captureHist[idx];
  if (m & (7 << 12)) {
    if (movePromo(m) == QUEEN) s += MVV[QUEEN];
    else s -= PROMO_SCORE;
  }
  return s;
}

/**
 * a quiet's order: butterfly plus 1-, 2- and 4-ply continuation history (Stockfish
 * 10 MovePicker::score<QUIETS>) plus the 6-ply (Clockwork 3dd022c History::get_conthist) plus pawn
 * history (Stockfish b0658f09 MovePicker::score<QUIETS>, Weiss 20c95ce GetQuietHistory); `cm`, `fm`, `f4` and `f6`
 * are -1 when there is no such move, and `threats` is the node's attacked squares.
 * Features: History_Heuristic, Threat_History, History_Heuristic#Continuation_History, Pawn_History.
 */
@inline export function quietScore(m: i32, cm: i32, fm: i32, f4: i32, f6: i32, threats: u64): i32 {
  const promo = movePromo(m);
  if (promo) return promo == QUEEN ? PROMO_SCORE : -PROMO_SCORE;
  const pt = pieceTo(m);
  let s = <i32>butterfly[butterflyIndex(m, threats)];
  if (PAWN_HISTORY != 0) s += <i32>pawnHist[pawnHistIndex(pt)];
  if (cm >= 0) s += <i32>contHist[cm + pt];
  if (fm >= 0) s += <i32>contHist[fm + pt];
  if (f4 >= 0) s += <i32>contHist[f4 + pt];
  if (f6 >= 0) s += <i32>contHist[f6 + pt];
  return s;
}

export function initPicker(ply: i32, ttMove: i32, killer: i32, cm: i32, fm: i32, f4: i32, f6: i32): void {
  if (isDefined(STATS)) statSet(X_GEN + ply, -1);
  stage[ply] = ttMove ? STAGE_TT : STAGE_GEN_NOISY;
  ttOf[ply] = ttMove;
  killerOf[ply] = killer != ttMove ? killer : 0;
  cmOf[ply] = cm;
  fmOf[ply] = fm;
  f4Of[ply] = f4;
  f6Of[ply] = f6;
  noisyCount[ply] = 0;
  quietCount[ply] = -1;
}

/**
 * puts a ply's picker back to just after its TT move: the singular search reruns
 * the node at the same ply, and it starts while the TT move is the only move the
 * ply's picker has given, before it has generated any
 */
export function resumeAfterTT(ply: i32, ttMove: i32, killer: i32, cm: i32, fm: i32, f4: i32, f6: i32): void {
  initPicker(ply, ttMove, killer, cm, fm, f4, f6);
  stage[ply] = STAGE_GEN_NOISY;
}

/** first index of the maximum score in [from, to), where to - from >= 8, using wasm simd128 */
function bestIndexSimd(from: i32, to: i32): i32 {
  const base = changetype<usize>(SCORES);
  const pStart = base + (<usize>from << 2);
  const pEnd = base + (<usize>(to - 4) << 2);
  let vmax0 = v128.load(pStart);
  let vmax1 = v128.load(pEnd);
  let p = pStart + 16;
  while (p + 16 < pEnd) {
    vmax0 = i32x4.max_s(vmax0, v128.load(p));
    vmax1 = i32x4.max_s(vmax1, v128.load(p + 16));
    p += 32;
  }
  if (p < pEnd) vmax0 = i32x4.max_s(vmax0, v128.load(p));
  const vmax = i32x4.max_s(vmax0, vmax1);
  const vmax2 = i32x4.max_s(vmax, v128.shuffle<i32>(vmax, vmax, 2, 3, 0, 1));
  const vmax4 = i32x4.max_s(vmax2, v128.shuffle<i32>(vmax2, vmax2, 1, 0, 3, 2));
  let p2 = pStart;
  while (p2 < pEnd) {
    const mask = i32x4.bitmask(i32x4.eq(v128.load(p2), vmax4));
    if (mask) return <i32>((p2 - base) >> 2) + <i32>ctz(mask);
    p2 += 16;
  }
  const mask = i32x4.bitmask(i32x4.eq(v128.load(pEnd), vmax4));
  return to - 4 + <i32>ctz(mask);
}

/** first index of the maximum score in [from, to), where to - from >= 2 */
@inline function bestIndex(from: i32, to: i32): i32 {
  if (to - from >= 8) return bestIndexSimd(from, to);
  let best = from;
  let bs = SCORES[from];
  let i = from + 1;
  do {
    const s = SCORES[i];
    if (s > bs) {
      bs = s;
      best = i;
    }
    i++;
  } while (i < to);
  return best;
}

/** returns the best-scored move of [from, to), moving [from]'s move and score into the vacated slot */
@inline export function pickBest(from: i32, to: i32): i32 {
  if (to - from <= 1) return MOVES[from];
  const best = bestIndex(from, to);
  const m = MOVES[best];
  if (best != from) {
    MOVES[best] = MOVES[from];
    SCORES[best] = SCORES[from];
  }
  return m;
}

/**
 * the next move of the node at `ply`, or 0 when none is left; with `skipQuiets`, quiets are passed over.
 * Stages are strictly monotonic, so the switch dispatches once on entry and falls straight through on
 * empty stages instead of looping back through `br_table`.
 */
export function nextMove(ply: i32, skipQuiets: bool): i32 {
  switch (stage[ply]) {
    case STAGE_TT: {
      stage[ply] = STAGE_GEN_NOISY;
      pickedStage = STAGE_TT;
      pickedHist = 0;
      return ttOf[ply];
    }
    case STAGE_GEN_NOISY: {
      const base = ply * MAX_MOVES;
      let e = generateCaptures(MOVES, base);
      // the core lists a queen promotion without a capture among the quiets; check unblocked 7th-rank pawns directly
      // in square order so noisy generation avoids a full quiet pass (Stockfish 10 make_promotions,
      // Stash 37 extmove_generate_pawn_noisy). Feature: Move_Ordering.
      if (PROMO_NOISY != 0) {
        let pawns = bb[(side << 3) | PAWN] & (side == 0 ? RANK_7 : RANK_2);
        if (pawns) {
          const occ = bb[0] | bb[8];
          pawns &= side == 0 ? ~(occ >> 8) : ~(occ << 8);
          const fwd = side == 0 ? 8 : -8;
          while (pawns) {
            const from = <i32>ctz(pawns);
            pawns &= pawns - 1;
            const m = from | ((from + fwd) << 6) | (QUEEN << 12);
            if (isLegal(m)) MOVES[e++] = m;
          }
        }
      }
      cur[ply] = base;
      end[ply] = e;
      badEnd[ply] = base;
      noisyCount[ply] = e - base;
      if (e > base) {
        const ct = captureThreatsAt(ply);
        for (let i = base; i < e; i++) SCORES[i] = captureScore(MOVES[i], ct);
      }
      // falls through to STAGE_GOOD_NOISY
    }
    case STAGE_GOOD_NOISY: {
      const e = end[ply];
      let c = cur[ply];
      if (c < e) {
        const tt = ttOf[ply];
        do {
          const best = e - c > 1 ? bestIndex(c, e) : c;
          const m = MOVES[best];
          const s = SCORES[best];
          if (best != c) {
            MOVES[best] = MOVES[c];
            SCORES[best] = SCORES[c];
          }
          c++;
          if (m == tt) continue;
          const h = (m & (7 << 12)) == 0 ? s - MVV[victimOf(m)] : 0;
          // Clockwork 26eccaa MovePicker::next: the bar for a good capture falls as its score rises, by a divisor.
          // Feature: Static_Exchange_Evaluation#Move_Ordering.
          if (!seeGe(m, -s / GOOD_CAPTURE_DIV)) {
            const b = badEnd[ply];
            MOVES[b] = m;
            SCORES[b] = h;
            badEnd[ply] = b + 1;
            continue;
          }
          cur[ply] = c;
          stage[ply] = STAGE_GOOD_NOISY;
          pickedStage = STAGE_GOOD_NOISY;
          pickedHist = h;
          return m;
        } while (c < e);
      }
      // falls through to STAGE_KILLER
    }
    case STAGE_KILLER: {
      const k = killerOf[ply];
      if (k && !skipQuiets && !isNoisy(k) && isLegal(k)) {
        stage[ply] = STAGE_GEN_QUIET;
        pickedStage = STAGE_KILLER;
        pickedHist = quietScore(k, cmOf[ply], fmOf[ply], f4Of[ply], f6Of[ply], threatsAt(ply));
        return k;
      }
      // falls through to STAGE_GEN_QUIET
    }
    case STAGE_GEN_QUIET: {
      if (!skipQuiets) {
        const from = end[ply];
        const e = generateQuiets(MOVES, from);
        cur[ply] = from;
        end[ply] = e;
        quietCount[ply] = e - from;
        if (from < e) {
          const cm = cmOf[ply];
          const fm = fmOf[ply];
          const f4 = f4Of[ply];
          const f6 = f6Of[ply];
          const threats = threatsAt(ply);
          // inlined quietScore with pawnHistRow() and side offset hoisted out of the loop
          const ph = pawnHistRow();
          const sb = side << 12;
          let i = from;
          do {
            const m = MOVES[i];
            if (m & (7 << 12)) {
              SCORES[i] = movePromo(m) == QUEEN ? PROMO_SCORE : -PROMO_SCORE;
            } else {
              const pt = pieceTo(m);
              const bits = (<i32>((threats >> <u64>moveFrom(m)) & 1) << 1) | <i32>((threats >> <u64>moveTo(m)) & 1);
              let s = <i32>butterfly[(bits << 13) | sb | (m & 4095)];
              if (PAWN_HISTORY != 0) s += <i32>pawnHist[ph | pt];
              if (cm >= 0) s += <i32>contHist[cm + pt];
              if (fm >= 0) s += <i32>contHist[fm + pt];
              if (f4 >= 0) s += <i32>contHist[f4 + pt];
              if (f6 >= 0) s += <i32>contHist[f6 + pt];
              SCORES[i] = s;
            }
            i++;
          } while (i < e);
          // the generated quiets and their scores, for a read's replay of the order (core/stat.ts)
          if (isDefined(STATS)) {
            const g = statRecord(K_QUIET_GEN, 2 * (e - from));
            if (g >= 0) {
              statWord(g, 1, cm);
              statWord(g, 2, fm);
              statWord(g, 3, f4);
              statWord(g, 4, f6);
              statWord(g, 5, ph);
              statWord(g, 6, ply);
              statWord(g, 7, e - from);
              for (let i = from; i < e; i++) {
                const m = MOVES[i];
                const promo = movePromo(m);
                const bits = (<i32>((threats >> <u64>moveFrom(m)) & 1) << 1) | <i32>((threats >> <u64>moveTo(m)) & 1);
                const w = promo
                  ? (m & 4095) | (1 << 25) | (promo == QUEEN ? 1 << 26 : 0)
                  : (bits << 13) | sb | (m & 4095) | (pieceTo(m) << 15);
                statWord(g, 12 + 2 * (i - from), w);
                statWord(g, 13 + 2 * (i - from), SCORES[i]);
              }
            }
            statSet(X_GEN + ply, g);
          }
        }
      }
      // falls through to STAGE_QUIET
    }
    case STAGE_QUIET: {
      if (!skipQuiets) {
        const e = end[ply];
        let c = cur[ply];
        if (c < e) {
          const tt = ttOf[ply];
          const k = killerOf[ply];
          do {
            const best = e - c > 1 ? bestIndex(c, e) : c;
            const m = MOVES[best];
            const s = SCORES[best];
            if (best != c) {
              MOVES[best] = MOVES[c];
              SCORES[best] = SCORES[c];
            }
            c++;
            if (m == tt || m == k || (PROMO_NOISY != 0 && movePromo(m) == QUEEN)) continue;
            cur[ply] = c;
            stage[ply] = STAGE_QUIET;
            pickedStage = STAGE_QUIET;
            pickedHist = (m & (7 << 12)) == 0 ? s : 0;
            return m;
          } while (c < e);
        }
      }
      cur[ply] = ply * MAX_MOVES;
      // falls through to STAGE_BAD_NOISY
    }
    case STAGE_BAD_NOISY: {
      const e = badEnd[ply];
      let c = cur[ply];
      if (c < e) {
        const tt = ttOf[ply];
        do {
          const m = MOVES[c];
          const h = SCORES[c];
          c++;
          if (m == tt) continue;
          cur[ply] = c;
          stage[ply] = STAGE_BAD_NOISY;
          pickedStage = STAGE_BAD_NOISY;
          pickedHist = h;
          return m;
        } while (c < e);
      }
      stage[ply] = STAGE_DONE;
      return 0;
    }
    default:
      return 0;
  }
}
