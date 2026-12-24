/**
 * Multi-arm, multi-rung offline ledger and Regime-1 shadow ladder runner and diff reporter.
 *
 * Runs `bench/read.ts --mode lines --ledger` over a sequence of node budgets (`100k,300k,600k` by default, with
 * rung-matched hash sizes and shadow sampling rates) for each named arm, enforces exact normal-vs-shadow parity,
 * skips already-completed rung directories unless `--force`, and renders one unified Markdown comparison table
 * covering invariants, root depth, tree anatomy, Regime-1 shadow prices (including `NMP` and `PROBCUT`),
 * `FUTILITY` depth/phase slices, and correction-table warmth.
 *
 * Usage:
 *   bun bench/ladder.ts --out <dir> --pgn <file> [--rungs 100k,300k,600k] [--games 48] [--ply-step 2]
 *     [--workers 12] [--shadow-cap 2048] [--shadow-sites 0x3ff] [--force] [--compare-only]
 *     --arm <name>=<normal.wasm>:<shadow.wasm> [--arm ...]
 *
 * An arm argument may also be `--arm <name>=<dir>` (resolving `<dir>/<name>.wasm` and `<dir>/<name>-shadow.wasm`)
 * or `--arm <name>` (resolving `build/ratchet.wasm` and `build/ratchet-shadow.wasm`). The first arm is the baseline.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import * as S from "../engines/ratchet/stats-slots.ts";
import { root } from "./common.ts";
import type { LedgerData } from "./ledger-core.ts";

// ─── Types and rung defaults ────────────────────────────────────────────────

interface RungSpec {
  label: string;
  nodes: number;
  hash: number;
  shadowRate: number;
}

interface ArmSpec {
  name: string;
  normalWasm: string;
  shadowWasm: string;
}

interface SlotCount {
  count: number;
  hits: number;
  sum: number;
}

interface ShadowAgg {
  n: number;
  capped: number;
  absorbed: number;
  errors: number;
  severe: number;
  nodes: number;
  bp: number;
}

interface RungMetrics {
  searches: number;
  nodes: number;
  meanDepth: number;
  shadowNodes: number;
  invLmr: string;
  invPre: string;
  invSe: string;
  shOrph: number;
  qsPct: number;
  resPct: number;
  resCutPct: number;
  beatPct: number;
  deeperBeatPct: number;
  meanR: number;
  atCapPct: number;
  clampPct: number;
  futPer1kN: number;
  rfpPct: number;
  nmpCutPct: number;
  pcCutPct: number;
  ttHitPct: number;
  warmPct: number;
  corrValAbs: number;
  pawnCorrAbs: number;
  shAll: ShadowAgg;
  shBySite: Map<number, ShadowAgg>;
  futByDepth: ShadowAgg[];
  futByPhase: ShadowAgg[];
}

const DEFAULT_RUNGS: Record<string, RungSpec> = {
  "25k": { label: "25k", nodes: 25_000, hash: 16, shadowRate: 63 },
  "100k": { label: "100k", nodes: 100_000, hash: 16, shadowRate: 127 },
  "300k": { label: "300k", nodes: 300_000, hash: 32, shadowRate: 255 },
  "600k": { label: "600k", nodes: 600_000, hash: 32, shadowRate: 511 },
  "1.6m": { label: "1.6M", nodes: 1_600_000, hash: 128, shadowRate: 1023 },
};

function parseRung(tok: string): RungSpec {
  const key = tok.trim().toLowerCase();
  if (DEFAULT_RUNGS[key]) return DEFAULT_RUNGS[key];
  const m = /^(\d+(?:\.\d+)?)([km])?$/i.exec(key);
  if (!m) throw new Error(`Invalid rung "${tok}": expected e.g. 100k, 300k, 600k, 1.6M`);
  const mult = m[2] === "m" ? 1_000_000 : m[2] === "k" ? 1_000 : 1;
  const nodes = Math.round(Number(m[1]) * mult);
  const hash = nodes >= 1_000_000 ? 128 : nodes >= 250_000 ? 32 : 16;
  const shadowRate = nodes >= 1_000_000 ? 1023 : nodes >= 500_000 ? 511 : nodes >= 250_000 ? 255 : 127;
  return { label: tok.trim(), nodes, hash, shadowRate };
}

function parseArm(spec: string): ArmSpec {
  const eq = spec.indexOf("=");
  if (eq < 0) {
    return {
      name: spec,
      normalWasm: join(root, "build/ratchet.wasm"),
      shadowWasm: join(root, "build/ratchet-shadow.wasm"),
    };
  }
  const name = spec.slice(0, eq);
  const rhs = spec.slice(eq + 1);
  const colon = rhs.indexOf(":");
  if (colon >= 0) {
    return { name, normalWasm: rhs.slice(0, colon), shadowWasm: rhs.slice(colon + 1) };
  }
  return { name, normalWasm: join(rhs, `${name}.wasm`), shadowWasm: join(rhs, `${name}-shadow.wasm`) };
}

// ─── Ledger extraction ──────────────────────────────────────────────────────

function emptySh(): ShadowAgg {
  return { n: 0, capped: 0, absorbed: 0, errors: 0, severe: 0, nodes: 0, bp: 0 };
}

function addSh(
  dst: ShadowAgg,
  src: {
    n: number;
    capped: number;
    absorbed: number;
    errors: number;
    severeErrors: number;
    shadowNodes: number;
    wdlBpSum: number;
  },
): void {
  dst.n += src.n;
  dst.capped += src.capped;
  dst.absorbed += src.absorbed;
  dst.errors += src.errors;
  dst.severe += src.severeErrors;
  dst.nodes += src.shadowNodes;
  dst.bp += src.wdlBpSum;
}

function slotPrefixSum(counts: Record<string, SlotCount>, prefix: string): { count: number; hits: number } {
  let count = 0;
  let hits = 0;
  for (const [k, v] of Object.entries(counts)) {
    if (k === prefix || k.startsWith(`${prefix}+`)) {
      count += v.count;
      hits += v.hits;
    }
  }
  return { count, hits };
}

function loadRungMetrics(dir: string): RungMetrics {
  const ledger = JSON.parse(readFileSync(join(dir, "ledger-lines.json"), "utf8")) as LedgerData;
  const counts = JSON.parse(readFileSync(join(dir, "counts-lines.json"), "utf8")) as Record<string, SlotCount>;
  const { meta, invariants: inv } = ledger;
  const nodes = Math.max(1, meta.nodes);

  let depthSum = 0;
  let preN = 0;
  let rfpFire = 0;
  let nmpFire = 0;
  let nmpCut = 0;
  let pcCut = 0;
  let corrN = 0;
  let corrWarm = 0;
  let corrValAbs = 0;
  for (const g of ledger.games) {
    depthSum += g.depthSum ?? 0;
    preN += g.preN;
    rfpFire += g.rfpFire;
    nmpFire += g.nmpFire;
    nmpCut += g.nmpCut;
    pcCut += g.probcutCut;
    corrN += g.corrN;
    corrWarm += g.corrWarmNodes;
    corrValAbs += g.corrValAbsTotal;
  }
  const meanDepth = meta.meanDepth ?? (meta.searches > 0 ? depthSum / meta.searches : 0);

  let lmrN = 0;
  let lmrSumR = 0;
  let lmrReduced = 0;
  let lmrBeat = 0;
  let lmrDeeper = 0;
  let lmrAtCap = 0;
  let lmrClamp = 0;
  let lmrResN = 0;
  let lmrResCutN = 0;
  for (const c of ledger.lmr) {
    lmrN += c.n;
    lmrSumR += c.sumR;
    lmrReduced += c.reduced;
    lmrBeat += c.beat;
    lmrDeeper += c.deeper;
    lmrAtCap += c.atCap;
    lmrClamp += c.histClampedPos + c.histClampedNeg;
    lmrResN += c.resN;
    if (c.type === 1) lmrResCutN += c.resN;
  }

  let pawnCorrAbs = 0;
  let stateN = 0;
  for (const st of ledger.state) {
    pawnCorrAbs += st.corrPawnAbs;
    stateN += st.n;
  }

  const shAll = emptySh();
  const shBySite = new Map<number, ShadowAgg>();
  const futByDepth = [emptySh(), emptySh(), emptySh(), emptySh()];
  const futByPhase = [emptySh(), emptySh(), emptySh(), emptySh()];
  for (const c of ledger.shadow) {
    addSh(shAll, c.b);
    let sAgg = shBySite.get(c.site);
    if (!sAgg) {
      sAgg = emptySh();
      shBySite.set(c.site, sAgg);
    }
    addSh(sAgg, c.b);
    if (c.site === S.SH_FUTILITY) {
      if (c.depthBand >= 0 && c.depthBand < 4) addSh(futByDepth[c.depthBand], c.b);
      if (c.phase >= 0 && c.phase < 4) addSh(futByPhase[c.phase], c.b);
    }
  }

  const futSlot = slotPrefixSum(counts, "FUTILITY");
  const ttSlot = slotPrefixSum(counts, "TT_PROBE");
  const invLmr = `${inv.unattributedLmrSum}/${inv.lmrHistMismatch}/${inv.lmrRMismatch}/${inv.lmrResDepthMismatch}`;
  const invPre = `${inv.rfpMismatch}/${inv.razorMismatch}/${inv.nmpMismatch}/${inv.iirMismatch}`;
  const invSe = `${inv.seBetaMismatch}/${inv.seExtMismatch}`;

  return {
    searches: meta.searches,
    nodes: meta.nodes,
    meanDepth,
    shadowNodes: meta.shadowNodes,
    invLmr,
    invPre,
    invSe,
    shOrph: inv.shadowOrphans,
    qsPct: (100 * (nodes - preN)) / nodes,
    resPct: (100 * lmrResN) / nodes,
    resCutPct: (100 * lmrResCutN) / nodes,
    beatPct: lmrReduced > 0 ? (100 * lmrBeat) / lmrReduced : 0,
    deeperBeatPct: lmrBeat > 0 ? (100 * lmrDeeper) / lmrBeat : 0,
    meanR: lmrN > 0 ? lmrSumR / (256 * lmrN) : 0,
    atCapPct: lmrN > 0 ? (100 * lmrAtCap) / lmrN : 0,
    clampPct: lmrN > 0 ? (100 * lmrClamp) / lmrN : 0,
    futPer1kN: (1000 * futSlot.hits) / nodes,
    rfpPct: preN > 0 ? (100 * rfpFire) / preN : 0,
    nmpCutPct: nmpFire > 0 ? (100 * nmpCut) / nmpFire : 0,
    pcCutPct: preN > 0 ? (100 * pcCut) / preN : 0,
    ttHitPct: ttSlot.count > 0 ? (100 * ttSlot.hits) / ttSlot.count : 0,
    warmPct: corrN > 0 ? (100 * corrWarm) / corrN : 0,
    corrValAbs: corrN > 0 ? corrValAbs / corrN : 0,
    pawnCorrAbs: stateN > 0 ? pawnCorrAbs / stateN : 0,
    shAll,
    shBySite,
    futByDepth,
    futByPhase,
  };
}

// ─── Formatting helpers ─────────────────────────────────────────────────────

const bp1k = (s: ShadowAgg) => (s.nodes > 0 ? (1000 * s.bp) / s.nodes : 0);
const bp1m = (s: ShadowAgg, totalNodes: number) => (totalNodes > 0 ? (1_000_000 * s.bp) / totalNodes : 0);
const errPct = (s: ShadowAgg) => {
  const eff = s.n - s.capped - s.absorbed;
  return eff > 0 ? (100 * s.errors) / eff : 0;
};
const capPct = (s: ShadowAgg) => (s.n > 0 ? (100 * s.capped) / s.n : 0);
const s1 = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
const s2 = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;
const s3 = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(3)}`;
const s0 = (x: number) => `${x >= 0 ? "+" : ""}${Math.round(x)}`;

function renderReport(outDir: string, arms: ArmSpec[], rungs: RungSpec[]): string {
  const md: string[] = [];
  const baseName = arms[0].name;
  md.push(`# Multi-Scale Offline Ledger & Shadow Ladder (${rungs.map((r) => r.label).join(" -> ")})`);
  md.push("");
  md.push(`Arms: ${arms.map((a) => `\`${a.name}\``).join(", ")} (deltas relative to \`${baseName}\`).`);
  md.push("");

  const row = (cols: (string | number)[]) => `| ${cols.join(" | ")} |`;

  for (const rung of rungs) {
    const data = new Map<string, RungMetrics>();
    for (const arm of arms) {
      const dir = join(outDir, `${arm.name}-${rung.label}`);
      if (existsSync(join(dir, "ledger-lines.json"))) data.set(arm.name, loadRungMetrics(dir));
    }
    const base = data.get(baseName);
    if (!base) continue;

    const rInfo = `${rung.nodes.toLocaleString()} nodes, HASH ${rung.hash}, shadow 1/${rung.shadowRate + 1}`;
    md.push(`## Rung: \`${rung.label}\` (${rInfo})`);
    md.push("");

    md.push("### 1. Invariants & Root Depth");
    md.push("");
    md.push("| arm | searches | nodes (M) | avgD | ΔavgD | shN/1k | LMR inv | Pre inv | SE inv | shOrph |");
    md.push("|---|---:|---:|---:|---:|---:|---|---|---|---:|");
    for (const arm of arms) {
      const m = data.get(arm.name);
      if (!m) continue;
      const dStr = arm.name === baseName ? "—" : s3(m.meanDepth - base.meanDepth);
      const shRate = ((1000 * m.shadowNodes) / Math.max(1, m.nodes)).toFixed(2);
      md.push(
        row([
          `\`${arm.name}\``,
          m.searches,
          (m.nodes / 1e6).toFixed(1),
          m.meanDepth.toFixed(3),
          dStr,
          shRate,
          m.invLmr,
          m.invPre,
          m.invSe,
          m.shOrph,
        ]),
      );
    }
    md.push("");

    md.push("### 2. Tree Anatomy, Re-Searches, Clamps, and Warmth (Δ vs base)");
    md.push("");
    md.push(
      row([
        "arm",
        "QS%",
        "resN% (Cut%)",
        "beat%",
        "deeper/beat%",
        "meanR",
        "atCap%",
        "clamp%",
        "FUT/1kN",
        "RFP%",
        "NMPcut%",
        "PC%",
        "TT%",
        "warm%",
        "|corr|",
      ]),
    );
    md.push("|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
    for (const arm of arms) {
      const m = data.get(arm.name);
      if (!m) continue;
      if (arm.name === baseName) {
        md.push(
          row([
            `**${arm.name}**`,
            `${m.qsPct.toFixed(2)}%`,
            `${m.resPct.toFixed(2)}% (${m.resCutPct.toFixed(2)}%)`,
            `${m.beatPct.toFixed(2)}%`,
            `${m.deeperBeatPct.toFixed(2)}%`,
            m.meanR.toFixed(3),
            `${m.atCapPct.toFixed(2)}%`,
            `${m.clampPct.toFixed(2)}%`,
            m.futPer1kN.toFixed(1),
            `${m.rfpPct.toFixed(2)}%`,
            `${m.nmpCutPct.toFixed(2)}%`,
            `${m.pcCutPct.toFixed(2)}%`,
            `${m.ttHitPct.toFixed(2)}%`,
            `${m.warmPct.toFixed(2)}%`,
            m.corrValAbs.toFixed(1),
          ]),
        );
      } else {
        md.push(
          row([
            `\`${arm.name}\``,
            `${s2(m.qsPct - base.qsPct)}%`,
            `${s2(m.resPct - base.resPct)}% (${s2(m.resCutPct - base.resCutPct)}%)`,
            `${s2(m.beatPct - base.beatPct)}%`,
            `${s2(m.deeperBeatPct - base.deeperBeatPct)}%`,
            s3(m.meanR - base.meanR),
            `${s2(m.atCapPct - base.atCapPct)}%`,
            `${s2(m.clampPct - base.clampPct)}%`,
            s1(m.futPer1kN - base.futPer1kN),
            `${s2(m.rfpPct - base.rfpPct)}%`,
            `${s2(m.nmpCutPct - base.nmpCutPct)}%`,
            `${s2(m.pcCutPct - base.pcCutPct)}%`,
            `${s2(m.ttHitPct - base.ttHitPct)}%`,
            `${s2(m.warmPct - base.warmPct)}%`,
            s1(m.corrValAbs - base.corrValAbs),
          ]),
        );
      }
    }
    md.push("");

    md.push("### 3. Regime-1 Shadow Error Price (`bp/1k saved nodes` and `bp/1M total nodes`, Δ vs base)");
    md.push("");
    md.push(
      "| arm | ALL bp/1k | ALL bp/1M | ALL err% | RFP | RAZOR | NMP (cap%) | PROBCUT (cap%) | FUT | SEE_Q | SEE_N |",
    );
    md.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
    const shSite = (m: RungMetrics, id: number) => m.shBySite.get(id) ?? emptySh();
    const sBp = (m: RungMetrics, id: number) => Math.round(bp1k(shSite(m, id)));
    const dBp = (m: RungMetrics, id: number) => s0(bp1k(shSite(m, id)) - bp1k(shSite(base, id)));
    for (const arm of arms) {
      const m = data.get(arm.name);
      if (!m) continue;
      const nmp = shSite(m, S.SH_NMP);
      const pc = shSite(m, S.SH_PROBCUT);
      if (arm.name === baseName) {
        md.push(
          row([
            `**${arm.name}**`,
            Math.round(bp1k(m.shAll)),
            Math.round(bp1m(m.shAll, m.nodes)),
            `${errPct(m.shAll).toFixed(2)}%`,
            sBp(m, S.SH_RFP),
            sBp(m, S.SH_RAZOR),
            `${Math.round(bp1k(nmp))} (${capPct(nmp).toFixed(0)}%)`,
            `${Math.round(bp1k(pc))} (${capPct(pc).toFixed(0)}%)`,
            sBp(m, S.SH_FUTILITY),
            sBp(m, S.SH_SEE_QUIET),
            sBp(m, S.SH_SEE_NOISY),
          ]),
        );
      } else {
        const bNmp = shSite(base, S.SH_NMP);
        const bPc = shSite(base, S.SH_PROBCUT);
        md.push(
          row([
            `\`${arm.name}\``,
            s0(bp1k(m.shAll) - bp1k(base.shAll)),
            s0(bp1m(m.shAll, m.nodes) - bp1m(base.shAll, base.nodes)),
            `${s2(errPct(m.shAll) - errPct(base.shAll))}%`,
            dBp(m, S.SH_RFP),
            dBp(m, S.SH_RAZOR),
            `${s0(bp1k(nmp) - bp1k(bNmp))} (${capPct(nmp).toFixed(0)}%)`,
            `${s0(bp1k(pc) - bp1k(bPc))} (${capPct(pc).toFixed(0)}%)`,
            dBp(m, S.SH_FUTILITY),
            dBp(m, S.SH_SEE_QUIET),
            dBp(m, S.SH_SEE_NOISY),
          ]),
        );
      }
    }
    md.push("");

    md.push("### 4. `FUTILITY` (`budgetPrunes`) Shadow by Depth Band & Phase (`bp/1k`, Δ vs base)");
    md.push("");
    md.push("| arm | d1-2 (err%) | d3-4 (err%) | d5-7 (err%) | Open | Mid | Late | End |");
    md.push("|---|---|---|---|---:|---:|---:|---:|");
    for (const arm of arms) {
      const m = data.get(arm.name);
      if (!m) continue;
      if (arm.name === baseName) {
        const fc = (i: number) => `${Math.round(bp1k(m.futByDepth[i]))} (${errPct(m.futByDepth[i]).toFixed(2)}%)`;
        md.push(
          row([
            `**${arm.name}**`,
            fc(0),
            fc(1),
            fc(2),
            Math.round(bp1k(m.futByPhase[0])),
            Math.round(bp1k(m.futByPhase[1])),
            Math.round(bp1k(m.futByPhase[2])),
            Math.round(bp1k(m.futByPhase[3])),
          ]),
        );
      } else {
        const dc = (i: number) => {
          const db = s0(bp1k(m.futByDepth[i]) - bp1k(base.futByDepth[i]));
          const de = s2(errPct(m.futByDepth[i]) - errPct(base.futByDepth[i]));
          return `${db} (${de}%)`;
        };
        const dp = (i: number) => s0(bp1k(m.futByPhase[i]) - bp1k(base.futByPhase[i]));
        md.push(row([`\`${arm.name}\``, dc(0), dc(1), dc(2), dp(0), dp(1), dp(2), dp(3)]));
      }
    }
    md.push("");
  }

  return `${md.join("\n")}\n`;
}

// ─── CLI entry ──────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
};
const has = (name: string) => args.includes(name);
const arms: ArmSpec[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--arm" && i + 1 < args.length) arms.push(parseArm(args[++i]));
}

if (has("--help") || !opt("--out") || arms.length === 0) {
  console.log(
    "Usage: bun bench/ladder.ts --out <dir> --pgn <file> [--rungs 100k,300k,600k] [--games 48] " +
      "[--ply-step 2] [--workers 12] [--shadow-cap 2048] [--shadow-sites 0x3ff] [--force] " +
      "[--compare-only] --arm name=normal.wasm:shadow.wasm ...",
  );
  process.exit(has("--help") ? 0 : 1);
}

const outDir = opt("--out")!;
const pgn = opt("--pgn") ?? "";
const rungs = (opt("--rungs") ?? "100k,300k,600k").split(",").map(parseRung);
const games = opt("--games") ?? "48";
const plyStep = opt("--ply-step") ?? "2";
const plies = opt("--plies") ?? "all";
const workers = opt("--workers") ?? "12";
const shadowCap = opt("--shadow-cap") ?? "2048";
const shadowSites = opt("--shadow-sites") ?? "0x3ff";
const force = has("--force");
const compareOnly = has("--compare-only");

mkdirSync(outDir, { recursive: true });

if (!compareOnly) {
  if (!pgn) throw new Error("--pgn <file> is required unless --compare-only is set");
  for (const rung of rungs) {
    for (const arm of arms) {
      const armDir = join(outDir, `${arm.name}-${rung.label}`);
      if (!force && existsSync(join(armDir, "ledger-lines.json"))) {
        console.log(`[skip] ${arm.name}-${rung.label} (exists)`);
        continue;
      }
      console.log(`[run] ${arm.name}-${rung.label} (${rung.nodes}n, H${rung.hash}, 1/${rung.shadowRate + 1})`);
      const cmd = [
        "bun",
        join(root, "bench/read.ts"),
        "--mode",
        "lines",
        "--pgn",
        pgn,
        "--games",
        games,
        "--plies",
        plies,
        "--ply-step",
        plyStep,
        "--nodes",
        String(rung.nodes),
        "--hash",
        String(rung.hash),
        "--workers",
        workers,
        "--ledger",
        "--shadow-rate",
        String(rung.shadowRate),
        "--shadow-deep-rate",
        "-1",
        "--shadow-cap",
        shadowCap,
        "--shadow-sites",
        shadowSites,
        "--normal",
        arm.normalWasm,
        "--wasm",
        arm.shadowWasm,
        "--out",
        armDir,
      ];
      const res = spawnSync(cmd[0], cmd.slice(1), { stdio: "inherit" });
      if (res.status !== 0) process.exit(res.status ?? 1);
    }
  }
}

const report = renderReport(outDir, arms, rungs);
writeFileSync(join(outDir, "ladder-report.md"), report);
console.log(report);
