/**
 * The Ratchet engine's WASI build: the engine with its UCI front end inside, a
 * WASI preview-1 command module that speaks UCI on stdin and stdout. index.ts is
 * the wasm the host and the tools load, through its exports; this file uses the
 * same functions, so both search alike and have one node signature.
 *
 * tools/build.sh compiles it with `--use WASI=1 --exportStart _start`, so the
 * module's start, this file's top level, runs when a WASI host calls `_start`.
 */
import { UciEngine, uciMain } from "../../core/uci";
import {
  addSearchMove,
  beginSearchMoves,
  clear,
  evaluate,
  explain,
  explainPtr,
  go,
  goClock,
  hashfull,
  initNoTable,
  legalMoves,
  newGame,
  nodesSearched,
  playMove,
  put,
  pvLength,
  pvLine,
  pvMove,
  rootMove,
  setHash,
  setMultiPv,
  setNodeLimit,
  setState,
  timeTrace,
  version,
} from "./index";

// Allocate UciEngine before any TT allocation so the transposition table stays at the top of the stub heap
// and setHash() can reclaim it without leaking an initial 16 MB block.
initNoTable();
const e = new UciEngine();
e.name = "RatchetHCE";
e.version = version();
e.benchDepth = 12;
/** the browser target's table: no knodes/s cost against 16 MB, and fewer nodes to a depth (results/browser.md) */
e.hashMb = 128;
e.clear = clear;
e.put = put;
e.setState = setState;
e.playMove = playMove;
e.legalMoves = legalMoves;
e.rootMove = rootMove;
e.go = go;
e.goClock = goClock;
e.setNodeLimit = setNodeLimit;
e.setHash = setHash;
e.setMultiPv = setMultiPv;
e.beginSearchMoves = beginSearchMoves;
e.addSearchMove = addSearchMove;
e.newGame = newGame;
e.pvLength = pvLength;
e.pvMove = pvMove;
e.pvLine = pvLine;
e.nodes = nodesSearched;
e.hashfull = hashfull;
e.evaluate = evaluate;
e.explain = explain;
e.explainPtr = explainPtr;
e.timeTrace = timeTrace;
uciMain(e);
