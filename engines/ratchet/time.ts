/**
 * Time use: a soft limit checked between iterations and a hard limit checked
 * inside the search (Stockfish bb751d6c, its first commit, think() with
 * MaxSearchTime and AbsoluteMaxSearchTime; the constants are Weiss c735b8f
 * InitTimeManagement). Between iterations the soft limit is scaled by two factors:
 *
 * - the best move's share of the nodes (Koivisto 51747be9 spentEffort, Weiss 1401211
 *   IterativeDeepening);
 * - the score's fall over three iterations (Berserk 787b2e1b scoreChangeFactor, the
 *   first of its two terms). Stash 37's one-iteration factor, timeman_scale_score_diff,
 *   is rejected: it halved the limit on a rise and doubled it on a fall.
 *
 * The search does not stop while the last iteration changed the best move: Weiss 216d6c1
 * AspirationWindow `uncertain`, which compares the new best move with the previous
 * iteration's. Stash 37's table for how long the best move has held,
 * BestmoveStabilityScale, is left out: its first row could not act behind `uncertain`,
 * and the node share already reads a settled move.
 *
 * In sudden death with an increment under the overhead, the multi-move net overhead
 * reserve is capped at TM_SD_RESERVE_CAP / 4096 of the clock. Two forms are rejected:
 * Stockfish 23493de0 TimeManagement::init's one-move-per-20-ms fall holds back half of a
 * low clock (and applies at every increment), while single-overhead deduction
 * (Ethereal 60f4d5c tm_init, Lynx ae1c2768 TimeManager.cs) changes every clock and leaves
 * too little cushion in ultra-fast sudden death. Clocks whose increment pays the overhead
 * are unchanged.
 *
 * With moves to go, the soft limit divides a padded horizon (Ethereal 0e47e9b tm_init)
 * and the hard multiplier tapers toward the control (Stockfish 19 TimeManagement::init
 * maxScale). Rejected: Weiss c735b8f InitTimeManagement's unpadded 0.7 / mtg with an
 * untapered hard multiplier, which hoards early clock and risks the last moves.
 *
 * Every limit is in the host clock's milliseconds. Under the node clock the host
 * counts nodes as time, so these rules stay deterministic there.
 *
 * Features: Time_Management, Time_Management#Soft_Bound, Best_Move_Node_Share, Extra_Time_on_Falling_Score.
 */
import {
  TM_FALL_BASE,
  TM_FALL_MAX,
  TM_FALL_MIN,
  TM_FALL_PER,
  TM_HARD_CAP,
  TM_HARD_MUL,
  TM_INC_MOVES,
  TM_MTG_CAP,
  TM_MTG_HARD_BASE,
  TM_MTG_HARD_PER,
  TM_MTG_PAD,
  TM_MTG_SHARE,
  TM_NODE_BASE,
  TM_NODE_MUL,
  TM_ONE_MOVE,
  TM_OVERHEAD,
  TM_SD_RESERVE_CAP,
  TM_SHARE,
  TM_SHARE_CAP,
} from "./params";
import { hostClock, hostPoll } from "../../core/host";

/** uniform binary radix for every fractional TM_* constant in params.ts */
const TM_SCALE: f64 = 4096.0;

/** whether this search has a clock to keep */
export let timed = false;
let start: f64 = 0;
let soft: f64 = 0;
let hard: f64 = 0;
/** the last iterations' scores, oldest first, and how many of them this search has */
let score1 = 0;
let score2 = 0;
let score3 = 0;
let scores = 0;

// The trace of the last timed search, for timeTrace: which rule ended it, and the last values the soft rule read.
const RULE_NONE = 0;
const RULE_SOFT = 1;
const RULE_HARD_BETWEEN = 2;
const RULE_HARD_INSIDE = 3;
const RULE_HOST = 4;
const RULE_NODES = 5;
const CAP_NONE = 0;
const CAP_ONE = 1;
const CAP_SHARE = 2;
const CAP_HARD = 3;
let traceRule = RULE_NONE;
let traceElapsed: f64 = 0;
let traceScore: f64 = 1;
let traceNode: f64 = 1;
let traceVeto = 0;
let traceBestShare: f64 = -1;
let traceCap = CAP_NONE;

/**
 * Sets the limits of one search from the host's (a limit not given is negative):
 * the side to move's clock and increment, moves to go, or a fixed move time.
 * With none of them the search is untimed. `legalMoves` is the root's count.
 */
export function startClock(timeMs: f64, incMs: f64, movesToGo: i32, moveTimeMs: f64, legalMoves: i32): void {
  start = hostClock(0);
  timed = true;
  scores = 0;
  traceRule = RULE_NONE;
  traceElapsed = 0;
  traceScore = 1;
  traceNode = 1;
  traceVeto = 0;
  traceBestShare = -1;
  traceCap = CAP_NONE;
  const overhead = <f64>TM_OVERHEAD;
  if (moveTimeMs >= 0) {
    soft = f64.MAX_VALUE;
    hard = max<f64>(1, moveTimeMs - overhead);
  } else if (timeMs >= 0) {
    const inc = max<f64>(0, incMs);
    const hardCapFrac = <f64>TM_HARD_CAP / TM_SCALE;
    let hardMul = <f64>TM_HARD_MUL / TM_SCALE;
    if (movesToGo > 0) {
      const mtg = <f64>min(movesToGo, TM_MTG_CAP);
      const left = max<f64>(1, timeMs + mtg * (inc - overhead));
      const rawSoft = (left * (<f64>TM_MTG_SHARE / TM_SCALE)) / (mtg + <f64>TM_MTG_PAD);
      const capSoft = hardCapFrac * timeMs;
      if (rawSoft >= capSoft) {
        soft = capSoft;
        traceCap = CAP_SHARE;
      } else {
        soft = rawSoft;
      }
      hardMul = min<f64>(hardMul, (<f64>TM_MTG_HARD_BASE + <f64>TM_MTG_HARD_PER * mtg) / TM_SCALE);
    } else {
      // Each move counted ahead brings one increment and costs one overhead. When increment is
      // under overhead, cap the multi-move net reserve at TM_SD_RESERVE_CAP / 4096 of the clock
      // so a low sudden-death clock is neither halved nor stripped of its safety cushion.
      const incMoves = <f64>TM_INC_MOVES;
      const left =
        inc < overhead
          ? max<f64>(1, timeMs - min<f64>(incMoves * (overhead - inc), (<f64>TM_SD_RESERVE_CAP / TM_SCALE) * timeMs))
          : max<f64>(1, timeMs + incMoves * (inc - overhead));
      const rawSoft = left * (<f64>TM_SHARE / TM_SCALE);
      const capSoft = (<f64>TM_SHARE_CAP / TM_SCALE) * timeMs;
      if (rawSoft >= capSoft) {
        soft = capSoft;
        traceCap = CAP_SHARE;
      } else {
        soft = rawSoft;
      }
    }
    const rawHard = hardMul * soft;
    const capHard = hardCapFrac * timeMs - overhead;
    if (rawHard >= capHard) {
      hard = max<f64>(1, capHard);
      if (traceCap == CAP_NONE) traceCap = CAP_HARD;
    } else {
      hard = max<f64>(1, rawHard);
    }
    const oneMove = <f64>TM_ONE_MOVE;
    if (legalMoves == 1 && oneMove < soft) {
      soft = oneMove;
      traceCap = CAP_ONE;
    }
  } else {
    timed = false;
  }
}

/** an untimed search: it stops at its depth or at the host's stop */
export function noClock(): void {
  timed = false;
}

/** the node limit of the next goClock search, from a `go nodes`; negative for none */
let nodeLimit: f64 = -1;

/**
 * Sets the node limit of the next goClock search, which clears it at its end; negative for none. The search
 * reads it where it reads the clock, every 1024 nodes and between iterations, so it stops less than 1024
 * nodes past the limit, once its first iteration is done. This follows Stockfish 19 SearchManager::check_time,
 * which tests `Limits.nodes` at its periodic clock check. Rejected: Ethereal 0e47e9b tm_stop_early and
 * Weiss c735b8f OutOfTime test the limit at every node, exact at the cost of a compare in every node.
 * Feature: Time_Management.
 */
export function setNodeLimit(nodes: f64): void {
  nodeLimit = nodes;
}

/**
 * Whether the search must stop now: the host has input waiting, its node limit
 * is reached, or the hard limit has passed.
 */
export function mustStop(nodes: f64): bool {
  if (hostPoll()) {
    traceRule = RULE_HOST;
    return true;
  }
  if (nodeLimit >= 0 && nodes >= nodeLimit) {
    traceRule = RULE_NODES;
    return true;
  }
  if (!timed) return false;
  const elapsed = hostClock(nodes) - start;
  if (elapsed < hard) return false;
  traceRule = RULE_HARD_INSIDE;
  traceElapsed = elapsed;
  return true;
}

/**
 * whether to start another iteration, given the best move's share of the nodes,
 * whether it just changed, and the iteration's score
 */
export function mayContinue(nodes: f64, bestShare: f64, uncertain: bool, score: i32): bool {
  if (nodeLimit >= 0 && nodes >= nodeLimit) {
    traceRule = RULE_NODES;
    return false;
  }
  if (!timed) return true;
  // a rise counts as no fall; before three iterations there is no window, so no factor
  const fallMin = <f64>TM_FALL_MIN / TM_SCALE;
  const fallMax = <f64>TM_FALL_MAX / TM_SCALE;
  const fallBase = <f64>TM_FALL_BASE / TM_SCALE;
  const fallPer = <f64>TM_FALL_PER / TM_SCALE;
  const scale: f64 =
    scores >= 3 ? max<f64>(fallMin, min<f64>(fallMax, fallBase + fallPer * <f64>max(0, score1 - score))) : 1;
  score1 = score2;
  score2 = score3;
  score3 = score;
  scores++;
  const node = <f64>TM_NODE_BASE / TM_SCALE + (<f64>TM_NODE_MUL / TM_SCALE) * (1 - bestShare);
  const elapsed = hostClock(nodes) - start;
  traceElapsed = elapsed;
  traceScore = scale;
  traceNode = node;
  traceBestShare = bestShare;
  if (elapsed >= hard) {
    traceRule = RULE_HARD_BETWEEN;
    return false;
  }
  const over = elapsed >= soft * scale * node;
  if (uncertain) {
    if (over) traceVeto++;
    return true;
  }
  if (over) traceRule = RULE_SOFT;
  return !over;
}

/**
 * The last timed search's record, by field: 0 the rule that ended it (0 none: its depth, or no move to search; 1 the
 * soft limit; 2 the hard limit between iterations; 3 the hard limit inside one; 4 the host's stop; 5 the node limit),
 * 1 the clock's milliseconds it took, 2 the soft limit, 3 the hard limit, 4 the score factor, 5 the node factor, 6 the
 * iterations that went on past the soft limit because the best move had just changed, 7 the raw best-move node share
 * (-1 when mayContinue did not run), and 8 the startClock cap hit (0 none, 1 one-move, 2 share, 3 hard). It shows a
 * time rule that is dead or wrong in a match's trace.
 */
export function timeTrace(field: i32): f64 {
  switch (field) {
    case 0: return <f64>traceRule;
    case 1: return traceElapsed;
    case 2: return soft;
    case 3: return hard;
    case 4: return traceScore;
    case 5: return traceNode;
    case 6: return <f64>traceVeto;
    case 7: return traceBestShare;
    case 8: return <f64>traceCap;
    default: return -1;
  }
}
