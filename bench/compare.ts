/**
 * Multi-ref kept-table counter bleed check for RatchetHCE candidate commits.
 *
 * Compiles each git ref from `git archive` (normal and stats builds), verifies exact `normal == stats` node parity on
 * kept searches, and tables cold `bench12`, optional cold low-phase `lowPh14`, kept fixed-depth nodes, kept
 * fixed-node depth, and kept-table pruning and LMR site counters (including `S_RAZOR` reach beside `S_RAZOR_CUT`).
 * Counters flag collateral site bleed; they do not predict Elo sign.
 *
 *   bun bench/compare.ts <baseRef> <candRef>... [options]
 *   --pgn <file>       match PGN for kept-table game lines (required for kept depth and counter columns)
 *   --phase <file>     low-phase FEN or `name|fen` file for cold `lowPh14` (optional)
 *   --out <file.md>    write the Markdown report to a file
 *   --skip <n>         games to skip at the start of `--pgn` (default 60)
 *   --stride <n>       game stride in `--pgn` (default 2, skips color-swapped pairs)
 *   --games <n>        games to take from `--pgn` (default 8)
 *   --plies <n>        plies per game after book (default 20)
 *   --depth <n>        kept fixed depth for node count and `normal == stats` parity check (default 14)
 *   --nodes <n>        fixed nodes per kept position for the counter read (default 150000)
 *   --hash <mb>        kept-table hash size in MB (default 32)
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { Engine, moveToUci } from "../host/wasm.ts";
import { parseGames, splitGames } from "../tools/pgn.ts";
import { root } from "./common.ts";

const ASC_FLAGS = [
  "-O3",
  "--converge",
  "--noAssert",
  "--uncheckedBehavior",
  "always",
  "--runtime",
  "stub",
  "--enable",
  "simd",
];

interface GamePos {
  fen: string;
  moves: string[];
  cleared: boolean;
}

interface SlotDef {
  label: string;
  base: number;
  span: number;
}

interface CounterVal {
  count: number;
  hits: number;
  sum: number;
}

interface RefResult {
  ref: string;
  sha: string;
  bench12: number;
  lowPh14: number | null;
  keptDepthNodes: number | null;
  keptAvgDepth: number | null;
  counters: Record<string, CounterVal> | null;
}

interface WorkerPayload {
  ref: string;
  sha: string;
  wasmPath: string;
  statsWasmPath: string | null;
  slots: SlotDef[];
  benchFens: string[];
  lowPhaseFens: string[];
  positions: GamePos[];
  keptDepth: number;
  keptNodes: number;
  keptHash: number;
}

/** evaluates one ref in a worker: cold bench, optional low-phase bench, and kept-table parity + counters */
async function evalRefWorker(data: WorkerPayload): Promise<RefResult> {
  const { ref, sha, wasmPath, statsWasmPath, slots, benchFens, lowPhaseFens, positions } = data;
  const { keptDepth, keptNodes, keptHash } = data;
  const norm = await Engine.load(wasmPath);

  norm.setHash(16);
  let bench12 = 0;
  for (const fen of benchFens) {
    norm.setPosition(fen, []);
    norm.go(12);
    bench12 += norm.nodes();
  }

  let lowPh14: number | null = null;
  if (lowPhaseFens.length > 0) {
    norm.setHash(16);
    let total = 0;
    for (const fen of lowPhaseFens) {
      norm.setPosition(fen, []);
      norm.go(14);
      total += norm.nodes();
    }
    lowPh14 = total;
  }

  let keptDepthNodes: number | null = null;
  let keptAvgDepth: number | null = null;
  let counters: Record<string, CounterVal> | null = null;

  if (positions.length > 0 && statsWasmPath) {
    norm.setHash(keptHash);
    let dNodes = 0;
    for (const pos of positions) {
      if (pos.cleared) norm.newGame();
      norm.setPosition(pos.fen, pos.moves);
      norm.goClock({ depth: keptDepth });
      dNodes += norm.nodes();
    }
    keptDepthNodes = dNodes;

    const stat = await Engine.load(statsWasmPath);
    stat.setHash(keptHash);
    stat.stats.statClear();
    let dStatNodes = 0;
    for (const pos of positions) {
      if (pos.cleared) stat.newGame();
      stat.setPosition(pos.fen, pos.moves);
      stat.goClock({ depth: keptDepth });
      dStatNodes += stat.nodes();
    }
    if (dStatNodes !== dNodes) {
      throw new Error(`${ref} (${sha}): kept d${keptDepth} stats (${dStatNodes}) != normal (${dNodes})`);
    }

    let depthSum = 0;
    stat.stats.statClear();
    for (const pos of positions) {
      if (pos.cleared) stat.newGame();
      stat.setPosition(pos.fen, pos.moves);
      stat.setNodeLimit(keptNodes);
      stat.goClock({});
      depthSum += stat.depth();
    }
    keptAvgDepth = depthSum / positions.length;

    counters = {};
    for (const { label, base, span } of slots) {
      let count = 0;
      let hits = 0;
      let sum = 0;
      for (let i = 0; i < span; i++) {
        count += stat.stats.statCount(base + i);
        hits += stat.stats.statHits(base + i);
        sum += stat.stats.statSum(base + i);
      }
      counters[label] = { count, hits, sum };
    }
  }

  return { ref, sha, bench12, lowPh14, keptDepthNodes, keptAvgDepth, counters };
}

if (!isMainThread) {
  const res = await evalRefWorker(workerData as WorkerPayload);
  parentPort!.postMessage(res);
  process.exit(0);
}

// ------------------------------------------------------------------ options

const args = process.argv.slice(2);
let pgnPath = "";
let phasePath = "";
let outPath = "";
let skipGames = 60;
let strideGames = 2;
let numGames = 8;
let pliesPerGame = 20;
let keptDepth = 14;
let keptNodes = 150_000;
let keptHash = 32;
const refs: string[] = [];

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const next = () => {
    if (i + 1 >= args.length) throw new Error(`${a} needs a value`);
    return args[++i];
  };
  if (a === "--pgn") pgnPath = next();
  else if (a === "--phase") phasePath = next();
  else if (a === "--out") outPath = next();
  else if (a === "--skip") skipGames = Number(next());
  else if (a === "--stride") strideGames = Number(next());
  else if (a === "--games") numGames = Number(next());
  else if (a === "--plies") pliesPerGame = Number(next());
  else if (a === "--depth") keptDepth = Number(next());
  else if (a === "--nodes") keptNodes = Number(next());
  else if (a === "--hash") keptHash = Number(next());
  else if (a.startsWith("-")) throw new Error(`unknown option: ${a}`);
  else refs.push(a);
}

if (refs.length < 2) {
  console.error("Usage: bun bench/compare.ts <baseRef> <candRef>... [--pgn <file>] [--phase <file>] [--out <md>]");
  process.exit(2);
}

/** resolves a git ref to its 7-character commit SHA in this repo */
function resolveSha(ref: string): string {
  const r = spawnSync("git", ["rev-parse", "--short=7", `${ref}^{commit}`], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`Cannot resolve ref ${ref}: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

/** parses simple integer constant definitions from one commit's stats-slots.ts */
function parseSlots(sha: string): SlotDef[] {
  const r = spawnSync("git", ["show", `${sha}:engines/ratchet/stats-slots.ts`], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`No engines/ratchet/stats-slots.ts at ${sha}`);
  const val = new Map<string, number>();
  for (const line of r.stdout.split("\n")) {
    const m = /^export const ([A-Z0-9_]+)\s*=\s*(-?\d+)\s*;/.exec(line.trim());
    if (m) val.set(m[1], Number(m[2]));
  }
  const want: [string, string, number, number][] = [
    ["LMR_RES", "S_LMR_RESEARCH", 0, 32],
    ["LMR_Q", "S_LMR_QUIET", 0, 32],
    ["LMR_NOIMP", "S_LMR_TERM", val.get("T_NOT_IMPROVING") ?? 3, 1],
    ["LMP", "S_LMP", 0, 32],
    ["FUT", "S_FUTILITY", 0, 32],
    ["HIST_PRN", "S_HIST_PRUNE", 0, 32],
    ["SEE_Q", "S_SEE_QUIET", 0, 32],
    ["NMP_CUT", "S_NMP_CUT", 0, 32],
    ["RFP", "S_RFP", 0, 32],
    ["RAZOR", "S_RAZOR", 0, 32],
    ["RAZOR_CUT", "S_RAZOR_CUT", 0, 32],
    ["PROBCUT", "S_PROBCUT", 0, 32],
    ["IIR", "S_IIR", 0, 32],
    ["CUT_Q", "S_CUT_STAGE", 5, 1],
  ];
  return want.map(([label, sym, off, span]) => ({ label, base: (val.get(sym) ?? 0) + off, span }));
}

/** extracts a commit archive into `dst` without shell interpolation */
function extractArchive(sha: string, dst: string): void {
  const arch = spawnSync("git", ["archive", sha], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  if (arch.status !== 0) throw new Error(`git archive ${sha} failed: ${arch.stderr.toString()}`);
  const untar = spawnSync("tar", ["-x", "-C", dst], { input: arch.stdout });
  if (untar.status !== 0) throw new Error(`tar extract ${sha} failed: ${untar.stderr.toString()}`);
}

const t0 = performance.now();
const scratchDir = join(root, "tmp", `compare-${process.pid}`);
mkdirSync(scratchDir, { recursive: true });
const asc = join(root, "node_modules", ".bin", "asc");
const needStats = Boolean(pgnPath);

try {
  const built = refs.map((ref) => {
    const sha = resolveSha(ref);
    const wasmPath = join(scratchDir, `${sha}.wasm`);
    const statsWasmPath = needStats ? join(scratchDir, `${sha}-stats.wasm`) : null;
    const slots = needStats ? parseSlots(sha) : [];
    const needBuild = !existsSync(wasmPath) || (statsWasmPath !== null && !existsSync(statsWasmPath));
    if (needBuild) {
      const srcDir = join(scratchDir, `src-${sha}`);
      rmSync(srcDir, { recursive: true, force: true });
      mkdirSync(srcDir, { recursive: true });
      try {
        extractArchive(sha, srcDir);
        symlinkSync(join(root, "node_modules"), join(srcDir, "node_modules"));
        const r1 = spawnSync(asc, ["engines/ratchet/index.ts", "-o", wasmPath, ...ASC_FLAGS], {
          cwd: srcDir,
          encoding: "utf8",
        });
        if (r1.status !== 0) throw new Error(`asc normal ${sha} failed:\n${r1.stderr}`);
        if (statsWasmPath) {
          const r2 = spawnSync(
            asc,
            ["engines/ratchet/stats.ts", "-o", statsWasmPath, ...ASC_FLAGS, "--use", "STATS=1"],
            {
              cwd: srcDir,
              encoding: "utf8",
            },
          );
          if (r2.status !== 0) throw new Error(`asc stats ${sha} failed:\n${r2.stderr}`);
        }
      } finally {
        rmSync(srcDir, { recursive: true, force: true });
      }
    }
    console.error(`  built ${ref} (${sha})`);
    return { ref, sha, wasmPath, statsWasmPath, slots };
  });

  const benchFens = readFileSync(join(root, "bench", "positions.txt"), "utf8")
    .trim()
    .split("\n")
    .map((l) => l.split("|")[1]);

  const lowPhaseFens = phasePath
    ? readFileSync(phasePath, "utf8")
        .trim()
        .split("\n")
        .filter((l) => l.trim().length > 0 && !l.startsWith("#"))
        .map((l) => (l.includes("|") ? l.split("|")[1] : l.trim()))
    : [];

  const positions: GamePos[] = [];
  if (pgnPath) {
    const rawGames = splitGames(readFileSync(pgnPath, "utf8"));
    const chosen: string[] = [];
    for (let i = skipGames; i < rawGames.length && chosen.length < numGames; i += strideGames) {
      if (rawGames[i].trim()) chosen.push(rawGames[i]);
    }
    const parser = await Engine.load(built[0].wasmPath);
    const parsedGames = parseGames(chosen, {
      setPosition: (fen, moves) => parser.setPosition(fen, moves),
      legalUci: () => parser.legalMoves().map(moveToUci),
    });
    for (const g of parsedGames) {
      const from = Math.max(
        0,
        g.comments.findIndex((c) => c !== "book"),
      );
      const end = Math.min(from + pliesPerGame, g.moves.length);
      for (let k = from; k < end; k++) {
        positions.push({ fen: g.fen, moves: g.moves.slice(0, k), cleared: k === from });
      }
    }
  }

  console.error(`Evaluating ${built.length} refs in parallel...`);
  const results = await Promise.all(
    built.map(
      (b) =>
        new Promise<RefResult>((resolve, reject) => {
          const payload: WorkerPayload = {
            ref: b.ref,
            sha: b.sha,
            wasmPath: b.wasmPath,
            statsWasmPath: b.statsWasmPath,
            slots: b.slots,
            benchFens,
            lowPhaseFens,
            positions,
            keptDepth,
            keptNodes,
            keptHash,
          };
          const w = new Worker(new URL(import.meta.url), { workerData: payload });
          w.on("message", (msg: RefResult) => resolve(msg));
          w.on("error", reject);
        }),
    ),
  );

  const pct = (a: number, b: number) => ((a - b) / Math.max(1, b)) * 100;
  const fmt = (v: number, d = 2, suf = "") => `${v >= 0 ? "+" : ""}${v.toFixed(d)}${suf}`;
  const base = results[0];
  const md: string[] = [];
  md.push(`# Kept-Table Counter Read vs \`${base.ref}\` (\`${base.sha}\`)`);
  md.push("");

  const parts: string[] = [`Elapsed: ${((performance.now() - t0) / 1000).toFixed(1)}s.`];
  parts.push(`Cold bench12 (HASH 16)${phasePath ? " & lowPh14 (HASH 16)" : ""}.`);
  if (positions.length > 0) {
    parts.push(
      `Kept game lines (${positions.length} positions, HASH ${keptHash}, d${keptDepth} parity, ${keptNodes} nodes).`,
    );
  }
  md.push(parts.join(" "));
  md.push("");

  if (base.counters && base.keptDepthNodes !== null && base.keptAvgDepth !== null) {
    const bc = base.counters;
    const baseNotImp = (100 * bc.LMR_NOIMP.hits) / Math.max(1, bc.LMR_NOIMP.count);
    const baseRes = (100 * bc.LMR_RES.hits) / Math.max(1, bc.LMR_RES.count);
    const baseAvgR = bc.LMR_Q.sum / Math.max(1, bc.LMR_Q.count);
    const baseHp = (100 * bc.HIST_PRN.hits) / Math.max(1, bc.HIST_PRN.count);
    const baseCutQ = bc.CUT_Q.sum / Math.max(1, bc.CUT_Q.count);

    const lowTxt = base.lowPh14 !== null ? `, lowPh14 \`${base.lowPh14.toLocaleString()}\`` : "";
    md.push(
      `Base \`${base.sha}\`: bench12 \`${base.bench12.toLocaleString()}\`${lowTxt}, ` +
        `d${keptDepth} \`${base.keptDepthNodes.toLocaleString()}\`, ` +
        `depth \`${base.keptAvgDepth.toFixed(3)}\`, notImp \`${baseNotImp.toFixed(2)}%\`, ` +
        `resRate \`${baseRes.toFixed(2)}%\`, avgR \`${baseAvgR.toFixed(3)}\`, ` +
        `HP% \`${baseHp.toFixed(2)}%\`, cutQ \`${baseCutQ.toFixed(3)}\`.`,
    );
    md.push("");

    const headCols = [
      "arm",
      "sha",
      "bench12 ΔN",
      ...(base.lowPh14 !== null ? ["lowPh14 ΔN"] : []),
      `d${keptDepth} ΔN`,
      "ΔD",
      "notImp% Δ",
      "resRate Δ",
      "avgR Δ",
      "cutQ Δ",
      "HP% Δ",
      "SEE_Q calls",
      "NMP_CUT",
      "RFP",
      "RAZOR reach",
      "RAZOR_CUT",
      "FUT",
      "LMP",
    ];
    md.push(`| ${headCols.join(" | ")} |`);
    md.push(
      `|---|---|${headCols
        .slice(2)
        .map(() => "---:")
        .join("|")}|`,
    );

    for (const r of results.slice(1)) {
      const c = r.counters!;
      const notImp = (100 * c.LMR_NOIMP.hits) / Math.max(1, c.LMR_NOIMP.count);
      const res = (100 * c.LMR_RES.hits) / Math.max(1, c.LMR_RES.count);
      const avgR = c.LMR_Q.sum / Math.max(1, c.LMR_Q.count);
      const hp = (100 * c.HIST_PRN.hits) / Math.max(1, c.HIST_PRN.count);
      const cutQ = c.CUT_Q.sum / Math.max(1, c.CUT_Q.count);
      const row = [
        r.ref,
        `\`${r.sha}\``,
        fmt(pct(r.bench12, base.bench12), 2, "%"),
        ...(base.lowPh14 !== null && r.lowPh14 !== null ? [fmt(pct(r.lowPh14, base.lowPh14), 2, "%")] : []),
        fmt(pct(r.keptDepthNodes!, base.keptDepthNodes), 2, "%"),
        fmt(r.keptAvgDepth! - base.keptAvgDepth, 3),
        fmt(notImp - baseNotImp, 2),
        fmt(res - baseRes, 2),
        fmt(avgR - baseAvgR, 3),
        fmt(cutQ - baseCutQ, 3),
        fmt(hp - baseHp, 2),
        fmt(pct(c.SEE_Q.count, bc.SEE_Q.count), 1, "%"),
        fmt(pct(c.NMP_CUT.hits, bc.NMP_CUT.hits), 1, "%"),
        fmt(pct(c.RFP.hits, bc.RFP.hits), 1, "%"),
        fmt(pct(c.RAZOR.count, bc.RAZOR.count), 1, "%"),
        fmt(pct(c.RAZOR_CUT.hits, bc.RAZOR_CUT.hits), 1, "%"),
        fmt(pct(c.FUT.hits, bc.FUT.hits), 1, "%"),
        fmt(pct(c.LMP.hits, bc.LMP.hits), 1, "%"),
      ];
      md.push(`| ${row.join(" | ")} |`);
    }
  } else {
    const lowTxt = base.lowPh14 !== null ? `, lowPh14 \`${base.lowPh14.toLocaleString()}\`` : "";
    md.push(`Base \`${base.sha}\`: bench12 \`${base.bench12.toLocaleString()}\`${lowTxt}.`);
    md.push("");
    const headCols = ["arm", "sha", "bench12 ΔN", ...(base.lowPh14 !== null ? ["lowPh14 ΔN"] : [])];
    md.push(`| ${headCols.join(" | ")} |`);
    md.push(
      `|---|---|${headCols
        .slice(2)
        .map(() => "---:")
        .join("|")}|`,
    );
    for (const r of results.slice(1)) {
      const row = [
        r.ref,
        `\`${r.sha}\``,
        fmt(pct(r.bench12, base.bench12), 2, "%"),
        ...(base.lowPh14 !== null && r.lowPh14 !== null ? [fmt(pct(r.lowPh14, base.lowPh14), 2, "%")] : []),
      ];
      md.push(`| ${row.join(" | ")} |`);
    }
  }

  const text = `${md.join("\n")}\n`;
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, text);
  }
  console.log(text);
} finally {
  rmSync(scratchDir, { recursive: true, force: true });
}
