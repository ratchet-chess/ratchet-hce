/**
 * Host wrapper around a WASM build: build/core.wasm (core/, `bun run
 * build:wasm`) or the Ratchet engine's build/ratchet.wasm, which re-exports the core
 * beside its search. Loading, position setup and UCI move strings.
 */
import { parseFen } from "./fen.ts";

interface Exports {
  /** the engine's init, which also sets up the core */
  init?(): void;
  initCore(): void;
  clear(): void;
  put(s: number, p: number): void;
  setState(side: number, castling: number, ep: number, halfmove: number, fullmove: number): void;
  playMove(m: number): void;
  legalMoves(): number;
  rootMove(i: number): number;
  perft(depth: number, bulk: number): number;
  checkedWalk(depth: number): number;
  /** build/core.wasm only: the neutral resolver and the position read back */
  resolveQuiet?(): number;
  pieceAt?(s: number): number;
  sideToMove?(): number;
  castlingRights?(): number;
  epSquare?(): number;
  halfmoveClock?(): number;
  inCheckNow?(): number;
}

/**
 * A position as the core holds it: a piece code per square, the side to move,
 * castling rights, en passant square (64 for none), and halfmove clock.
 */
export interface CorePosition {
  board: Uint8Array;
  side: number;
  castling: number;
  ep: number;
  halfmove: number;
}

/** The exports the Ratchet engine adds to the core's; build/core.wasm has none of them. */
interface Search {
  go(depth: number): number;
  setHash(mb: number): void;
  setMultiPv?(n: number): void;
  beginSearchMoves?(): void;
  clearSearchMoves?(): void;
  addSearchMove?(m: number): void;
  newGame(): void;
  pvLength(): number;
  pvMove(i: number): number;
  pvLine?(): number;
  nodesSearched(): number;
  searchScore(): number;
  searchDepth(): number;
  evaluate(): number;
  explain?(mode: number): number;
  explainPtr?(): number;
  /** present only in a tuning build */
  tuneSet?(id: number, value: number): void;
  /** the Ratchet engine's version, major << 16 | minor << 8 | patch */
  version?(): number;
  /** the Ratchet engine's static eval in its own unit, finer than the centipawn */
  evaluateUnits?(): number;
  /** the Ratchet engine's units per centipawn */
  unitsPerCp?(): number;
  /** one field of the Ratchet engine's record of its last timed search */
  timeTrace?(field: number): number;
  /** one field of the Ratchet engine's end-of-search root/EMA telemetry record */
  searchTrace?(field: number): number;
  /** the Ratchet engine's table fill by this search, in permille */
  hashfull?(): number;
  /** the Ratchet engine's incremental-eval mismatches, walking the tree to a depth */
  evalWalk?(depth: number): number;
  /**
   * The Ratchet engine's windowed search for the window gate: one search to a depth
   * with (alpha, beta), fresh, with or without its table.
   */
  goWindow?(alpha: number, beta: number, depth: number, table: number): number;
  /** the Ratchet engine's eval bench: a set of positions, and passes of its eval over them in wasm */
  evalBenchInit?(n: number): void;
  evalBenchAdd?(): void;
  evalBenchRun?(reps: number, withEval: number): number;
}

/**
 * The stats build's readers (engines/ratchet/stats.ts over core/stat.ts): the gated hooks' counters by slot, and
 * their log of 12-word records, whose kinds the mask selects. Every other build lacks them.
 */
export interface Stats {
  statSlots(): number;
  /** zeroes every slot */
  statClear(): void;
  statCount(slot: number): number;
  statHits(slot: number): number;
  statSum(slot: number): number;
  /** the least value, 0 when the slot has none */
  statLeast(slot: number): number;
  /** the greatest value, 0 when the slot has none */
  statMost(slot: number): number;
  /** scratch word `i`: a value a hook left for the runner, such as the last eval's parts */
  statScratch(i: number): number;
  /** the kinds to log: bit k of `hi:lo` asks for kind k */
  logMask(lo: number, hi: number): void;
  /** empties the log; the first call sizes its buffer, in words */
  logReset(words: number): void;
  logLen(): number;
  /** the records the log had no room for since its reset */
  logDropped(): number;
  /** the log's words since its reset: a view of the build's memory, valid until the next search */
  log(): Int32Array;
}

/**
 * The shadow-probe build's controls (engines/ratchet/shadow.ts): read-only counterfactual sampling and the
 * out-of-tree Regime-2 verifier (verifyNode). Every other build lacks them.
 */
export interface Shadow {
  /** configures shadow sampling: rateMask (-1 off, 0 every, 2^k-1 = 1/2^k), maxNodes, siteMask, deepRateMask */
  shadowConfig(rateMask: number, maxNodes: number, siteMask: number, deepRateMask: number): void;
  /** cumulative shadow nodes spent since the last shadowConfig call */
  shadowTotalNodes(): number;
  /** low 32 bits of the current board's Zobrist hash */
  boardHashLo(): number;
  /** high 32 bits of the current board's Zobrist hash */
  boardHashHi(): number;
  /** whether the last verifyNode call hit its maxNodes cap */
  verifyCapped(): boolean;
  /** Regime-2 out-of-tree verifier skipping root pre-loop pruning */
  verifyNode(
    alpha: number,
    beta: number,
    depth: number,
    cutNode: boolean,
    warmupDepth: number,
    maxNodes: number,
  ): number;
}

/**
 * A game's search, timed by the engine from the host's limits and clock; build/core.wasm
 * has none. A limit not given is -1.
 */
interface Clocked {
  goClock(timeMs: number, incMs: number, movesToGo: number, moveTimeMs: number, depth: number): number;
  /** the node limit of the next goClock, which clears it */
  setNodeLimit?(nodes: number): void;
}

/** Called by the search to check for input; non-zero means input is waiting, so the search stops. */
export type Poll = () => number;

/**
 * The Ratchet engine's record of one timed search. `veto` counts iterations that ran
 * on past the soft limit because the best move had just changed.
 */
export interface TimeTrace {
  rule: "none" | "soft" | "hard-between" | "hard-inside" | "host" | "nodes";
  elapsed: number;
  soft: number;
  hard: number;
  score: number;
  node: number;
  veto: number;
  bestShare: number | null;
  cap: "none" | "one" | "share" | "hard";
}

/** End-of-search zero-hot-path telemetry read from engines/ratchet/search.ts searchTrace. */
export interface SearchTrace {
  staticEval: number | null;
  corr: number | null;
  quietMean: number;
  quietScale: number;
  capMean: number;
  capScale: number;
  aspLo: number;
  aspHi: number;
  top2Share: number;
}

/** Called after each iteration whose line is kept, finished or cut, with its score and nodes so far; a report only. */
export type OnIteration = (depth: number, score: number, nodes: number) => number;

/** The clock a timed search reads, in milliseconds; `nodes` is its count in this search. */
export type Clock = (nodes: number) => number;

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export const MATE = 32000;

const FILES = "abcdefgh";
const PROMO = " pnbrqk";

export function moveToUci(m: number): string {
  const from = m & 63;
  const to = (m >>> 6) & 63;
  const promo = (m >>> 12) & 7;
  return FILES[from & 7] + ((from >> 3) + 1) + FILES[to & 7] + ((to >> 3) + 1) + (promo ? PROMO[promo] : "");
}

export class Engine {
  poll: Poll = () => 0;
  onIteration: OnIteration = () => 0;
  clock: Clock = () => performance.now();
  private wasm: Exports & Partial<Search> & Partial<Clocked>;
  private memory?: WebAssembly.Memory;

  private constructor(wasm: Exports & Partial<Search> & Partial<Clocked>, memory?: WebAssembly.Memory) {
    this.wasm = wasm;
    this.memory = memory;
  }

  /** the stats build's readers; throws for any other build */
  get stats(): Stats {
    type Exported = Omit<Stats, "log"> & { logPtr(): number };
    const w = this.wasm as unknown as Partial<Exported>;
    if (!w.statCount || !w.logPtr || !this.memory) throw new Error("this build has no stats: load ratchet-stats");
    const memory = this.memory;
    const s = w as Exported;
    return { ...s, log: () => new Int32Array(memory.buffer, s.logPtr() >>> 0, s.logLen()) };
  }

  /** whether this build exports the shadow-probe controls */
  get hasShadow(): boolean {
    const w = this.wasm as unknown as { shadowConfig?: unknown; verifyNode?: unknown };
    return typeof w.shadowConfig === "function" && typeof w.verifyNode === "function";
  }

  /** the shadow-probe build's controls; throws for any other build */
  get shadow(): Shadow {
    type RawShadow = {
      shadowConfig(rateMask: number, maxNodes: number, siteMask: number, deepRateMask: number): void;
      shadowTotalNodes(): number;
      boardHashLo(): number;
      boardHashHi(): number;
      verifyCapped(): number;
      verifyNode(
        alpha: number,
        beta: number,
        depth: number,
        cutNode: number,
        warmupDepth: number,
        maxNodes: number,
      ): number;
    };
    const w = this.wasm as unknown as Partial<RawShadow>;
    if (!w.shadowConfig || !w.verifyNode) throw new Error("this build has no shadow probe: load ratchet-shadow");
    const sh = w as RawShadow;
    return {
      shadowConfig: (rateMask, maxNodes, siteMask, deepRateMask) =>
        sh.shadowConfig(rateMask, maxNodes, siteMask, deepRateMask),
      shadowTotalNodes: () => sh.shadowTotalNodes(),
      boardHashLo: () => sh.boardHashLo(),
      boardHashHi: () => sh.boardHashHi(),
      verifyCapped: () => sh.verifyCapped() !== 0,
      verifyNode: (alpha, beta, depth, cutNode, warmupDepth, maxNodes) =>
        sh.verifyNode(alpha, beta, depth, cutNode ? 1 : 0, warmupDepth, maxNodes),
    };
  }

  /** the search exports, which build/core.wasm lacks */
  private get search(): Search {
    if (!this.wasm.go) throw new Error("this build has no search: load the engine, not the core");
    return this.wasm as Search;
  }

  /**
   * Loads build/<name>.wasm: "core", or an engine's directory name under
   * engines/; or a path ending in .wasm, such as a tuning build.
   */
  static async load(name: string): Promise<Engine> {
    // imported here, so that a browser bundle, which loads through fromBytes, needs no node:fs
    const { readFileSync } = await import("node:fs");
    return Engine.fromBytes(
      readFileSync(name.endsWith(".wasm") ? name : new URL(`../build/${name}.wasm`, import.meta.url)),
      name,
    );
  }

  /** instantiates a WASM build from its bytes; `name` labels its aborts */
  static async fromBytes(bytes: BufferSource, name: string): Promise<Engine> {
    return Engine.instantiate(bytes, name);
  }

  /** instantiates a precompiled WASM module; `name` labels its aborts */
  static async fromModule(module: WebAssembly.Module, name: string): Promise<Engine> {
    return Engine.instantiate(module, name);
  }

  private static async instantiate(source: BufferSource | WebAssembly.Module, name: string): Promise<Engine> {
    const state: { engine?: Engine; memory?: WebAssembly.Memory } = {};
    // an AssemblyScript string: UTF-16 at `ptr`, its byte length in the word before it
    const text = (ptr: number) => {
      if (!ptr || !state.memory) return "";
      const byteLen = new DataView(state.memory.buffer).getUint32(ptr - 4, true);
      return String.fromCharCode(...new Uint16Array(state.memory.buffer, ptr, byteLen >>> 1));
    };
    const imports: WebAssembly.Imports = {
      env: {
        abort(msg: number, _file: number, line: number, col: number) {
          const why = text(msg);
          throw new Error(`${name}.wasm abort${why ? `: ${why}` : ""} at ${line}:${col}`);
        },
        poll: () => state.engine!.poll(),
        onIteration: (depth: number, score: number, nodes: number) => state.engine!.onIteration(depth, score, nodes),
        clock: (nodes: number) => state.engine!.clock(nodes),
      },
    };
    const instance =
      source instanceof WebAssembly.Module
        ? await WebAssembly.instantiate(source, imports)
        : (await WebAssembly.instantiate(source, imports)).instance;
    state.memory = instance.exports.memory as WebAssembly.Memory | undefined;
    state.engine = new Engine(
      instance.exports as unknown as Exports & Partial<Search> & Partial<Clocked>,
      state.memory,
    );
    if (state.engine.wasm.init) state.engine.wasm.init();
    else state.engine.wasm.initCore();
    state.engine.setPosition(START_FEN, []);
    return state.engine;
  }

  /** loads `fen` and plays the UCI `moves`; throws on an illegal move */
  setPosition(fen: string, moves: string[]): void {
    const f = parseFen(fen);
    const w = this.wasm;
    w.clear();
    for (let s = 0; s < 64; s++) if (f.board[s]) w.put(s, f.board[s]);
    w.setState(f.side, f.castling, f.ep, f.halfmove, f.fullmove);
    for (const uci of moves) {
      const m = this.legalMoves().find((x) => moveToUci(x) === uci);
      if (m === undefined) throw new Error(`illegal move ${uci}`);
      w.playMove(m);
    }
  }

  /**
   * Loads a position from its fields, as setPosition does from a FEN: a piece
   * code per square, en passant -1 for none.
   */
  setBoard(board: Uint8Array, side: number, castling: number, ep: number, halfmove: number, fullmove: number): void {
    const w = this.wasm;
    w.clear();
    for (let s = 0; s < 64; s++) if (board[s]) w.put(s, board[s]);
    w.setState(side, castling, ep, halfmove, fullmove);
  }

  /** applies a legal encoded move to the position and makes the result the new root */
  playMove(m: number): void {
    this.wasm.playMove(m);
  }

  legalMoves(): number[] {
    const n = this.wasm.legalMoves();
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(this.wasm.rootMove(i));
    return out;
  }

  /** best move from iterations up to `maxDepth` plies, or 0 if the position has no legal move */
  go(maxDepth: number): number {
    return this.search.go(maxDepth);
  }

  /** whether the build times itself: goClock, not go */
  get clocked(): boolean {
    return this.wasm.goClock !== undefined;
  }

  /**
   * One move of a game, timed by the engine from `limits` and `clock`: the side
   * to move's time and increment, moves to go, a fixed time, or a depth.
   */
  goClock(limits: {
    timeMs?: number;
    incMs?: number;
    movesToGo?: number;
    moveTimeMs?: number;
    depth?: number;
  }): number {
    if (!this.wasm.goClock) throw new Error("this build does not time itself");
    return this.wasm.goClock(
      limits.timeMs ?? -1,
      limits.incMs ?? -1,
      limits.movesToGo ?? -1,
      limits.moveTimeMs ?? -1,
      limits.depth ?? -1,
    );
  }

  /** whether the build takes a node limit */
  get nodeLimited(): boolean {
    return this.wasm.setNodeLimit !== undefined;
  }

  /** the node limit of the next goClock search, from a `go nodes` */
  setNodeLimit(nodes: number): void {
    if (!this.wasm.setNodeLimit) throw new Error("this build takes no node limit");
    this.wasm.setNodeLimit(nodes);
  }

  /** sizes the transposition table in megabytes */
  setHash(mb: number): void {
    this.search.setHash(mb);
  }

  /** sets the number of principal variations to search and report (UCI MultiPV, 1..256) */
  setMultiPv(n: number): void {
    this.search.setMultiPv?.(n);
  }

  /** restricts the next search to `moves` (UCI move strings); empty list rejects all moves when active */
  setSearchMoves(moves: string[]): void {
    const s = this.search;
    if (!s.beginSearchMoves || !s.addSearchMove) return;
    s.beginSearchMoves();
    const legal = this.legalMoves();
    for (const uci of moves) {
      const m = legal.find((x) => moveToUci(x) === uci);
      if (m !== undefined) s.addSearchMove(m);
    }
  }

  /** clears any active `searchmoves` filter */
  clearSearchMoves(): void {
    this.search.clearSearchMoves?.();
  }

  /** 1-based MultiPV line index currently exposed by pv() */
  pvLine(): number {
    return this.search.pvLine?.() ?? 1;
  }

  /** empties every table a search fills */
  newGame(): void {
    this.search.newGame();
  }

  pv(): number[] {
    const out: number[] = [];
    const w = this.search;
    for (let i = 0, n = w.pvLength(); i < n; i++) out.push(w.pvMove(i));
    return out;
  }

  nodes(): number {
    return this.search.nodesSearched();
  }

  /** the score of the last search's move, for the side to move */
  score(): number {
    return this.search.searchScore();
  }

  /**
   * The Ratchet engine's record of its last timed search, or undefined for a build without one: which rule ended it,
   * the time it took against its two limits, and the soft limit's factors. engines/ratchet/time.ts timeTrace names
   * them.
   */
  timeTrace(): TimeTrace | undefined {
    const s = this.search;
    if (!s.timeTrace) return undefined;
    const t = (f: number) => s.timeTrace!(f);
    const rule = (["none", "soft", "hard-between", "hard-inside", "host", "nodes"] as const)[t(0)] ?? "none";
    const bs = t(7);
    const cap = (["none", "one", "share", "hard"] as const)[t(8)] ?? "none";
    return {
      rule,
      elapsed: t(1),
      soft: t(2),
      hard: t(3),
      score: t(4),
      node: t(5),
      veto: t(6),
      bestShare: bs < 0 ? null : bs,
      cap,
    };
  }

  /**
   * End-of-search root/EMA telemetry from engines/ratchet/search.ts searchTrace, or undefined for a build
   * without it. Never alters search behavior and is read only when UCI SearchRecord is enabled.
   */
  searchTrace(): SearchTrace | undefined {
    const s = this.search;
    if (!s.searchTrace) return undefined;
    const t = (f: number) => s.searchTrace!(f);
    const se = t(0);
    const co = t(1);
    return {
      staticEval: se <= -32767 ? null : se,
      corr: co <= -32767 ? null : co,
      quietMean: t(2),
      quietScale: t(3),
      capMean: t(4),
      capScale: t(5),
      aspLo: t(6),
      aspHi: t(7),
      top2Share: t(8),
    };
  }

  /** the table's fill by the current search, in permille, or undefined for a build that does not report it */
  hashfull(): number | undefined {
    return this.search.hashfull?.();
  }

  /** the deepest iteration the last search finished */
  depth(): number {
    return this.search.searchDepth();
  }

  evaluate(): number {
    return this.search.evaluate();
  }

  /** formatted HCE breakdown (`detail` or `json`, static or quiet leaf); undefined for builds without explain */
  explain(opts?: { json?: boolean; quiet?: boolean }): string {
    const s = this.search;
    if (!s.explain || !s.explainPtr || !this.memory) throw new Error("this build has no explain");
    const mode = (opts?.json ? 1 : 0) | (opts?.quiet ? 2 : 0);
    const len = s.explain(mode);
    return new TextDecoder().decode(new Uint8Array(this.memory.buffer, s.explainPtr() >>> 0, len));
  }

  /** the static eval in the engine's own unit; the Ratchet engine only */
  evaluateUnits(): number {
    if (!this.search.evaluateUnits) throw new Error("this build has no eval in its own unit");
    return this.search.evaluateUnits();
  }

  /** the static eval in centipawns, with the fraction an engine with a finer unit keeps */
  evaluateCp(): number {
    const w = this.search;
    return w.evaluateUnits && w.unitsPerCp ? w.evaluateUnits() / w.unitsPerCp() : w.evaluate();
  }

  /** the engine's internal eval units per centipawn (1 for 1-cp engines, 4 for quarter-cp engines) */
  unitsPerCp(): number {
    return this.search.unitsPerCp?.() ?? 1;
  }

  /** incremental-eval mismatches found walking the current position's tree to `depth`; the Ratchet engine only */
  evalWalk(depth: number): number {
    if (!this.search.evalWalk) throw new Error("this build keeps no incremental eval to walk");
    return this.search.evalWalk(depth);
  }

  /**
   * One fresh search of the Ratchet engine to `depth` with the window (alpha, beta),
   * with or without its table; returns the fail-soft score in its own unit.
   */
  goWindow(alpha: number, beta: number, depth: number, table: boolean): number {
    if (!this.search.goWindow) throw new Error("this build has no windowed search");
    return this.search.goWindow(alpha, beta, depth, table ? 1 : 0);
  }

  /** fills the eval bench's set from `fens`; the Ratchet engine only */
  evalBenchSet(fens: string[]): void {
    if (!this.search.evalBenchInit || !this.search.evalBenchAdd) throw new Error("this build has no eval bench");
    this.search.evalBenchInit(fens.length);
    for (const fen of fens) {
      this.setPosition(fen, []);
      this.search.evalBenchAdd();
    }
  }

  /**
   * `reps` passes over the eval bench's set, with the eval or only restoring each
   * position; returns their checksum. Set a position before searching again.
   */
  evalBenchRun(reps: number, withEval: boolean): number {
    if (!this.search.evalBenchRun) throw new Error("this build has no eval bench");
    return this.search.evalBenchRun(reps, withEval ? 1 : 0);
  }

  /** the Ratchet engine's version as "major.minor.patch"; undefined for a build without one */
  get version(): string | undefined {
    const v = this.wasm.version?.();
    return v === undefined ? undefined : `${v >> 16}.${(v >> 8) & 255}.${v & 255}`;
  }

  /** sets tuning-build constant `id` to `value`; a build that is not a tuning build has none */
  tune(id: number, value: number): void {
    this.search.tuneSet?.(id, value);
  }

  /** the core's position, read back; build/core.wasm only */
  corePosition(): CorePosition {
    const w = this.wasm;
    if (!w.pieceAt) throw new Error("this build cannot read its position back: load the core");
    const board = new Uint8Array(64);
    for (let s = 0; s < 64; s++) board[s] = w.pieceAt(s);
    return {
      board,
      side: w.sideToMove!(),
      castling: w.castlingRights!(),
      ep: w.epSquare!(),
      halfmove: w.halfmoveClock!(),
    };
  }

  /** whether the side to move is in check; build/core.wasm only */
  inCheck(): boolean {
    if (!this.wasm.inCheckNow) throw new Error("this build has no check test: load the core");
    return this.wasm.inCheckNow() !== 0;
  }

  /**
   * Plays the neutral resolver's capture line (core/resolve.ts) on the position;
   * returns its length; build/core.wasm only.
   */
  resolveQuiet(): number {
    if (!this.wasm.resolveQuiet) throw new Error("this build has no resolver: load the core");
    return this.wasm.resolveQuiet();
  }

  /** incremental-state mismatches found walking the current position's tree to `depth` */
  checkedWalk(depth: number): number {
    return this.wasm.checkedWalk(depth);
  }

  perft(fen: string, depth: number, bulk: boolean): number {
    this.setPosition(fen, []);
    return this.wasm.perft(depth, bulk ? 1 : 0);
  }
}
