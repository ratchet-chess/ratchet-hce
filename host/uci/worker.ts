/**
 * Search worker: owns the WASM engine and runs commands that the UCI thread posts,
 * one at a time. A search blocks this thread, so stop requests arrive through the
 * shared stop flag rather than as messages.
 */
import { parentPort, workerData } from "node:worker_threads";
import { parseFen } from "../fen.ts";
import { Engine, MATE, START_FEN, moveToUci } from "../wasm.ts";
import type { GoLimits } from "./limits.ts";

export type WorkerCommand =
  | { cmd: "position"; fen: string; moves: string[] }
  | { cmd: "go"; limits: GoLimits }
  | { cmd: "newgame" }
  | { cmd: "hash"; mb: number }
  | { cmd: "multipv"; n: number }
  | { cmd: "tune"; id: number; value: number }
  | { cmd: "eval"; detail?: boolean; json?: boolean; quiet?: boolean }
  | { cmd: "timerecord"; on: boolean };

interface WorkerInit {
  stop: Int32Array;
  /** build/<name>.wasm's name, or a .wasm path, as --build gives it */
  build: string;
  nodesTime: number;
}

const data = workerData as WorkerInit;
const port = parentPort!;
const stop = data.stop;
const engine = await Engine.load(data.build);
if (!engine.clocked) throw new Error(`${data.build} does not time itself, so it cannot play`);
let sideToMove = 0;
/**
 * The TimeRecord option: each search then prints the engine's record of its time use as one
 * `info string pgncomment tm ...` line, which fastchess copies into the move's PGN comment under
 * -pgnout match_line, as OpenBench's client always asks (Incipit e1fe754 TmLog's form).
 */
let timeRecord = false;

/**
 * Nodes per millisecond of the engine's own clock when the launcher is given
 * --nodestime, 0 otherwise. The engine then times itself in nodes, as Fishtest's
 * nodestime does: a game's first go sets its clock from the GUI's, and each move
 * charges nodes / nodesTime and credits the increment, whatever the wall clock
 * says. Searches stay deterministic in nodes and independent of the machine.
 * If nodesTime exceeds the host's speed, the GUI's real clock runs down faster than
 * this one, so the GUI needs a margin, as ratchet-bench's tools/pool.ts gives it.
 */
const nodesTime = data.nodesTime;

/** the engine's own remaining time under --nodestime, from the game's first go */
let ownMs: number | undefined;

function scoreText(s: number): string {
  if (s > MATE - 256) return `mate ${Math.ceil((MATE - s) / 2)}`;
  if (s < -MATE + 256) return `mate -${Math.ceil((MATE + s) / 2)}`;
  return `cp ${s}`;
}

/** the limits with the side to move's time replaced by the engine's own clock */
function ownClock(limits: GoLimits): GoLimits {
  const key = sideToMove === 0 ? "wtime" : "btime";
  if (limits[key] === undefined) return limits;
  ownMs ??= limits[key];
  return { ...limits, [key]: ownMs };
}

/**
 * A search: the host passes the side to move's limits to the engine, which
 * times itself, and supplies its clock: wall time or, under --nodestime, nodes.
 * The host's stop reaches the engine as waiting input. A clock already run
 * out passes as 0. A build that takes no node limit ignores one and says so.
 * In an infinite search, the move waits for the GUI's stop, as UCI requires.
 */
function go(limits: GoLimits): void {
  if (limits.nodes !== undefined) {
    if (engine.nodeLimited) engine.setNodeLimit(Math.max(0, limits.nodes));
    else port.postMessage("info string this build takes no node limit; this one is ignored");
  }
  if (limits.searchmoves !== undefined) engine.setSearchMoves(limits.searchmoves);
  else engine.clearSearchMoves();
  if (nodesTime) limits = ownClock(limits);
  const given = (ms: number | undefined) => (ms === undefined ? undefined : Math.max(0, ms));
  const t0 = performance.now();
  let lastDepth = 0;
  let lastScore = 0;
  let lastNodes = 0;
  const emitInfo = (depth: number, score: number, nodes: number): void => {
    const line = engine.pvLine();
    if (line === 1) {
      lastDepth = depth;
      lastScore = score;
    }
    lastNodes = nodes;
    const ms = performance.now() - t0;
    const nps = Math.round((nodes * 1000) / Math.max(ms, 1));
    const pv = engine.pv().map(moveToUci).join(" ");
    const full = engine.hashfull();
    const hashfull = full === undefined ? "" : ` hashfull ${full}`;
    port.postMessage(
      `info depth ${depth} multipv ${line} score ${scoreText(score)} nodes ${nodes} nps ${nps}${hashfull}` +
        ` time ${Math.round(ms)} pv ${pv}`,
    );
  };
  engine.clock = nodesTime ? (nodes) => nodes / nodesTime : () => performance.now();
  engine.poll = () => Atomics.load(stop, 0);
  engine.onIteration = (depth, score, nodes) => {
    emitInfo(depth, score, nodes);
    return 0;
  };
  const white = sideToMove === 0;
  const best = engine.goClock({
    timeMs: limits.infinite ? undefined : given(white ? limits.wtime : limits.btime),
    incMs: white ? limits.winc : limits.binc,
    movesToGo: limits.movestogo,
    moveTimeMs: limits.infinite ? undefined : given(limits.movetime),
    depth: limits.depth,
  });
  const totalNodes = engine.nodes();
  // a cut iteration that discarded its partial root line still searched nodes; report exact total nodes on a
  // score-bearing info line so match runners (fastchess lastInfoLine) record true search work
  if (lastDepth > 0 && totalNodes > lastNodes) emitInfo(lastDepth, lastScore, totalNodes);
  if (limits.infinite) Atomics.wait(stop, 0, 0);
  if (nodesTime && ownMs !== undefined) {
    const inc = (sideToMove === 0 ? limits.winc : limits.binc) ?? 0;
    ownMs = Math.max(1, ownMs - totalNodes / nodesTime + inc);
  }
  const t = timeRecord ? engine.timeTrace() : undefined;
  if (t) {
    const f = (x: number, places: number) => (x > 1e15 ? "none" : String(Math.round(x * 10 ** places) / 10 ** places));
    const bs = t.bestShare === null ? "none" : f(t.bestShare, 3);
    port.postMessage(
      `info string pgncomment tm rule=${t.rule} el=${f(t.elapsed, 1)} soft=${f(t.soft, 1)}` +
        ` hard=${f(t.hard, 1)} score=${f(t.score, 3)} node=${f(t.node, 3)} veto=${t.veto} bs=${bs} cap=${t.cap}`,
    );
  }
  port.postMessage(`bestmove ${best ? moveToUci(best) : "0000"}`);
}

port.on("message", (c: WorkerCommand) => {
  switch (c.cmd) {
    case "position":
      engine.setPosition(c.fen, c.moves);
      sideToMove = parseFen(c.fen).side ^ (c.moves.length & 1);
      break;
    case "go":
      go(c.limits);
      break;
    case "newgame":
      engine.newGame();
      ownMs = undefined;
      break;
    case "hash":
      engine.setHash(c.mb);
      break;
    case "multipv":
      engine.setMultiPv(c.n);
      break;
    case "tune":
      engine.tune(c.id, c.value);
      break;
    case "eval":
      if (c.detail) port.postMessage(engine.explain({ json: c.json, quiet: c.quiet }).replace(/\n$/, ""));
      else port.postMessage(`eval cp ${engine.evaluate()}`);
      break;
    case "timerecord":
      timeRecord = c.on;
      break;
  }
});

engine.setPosition(START_FEN, []);
port.postMessage(`name RatchetHCE${engine.version ? ` ${engine.version}` : ""}`);
if (engine.timeTrace() !== undefined) port.postMessage("timerecord");
port.postMessage("ready");
