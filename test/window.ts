/**
 * The Ratchet engine's window gate. On the plain configuration with the table off,
 * the search is fail-soft alpha-beta over one fixed tree, the form Nipkow verified
 * (Alpha-Beta Pruning, Archive of Formal Proofs, 2024). So a windowed search must
 * be in Fishburn's relation to the full-window value at the same depth: a result
 * at or below alpha is an upper bound on the value, one at or above beta a lower
 * bound, and one inside the window is the value. The plain configuration is every
 * block of tools/texel/maps/ratchet-flags.json at its off value, set in the map's
 * tuning build, so no pruning, reduction, extension, correction or delta cut runs.
 *
 * Positions: the search bench's set, the perft suite, and the mate band: the
 * positions along the engine's own conversions of tools/mate-suite.ts's starts
 * from the first with a mate score. Windows per position and depth: null windows
 * at the value and beside it, the value with a margin on one or both sides, each
 * bound alone, and random windows over the score range. The gate stops at the
 * first mismatch.
 *
 *   bun test/window.ts [--depth <n>] [--random <n>] [--seed <n>] [--all] [--on <blocks>] [--table] [--jobs <n>]
 *
 * --depth: the deepest depth, each from 1 (default 4). --random: random windows per
 * position and depth (default 2). --seed: the random windows' seed. --all: report
 * every mismatch, not only the first. --on: map blocks left at their defaults,
 * comma-separated, to see the gate fail on a heuristic: a positive control. --table:
 * searches keep their table, which the relation does not cover; a reading of its effect.
 * --jobs: worker count for position sharding (default: WINDOW_JOBS or up to 12 cores).
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { Engine, MATE, moveToUci } from "../host/wasm.ts";
import { loadMap } from "../tools/texel/map.ts";
import { buildTuning } from "../tools/texel/write.ts";
import { PERFT_SUITE } from "./boards/suite.ts";

/** the search's full window, engines/ratchet/search.ts INF */
const INF = MATE + 1;
/** scores beyond this are mates, engines/ratchet/search.ts MATE_IN_MAX */
const MATE_IN_MAX = MATE - 256;
/** the depth of the conversions that give the mate band, and the plies one may run */
const CONVERSION_DEPTH = 8;
const CONVERSION_PLIES = 120;
/** margins around the value, in the engine's unit: a pawn is 400 */
const MARGINS = [4, 64, 1024];

type Window = [number, number];

interface Position {
  name: string;
  fen: string;
  moves: string[];
}

interface Task {
  index: number;
  setIndex: number;
  pos: Position;
  /** pre-generated random windows per depth (0-indexed: depth - 1) so sharding keeps exact --seed parity */
  randoms: Window[][];
}

interface WorkerInit {
  module: WebAssembly.Module;
  flags: [number, number][];
  maxDepth: number;
  table: boolean;
  all: boolean;
}

interface TaskResult {
  index: number;
  setIndex: number;
  searches: number;
  mismatches: string[];
}

/** Fishburn's relation: a fail-soft result `y` of the window (a, b) against the tree value `v` */
function fishburn(y: number, v: number, a: number, b: number): boolean {
  return y <= a ? v <= y : y >= b ? v >= y : v === y;
}

/** the windows to search at a position whose value is `v`, plus pre-generated random windows */
function windowsAt(v: number, extraRandom: Window[]): Window[] {
  const out: Window[] = [];
  const push = (a: number, b: number) => {
    a = Math.max(-INF, a);
    b = Math.min(INF, b);
    if (a < b) out.push([a, b]);
  };
  push(v - 1, v);
  push(v, v + 1);
  push(v - 1, v + 1);
  push(v - 8, v - 7);
  push(v + 7, v + 8);
  for (const m of MARGINS) {
    push(v - m, v + m);
    push(v - m, v);
    push(v, v + m);
  }
  push(-INF, v);
  push(v, INF);
  for (const [a, b] of extraRandom) push(a, b);
  return out;
}

/** runs depths 1..maxDepth on one position, returning search count and any Fishburn mismatch messages */
function checkPosition(
  engine: Engine,
  p: Position,
  randoms: Window[][],
  maxDepth: number,
  table: boolean,
  all: boolean,
): { searches: number; mismatches: string[] } {
  let searches = 0;
  const mismatches: string[] = [];
  for (let depth = 1; depth <= maxDepth; depth++) {
    engine.setPosition(p.fen, p.moves);
    const v = engine.goWindow(-INF, INF, depth, table);
    searches++;
    for (const [a, b] of windowsAt(v, randoms[depth - 1])) {
      engine.setPosition(p.fen, p.moves);
      const y = engine.goWindow(a, b, depth, table);
      searches++;
      if (fishburn(y, v, a, b)) continue;
      const pos = p.moves.length ? `${p.fen} moves ${p.moves.join(" ")}` : p.fen;
      mismatches.push(`FAIL ${p.name} d${depth} (${a}, ${b}): got ${y}, value ${v}; ${pos}`);
      if (!all) return { searches, mismatches };
    }
  }
  return { searches, mismatches };
}

/** worker loop: instantiates the shared module once and processes positions dispatched by the main thread */
async function runWorker(): Promise<void> {
  const data = workerData as WorkerInit;
  const engine = await Engine.fromModule(data.module, "ratchet-flags");
  for (const [id, off] of data.flags) engine.tune(id, off);
  // table-off searches never store into the TT; 1 MB avoids zeroing 16 MB on every goWindow call
  if (!data.table) engine.setHash(1);
  const port = parentPort!;
  port.on("message", (task: Task | null) => {
    if (task === null) {
      port.close();
      return;
    }
    const res = checkPosition(engine, task.pos, task.randoms, data.maxDepth, data.table, data.all);
    port.postMessage({ index: task.index, setIndex: task.setIndex, ...res } satisfies TaskResult);
  });
  port.postMessage("ready");
}

async function runMain(): Promise<void> {
  const args = process.argv.slice(2);
  const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const maxDepth = Number(opt("--depth") ?? 4);
  const randomWindows = Number(opt("--random") ?? 2);
  const all = args.includes("--all");
  const on = new Set((opt("--on") ?? "").split(",").filter(Boolean));
  const table = args.includes("--table");
  const defaultJobs = Math.min(12, Math.max(1, availableParallelism()));
  const jobs = Math.max(1, Number(opt("--jobs") ?? process.env.WINDOW_JOBS ?? defaultJobs));
  const root = join(import.meta.dirname, "..");

  /** mulberry32: a small seeded generator, so a run repeats */
  let seed = Number(opt("--seed") ?? 0x5eed);
  const random = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1));

  const map = loadMap(join(root, "tools/texel/maps/ratchet-flags.json"));
  const wasmPath = buildTuning(map);
  const module = await WebAssembly.compile(readFileSync(wasmPath));
  const engine = await Engine.fromModule(module, "ratchet-flags");
  for (const name of on)
    if (!map.elements.some((e) => e.block === name)) throw new Error(`--on ${name}: no such block in the map`);
  const flags = map.elements.filter((e) => e.off !== undefined && !on.has(e.block));
  const flagPairs: [number, number][] = flags.map((e) => [e.id, e.off!]);
  for (const [id, off] of flagPairs) engine.tune(id, off);

  /** the mate band: each conversion start played out by the engine, kept from its first mate score */
  const mateBand = (): Position[] => {
    const r = spawnSync("bun", [join(root, "tools/mate-suite.ts"), "positions", "3"], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`mate-suite positions failed:\n${r.stderr}`);
    const out: Position[] = [];
    for (const line of r.stdout.trim().split("\n")) {
      const fen = `${line.split(" id ")[0]} 0 1`;
      const name = /id "([^"]+)"/.exec(line)?.[1] ?? fen;
      const moves: string[] = [];
      for (let ply = 0; ply < CONVERSION_PLIES; ply++) {
        engine.setPosition(fen, moves);
        const m = engine.go(CONVERSION_DEPTH);
        if (!m) break;
        if (Math.abs(engine.score()) >= MATE_IN_MAX) out.push({ name: `${name} ply ${ply}`, fen, moves: [...moves] });
        moves.push(moveToUci(m));
      }
    }
    return out;
  };

  const bench: Position[] = readFileSync(join(root, "bench/positions.txt"), "utf8")
    .trim()
    .split("\n")
    .map((l) => ({ name: l.slice(0, l.indexOf("|")), fen: l.slice(l.indexOf("|") + 1), moves: [] }));
  const perft: Position[] = PERFT_SUITE.map((c) => ({ name: c.name, fen: c.fen, moves: [] }));
  const mates = mateBand();
  if (mates.length === 0) {
    console.log("FAIL no mate-band position: the conversions reached no mate score");
    process.exit(1);
  }

  const sets: [string, Position[]][] = [
    ["bench", bench],
    ["perft", perft],
    ["mate band", mates],
  ];
  const tasks: Task[] = [];
  for (let setIndex = 0; setIndex < sets.length; setIndex++) {
    for (const pos of sets[setIndex][1]) {
      const randoms: Window[][] = [];
      for (let depth = 1; depth <= maxDepth; depth++) {
        const list: Window[] = [];
        for (let i = 0; i < randomWindows; i++) {
          const a = between(-INF, INF - 1);
          list.push([a, between(a + 1, INF)]);
        }
        randoms.push(list);
      }
      tasks.push({ index: tasks.length, setIndex, pos, randoms });
    }
  }

  let searches = 0;
  let bad = 0;
  const started = performance.now();

  if (jobs === 1 || tasks.length <= 1) {
    if (!table) engine.setHash(1);
    let curSet = 0;
    for (const task of tasks) {
      while (curSet < task.setIndex) {
        console.log(`${sets[curSet][0]}: ${sets[curSet][1].length} positions done`);
        curSet++;
      }
      const res = checkPosition(engine, task.pos, task.randoms, maxDepth, table, all);
      searches += res.searches;
      for (const msg of res.mismatches) {
        bad++;
        console.log(msg);
        if (!all) process.exit(1);
      }
    }
    while (curSet < sets.length) {
      console.log(`${sets[curSet][0]}: ${sets[curSet][1].length} positions done`);
      curSet++;
    }
  } else {
    const workerCount = Math.min(jobs, tasks.length);
    const remaining = sets.map(([, p]) => p.length);
    const mismatchesByTask = new Map<number, string[]>();
    let nextTask = 0;
    let doneCount = 0;
    let nextPrintSet = 0;
    let stopped = false;

    const init: WorkerInit = { module, flags: flagPairs, maxDepth, table, all };
    const workerUrl = new URL(import.meta.url);

    await new Promise<void>((resolve, reject) => {
      const workers: Worker[] = [];
      const stopAll = () => {
        for (const w of workers) void w.terminate();
      };
      const dispatch = (w: Worker) => {
        if (stopped || nextTask >= tasks.length) {
          w.postMessage(null);
          return;
        }
        w.postMessage(tasks[nextTask++]);
      };
      for (let i = 0; i < workerCount; i++) {
        const w = new Worker(workerUrl, { workerData: init });
        workers.push(w);
        w.on("error", (err) => {
          if (stopped) return;
          stopped = true;
          stopAll();
          reject(err);
        });
        w.on("message", (msg: "ready" | TaskResult) => {
          if (stopped) return;
          if (msg === "ready") {
            dispatch(w);
            return;
          }
          searches += msg.searches;
          doneCount++;
          remaining[msg.setIndex]--;
          if (msg.mismatches.length > 0) {
            if (!all) {
              stopped = true;
              console.log(msg.mismatches[0]);
              stopAll();
              process.exit(1);
            }
            mismatchesByTask.set(msg.index, msg.mismatches);
          }
          while (nextPrintSet < sets.length && remaining[nextPrintSet] === 0) {
            console.log(`${sets[nextPrintSet][0]}: ${sets[nextPrintSet][1].length} positions done`);
            nextPrintSet++;
          }
          if (doneCount === tasks.length) {
            stopAll();
            resolve();
            return;
          }
          dispatch(w);
        });
      }
    });

    for (let i = 0; i < tasks.length; i++) {
      for (const msg of mismatchesByTask.get(i) ?? []) {
        bad++;
        console.log(msg);
      }
    }
  }

  const seconds = ((performance.now() - started) / 1000).toFixed(0);
  if (bad) {
    console.log(`${bad} mismatch(es) in ${searches} searches`);
    process.exit(1);
  }
  const totalPositions = sets.reduce((n, [, p]) => n + p.length, 0);
  const enabled = on.size ? ` (${[...on].join(", ")} on)` : "";
  console.log(
    `window gate: ${searches} searches over ${totalPositions} positions at depths 1 to ${maxDepth},` +
      ` ${flags.length} flags off${enabled}, table ${table ? "on" : "off"},` +
      ` all in Fishburn's relation (${seconds} s)`,
  );
}

if (!isMainThread) await runWorker();
else await runMain();
