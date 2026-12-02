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
 *   --games <n>          lines: the first n games (default 24)
 *   --from <ply>         lines: each game's first searched ply (default: its first move not marked {book})
 *   --plies <n>          lines: the plies searched in each game (default 16)
 *   --log <kinds>        the record kinds to log, comma-separated numbers (default none: counters only)
 *   --log-words <n>      the log's buffer in words, for one search's records (default 2^25)
 *   --suite <files>      cold and kept's positions from an oracle suite (bench/oracle.ts), comma-separated, in place
 *                        of --positions: each run of the suite is one game, so kept empties the tables once per run
 *   --nodes <n>          each search's node limit, as UCI's `go nodes`, in place of --depth: the tables are emptied
 *                        by newGame where a search starts cold, and the search is goClock's, as the UCI front end's
 *   --wasm <file>        the stats build (default: build/ratchet-stats.wasm, made first from the files as they are)
 *   --normal <file>      the normal build (default build/ratchet.wasm)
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
 * `log-<mode>.bin`: the log's i32 words, little-endian, in 12-word records. Before each search's records the runner
 * writes K_CLEARED when the tables were emptied, then K_SEARCH; bench/log.ts walks the records. `read.json` holds
 * the command, the commit and both builds' nodes. A dropped record stops the read, since one lost update corrupts
 * every later replay.
 */
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { Engine, moveToUci } from "../host/wasm.ts";
import * as slots from "../engines/ratchet/stats-slots.ts";
import { readGames } from "../tools/pgn.ts";
import { root } from "./common.ts";

const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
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
const fromArg = opt("--from");
const plies = Number(opt("--plies") ?? 16);
const kinds = (opt("--log") ?? "").split(",").filter(Boolean).map(Number);
for (const k of kinds)
  if (!(k >= 0 && k < slots.K_CLEARED)) throw new Error(`a hook's kind is below ${slots.K_CLEARED}, not ${k}`);
const logWords = Number(opt("--log-words") ?? 2 ** 25);
const statsWasm = opt("--wasm") ?? join(root, "build/ratchet-stats.wasm");
// the default stats build is made now, so its hooks are the files' own and never a stale build's
if (!opt("--wasm")) {
  const built = spawnSync("sh", ["tools/build.sh", "stats"], { cwd: root, encoding: "utf8" });
  if (built.status !== 0) throw new Error(`the stats build failed:\n${built.stdout}${built.stderr}`);
}
const normalWasm = opt("--normal") ?? join(root, "build/ratchet.wasm");
const nodeLimit = opt("--nodes") ? Number(opt("--nodes")) : 0;
const suiteFiles = (opt("--suite") ?? "").split(",").filter(Boolean);
if (suiteFiles.length && modes.includes("lines")) throw new Error("--suite takes cold and kept, not lines");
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

/** one search to make: where its position comes from, and whether the tables are emptied before it */
interface Search {
  index: number;
  ply: number;
  fen: string;
  moves: string[];
  cleared: boolean;
  fresh: boolean;
}

/** the mode's searches, in order */
function plan(mode: string, engine: Engine): Search[] {
  if (suite.length)
    return suite.map((p, i) => ({
      index: p.run,
      ply: p.index,
      fen: p.start,
      moves: p.moves,
      cleared: mode === "cold" || i === 0 || p.run !== suite[i - 1].run,
      fresh: false,
    }));
  if (mode === "cold") return fens.map((fen, i) => ({ index: i, ply: 0, fen, moves: [], cleared: true, fresh: true }));
  if (mode === "kept")
    return fens.map((fen, i) => ({ index: i, ply: 0, fen, moves: [], cleared: i === 0, fresh: false }));
  const replayer = {
    setPosition: (fen: string, moves: string[]) => engine.setPosition(fen, moves),
    legalUci: () => engine.legalMoves().map(moveToUci),
  };
  const list: Search[] = [];
  readGames(pgn!, replayer)
    .slice(0, games)
    .forEach((g, i) => {
      const unbooked = g.comments.findIndex((c) => c !== "book");
      const from = fromArg ? Number(fromArg) : Math.max(0, unbooked);
      for (let k = from; k < Math.min(from + plies, g.moves.length); k++)
        list.push({ index: i, ply: k, fen: g.fen, moves: g.moves.slice(0, k), cleared: k === from, fresh: false });
    });
  return list;
}

/** runs `list` on `engine`, calling `each` after every search with its nodes and move */
function play(engine: Engine, list: Search[], each: (s: Search, nodes: number, move: number) => void): void {
  engine.setHash(hash);
  for (const s of list) {
    if (s.cleared && !s.fresh) engine.newGame();
    engine.setPosition(s.fen, s.moves);
    let move: number;
    if (s.fresh) move = engine.go(depth);
    else if (nodeLimit) {
      engine.setNodeLimit(nodeLimit);
      move = engine.goClock({});
    } else move = engine.goClock({ depth });
    each(s, engine.nodes(), move);
  }
}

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

mkdirSync(out, { recursive: true });
const commit = spawnSync("git", ["describe", "--always", "--dirty"], { cwd: root, encoding: "utf8" }).stdout.trim();
const record: Record<string, unknown> = {
  command: `bun bench/read.ts ${args.join(" ")}`,
  commit,
  ...(nodeLimit ? { nodes: nodeLimit } : { depth }),
  hash,
};

for (const mode of modes) {
  const normal = await Engine.load(normalWasm);
  const list = plan(mode, normal);
  const expect: number[] = [];
  play(normal, list, (_, n) => expect.push(n));

  const engine = await Engine.load(statsWasm);
  const stats = engine.stats;
  stats.statClear();
  let lo = 0;
  let hi = 0;
  for (const k of kinds) {
    if (k < 32) lo |= 1 << k;
    else hi |= 1 << (k - 32);
  }
  stats.logMask(lo >>> 0, hi >>> 0);
  if (kinds.length) stats.logReset(logWords);
  const file = kinds.length ? openSync(join(out, `log-${mode}.bin`), "w") : -1;
  const marker = (kind: number, a = 0, b = 0) => {
    const m = new Int32Array(12);
    m[0] = kind;
    m[1] = a;
    m[2] = b;
    writeSync(file, m);
  };
  let at = 0;
  let nodes = 0;
  let words = 0;
  const slotCount = stats.statSlots();
  const seen = new Float64Array(slotCount * 2);
  const searches = suite.length ? openSync(join(out, `searches-${mode}.jsonl`), "w") : -1;
  play(engine, list, (s, n, move) => {
    if (n !== expect[at])
      throw new Error(`${mode}: search ${at} (${s.index} ply ${s.ply}) has ${n} nodes, the normal build ${expect[at]}`);
    at++;
    nodes += n;
    if (searches >= 0) {
      const counts: Record<string, [number, number]> = {};
      for (let i = 0; i < slotCount; i++) {
        const c = stats.statCount(i);
        const h = stats.statHits(i);
        if (c !== seen[2 * i]) counts[slotName(i)] = [c - seen[2 * i], h - seen[2 * i + 1]];
        seen[2 * i] = c;
        seen[2 * i + 1] = h;
      }
      writeSync(
        searches,
        `${JSON.stringify({ run: s.index, index: s.ply, nodes: n, move: moveToUci(move), counts })}\n`,
      );
    }
    if (!kinds.length) return;
    if (stats.logDropped()) throw new Error(`${mode}: the log is full at search ${at - 1}; raise --log-words`);
    if (s.cleared) marker(slots.K_CLEARED);
    marker(slots.K_SEARCH, s.index, s.ply);
    const log = stats.log();
    writeSync(file, log);
    words += log.length;
    stats.logReset(logWords);
  });

  const counts: Record<string, { count: number; hits: number; sum: number; least: number; most: number }> = {};
  for (let i = 0; i < stats.statSlots(); i++) {
    const count = stats.statCount(i);
    if (!count) continue;
    counts[slotName(i)] = {
      count,
      hits: stats.statHits(i),
      sum: stats.statSum(i),
      least: stats.statLeast(i),
      most: stats.statMost(i),
    };
  }
  writeFileSync(join(out, `counts-${mode}.json`), `${JSON.stringify(counts, null, 1)}\n`);
  if (file >= 0) closeSync(file);
  if (searches >= 0) closeSync(searches);
  record[mode] = { searches: list.length, nodes, logWords: words };
  console.log(`${mode}: ${list.length} searches, ${nodes} nodes in both builds, ${words} log words`);
}
writeFileSync(join(out, "read.json"), `${JSON.stringify(record, null, 1)}\n`);
