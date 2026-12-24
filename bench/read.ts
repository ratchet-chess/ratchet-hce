/**
 * A read: the Ratchet engine's stats build over a set of searches, beside its normal build, writing the gated hooks'
 * counters and log. It stops at the first search whose nodes differ between the two builds, because a count from a
 * search the normal build does not make is no read of the engine.
 *
 *   bun bench/read.ts --out <dir> [options]
 *   --mode <m>           cold, kept, lines, or all (default all; lines only with --pgn)
 *   --depth <n>          each search's depth (default 13)
 *   --hash <mb>          the table's size (default 32, the long rung's)
 *   --positions <file>   cold and kept's `name|fen` lines (default bench/positions.txt)
 *   --pgn <file>         lines' games; there is no default, so a read names its games
 *   --games <n>          lines: how many games to read (default 24)
 *   --skip <n>           lines: skip the first n games of --pgn (default 0)
 *   --stride <n>         lines: take every n-th game from --pgn (default 1; 2 skips color-swapped pairs)
 *   --from <ply>         lines: each game's first searched ply (default: its first move not marked {book})
 *   --plies <n|all>      lines: plies searched per game, or `all` to game end (default 16)
 *   --ply-step <n>       lines: search every n-th ply from --from (default 1; 2 searches one side's moves, so the
 *                        tables carry what a game's would)
 *   --per-game           lines: write one binary log per game (`game-00.bin`, ...), for parallel game-ID replay
 *   --workers <n>        worker threads over independent units (default 1; cold/suite/lines units match --workers 1)
 *   --log <kinds>        the record kinds to log, comma-separated numbers (default none: counters only)
 *   --log-words <n>      the log's buffer in words, for one search's records (default 2^25; 2^26 for --ledger >= 1M)
 *   --ledger             stream search-decision records in RAM into `ledger-<mode>.json` (no .bin unless --log set)
 *   --suite <files>      cold and kept's positions from an oracle suite (bench/oracle.ts), comma-separated, in place
 *                        of --positions: each run of the suite is one game, so kept empties the tables once per run
 *   --nodes <n>          each search's node limit, as UCI's `go nodes`, in place of --depth: the tables are emptied
 *                        by newGame where a search starts cold, and the search is goClock's, as the UCI front end's
 *   --wasm <file>        the stats build (default: build/ratchet-stats.wasm, or ratchet-shadow.wasm with shadow opts)
 *   --normal <file>      the normal build (default build/ratchet.wasm)
 *   --shadow-rate <mask> Regime-1 shadow sampling mask (-1 off, 0 every, 2^k-1 = 1/2^k; default -1)
 *   --shadow-deep-rate <mask>  Regime-2 deep-dump sampling mask (default: --shadow-rate)
 *   --shadow-cap <n>     Regime-1 per-shadow node cap (default 2048)
 *   --shadow-sites <mask>  bitmask of SH_* sites to sample (default 0x3ff, all 10 sites)
 *
 * Modes:
 * - cold: each position by go(depth), which empties every table, as the node signature does.
 * - kept: the positions in order as one game: newGame once, then goClock to the depth, so the tables carry over.
 * - lines: each game from --pgn in order: newGame, then goClock to the depth at each of its plies from --from.
 *
 * With --suite, the runner also writes `searches-<mode>.jsonl`: one row per search, with the suite's run and index,
 * the search's nodes and move, and each slot's count and hits that search added. bench/oracle.ts's join pairs those
 * rows with an oracle read of the same build, and checks that each move is the read's.
 *
 * It writes to --out, per mode: `counts-<mode>.json`, each slot that counted, by its base's name in
 * engines/ratchet/stats-slots.ts and its offset, `RFP+5` for reverse futility at depth 5; and with --log
 * `log-<mode>.bin` (or `game-NN.bin` with `--mode lines --per-game`): the log's i32 words, little-endian, in 12-word
 * records. Before each search's records the runner writes K_CLEARED when the tables were emptied, then K_SEARCH (with
 * index, ply, word count and low 31 bits of nodes); bench/log.ts walks the records or searches. `read.json` holds the
 * command, the commit, both builds' totals and per-game stats in lines mode. A dropped record stops the read, since
 * one lost update corrupts every later replay.
 */
import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { Engine, moveToUci } from "../host/wasm.ts";
import * as slots from "../engines/ratchet/stats-slots.ts";
import { parseGames, splitGames } from "../tools/pgn.ts";
import { root } from "./common.ts";
import {
  LEDGER_KINDS,
  LEDGER_VERSION,
  LedgerAccumulator,
  WDL_K,
  loadSearchParams,
  mergeLedgerSlices,
  type SearchParams,
  type UnitLedgerSlice,
} from "./ledger-core.ts";

// ------------------------------------------------------------------ types

/** one search to make: where its position comes from, and whether the tables are emptied before it */
interface Search {
  index: number;
  ply: number;
  fen: string;
  moves: string[];
  cleared: boolean;
  fresh: boolean;
}

/** one independent sequence of searches (tables reset at start, carried within the unit) */
interface Unit {
  unitIndex: number;
  pgnIndex: number;
  from: number;
  source: string;
  subset: string;
  corpusId: string;
  searches: Search[];
  /** path to write this unit's binary log, or "" when logging is off or handled by a shared fd */
  logPath: string;
}

interface SlotTotals {
  count: number;
  hits: number;
  sum: number;
  least: number;
  most: number;
}

interface UnitResult {
  unitIndex: number;
  pgnIndex: number;
  from: number;
  searches: number;
  nodes: number;
  depthSum: number;
  shadowNodes: number;
  logWords: number;
  elapsedSec: number;
  slots: [number, number, number, number, number, number][];
  searchRows: string[];
  ledger?: UnitLedgerSlice;
}

interface WorkerConfig {
  mode: string;
  normalWasm: string;
  statsWasm: string;
  depth: number;
  nodeLimit: number;
  hash: number;
  logWords: number;
  maskLo: number;
  maskHi: number;
  logging: boolean;
  ledger: boolean;
  searchParams: SearchParams | null;
  perGame: boolean;
  suiteMode: boolean;
  shadowActive: boolean;
  shadowRate: number;
  shadowDeepRate: number;
  shadowCap: number;
  shadowSites: number;
}

// ------------------------------------------------------------------ execution

/** the stats build's slot bases, from engines/ratchet/stats-slots.ts's `S_` constants, greatest first */
const bases = Object.entries(slots)
  .filter(([k, v]) => k.startsWith("S_") && typeof v === "number")
  .map(([k, v]) => ({ name: k.slice(2), at: v as number }))
  .sort((a, b) => b.at - a.at);

/** a slot's name: its base's, plus its offset in the base's range, such as a depth (`RFP+5`) */
const slotName = (i: number): string => {
  const b = bases.find((x) => x.at <= i);
  if (!b) return `slot${i}`;
  return i === b.at ? b.name : `${b.name}+${i - b.at}`;
};

function writeMarker(fd: number, kind: number, a = 0, b = 0, c = 0, d = 0): void {
  const m = new Int32Array(12);
  m[0] = kind;
  m[1] = a;
  m[2] = b;
  m[3] = c;
  m[4] = d;
  writeSync(fd, m);
}

/** executes one search on `engine`, returning its node count, best move, and completed root depth */
function runSearch(
  engine: Engine,
  s: Search,
  depth: number,
  nodeLimit: number,
): { nodes: number; move: number; depth: number } {
  if (s.cleared && !s.fresh) engine.newGame();
  engine.setPosition(s.fen, s.moves);
  let move: number;
  if (s.fresh) move = engine.go(depth);
  else if (nodeLimit) {
    engine.setNodeLimit(nodeLimit);
    move = engine.goClock({});
  } else move = engine.goClock({ depth });
  return { nodes: engine.nodes(), move, depth: engine.depth() };
}

/** runs one independent unit on both normal and stats builds, asserting exact per-search node parity */
function executeUnit(
  normal: Engine,
  statsEngine: Engine,
  cfg: WorkerConfig,
  unit: Unit,
  sharedLogFd: number,
): UnitResult {
  const t0 = performance.now();
  const st = statsEngine.stats;
  st.statClear();
  const shBefore = cfg.shadowActive ? statsEngine.shadow.shadowTotalNodes() : 0;
  const slotCount = st.statSlots();
  const seen = cfg.suiteMode ? new Float64Array(slotCount * 2) : null;
  const searchRows: string[] = [];
  const ownFd = cfg.logging && sharedLogFd < 0 && unit.logPath ? openSync(unit.logPath, "w") : -1;
  const logFd = ownFd >= 0 ? ownFd : sharedLogFd;
  const needLogBuf = cfg.logging || cfg.ledger;
  const ledgerAcc = cfg.ledger
    ? new LedgerAccumulator(cfg.searchParams!, unit.unitIndex, unit.pgnIndex, unit.source, unit.subset, unit.corpusId)
    : null;
  let nodes = 0;
  let depthSum = 0;
  let logWords = 0;
  try {
    if (logFd >= 0 && cfg.perGame && unit.searches.length === 0) {
      writeMarker(logFd, slots.K_CLEARED, unit.unitIndex, unit.pgnIndex);
    }
    for (const s of unit.searches) {
      const expect = runSearch(normal, s, cfg.depth, cfg.nodeLimit);
      if (needLogBuf) st.logReset(cfg.logWords);
      const got = runSearch(statsEngine, s, cfg.depth, cfg.nodeLimit);
      if (got.nodes !== expect.nodes) {
        throw new Error(
          `${cfg.mode}: search (${s.index} ply ${s.ply}) has ${got.nodes} nodes, the normal build ${expect.nodes}`,
        );
      }
      nodes += got.nodes;
      depthSum += got.depth;
      if (seen) {
        const counts: Record<string, [number, number]> = {};
        for (let i = 0; i < slotCount; i++) {
          const c = st.statCount(i);
          const h = st.statHits(i);
          if (c !== seen[2 * i]) counts[slotName(i)] = [c - seen[2 * i], h - seen[2 * i + 1]];
          seen[2 * i] = c;
          seen[2 * i + 1] = h;
        }
        const row = {
          run: s.index,
          index: s.ply,
          nodes: got.nodes,
          depth: got.depth,
          move: moveToUci(got.move),
          counts,
        };
        searchRows.push(`${JSON.stringify(row)}\n`);
      }
      if (!needLogBuf) continue;
      if (st.logDropped()) {
        throw new Error(`${cfg.mode}: the log is full at (${s.index} ply ${s.ply}); raise --log-words`);
      }
      const log = st.log();
      logWords += log.length;
      if (ledgerAcc) ledgerAcc.ingestSearch(log, got.nodes, got.depth);
      if (cfg.logging) {
        if (s.cleared) writeMarker(logFd, slots.K_CLEARED, unit.unitIndex, unit.pgnIndex);
        writeMarker(logFd, slots.K_SEARCH, s.index, s.ply, log.length, got.nodes & 0x7fffffff);
        if (log.length > 0) writeSync(logFd, log);
      }
    }
  } finally {
    if (ownFd >= 0) closeSync(ownFd);
  }
  const slotOut: [number, number, number, number, number, number][] = [];
  for (let i = 0; i < slotCount; i++) {
    const count = st.statCount(i);
    if (!count) continue;
    slotOut.push([i, count, st.statHits(i), st.statSum(i), st.statLeast(i), st.statMost(i)]);
  }
  return {
    unitIndex: unit.unitIndex,
    pgnIndex: unit.pgnIndex,
    from: unit.from,
    searches: unit.searches.length,
    nodes,
    depthSum,
    shadowNodes: cfg.shadowActive ? statsEngine.shadow.shadowTotalNodes() - shBefore : 0,
    logWords,
    elapsedSec: (performance.now() - t0) / 1000,
    slots: slotOut,
    searchRows,
    ...(ledgerAcc ? { ledger: ledgerAcc.exportUnit() } : {}),
  };
}

/** prepares a pair of normal + stats engine instances configured for `cfg` */
async function loadPair(cfg: WorkerConfig): Promise<{ normal: Engine; statsEngine: Engine }> {
  const normal = await Engine.load(cfg.normalWasm);
  const statsEngine = await Engine.load(cfg.statsWasm);
  normal.setHash(cfg.hash);
  statsEngine.setHash(cfg.hash);
  const st = statsEngine.stats;
  st.statClear();
  st.logMask(cfg.maskLo >>> 0, cfg.maskHi >>> 0);
  if (cfg.logging || cfg.ledger) st.logReset(cfg.logWords);
  if (cfg.shadowActive) {
    statsEngine.shadow.shadowConfig(cfg.shadowRate, cfg.shadowCap, cfg.shadowSites, cfg.shadowDeepRate);
  }
  return { normal, statsEngine };
}

// ------------------------------------------------------------------ helpers

/** reads only the prefix of `path` needed to collect `count` games from `skip` with step `stride` */
function readPgnTexts(path: string, skip: number, count: number, stride: number): { pgnIndex: number; text: string }[] {
  if (count <= 0) return [];
  const needIndex = skip + (count - 1) * stride;
  const fd = openSync(path, "r");
  try {
    const fileSize = fstatSync(fd).size;
    if (fileSize === 0) return [];
    let wantBytes = Math.min(fileSize, Math.max(2 << 20, (needIndex + 20) * 32 * 1024));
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
      if (got >= fileSize || raw.length > needIndex) {
        const out: { pgnIndex: number; text: string }[] = [];
        for (let i = skip; i < raw.length && out.length < count; i += stride) {
          if (raw[i].trim()) out.push({ pgnIndex: i, text: raw[i] });
        }
        return out;
      }
      wantBytes = Math.min(fileSize, wantBytes * 2);
    }
  } finally {
    closeSync(fd);
  }
}

/** concatenates ordered per-unit binary log parts into `destPath` and removes the parts */
function concatParts(destPath: string, parts: string[]): void {
  const dst = openSync(destPath, "w");
  const chunk = Buffer.allocUnsafe(4 << 20);
  try {
    for (const part of parts) {
      if (!part) continue;
      const src = openSync(part, "r");
      try {
        for (;;) {
          const got = readSync(src, chunk, 0, chunk.length, null);
          if (got <= 0) break;
          writeSync(dst, chunk, 0, got);
        }
      } finally {
        closeSync(src);
      }
    }
  } finally {
    closeSync(dst);
    for (const part of parts) {
      if (!part) continue;
      try {
        unlinkSync(part);
      } catch {
        // already absent if an earlier unit threw before opening it
      }
    }
  }
}

/** merges per-unit slot totals in exact unitIndex order, matching a single-threaded run */
function mergeSlots(results: UnitResult[]): Record<string, SlotTotals> {
  const byIndex = new Map<number, SlotTotals>();
  for (const r of results) {
    for (const [idx, count, hits, sum, least, most] of r.slots) {
      const cur = byIndex.get(idx);
      if (!cur) {
        byIndex.set(idx, { count, hits, sum, least, most });
      } else {
        cur.count += count;
        cur.hits += hits;
        cur.sum += sum;
        if (least < cur.least) cur.least = least;
        if (most > cur.most) cur.most = most;
      }
    }
  }
  const out: Record<string, SlotTotals> = {};
  const ids = [...byIndex.keys()].sort((a, b) => a - b);
  for (const i of ids) out[slotName(i)] = byIndex.get(i)!;
  return out;
}

/** one-line progress summary for a completed game in parallel or per-game lines mode */
function formatProgress(done: number, total: number, pad: number, r: UnitResult): string {
  const mb = ((r.logWords * 4) / (1024 * 1024)).toFixed(1);
  const idx = String(r.unitIndex).padStart(pad, "0");
  return (
    `[${String(done).padStart(pad)}/${total}] game ${idx} (pgn ${r.pgnIndex}): ` +
    `${r.searches} plies, ${(r.nodes / 1e6).toFixed(2)}M nodes, ${mb} MB in ${r.elapsedSec.toFixed(1)}s`
  );
}

// ------------------------------------------------------------------ entry

if (!isMainThread) {
  const cfg = workerData as WorkerConfig;
  const { normal, statsEngine } = await loadPair(cfg);
  parentPort!.on("message", (unit: Unit | null) => {
    if (unit === null) process.exit(0);
    const res = executeUnit(normal, statsEngine, cfg, unit, -1);
    parentPort!.postMessage(res);
  });
  parentPort!.postMessage("ready");
} else {
  const args = process.argv.slice(2);
  const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const has = (name: string) => args.includes(name);
  const out = opt("--out");
  if (!out) throw new Error("--out <dir> names where the read is written");
  const depth = Number(opt("--depth") ?? 13);
  const hash = Number(opt("--hash") ?? 32);
  const pgn = opt("--pgn");
  const modeArg = opt("--mode") ?? "all";
  const modes = modeArg === "all" ? ["cold", "kept", ...(pgn ? ["lines"] : [])] : [modeArg];
  for (const m of modes) if (!["cold", "kept", "lines"].includes(m)) throw new Error(`no mode ${m}`);
  if (modes.includes("lines") && !pgn) throw new Error("lines needs --pgn <file>");
  const games = Number(opt("--games") ?? 24);
  const skip = Number(opt("--skip") ?? 0);
  const stride = Number(opt("--stride") ?? 1);
  if (!Number.isInteger(games) || games < 1) throw new Error("--games must be a positive integer");
  if (!Number.isInteger(skip) || skip < 0) throw new Error("--skip must be a non-negative integer");
  if (!Number.isInteger(stride) || stride < 1) throw new Error("--stride must be a positive integer");
  const fromArg = opt("--from");
  const pliesArg = opt("--plies") ?? "16";
  const allPlies = pliesArg === "all";
  const plies = allPlies ? 0 : Number(pliesArg);
  if (!allPlies && (!Number.isInteger(plies) || plies < 1))
    throw new Error("--plies must be a positive integer or all");
  const plyStep = Number(opt("--ply-step") ?? 1);
  if (!Number.isInteger(plyStep) || plyStep < 1) throw new Error("--ply-step must be a positive integer");
  const perGame = has("--per-game");
  const workers = Number(opt("--workers") ?? 1);
  if (!Number.isInteger(workers) || workers < 1) throw new Error("--workers must be a positive integer");
  const kinds = (opt("--log") ?? "").split(",").filter(Boolean).map(Number);
  for (const k of kinds)
    if (!(k >= 0 && k < slots.K_CLEARED)) throw new Error(`a hook's kind is below ${slots.K_CLEARED}, not ${k}`);
  const ledger = has("--ledger");
  const nodeLimit = opt("--nodes") ? Number(opt("--nodes")) : 0;
  const defaultLogWords = ledger && nodeLimit >= 1_000_000 ? 2 ** 26 : 2 ** 25;
  const logWords = Number(opt("--log-words") ?? defaultLogWords);
  const shadowRate = Number(opt("--shadow-rate") ?? -1);
  const shadowDeepRate = Number(opt("--shadow-deep-rate") ?? shadowRate);
  const shadowCap = Number(opt("--shadow-cap") ?? 2048);
  const shadowSites = Number(opt("--shadow-sites") ?? 0x3ff);
  const shadowActive = shadowRate >= 0 || shadowDeepRate >= 0;
  const defaultBuild = shadowActive ? "shadow" : "stats";
  const statsWasm = opt("--wasm") ?? join(root, `build/ratchet-${defaultBuild}.wasm`);
  // the default build is made now, so its hooks are the files' own and never a stale build's
  if (!opt("--wasm")) {
    const built = spawnSync("sh", ["tools/build.sh", defaultBuild], { cwd: root, encoding: "utf8" });
    if (built.status !== 0) throw new Error(`the ${defaultBuild} build failed:\n${built.stdout}${built.stderr}`);
  }
  const normalWasm = opt("--normal") ?? join(root, "build/ratchet.wasm");
  const suiteFiles = (opt("--suite") ?? "").split(",").filter(Boolean);
  if (suiteFiles.length && modes.includes("lines")) throw new Error("--suite takes cold and kept, not lines");
  if (perGame && (suiteFiles.length > 0 || modes.length !== 1 || modes[0] !== "lines")) {
    throw new Error("--per-game requires --mode lines (without --suite)");
  }
  /** the suite's positions, by run and index; its header row has no run */
  const suite = suiteFiles
    .flatMap((f) => readFileSync(f, "utf8").split("\n").filter(Boolean))
    .map((l) => JSON.parse(l) as { run?: number; index: number; start: string; moves: string[] })
    .filter((p): p is { run: number; index: number; start: string; moves: string[] } => p.run !== undefined)
    .sort((a, b) => a.run - b.run || a.index - b.index);
  const positionsPath = opt("--positions") ?? join(root, "bench/positions.txt");
  const fens = suiteFiles.length
    ? []
    : readFileSync(positionsPath, "utf8")
        .trim()
        .split("\n")
        .map((l) => l.slice(l.indexOf("|") + 1));

  /** builds independent search units for `mode`; parallelizing across units stays bit-identical to 1 worker */
  function planUnits(mode: string, parser: Engine): Unit[] {
    if (suite.length) {
      const byRun = new Map<number, Search[]>();
      for (let i = 0; i < suite.length; i++) {
        const p = suite[i];
        const cleared = mode === "cold" || i === 0 || p.run !== suite[i - 1].run;
        const list = byRun.get(p.run) ?? [];
        list.push({ index: p.run, ply: p.index, fen: p.start, moves: p.moves, cleared, fresh: false });
        byRun.set(p.run, list);
      }
      return [...byRun.values()].map((searches, unitIndex) => ({
        unitIndex,
        pgnIndex: -1,
        from: 0,
        source: "",
        subset: "",
        corpusId: "",
        searches,
        logPath: "",
      }));
    }
    if (mode === "cold") {
      return fens.map((fen, i) => ({
        unitIndex: i,
        pgnIndex: -1,
        from: 0,
        source: "",
        subset: "",
        corpusId: "",
        searches: [{ index: i, ply: 0, fen, moves: [], cleared: true, fresh: true }],
        logPath: "",
      }));
    }
    if (mode === "kept") {
      return [
        {
          unitIndex: 0,
          pgnIndex: -1,
          from: 0,
          source: "",
          subset: "",
          corpusId: "",
          searches: fens.map((fen, i) => ({ index: i, ply: 0, fen, moves: [], cleared: i === 0, fresh: false })),
          logPath: "",
        },
      ];
    }
    const selected = readPgnTexts(pgn!, skip, games, stride);
    const replayer = {
      setPosition: (fen: string, moves: string[]) => parser.setPosition(fen, moves),
      legalUci: () => parser.legalMoves().map(moveToUci),
    };
    const parsed = parseGames(
      selected.map((x) => x.text),
      replayer,
    );
    return parsed.map((g, i) => {
      const unbooked = g.comments.findIndex((c) => c !== "book");
      const from = fromArg !== undefined ? Number(fromArg) : Math.max(0, unbooked);
      const end = allPlies ? g.moves.length : Math.min(from + plies * plyStep, g.moves.length);
      const searches: Search[] = [];
      for (let k = from; k < end; k += plyStep) {
        searches.push({ index: i, ply: k, fen: g.fen, moves: g.moves.slice(0, k), cleared: k === from, fresh: false });
      }
      return {
        unitIndex: i,
        pgnIndex: selected[i].pgnIndex,
        from,
        source: g.tags.CorpusSource ?? "",
        subset: g.tags.CorpusSubset ?? "",
        corpusId: g.tags.CorpusId ?? "",
        searches,
        logPath: "",
      };
    });
  }

  const maskKinds = new Set<number>(kinds);
  if (ledger) {
    for (const k of LEDGER_KINDS) maskKinds.add(k);
    if (shadowRate >= 0) maskKinds.add(slots.K_SHADOW);
  }
  let maskLo = 0;
  let maskHi = 0;
  for (const k of maskKinds) {
    if (k < 32) maskLo |= 1 << k;
    else maskHi |= 1 << (k - 32);
  }
  const logging = kinds.length > 0;
  const searchParams = ledger ? loadSearchParams() : null;

  mkdirSync(out, { recursive: true });
  const commit = spawnSync("git", ["describe", "--always", "--dirty"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const record: Record<string, unknown> = {
    command: `bun bench/read.ts ${args.join(" ")}`,
    commit,
    ...(nodeLimit ? { nodes: nodeLimit } : { depth }),
    hash,
    ...(workers > 1 ? { workers } : {}),
    ...(ledger ? { ledger: true } : {}),
    ...(shadowActive ? { shadowRate, shadowDeepRate, shadowCap, shadowSites } : {}),
    ...(pgn ? { pgn, skip, stride, games, plies: allPlies ? "all" : plies, perGame } : {}),
    ...(plyStep > 1 ? { plyStep } : {}),
  };

  for (const mode of modes) {
    const tMode = performance.now();
    const parser = await Engine.load(normalWasm);
    const units = planUnits(mode, parser);
    const activeWorkers = Math.min(workers, Math.max(1, units.length));
    const usePool = activeWorkers > 1;
    const padWidth = Math.max(2, String(Math.max(0, units.length - 1)).length);
    const modePerGame = perGame && mode === "lines";
    const partPaths: string[] = [];
    if (logging) {
      for (const u of units) {
        if (modePerGame) {
          u.logPath = join(out, `game-${String(u.unitIndex).padStart(padWidth, "0")}.bin`);
        } else if (usePool) {
          u.logPath = join(out, `.part-${mode}-${u.unitIndex}.bin`);
          partPaths.push(u.logPath);
        }
      }
    }

    const cfg: WorkerConfig = {
      mode,
      normalWasm,
      statsWasm,
      depth,
      nodeLimit,
      hash,
      logWords,
      maskLo,
      maskHi,
      logging,
      ledger,
      searchParams,
      perGame: modePerGame,
      suiteMode: suite.length > 0,
      shadowActive,
      shadowRate,
      shadowDeepRate,
      shadowCap,
      shadowSites,
    };

    const showProgress = mode === "lines" && (usePool || modePerGame);
    let results: UnitResult[] = [];
    if (!usePool) {
      const { normal, statsEngine } = await loadPair(cfg);
      const sharedFd = logging && !modePerGame ? openSync(join(out, `log-${mode}.bin`), "w") : -1;
      try {
        for (let i = 0; i < units.length; i++) {
          const r = executeUnit(normal, statsEngine, cfg, units[i], sharedFd);
          results.push(r);
          if (showProgress) console.log(formatProgress(i + 1, units.length, padWidth, r));
        }
      } finally {
        if (sharedFd >= 0) closeSync(sharedFd);
      }
    } else {
      const collected: UnitResult[] = [];
      let nextIdx = 0;
      let done = 0;
      const pool: Worker[] = [];
      try {
        await new Promise<void>((resolveAll, rejectAll) => {
          let failed = false;
          const fail = (err: Error) => {
            if (failed) return;
            failed = true;
            for (const w of pool) void w.terminate();
            rejectAll(err);
          };
          for (let i = 0; i < activeWorkers; i++) {
            const w = new Worker(new URL(import.meta.url), { workerData: cfg });
            pool.push(w);
            const assign = () => {
              if (failed) return;
              if (nextIdx < units.length) w.postMessage(units[nextIdx++]);
              else w.postMessage(null);
            };
            w.on("message", (msg: "ready" | UnitResult) => {
              if (msg === "ready") {
                assign();
                return;
              }
              collected.push(msg);
              done++;
              if (showProgress) console.log(formatProgress(done, units.length, padWidth, msg));
              if (done === units.length) resolveAll();
              assign();
            });
            w.on("error", (err) => fail(err instanceof Error ? err : new Error(String(err))));
            w.on("exit", (code) => {
              if (code !== 0) fail(new Error(`worker exited with code ${code}`));
            });
          }
        });
      } catch (err) {
        for (const p of partPaths) {
          try {
            unlinkSync(p);
          } catch {
            // ignore missing parts on failure
          }
        }
        throw err;
      }
      collected.sort((a, b) => a.unitIndex - b.unitIndex);
      results = collected;
      if (logging && !modePerGame) concatParts(join(out, `log-${mode}.bin`), partPaths);
    }

    const counts = mergeSlots(results);
    writeFileSync(join(out, `counts-${mode}.json`), `${JSON.stringify(counts, null, 1)}\n`);
    if (suite.length) {
      writeFileSync(join(out, `searches-${mode}.jsonl`), results.flatMap((r) => r.searchRows).join(""));
    }
    const searches = results.reduce((a, r) => a + r.searches, 0);
    const nodes = results.reduce((a, r) => a + r.nodes, 0);
    const depthSum = results.reduce((a, r) => a + r.depthSum, 0);
    const meanDepth = searches > 0 ? Number((depthSum / searches).toFixed(4)) : 0;
    const shadowNodes = results.reduce((a, r) => a + r.shadowNodes, 0);
    const words = results.reduce((a, r) => a + r.logWords, 0);
    if (ledger) {
      const merged = mergeLedgerSlices(
        {
          version: LEDGER_VERSION,
          commit,
          mode,
          nodesLimit: nodeLimit,
          depthLimit: nodeLimit ? 0 : depth,
          hash,
          pgn: pgn ?? "",
          searches,
          nodes,
          meanDepth,
          shadowNodes,
          shadowRate,
          shadowSites,
          wdlK: WDL_K,
        },
        searchParams!,
        results.map((r) => r.ledger!),
      );
      writeFileSync(join(out, `ledger-${mode}.json`), `${JSON.stringify(merged)}\n`);
    }
    const elapsedSec = Number(((performance.now() - tMode) / 1000).toFixed(2));
    record[mode] = {
      searches,
      nodes,
      meanDepth,
      ...(shadowActive ? { shadowNodes } : {}),
      logWords: words,
      elapsedSec,
      ...(mode === "lines"
        ? {
            perGame: results.map((r) => ({
              gameIndex: r.unitIndex,
              pgnIndex: r.pgnIndex,
              from: r.from,
              searches: r.searches,
              nodes: r.nodes,
              meanDepth: r.searches > 0 ? Number((r.depthSum / r.searches).toFixed(4)) : 0,
              logWords: r.logWords,
              elapsedSec: Number(r.elapsedSec.toFixed(2)),
            })),
          }
        : {}),
    };
    const shMsg = shadowActive ? `, ${shadowNodes} shadow nodes` : "";
    const msg = `${mode}: ${searches} searches, ${nodes} nodes (avgD ${meanDepth.toFixed(2)}) in both builds${shMsg}`;
    console.log(`${msg}, ${words} log words`);
  }
  writeFileSync(join(out, "read.json"), `${JSON.stringify(record, null, 1)}\n`);
}
