/**
 * The king-bucketed tables as engines/ratchet/psq-tables.ts holds them, read and written for tools/psqt/fit.ts and
 * write.ts. Handles legacy 1-state tables (32 x 640) as well as compact queen-state tables (KB_QSTATES = 2 or 4)
 * with per-state king residuals (KB_KING_MG, KB_KING_EG).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findDeclaration } from "../texel/source.ts";
import { KP_PP_TABLE } from "./kp-tables.ts";
import { PNP_TABLE } from "./pnp-tables.ts";
import { PP_REL_TABLE } from "./pprel-tables.ts";
import { SHST9_TABLE } from "./shst9-tables.ts";
import { T3A_TABLE } from "./t3a-tables.ts";
import { KB_LAYOUTS, KB_LAYOUT_LIST, type KbLayoutSpec, type QStates, compactLayout } from "./records.ts";

/** 5 MG + 5 EG material deltas folded out of zero-mean KB_PSQ into params.ts MAT_MG/MAT_EG[1..5] */
export const MAT_DELTAS = 10;

const FILE = join(import.meta.dirname, "../../engines/ratchet/psq-tables.ts");
const SYMBOLS = ["KB_PSQ_MG", "KB_PSQ_EG"] as const;
const KING_SYMBOLS = ["KB_KING_MG", "KB_KING_EG"] as const;

export interface FitFormat {
  qstates: QStates;
  kbLayout: KbLayoutSpec;
  jointPp: boolean;
  jointPnp: boolean;
  jointT3a: boolean;
  jointMat: boolean;
  jointPpRel: boolean;
  jointShSt9: boolean;
  psqEntries: number;
  kingBaseOff: number;
  kingStateOff: number;
  kingStateEntries: number;
  ppOff: number;
  pnpOff: number;
  t3aOff: number;
  matOff: number;
  ppRelOff: number;
  shSt9Off: number;
  totalFloats: number;
}

/** exact layout of a tools/psqt/fit.ts or terms-fit.ts output .f32 file */
export function fitFormatOf(
  qstates: QStates,
  jointPp: boolean,
  jointPnp = false,
  jointT3a = false,
  jointMat = false,
  kbLayout: KbLayoutSpec = KB_LAYOUTS.full64,
  jointPpRel = false,
  jointShSt9 = false,
): FitFormat {
  const layout = qstates === 2 ? kbLayout : KB_LAYOUTS.full64;
  const psqEntries = compactLayout(qstates, layout).totalEntries;
  const kingBaseOff = psqEntries * 2;
  const kingStateOff = kingBaseOff + 128;
  const kingStateEntries = qstates > 1 ? qstates * 64 : 0;
  const ppOff = kingStateOff + kingStateEntries * 2;
  const pnpOff = ppOff + (jointPp ? KP_PP_TABLE : 0);
  const t3aOff = pnpOff + (jointPnp ? PNP_TABLE : 0);
  const matOff = t3aOff + (jointT3a ? T3A_TABLE : 0);
  const ppRelOff = matOff + (jointMat ? MAT_DELTAS : 0);
  const shSt9Off = ppRelOff + (jointPpRel ? PP_REL_TABLE : 0);
  const totalFloats = shSt9Off + (jointShSt9 ? SHST9_TABLE : 0);
  return {
    qstates,
    kbLayout: layout,
    jointPp,
    jointPnp,
    jointT3a,
    jointMat,
    jointPpRel,
    jointShSt9,
    psqEntries,
    kingBaseOff,
    kingStateOff,
    kingStateEntries,
    ppOff,
    pnpOff,
    t3aOff,
    matOff,
    ppRelOff,
    shSt9Off,
    totalFloats,
  };
}

/** detects the fit format from a .f32 float count, checking `preferredLayout` first when provided */
export function detectFitFormat(floatCount: number, preferredLayout?: KbLayoutSpec): FitFormat {
  const layouts = preferredLayout
    ? [preferredLayout, ...KB_LAYOUT_LIST.filter((l) => l.name !== preferredLayout.name)]
    : KB_LAYOUT_LIST;
  for (const layout of layouts) {
    for (const q of [2, 1, 4] as const) {
      if (q !== 2 && layout.name !== "full64") continue;
      for (const jointPp of [false, true]) {
        for (const jointPnp of [false, true]) {
          for (const jointT3a of [false, true]) {
            for (const jointMat of [false, true]) {
              for (const jointPpRel of [false, true]) {
                for (const jointShSt9 of jointT3a ? [false, true] : [false]) {
                  const fmt = fitFormatOf(q, jointPp, jointPnp, jointT3a, jointMat, layout, jointPpRel, jointShSt9);
                  if (fmt.totalFloats === floatCount) return fmt;
                }
              }
            }
          }
        }
      }
    }
  }
  throw new Error(`unrecognized fit length ${floatCount} floats`);
}

export interface EnginePsqTables {
  qstates: QStates;
  kbLayout: KbLayoutSpec;
  mg: Int16Array;
  eg: Int16Array;
  kingMg: Int16Array | null;
  kingEg: Int16Array | null;
}

/** detects KB_QSTATES in engines/ratchet/psq-tables.ts (1 when absent) */
export function readQStates(): QStates {
  const text = readFileSync(FILE, "utf8");
  const match = text.match(/export const KB_QSTATES\s*(?::\s*i32)?\s*=\s*(\d+)/);
  const q = match ? Number(match[1]) : 1;
  if (q !== 1 && q !== 2 && q !== 4) throw new Error(`unexpected KB_QSTATES ${q} in ${FILE}`);
  return q;
}

/** detects the KB_PSQ bucket layout from KB_BUCKETS_Q0/Q1 in engines/ratchet/psq-tables.ts */
export function readKbLayout(): KbLayoutSpec {
  const text = readFileSync(FILE, "utf8");
  const m0 = text.match(/export const KB_BUCKETS_Q0\s*(?::\s*i32)?\s*=\s*(\d+)/);
  const m1 = text.match(/export const KB_BUCKETS_Q1\s*(?::\s*i32)?\s*=\s*(\d+)/);
  const q0 = m0 ? Number(m0[1]) : 32;
  const q1 = m1 ? Number(m1[1]) : 32;
  const found = KB_LAYOUT_LIST.find((l) => l.q0Buckets === q0 && l.q1Buckets === q1);
  if (!found) throw new Error(`unsupported KB_PSQ layout q0=${q0} q1=${q1} in ${FILE}`);
  return found;
}

/** reads the engine's present king-bucketed PSQT and optional per-state king residual tables */
export function readEngineTables(): EnginePsqTables {
  const text = readFileSync(FILE, "utf8");
  const qstates = readQStates();
  const kbLayout = qstates === 2 ? readKbLayout() : KB_LAYOUTS.full64;
  const expected = compactLayout(qstates, kbLayout).totalEntries;
  const [mg, eg] = SYMBOLS.map((symbol) => {
    const values = findDeclaration(text, symbol, FILE).literals.map((l) => l.value);
    if (values.length !== expected) {
      throw new Error(
        `${symbol} has ${values.length} entries, expected ${expected} for qstates=${qstates} (${kbLayout.name})`,
      );
    }
    return Int16Array.from(values);
  });
  if (qstates === 1) return { qstates, kbLayout, mg, eg, kingMg: null, kingEg: null };
  const [kingMg, kingEg] = KING_SYMBOLS.map((symbol) => {
    const values = findDeclaration(text, symbol, FILE).literals.map((l) => l.value);
    if (values.length !== qstates * 64) {
      throw new Error(`${symbol} has ${values.length} entries, expected ${qstates * 64}`);
    }
    return Int16Array.from(values);
  });
  return { qstates, kbLayout, mg, eg, kingMg, kingEg };
}

/** legacy helper for 1-state tables: [middlegame, endgame] */
export function readTables(): [Int16Array, Int16Array] {
  const { mg, eg } = readEngineTables();
  return [mg, eg];
}

function replaceSymbol(text: string, symbol: string, table: Int16Array): string {
  const literals = findDeclaration(text, symbol, FILE).literals;
  const open = text.lastIndexOf("[", literals[0].start);
  const close = text.indexOf("]", literals[literals.length - 1].end);
  const lines: string[] = [];
  for (let i = 0; i < table.length; i += 16) {
    lines.push(`  ${Array.from(table.subarray(i, i + 16), (v) => String(v).padStart(5)).join(",")},`);
  }
  return `${text.slice(0, open + 1)}\n${lines.join("\n")}\n${text.slice(close)}`;
}

/** writes the PSQT (and optional per-state king residual) tables into engines/ratchet/psq-tables.ts */
export function writeTables(
  mg: Int16Array,
  eg: Int16Array,
  kingMg?: Int16Array | null,
  kingEg?: Int16Array | null,
): void {
  let text = readFileSync(FILE, "utf8");
  text = replaceSymbol(text, SYMBOLS[0], mg);
  text = replaceSymbol(text, SYMBOLS[1], eg);
  if (kingMg && kingEg) {
    text = replaceSymbol(text, KING_SYMBOLS[0], kingMg);
    text = replaceSymbol(text, KING_SYMBOLS[1], kingEg);
  }
  writeFileSync(FILE, text);
}
