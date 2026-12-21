/**
 * The eval's parts per position, for the endgame reads (diag.ts, scale-opt.ts): the stats build's evalWith leaves
 * them in scratch words (engines/ratchet/stats-slots.ts, X_EVAL), and `readParts` reads them for every position of a
 * dataset. Each position's parts, recombined by the engine's own integer arithmetic, must give the eval the build
 * returned; the first that does not stops the read, since a read of parts that do not make the eval reads nothing.
 *
 * A position's bucket fields are from the side its endgame half favors, as endgameScale takes it: White when that
 * half is above 0, else Black.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Engine, type Stats } from "../../host/wasm.ts";
import * as slots from "../../engines/ratchet/stats-slots.ts";
import { blankPosition, decodeRecord, readDatasetRaw } from "./dataset.ts";

const REPO = join(import.meta.dirname, "..", "..");
/** engine units per centipawn, engines/ratchet/eval.ts UNITS_PER_CP */
export const UNITS_PER_CP = 1;
const PHASE_MAX = 24;
const EVAL_MAX = 15000;

/** the nine per-color eval subsystems, in E_SUB_* order (engines/ratchet/stats-slots.ts) */
export const SUBSYSTEMS = [
  "psq",
  "pawns",
  "shelter",
  "passers",
  "mobility",
  "pieces",
  "space",
  "threats",
  "kingSafety",
] as const;
export type Subsystem = (typeof SUBSYSTEMS)[number];
/** scratch words per position for the per-color MG/EG subtotals: 9 subsystems × [wMg, wEg, bMg, bEg] */
export const SUB_STRIDE = slots.E_SUB_COUNT * 4;

/** reads the last evalWith's per-color MG/EG subtotals into `dst` at `offset`, returning global terms */
export function readEvalSubtotals(
  stats: Stats,
  dst: Int32Array,
  offset = 0,
): { tempoMg: number; tempoEg: number; complexityEg: number } {
  const base = slots.X_EVAL + slots.E_SUB_BASE;
  for (let i = 0; i < SUB_STRIDE; i++) dst[offset + i] = stats.statScratch(base + i);
  return {
    tempoMg: stats.statScratch(slots.X_EVAL + slots.E_TEMPO_MG),
    tempoEg: stats.statScratch(slots.X_EVAL + slots.E_TEMPO_EG),
    complexityEg: stats.statScratch(slots.X_EVAL + slots.E_COMPLEXITY_EG),
  };
}

/** checks that per-color subtotals + tempo (+ complexity when phase < 24) recombine to E_MG and E_EG */
export function checkEvalSubtotals(
  sub: Int32Array,
  offset: number,
  tempoMg: number,
  tempoEg: number,
  complexityEg: number,
  mg: number,
  eg: number,
  phase: number,
): string | null {
  let sumMg = tempoMg;
  let sumEg = tempoEg + complexityEg;
  for (let k = 0; k < slots.E_SUB_COUNT; k++) {
    const a = offset + k * 4;
    sumMg += sub[a] - sub[a + 2];
    sumEg += sub[a + 1] - sub[a + 3];
  }
  if (sumMg !== mg) return `mg subtotals sum ${sumMg} != E_MG ${mg}`;
  if (phase < PHASE_MAX && sumEg !== eg) return `eg subtotals sum ${sumEg} != E_EG ${eg}`;
  return null;
}

/** endgameScale's branch names by B_ value, for the tables */
export const BRANCHES: string[] = [];
for (const [name, value] of Object.entries(slots)) {
  if (name.startsWith("B_")) BRANCHES[value as number] = name.slice(2).toLowerCase().replaceAll("_", "-");
}

/** every read position's parts and labels, one entry per index */
export interface Parts {
  count: number;
  /** White's middlegame half, in engine units */
  mg: Int32Array;
  /** White's endgame half after complexity, before the scale */
  eg: Int32Array;
  /** endgameScale's return, out of 256 */
  scale: Int32Array;
  phase: Int32Array;
  branch: Int32Array;
  /** KXK mop-up from White's view */
  mop: Int32Array;
  /** per-color subsystem subtotals: SUB_STRIDE words per position, [wMg, wEg, bMg, bEg] per SUBSYSTEMS entry */
  sub: Int32Array;
  /** tempo middlegame and endgame halves, White's view */
  tempoMg: Int32Array;
  tempoEg: Int32Array;
  /** endgame complexity adjustment, White's view (0 at full phase) */
  complexityEg: Int32Array;
  /** the game's result from White's view: 1, 1/2, 0 or a mean */
  result: Float64Array;
  valid: Uint8Array;
  /** 0 when the endgame half favors White, else 1 */
  strong: Uint8Array;
  /** the pieces other than kings and pawns, strong side first, as `RBvR` */
  pieces: string[];
  /** strong pawns minus weak pawns */
  diff: Int16Array;
  /** strong pawns and weak pawns, as `3-2` */
  pawns: string[];
  men: Uint8Array;
}

/** the eval from White's view in engine units, with the endgame half at `scale` out of 256 */
export function recombine(p: Parts, i: number, scale = p.scale[i]): number {
  if (p.branch[i] === slots.B_DRAWN) return 0;
  let v = p.mg[i];
  const phase = p.phase[i];
  if (phase < PHASE_MAX) {
    const eg = Math.trunc((p.eg[i] * scale) / 256);
    // evalWith's cannotWin: where the stronger side cannot win, both halves take the scale
    if (WHOLE.has(p.branch[i])) v = Math.trunc((v * scale) / 256);
    v = Math.trunc((v * phase + eg * (PHASE_MAX - phase)) / PHASE_MAX);
  }
  v += p.mop[i];
  return Math.max(Math.min(v, EVAL_MAX), -EVAL_MAX);
}

const LETTERS = " PNBRQK";

/** the branches that scale both halves, evalWith's cannotWin */
const WHOLE = new Set([slots.B_NO_PAWNS_MINOR, slots.B_NO_PAWNS_GRADED, slots.B_WRONG_BISHOP, slots.B_FORTRESS]);

/** the stats build, built when missing */
function statsBuild(): string {
  const wasm = join(REPO, "build", "ratchet-stats.wasm");
  if (!existsSync(wasm)) throw new Error(`no ${wasm}: run bun run build:stats`);
  return wasm;
}

/**
 * Reads the parts of a dataset's positions whose phase is below `maxPhase`, with a result label. The read starts at
 * record `from` and stops after `limit` records. Throws at the first position whose parts do not recombine to its eval.
 */
export async function readParts(dataset: string, maxPhase = PHASE_MAX, limit = Infinity, from = 0): Promise<Parts> {
  const engine = await Engine.load(statsBuild());
  const stats = engine.stats;
  const { records, header } = readDatasetRaw(dataset);
  const total = Math.min(header.count, from + limit);
  const keep: number[][] = [];
  const subs: number[] = [];
  const tempoMg: number[] = [];
  const tempoEg: number[] = [];
  const complexityEg: number[] = [];
  const subOne = new Int32Array(SUB_STRIDE);
  const result: number[] = [];
  const valid: number[] = [];
  const strong: number[] = [];
  const pieces: string[] = [];
  const diff: number[] = [];
  const pawns: string[] = [];
  const men: number[] = [];
  const pos = blankPosition();
  const word = (e: number) => stats.statScratch(slots.X_EVAL + e);
  for (let n = from; n < total; n++) {
    decodeRecord(records, n, pos);
    if (Number.isNaN(pos.result)) continue;
    engine.setBoard(pos.board, pos.side, pos.castling, pos.ep, pos.halfmove, pos.fullmove);
    const units = engine.evaluateUnits();
    const b = word(slots.E_BRANCH);
    // a draw by material sets the branch alone, so its other words are the last position's
    const drawn = b === slots.B_DRAWN;
    const w = drawn ? [0, 0, 256, 0] : [word(slots.E_MG), word(slots.E_EG), word(slots.E_SCALE), word(slots.E_PHASE)];
    const mop = drawn ? 0 : word(slots.E_MOP);
    const one: Parts = {
      count: 1,
      mg: Int32Array.of(w[0]),
      eg: Int32Array.of(w[1]),
      scale: Int32Array.of(w[2]),
      phase: Int32Array.of(w[3]),
      branch: Int32Array.of(b),
      mop: Int32Array.of(mop),
    } as Parts;
    const white = pos.side === 0 ? units : -units;
    const again = recombine(one, 0);
    if (again !== white)
      throw new Error(
        `record ${n}: the parts give ${again}, the eval ${white} (White's view, units); ` +
          `parts ${w.join(",")} ${b} ${mop}`,
      );
    let g = { tempoMg: 0, tempoEg: 0, complexityEg: 0 };
    if (drawn) {
      subOne.fill(0);
    } else {
      g = readEvalSubtotals(stats, subOne, 0);
      const err = checkEvalSubtotals(subOne, 0, g.tempoMg, g.tempoEg, g.complexityEg, w[0], w[1], w[3]);
      if (err) throw new Error(`record ${n}: ${err}`);
    }
    if (b !== slots.B_DRAWN && w[3] >= maxPhase) continue;
    keep.push([w[0], w[1], w[2], w[3], b, mop]);
    for (let k = 0; k < SUB_STRIDE; k++) subs.push(subOne[k]);
    tempoMg.push(g.tempoMg);
    tempoEg.push(g.tempoEg);
    complexityEg.push(g.complexityEg);
    result.push(pos.result);
    valid.push(pos.valid ? 1 : 0);
    const s = w[1] > 0 ? 0 : 1;
    strong.push(s);
    const count = [new Array<number>(7).fill(0), new Array<number>(7).fill(0)];
    let m = 0;
    for (const c of pos.board) {
      if (!c) continue;
      count[c >> 3][c & 7]++;
      m++;
    }
    const side = (c: number) => [5, 4, 3, 2].map((t) => LETTERS[t].repeat(count[c][t])).join("");
    pieces.push(`${side(s)}v${side(s ^ 1)}`);
    diff.push(count[s][1] - count[s ^ 1][1]);
    pawns.push(`${count[s][1]}-${count[s ^ 1][1]}`);
    men.push(m);
  }
  const col = (k: number) => Int32Array.from(keep, (r) => r[k]);
  return {
    count: keep.length,
    mg: col(0),
    eg: col(1),
    scale: col(2),
    phase: col(3),
    branch: col(4),
    mop: col(5),
    sub: Int32Array.from(subs),
    tempoMg: Int32Array.from(tempoMg),
    tempoEg: Int32Array.from(tempoEg),
    complexityEg: Int32Array.from(complexityEg),
    result: Float64Array.from(result),
    valid: Uint8Array.from(valid),
    strong: Uint8Array.from(strong),
    pieces,
    diff: Int16Array.from(diff),
    pawns,
    men: Uint8Array.from(men),
  };
}

/** the fields a bucket can be keyed by */
export const FIELDS = ["branch", "pieces", "diff", "pawns", "men", "phase", "band"] as const;

/** the lower edges of the eval's bands, in centipawns from the strong side */
const BANDS = [-Infinity, 0, 50, 100, 150, 200, 300, 500];
export type Field = (typeof FIELDS)[number];

/** position `i`'s bucket under `by` */
export function bucketOf(p: Parts, i: number, by: Field[]): string {
  return by
    .map((f) => {
      if (f === "branch") return BRANCHES[p.branch[i]];
      if (f === "diff") return (p.diff[i] > 0 ? "+" : "") + p.diff[i];
      if (f === "pieces") return p.pieces[i] === "v" ? "pawns" : p.pieces[i];
      if (f === "band") {
        const cp = ((p.strong[i] ? -1 : 1) * recombine(p, i)) / UNITS_PER_CP;
        const at = BANDS.findLastIndex((edge) => cp >= edge);
        return at === 0 ? "<0" : at === BANDS.length - 1 ? `${BANDS[at]}+` : `${BANDS[at]}-${BANDS[at + 1]}`;
      }
      return String(p[f][i]);
    })
    .join(" ");
}

/** parses `--by`'s comma-separated fields */
export function parseBy(text: string): Field[] {
  const by = text.split(",").filter(Boolean) as Field[];
  for (const f of by) if (!FIELDS.includes(f)) throw new Error(`--by takes ${FIELDS.join(", ")}, not ${f}`);
  return by;
}

/** the map's K, which the eval's fits hold (tools/texel/maps/ratchet.json) */
export function mapK(): number {
  const map = JSON.parse(readFileSync(join(REPO, "tools", "texel", "maps", "ratchet.json"), "utf8")) as { k: number };
  return map.k;
}
