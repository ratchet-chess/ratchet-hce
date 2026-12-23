/**
 * UCI front end. Reads commands from stdin and forwards engine work to the search
 * worker, so isready and stop are answered while a search runs.
 *
 *   bun host/uci/main.ts --build <name> [--nodestime N] [--tunables <path>]   (or node, deno run -A)
 *
 * --build names the build to play: build/<name>.wasm, from engines/<name>/,
 * or a path to a .wasm file, such as a Texel tuning build.
 *
 * --tunables <path> names a tuning build's options file, tunables.json beside its
 * wasm (tools/texel/write.ts): each element becomes a spin option, which sets it
 * through the build's tuneSet.
 *
 * `eval` (not UCI; Stockfish has one) prints `eval cp <n>`: the engine's static
 * eval of the current position for the side to move, as the host reports it.
 *
 * TimeRecord is offered only by a build that keeps a record of its time use, the Ratchet engine. When it is on, each
 * search prints `info string pgncomment tm rule= el= soft= hard= score= node= veto= bs= cap=`: the rule that ended the
 * search, the clock's milliseconds it took, the two limits, the soft limit's score and node factors, the veto count,
 * the raw best-move node share, and the startClock cap hit (engines/ratchet/time.ts timeTrace). fastchess's `-pgnout
 * match_line=` copies the line into the move's comment.
 *
 * SearchRecord is offered only by a host build that exports searchTrace. When it is on, each search prints one
 * `info string pgncomment sr ...` line with host-side iteration metrics (ebf, cut, hf, bmc, bmd, sj, sd, pvl) and
 * zero-hot-path end-of-search engine scalars (se, co, qm, qs, cm, cs, alo, ahi, top2).
 *
 * --nodestime N times the engine in nodes, N per millisecond of its own clock
 * (worker.ts). It is for test matches, so it is a launcher argument, not a UCI
 * option.
 */
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Worker } from "node:worker_threads";
import { START_FEN } from "../wasm.ts";
import type { GoLimits } from "./limits.ts";
import type { WorkerCommand } from "./worker.ts";

const args = process.argv.slice(2);
const build = args.includes("--build") ? args[args.indexOf("--build") + 1] : "";
if (!build) throw new Error("--build needs a build name");
const nodesTime = args.includes("--nodestime") ? Number(args[args.indexOf("--nodestime") + 1]) : 0;
if (!(nodesTime >= 0)) throw new Error("--nodestime needs nodes per millisecond");
const stop = new Int32Array(new SharedArrayBuffer(4));
const worker = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { stop, nodesTime, build } });
let markReady: () => void;
/** the `id name` the worker sends before it is ready: the Ratchet engine's carries its version */
let idName = "RatchetHCE";
/** whether the worker's build keeps a record of its time use, which it says before it is ready */
let timeRecord = false;
/** whether the worker's build exports end-of-search telemetry, which it says before it is ready */
let searchRecord = false;
const ready = new Promise<void>((r) => (markReady = r));
/** the table's MB until a setoption sets it, as the WASI build's (engines/ratchet/wasi.ts hashMb) */
const HASH_MB = 128;

worker.on("message", (line: string) => {
  if (line === "ready") markReady();
  else if (line.startsWith("name ")) idName = line.slice(5);
  else if (line === "timerecord") timeRecord = true;
  else if (line === "searchrecord") searchRecord = true;
  else process.stdout.write(line + "\n");
});
worker.on("error", (e: Error) => {
  process.stderr.write(`worker error: ${e.stack ?? e}\n`);
  process.exit(1);
});

const send = (c: WorkerCommand) => worker.postMessage(c);
send({ cmd: "hash", mb: HASH_MB });

/** the elements a tuning build exposes as UCI options, from --tunables; any other build offers none */
interface Tunable {
  name: string;
  id: number;
  value: number;
  min: number;
  max: number;
}
const tuneFile = args.includes("--tunables") ? args[args.indexOf("--tunables") + 1] : "";
if (tuneFile && !existsSync(tuneFile)) throw new Error(`no tunables file ${tuneFile}`);
const tunables = (tuneFile ? JSON.parse(readFileSync(tuneFile, "utf8")) : []) as Tunable[];
const out = (s: string) => process.stdout.write(s + "\n");

function parsePosition(tokens: string[]): WorkerCommand {
  const mi = tokens.indexOf("moves");
  const moves = mi >= 0 ? tokens.slice(mi + 1) : [];
  const head = mi >= 0 ? tokens.slice(0, mi) : tokens;
  const fen = head[0] === "fen" ? head.slice(1).join(" ") : START_FEN;
  return { cmd: "position", fen, moves };
}

const GO_KEYWORDS = new Set([
  "wtime",
  "btime",
  "winc",
  "binc",
  "movestogo",
  "movetime",
  "depth",
  "nodes",
  "infinite",
  "ponder",
  "mate",
  "searchmoves",
]);

function parseGo(tokens: string[]): GoLimits {
  const l: GoLimits = {};
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const v = Number(tokens[i + 1]);
    switch (t) {
      case "wtime":
      case "btime":
      case "winc":
      case "binc":
      case "movestogo":
      case "movetime":
      case "depth":
      case "nodes":
        l[t] = v;
        i++;
        break;
      case "infinite":
        l.infinite = true;
        break;
      case "searchmoves": {
        const moves: string[] = [];
        while (i + 1 < tokens.length && !GO_KEYWORDS.has(tokens[i + 1])) moves.push(tokens[++i]);
        l.searchmoves = moves;
        break;
      }
    }
  }
  return l;
}

function quit(): never {
  Atomics.store(stop, 0, 1);
  Atomics.notify(stop, 0);
  void worker.terminate();
  process.exit(0);
}

const rl = createInterface({ input: process.stdin });
rl.on("close", quit);
for await (const raw of rl) {
  const tokens = raw.trim().split(/\s+/);
  switch (tokens[0]) {
    case "uci":
      await ready;
      out(`id name ${idName}`);
      out("id author the Ratchet contributors");
      out(`option name Hash type spin default ${HASH_MB} min 1 max 1024`);
      out("option name Threads type spin default 1 min 1 max 1");
      out("option name MultiPV type spin default 1 min 1 max 256");
      if (timeRecord) out("option name TimeRecord type check default false");
      if (searchRecord) out("option name SearchRecord type check default false");
      for (const t of tunables) out(`option name ${t.name} type spin default ${t.value} min ${t.min} max ${t.max}`);
      out("uciok");
      break;
    case "isready":
      await ready;
      out("readyok");
      break;
    case "ucinewgame":
      send({ cmd: "newgame" });
      break;
    case "setoption": {
      const nameStart = tokens.indexOf("name");
      if (nameStart < 0) break;
      const valueIndex = tokens.indexOf("value", nameStart + 1);
      const name = tokens
        .slice(nameStart + 1, valueIndex >= 0 ? valueIndex : tokens.length)
        .join(" ")
        .toLowerCase();
      const value = valueIndex >= 0 ? tokens[valueIndex + 1] : undefined;
      if (value === undefined) break;
      const num = Number(value);
      if (name === "hash" && !Number.isNaN(num)) send({ cmd: "hash", mb: num });
      if (name === "multipv" && !Number.isNaN(num)) send({ cmd: "multipv", n: num });
      if (name === "timerecord" && timeRecord) send({ cmd: "timerecord", on: value === "true" });
      if (name === "searchrecord" && searchRecord) send({ cmd: "searchrecord", on: value === "true" });
      const t = tunables.find((x) => x.name.toLowerCase() === name);
      if (t && !Number.isNaN(num)) send({ cmd: "tune", id: t.id, value: num });
      break;
    }
    case "position":
      send(parsePosition(tokens.slice(1)));
      break;
    case "go":
      Atomics.store(stop, 0, 0);
      send({ cmd: "go", limits: parseGo(tokens.slice(1)) });
      break;
    case "eval": {
      const rest = tokens.slice(1);
      const hasSub = rest.some((t) => t === "detail" || t === "json" || t === "quiet");
      if (!hasSub) send({ cmd: "eval" });
      else send({ cmd: "eval", json: rest.includes("json"), quiet: rest.includes("quiet"), detail: true });
      break;
    }
    case "stop":
      Atomics.store(stop, 0, 1);
      Atomics.notify(stop, 0);
      break;
    case "quit":
      quit();
  }
}
