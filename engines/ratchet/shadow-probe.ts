/**
 * Read-only counterfactual shadow probe and out-of-tree Regime-2 verifier, compiled ONLY by `engines/ratchet/shadow.ts`
 * (`--use STATS=1 --use SHADOW=1`). All hooks called from `search.ts` and `core/stat.ts` are `@global` functions behind
 * `if (isDefined(SHADOW))`, so normal, WASI, tuning and stats builds never resolve this file and stay byte-identical.
 */
import { MAX_MOVES, QUEEN, movePromo } from "../../core/constants";
import { generateQuiets } from "../../core/movegen";
import { board, castling, ep, halfmove, hash, inCheck, side } from "../../core/position";
import { MOVES, badNoisyCur, badNoisyEnd, pieceTo } from "./movepick";
import { CHECK_EXT, PROMO_NOISY } from "./params";
import {
  INF,
  MAX_DEPTH,
  QUIETS_MAX,
  SS,
  getRootDepth,
  quietsTried,
  search,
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
import { doMove, refresh, undoMove } from "./state";
import {
  K_SHADOW,
  K_SHADOW_DEEP,
  SF_BEAT_ALPHA,
  SF_BEAT_BEST,
  SF_BEAT_BETA,
  SF_CAPPED,
  SF_TAIL,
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
const shadowSiteCount = new StaticArray<i32>(16);

// ---------------------------------------------------------------- exports

/** configures read-only shadow sampling for the shadow build */
export function shadowConfig(rateMask: i32, maxNodes: i32, siteMask: i32, deepRateMask: i32): void {
  for (let i = 0; i < 16; i++) shadowSiteCount[i] = 0;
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
    v = search(alpha, beta, min(depth, MAX_DEPTH), cutNode);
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
  return (inShadow && shadowSkipPly == p) || (verifyRootSkipPre && p == 0);
}

@global @inline export function shadowSkipProbcut(p: i32): bool {
  return inShadow && shadowSkipPly == p;
}

@global @inline export function shadowSkipIir(p: i32): bool {
  return verifyRootSkipPre && p == 0;
}

@global @inline export function shadowClearSkip(p: i32): void {
  if (inShadow && shadowSkipPly == p) shadowSkipPly = -1;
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
  const idx = site == SH_RFP ? 10 : site;
  const c = shadowSiteCount[idx];
  shadowSiteCount[idx] = c + 1;
  return (c & shadowDeepRateMask) == 0;
}

/** Regime 1: read-only in-tree counterfactual at ply `p` skipping pre-loop pruning (RFP d<=4, razoring d<=3) */
@global export function runEntryShadow(
  site: i32,
  p: i32,
  excl: i32,
  depth: i32,
  alpha: i32,
  beta: i32,
  cutNode: bool,
  actualScore: i32,
  pruneEval: i32,
): void {
  if (!shouldShadow(site)) return;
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
  shadowStopped = false;
  shadowNodes = 0;
  muted = true;
  ttEnable(false);
  const sv = search(alpha, beta, depth, cutNode);
  const capped = shadowStopped;
  const spent = shadowNodes;
  ttEnable(true);
  muted = false;
  inShadow = false;
  shadowSkipPly = -1;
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
    statWord(at, 2, (site & 15) | (min(depth, 63) << 4) | (flags << 12) | (1 << 20));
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

/** evaluates one pruned move `cand` at ply `p` under an already-active read-only shadow context */
@inline function evalShadowChild(
  p: i32,
  depth: i32,
  alpha: i32,
  beta: i32,
  cutNode: bool,
  pvNode: bool,
  cand: i32,
  noisy: bool,
  played: i32,
  mayExt: bool,
): i32 {
  const sDouble = ssDouble[p + SS];
  ssMove[p + SS] = cand;
  ssCont[p + SS] = pieceTo(cand) << 10;
  ssQuietNumber[p + SS] = noisy ? 0 : played + 1;
  doMove(cand);
  let ext = 0;
  if (mayExt) {
    const chk = inCheck();
    setKnownCheck(chk, hash);
    if (chk) ext = CHECK_EXT;
  }
  const v = -search(-beta, -alpha, depth - 1 + ext, pvNode ? false : !cutNode);
  undoMove(cand);
  ssDouble[p + SS] = sDouble;
  return v;
}

/** Regime 1: read-only in-tree counterfactual for a single pruned move (HIST_PRUNE, SEE_QUIET, SEE_NOISY) */
@global export function runMoveShadow(
  site: i32,
  p: i32,
  excl: i32,
  mpAt: i32,
  depth: i32,
  alpha: i32,
  beta: i32,
  cutNode: bool,
  pvNode: bool,
  bestBefore: i32,
  pruneEval: i32,
  m: i32,
  noisy: bool,
  played: i32,
): void {
  if (!shouldShadow(site)) return;
  const rd = getRootDepth();
  const mayExt = p != 0 && p < 2 * rd && 2 * ssDouble[p + SS] < rd;
  const sMove = ssMove[p + SS];
  const sCont = ssCont[p + SS];
  const sQuiet = ssQuietNumber[p + SS];
  const sFh1 = ssFailHigh[p + 1];
  inShadow = true;
  shadowSkipPly = -1;
  shadowStopped = false;
  shadowNodes = 0;
  muted = true;
  ttEnable(false);
  const v = evalShadowChild(p, depth, alpha, beta, cutNode, pvNode, m, noisy, played, mayExt);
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
    statWord(at, 2, (site & 15) | (min(depth, 63) << 4) | (flags << 12) | (1 << 20));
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

/** Regime 1: read-only tail shadow for LMP and FUTILITY (evaluates `m` plus all unsearched legal quiets) */
@global export function runQuietTailShadow(
  site: i32,
  p: i32,
  excl: i32,
  mpAt: i32,
  depth: i32,
  alpha: i32,
  beta: i32,
  cutNode: bool,
  pvNode: bool,
  bestBefore: i32,
  pruneEval: i32,
  m: i32,
  tMove: i32,
  quiets: i32,
  played: i32,
): void {
  if (!shouldShadow(site)) return;
  const rd = getRootDepth();
  const mayExt = p != 0 && p < 2 * rd && 2 * ssDouble[p + SS] < rd;
  const genEnd = generateQuiets(shadowMoves, 0);
  const qBase = p * QUIETS_MAX;
  const sMove = ssMove[p + SS];
  const sCont = ssCont[p + SS];
  const sQuiet = ssQuietNumber[p + SS];
  const sFh1 = ssFailHigh[p + 1];
  inShadow = true;
  shadowSkipPly = -1;
  shadowStopped = false;
  shadowNodes = 0;
  muted = true;
  ttEnable(false);
  let bestV = -INF;
  let bestM = 0;
  let tested = 0;
  let v = evalShadowChild(p, depth, alpha, beta, cutNode, pvNode, m, false, played, mayExt);
  if (!shadowStopped) {
    tested = 1;
    bestV = v;
    bestM = m;
    if (bestV < beta) {
      for (let i = 0; i < genEnd; i++) {
        const cand = shadowMoves[i];
        if (cand == m || cand == excl || cand == tMove) continue;
        if (PROMO_NOISY != 0 && movePromo(cand) == QUEEN) continue;
        let seen = false;
        for (let j = 0; j < quiets; j++) {
          if (quietsTried[qBase + j] == cand) {
            seen = true;
            break;
          }
        }
        if (seen) continue;
        v = evalShadowChild(p, depth, alpha, beta, cutNode, pvNode, cand, false, played + tested, mayExt);
        if (shadowStopped) break;
        tested++;
        if (v > bestV) {
          bestV = v;
          bestM = cand;
          if (bestV >= beta) break;
        }
      }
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
    if (tested > 0) {
      if (bestV > bestBefore) flags |= SF_BEAT_BEST;
      if (bestV > alpha) flags |= SF_BEAT_ALPHA;
      if (bestV >= beta) flags |= SF_BEAT_BETA;
    }
    const nSlot = p + (excl != 0 ? 128 : 0);
    statWord(at, 1, statGet(X_NODE + nSlot));
    statWord(at, 2, (site & 15) | (min(depth, 63) << 4) | (flags << 12) | (min(tested, 4095) << 20));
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

/** Regime 1: read-only tail shadow for BAD_NOISY_FUT (evaluates `m` plus all remaining bad captures) */
@global export function runBadNoisyTailShadow(
  site: i32,
  p: i32,
  excl: i32,
  mpAt: i32,
  depth: i32,
  alpha: i32,
  beta: i32,
  cutNode: bool,
  pvNode: bool,
  bestBefore: i32,
  pruneEval: i32,
  m: i32,
  tMove: i32,
  played: i32,
): void {
  if (!shouldShadow(site)) return;
  const rd = getRootDepth();
  const mayExt = p != 0 && p < 2 * rd && 2 * ssDouble[p + SS] < rd;
  let tailN = 0;
  const bCur = badNoisyCur(p);
  const bEnd = badNoisyEnd(p);
  for (let i = bCur; i < bEnd; i++) {
    const cand = MOVES[i];
    if (cand == excl || cand == tMove) continue;
    shadowMoves[tailN++] = cand;
  }
  const sMove = ssMove[p + SS];
  const sCont = ssCont[p + SS];
  const sQuiet = ssQuietNumber[p + SS];
  const sFh1 = ssFailHigh[p + 1];
  inShadow = true;
  shadowSkipPly = -1;
  shadowStopped = false;
  shadowNodes = 0;
  muted = true;
  ttEnable(false);
  let bestV = -INF;
  let bestM = 0;
  let tested = 0;
  let v = evalShadowChild(p, depth, alpha, beta, cutNode, pvNode, m, true, played, mayExt);
  if (!shadowStopped) {
    tested = 1;
    bestV = v;
    bestM = m;
    if (bestV < beta) {
      for (let i = 0; i < tailN; i++) {
        const cand = shadowMoves[i];
        v = evalShadowChild(p, depth, alpha, beta, cutNode, pvNode, cand, true, played + tested, mayExt);
        if (shadowStopped) break;
        tested++;
        if (v > bestV) {
          bestV = v;
          bestM = cand;
          if (bestV >= beta) break;
        }
      }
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
    if (tested > 0) {
      if (bestV > bestBefore) flags |= SF_BEAT_BEST;
      if (bestV > alpha) flags |= SF_BEAT_ALPHA;
      if (bestV >= beta) flags |= SF_BEAT_BETA;
    }
    const nSlot = p + (excl != 0 ? 128 : 0);
    statWord(at, 1, statGet(X_NODE + nSlot));
    statWord(at, 2, (site & 15) | (min(depth, 63) << 4) | (flags << 12) | (min(tested, 4095) << 20));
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
