/**
 * Zero-game SPSA step-size sensitivity probe: measures how much each tunable or linear basis mode moves the search
 * tree at +-c_end, to spot dead directions, clamp collisions, under-perturbed knobs and large tree movers before a
 * tune starts. This is a size and scale check only; it does not predict Elo sign.
 *
 *   bun bench/c-probe.ts <map.json> [--basis <basis.json>] [--positions <file>]
 *       [--depth <n>] [--limit <n>] [--hash <mb>] [--workers <n>] [--from <values.json>] [--json <out.json>]
 *
 * Builds (or reuses) the map's tuning build in-process via tools/texel/write.ts. `--positions` accepts `name|fen`
 * lines (as bench/positions.txt and phase-set files use) or plain FEN lines; `--limit` takes an evenly spaced stride
 * so phase strata stay balanced. `--basis` overrides any `groups` embedded in the map.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { Engine } from "../host/wasm.ts";
import { type BasisGroupSpec, loadMap } from "../tools/texel/map.ts";
import { buildTuning } from "../tools/texel/write.ts";

interface ProbeElement {
  id: number;
  name: string;
  start: number;
  min: number;
  max: number;
  c?: number;
}

interface ProbeMode {
  name: string;
  group: string;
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

interface PassResult {
  nodes: number[];
  moves: number[];
  scores: number[];
  totalNodes: number;
}

interface ModeReport {
  name: string;
  group: string;
  cEnd: number;
  clear: number;
  clampedPlus: boolean;
  clampedMinus: boolean;
  diffPct: number;
  dNodesPct: number;
  rmsLogPct: number;
  movePct: number;
  scoreCp: number;
  flags: string[];
}

interface WorkerInit {
  wasm: string;
  hash: number;
  depth: number;
  positions: string[];
  elements: ProbeElement[];
  modes: ProbeMode[];
  baseTotalNodes: number;
}

const MATE_CUT = 30000;

/** evaluates one parameter setting over all positions at fixed depth, fresh per position */
function evalSet(engine: Engine, positions: string[], depth: number): PassResult {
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

/** writes `mode`'s signed step (`+1`, `-1`, or `0` to restore) to the tuning build */
function applyMode(engine: Engine, elements: ProbeElement[], mode: ProbeMode, sign: number): void {
  for (let k = 0; k < mode.vars.length; k++) {
    const e = elements[mode.vars[k]];
    const raw = sign === 0 ? e.start : Math.round(e.start + sign * mode.cEnd * mode.vec[k]);
    engine.tune(e.id, Math.max(e.min, Math.min(e.max, raw)));
  }
}

/** compares +c against -c over the same positions */
function summarizeMode(mode: ProbeMode, plus: PassResult, minus: PassResult, baseTotalNodes: number): ModeReport {
  const n = plus.nodes.length;
  const dNodesPct = ((plus.totalNodes - minus.totalNodes) / Math.max(1, baseTotalNodes)) * 100;
  let sumLog2 = 0;
  let diffPos = 0;
  let moveDiffs = 0;
  let sumScore2 = 0;
  let scoreCount = 0;
  for (let i = 0; i < n; i++) {
    if (plus.nodes[i] !== minus.nodes[i] || plus.moves[i] !== minus.moves[i] || plus.scores[i] !== minus.scores[i]) {
      diffPos++;
    }
    const dLog = Math.log(Math.max(1, plus.nodes[i]) / Math.max(1, minus.nodes[i]));
    sumLog2 += dLog * dLog;
    if (plus.moves[i] !== minus.moves[i]) moveDiffs++;
    if (Math.abs(plus.scores[i]) < MATE_CUT && Math.abs(minus.scores[i]) < MATE_CUT) {
      const ds = plus.scores[i] - minus.scores[i];
      sumScore2 += ds * ds;
      scoreCount++;
    }
  }
  const diffPct = (diffPos / Math.max(1, n)) * 100;
  const rmsLogPct = Math.sqrt(sumLog2 / Math.max(1, n)) * 100;
  const movePct = (moveDiffs / Math.max(1, n)) * 100;
  const scoreCp = scoreCount > 0 ? Math.sqrt(sumScore2 / scoreCount) : 0;

  const flags: string[] = [];
  if (diffPos === 0) flags.push("DEAD");
  if (mode.clear < 1) flags.push("CLAMP");
  // 1.55x is c_0 / c_end at GAMMA = 0.05 over ~6,000 points
  else if (mode.clear < 1.55) flags.push("TIGHT");
  if (diffPos > 0 && diffPct < 50) flags.push("QUIET");
  if (Math.abs(dNodesPct) > 12) flags.push("BIG");

  return {
    name: mode.name,
    group: mode.group,
    cEnd: mode.cEnd,
    clear: mode.clear,
    clampedPlus: mode.clampedPlus,
    clampedMinus: mode.clampedMinus,
    diffPct,
    dNodesPct,
    rmsLogPct,
    movePct,
    scoreCp,
    flags,
  };
}

/** builds the list of modes to probe from the map's elements and optional linear groups */
function buildModes(elements: ProbeElement[], groups: BasisGroupSpec[]): ProbeMode[] {
  const byName = new Map(elements.map((e, i) => [e.name, i]));
  const claimed = new Set<number>();
  const modes: ProbeMode[] = [];

  const makeMode = (name: string, group: string, vars: number[], vec: number[], cEnd: number): ProbeMode => {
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
    return { name, group, vars, vec, cEnd, clear, clampedPlus, clampedMinus };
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
      modes.push(makeMode(m.name, g.name, vars, m.vec, cEnd));
    }
  }

  for (let i = 0; i < elements.length; i++) {
    if (claimed.has(i)) continue;
    const e = elements[i];
    const cEnd = e.c !== undefined ? Math.max(e.c, 0.5) : Math.max((e.max - e.min) / 20, 0.5);
    modes.push(makeMode(e.name, "-", [i], [1], cEnd));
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

if (!isMainThread) {
  const data = workerData as WorkerInit;
  const engine = await Engine.load(data.wasm);
  engine.setHash(data.hash);
  for (const e of data.elements) engine.tune(e.id, e.start);
  const reports: ModeReport[] = [];
  for (const mode of data.modes) {
    applyMode(engine, data.elements, mode, 1);
    const plus = evalSet(engine, data.positions, data.depth);
    applyMode(engine, data.elements, mode, -1);
    const minus = evalSet(engine, data.positions, data.depth);
    applyMode(engine, data.elements, mode, 0);
    reports.push(summarizeMode(mode, plus, minus, data.baseTotalNodes));
  }
  parentPort!.postMessage(reports);
  process.exit(0);
}

const args = process.argv.slice(2);
const mapPath = args[0];
if (!mapPath || mapPath.startsWith("--")) {
  throw new Error(
    "usage: bun bench/c-probe.ts <map.json> [--basis <file>] [--positions <file>] " +
      "[--depth <n>] [--limit <n>] [--hash <mb>] [--workers <n>] [--from <values.json>] [--json <out.json>]",
  );
}
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const basisPath = opt("--basis");
const positionsPath = opt("--positions") ?? fileURLToPath(new URL("./positions.txt", import.meta.url));
const depth = Number(opt("--depth") ?? 10);
const limit = opt("--limit") ? Number(opt("--limit")) : undefined;
const hash = Number(opt("--hash") ?? 16);
const workers = Math.max(1, Number(opt("--workers") ?? Math.min(8, availableParallelism())));
const fromPath = opt("--from");
const jsonPath = opt("--json");

const loaded = loadMap(mapPath);
const wasm = buildTuning(loaded);
const fromValues = fromPath ? (JSON.parse(readFileSync(fromPath, "utf8")) as Record<string, number>) : {};
const elements: ProbeElement[] = loaded.elements
  .filter((e) => !e.fixed)
  .map((e) => ({
    id: e.id,
    name: e.name,
    start: fromValues[e.name] ?? e.default,
    min: e.min,
    max: e.max,
    ...(e.c === undefined ? {} : { c: e.c }),
  }));

const groups: BasisGroupSpec[] = basisPath
  ? ((JSON.parse(readFileSync(basisPath, "utf8")) as { groups?: BasisGroupSpec[] }).groups ?? [])
  : (loaded.map.groups ?? []);
const modes = buildModes(elements, groups);
const positions = loadPositions(positionsPath, limit);

const t0 = performance.now();
const baseEngine = await Engine.load(wasm);
baseEngine.setHash(hash);
for (const e of elements) baseEngine.tune(e.id, e.start);
const base = evalSet(baseEngine, positions, depth);

const workerCount = Math.min(workers, modes.length);
const buckets: ProbeMode[][] = Array.from({ length: workerCount }, () => []);
modes.forEach((m, idx) => buckets[idx % workerCount].push(m));

const byName = new Map<string, ModeReport>();
if (workerCount === 1) {
  for (const mode of modes) {
    applyMode(baseEngine, elements, mode, 1);
    const plus = evalSet(baseEngine, positions, depth);
    applyMode(baseEngine, elements, mode, -1);
    const minus = evalSet(baseEngine, positions, depth);
    applyMode(baseEngine, elements, mode, 0);
    byName.set(mode.name, summarizeMode(mode, plus, minus, base.totalNodes));
  }
} else {
  const results = await Promise.all(
    buckets.map(
      (slice) =>
        new Promise<ModeReport[]>((resolve, reject) => {
          const init: WorkerInit = {
            wasm,
            hash,
            depth,
            positions,
            elements,
            modes: slice,
            baseTotalNodes: base.totalNodes,
          };
          const w = new Worker(import.meta.filename, { workerData: init });
          w.on("message", (rows: ModeReport[]) => resolve(rows));
          w.on("error", reject);
          w.on("exit", (code) => {
            if (code !== 0) reject(new Error(`worker exited with code ${code}`));
          });
        }),
    ),
  );
  for (const rows of results) for (const r of rows) byName.set(r.name, r);
}

const reports = modes.map((m) => byName.get(m.name)!);
const elapsed = (performance.now() - t0) / 1000;

console.log(
  `c-probe: ${loaded.map.subject}, ${modes.length} modes (${groups.length} groups), ` +
    `${positions.length} positions at depth ${depth}, hash ${hash} MB, ` +
    `base ${base.totalNodes} nodes (${elapsed.toFixed(1)}s)`,
);
console.log(
  `${"mode".padEnd(28)} ${"grp".padEnd(10)} ${"c_end".padStart(7)} ${"clear".padStart(6)} ` +
    `${"diff%".padStart(6)} ${"dNodes%".padStart(8)} ${"rmsLog%".padStart(8)} ${"move%".padStart(6)} ` +
    `${"scoreCp".padStart(8)}  flags`,
);
for (const r of reports) {
  const sign = r.dNodesPct >= 0 ? "+" : "";
  console.log(
    `${r.name.padEnd(28)} ${r.group.padEnd(10)} ${r.cEnd.toFixed(1).padStart(7)} ${r.clear.toFixed(2).padStart(6)} ` +
      `${r.diffPct.toFixed(1).padStart(6)} ${(sign + r.dNodesPct.toFixed(2)).padStart(8)} ` +
      `${r.rmsLogPct.toFixed(2).padStart(8)} ${r.movePct.toFixed(1).padStart(6)} ` +
      `${r.scoreCp.toFixed(1).padStart(8)}  ${r.flags.join(",")}`,
  );
}

const flagged = (tag: string) => reports.filter((r) => r.flags.includes(tag)).map((r) => r.name);
console.log(
  `summary: DEAD=${flagged("DEAD").length} CLAMP=${flagged("CLAMP").length} ` +
    `TIGHT=${flagged("TIGHT").length} QUIET=${flagged("QUIET").length} BIG=${flagged("BIG").length}`,
);
for (const tag of ["DEAD", "CLAMP", "TIGHT", "QUIET", "BIG"]) {
  const list = flagged(tag);
  if (list.length) console.log(`  ${tag}: ${list.join(", ")}`);
}

if (jsonPath) {
  const payload = {
    subject: loaded.map.subject,
    depth,
    hash,
    positions: positions.length,
    baseTotalNodes: base.totalNodes,
    reports,
  };
  writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`);
}
