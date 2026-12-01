/**
 * The oracle probe: an oracle suite of game positions whose top moves a deeper search scored, and oracle reads of
 * players over it. A read gives a size per position (the move's regret in win probability against the suite's best
 * move); it never admits a change, which only games do. It drives every engine over UCI, through a tree's
 * bin/engine and ratchet-bench's tools/uci.ts, so what is read is what a game runs.
 *
 *   bun bench/oracle.ts suite    --pgn <file> --engine <tree> --out <file> [options]
 *   bun bench/oracle.ts read     --suite <files> --engine <tree> --out <file> (--nodes <n> | --movetime <ms>) [options]
 *   bun bench/oracle.ts fallback --suite <files> --reads <files> --engine <tree> --out <file> [options]
 *   bun bench/oracle.ts report   --suite <files> [--cache <files>] --base <file> --read <file>[,<file>...]
 *   bun bench/oracle.ts join     --suite <files> [--cache <files>] --read <files> --searches <files> --out <file>
 *
 * Options:
 *   --bench <dir>        ratchet-bench's tree or checkout, for tools/uci.ts (default: BENCH in tools/local.env)
 *   --hash <mb>          each engine's table (default 32, the long rung's)
 *   --jobs <n>           engines run at once in this process (default 1)
 *   --slice <i>/<n>      this process's share of the runs, for a batch's units (default 1/1)
 *   suite: --runs <n> (default 75), --plies <n> per run (default 8), --skip <games> at the file's start (default 100),
 *          --seed <n> (default 1), --root-nodes (3000000), --pre-nodes (40000), --child-nodes (2000000), --top <k> (5),
 *          --k <K> the scale (default: tools/texel/maps/ratchet.json's k)
 *   read:  --mode cold|kept (default cold), --name <label> (default: the tree's folder name)
 *
 * A suite is JSON lines: a header, then one row per position. A run is consecutive plies of one game. Each position's
 * scores come from the oracle player: a root search at --root-nodes picks its move, a short search of every legal
 * move with the root's table kept picks the top K, and each of those is scored by a search of its child at
 * --child-nodes from emptied tables. Every child is searched cold, so a move outside the top K (`fallback`) is scored
 * by the same procedure and its score is consistent with the suite's. A position is scored when the best score is
 * within ±1000 cp and it has two legal moves; the others stay in their run, so a kept read plays the run whole.
 *
 * A read plays each run in its mode. cold: ucinewgame before each position. kept: ucinewgame once per run, then
 * each ply in order with the tables carried, as bench/read.ts's lines mode does. Each position is set by the game's
 * start FEN and its moves, so the engine sees the game's history.
 *
 * The report pairs each read with the base read position by position: the share of positions whose move differs,
 * the mean regret (WPL, in win-probability points), the share at the best move (Top1, within 5 cp), blunders (WPL of
 * 5 and 10 points), depth and nodes, overall and by phase and sharpness. A delta's interval treats each run as one
 * cluster, since a run's positions share a game.
 *
 * join is the probe's Layer 2: it puts each read's rows beside the stats build's counters of the same searches,
 * written by bench/read.ts --suite at the read's node limit, so a pass can slice regret by what the search did.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { Engine, moveToUci } from "../host/wasm.ts";
import { root } from "./common.ts";

// A tree holds bench/ and host/ but not tools/ (tools/tree.sh), so a runner's read must not load tools/. The suite
// and the readers of rows run in a checkout and load what they need from it.
const tools = () =>
  Promise.all([import("../tools/texel/optimize.ts"), import("../tools/pgn.ts")]).then(([o, p]) => ({ ...o, ...p }));

// ------------------------------------------------------------------ options

const args = process.argv.slice(2);
const command = args[0];
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const num = (name: string, d: number) => Number(opt(name) ?? d);
const list = (name: string) => (opt(name) ?? "").split(",").filter(Boolean);
const need = (name: string) => opt(name) ?? fail(`${command} needs ${name}`);
function fail(msg: string): never {
  console.error(`oracle: ${msg}`);
  process.exit(2);
}
const hash = String(num("--hash", 32));
const jobs = num("--jobs", 1);
const [sliceI, sliceN] = (opt("--slice") ?? "1/1").split("/").map(Number);
const MATE_CP = 30000;
const UNSCORED_CP = 1000;
const TOP1_CP = 5;

// ------------------------------------------------------------------ rows

interface SuiteHeader {
  kind: "oracle-suite";
  oracle: string;
  k: number;
  pgn: string;
  seed: number;
  skip: number;
  runs: number;
  plies: number;
  rootNodes: number;
  preNodes: number;
  childNodes: number;
  top: number;
  hash: string;
}

interface Position {
  run: number;
  index: number;
  game: number;
  ply: number;
  start: string;
  moves: string[];
  phase: number;
  legal: number;
  scored: boolean;
  /** the oracle's root move and score, from the side to move */
  root?: { move: string; cp: number };
  /** the top moves, best first, each scored by its child's cold search */
  top?: { move: string; cp: number }[];
}

interface ReadRow {
  name: string;
  mode: string;
  limit: string;
  run: number;
  index: number;
  move: string;
  cp: number;
  depth: number;
  nodes: number;
  ms: number;
}

interface CacheRow {
  run: number;
  index: number;
  move: string;
  cp: number;
}

const readLines = <T>(files: string[]): T[] =>
  files.flatMap((f) =>
    readFileSync(f, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as T),
  );

/** a suite's header (every file's must agree but for nothing) and its positions, sorted by run and index */
function loadSuite(files: string[]): { header: SuiteHeader; positions: Position[] } {
  const rows = readLines<SuiteHeader | Position>(files);
  const headers = rows.filter((r): r is SuiteHeader => (r as SuiteHeader).kind === "oracle-suite");
  if (!headers.length) fail("the suite has no header");
  for (const h of headers)
    if (JSON.stringify(h) !== JSON.stringify(headers[0])) fail("the suite's files have different headers");
  const positions = rows.filter((r): r is Position => (r as SuiteHeader).kind !== "oracle-suite");
  positions.sort((a, b) => a.run - b.run || a.index - b.index);
  return { header: headers[0], positions };
}

// ------------------------------------------------------------------ engines

type Uci = {
  send(line: string): void;
  wait(test: (l: string) => boolean, ms: number): Promise<string | null>;
  go(args: string, ms: number): Promise<{ bestmove: string; info: Record<string, unknown> } | null>;
  kill(): void;
};

/** ratchet-bench's UCI client, from --bench or BENCH in tools/local.env */
type StartEngine = (cmd: string, args: string[], o: Record<string, string>, h: string) => Promise<Uci | null>;
async function uciModule(): Promise<{ startEngine: StartEngine }> {
  let bench = opt("--bench");
  if (!bench) {
    const env = join(root, "tools/local.env");
    bench = existsSync(env) ? /^BENCH=(.+)$/m.exec(readFileSync(env, "utf8"))?.[1] : undefined;
  }
  if (!bench) fail("no --bench and no BENCH in tools/local.env");
  return (await import(join(bench, "tools/uci.ts"))) as { startEngine: StartEngine };
}

async function start(tree: string): Promise<Uci> {
  const { startEngine } = await uciModule();
  const e = await startEngine(join(tree, "bin/engine"), ["bun"], {}, hash);
  if (!e) fail(`${tree} did not answer uci`);
  return e;
}

/** a search's move and its score from the side to move, mate as ±(MATE_CP − moves) */
async function search(e: Uci, position: string, limit: string, fresh: boolean) {
  if (fresh) {
    e.send("ucinewgame");
    e.send("isready");
    await e.wait((l) => l === "readyok", 60_000);
  }
  e.send(position);
  const t0 = performance.now();
  const a = await e.go(limit, 600_000);
  const ms = performance.now() - t0;
  if (!a) fail(`no answer to go ${limit} at ${position}`);
  const s = a.info.score as { cp: number } | { mate: number } | undefined;
  const cp = !s ? 0 : "cp" in s ? s.cp : Math.sign(s.mate) * (MATE_CP - Math.abs(s.mate));
  return { move: a.bestmove, cp, depth: Number(a.info.depth ?? 0), nodes: Number(a.info.nodes ?? 0), ms };
}

const positionCmd = (p: { start: string; moves: string[] }, extra: string[] = []) => {
  const m = [...p.moves, ...extra];
  return `position fen ${p.start}${m.length ? ` moves ${m.join(" ")}` : ""}`;
};

/** runs `work` over `items` on --jobs engines of `tree` */
async function pool<T>(tree: string, items: T[], work: (e: Uci, item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(jobs, items.length) }, async () => {
      const e = await start(tree);
      while (next < items.length) await work(e, items[next++]);
      e.kill();
    }),
  );
}

const mine = <T extends { run: number }>(xs: T[]) => xs.filter((x) => x.run % sliceN === sliceI - 1);
const groupRuns = (ps: Position[]) => {
  const runs = new Map<number, Position[]>();
  for (const p of ps) runs.set(p.run, [...(runs.get(p.run) ?? []), p]);
  return [...runs.values()];
};

// ------------------------------------------------------------------ suite

/** the core, for legal moves and a position's phase */
async function board() {
  const core = await Engine.load("core");
  return {
    legal(start: string, moves: string[]): string[] {
      core.setPosition(start, moves);
      return core.legalMoves().map(moveToUci);
    },
    phase(start: string, moves: string[]): number {
      core.setPosition(start, moves);
      const b = core.corePosition().board;
      let ph = 0;
      for (const p of b) ph += [0, 0, 1, 1, 2, 4, 0][p & 7];
      return Math.min(24, ph);
    },
  };
}

/** a seeded generator, so a suite's sample is the same in every unit */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function suite() {
  const pgn = need("--pgn");
  const tree = need("--engine");
  const map = JSON.parse(readFileSync(join(root, "tools/texel/maps/ratchet.json"), "utf8")) as { k: number };
  const k = Number(opt("--k") ?? map.k);
  const header: SuiteHeader = {
    kind: "oracle-suite",
    oracle: readFileSync(join(tree, "SOURCE"), "utf8").split("\n")[0],
    k,
    pgn: basename(pgn),
    seed: num("--seed", 1),
    skip: num("--skip", 100),
    runs: num("--runs", 75),
    plies: num("--plies", 8),
    rootNodes: num("--root-nodes", 3_000_000),
    preNodes: num("--pre-nodes", 40_000),
    childNodes: num("--child-nodes", 2_000_000),
    top: num("--top", 5),
    hash,
  };
  const b = await board();
  const { parseGames, splitGames } = await tools();
  const texts = splitGames(readFileSync(pgn, "utf8"));
  if (texts.length <= header.skip) fail(`${pgn} has ${texts.length} games, not more than --skip`);
  const rand = rng(header.seed);
  const picked = new Set<number>();
  const positions: Position[] = [];
  for (let run = 0; run < header.runs;) {
    const g = header.skip + Math.floor(rand() * (texts.length - header.skip));
    if (picked.has(g)) continue;
    picked.add(g);
    const [game] = parseGames([texts[g]], replayer(b));
    if (!game || game.moves.length < header.plies + 1) continue;
    const from = Math.floor(rand() * (game.moves.length - header.plies));
    for (let i = 0; i < header.plies; i++) {
      const moves = game.moves.slice(0, from + i);
      const legal = b.legal(game.fen, moves);
      positions.push({
        run,
        index: i,
        game: g,
        ply: from + i,
        start: game.fen,
        moves,
        phase: b.phase(game.fen, moves),
        legal: legal.length,
        scored: false,
      });
    }
    run++;
  }
  const todo = mine(positions);
  console.error(`oracle: suite of ${positions.length} positions, ${todo.length} in slice ${sliceI}/${sliceN}`);
  let done = 0;
  await pool(tree, todo, async (e, p) => {
    const legal = b.legal(p.start, p.moves);
    if (legal.length >= 2) {
      const r = await search(e, positionCmd(p), `nodes ${header.rootNodes}`, true);
      p.root = { move: r.move, cp: r.cp };
      const pre: { move: string; s: number }[] = [];
      for (const m of legal) {
        if (m === r.move) {
          pre.push({ move: m, s: Infinity });
          continue;
        }
        const c = await search(e, positionCmd(p, [m]), `nodes ${header.preNodes}`, false);
        pre.push({ move: m, s: -c.cp });
      }
      pre.sort((x, y) => y.s - x.s);
      const top: { move: string; cp: number }[] = [];
      for (const { move } of pre.slice(0, header.top)) {
        const c = await search(e, positionCmd(p, [move]), `nodes ${header.childNodes}`, true);
        top.push({ move, cp: -c.cp });
      }
      top.sort((x, y) => y.cp - x.cp);
      p.top = top;
      p.scored = Math.abs(top[0].cp) <= UNSCORED_CP;
    }
    done++;
    if (done % 10 === 0) console.error(`oracle: ${done}/${todo.length}`);
  });
  writeFileSync(need("--out"), [header, ...todo].map((r) => JSON.stringify(r)).join("\n") + "\n");
}

function replayer(b: Awaited<ReturnType<typeof board>>) {
  let at: [string, string[]] = ["", []];
  return {
    setPosition: (fen: string, moves: string[]) => void (at = [fen, moves]),
    legalUci: () => b.legal(at[0], at[1]),
  };
}

// ------------------------------------------------------------------ read

async function read() {
  const { positions } = loadSuite(list("--suite"));
  const tree = need("--engine");
  const mode = opt("--mode") ?? "cold";
  if (mode !== "cold" && mode !== "kept") fail(`no mode ${mode}`);
  const limit = opt("--nodes") ? `nodes ${opt("--nodes")}` : opt("--movetime") ? `movetime ${opt("--movetime")}` : "";
  if (!limit) fail("read needs --nodes or --movetime");
  const name = opt("--name") ?? basename(tree);
  const rows: ReadRow[] = [];
  await pool(tree, groupRuns(mine(positions)), async (e, run) => {
    for (const p of run) {
      const r = await search(e, positionCmd(p), limit, mode === "cold" || p === run[0]);
      rows.push({ name, mode, limit, run: p.run, index: p.index, ...r });
    }
  });
  rows.sort((a, b) => a.run - b.run || a.index - b.index);
  writeFileSync(need("--out"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

// ------------------------------------------------------------------ fallback

/** scores, with the suite's child search, each move a read chose outside the suite's top K */
async function fallback() {
  const { header, positions } = loadSuite(list("--suite"));
  const at = new Map(positions.map((p) => [`${p.run}/${p.index}`, p]));
  const have = new Set(
    (opt("--cache") ? readLines<CacheRow>(list("--cache")) : []).map((c) => `${c.run}/${c.index}/${c.move}`),
  );
  const want = new Map<string, { p: Position; move: string }>();
  for (const r of readLines<ReadRow>(list("--reads"))) {
    const p = at.get(`${r.run}/${r.index}`);
    const key = `${r.run}/${r.index}/${r.move}`;
    if (!p?.scored || p.top!.some((t) => t.move === r.move) || have.has(key)) continue;
    want.set(key, { p, move: r.move });
  }
  const todo = mine([...want.values()].map((w) => ({ run: w.p.run, ...w })));
  console.error(`oracle: ${todo.length} fallback moves`);
  const out: CacheRow[] = [];
  await pool(need("--engine"), todo, async (e, { p, move }) => {
    const c = await search(e, positionCmd(p, [move]), `nodes ${header.childNodes}`, true);
    out.push({ run: p.run, index: p.index, move, cp: -c.cp });
  });
  writeFileSync(need("--out"), out.map((r) => JSON.stringify(r)).join("\n") + (out.length ? "\n" : ""));
}

// ------------------------------------------------------------------ report

interface Scored {
  wpl: number;
  cpl: number;
  top1: number;
  move: string;
  depth: number;
  nodes: number;
  ms: number;
  missing: number;
}

/** the suite with its fallback cache, and a scorer of one read's rows against it */
async function scoring() {
  const { header, positions } = loadSuite(list("--suite"));
  const cache = new Map(
    (opt("--cache") ? readLines<CacheRow>(list("--cache")) : []).map((c) => [`${c.run}/${c.index}/${c.move}`, c.cp]),
  );
  const { sigma } = await tools();
  const wp = (cp: number) => sigma(cp, header.k);
  const score = (file: string) => {
    const by = new Map(readLines<ReadRow>([file]).map((r) => [`${r.run}/${r.index}`, r]));
    const out = new Map<string, Scored>();
    for (const p of positions) {
      if (!p.scored) continue;
      const r = by.get(`${p.run}/${p.index}`);
      if (!r) continue;
      const best = p.top![0].cp;
      const cp = p.top!.find((t) => t.move === r.move)?.cp ?? cache.get(`${p.run}/${p.index}/${r.move}`);
      const s = cp ?? best;
      out.set(`${p.run}/${p.index}`, {
        wpl: 100 * Math.max(0, wp(best) - wp(s)),
        cpl: Math.max(0, best - s),
        top1: best - s <= TOP1_CP ? 1 : 0,
        move: r.move,
        depth: r.depth,
        nodes: r.nodes,
        ms: r.ms,
        missing: cp === undefined ? 1 : 0,
      });
    }
    return { name: readLines<ReadRow>([file])[0]?.name ?? file, rows: out };
  };
  /** whether the best move's win probability is at least 5 points above the second's */
  const sharp = (p: Position) => wp(p.top![0].cp) - wp(p.top![1]?.cp ?? -MATE_CP) >= 0.05;
  return { header, positions, score, sharp };
}

async function report() {
  const { header, positions, score, sharp } = await scoring();
  const base = score(need("--base"));
  const reads = list("--read").map(score);
  const strata: [string, (p: Position) => boolean][] = [
    ["all", () => true],
    ["phase>=16", (p) => p.phase >= 16],
    ["phase 8-15", (p) => p.phase >= 8 && p.phase < 16],
    ["phase<8", (p) => p.phase < 8],
    ["sharp", sharp],
    ["quiet", (p) => !sharp(p)],
  ];
  const f = (x: number, d = 2) => x.toFixed(d);
  console.log(
    `oracle report: suite of ${positions.filter((p) => p.scored).length} scored positions (oracle ${header.oracle}, ` +
      `child ${header.childNodes} nodes, top ${header.top}, K ${header.k}); base ${base.name}`,
  );
  for (const [label, keep] of strata) {
    const ps = positions.filter((p) => p.scored && keep(p) && base.rows.has(`${p.run}/${p.index}`));
    if (!ps.length) continue;
    console.log(`\n${label}: ${ps.length} positions`);
    console.log(
      "player              WPL    Top1   bl5   bl10   depth   knodes   ms     changed   " +
        "ΔWPL (95%)        ΔTop1 (95%)   missing",
    );
    for (const r of [base, ...reads]) {
      const pairs = ps.map(
        (p) => [base.rows.get(`${p.run}/${p.index}`)!, r.rows.get(`${p.run}/${p.index}`), p.run] as const,
      );
      const both = pairs.filter((x): x is readonly [Scored, Scored, number] => !!x[1]);
      const n = both.length;
      const mean = (g: (s: Scored) => number) => both.reduce((a, [, s]) => a + g(s), 0) / n;
      const delta = (g: (s: Scored) => number) => {
        const d = both.map(([b, s]) => g(s) - g(b));
        const m = d.reduce((a, x) => a + x, 0) / n;
        const byRun = new Map<number, number>();
        both.forEach(([, , run], i) => byRun.set(run, (byRun.get(run) ?? 0) + d[i] - m));
        const se = Math.sqrt([...byRun.values()].reduce((a, x) => a + x * x, 0)) / n;
        return `${f(m)} ±${f(1.96 * se)}`;
      };
      const changed = both.filter(([b, s]) => b.move !== s.move).length / n;
      console.log(
        `${r.name.padEnd(18)} ${f(mean((s) => s.wpl)).padStart(5)}  ${f(100 * mean((s) => s.top1), 1).padStart(5)}  ` +
          `${f(100 * mean((s) => +(s.wpl >= 5)), 1).padStart(4)}  ` +
          `${f(100 * mean((s) => +(s.wpl >= 10)), 1).padStart(4)}  ` +
          `${f(mean((s) => s.depth)).padStart(6)}  ${f(mean((s) => s.nodes) / 1000, 0).padStart(7)}  ` +
          `${f(
            mean((s) => s.ms),
            0,
          ).padStart(5)}  ${f(100 * changed, 1).padStart(7)}   ` +
          `${delta((s) => s.wpl).padEnd(16)}  ${delta((s) => 100 * s.top1).padEnd(13)} ` +
          `${both.reduce((a, [, s]) => a + s.missing, 0)}`,
      );
    }
  }
}

// ------------------------------------------------------------------ join

/**
 * The oracle read's rows beside the stats build's counters of the same searches (bench/read.ts --suite), one JSON
 * line per scored position: its run, index, phase and sharpness, and per player its move, regret, Top1, depth and
 * nodes, and the counts and hits each slot added in that search. A player's counters must have chosen the read's
 * move at every position, or the join stops: the counters are then of another search.
 */
async function joinCounters() {
  const { positions, score, sharp } = await scoring();
  const reads = list("--read");
  const searches = list("--searches");
  if (!reads.length || reads.length !== searches.length) fail("join needs one --searches file per --read file");
  const players = reads.map((file, i) => {
    const scored = score(file);
    const counts = new Map(
      readLines<{ run: number; index: number; move: string; counts: Record<string, [number, number]> }>([
        searches[i],
      ]).map((c) => [`${c.run}/${c.index}`, c]),
    );
    for (const [key, r] of scored.rows) {
      const c = counts.get(key);
      if (!c) fail(`${searches[i]} has no search at ${key}`);
      if (c.move !== r.move) fail(`${scored.name} at ${key}: the read moved ${r.move}, the counters' search ${c.move}`);
    }
    return { ...scored, counts };
  });
  const out: string[] = [];
  for (const p of positions) {
    const key = `${p.run}/${p.index}`;
    if (!p.scored || players.some((x) => !x.rows.has(key))) continue;
    const row: Record<string, unknown> = { run: p.run, index: p.index, phase: p.phase, sharp: sharp(p) };
    for (const x of players) {
      const { wpl, top1, move, depth, nodes } = x.rows.get(key)!;
      row[x.name] = { move, wpl, top1, depth, nodes, counts: x.counts.get(key)!.counts };
    }
    out.push(JSON.stringify(row));
  }
  writeFileSync(need("--out"), out.join("\n") + "\n");
  console.error(`oracle: joined ${out.length} positions of ${players.length} players`);
}

// ------------------------------------------------------------------ main

if (command === "suite") await suite();
else if (command === "read") await read();
else if (command === "fallback") await fallback();
else if (command === "report") await report();
else if (command === "join") await joinCounters();
else fail("the command is one of: suite, read, fallback, report, join");
process.exit(0);
