/**
 * Post-fit live-eval sanity probe over quiet and search-consumed (RFP) strata using own-search labels
 * (`<artifacts>/runs/hce-reads/eval-probe-67c8bf4/` or `--probe-dir`). Compares a base and candidate
 * `ratchet-stats.wasm` (auto-detecting each build's `unitsPerCp`, so cross-era 4-unit vs 1-unit diffs work
 * directly) across game-result (`orig_res`) and own 8k-node search labels (`hce8k`, `net8k`), phase bands,
 * target slices (`has_passer`, `high_ks`, `noq_rooks`, `end_1wing`), and per-subsystem `E_SUB_*` isolation
 * (`base + dSub` vs `cand - dSub`) to expose quiet-vs-search divergence, `rfp_veto` blowups, and cancellation.
 *
 *   bun tools/psqt/search-probe.ts --base <base-stats.wasm> [--cand <cand-stats.wasm>]
 *       [--probe-dir <dir>] [--k <K>] [--base-units <N>] [--cand-units <N>]
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { optionalEnv } from "../../bench/local-env.ts";
import * as slots from "../../engines/ratchet/stats-slots.ts";
import { Engine } from "../../host/wasm.ts";
import { PHASE_MAX, RECORD, blankPieces, boardOf } from "./records.ts";

const root = join(import.meta.dirname, "../..");

const SUB_NAMES: readonly string[] = [
  "psq",
  "pawns",
  "shelter",
  "passers",
  "mobility",
  "pieces",
  "space",
  "threats",
  "ks",
];

function isWhole(branch: number): boolean {
  return (
    branch === slots.B_NO_PAWNS_MINOR ||
    branch === slots.B_NO_PAWNS_GRADED ||
    branch === slots.B_WRONG_BISHOP ||
    branch === slots.B_FORTRESS
  );
}

function isSpecial(branch: number): boolean {
  return branch === slots.B_DRAWN || branch === slots.B_KPK || branch === slots.B_KNNKP || branch === slots.B_KBNK;
}

function sigK(cp: number, k: number): number {
  return 1 / (1 + Math.pow(10, (-k * cp) / 400));
}

function fitBestK(idx: number[], evals: Float64Array, targets: Float64Array): { k: number; mse: number } {
  let lo = 0.2;
  let hi = 2.6;
  const mseAt = (k: number): number => {
    let s = 0;
    for (let j = 0; j < idx.length; j++) {
      const i = idx[j];
      const d = sigK(evals[i], k) - targets[i];
      s += d * d;
    }
    return s / idx.length;
  };
  for (let it = 0; it < 40; it++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (mseAt(m1) < mseAt(m2)) hi = m2;
    else lo = m1;
  }
  const k = 0.5 * (lo + hi);
  return { k, mse: mseAt(k) };
}

function defaultProbeDir(): string {
  const artifacts = optionalEnv("ARTIFACTS");
  if (!artifacts) throw new Error("pass --probe-dir <dir> or set ARTIFACTS in tools/local.env");
  const candidates = [
    join(artifacts, "runs/hce-reads/eval-probe-67c8bf4"),
    join(artifacts, "runs/hce-reads/hce62-quiet-filter"),
    join(artifacts, "scratch/hce62-quiet-filter"),
  ];
  for (const dir of candidates) if (existsSync(join(dir, "all.pos"))) return dir;
  throw new Error(`probe dataset not found in ${candidates.join(", ")}`);
}

const FLAG_PASSER = 1;
const FLAG_NOQ_ROOKS = 2;
const FLAG_END_1WING = 4;

/** computes board-level diagnostic tags (passers, queenless rook endgame, one-wing endgame) and piece count */
function boardTags(board: Uint8Array): { count: number; flags: number } {
  let count = 0;
  let wQ = 0;
  let bQ = 0;
  let wR = 0;
  let bR = 0;
  let pawnFiles = 0;
  const wMaxRank = new Int8Array(8).fill(-1);
  const bMinRank = new Int8Array(8).fill(8);
  const wPawns: number[] = [];
  const bPawns: number[] = [];
  for (let s = 0; s < 64; s++) {
    const p = board[s];
    if (!p) continue;
    count++;
    const t = p & 7;
    const c = (p & 8) >>> 3;
    if (t === 1) {
      const f = s & 7;
      const r = s >> 3;
      pawnFiles |= 1 << f;
      if (c === 0) {
        wPawns.push(s);
        if (r > wMaxRank[f]) wMaxRank[f] = r;
      } else {
        bPawns.push(s);
        if (r < bMinRank[f]) bMinRank[f] = r;
      }
    } else if (t === 4) {
      if (c === 0) wR++;
      else bR++;
    } else if (t === 5) {
      if (c === 0) wQ++;
      else bQ++;
    }
  }
  let hasPasser = false;
  for (let i = 0; i < wPawns.length && !hasPasser; i++) {
    const f = wPawns[i] & 7;
    const r = wPawns[i] >> 3;
    let blocked = false;
    for (let df = -1; df <= 1; df++) {
      const nf = f + df;
      if (nf >= 0 && nf < 8 && bMinRank[nf] < 8 && bMinRank[nf] > r) {
        // check exact enemy pawns ahead on adjacent/same file
        for (let j = 0; j < bPawns.length; j++) {
          if ((bPawns[j] & 7) === nf && bPawns[j] >> 3 > r) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked) break;
    }
    if (!blocked) hasPasser = true;
  }
  for (let i = 0; i < bPawns.length && !hasPasser; i++) {
    const f = bPawns[i] & 7;
    const r = bPawns[i] >> 3;
    let blocked = false;
    for (let df = -1; df <= 1; df++) {
      const nf = f + df;
      if (nf >= 0 && nf < 8 && wMaxRank[nf] >= 0 && wMaxRank[nf] < r) {
        for (let j = 0; j < wPawns.length; j++) {
          if ((wPawns[j] & 7) === nf && wPawns[j] >> 3 < r) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked) break;
    }
    if (!blocked) hasPasser = true;
  }
  let flags = 0;
  if (hasPasser) flags |= FLAG_PASSER;
  if (wQ === 0 && bQ === 0 && wR + bR > 0) flags |= FLAG_NOQ_ROOKS;
  const qsSide = (pawnFiles & 0x0f) !== 0;
  const ksSide = (pawnFiles & 0xf0) !== 0;
  if (count <= 14 && pawnFiles !== 0 && qsSide !== ksSide) flags |= FLAG_END_1WING;
  return { count, flags };
}

interface ProbeMeta {
  rows: number;
  commit?: string;
  date?: string;
  coreCols: string[];
  stratumNames: string[];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const basePath = opt("--base");
  const candPath = opt("--cand") ?? join(root, "build/ratchet-stats.wasm");
  if (!basePath) {
    console.error(
      "usage: bun tools/psqt/search-probe.ts --base <base-stats.wasm> [--cand <cand-stats.wasm>] " +
        "[--probe-dir <dir>] [--k <K>] [--base-units <N>] [--cand-units <N>]",
    );
    process.exit(1);
  }
  const probeDir = opt("--probe-dir") ?? defaultProbeDir();
  const mapJson = JSON.parse(readFileSync(join(root, "tools/texel/maps/ratchet.json"), "utf8")) as { k?: number };
  const K = Number(opt("--k") ?? mapJson.k ?? 1.022);

  const meta = JSON.parse(readFileSync(join(probeDir, "meta.json"), "utf8")) as ProbeMeta;
  const col = (name: string) => {
    const i = meta.coreCols.indexOf(name);
    if (i < 0) throw new Error(`search-probe: missing column ${name} in ${probeDir}/meta.json`);
    return i;
  };
  const C = meta.coreCols.length;
  const rowsBuf = readFileSync(join(probeDir, "rows.f32"));
  const rows = new Float32Array(rowsBuf.buffer, rowsBuf.byteOffset, rowsBuf.byteLength / 4);
  const posBuf = readFileSync(join(probeDir, "all.pos"));
  const N = meta.rows;

  const base = await Engine.load(basePath);
  const cand = await Engine.load(candPath);
  const bUnits = Number(opt("--base-units") ?? base.unitsPerCp());
  const cUnits = Number(opt("--cand-units") ?? cand.unitsPerCp());
  const wB = (e: number) => base.stats.statScratch(slots.X_EVAL + e);
  const wC = (e: number) => cand.stats.statScratch(slots.X_EVAL + e);

  const bEv = new Float64Array(N);
  const cEv = new Float64Array(N);
  const bSub = Array.from({ length: slots.E_SUB_COUNT }, () => new Float64Array(N));
  const cSub = Array.from({ length: slots.E_SUB_COUNT }, () => new Float64Array(N));
  const pCount = new Uint8Array(N);
  const bFlags = new Uint8Array(N);
  const highKs = new Uint8Array(N);
  const board = new Uint8Array(64);
  const pieces = blankPieces();

  for (let i = 0; i < N; i++) {
    const side = boardOf(posBuf, i * RECORD, pieces, board);
    const bt = boardTags(board);
    pCount[i] = bt.count;
    bFlags[i] = bt.flags;

    base.setBoard(board, side, 0, -1, 0, 1);
    cand.setBoard(board, side, 0, -1, 0, 1);
    const bU = base.evaluateUnits();
    const cU = cand.evaluateUnits();
    bEv[i] = (side ? -bU : bU) / bUnits;
    cEv[i] = (side ? -cU : cU) / cUnits;

    const bBranch = wB(slots.E_BRANCH);
    const cBranch = wC(slots.E_BRANCH);
    const bPhase = wB(slots.E_PHASE);
    const cPhase = wC(slots.E_PHASE);
    const bScale = wB(slots.E_SCALE) / 256;
    const cScale = wC(slots.E_SCALE) / 256;
    const bMgF = isSpecial(bBranch) ? 0 : (isWhole(bBranch) ? bScale : 1) * (bPhase / PHASE_MAX);
    const bEgF = isSpecial(bBranch) ? 0 : bScale * ((PHASE_MAX - bPhase) / PHASE_MAX);
    const cMgF = isSpecial(cBranch) ? 0 : (isWhole(cBranch) ? cScale : 1) * (cPhase / PHASE_MAX);
    const cEgF = isSpecial(cBranch) ? 0 : cScale * ((PHASE_MAX - cPhase) / PHASE_MAX);

    for (let s = 0; s < slots.E_SUB_COUNT; s++) {
      const off = slots.E_SUB_BASE + s * 4;
      const bMg = wB(off) - wB(off + 2);
      const bEg = wB(off + 1) - wB(off + 3);
      const cMg = wC(off) - wC(off + 2);
      const cEg = wC(off + 1) - wC(off + 3);
      bSub[s][i] = (bMg * bMgF + bEg * bEgF) / bUnits;
      cSub[s][i] = (cMg * cMgF + cEg * cEgF) / cUnits;
    }
    if (Math.abs(bSub[slots.E_SUB_KING_SAFETY][i]) >= 50 || Math.abs(cSub[slots.E_SUB_KING_SAFETY][i]) >= 50) {
      highKs[i] = 1;
    }
  }

  const cStratum = col("stratum");
  const cOrigRes = col("orig_res");
  const cHce8k = col("hce8k_cp");
  const cHceMate = col("hce8k_mate");
  const cHceNoisy = col("hce8k_noisy");
  const cNet8k = col("net8k_cp");
  const cNetMate = col("net8k_mate");

  const tRes = new Float64Array(N);
  const tHce = new Float64Array(N);
  const tNet = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const off = i * C;
    tRes[i] = rows[off + cOrigRes];
    tHce[i] = sigK(rows[off + cHce8k], K);
    tNet[i] = sigK(rows[off + cNet8k], K);
  }

  const sel = (pred: (i: number, st: string) => boolean): number[] => {
    const out: number[] = [];
    for (let i = 0; i < N; i++) {
      const st = meta.stratumNames[rows[i * C + cStratum]];
      if (pred(i, st)) out.push(i);
    }
    return out;
  };
  const okHce = (i: number) => !rows[i * C + cHceMate] && Math.abs(rows[i * C + cHce8k]) <= 2000;
  const okNet = (i: number) => !rows[i * C + cNetMate] && Math.abs(rows[i * C + cNet8k]) <= 2000;

  const idxResQuiet = sel((i, s) => !s.startsWith("rfp_") && rows[i * C + cOrigRes] >= 0);
  const idxHceQuiet = sel((i, s) => !s.startsWith("rfp_") && okHce(i));
  const idxNetQuiet = sel((i, s) => !s.startsWith("rfp_") && okNet(i));
  const idxHceRfp = sel((i, s) => s.startsWith("rfp_") && okHce(i));
  const idxNetRfp = sel((i, s) => s.startsWith("rfp_") && okNet(i));
  const idxHceRfpQuiet = sel((i, s) => s.startsWith("rfp_") && okHce(i) && !rows[i * C + cHceNoisy]);
  const idxHceRfpNoisy = sel((i, s) => s.startsWith("rfp_") && okHce(i) && Boolean(rows[i * C + cHceNoisy]));
  const idxHceVeto = sel((i, s) => s === "rfp_veto" && okHce(i));
  const idxNetVeto = sel((i, s) => s === "rfp_veto" && okNet(i));

  const slices: Array<[string, number[], Float64Array]> = [
    ["res:quiet_all", idxResQuiet, tRes],
    ["res:gen3_valid", sel((_, s) => s === "gen3_valid"), tRes],
    ["res:eg_valid", sel((_, s) => s === "eg_valid"), tRes],
    ["res:da2_valid", sel((_, s) => s === "da2_valid"), tRes],
    ["res:cw5_valid", sel((_, s) => s === "cw5_valid"), tRes],
    ["hce8k:quiet_all", idxHceQuiet, tHce],
    ["hce8k:cw5_valid", sel((i, s) => s === "cw5_valid" && okHce(i)), tHce],
    ["hce8k:rfp_all", idxHceRfp, tHce],
    ["hce8k:rfp:quiet", idxHceRfpQuiet, tHce],
    ["hce8k:rfp:noisy", idxHceRfpNoisy, tHce],
    ["hce8k:rfp_both", sel((i, s) => s === "rfp_both" && okHce(i)), tHce],
    ["hce8k:rfp_veto", idxHceVeto, tHce],
    ["hce8k:rfp_add", sel((i, s) => s === "rfp_add" && okHce(i)), tHce],
    ["hce8k:rfp_uncut", sel((i, s) => s === "rfp_uncut" && okHce(i)), tHce],
    ["net8k:quiet_all", idxNetQuiet, tNet],
    ["net8k:rfp_all", idxNetRfp, tNet],
    ["net8k:rfp_veto", idxNetVeto, tNet],
    ["net8k:Open>=26", sel((i) => okNet(i) && pCount[i] >= 26), tNet],
    ["net8k:Mid19-25", sel((i) => okNet(i) && pCount[i] >= 19 && pCount[i] <= 25), tNet],
    ["net8k:Late13-18", sel((i) => okNet(i) && pCount[i] >= 13 && pCount[i] <= 18), tNet],
    ["net8k:End<=12", sel((i) => okNet(i) && pCount[i] <= 12), tNet],
    ["net8k:has_passer", sel((i) => okNet(i) && (bFlags[i] & FLAG_PASSER) !== 0), tNet],
    ["net8k:high_ks", sel((i) => okNet(i) && highKs[i] === 1), tNet],
    ["net8k:noq_rooks", sel((i) => okNet(i) && (bFlags[i] & FLAG_NOQ_ROOKS) !== 0), tNet],
    ["net8k:end_1wing", sel((i) => okNet(i) && (bFlags[i] & FLAG_END_1WING) !== 0), tNet],
  ];

  const warnings: string[] = [];
  const tag = meta.commit ? ` probe=${meta.commit}(${meta.date ?? "?"})` : "";
  console.log(`search-probe: base=${basePath}(u=${bUnits}) cand=${candPath}(u=${cUnits}) K=${K} rows=${N}${tag}`);
  console.log("\nQuiet vs search-consumed strata (WDL MSE x1e-5, negative = cand better):");
  console.log("  slice               N     dPin     dCal      bestK (b->c)    |ev|cp (b->c)  mean|d|");
  for (const [label, idx, tgt] of slices) {
    if (idx.length === 0) continue;
    let bM = 0;
    let cM = 0;
    let bAbs = 0;
    let cAbs = 0;
    let dAbs = 0;
    for (let j = 0; j < idx.length; j++) {
      const i = idx[j];
      const y = tgt[i];
      bM += (sigK(bEv[i], K) - y) ** 2;
      cM += (sigK(cEv[i], K) - y) ** 2;
      bAbs += Math.abs(bEv[i]);
      cAbs += Math.abs(cEv[i]);
      dAbs += Math.abs(cEv[i] - bEv[i]);
    }
    const dPin = ((cM - bM) / idx.length) * 1e5;
    const bk = fitBestK(idx, bEv, tgt);
    const ck = fitBestK(idx, cEv, tgt);
    const dCal = (ck.mse - bk.mse) * 1e5;
    if ((label === "hce8k:rfp_veto" || label === "net8k:rfp_veto") && dPin > 5) {
      warnings.push(`${label} regressed by +${dPin.toFixed(1)} x1e-5 (false-cut danger)`);
    }
    const fmt = (x: number, w: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`.padStart(w);
    const bAvg = (bAbs / idx.length).toFixed(0).padStart(4);
    const cAvg = (cAbs / idx.length).toFixed(0).padStart(4);
    const dAvg = (dAbs / idx.length).toFixed(1).padStart(5);
    console.log(
      `  ${label.padEnd(18)} ${String(idx.length).padStart(5)}  ${fmt(dPin, 7)}  ${fmt(dCal, 7)}` +
        `    ${bk.k.toFixed(3)}->${ck.k.toFixed(3)}    ${bAvg}->${cAvg}    ${dAvg}`,
    );
  }

  // Subsystem isolation & collinear-cancellation audit across all changed E_SUB_* blocks
  const isoSlices: Array<[string, number[], Float64Array]> = [
    ["res:quiet_all", idxResQuiet, tRes],
    ["hce8k:quiet_all", idxHceQuiet, tHce],
    ["net8k:quiet_all", idxNetQuiet, tNet],
    ["hce8k:rfp_all", idxHceRfp, tHce],
    ["net8k:rfp_all", idxNetRfp, tNet],
    ["hce8k:rfp_veto", idxHceVeto, tHce],
    ["net8k:rfp_veto", idxNetVeto, tNet],
  ];
  console.log("\nSubsystem isolation & cancellation audit (subsystems with mean |dSub| >= 0.5 cp):");
  console.log("  sub        slice              dTotal  dSubOnly  dRestOnly  |bSub|->|cSub|  mean|dSub|");
  let shownSubs = 0;
  for (let s = 0; s < slots.E_SUB_COUNT; s++) {
    let meanMove = 0;
    for (let i = 0; i < N; i++) meanMove += Math.abs(cSub[s][i] - bSub[s][i]);
    meanMove /= N;
    if (meanMove < 0.5) continue;
    shownSubs++;
    for (const [label, idx, tgt] of isoSlices) {
      if (idx.length === 0) continue;
      let bM = 0;
      let cM = 0;
      let sM = 0;
      let rM = 0;
      let bAbs = 0;
      let cAbs = 0;
      let dAbs = 0;
      for (let j = 0; j < idx.length; j++) {
        const i = idx[j];
        const y = tgt[i];
        const dSub = cSub[s][i] - bSub[s][i];
        bM += (sigK(bEv[i], K) - y) ** 2;
        cM += (sigK(cEv[i], K) - y) ** 2;
        sM += (sigK(bEv[i] + dSub, K) - y) ** 2;
        rM += (sigK(cEv[i] - dSub, K) - y) ** 2;
        bAbs += Math.abs(bSub[s][i]);
        cAbs += Math.abs(cSub[s][i]);
        dAbs += Math.abs(dSub);
      }
      const dTot = ((cM - bM) / idx.length) * 1e5;
      const dSubOnly = ((sM - bM) / idx.length) * 1e5;
      const dRestOnly = ((rM - bM) / idx.length) * 1e5;
      const cross = dSubOnly + dRestOnly - dTot;
      const cancel = cross >= 6 && Math.max(dSubOnly, dRestOnly) >= 2;
      const vetoRegr = (label === "hce8k:rfp_veto" || label === "net8k:rfp_veto") && dSubOnly > 10;
      const tags = `${cancel ? ` [CANCEL +${cross.toFixed(1)}]` : ""}${vetoRegr ? " [VETO-REGR]" : ""}`;
      if (cancel) {
        warnings.push(
          `${SUB_NAMES[s]} on ${label}: collinear cancellation +${cross.toFixed(1)} ` +
            `(dTot=${dTot.toFixed(1)}, dSub=${dSubOnly.toFixed(1)}, dRest=${dRestOnly.toFixed(1)})`,
        );
      }
      if (vetoRegr) {
        warnings.push(`${SUB_NAMES[s]} on ${label}: dSubOnly +${dSubOnly.toFixed(1)} x1e-5`);
      }
      const fmt = (x: number, w: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`.padStart(w);
      const bAvg = (bAbs / idx.length).toFixed(1).padStart(5);
      const cAvg = (cAbs / idx.length).toFixed(1).padStart(5);
      const dAvg = (dAbs / idx.length).toFixed(1).padStart(5);
      console.log(
        `  ${SUB_NAMES[s].padEnd(10)} ${label.padEnd(16)}  ${fmt(dTot, 7)}   ${fmt(dSubOnly, 7)}` +
          `    ${fmt(dRestOnly, 7)}   ${bAvg}->${cAvg}     ${dAvg}${tags}`,
      );
    }
  }
  if (shownSubs === 0) console.log("  no subsystem moved by >= 0.5 cp");

  console.log(`\nConfound summary (${warnings.length} flags):`);
  if (warnings.length === 0) console.log("  none");
  else for (const w of warnings) console.log(`  - ${w}`);
}

await main();
