/**
 * Zero-game SPSA step-size, cliff, and behavioral Gram-matrix sensitivity probe: measures how much each tunable or
 * linear basis mode moves the search tree and WDL score at +-c_end (and optionally -2c..+2c), in cold-start FEN mode
 * or warm-game PGN trajectory mode (persistent TT, history, and correction tables). This is a scale, cliff, and
 * collinearity check only; it does not predict Elo sign.
 *
 *   bun bench/c-probe.ts <map.json> [--basis <basis.json>] [--positions <file>]
 *       [--pgn <file> [--games <n>] [--plies <n>] [--warmup <n>] [--stride <n>] [--skip <n>] [--from-ply <n>]]
 *       [--depth <n>] [--limit <n>] [--hash <mb>] [--workers <n>] [--from <values.json>]
 *       [--sweep5] [--json <out.json>] [--gram <out.json>]
 *
 * Builds (or reuses) the map's tuning build in-process via tools/texel/write.ts. `--positions` accepts `name|fen`
 * lines (as bench/positions.txt and phase-set files use) or plain FEN lines; `--limit` takes an evenly spaced stride.
 * `--pgn` replays real game trajectories with warm tables (`newGame` once per game, then `goClock({ depth })`),
 * cycling start windows across opening, middlegame, and endgame unless `--from-ply` pins the offset. `--sweep5`
 * evaluates `-2c, -c, 0, +c, +2c` to flag non-monotone cliffs and one-sided dead zones. `--gram` exports the
 * behavioral Jacobian correlation/Gram matrix and Jacobi SVD per family.
 */
import { closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { Engine, moveToUci } from "../host/wasm.ts";
import { parseGames, splitGames } from "../tools/pgn.ts";
import { type BasisGroupSpec, loadMap } from "../tools/texel/map.ts";
import { buildTuning } from "../tools/texel/write.ts";

// ---------------------------------------------------------------- types & constants

interface ProbeElement {
  id: number;
  name: string;
  ebGroup: string;
  start: number;
  min: number;
  max: number;
  c?: number;
}

interface ProbeMode {
  name: string;
  group: string;
  ebGroup: string;
  /** element indices in `elements` touched by this mode */
  vars: number[];
  vec: number[];
  cEnd: number;
  /** continuous distance from start to nearest [min, max] bound in multiples of cEnd */
  clear: number;
  /** whether +c or -c hits a clamp bound after rounding */
  clampedPlus: boolean;
  clampedMinus: boolean;
}

interface GameTrajectory {
  fen: string;
  moves: string[];
  startPly: number;
  warmup: number;
  plies: number;
}

interface PassResult {
  nodes: number[];
  moves: number[];
  scores: number[];
  totalNodes: number;
}

interface Sweep5Report {
  /** meanLog% relative to base 0 at [-2c, -c, 0, +c, +2c] */
  meanLog: [number, number, number, number, number];
  /** seLog% relative to base 0 at [-2c, -c, 0, +c, +2c] */
  seLog: [number, number, number, number, number];
  /** share of positions changed vs base 0 at [-2c, -c, +c, +2c] */
  diffPct: [number, number, number, number];
  /** 5-point OLS signed log-node slope across [-2c, -c, 0, +c, +2c], scaled to 2*c (% matching meanLog%) */
  ols5Pct: number;
  /** asymmetry ratio between |meanLog(+c)| and |meanLog(-c)| */
  asymRatio: number;
  /** |meanLog(+c) + meanLog(-c)| curvature jump in % */
  curvPct: number;
  /** max outer-to-inner step jump ratio at +-2c vs +-c */
  outerJump: number;
}

interface ModeReport {
  name: string;
  group: string;
  ebGroup: string;
  cEnd: number;
  clear: number;
  clampedPlus: boolean;
  clampedMinus: boolean;
  diffPct: number;
  meanLogPct: number;
  seLogPct: number;
  dNodesPct: number;
  rmsLogPct: number;
  movePct: number;
  rmsWdlPct: number;
  scoreCp: number;
  flags: string[];
  sweep5?: Sweep5Report;
}

interface WorkerModeOut {
  report: ModeReport;
  dLog?: number[];
  dWdl?: number[];
}

interface WorkerInit {
  wasm: string;
  hash: number;
  depth: number;
  positions: string[];
  trajectories: GameTrajectory[];
  elements: ProbeElement[];
  modes: ProbeMode[];
  base: PassResult;
  sweep5: boolean;
  wantGram: boolean;
}

const MATE_CUT = 30000;
/** RatchetHCE pinned K = 1.022 -> logit per centipawn for bounded WDL score sensitivity */
const WDL_K_CP = (1.022 * Math.LN10) / 400;

function cpToWdl(score: number): number {
  if (score >= MATE_CUT) return 1;
  if (score <= -MATE_CUT) return 0;
  return 1 / (1 + Math.exp(-score * WDL_K_CP));
}

// ---------------------------------------------------------------- evaluation passes

/** evaluates one parameter setting over cold positions or warm game trajectories */
function evalPass(engine: Engine, positions: string[], trajectories: GameTrajectory[], depth: number): PassResult {
  if (trajectories.length === 0) {
    const n = positions.length;
    const nodes = new Array<number>(n);
    const moves = new Array<number>(n);
    const scores = new Array<number>(n);
    let totalNodes = 0;
    for (let i = 0; i < n; i++) {
      engine.setPosition(positions[i], []);
      const m = engine.go(depth);
      const nd = engine.nodes();
      nodes[i] = nd;
      moves[i] = m;
      scores[i] = engine.score();
      totalNodes += nd;
    }
    return { nodes, moves, scores, totalNodes };
  }
  const nodes: number[] = [];
  const moves: number[] = [];
  const scores: number[] = [];
  let totalNodes = 0;
  for (const g of trajectories) {
    engine.newGame();
    const first = g.startPly;
    const end = Math.min(g.moves.length, first + g.warmup + g.plies);
    for (let ply = first; ply < end; ply++) {
      engine.setPosition(g.fen, g.moves.slice(0, ply));
      const m = engine.goClock({ depth });
      if (ply < first + g.warmup) continue;
      const nd = engine.nodes();
      nodes.push(nd);
      moves.push(m);
      scores.push(engine.score());
      totalNodes += nd;
    }
  }
  return { nodes, moves, scores, totalNodes };
}

/** writes `mode`'s signed step (`mult` in {-2, -1, 0, +1, +2}) to the tuning build */
function applyMode(engine: Engine, elements: ProbeElement[], mode: ProbeMode, mult: number): void {
  for (let k = 0; k < mode.vars.length; k++) {
    const e = elements[mode.vars[k]];
    const raw = mult === 0 ? e.start : Math.round(e.start + mult * mode.cEnd * mode.vec[k]);
    engine.tune(e.id, Math.max(e.min, Math.min(e.max, raw)));
  }
}

/** mean and standard error of log(a/b) in percent, plus share of changed positions */
function compareVsBase(a: PassResult, base: PassResult): { meanPct: number; sePct: number; diffPct: number } {
  const n = base.nodes.length;
  let sum = 0;
  let sum2 = 0;
  let diff = 0;
  for (let i = 0; i < n; i++) {
    if (a.nodes[i] !== base.nodes[i] || a.moves[i] !== base.moves[i] || a.scores[i] !== base.scores[i]) diff++;
    const dl = Math.log(Math.max(1, a.nodes[i]) / Math.max(1, base.nodes[i]));
    sum += dl;
    sum2 += dl * dl;
  }
  const mean = sum / Math.max(1, n);
  const vari = Math.max(0, sum2 / Math.max(1, n) - mean * mean);
  const se = Math.sqrt(vari / Math.max(1, n - 1));
  return { meanPct: mean * 100, sePct: se * 100, diffPct: (diff / Math.max(1, n)) * 100 };
}

/** compares +c against -c (and optionally +-2c against 0) over the same search set */
function summarizeMode(
  mode: ProbeMode,
  plus: PassResult,
  minus: PassResult,
  base: PassResult,
  wantGram: boolean,
  plus2?: PassResult,
  minus2?: PassResult,
): WorkerModeOut {
  const n = plus.nodes.length;
  const dNodesPct = ((plus.totalNodes - minus.totalNodes) / Math.max(1, base.totalNodes)) * 100;
  let sumLog = 0;
  let sumLog2 = 0;
  let diffPos = 0;
  let moveDiffs = 0;
  let sumScore2 = 0;
  let scoreCount = 0;
  let sumWdl2 = 0;
  const dLogArr = wantGram ? new Array<number>(n) : undefined;
  const dWdlArr = wantGram ? new Array<number>(n) : undefined;

  for (let i = 0; i < n; i++) {
    if (plus.nodes[i] !== minus.nodes[i] || plus.moves[i] !== minus.moves[i] || plus.scores[i] !== minus.scores[i]) {
      diffPos++;
    }
    const dl = Math.log(Math.max(1, plus.nodes[i]) / Math.max(1, minus.nodes[i]));
    sumLog += dl;
    sumLog2 += dl * dl;
    if (plus.moves[i] !== minus.moves[i]) moveDiffs++;
    const dw = cpToWdl(plus.scores[i]) - cpToWdl(minus.scores[i]);
    sumWdl2 += dw * dw;
    if (dLogArr) dLogArr[i] = dl;
    if (dWdlArr) dWdlArr[i] = dw;
    if (Math.abs(plus.scores[i]) < MATE_CUT && Math.abs(minus.scores[i]) < MATE_CUT) {
      const ds = plus.scores[i] - minus.scores[i];
      sumScore2 += ds * ds;
      scoreCount++;
    }
  }
  const meanLog = sumLog / Math.max(1, n);
  const logVar = Math.max(0, sumLog2 / Math.max(1, n) - meanLog * meanLog);
  const meanLogPct = meanLog * 100;
  const seLogPct = Math.sqrt(logVar / Math.max(1, n - 1)) * 100;
  const diffPct = (diffPos / Math.max(1, n)) * 100;
  const rmsLogPct = Math.sqrt(sumLog2 / Math.max(1, n)) * 100;
  const movePct = (moveDiffs / Math.max(1, n)) * 100;
  const rmsWdlPct = Math.sqrt(sumWdl2 / Math.max(1, n)) * 100;
  const scoreCp = scoreCount > 0 ? Math.sqrt(sumScore2 / scoreCount) : 0;

  const flags: string[] = [];
  if (diffPos === 0) flags.push("DEAD");
  if (mode.clear < 1) flags.push("CLAMP");
  // 1.55x is c_0 / c_end at GAMMA = 0.05 over ~6,000 points
  else if (mode.clear < 1.55) flags.push("TIGHT");
  if (diffPos > 0 && diffPct < 50) flags.push("QUIET");
  if (Math.abs(meanLogPct) > 12 || Math.abs(dNodesPct) > 15) flags.push("BIG");

  let sweep5: Sweep5Report | undefined;
  if (plus2 && minus2) {
    const cM2 = compareVsBase(minus2, base);
    const cM1 = compareVsBase(minus, base);
    const cP1 = compareVsBase(plus, base);
    const cP2 = compareVsBase(plus2, base);
    const hi1 = Math.max(Math.abs(cP1.meanPct), Math.abs(cM1.meanPct));
    const lo1 = Math.min(Math.abs(cP1.meanPct), Math.abs(cM1.meanPct));
    const asymRatio = hi1 / Math.max(0.5, lo1);
    const curvPct = Math.abs(cP1.meanPct + cM1.meanPct);
    const stepP2 = Math.abs(cP2.meanPct - cP1.meanPct);
    const stepM2 = Math.abs(cM2.meanPct - cM1.meanPct);
    const outerJump = Math.max(
      stepP2 / Math.max(1.0, Math.abs(cP1.meanPct)),
      stepM2 / Math.max(1.0, Math.abs(cM1.meanPct)),
    );
    const se1 = Math.hypot(cP1.sePct, cM1.sePct);
    const se2 = Math.hypot(cP2.sePct, cM2.sePct);
    const curvCliff = curvPct >= Math.max(3.5, 3.0 * se1) && curvPct >= 0.6 * Math.abs(cP1.meanPct - cM1.meanPct);
    const outerCliff =
      (outerJump >= 3.5 && Math.max(stepP2, stepM2) >= Math.max(4.5, 3.0 * se2)) ||
      (cP2.meanPct * cM2.meanPct > 0 &&
        Math.min(Math.abs(cP2.meanPct), Math.abs(cM2.meanPct)) >= Math.max(5.0, 2.2 * se2));
    if (curvCliff || outerCliff) flags.push("CLIFF");
    if ((cP1.diffPct < 5 && cM1.diffPct >= 20) || (cM1.diffPct < 5 && cP1.diffPct >= 20)) flags.push("DEAD_HALF");
    const ols5Pct = 0.2 * (-2 * cM2.meanPct - cM1.meanPct + cP1.meanPct + 2 * cP2.meanPct);
    sweep5 = {
      meanLog: [cM2.meanPct, cM1.meanPct, 0, cP1.meanPct, cP2.meanPct],
      seLog: [cM2.sePct, cM1.sePct, 0, cP1.sePct, cP2.sePct],
      diffPct: [cM2.diffPct, cM1.diffPct, cP1.diffPct, cP2.diffPct],
      ols5Pct,
      asymRatio,
      curvPct,
      outerJump,
    };
  }

  return {
    report: {
      name: mode.name,
      group: mode.group,
      ebGroup: mode.ebGroup,
      cEnd: mode.cEnd,
      clear: mode.clear,
      clampedPlus: mode.clampedPlus,
      clampedMinus: mode.clampedMinus,
      diffPct,
      meanLogPct,
      seLogPct,
      dNodesPct,
      rmsLogPct,
      movePct,
      rmsWdlPct,
      scoreCp,
      flags,
      ...(sweep5 ? { sweep5 } : {}),
    },
    ...(dLogArr ? { dLog: dLogArr, dWdl: dWdlArr } : {}),
  };
}

// ---------------------------------------------------------------- mode & data loading

/** builds the list of modes to probe from the map's elements, linear groups, and optional ebGroups */
function buildModes(
  elements: ProbeElement[],
  groups: BasisGroupSpec[],
  ebGroupMap?: Record<string, string[]>,
): ProbeMode[] {
  const byName = new Map(elements.map((e, i) => [e.name, i]));
  const ebByMode = new Map<string, string>();
  if (ebGroupMap) {
    for (const [fam, list] of Object.entries(ebGroupMap)) {
      for (const nm of list) ebByMode.set(nm, fam);
    }
  }
  const claimed = new Set<number>();
  const modes: ProbeMode[] = [];

  const makeMode = (
    name: string,
    group: string,
    ebGroup: string,
    vars: number[],
    vec: number[],
    cEnd: number,
  ): ProbeMode => {
    let clear = Infinity;
    let clampedPlus = false;
    let clampedMinus = false;
    for (let k = 0; k < vars.length; k++) {
      const e = elements[vars[k]];
      const step = cEnd * vec[k];
      if (step > 0) {
        clear = Math.min(clear, (e.max - e.start) / step, (e.start - e.min) / step);
      } else if (step < 0) {
        clear = Math.min(clear, (e.start - e.min) / -step, (e.max - e.start) / -step);
      }
      const p = Math.round(e.start + step);
      const m = Math.round(e.start - step);
      if (p < e.min || p > e.max) clampedPlus = true;
      if (m < e.min || m > e.max) clampedMinus = true;
    }
    return { name, group, ebGroup, vars, vec, cEnd, clear, clampedPlus, clampedMinus };
  };

  for (const g of groups) {
    const vars = g.vars.map((v) => {
      const idx = byName.get(v);
      if (idx === undefined) throw new Error(`basis group ${g.name}: unknown tunable "${v}"`);
      if (claimed.has(idx)) throw new Error(`basis group ${g.name}: tunable "${v}" in multiple groups`);
      claimed.add(idx);
      return idx;
    });
    for (const m of g.modes) {
      const maxAbs = Math.max(...m.vec.map(Math.abs));
      const cEnd = Math.max(m.c, 0.5 / maxAbs);
      const eb = m.ebGroup ?? ebByMode.get(m.name) ?? g.ebGroup ?? elements[vars[0]].ebGroup;
      modes.push(makeMode(m.name, g.name, eb, vars, m.vec, cEnd));
    }
  }

  for (let i = 0; i < elements.length; i++) {
    if (claimed.has(i)) continue;
    const e = elements[i];
    const cEnd = e.c !== undefined ? Math.max(e.c, 0.5) : Math.max((e.max - e.min) / 20, 0.5);
    const eb = ebByMode.get(e.name) ?? e.ebGroup;
    modes.push(makeMode(e.name, "-", eb, [i], [1], cEnd));
  }
  return modes;
}

/** reads `name|fen` or plain FEN lines and optionally picks `limit` evenly spaced entries */
function loadPositions(path: string, limit?: number): string[] {
  const all = readFileSync(path, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"))
    .map((l) => {
      const bar = l.indexOf("|");
      return bar >= 0 ? l.slice(bar + 1).trim() : l;
    });
  if (!limit || limit >= all.length) return all;
  const out: string[] = [];
  for (let i = 0; i < limit; i++) out.push(all[Math.floor((i * all.length) / limit)]);
  return out;
}

/** reads bounded prefix of `path` to collect `count` games starting at `skip` with step `stride` */
function readPgnTexts(path: string, skip: number, count: number, stride: number): string[] {
  const needIndex = skip + (count - 1) * stride;
  const fd = openSync(path, "r");
  try {
    const fileSize = fstatSync(fd).size;
    if (fileSize === 0) return [];
    let wantBytes = Math.min(fileSize, Math.max(2 << 20, (needIndex + 24) * 32 * 1024));
    for (;;) {
      const buf = Buffer.alloc(wantBytes);
      let got = 0;
      while (got < wantBytes) {
        const n = readSync(fd, buf, got, wantBytes - got, got);
        if (n <= 0) break;
        got += n;
      }
      const raw = splitGames(buf.subarray(0, got).toString("utf8"));
      if (got < fileSize && raw.length > 1) raw.pop();
      if (got >= fileSize || raw.length > needIndex + 8) {
        const out: string[] = [];
        for (let i = skip; i < raw.length && out.length < count; i += stride) {
          if (raw[i].trim()) out.push(raw[i]);
        }
        return out;
      }
      wantBytes = Math.min(fileSize, wantBytes * 2);
    }
  } finally {
    closeSync(fd);
  }
}

/** builds warm-game replay trajectories from a PGN file, cycling phase windows unless `fromPly` is fixed */
function loadTrajectories(
  path: string,
  engine: Engine,
  games: number,
  plies: number,
  warmup: number,
  stride: number,
  skip: number,
  fromPly?: number,
): GameTrajectory[] {
  const texts = readPgnTexts(path, skip, games + 12, stride);
  const replayer = {
    setPosition: (fen: string, moves: string[]) => engine.setPosition(fen, moves),
    legalUci: () => engine.legalMoves().map(moveToUci),
  };
  const parsed = parseGames(texts, replayer);
  const out: GameTrajectory[] = [];
  const winFracs = [0.0, 0.35, 0.65];
  for (const g of parsed) {
    if (out.length >= games) break;
    let firstNonBook = 0;
    while (firstNonBook < g.comments.length && /\bbook\b/i.test(g.comments[firstNonBook])) firstNonBook++;
    const usable = g.moves.length - firstNonBook;
    if (usable < warmup + Math.max(4, Math.floor(plies / 2))) continue;
    let startPly: number;
    if (fromPly !== undefined) {
      startPly = Math.min(Math.max(0, fromPly), Math.max(0, g.moves.length - warmup - 1));
    } else {
      const span = Math.max(0, g.moves.length - firstNonBook - warmup - plies);
      startPly = firstNonBook + Math.floor(span * winFracs[out.length % winFracs.length]);
    }
    out.push({ fen: g.fen, moves: g.moves, startPly, warmup, plies });
  }
  return out;
}

// ---------------------------------------------------------------- Gram matrix & Jacobi SVD

/** cosine similarity between columns of M (nPos x nModes); `center` subtracts each column's mean (Pearson) */
function cosineGram(cols: number[][], center = false): number[] {
  const m = cols.length;
  const n = m > 0 ? cols[0].length : 0;
  const means = new Float64Array(m);
  const norms = new Float64Array(m);
  for (let j = 0; j < m; j++) {
    const c = cols[j];
    if (center && n > 0) {
      let mu = 0;
      for (let i = 0; i < n; i++) mu += c[i];
      means[j] = mu / n;
    }
    let s = 0;
    const mu = means[j];
    for (let i = 0; i < n; i++) {
      const d = c[i] - mu;
      s += d * d;
    }
    norms[j] = Math.sqrt(s);
  }
  const G = new Array<number>(m * m).fill(0);
  for (let a = 0; a < m; a++) {
    G[a * m + a] = norms[a] > 0 ? 1 : 0;
    for (let b = a + 1; b < m; b++) {
      let dot = 0;
      if (norms[a] > 0 && norms[b] > 0) {
        const ca = cols[a];
        const cb = cols[b];
        const ma = means[a];
        const mb = means[b];
        for (let i = 0; i < n; i++) dot += (ca[i] - ma) * (cb[i] - mb);
        dot /= norms[a] * norms[b];
      }
      G[a * m + b] = dot;
      G[b * m + a] = dot;
    }
  }
  return G;
}

/** Jacobi eigendecomposition of symmetric n x n matrix A (returns sorted eigenvalues descending & eigenvectors) */
function jacobiSym(A: number[], n: number): { values: number[]; vectors: number[][] } {
  const a = Float64Array.from(A);
  const v = new Float64Array(n * n);
  for (let i = 0; i < n; i++) v[i * n + i] = 1;
  const maxIter = 50 * n * n;
  for (let it = 0; it < maxIter; it++) {
    let p = 0;
    let q = 1;
    let maxOff = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const val = Math.abs(a[i * n + j]);
        if (val > maxOff) {
          maxOff = val;
          p = i;
          q = j;
        }
      }
    }
    if (maxOff < 1e-10) break;
    const app = a[p * n + p];
    const aqq = a[q * n + q];
    const apq = a[p * n + q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    a[p * n + p] = app - t * apq;
    a[q * n + q] = aqq + t * apq;
    a[p * n + q] = 0;
    a[q * n + p] = 0;
    for (let r = 0; r < n; r++) {
      if (r === p || r === q) continue;
      const arp = a[r * n + p];
      const arq = a[r * n + q];
      a[r * n + p] = c * arp - s * arq;
      a[p * n + r] = a[r * n + p];
      a[r * n + q] = s * arp + c * arq;
      a[q * n + r] = a[r * n + q];
    }
    for (let r = 0; r < n; r++) {
      const vrp = v[r * n + p];
      const vrq = v[r * n + q];
      v[r * n + p] = c * vrp - s * vrq;
      v[r * n + q] = s * vrp + c * vrq;
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((x, y) => a[y * n + y] - a[x * n + x]);
  return {
    values: order.map((idx) => a[idx * n + idx]),
    vectors: order.map((idx) => Array.from({ length: n }, (_, r) => v[r * n + idx])),
  };
}

// ---------------------------------------------------------------- worker thread

if (!isMainThread) {
  const data = workerData as WorkerInit;
  const engine = await Engine.load(data.wasm);
  engine.setHash(data.hash);
  for (const e of data.elements) engine.tune(e.id, e.start);
  const out: WorkerModeOut[] = [];
  for (const mode of data.modes) {
    applyMode(engine, data.elements, mode, 1);
    const plus = evalPass(engine, data.positions, data.trajectories, data.depth);
    applyMode(engine, data.elements, mode, -1);
    const minus = evalPass(engine, data.positions, data.trajectories, data.depth);
    let plus2: PassResult | undefined;
    let minus2: PassResult | undefined;
    if (data.sweep5) {
      applyMode(engine, data.elements, mode, 2);
      plus2 = evalPass(engine, data.positions, data.trajectories, data.depth);
      applyMode(engine, data.elements, mode, -2);
      minus2 = evalPass(engine, data.positions, data.trajectories, data.depth);
    }
    applyMode(engine, data.elements, mode, 0);
    out.push(summarizeMode(mode, plus, minus, data.base, data.wantGram, plus2, minus2));
  }
  parentPort!.postMessage(out);
  process.exit(0);
}

// ---------------------------------------------------------------- CLI entry point

const args = process.argv.slice(2);
const mapPath = args[0];
if (!mapPath || mapPath.startsWith("--")) {
  throw new Error(
    "usage: bun bench/c-probe.ts <map.json> [--basis <file>] [--positions <file>] " +
      "[--pgn <file> --games <n> --plies <n> --warmup <n> --stride <n> --skip <n> --from-ply <n>] " +
      "[--depth <n>] [--limit <n>] [--hash <mb>] [--workers <n>] [--from <values.json>] " +
      "[--sweep5] [--json <out.json>] [--gram <out.json>]",
  );
}
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const hasFlag = (name: string) => args.includes(name);
const basisPath = opt("--basis");
const pgnPath = opt("--pgn");
const positionsPath = opt("--positions") ?? fileURLToPath(new URL("./positions.txt", import.meta.url));
const depth = Number(opt("--depth") ?? (pgnPath ? 12 : 10));
const limit = opt("--limit") ? Number(opt("--limit")) : undefined;
const hash = Number(opt("--hash") ?? (pgnPath ? 32 : 16));
const workers = Math.max(1, Number(opt("--workers") ?? Math.min(8, availableParallelism())));
const games = Number(opt("--games") ?? 24);
const plies = Number(opt("--plies") ?? 12);
const warmup = Number(opt("--warmup") ?? 4);
const stride = Number(opt("--stride") ?? 2);
const skip = Number(opt("--skip") ?? 0);
const fromPly = opt("--from-ply") !== undefined ? Number(opt("--from-ply")) : undefined;
const sweep5 = hasFlag("--sweep5");
const fromPath = opt("--from");
const jsonPath = opt("--json");
const gramPath = opt("--gram");

const loaded = loadMap(mapPath);
const wasm = buildTuning(loaded);
const fromValues = fromPath ? (JSON.parse(readFileSync(fromPath, "utf8")) as Record<string, number>) : {};
const elements: ProbeElement[] = loaded.elements
  .filter((e) => !e.fixed)
  .map((e) => ({
    id: e.id,
    name: e.name,
    ebGroup: e.ebGroup ?? "default",
    start: fromValues[e.name] ?? e.default,
    min: e.min,
    max: e.max,
    ...(e.c === undefined ? {} : { c: e.c }),
  }));

const basisFile = basisPath
  ? (JSON.parse(readFileSync(basisPath, "utf8")) as {
      groups?: BasisGroupSpec[];
      ebGroups?: Record<string, string[]>;
    })
  : undefined;
const groups: BasisGroupSpec[] = basisFile ? (basisFile.groups ?? []) : (loaded.map.groups ?? []);
const ebGroupMap = basisFile?.ebGroups ?? loaded.map.ebGroups;
const modes = buildModes(elements, groups, ebGroupMap);

const t0 = performance.now();
const baseEngine = await Engine.load(wasm);
baseEngine.setHash(hash);
for (const e of elements) baseEngine.tune(e.id, e.start);

const trajectories = pgnPath ? loadTrajectories(pgnPath, baseEngine, games, plies, warmup, stride, skip, fromPly) : [];
const positions = pgnPath ? [] : loadPositions(positionsPath, limit);
const base = evalPass(baseEngine, positions, trajectories, depth);

const workerCount = Math.min(workers, modes.length);
const buckets: ProbeMode[][] = Array.from({ length: workerCount }, () => []);
modes.forEach((m, idx) => buckets[idx % workerCount].push(m));

const wantGram = Boolean(gramPath);
const byName = new Map<string, WorkerModeOut>();
if (workerCount === 1) {
  for (const mode of modes) {
    applyMode(baseEngine, elements, mode, 1);
    const plus = evalPass(baseEngine, positions, trajectories, depth);
    applyMode(baseEngine, elements, mode, -1);
    const minus = evalPass(baseEngine, positions, trajectories, depth);
    let plus2: PassResult | undefined;
    let minus2: PassResult | undefined;
    if (sweep5) {
      applyMode(baseEngine, elements, mode, 2);
      plus2 = evalPass(baseEngine, positions, trajectories, depth);
      applyMode(baseEngine, elements, mode, -2);
      minus2 = evalPass(baseEngine, positions, trajectories, depth);
    }
    applyMode(baseEngine, elements, mode, 0);
    byName.set(mode.name, summarizeMode(mode, plus, minus, base, wantGram, plus2, minus2));
  }
} else {
  const results = await Promise.all(
    buckets.map(
      (slice) =>
        new Promise<WorkerModeOut[]>((resolve, reject) => {
          const init: WorkerInit = {
            wasm,
            hash,
            depth,
            positions,
            trajectories,
            elements,
            modes: slice,
            base,
            sweep5,
            wantGram,
          };
          const w = new Worker(import.meta.filename, { workerData: init });
          w.on("message", (rows: WorkerModeOut[]) => resolve(rows));
          w.on("error", reject);
          w.on("exit", (code) => {
            if (code !== 0) reject(new Error(`worker exited with code ${code}`));
          });
        }),
    ),
  );
  for (const rows of results) for (const r of rows) byName.set(r.report.name, r);
}

const outs = modes.map((m) => byName.get(m.name)!);
const reports = outs.map((o) => o.report);
const elapsed = (performance.now() - t0) / 1000;
const modeDesc = pgnPath
  ? `warm ${trajectories.length} games (${base.nodes.length} plies, warmup ${warmup})`
  : `cold ${positions.length} positions`;

console.log(
  `c-probe: ${loaded.map.subject}, ${modes.length} modes (${groups.length} groups), ` +
    `${modeDesc} at depth ${depth}, hash ${hash} MB, ` +
    `base ${base.totalNodes} nodes (${elapsed.toFixed(1)}s)${sweep5 ? " [sweep5]" : ""}`,
);
console.log(
  `${"mode".padEnd(26)} ${"ebGroup".padEnd(11)} ${"c_end".padStart(6)} ${"clear".padStart(5)} ` +
    `${"diff%".padStart(6)} ${"meanLog%".padStart(9)} ${"se%".padStart(5)} ` +
    `${sweep5 ? "ols5%".padStart(8) + " " : ""}${"dNodes%".padStart(8)} ` +
    `${"rmsLog%".padStart(8)} ${"move%".padStart(6)} ${"wdl%".padStart(6)}  flags`,
);
for (const r of reports) {
  const ms = r.meanLogPct >= 0 ? "+" : "";
  const ds = r.dNodesPct >= 0 ? "+" : "";
  const os = r.sweep5 ? `${(r.sweep5.ols5Pct >= 0 ? "+" : "") + r.sweep5.ols5Pct.toFixed(2)}`.padStart(8) + " " : "";
  console.log(
    `${r.name.padEnd(26)} ${r.ebGroup.padEnd(11)} ${r.cEnd.toFixed(1).padStart(6)} ${r.clear.toFixed(2).padStart(5)} ` +
      `${r.diffPct.toFixed(1).padStart(6)} ${(ms + r.meanLogPct.toFixed(2)).padStart(9)} ` +
      `${r.seLogPct.toFixed(2).padStart(5)} ${os}${(ds + r.dNodesPct.toFixed(2)).padStart(8)} ` +
      `${r.rmsLogPct.toFixed(2).padStart(8)} ${r.movePct.toFixed(1).padStart(6)} ` +
      `${r.rmsWdlPct.toFixed(2).padStart(6)}  ${r.flags.join(",")}`,
  );
}

// Per-family summary
const fams = [...new Set(reports.map((r) => r.ebGroup))];
console.log("\nfamily summary:");
for (const fam of fams) {
  const sub = reports.filter((r) => r.ebGroup === fam);
  const avg = (fn: (r: ModeReport) => number) => sub.reduce((a, b) => a + fn(b), 0) / Math.max(1, sub.length);
  const mLog = avg((r) => Math.abs(r.meanLogPct)).toFixed(2);
  const oLog = sweep5 ? `  mean|ols5|=${avg((r) => Math.abs(r.sweep5?.ols5Pct ?? 0)).toFixed(2)}%` : "";
  console.log(
    `  ${fam.padEnd(13)} n=${String(sub.length).padStart(2)}  mean|meanLog|=${mLog}%${oLog}  ` +
      `rmsLog=${avg((r) => r.rmsLogPct).toFixed(1)}%  move=${avg((r) => r.movePct).toFixed(1)}%  ` +
      `wdl=${avg((r) => r.rmsWdlPct).toFixed(2)}%`,
  );
}

const flagTags = ["DEAD", "DEAD_HALF", "CLAMP", "TIGHT", "CLIFF", "QUIET", "BIG"];
const flagged = (tag: string) => reports.filter((r) => r.flags.includes(tag)).map((r) => r.name);
console.log(`\nsummary: ${flagTags.map((t) => `${t}=${flagged(t).length}`).join(" ")}`);
for (const tag of flagTags) {
  const list = flagged(tag);
  if (list.length) console.log(`  ${tag}: ${list.join(", ")}`);
}

if (sweep5) {
  const notable = reports.filter(
    (r) => r.sweep5 && (r.flags.includes("CLIFF") || r.flags.includes("DEAD_HALF") || r.sweep5.asymRatio >= 2.5),
  );
  if (notable.length) {
    console.log("\nsweep5 cliffs / asymmetry (-2c, -c, 0, +c, +2c meanLog% vs base):");
    for (const r of notable) {
      const s = r.sweep5!;
      const curve = s.meanLog.map((x) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`).join("  ");
      const meta = `curv=${s.curvPct.toFixed(2)}% asym=${s.asymRatio.toFixed(1)}x jump=${s.outerJump.toFixed(1)}x`;
      console.log(`  ${r.name.padEnd(26)} [${curve}]  ${meta}`);
    }
  }
}

if (gramPath) {
  const nodeCols = outs.map((o) => o.dLog!);
  const wdlCols = outs.map((o) => o.dWdl!);
  const m = modes.length;
  const cNode = cosineGram(nodeCols, false);
  const cNodeCent = cosineGram(nodeCols, true);
  const cWdl = cosineGram(wdlCols, false);
  const cComb = new Array<number>(m * m);
  for (let i = 0; i < m * m; i++) cComb[i] = 0.5 * (cNodeCent[i] + cWdl[i]);

  interface PairInfo {
    a: string;
    b: string;
    sameGroup: boolean;
    sameFamily: boolean;
    rNode: number;
    rNodeCent: number;
    rWdl: number;
    rComb: number;
  }
  const pairs: PairInfo[] = [];
  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) {
      pairs.push({
        a: modes[i].name,
        b: modes[j].name,
        sameGroup: modes[i].group !== "-" && modes[i].group === modes[j].group,
        sameFamily: modes[i].ebGroup === modes[j].ebGroup,
        rNode: cNode[i * m + j],
        rNodeCent: cNodeCent[i * m + j],
        rWdl: cWdl[i * m + j],
        rComb: cComb[i * m + j],
      });
    }
  }
  pairs.sort((x, y) => Math.abs(y.rComb) - Math.abs(x.rComb));
  const topPairs = pairs.slice(0, 30);
  console.log("\ntop behavioral Gram pairs (combined node + WDL cosine):");
  for (const p of topPairs.slice(0, 15)) {
    const tag = p.sameGroup ? "within-grp" : p.sameFamily ? "cross-site" : "cross-fam ";
    const fmt = (x: number) => (x >= 0 ? "+" : "") + x.toFixed(3);
    console.log(
      `  ${p.a.padEnd(24)} x ${p.b.padEnd(24)} [${tag}]  ` +
        `rComb=${fmt(p.rComb)}  rCent=${fmt(p.rNodeCent)}  rWdl=${fmt(p.rWdl)}`,
    );
  }

  // Per-ebGroup Gram SVD condition numbers
  const familySvd: Record<string, { modes: string[]; eigenvalues: number[]; cond: number; topVec: number[] }> = {};
  for (const fam of fams) {
    const idxs: number[] = [];
    for (let i = 0; i < m; i++) if (modes[i].ebGroup === fam) idxs.push(i);
    if (idxs.length < 2) continue;
    const k = idxs.length;
    const sub = new Array<number>(k * k);
    for (let r = 0; r < k; r++) for (let c = 0; c < k; c++) sub[r * k + c] = cComb[idxs[r] * m + idxs[c]];
    const eig = jacobiSym(sub, k);
    const minPos = Math.max(1e-6, eig.values[k - 1]);
    familySvd[fam] = {
      modes: idxs.map((i) => modes[i].name),
      eigenvalues: eig.values,
      cond: eig.values[0] / minPos,
      topVec: eig.vectors[0],
    };
  }
  const round5 = (arr: number[]) => arr.map((x) => Math.round(x * 1e5) / 1e5);
  writeFileSync(
    gramPath,
    `${JSON.stringify(
      {
        subject: loaded.map.subject,
        depth,
        hash,
        positions: base.nodes.length,
        modes: modes.map((x) => ({ name: x.name, group: x.group, ebGroup: x.ebGroup })),
        topPairs,
        cNode,
        cNodeCent,
        cWdl,
        cComb,
        familySvd,
        dLog: nodeCols.map(round5),
        dWdl: wdlCols.map(round5),
      },
      null,
      2,
    )}\n`,
  );
}

if (jsonPath) {
  const payload = {
    subject: loaded.map.subject,
    mode: pgnPath ? "warm" : "cold",
    depth,
    hash,
    positions: base.nodes.length,
    games: trajectories.length,
    baseTotalNodes: base.totalNodes,
    reports,
  };
  writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`);
}
