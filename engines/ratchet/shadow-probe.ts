/**
 * Read-only counterfactual shadow probe and out-of-tree Regime-2 verifier, compiled ONLY by `engines/ratchet/shadow.ts`
 * (`--use STATS=1 --use SHADOW=1`). All hooks called from `search.ts` and `core/stat.ts` are `@global` functions behind
 * `if (isDefined(SHADOW))`, so normal, WASI, tuning and stats builds never resolve this file and stay byte-identical.
 *
 * Faithful single-site counterfactuals:
 * - `runEntryShadow` skips only the triggering pre-loop site (RFP or RAZOR) at ply `p`, leaving downstream pre-loop
 *   sites (NMP, ProbCut, IIR) and the move loop active.
 * - `runQuietTailShadow` (unified quiet-tail budget pruning) and `runMoveShadow` (non-quiet-tail budget pruning,
 *   SEE_QUIET, SEE_NOISY) keep real picker move order, downstream SEE filters, check extensions, and live fractional
 *   budget reduction + PVS re-search. When downstream pruners absorb every candidate move (`tested == 0`), the
 *   record sets `SF_ABSORBED` with zero shadow nodes spent.
 */
import { MAX_MOVES, QUEEN, movePromo } from "../../core/constants";
import { generateQuiets } from "../../core/movegen";
import { board, castling, ep, halfmove, hash, inCheck, side } from "../../core/position";
import { normQuietHist, threatsAt } from "./history";
import {
  MOVES,
  SCORES,
  STAGE_GOOD_NOISY,
  STAGE_KILLER,
  STAGE_QUIET,
  killerAt,
  pieceTo,
  quietCur,
  quietEnd,
  quietScore,
  quietStageActive,
  quietTier1Score,
} from "./movepick";
import {
  BUDGET_ALPHA_RAISE,
  BUDGET_SELECTIVE,
  CHECK_EXT,
  LMR_DEEPER,
  LMR_SHALLOWER,
  PROMO_NOISY,
  SEE_DEPTH,
} from "./params";
import {
  HALF_PLY,
  INF,
  MAX_DEPTH,
  PLY,
  QUIETS_MAX,
  SS,
  budgetHistTerm,
  budgetNodeBase,
  budgetScoreCost,
  budgetStep256,
  getRootDepth,
  quietsTried,
  search,
  seeNoisyBar,
  seeQuietBar,
  setKnownCheck,
  setRootDepth,
  ssCont,
  ssDouble,
  ssFailHigh,
  ssMove,
  ssQuietNumber,
  ssRaw,
  ssStatic,
  startSearch,
  think,
} from "./search";
import { seeGe } from "./see";
import { doMove, refresh, undoMove } from "./state";
import {
  K_SHADOW,
  K_SHADOW_DEEP,
  SF_ABSORBED,
  SF_BEAT_ALPHA,
  SF_BEAT_BEST,
  SF_BEAT_BETA,
  SF_CAPPED,
  SF_TAIL,
  SH_FUTILITY,
  SH_NMP,
  SH_PROBCUT,
  SH_RFP,
  X_NODE,
} from "./stats-slots";
import { noClock } from "./time";
import { ttEnable } from "./tt";

// ---------------------------------------------------------------- state

let inShadow = false;
let muted = false;
let shadowStopped = false;
let shadowSkipPly = -1;
let shadowSkipSite = -1;
let shadowNodes = 0;
let shadowLimit = 2048;
let shadowRateMask = -1;
let shadowDeepRateMask = -1;
let shadowSiteMask = 0;
let shadowNodesTotal: f64 = 0;
let verifyRootSkipPre = false;
let verifyLimit: u64 = 0;
let verifyWasCapped = false;

const shadowMoves = new StaticArray<i32>(MAX_MOVES);
const shadowScores = new StaticArray<i32>(MAX_MOVES);
const shadowSiteCount = new StaticArray<i32>(24);

// ---------------------------------------------------------------- exports

/** configures read-only shadow sampling for the shadow build */
export function shadowConfig(rateMask: i32, maxNodes: i32, siteMask: i32, deepRateMask: i32): void {
  for (let i = 0; i < 24; i++) shadowSiteCount[i] = 0;
  shadowRateMask = rateMask;
  shadowLimit = maxNodes > 0 ? maxNodes : 2048;
  shadowSiteMask = siteMask;
  shadowDeepRateMask = deepRateMask >= -1 ? deepRateMask : rateMask;
  shadowNodesTotal = 0;
}

export function shadowTotalNodes(): f64 {
  return shadowNodesTotal;
}

export function boardHashLo(): u32 {
  return <u32>(hash & 0xffffffff);
}

export function boardHashHi(): u32 {
  return <u32>(hash >> 32);
}

export function verifyCapped(): i32 {
  return verifyWasCapped ? 1 : 0;
}

/**
 * Out-of-tree Regime-2 verifier: runs optional iterative-deepening warmup up to `warmupDepth`, then searches the
 * current position at `(alpha, beta, depth, cutNode)` skipping root pre-loop pruning.
 */
export function verifyNode(
  alpha: i32,
  beta: i32,
  depth: i32,
  cutNode: bool,
  warmupDepth: i32,
  maxNodes: i32,
): i32 {
  refresh();
  noClock();
  const savedMask = shadowSiteMask;
  shadowSiteMask = 0;
  verifyWasCapped = false;
  verifyLimit = maxNodes > 0 ? <u64>maxNodes : 0;
  verifyRootSkipPre = false;
  if (warmupDepth > 0) {
    think(min(warmupDepth, MAX_DEPTH));
  }
  let v = 0;
  if (!verifyWasCapped) {
    startSearch();
    setRootDepth(max(depth, 16));
    verifyRootSkipPre = true;
    verifyLimit = maxNodes > 0 ? <u64>maxNodes : 0;
    v = search(alpha, beta, min(depth, MAX_DEPTH) << 8, cutNode);
    verifyRootSkipPre = false;
  }
  verifyLimit = 0;
  shadowSiteMask = savedMask;
  return v;
}

// ---------------------------------------------------------------- global hooks

@global @inline export function shadowActive(): bool {
  return inShadow;
}

@global @inline export function shadowMuted(): bool {
  return muted;
}

@global @inline export function shadowStoppedNow(): bool {
  return shadowStopped;
}

/** advances shadow node count; returns true when the per-shadow cap is reached */
@global @inline export function shadowNodeTick(): bool {
  shadowNodes++;
  if (shadowNodes >= shadowLimit) {
    shadowStopped = true;
    return true;
  }
  return false;
}

/** returns true when an out-of-tree verifyNode call has hit its node cap */
@global @inline export function shadowVerifyCapHit(nodes: u64): bool {
  if (verifyLimit > 0 && nodes >= verifyLimit) {
    verifyWasCapped = true;
    return true;
  }
  return false;
}

@global @inline export function shadowSkipPre(p: i32): bool {
  return (
    (verifyRootSkipPre && p == 0) ||
    (inShadow && shadowSkipPly == p && (shadowSkipSite == SH_NMP || shadowSkipSite == SH_PROBCUT))
  );
}

@global @inline export function shadowSkipSiteAt(p: i32, site: i32): bool {
  return inShadow && shadowSkipPly == p && shadowSkipSite == site;
}

@global @inline export function shadowSkipProbcut(p: i32): bool {
  return (verifyRootSkipPre && p == 0) || (inShadow && shadowSkipPly == p && shadowSkipSite == SH_PROBCUT);
}

@global @inline export function shadowSkipIir(p: i32): bool {
  return verifyRootSkipPre && p == 0;
}

@global @inline export function shadowClearSkip(p: i32): void {
  if (inShadow && shadowSkipPly == p) {
    shadowSkipPly = -1;
    shadowSkipSite = -1;
  }
}

// ---------------------------------------------------------------- Regime 1 & Regime 2

@inline function shouldShadow(site: i32): bool {
  if (inShadow || (shadowSiteMask & (1 << site)) == 0 || shadowRateMask < 0 || !statLogs(K_SHADOW)) return false;
  const c = shadowSiteCount[site];
  shadowSiteCount[site] = c + 1;
  return (c & shadowRateMask) == 0;
}

@inline function shouldShadowDeep(site: i32): bool {
  if (inShadow || (shadowSiteMask & (1 << site)) == 0 || shadowDeepRateMask < 0 || !statLogs(K_SHADOW_DEEP)) {
    return false;
  }
  const idx = 12 + site;
  const c = shadowSiteCount[idx];
  shadowSiteCount[idx] = c + 1;
  return (c & shadowDeepRateMask) == 0;
}

/** Regime 1: read-only counterfactual at ply `p` skipping the triggering pre-loop site (RFP, RAZOR, NMP, PROBCUT) */
@global export function runEntryShadow(
  site: i32,
  p: i32,
  excl: i32,
  budget: i32,
  alpha: i32,
  beta: i32,
  cutNode: bool,
  actualScore: i32,
  pruneEval: i32,
): void {
  if (!shouldShadow(site)) return;
  const d = max(1, budget >> 8);
  const sStatic = ssStatic[p + SS];
  const sRaw = ssRaw[p + SS];
  const sDouble = ssDouble[p + SS];
  const sMove = ssMove[p + SS];
  const sCont = ssCont[p + SS];
  const sQuiet = ssQuietNumber[p + SS];
  const sFh0 = ssFailHigh[p];
  const sFh1 = ssFailHigh[p + 1];
  inShadow = true;
  shadowSkipPly = p;
  shadowSkipSite = site;
  shadowStopped = false;
  shadowNodes = 0;
  muted = true;
  ttEnable(false);
  const sv = search(alpha, beta, budget, cutNode);
  const capped = shadowStopped;
  const spent = shadowNodes;
  ttEnable(true);
  muted = false;
  inShadow = false;
  shadowSkipPly = -1;
  shadowSkipSite = -1;
  shadowStopped = false;
  ssStatic[p + SS] = sStatic;
  ssRaw[p + SS] = sRaw;
  ssDouble[p + SS] = sDouble;
  ssMove[p + SS] = sMove;
  ssCont[p + SS] = sCont;
  ssQuietNumber[p + SS] = sQuiet;
  ssFailHigh[p] = sFh0;
  ssFailHigh[p + 1] = sFh1;
  shadowNodesTotal += <f64>spent;
  const at = statRecord(K_SHADOW, 0);
  if (at >= 0) {
    let flags = capped ? SF_CAPPED : 0;
    if (!capped) {
      if (sv > alpha) flags |= SF_BEAT_ALPHA;
      if (sv >= beta) flags |= SF_BEAT_BETA;
    }
    const nSlot = p + (excl != 0 ? 128 : 0);
    statWord(at, 1, statGet(X_NODE + nSlot));
    statWord(at, 2, (site & 15) | (min(d, 63) << 4) | (flags << 12) | (1 << 20));
    statWord(at, 3, 0);
    statWord(at, 4, alpha);
    statWord(at, 5, beta);
    statWord(at, 6, sv);
    statWord(at, 7, spent);
    statWord(at, 8, actualScore);
    statWord(at, 9, 0);
    statWord(at, 10, pruneEval);
    statWord(at, 11, -1);
  }
}

/** evaluates one pruned move `cand` at ply `p` under live check extension, fractional budget step, and PVS re-search */
function evalShadowChild(
  p: i32,
  budget: i32,
  alpha: i32,
  beta: i32,
  cutNode: bool,
  pvNode: bool,
  check: bool,
  improving: bool,
  tNoisy: bool,
  tPv: bool,
  bestSoFar: i32,
  staticEval: i32,
  pruneEval: i32,
  cand: i32,
  noisy: bool,
  picked: i32,
  hist: i32,
  simPlayed: i32,
  mayExt: bool,
): i32 {
  const sDouble = ssDouble[p + SS];
  const nodeTerm = budgetNodeBase(pvNode, tPv, improving, cutNode);
  const scoreCost = p != 0 ? budgetScoreCost(budget, check, noisy, picked, staticEval, pruneEval, alpha) : 0;
  const step256 = budgetStep256(
    simPlayed, noisy, tNoisy, nodeTerm, ssFailHigh[p + 1], budgetHistTerm(noisy, hist), scoreCost,
    picked == STAGE_KILLER,
  );
  const playNum = simPlayed + 1;
  ssMove[p + SS] = cand;
  ssCont[p + SS] = pieceTo(cand) << 10;
  ssQuietNumber[p + SS] = noisy ? 0 : playNum;
  doMove(cand);
  let ext = 0;
  if (mayExt) {
    const chk = inCheck();
    setKnownCheck(chk, hash);
    if (chk) ext = CHECK_EXT;
  }
  let fullBudget = budget - PLY + (ext << 8);
  const alphaRaiseStep =
    !noisy && p != 0 && pvNode && bestSoFar > alpha && BUDGET_SELECTIVE != 0 ? BUDGET_ALPHA_RAISE : 0;
  const reducedRaw = budget - step256 - alphaRaiseStep + (ext << 8);
  const reduced = fullBudget >= PLY ? max(PLY, reducedRaw) : 0;
  const doReduced = BUDGET_SELECTIVE != 0 && fullBudget >= PLY && fullBudget - reduced >= HALF_PLY;
  let v = 0;
  let full = true;
  let reSearch = false;
  if (doReduced) {
    v = -search(-alpha - 1, -alpha, reduced, true);
    if (!shadowStopped) {
      full = v > alpha;
      if (full) {
        if (v > bestSoFar + LMR_DEEPER) fullBudget += PLY;
        else if (fullBudget >= 2 * PLY && v < bestSoFar + ((LMR_SHALLOWER * fullBudget) >> 8)) fullBudget -= PLY;
        full = fullBudget - reduced >= HALF_PLY;
        reSearch = full;
      }
    }
  }
  if (full && !shadowStopped) {
    v = -search(-alpha - 1, -alpha, reSearch ? fullBudget : reduced, !cutNode);
  }
  if (pvNode && v > alpha && v < beta && !shadowStopped) {
    v = -search(-beta, -alpha, fullBudget, false);
  }
  undoMove(cand);
  ssDouble[p + SS] = sDouble;
  return v;
}

/** Regime 1: faithful single-move shadow (non-quiet-tail budget prune, SEE_QUIET, SEE_NOISY) */
@global export function runMoveShadow(
  site: i32,
  p: i32,
  excl: i32,
  mpAt: i32,
  budget: i32,
  alpha: i32,
  beta: i32,
  cutNode: bool,
  pvNode: bool,
  check: bool,
  improving: bool,
  tNoisy: bool,
  tPv: bool,
  bestBefore: i32,
  staticEval: i32,
  pruneEval: i32,
  m: i32,
  noisy: bool,
  picked: i32,
  hist: i32,
  played: i32,
): void {
  if (!shouldShadow(site)) return;
  const d = max(1, budget >> 8);
  let absorbed = false;
  if (site == SH_FUTILITY && SEE_DEPTH > 0 && budget <= (SEE_DEPTH << 8)) {
    if (!noisy) {
      if (!seeGe(m, seeQuietBar(budget, hist))) absorbed = true;
    } else if (picked > STAGE_GOOD_NOISY && !seeGe(m, seeNoisyBar(budget))) {
      absorbed = true;
    }
  }
  if (absorbed) {
    const at = statRecord(K_SHADOW, 0);
    if (at >= 0) {
      const nSlot = p + (excl != 0 ? 128 : 0);
      statWord(at, 1, statGet(X_NODE + nSlot));
      statWord(at, 2, (site & 15) | (min(d, 63) << 4) | (SF_ABSORBED << 12));
      statWord(at, 3, m);
      statWord(at, 4, alpha);
      statWord(at, 5, beta);
      statWord(at, 6, 0);
      statWord(at, 7, 0);
      statWord(at, 8, bestBefore);
      statWord(at, 9, 0);
      statWord(at, 10, pruneEval);
      statWord(at, 11, mpAt);
    }
    return;
  }
  const rd = getRootDepth();
  const mayExt = p != 0 && p < 2 * rd && 2 * ssDouble[p + SS] < rd;
  const sMove = ssMove[p + SS];
  const sCont = ssCont[p + SS];
  const sQuiet = ssQuietNumber[p + SS];
  const sFh1 = ssFailHigh[p + 1];
  inShadow = true;
  shadowSkipPly = -1;
  shadowSkipSite = -1;
  shadowStopped = false;
  shadowNodes = 0;
  muted = true;
  ttEnable(false);
  const v = evalShadowChild(
    p, budget, alpha, beta, cutNode, pvNode, check, improving, tNoisy, tPv, bestBefore, staticEval, pruneEval, m,
    noisy, picked, hist, played, mayExt,
  );
  const capped = shadowStopped;
  const spent = shadowNodes;
  ttEnable(true);
  muted = false;
  inShadow = false;
  shadowStopped = false;
  ssMove[p + SS] = sMove;
  ssCont[p + SS] = sCont;
  ssQuietNumber[p + SS] = sQuiet;
  ssFailHigh[p + 1] = sFh1;
  shadowNodesTotal += <f64>spent;
  const at = statRecord(K_SHADOW, 0);
  if (at >= 0) {
    let flags = capped ? SF_CAPPED : 0;
    if (!capped) {
      if (v > bestBefore) flags |= SF_BEAT_BEST;
      if (v > alpha) flags |= SF_BEAT_ALPHA;
      if (v >= beta) flags |= SF_BEAT_BETA;
    }
    const nSlot = p + (excl != 0 ? 128 : 0);
    statWord(at, 1, statGet(X_NODE + nSlot));
    statWord(at, 2, (site & 15) | (min(d, 63) << 4) | (flags << 12) | (1 << 20));
    statWord(at, 3, m);
    statWord(at, 4, alpha);
    statWord(at, 5, beta);
    statWord(at, 6, capped ? 0 : v);
    statWord(at, 7, spent);
    statWord(at, 8, bestBefore);
    statWord(at, 9, !capped && v > alpha ? m : 0);
    statWord(at, 10, pruneEval);
    statWord(at, 11, mpAt);
  }
}

/** selects the highest-scored candidate in `shadowMoves[from..to)` and swaps it to `from` */
@inline function selectShadowBest(from: i32, to: i32): void {
  let best = from;
  let bs = shadowScores[from];
  for (let i = from + 1; i < to; i++) {
    const s = shadowScores[i];
    if (s > bs) {
      bs = s;
      best = i;
    }
  }
  if (best != from) {
    const m = shadowMoves[best];
    shadowMoves[best] = shadowMoves[from];
    shadowMoves[from] = m;
    shadowScores[best] = shadowScores[from];
    shadowScores[from] = bs;
  }
}

/** Regime 1: faithful quiet-tail shadow for unified budget pruning keeping picker order, SEE_QUIET, and live LMR */
@global export function runQuietTailShadow(
  site: i32,
  p: i32,
  excl: i32,
  mpAt: i32,
  budget: i32,
  alpha: i32,
  beta: i32,
  cutNode: bool,
  pvNode: bool,
  check: bool,
  improving: bool,
  tNoisy: bool,
  tPv: bool,
  bestBefore: i32,
  staticEval: i32,
  pruneEval: i32,
  m: i32,
  tMove: i32,
  picked: i32,
  hist: i32,
  cm: i32,
  fm: i32,
  f4: i32,
  f6: i32,
  quiets: i32,
  played: i32,
): void {
  if (!shouldShadow(site)) return;
  const d = max(1, budget >> 8);
  const rd = getRootDepth();
  const mayExt = p != 0 && p < 2 * rd && 2 * ssDouble[p + SS] < rd;
  const threats = threatsAt(p);
  const kMove = killerAt(p);
  let tailN = 0;
  if (quietStageActive(p)) {
    const qCur = quietCur(p);
    const qEnd = quietEnd(p);
    for (let i = qCur; i < qEnd; i++) {
      const cand = MOVES[i];
      if (cand == m || cand == excl || cand == tMove || cand == kMove || (cand & (7 << 12)) != 0) continue;
      if (PROMO_NOISY != 0 && movePromo(cand) == QUEEN) continue;
      shadowMoves[tailN] = cand;
      shadowScores[tailN] = SCORES[i];
      tailN++;
    }
  } else {
    const genEnd = generateQuiets(shadowMoves, 0);
    const qBase = p * QUIETS_MAX;
    for (let i = 0; i < genEnd; i++) {
      const cand = shadowMoves[i];
      if (cand == m || cand == excl || cand == tMove || cand == kMove || (cand & (7 << 12)) != 0) continue;
      if (PROMO_NOISY != 0 && movePromo(cand) == QUEEN) continue;
      let seen = false;
      for (let j = 0; j < quiets; j++) {
        if (quietsTried[qBase + j] == cand) {
          seen = true;
          break;
        }
      }
      if (seen) continue;
      shadowMoves[tailN] = cand;
      shadowScores[tailN] = quietScore(cand, cm, fm, f4, f6, threats);
      tailN++;
    }
  }

  const sMove = ssMove[p + SS];
  const sCont = ssCont[p + SS];
  const sQuiet = ssQuietNumber[p + SS];
  const sFh1 = ssFailHigh[p + 1];
  inShadow = true;
  shadowSkipPly = -1;
  shadowSkipSite = -1;
  shadowStopped = false;
  shadowNodes = 0;
  muted = true;
  ttEnable(false);

  let bestV = -INF;
  let bestM = 0;
  let curAlpha = alpha;
  let curBest = bestBefore;
  let simPlayed = played;
  let tested = 0;
  const totalSteps = 1 + tailN;
  for (let step = 0; step < totalSteps; step++) {
    let cand = m;
    let candPicked = picked;
    let candHist = hist;
    if (step > 0) {
      const idx = step - 1;
      selectShadowBest(idx, tailN);
      cand = shadowMoves[idx];
      candPicked = STAGE_QUIET;
      candHist = normQuietHist(quietTier1Score(cand, cm, fm, threats));
    }
    // Downstream SEE_QUIET skips bad quiet moves
    if (SEE_DEPTH > 0 && budget <= (SEE_DEPTH << 8) && !seeGe(cand, seeQuietBar(budget, candHist))) {
      continue;
    }
    const v = evalShadowChild(
      p, budget, curAlpha, beta, cutNode, pvNode, check, improving, tNoisy, tPv, curBest, staticEval, pruneEval, cand,
      false, candPicked, candHist, simPlayed, mayExt,
    );
    if (shadowStopped) break;
    tested++;
    simPlayed++;
    if (v > bestV) {
      bestV = v;
      bestM = cand;
    }
    if (v > curBest) curBest = v;
    if (v > curAlpha) {
      if (v >= beta) break;
      curAlpha = v;
    }
  }

  const capped = shadowStopped;
  const spent = shadowNodes;
  ttEnable(true);
  muted = false;
  inShadow = false;
  shadowStopped = false;
  ssMove[p + SS] = sMove;
  ssCont[p + SS] = sCont;
  ssQuietNumber[p + SS] = sQuiet;
  ssFailHigh[p + 1] = sFh1;
  shadowNodesTotal += <f64>spent;
  const at = statRecord(K_SHADOW, 0);
  if (at >= 0) {
    let flags = SF_TAIL | (capped ? SF_CAPPED : 0);
    if (tested == 0 && !capped) flags |= SF_ABSORBED;
    if (tested > 0) {
      if (bestV > bestBefore) flags |= SF_BEAT_BEST;
      if (bestV > alpha) flags |= SF_BEAT_ALPHA;
      if (bestV >= beta) flags |= SF_BEAT_BETA;
    }
    const nSlot = p + (excl != 0 ? 128 : 0);
    statWord(at, 1, statGet(X_NODE + nSlot));
    statWord(at, 2, (site & 15) | (min(d, 63) << 4) | (flags << 12) | (min(tested, 4095) << 20));
    statWord(at, 3, m);
    statWord(at, 4, alpha);
    statWord(at, 5, beta);
    statWord(at, 6, tested > 0 ? bestV : 0);
    statWord(at, 7, spent);
    statWord(at, 8, bestBefore);
    statWord(at, 9, tested > 0 ? bestM : 0);
    statWord(at, 10, pruneEval);
    statWord(at, 11, mpAt);
  }
}

/** Regime 2: logs a compact nibble-packed board + window snapshot for out-of-tree deep verification */
@global export function logShadowDeep(
  site: i32,
  p: i32,
  excl: i32,
  depth: i32,
  cutNode: bool,
  pvNode: bool,
  improving: bool,
  alpha: i32,
  beta: i32,
  cutScore: i32,
  staticEval: i32,
  pruneEval: i32,
  probcutMove: i32,
  hit: bool,
  tMove: i32,
  tScore: i32,
  tBound: i32,
  tDepth: i32,
  preNodes: i32,
): void {
  if (!shouldShadowDeep(site)) return;
  const at = statRecord(K_SHADOW_DEEP, 12);
  if (at < 0) return;
  const nSlot = p + (excl != 0 ? 128 : 0);
  let w2 = (site & 15) | (min(depth, 63) << 4) | (cutNode ? 1 << 10 : 0) | (side << 11);
  w2 |= ((castling & 15) << 12) | ((ep & 127) << 16) | (min(halfmove, 127) << 23);
  if (improving) w2 |= 1 << 30;
  if (pvNode) w2 |= 1 << 31;
  statWord(at, 1, statGet(X_NODE + nSlot));
  statWord(at, 2, w2);
  statWord(at, 3, alpha);
  statWord(at, 4, beta);
  statWord(at, 5, cutScore);
  statWord(at, 6, (staticEval & 0xffff) | (pruneEval << 16));
  statWord(at, 7, probcutMove);
  statWord(at, 8, <i32>(hash & 0xffffffff));
  statWord(at, 9, <i32>(hash >> 32));
  statWord(at, 10, tMove);
  statWord(
    at,
    11,
    ((hit ? tScore : 0) & 0xffff) | ((hit ? tBound : 0) << 16) | ((hit ? min(max(tDepth, 0), 127) : 0) << 20),
  );
  for (let wIdx = 0; wIdx < 8; wIdx++) {
    let packed = 0;
    const baseSq = wIdx << 3;
    for (let k = 0; k < 8; k++) packed |= (<i32>board[baseSq + k] & 15) << (k << 2);
    statWord(at, 12 + wIdx, packed);
  }
  statWord(at, 20, ssMove[p + SS - 1]);
  statWord(at, 21, ssStatic[p + SS - 2]);
  statWord(at, 22, (p & 255) | (min(getRootDepth(), 255) << 8));
  statWord(at, 23, preNodes);
}
