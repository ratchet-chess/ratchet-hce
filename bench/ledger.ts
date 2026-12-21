#!/usr/bin/env bun
/**
 * Reads and analyzes RatchetHCE's multi-budget search-decision term ledger (`bench/read.ts --ledger`).
 *
 *   bun bench/ledger.ts read <label=file>... [--out report.md]
 *     Fail-closed invariants, reject-only red flags, cross-game SEs, corpus source split, Pre-loop/LMR/Singular
 *     decision ledgers with Kitagawa population/state-drift splits, table state-drift telemetry, and cold/warm
 *     phase-stratified Regime-1 shadow tables.
 *
 *   bun bench/ledger.ts predict <patch> <label=base.json[,patched.json]>... [--out report.md]
 *     First-order zero-search prediction of a candidate patch by depth band (and phase/warmth where relevant),
 *     comparing against actual net change and feedback when a patched ledger is supplied.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  CORR_ABS_NAMES,
  CORR_WIDEN_SCALES,
  DEPTH_BAND_NAMES,
  EVAL_DIFF_NAMES,
  EVAL_DIFF_SLOPES,
  LMR_TERMS,
  PHASE_NAMES,
  PRE_RFP_TERMS,
  R_BIN_WIDTH,
  SE_OUTCOMES,
  SHADOW_SITE_NAMES,
  V_BIN_COUNT,
  V_BIN_WIDTH,
  WARMTH_NAMES,
  type GameRollup,
  type LedgerData,
  type LmrCell,
  type PreCell,
  type SeCell,
  type ShadowBucket,
  type ShadowCell,
  type StateCell,
} from "./ledger-core.ts";

interface Run {
  label: string;
  led: LedgerData;
}

const LMR_BANDS: [number, number][] = [
  [3, 4],
  [5, 7],
  [8, 11],
  [12, 15],
  [16, 99],
];
const SE_BANDS: [number, number][] = [
  [6, 7],
  [8, 10],
  [11, 13],
  [14, 17],
  [18, 99],
];
const PRE_BANDS: [number, number][] = [
  [1, 2],
  [3, 4],
  [5, 7],
  [8, 11],
  [12, 99],
];

// Term row column indexes for LmrCell.terms
const T_SUM = 0;
const T_ABS = 1;
const T_PLIES = 2;
const T_FLIPS = 3;
const T_FLIP_NODES = 4;

const out: string[] = [];
const p = (s = "") => out.push(s);
const row = (...c: (string | number)[]) => p(`| ${c.join(" | ")} |`);
const head = (...c: string[]) => {
  row(...c);
  p(`|${c.map((_, i) => (i ? "---:" : "---")).join("|")}|`);
};
const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "-");
const sgn = (x: number, d = 1) => (Number.isFinite(x) ? (x >= 0 ? "+" : "") + x.toFixed(d) : "-");
const pct = (a: number, b: number, d = 1) => (b > 0 ? f((100 * a) / b, d) : "-");
const bandName = ([lo, hi]: [number, number]) => (hi >= 99 ? `${lo}+` : lo === hi ? `${lo}` : `${lo}-${hi}`);
const total = <T>(xs: T[], v: (x: T) => number) => xs.reduce((a, x) => a + v(x), 0);
const inBand =
  ([lo, hi]: [number, number]) =>
  (c: { depth: number }) =>
    c.depth >= lo && c.depth <= hi;

function load(spec: string): Run {
  const eq = spec.indexOf("=");
  if (eq < 0) throw new Error(`expected label=file, got ${spec}`);
  return { label: spec.slice(0, eq), led: JSON.parse(readFileSync(spec.slice(eq + 1), "utf8")) as LedgerData };
}

// ---------------------------------------------------------------- fail-closed invariants

/** asserts all exact formula recomputation and pairing invariants; throws on any violation */
function checkInvariants(runs: Run[], strict: boolean): void {
  p("## Invariants");
  p();
  head(
    "run",
    "nodes",
    "LMR sum/hist/r/res",
    "LMR pair",
    "SE beta/ext",
    "Pre RFP/Rzr/NMP/IIR",
    "NodeCorr pair",
    "ShOrph",
  );
  const bad: string[] = [];
  for (const { label, led } of runs) {
    const v = led.invariants;
    const lmrErr = v.unattributedLmrSum + v.lmrHistMismatch + v.lmrRMismatch + v.lmrResDepthMismatch;
    const seErr = v.seBetaMismatch + v.seExtMismatch;
    const preErr = v.rfpMismatch + v.razorMismatch + v.nmpMismatch + v.iirMismatch;
    const lmrPairOk = v.lmrWorkPair[0] === v.lmrWorkPair[1];
    const corrPairOk = v.nodeCorrPair[0] === v.nodeCorrPair[1];
    row(
      label,
      `${(led.meta.nodes / 1e6).toFixed(2)}M`,
      `${v.unattributedLmrSum}/${v.lmrHistMismatch}/${v.lmrRMismatch}/${v.lmrResDepthMismatch}`,
      lmrPairOk ? `${v.lmrWorkPair[0]} ok` : `${v.lmrWorkPair[0]}!=${v.lmrWorkPair[1]}`,
      `${v.seBetaMismatch}/${v.seExtMismatch}`,
      `${v.rfpMismatch}/${v.razorMismatch}/${v.nmpMismatch}/${v.iirMismatch}`,
      corrPairOk ? `${v.nodeCorrPair[0]} ok` : `${v.nodeCorrPair[0]}!=${v.nodeCorrPair[1]}`,
      v.shadowOrphans,
    );
    if (!lmrPairOk) bad.push(`${label}: K_LMR (${v.lmrWorkPair[0]}) != K_LMR_WORK (${v.lmrWorkPair[1]})`);
    if (!corrPairOk) bad.push(`${label}: K_NODE_ENTRY (${v.nodeCorrPair[0]}) != K_NODE_CORR (${v.nodeCorrPair[1]})`);
    if (v.shadowOrphans > 0) bad.push(`${label}: ${v.shadowOrphans} orphan K_SHADOW records`);
    if (strict) {
      if (lmrErr > 0) bad.push(`${label}: LMR invariant mismatch (${lmrErr})`);
      if (seErr > 0) bad.push(`${label}: Singular invariant mismatch (${seErr})`);
      if (preErr > 0) bad.push(`${label}: Pre-loop invariant mismatch (${preErr})`);
    }
  }
  p();
  if (bad.length) throw new Error(`ledger invariants failed; run is void:\n${bad.join("\n")}`);
}

// ---------------------------------------------------------------- statistics & Kitagawa

/** Kitagawa decomposition of a mean shift between runs `a` and `b` using midpoint weights */
function kitagawa<C>(a: C[], b: C[], key: (c: C) => string, n: (c: C) => number, v: (c: C) => number) {
  const A = new Map(a.map((c) => [key(c), c]));
  const B = new Map(b.map((c) => [key(c), c]));
  const na = total(a, n);
  const nb = total(b, n);
  let population = 0;
  let state = 0;
  for (const k of new Set([...A.keys(), ...B.keys()])) {
    const ca = A.get(k);
    const cb = B.get(k);
    const wa = ca && na > 0 ? n(ca) / na : 0;
    const wb = cb && nb > 0 ? n(cb) / nb : 0;
    const xa = ca && n(ca) > 0 ? v(ca) / n(ca) : undefined;
    const xb = cb && n(cb) > 0 ? v(cb) / n(cb) : undefined;
    const x0 = xa ?? xb ?? 0;
    const x1 = xb ?? xa ?? 0;
    population += ((wb - wa) * (x0 + x1)) / 2;
    state += ((x1 - x0) * (wa + wb)) / 2;
  }
  return { from: na > 0 ? total(a, v) / na : 0, to: nb > 0 ? total(b, v) / nb : 0, population, state };
}

/** cluster-level ratio estimator mean and cross-game SE over independent games */
function ratioSE(games: GameRollup[], num: (g: GameRollup) => number, den: (g: GameRollup) => number, scale = 1) {
  const active = games.filter((g) => den(g) > 0);
  const G = active.length;
  if (G === 0) return { mean: NaN, se: NaN, g: 0 };
  const sumN = total(active, num);
  const sumD = total(active, den);
  const ratio = sumN / sumD;
  if (G < 2) return { mean: scale * ratio, se: NaN, g: G };
  const meanD = sumD / G;
  let ss = 0;
  for (const g of active) {
    const resid = num(g) - ratio * den(g);
    ss += resid * resid;
  }
  const se = Math.sqrt(ss / (G * (G - 1))) / meanD;
  return { mean: scale * ratio, se: scale * se, g: G };
}

const lmrKey = (c: LmrCell) => `${c.depth},${c.type},${c.ttPv},${c.noisy},${c.phase}`;
const seKey = (c: SeCell) => `${c.depth},${c.type},${c.ttPv},${c.tNoisy},${c.phase}`;
const preKey = (c: PreCell) => `${c.depth},${c.type},${c.phase},${c.warmth}`;
const stateKey = (c: StateCell) => `${c.depthBand},${c.phase}`;

function splitTable<C>(
  runs: Run[],
  names: readonly string[],
  cells: (l: LedgerData) => C[],
  key: (c: C) => string,
  n: (c: C) => number,
  v: (c: C, t: number) => number,
  digits: number,
  scale = 1,
): void {
  head("term", ...runs.map((r) => r.label), ...runs.slice(1).map((r, i) => `${runs[i].label}→${r.label}: pop / state`));
  names.forEach((name, t) => {
    const means = runs.map((r) => {
      const cs = cells(r.led);
      const d = total(cs, n);
      return d > 0 ? (scale * total(cs, (c) => v(c, t))) / d : 0;
    });
    if (means.every((m) => m === 0)) return;
    const parts = runs.slice(1).map((r, i) => {
      const s = kitagawa(cells(runs[i].led), cells(r.led), key, n, (c) => v(c, t));
      return `${sgn(scale * s.population, digits)} / ${sgn(scale * s.state, digits)}`;
    });
    row(name, ...means.map((m) => f(m, digits)), ...parts);
  });
  p();
}

function bandTable<C extends { depth: number }>(
  runs: Run[],
  names: readonly string[],
  bands: [number, number][],
  cells: (l: LedgerData) => C[],
  n: (c: C) => number,
  v: (c: C, t: number) => number,
  digits: number,
  scale = 1,
): void {
  head("term", ...bands.map((b) => `d ${bandName(b)}`));
  names.forEach((name, t) => {
    const vals = bands.map((b) =>
      runs.map((r) => {
        const cs = cells(r.led).filter(inBand(b));
        const d = total(cs, n);
        return d > 0 ? (scale * total(cs, (c) => v(c, t))) / d : NaN;
      }),
    );
    if (vals.flat().every((x) => !Number.isFinite(x) || x === 0)) return;
    row(name, ...vals.map((xs) => xs.map((x) => f(x, digits)).join(" → ")));
  });
  p();
}

function sumShadow(cells: ShadowCell[]): ShadowBucket {
  const b: ShadowBucket = { n: 0, capped: 0, absorbed: 0, errors: 0, severeErrors: 0, shadowNodes: 0, wdlBpSum: 0 };
  for (const c of cells) {
    b.n += c.b.n;
    b.capped += c.b.capped;
    b.absorbed += c.b.absorbed;
    b.errors += c.b.errors;
    b.severeErrors += c.b.severeErrors;
    b.shadowNodes += c.b.shadowNodes;
    b.wdlBpSum += c.b.wdlBpSum;
  }
  return b;
}

function shadowPrice(b: ShadowBucket): number {
  return b.shadowNodes > 0 ? (b.wdlBpSum * 1000) / b.shadowNodes : NaN;
}

// ---------------------------------------------------------------- red flags & source split

interface MetricDef {
  name: string;
  unit: string;
  digits: number;
  scale: number;
  num: (g: GameRollup) => number;
  den: (g: GameRollup) => number;
}

const HEADLINE_METRICS: MetricDef[] = [
  { name: "LMR mean r", unit: "ply", digits: 3, scale: 1, num: (g) => g.lmrRedPly, den: (g) => g.lmrN },
  { name: "LMR atFloor", unit: "%", digits: 1, scale: 100, num: (g) => g.lmrAtFloor, den: (g) => g.lmrN },
  { name: "LMR histClamped", unit: "%", digits: 1, scale: 100, num: (g) => g.lmrHistClamped, den: (g) => g.lmrN },
  { name: "LMR mean |hist|", unit: "", digits: 0, scale: 1, num: (g) => g.lmrHistAbsSum, den: (g) => g.lmrN },
  { name: "SE singular", unit: "%", digits: 1, scale: 100, num: (g) => g.seSingular, den: (g) => g.seN },
  { name: "SE ext+2/+3", unit: "%", digits: 2, scale: 100, num: (g) => g.seExt2 + g.seExt3, den: (g) => g.seN },
  { name: "SE multicut", unit: "%", digits: 2, scale: 100, num: (g) => g.seMulticut, den: (g) => g.seN },
  { name: "RFP fire", unit: "%", digits: 1, scale: 100, num: (g) => g.rfpFire, den: (g) => g.rfpElig },
  { name: "Razor trig", unit: "%", digits: 2, scale: 100, num: (g) => g.razorTrig, den: (g) => g.razorElig },
  {
    name: "Razor BOUND_LOWER",
    unit: "%",
    digits: 1,
    scale: 100,
    num: (g) => g.razorLowerTrig,
    den: (g) => g.razorTrig,
  },
  { name: "NMP fire", unit: "%", digits: 1, scale: 100, num: (g) => g.nmpFire, den: (g) => g.nmpElig },
  { name: "NMP cut / fire", unit: "%", digits: 1, scale: 100, num: (g) => g.nmpCut, den: (g) => g.nmpFire },
  { name: "NMP evalCap", unit: "%", digits: 1, scale: 100, num: (g) => g.nmpEvalCap, den: (g) => g.nmpFire },
  { name: "mean corrAbsSum", unit: "u", digits: 1, scale: 1, num: (g) => g.corrAbsSumTotal, den: (g) => g.corrN },
  { name: "mean |corrVal|", unit: "u", digits: 1, scale: 1, num: (g) => g.corrValAbsTotal, den: (g) => g.corrN },
  { name: "corr cold nodes", unit: "%", digits: 1, scale: 100, num: (g) => g.corrColdNodes, den: (g) => g.corrN },
  { name: "corr warm nodes", unit: "%", digits: 1, scale: 100, num: (g) => g.corrWarmNodes, den: (g) => g.corrN },
  { name: "mean |evalDiff|", unit: "u", digits: 1, scale: 1, num: (g) => g.evalDiffAbsTotal, den: (g) => g.evalDiffN },
  {
    name: "Shadow RFP price",
    unit: "bp/1k",
    digits: 1,
    scale: 1000,
    num: (g) => g.shRfpBp,
    den: (g) => g.shRfpNodes,
  },
  {
    name: "Shadow Razor price",
    unit: "bp/1k",
    digits: 1,
    scale: 1000,
    num: (g) => g.shRazorBp,
    den: (g) => g.shRazorNodes,
  },
];

/** emits reject-only red flags for dead zones, saturation, state drift, source splits, and shadow disparities */
function redFlags(runs: Run[]): void {
  const flags: string[] = [];
  const last = runs[runs.length - 1];
  const first = runs[0];

  // 1. LMR low-leverage or high-saturation terms
  const lmrN = total(last.led.lmr, (c) => c.n);
  if (lmrN > 0) {
    LMR_TERMS.forEach((name, t) => {
      if (name === "base") return;
      const lev = (100 * total(last.led.lmr, (c) => c.terms[t][T_FLIPS])) / lmrN;
      if (lev < 1.0) flags.push(`LOW-LEVERAGE LMR \`${name}\`: ${f(lev, 2)}% move flips at ${last.label}`);
    });
    const flr = (100 * total(last.led.lmr, (c) => c.atFloor)) / lmrN;
    const cap = (100 * total(last.led.lmr, (c) => c.atCap)) / lmrN;
    const hc = (100 * total(last.led.lmr, (c) => c.histClampedPos + c.histClampedNeg)) / lmrN;
    if (flr > 60) flags.push(`SATURATED LMR floor (r==0): ${f(flr, 1)}% at ${last.label}`);
    if (cap > 60) flags.push(`SATURATED LMR cap (depth-2): ${f(cap, 1)}% at ${last.label}`);
    if (hc > 25) flags.push(`SATURATED LMR hist clamp: ${f(hc, 1)}% of moves clamped at ${last.label}`);
  }

  // 2. Pre-loop dead zones & saturation
  const rfpElig = total(last.led.pre, (c) => c.rfpElig);
  if (rfpElig > 0) {
    PRE_RFP_TERMS.forEach((name, t) => {
      const lev = (100 * total(last.led.pre, (c) => c.rfpFlips[t])) / rfpElig;
      if (lev < 1.0) flags.push(`LOW-LEVERAGE RFP \`${name}\`: ${f(lev, 2)}% flips at ${last.label}`);
    });
  }
  const nmpFire = total(last.led.pre, (c) => c.nmpFire);
  if (nmpFire > 0) {
    const cap = (100 * total(last.led.pre, (c) => c.nmpEvalCap)) / nmpFire;
    const zero = (100 * total(last.led.pre, (c) => c.nmpEvalZero)) / nmpFire;
    if (cap > 60) flags.push(`SATURATED NMP_EVAL_MAX: ${f(cap, 1)}% at cap at ${last.label}`);
    if (zero > 60) flags.push(`DEAD-ZONE NMP eval reduction: ${f(zero, 1)}% at 0 at ${last.label}`);
  }
  const rzrTrig = total(last.led.pre, (c) => c.razorTrig);
  if (rzrTrig > 0) {
    const drop = (100 * total(last.led.pre, (c) => c.razorDrop)) / rzrTrig;
    if (drop < 1.0) flags.push(`LOW-LEVERAGE RAZOR_DROP: ${f(drop, 2)}% of razor triggers at ${last.label}`);
  }
  const pcElig = total(last.led.pre, (c) => c.probcutElig);
  if (pcElig > 0) {
    const pcCut = (100 * total(last.led.pre, (c) => c.probcutCut)) / pcElig;
    if (pcCut < 1.0) flags.push(`LOW-VOLUME PROBCUT: ${f(pcCut, 2)}% cut rate on eligible nodes at ${last.label}`);
  }

  // 3. Singular rare/saturated checks
  const seN = total(last.led.se, (c) => c.n);
  if (seN > 0) {
    const ext3 = (100 * total(last.led.se, (c) => c.out[2])) / seN;
    if (ext3 < 0.5) flags.push(`LOW-LEVERAGE SE ext+3: ${f(ext3, 2)}% of singular tests at ${last.label}`);
  }

  // 4. State drift across first -> last budget
  if (runs.length >= 2) {
    const stateMetrics: [string, (c: StateCell) => number, (c: StateCell) => number][] = [
      ["corrAbsSum", (c) => c.corrAbsSumTotal, (c) => c.n],
      ["|corrVal|", (c) => c.corrValAbsSum, (c) => c.n],
      ["|evalDiff|", (c) => c.evalDiffAbsSum, (c) => c.evalDiffN],
    ];
    for (const [name, num, den] of stateMetrics) {
      const s = kitagawa(first.led.state, last.led.state, stateKey, den, num);
      const diff = s.to - s.from;
      const rel = s.from !== 0 ? Math.abs(diff / s.from) : 0;
      const stateShare = diff !== 0 ? s.state / diff : 0;
      if (rel >= 0.1 && stateShare >= 0.5) {
        const span = `${first.label}→${last.label}`;
        flags.push(
          `STATE-DRIFT \`${name}\`: ${f(s.from, 1)} → ${f(s.to, 1)} (${span}, state ${f(100 * stateShare, 0)}%)`,
        );
      }
    }
    const histSplit = kitagawa(
      first.led.lmr,
      last.led.lmr,
      lmrKey,
      (c) => c.n,
      (c) => c.histAbsSum,
    );
    const hDiff = histSplit.to - histSplit.from;
    if (histSplit.from > 0 && Math.abs(hDiff / histSplit.from) >= 0.1 && histSplit.state / hDiff >= 0.5) {
      const stPct = f(100 * (histSplit.state / hDiff), 0);
      flags.push(`STATE-DRIFT LMR \`|hist|\`: ${f(histSplit.from, 0)} → ${f(histSplit.to, 0)} (state ${stPct}%)`);
    }
  }

  // 5. Source split divergence on last run with both sources
  const sources = [...new Set(last.led.games.map((g) => g.source).filter(Boolean))].sort();
  if (sources.length === 2) {
    const gA = last.led.games.filter((g) => g.source === sources[0]);
    const gB = last.led.games.filter((g) => g.source === sources[1]);
    for (const m of HEADLINE_METRICS) {
      const a = ratioSE(gA, m.num, m.den, m.scale);
      const b = ratioSE(gB, m.num, m.den, m.scale);
      if (!Number.isFinite(a.se) || !Number.isFinite(b.se) || (a.se === 0 && b.se === 0)) continue;
      const z = (a.mean - b.mean) / Math.hypot(a.se, b.se);
      if (Math.abs(z) >= 2.5) {
        const pair = `${sources[0]} ${f(a.mean, m.digits)} vs ${sources[1]} ${f(b.mean, m.digits)}`;
        flags.push(`SOURCE-SPLIT \`${m.name}\` (${last.label}): ${pair} (z=${sgn(z, 1)})`);
      }
    }
  }

  // 6. Shadow disparities (first run with shadow)
  for (const r of runs) {
    if (r.led.shadow.length === 0) continue;
    for (let site = 0; site < SHADOW_SITE_NAMES.length; site++) {
      const sc = r.led.shadow.filter((c) => c.site === site);
      if (sc.length === 0) continue;
      const tot = sumShadow(sc);
      if (tot.n < 50) continue;
      const capPct = (100 * tot.capped) / tot.n;
      const absPct = (100 * tot.absorbed) / tot.n;
      if (capPct > 10) flags.push(`SHADOW-CAPPED ${SHADOW_SITE_NAMES[site]} (${r.label}): ${f(capPct, 1)}%`);
      if (absPct > 50) flags.push(`SHADOW-ABSORBED ${SHADOW_SITE_NAMES[site]} (${r.label}): ${f(absPct, 1)}%`);
      const coldB = sumShadow(sc.filter((c) => c.warmth === 0));
      const warmB = sumShadow(sc.filter((c) => c.warmth === 2));
      if (coldB.n >= 30 && warmB.n >= 30) {
        const pCold = shadowPrice(coldB);
        const pWarm = shadowPrice(warmB);
        if (pCold > 0 && pWarm > 0 && Math.max(pCold / pWarm, pWarm / pCold) >= 2.0) {
          flags.push(
            `SHADOW-WARMTH ${SHADOW_SITE_NAMES[site]} (${r.label}): cold ${f(pCold, 1)} vs warm ${f(pWarm, 1)} bp/1k`,
          );
        }
      }
    }
  }

  p("## Red Flags (Reject-Only Triage)");
  p();
  if (flags.length === 0) p("- None.");
  else for (const fl of flags) p(`- ${fl}`);
  p();
}

function sourceSplitSection(runs: Run[]): void {
  p("## Cross-Game SE & Corpus Source Split");
  p();
  p("Cluster ratio-estimator mean ± SE across independent games (never node-level binomial SE).");
  p();
  head("metric", ...runs.map((r) => `${r.label} (mean ± SE)`));
  for (const m of HEADLINE_METRICS) {
    const vals = runs.map((r) => ratioSE(r.led.games, m.num, m.den, m.scale));
    if (vals.every((v) => !Number.isFinite(v.mean))) continue;
    row(
      `${m.name}${m.unit ? ` (${m.unit})` : ""}`,
      ...vals.map((v) => (Number.isFinite(v.mean) ? `${f(v.mean, m.digits)} ± ${f(v.se, m.digits)}` : "-")),
    );
  }
  p();

  const refRun = runs[runs.length - 1];
  const sources = [...new Set(refRun.led.games.map((g) => g.source).filter(Boolean))].sort();
  if (sources.length >= 2) {
    const s0 = sources[0];
    const s1 = sources[1];
    p(`### Source parity at ${refRun.label} (${s0} vs ${s1})`);
    p();
    const g0 = refRun.led.games.filter((g) => g.source === s0);
    const g1 = refRun.led.games.filter((g) => g.source === s1);
    head("metric", `${s0} (n=${g0.length})`, `${s1} (n=${g1.length})`, "diff", "Welch z");
    for (const m of HEADLINE_METRICS) {
      const a = ratioSE(g0, m.num, m.den, m.scale);
      const b = ratioSE(g1, m.num, m.den, m.scale);
      if (!Number.isFinite(a.mean) && !Number.isFinite(b.mean)) continue;
      const diff = a.mean - b.mean;
      const se = Math.hypot(a.se, b.se);
      const z = se > 0 ? diff / se : NaN;
      row(
        `${m.name}${m.unit ? ` (${m.unit})` : ""}`,
        `${f(a.mean, m.digits)} ± ${f(a.se, m.digits)}`,
        `${f(b.mean, m.digits)} ± ${f(b.se, m.digits)}`,
        sgn(diff, m.digits),
        sgn(z, 2),
      );
    }
    p();
  }
}

// ---------------------------------------------------------------- report sections

function preLoopSection(runs: Run[]): void {
  const order = runs.map((r) => r.label).join(" → ");
  p("## 1. Pre-Loop Pruning Ledger (RFP, Razoring, NMP, ProbCut, IIR)");
  p();
  p(`Rates by depth band, ${order}.`);
  p();
  head("depth", "% nodes", "RFP fire%", "Razor trig%", "Razor cut%", "NMP fire%", "NMP cut%", "ProbCut%", "IIR%");
  for (const b of PRE_BANDS) {
    const cs = runs.map((r) => r.led.pre.filter(inBand(b)));
    const j = (g: (xs: PreCell[], r: Run) => string) => cs.map((xs, i) => g(xs, runs[i])).join(" → ");
    row(
      bandName(b),
      j((xs, r) =>
        pct(
          total(xs, (x) => x.n),
          total(r.led.pre, (x) => x.n),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.rfpFire),
          total(xs, (x) => x.rfpElig),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.razorTrig),
          total(xs, (x) => x.razorElig),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.razorCut),
          total(xs, (x) => x.razorTrig),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.nmpFire),
          total(xs, (x) => x.nmpElig),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.nmpCut),
          total(xs, (x) => x.nmpFire),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.probcutCut),
          total(xs, (x) => x.probcutElig),
          2,
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.iirFire),
          total(xs, (x) => x.iirElig),
        ),
      ),
    );
  }
  p();

  p("### RFP Term Leverage (% of RFP-eligible nodes flipped when term removed)");
  p();
  splitTable(
    runs,
    PRE_RFP_TERMS,
    (l) => l.pre.filter((c) => c.rfpElig > 0),
    preKey,
    (c) => c.rfpElig,
    (c, t) => c.rfpFlips[t],
    2,
    100,
  );

  p("### Razoring & `BOUND_LOWER` Audit");
  p();
  head("run", "trig", "cut %", "drop %", "BOUND_LOWER trig%", "BOUND_LOWER cut%", "BOUND_LOWER qNodes%");
  for (const r of runs) {
    const trig = total(r.led.pre, (c) => c.razorTrig);
    const cut = total(r.led.pre, (c) => c.razorCut);
    const drop = total(r.led.pre, (c) => c.razorDrop);
    const lbTrig = total(r.led.pre, (c) => c.razorLowerBoundTrig);
    const lbCut = total(r.led.pre, (c) => c.razorLowerBoundCut);
    const rNodes = total(r.led.pre, (c) => c.razorPreNodes);
    const lbNodes = total(r.led.pre, (c) => c.razorLowerBoundNodes);
    row(r.label, trig, pct(cut, trig), pct(drop, trig, 2), pct(lbTrig, trig), pct(lbCut, lbTrig), pct(lbNodes, rNodes));
  }
  p();

  p("### NMP Gate Leverage & `NMP_EVAL_MAX` Saturation");
  p();
  head(
    "run",
    "elig",
    "fire%",
    "cut%",
    "sole block: margin%",
    "sole block: >=static%",
    "sole block: staticGate%",
    "nearMargin%",
    "evalCap%",
    "evalZero%",
  );
  for (const r of runs) {
    const elig = total(r.led.pre, (c) => c.nmpElig);
    const fire = total(r.led.pre, (c) => c.nmpFire);
    const cut = total(r.led.pre, (c) => c.nmpCut);
    row(
      r.label,
      elig,
      pct(fire, elig),
      pct(cut, fire),
      pct(
        total(r.led.pre, (c) => c.nmpBlockPruneMargin),
        elig,
      ),
      pct(
        total(r.led.pre, (c) => c.nmpBlockStaticEq),
        elig,
      ),
      pct(
        total(r.led.pre, (c) => c.nmpBlockStaticGate),
        elig,
      ),
      pct(
        total(r.led.pre, (c) => c.nmpNearMargin),
        elig,
        2,
      ),
      pct(
        total(r.led.pre, (c) => c.nmpEvalCap),
        fire,
      ),
      pct(
        total(r.led.pre, (c) => c.nmpEvalZero),
        fire,
      ),
    );
  }
  p();
}

function lmrSection(runs: Run[]): void {
  const order = runs.map((r) => r.label).join(" → ");
  p("## 2. LMR Ledger (`K_LMR` + `K_LMR_WORK`)");
  p();
  p(`Where LMR decisions happen by depth band, ${order}.`);
  p();
  head(
    "depth",
    "% moves",
    "% redNodes",
    "mean sum",
    "mean r",
    "atFloor%",
    "atCap%",
    "reSearch%",
    "deeper%",
    "shallower%",
    "histClamp%",
  );
  for (const b of LMR_BANDS) {
    const cs = runs.map((r) => r.led.lmr.filter(inBand(b)));
    const j = (g: (xs: LmrCell[], r: Run) => string) => cs.map((xs, i) => g(xs, runs[i])).join(" → ");
    row(
      bandName(b),
      j((xs, r) =>
        pct(
          total(xs, (x) => x.n),
          total(r.led.lmr, (x) => x.n),
        ),
      ),
      j((xs, r) =>
        pct(
          total(xs, (x) => x.redN),
          total(r.led.lmr, (x) => x.redN),
        ),
      ),
      j((xs) => f(total(xs, (x) => x.sumR) / total(xs, (x) => x.n), 0)),
      j((xs) => f(total(xs, (x) => x.redPly) / total(xs, (x) => x.n), 2)),
      j((xs) =>
        pct(
          total(xs, (x) => x.atFloor),
          total(xs, (x) => x.n),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.atCap),
          total(xs, (x) => x.n),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.reSearch),
          total(xs, (x) => x.reduced),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.deeper),
          total(xs, (x) => x.beat),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.shallower),
          total(xs, (x) => x.beat),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.histClampedPos + x.histClampedNeg),
          total(xs, (x) => x.n),
        ),
      ),
    );
  }
  p();

  p("### Size: mean term value in `sum` (1024 = 1 ply)");
  p();
  splitTable(
    runs,
    LMR_TERMS,
    (l) => l.lmr,
    lmrKey,
    (c) => c.n,
    (c, t) => c.terms[t][T_SUM],
    1,
  );
  p(`By depth, ${order}:`);
  p();
  bandTable(
    runs,
    LMR_TERMS,
    LMR_BANDS,
    (l) => l.lmr,
    (c) => c.n,
    (c, t) => c.terms[t][T_SUM],
    0,
  );

  p("### Realized Effect: mean plies of `r` added (after floor & depth-2 cap)");
  p();
  splitTable(
    runs,
    LMR_TERMS,
    (l) => l.lmr,
    lmrKey,
    (c) => c.n,
    (c, t) => c.terms[t][T_PLIES],
    3,
  );

  p("### Leverage: % of moves whose `r` changes when term is removed");
  p();
  splitTable(
    runs,
    LMR_TERMS,
    (l) => l.lmr,
    lmrKey,
    (c) => c.n,
    (c, t) => c.terms[t][T_FLIPS],
    2,
    100,
  );
  p(`By depth, ${order}:`);
  p();
  bandTable(
    runs,
    LMR_TERMS,
    LMR_BANDS,
    (l) => l.lmr,
    (c) => c.n,
    (c, t) => c.terms[t][T_FLIPS],
    1,
    100,
  );

  p("### Work: % of reduced-search nodes under moves the term decides");
  p();
  head("term", ...runs.map((r) => `${r.label} redNodes %`));
  LMR_TERMS.forEach((name, t) => {
    if (runs.every((r) => total(r.led.lmr, (c) => c.terms[t][T_ABS]) === 0)) return;
    row(
      name,
      ...runs.map((r) =>
        pct(
          total(r.led.lmr, (c) => c.terms[t][T_FLIP_NODES]),
          total(r.led.lmr, (c) => c.redN),
        ),
      ),
    );
  });
  p();
}

function singularSection(runs: Run[]): void {
  const order = runs.map((r) => r.label).join(" → ");
  p("## 3. Singular Extensions Ledger (`K_SINGULAR`)");
  p();
  head("depth", "% tests", "% exclNodes", ...SE_OUTCOMES.map((s) => `${s}%`), "dblCap%");
  for (const b of SE_BANDS) {
    const cs = runs.map((r) => r.led.se.filter(inBand(b)));
    const j = (g: (xs: SeCell[], r: Run) => string) => cs.map((xs, i) => g(xs, runs[i])).join(" → ");
    row(
      bandName(b),
      j((xs, r) =>
        pct(
          total(xs, (x) => x.n),
          total(r.led.se, (x) => x.n),
        ),
      ),
      j((xs, r) =>
        pct(
          total(xs, (x) => x.exclN),
          total(r.led.se, (x) => x.exclN),
        ),
      ),
      ...SE_OUTCOMES.map((_, k) =>
        j((xs) =>
          pct(
            total(xs, (x) => x.out[k]),
            total(xs, (x) => x.n),
          ),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.doubleCapHits),
          total(xs, (x) => x.singular),
          2,
        ),
      ),
    );
  }
  p();

  p(`### Outcome Kitagawa Splits (% of tests), ${order}`);
  p();
  splitTable(
    runs,
    SE_OUTCOMES,
    (l) => l.se,
    seKey,
    (c) => c.n,
    (c, k) => c.out[k],
    2,
    100,
  );
}

function stateDriftSection(runs: Run[]): void {
  const order = runs.map((r) => r.label).join(" → ");
  p("## 4. Table State-Drift Telemetry (`K_NODE_CORR`)");
  p();
  const stateRows: [string, (c: StateCell) => number, (c: StateCell) => number, number, number][] = [
    ["cold nodes (%)", (c) => c.coldNodes, (c) => c.n, 1, 100],
    ["warming nodes (%)", (c) => c.warmingNodes, (c) => c.n, 1, 100],
    ["warm nodes (%)", (c) => c.warmNodes, (c) => c.n, 1, 100],
    ["contWarm (% of hasCont)", (c) => c.contWarmNodes, (c) => c.hasContNodes, 1, 100],
    ["mean corrAbsSum (u)", (c) => c.corrAbsSumTotal, (c) => c.n, 1, 1],
    ["mean |corrVal| (u)", (c) => c.corrValAbsSum, (c) => c.n, 1, 1],
    ["mean corrFastAbs (u)", (c) => c.corrFastAbsTotal, (c) => c.n, 1, 1],
    ["mean |corrPawn| (u)", (c) => c.corrPawnAbs, (c) => c.n, 1, 1],
    ["mean |corrNonPawn| (u)", (c) => c.corrNonPawnAbs, (c) => c.n, 1, 1],
    ["mean |corrMinor| (u)", (c) => c.corrMinorAbs, (c) => c.n, 1, 1],
    ["mean |corrMajor| (u)", (c) => c.corrMajorAbs, (c) => c.n, 1, 1],
    ["mean |corrCont| (u)", (c) => c.corrContAbs, (c) => c.n, 1, 1],
    ["mean |evalDiff| (u)", (c) => c.evalDiffAbsSum, (c) => c.evalDiffN, 1, 1],
    ["mean |rawDiff| (u)", (c) => c.rawDiffAbsSum, (c) => c.evalDiffN, 1, 1],
  ];
  head(
    "state metric",
    ...runs.map((r) => r.label),
    ...runs.slice(1).map((r, i) => `${runs[i].label}→${r.label}: pop / state`),
  );
  for (const [name, num, den, digits, scale] of stateRows) {
    const means = runs.map((r) => {
      const d = total(r.led.state, den);
      return d > 0 ? (scale * total(r.led.state, num)) / d : 0;
    });
    const parts = runs.slice(1).map((r, i) => {
      const s = kitagawa(runs[i].led.state, r.led.state, stateKey, den, num);
      return `${sgn(scale * s.population, digits)} / ${sgn(scale * s.state, digits)}`;
    });
    row(name, ...means.map((m) => f(m, digits)), ...parts);
  }
  p();

  p(`### By Phase (${order})`);
  p();
  head("phase", "% nodes", "warm%", "mean corrAbsSum", "mean |corrVal|", "mean |evalDiff|");
  for (let ph = 0; ph < PHASE_NAMES.length; ph++) {
    const cs = runs.map((r) => r.led.state.filter((c) => c.phase === ph));
    const j = (g: (xs: StateCell[], r: Run) => string) => cs.map((xs, i) => g(xs, runs[i])).join(" → ");
    row(
      PHASE_NAMES[ph],
      j((xs, r) =>
        pct(
          total(xs, (x) => x.n),
          total(r.led.state, (x) => x.n),
        ),
      ),
      j((xs) =>
        pct(
          total(xs, (x) => x.warmNodes),
          total(xs, (x) => x.n),
        ),
      ),
      j((xs) => f(total(xs, (x) => x.corrAbsSumTotal) / total(xs, (x) => x.n), 1)),
      j((xs) => f(total(xs, (x) => x.corrValAbsSum) / total(xs, (x) => x.n), 1)),
      j((xs) => f(total(xs, (x) => x.evalDiffAbsSum) / total(xs, (x) => x.evalDiffN), 1)),
    );
  }
  p();
}

function shadowSection(runs: Run[]): void {
  const shRuns = runs.filter((r) => r.led.shadow.length > 0);
  if (shRuns.length === 0) return;
  p("## 5. Cold/Warm & Phase-Stratified Regime-1 Shadow Audit");
  p();
  p("WDL regret priced in basis points per 1k shadow nodes (`bp/1k`) at pinned `K = 1.022`.");
  p();

  // 5A: Site x DepthBand per run
  for (const r of shRuns) {
    p(`### ${r.label}: Site × Depth Band`);
    p();
    head("site", "depth", "n", "cap%", "abs%", "err%", "sev%", "shNodes", "WDL bp/1k");
    for (let site = 0; site < SHADOW_SITE_NAMES.length; site++) {
      const sc = r.led.shadow.filter((c) => c.site === site);
      if (sc.length === 0) continue;
      for (let db = 0; db < DEPTH_BAND_NAMES.length; db++) {
        const b = sumShadow(sc.filter((c) => c.depthBand === db));
        if (b.n === 0) continue;
        row(
          SHADOW_SITE_NAMES[site],
          DEPTH_BAND_NAMES[db],
          b.n,
          pct(b.capped, b.n),
          pct(b.absorbed, b.n),
          pct(b.errors, b.n - b.capped),
          pct(b.severeErrors, b.n - b.capped),
          b.shadowNodes,
          f(shadowPrice(b), 1),
        );
      }
      const tot = sumShadow(sc);
      row(
        `**${SHADOW_SITE_NAMES[site]}**`,
        "all",
        tot.n,
        pct(tot.capped, tot.n),
        pct(tot.absorbed, tot.n),
        pct(tot.errors, tot.n - tot.capped),
        pct(tot.severeErrors, tot.n - tot.capped),
        tot.shadowNodes,
        f(shadowPrice(tot), 1),
      );
    }
    p();
  }

  // 5B: Site x Phase across shadow runs
  p("### Site × Phase (`err%` / `WDL bp/1k`)");
  p();
  head("site", "run", ...PHASE_NAMES);
  for (let site = 0; site < SHADOW_SITE_NAMES.length; site++) {
    for (const r of shRuns) {
      const sc = r.led.shadow.filter((c) => c.site === site);
      if (sc.length === 0) continue;
      row(
        SHADOW_SITE_NAMES[site],
        r.label,
        ...PHASE_NAMES.map((_, ph) => {
          const b = sumShadow(sc.filter((c) => c.phase === ph));
          return b.n > 0 ? `${pct(b.errors, b.n - b.capped)}% / ${f(shadowPrice(b), 1)} (n=${b.n})` : "-";
        }),
      );
    }
  }
  p();

  // 5C: Site x Warmth across shadow runs
  p("### Site × Warmth (`err%` / `WDL bp/1k`)");
  p();
  head("site", "run", ...WARMTH_NAMES);
  for (let site = 0; site < SHADOW_SITE_NAMES.length; site++) {
    for (const r of shRuns) {
      const sc = r.led.shadow.filter((c) => c.site === site);
      if (sc.length === 0) continue;
      row(
        SHADOW_SITE_NAMES[site],
        r.label,
        ...WARMTH_NAMES.map((_, w) => {
          const b = sumShadow(sc.filter((c) => c.warmth === w));
          return b.n > 0 ? `${pct(b.errors, b.n - b.capped)}% / ${f(shadowPrice(b), 1)} (n=${b.n})` : "-";
        }),
      );
    }
  }
  p();

  // 5D: Rank 3 diagnostic slices (RFP x evalDiff, RFP x corrAbsSum, RFP x improving, RAZOR x ttLower)
  const latestSh = shRuns[shRuns.length - 1];
  const rfpSh = latestSh.led.shadow.filter((c) => c.site === 0);
  if (rfpSh.length > 0) {
    p(`### Rank 3 Diagnostic: RFP Shadow by \`evalDiff\` (${latestSh.label})`);
    p();
    head("evalDiff bucket", "n", "cap%", "err%", "sev%", "shNodes", "WDL bp/1k");
    for (let eb = 0; eb < EVAL_DIFF_NAMES.length; eb++) {
      const b = sumShadow(rfpSh.filter((c) => c.evalDiffBin === eb));
      if (b.n === 0) continue;
      row(
        EVAL_DIFF_NAMES[eb],
        b.n,
        pct(b.capped, b.n),
        pct(b.errors, b.n - b.capped),
        pct(b.severeErrors, b.n - b.capped),
        b.shadowNodes,
        f(shadowPrice(b), 1),
      );
    }
    p();

    p(`### Rank 3 Diagnostic: RFP Shadow by \`corrAbsSum\` & \`improving\` (${latestSh.label})`);
    p();
    head("slice", "n", "cap%", "err%", "sev%", "shNodes", "WDL bp/1k");
    for (let cb = 0; cb < CORR_ABS_NAMES.length; cb++) {
      const b = sumShadow(rfpSh.filter((c) => c.corrAbsBin === cb));
      if (b.n === 0) continue;
      row(
        `corrAbsSum ${CORR_ABS_NAMES[cb]}`,
        b.n,
        pct(b.capped, b.n),
        pct(b.errors, b.n - b.capped),
        pct(b.severeErrors, b.n - b.capped),
        b.shadowNodes,
        f(shadowPrice(b), 1),
      );
    }
    for (const imp of [0, 1]) {
      const b = sumShadow(rfpSh.filter((c) => c.improving === imp));
      if (b.n === 0) continue;
      row(
        `improving=${imp}`,
        b.n,
        pct(b.capped, b.n),
        pct(b.errors, b.n - b.capped),
        pct(b.severeErrors, b.n - b.capped),
        b.shadowNodes,
        f(shadowPrice(b), 1),
      );
    }
    p();
  }

  const rzrSh = latestSh.led.shadow.filter((c) => c.site === 1);
  if (rzrSh.length > 0) {
    p(`### Rank 3 Diagnostic: Razoring Shadow by \`tBound === BOUND_LOWER\` (${latestSh.label})`);
    p();
    head("slice", "n", "cap%", "err%", "sev%", "shNodes", "WDL bp/1k");
    for (const tl of [0, 1]) {
      const b = sumShadow(rzrSh.filter((c) => c.ttLower === tl));
      if (b.n === 0) continue;
      row(
        tl === 1 ? "tBound == BOUND_LOWER" : "tBound != BOUND_LOWER",
        b.n,
        pct(b.capped, b.n),
        pct(b.errors, b.n - b.capped),
        pct(b.severeErrors, b.n - b.capped),
        b.shadowNodes,
        f(shadowPrice(b), 1),
      );
    }
    p();
  }
}

function deadZoneSummary(runs: Run[]): void {
  const last = runs[runs.length - 1];
  p(`## 6. Dead-Zone & Saturation Summary (${last.label})`);
  p();
  head("subsystem", "mechanism / term", "leverage / fire %", "saturation / note", "status");
  const lmrN = total(last.led.lmr, (c) => c.n);
  if (lmrN > 0) {
    LMR_TERMS.forEach((name, t) => {
      if (name === "base") return;
      const lev = (100 * total(last.led.lmr, (c) => c.terms[t][T_FLIPS])) / lmrN;
      const note =
        name === "hist"
          ? `${pct(
              total(last.led.lmr, (c) => c.histClampedPos + c.histClampedNeg),
              lmrN,
            )}% clamped`
          : `${pct(
              total(last.led.lmr, (c) => c.terms[t][T_FLIP_NODES]),
              total(last.led.lmr, (c) => c.redN),
            )}% redNodes`;
      row("LMR", name, `${f(lev, 2)}%`, note, lev < 1.0 ? "low-leverage" : "active");
    });
    const beat = total(last.led.lmr, (c) => c.beat);
    const deep = (100 * total(last.led.lmr, (c) => c.deeper)) / Math.max(1, beat);
    const shal = (100 * total(last.led.lmr, (c) => c.shallower)) / Math.max(1, beat);
    row(
      "LMR",
      "LMR_DEEPER",
      `${f(deep, 1)}% of beat`,
      `${total(last.led.lmr, (c) => c.deeper)} moves`,
      deep < 1 ? "low-leverage" : "active",
    );
    row(
      "LMR",
      "LMR_SHALLOWER",
      `${f(shal, 1)}% of beat`,
      `${total(last.led.lmr, (c) => c.shallower)} moves`,
      shal < 1 ? "low-leverage" : "active",
    );
  }
  const rfpElig = total(last.led.pre, (c) => c.rfpElig);
  if (rfpElig > 0) {
    PRE_RFP_TERMS.forEach((name, t) => {
      const lev = (100 * total(last.led.pre, (c) => c.rfpFlips[t])) / rfpElig;
      row("Pre-loop", name, `${f(lev, 2)}%`, `of ${rfpElig} elig`, lev < 1.0 ? "low-leverage" : "active");
    });
  }
  const rzrTrig = total(last.led.pre, (c) => c.razorTrig);
  if (rzrTrig > 0) {
    const drop = (100 * total(last.led.pre, (c) => c.razorDrop)) / rzrTrig;
    row(
      "Pre-loop",
      "RAZOR_DROP",
      `${f(drop, 2)}% of trig`,
      `${total(last.led.pre, (c) => c.razorDrop)} drops`,
      drop < 1 ? "low-leverage" : "active",
    );
  }
  const nmpFire = total(last.led.pre, (c) => c.nmpFire);
  if (nmpFire > 0) {
    const cap = (100 * total(last.led.pre, (c) => c.nmpEvalCap)) / nmpFire;
    const zero = (100 * total(last.led.pre, (c) => c.nmpEvalZero)) / nmpFire;
    row(
      "Pre-loop",
      "NMP_EVAL_DIV/MAX",
      `${f(100 - cap - zero, 1)}% interior`,
      `${f(cap, 1)}% cap, ${f(zero, 1)}% zero`,
      cap > 60 || zero > 60 ? "saturated" : "active",
    );
  }
  const seN = total(last.led.se, (c) => c.n);
  if (seN > 0) {
    for (const [idx, label] of [
      [1, "SE ext+2"],
      [2, "SE ext+3"],
      [3, "SE multicut"],
      [5, "SE negCut"],
      [6, "SE negAlpha"],
    ] as [number, string][]) {
      const rate = (100 * total(last.led.se, (c) => c.out[idx])) / seN;
      row("Singular", label, `${f(rate, 2)}%`, `of ${seN} tests`, rate < 1.0 ? "low-leverage" : "active");
    }
  }
  p();
}

function readReport(runs: Run[]): void {
  const order = runs.map((r) => r.label).join(" → ");
  p(`# RatchetHCE Term Ledger: ${order}`);
  p();
  checkInvariants(runs, true);
  redFlags(runs);
  sourceSplitSection(runs);
  preLoopSection(runs);
  lmrSection(runs);
  singularSection(runs);
  stateDriftSection(runs);
  shadowSection(runs);
  deadZoneSummary(runs);
}

// ---------------------------------------------------------------- predict command

/** counts histogram mass in [0, delta) above zero threshold in a signed V_BIN histogram */
function vBandMass(hist: number[], delta: number): number {
  if (delta % V_BIN_WIDTH !== 0 || delta <= 0)
    throw new Error(`delta ${delta} must be a positive multiple of ${V_BIN_WIDTH}`);
  const zero = 1 + V_BIN_COUNT / 2; // bin index of [0, V_BIN_WIDTH)
  const bins = delta / V_BIN_WIDTH;
  let sum = 0;
  for (let i = zero; i < Math.min(hist.length - 1, zero + bins); i++) sum += hist[i];
  return sum;
}

/** counts LMR moves whose `r` rises by +1 when `sum` increases by `delta` (<= 1024) */
function lmrUpMass(c: LmrCell, delta: number): number {
  if (delta % R_BIN_WIDTH !== 0 || delta <= 0 || delta > 1024) {
    throw new Error(`LMR delta ${delta} must be a multiple of ${R_BIN_WIDTH} in (0, 1024]`);
  }
  const bins = delta / R_BIN_WIDTH;
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += c.up[i];
  return sum;
}

interface PredictResult {
  n: number;
  level: number;
  pred: number;
  extra?: string;
}

interface PatchSpec {
  what: string;
  digits: number;
  bands: [number, number][];
  measure: (led: LedgerData, band: [number, number]) => PredictResult;
}

function makeEvalDiffPatch(slopeIdx: number): PatchSpec {
  const slope = EVAL_DIFF_SLOPES[slopeIdx];
  return {
    what: `RFP fire rate (%) replacing binary improving bonus with continuous clamp(${slope} * evalDiff, ±384)`,
    digits: 2,
    bands: [
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
      [5, 5],
      [6, 6],
      [7, 7],
    ],
    measure: (led, b) => {
      const cs = led.pre.filter((c) => c.rfpElig > 0 && inBand(b)(c));
      const n = total(cs, (c) => c.rfpElig);
      const fire = total(cs, (c) => c.rfpFire);
      const add = total(cs, (c) => c.rfpEvalDiffFlips[slopeIdx][0]);
      const rem = total(cs, (c) => c.rfpEvalDiffFlips[slopeIdx][1]);
      return {
        n,
        level: n > 0 ? (100 * fire) / n : 0,
        pred: n > 0 ? (100 * (add - rem)) / n : 0,
        extra: `+${pct(add, n, 2)}% / -${pct(rem, n, 2)}%`,
      };
    },
  };
}

function makeCorrWidenPatch(scaleIdx: number): PatchSpec {
  const scale = CORR_WIDEN_SCALES[scaleIdx];
  return {
    what: `RFP fire rate (%) adding widen-only margin (corrAbsSum * ${scale}) >> 8`,
    digits: 2,
    bands: [
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
      [5, 5],
      [6, 6],
      [7, 7],
    ],
    measure: (led, b) => {
      const cs = led.pre.filter((c) => c.rfpElig > 0 && inBand(b)(c));
      const n = total(cs, (c) => c.rfpElig);
      const fire = total(cs, (c) => c.rfpFire);
      const rem = total(cs, (c) => c.rfpCorrWidenRemoved[scaleIdx]);
      return { n, level: n > 0 ? (100 * fire) / n : 0, pred: n > 0 ? (-100 * rem) / n : 0 };
    },
  };
}

const PATCHES: Record<string, PatchSpec> = {
  "evaldiff-rfp-25": makeEvalDiffPatch(0),
  "evaldiff-rfp-50": makeEvalDiffPatch(1),
  "evaldiff-rfp-75": makeEvalDiffPatch(2),
  "evaldiff-rfp-100": makeEvalDiffPatch(3),
  "rfp-abssum-64": makeCorrWidenPatch(0),
  "rfp-abssum-128": makeCorrWidenPatch(1),
  "rfp-abssum-192": makeCorrWidenPatch(2),
  "rfp-abssum-256": makeCorrWidenPatch(3),
  "razor-ttlower": {
    what: "Razoring trigger rate (%) when gated off on `tBound === BOUND_LOWER`",
    digits: 2,
    bands: [
      [1, 1],
      [2, 2],
      [3, 3],
    ],
    measure: (led, b) => {
      const cs = led.pre.filter((c) => c.razorElig > 0 && inBand(b)(c));
      const n = total(cs, (c) => c.razorElig);
      const trig = total(cs, (c) => c.razorTrig);
      const lb = total(cs, (c) => c.razorLowerBoundTrig);
      const lbNodes = total(cs, (c) => c.razorLowerBoundNodes);
      return {
        n,
        level: n > 0 ? (100 * trig) / n : 0,
        pred: n > 0 ? (-100 * lb) / n : 0,
        extra: `${lb} trigs (${lbNodes} qNodes)`,
      };
    },
  },
  "se-double+32": {
    what: "`ext+2/+3` share (%) of singular tests when `SE_DOUBLE_MARGIN` rises by +32 units (+8 cp)",
    digits: 2,
    bands: SE_BANDS,
    measure: (led, b) => {
      const cs = led.se.filter(inBand(b));
      const n = total(cs, (c) => c.n);
      const d23 = total(cs, (c) => c.out[1] + c.out[2]);
      const lost = total(cs, (c) => vBandMass(c.gapDouble, 32));
      return { n, level: n > 0 ? (100 * d23) / n : 0, pred: n > 0 ? (-100 * lost) / n : 0 };
    },
  },
  "se-triple+64": {
    what: "`ext+3` share (%) of singular tests when `SE_TRIPLE_MARGIN` rises by +64 units (+16 cp)",
    digits: 2,
    bands: SE_BANDS,
    measure: (led, b) => {
      const cs = led.se.filter(inBand(b));
      const n = total(cs, (c) => c.n);
      const d3 = total(cs, (c) => c.out[2]);
      const lost = total(cs, (c) => vBandMass(c.gapTriple, 64));
      return { n, level: n > 0 ? (100 * d3) / n : 0, pred: n > 0 ? (-100 * lost) / n : 0 };
    },
  },
  "lmr-cut+128": {
    what: "mean plies reduced on Cut-node LMR moves when `LMR_CUT_NODE` rises by +128 (0.125 ply)",
    digits: 4,
    bands: LMR_BANDS,
    measure: (led, b) => {
      const cs = led.lmr.filter((c) => c.type === 1 && inBand(b)(c));
      const n = total(cs, (c) => c.n);
      return {
        n,
        level: n > 0 ? total(cs, (c) => c.redPly) / n : 0,
        pred: n > 0 ? total(cs, (c) => lmrUpMass(c, 128)) / n : 0,
      };
    },
  },
};

function predictReport(name: string, specs: string[]): void {
  const patch = PATCHES[name];
  if (!patch) throw new Error(`unknown patch ${name}; known: ${Object.keys(PATCHES).join(", ")}`);
  p(`# Ledger Prediction: ${name}`);
  p();
  p(`Quantity: ${patch.what}. First-order from base ledger alone.`);
  p();
  for (const spec of specs) {
    const [basePart, patchedPath] = spec.split(",");
    const base = load(basePart);
    const actual = patchedPath ? load(`${base.label}=${patchedPath}`) : undefined;
    p(`## ${base.label}`);
    p();
    checkInvariants([base], true);
    if (actual) checkInvariants([{ label: `${base.label} patched`, led: actual.led }], false);

    const all = total(patch.bands, (b) => patch.measure(base.led, b).n);
    const hasExtra = patch.bands.some((b) => patch.measure(base.led, b).extra !== undefined);
    head(
      "depth",
      "% of eligible",
      "base",
      "predicted Δ",
      ...(hasExtra ? ["detail"] : []),
      ...(actual ? ["actual Δ", "feedback", "error", "patched/base n"] : []),
    );
    let scored = 0;
    let within25 = 0;
    let beyond50 = 0;
    for (const b of patch.bands) {
      const m = patch.measure(base.led, b);
      const cells: (string | number)[] = [
        bandName(b),
        pct(m.n, all),
        f(m.level, patch.digits),
        sgn(m.pred, patch.digits),
      ];
      if (hasExtra) cells.push(m.extra ?? "");
      if (actual) {
        const q = patch.measure(actual.led, b);
        const change = q.level - m.level;
        const err = Math.abs(change) > 1e-9 ? Math.abs(m.pred - change) / Math.abs(change) : NaN;
        cells.push(
          sgn(change, patch.digits),
          sgn(change - m.pred, patch.digits),
          Number.isFinite(err) ? `${f(100 * err, 0)}%` : "-",
          m.n > 0 ? f(q.n / m.n, 3) : "-",
        );
        if (m.n >= 0.05 * all && Number.isFinite(err)) {
          scored++;
          if (err <= 0.25) within25++;
          if (err > 0.5) beyond50++;
        }
      }
      row(...cells);
    }
    p();
    if (actual && scored > 0) {
      const verdict = within25 === scored ? "PASS" : beyond50 > scored / 2 ? "STOP: feedback dominates" : "MIXED";
      p(`Scored bands (5%+ eligible): ${scored}. Within 25%: ${within25}. Beyond 50%: ${beyond50}. **${verdict}**`);
      p();
    }
  }
}

// ---------------------------------------------------------------- cli

const argv = process.argv.slice(2);
const oi = argv.indexOf("--out");
const outPath = oi >= 0 ? argv.splice(oi, 2)[1] : undefined;
const [cmd, ...rest] = argv;
if (cmd === "read" && rest.length > 0) {
  readReport(rest.map(load));
} else if (cmd === "predict" && rest.length >= 2) {
  predictReport(rest[0], rest.slice(1));
} else {
  const patches = Object.keys(PATCHES).join("|");
  console.error(
    `usage:\n  bun bench/ledger.ts read <label=file>... [--out file]\n` +
      `  bun bench/ledger.ts predict <${patches}> <label=base[,patched]>... [--out file]`,
  );
  process.exit(2);
}
const text = `${out.join("\n")}\n`;
if (outPath) writeFileSync(outPath, text);
else process.stdout.write(text);
