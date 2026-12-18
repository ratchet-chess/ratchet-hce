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
import { T3A_TABLE } from "./t3a-tables.ts";
import { type QStates, compactLayout } from "./records.ts";

const FILE = join(import.meta.dirname, "../../engines/ratchet/psq-tables.ts");
const SYMBOLS = ["KB_PSQ_MG", "KB_PSQ_EG"] as const;
const KING_SYMBOLS = ["KB_KING_MG", "KB_KING_EG"] as const;

export interface FitFormat {
  qstates: QStates;
  jointPp: boolean;
  jointPnp: boolean;
  jointPpRel: boolean;
  jointT3a: boolean;
  psqEntries: number;
  kingBaseOff: number;
  kingStateOff: number;
  kingStateEntries: number;
  ppOff: number;
  pnpOff: number;
  ppRelOff: number;
  t3aOff: number;
  totalFloats: number;
}

/** exact layout of a tools/psqt/fit.ts or terms-fit.ts output .f32 file */
export function fitFormatOf(
  qstates: QStates,
  jointPp: boolean,
  jointPnp = false,
  jointPpRel = false,
  jointT3a = false,
): FitFormat {
  const psqEntries = compactLayout(qstates).totalEntries;
  const kingBaseOff = psqEntries * 2;
  const kingStateOff = kingBaseOff + 128;
  const kingStateEntries = qstates > 1 ? qstates * 64 : 0;
  const ppOff = kingStateOff + kingStateEntries * 2;
  const pnpOff = ppOff + (jointPp ? KP_PP_TABLE : 0);
  const ppRelOff = pnpOff + (jointPnp ? PNP_TABLE : 0);
  const t3aOff = ppRelOff + (jointPpRel ? PP_REL_TABLE : 0);
  const totalFloats = t3aOff + (jointT3a ? T3A_TABLE : 0);
  return {
    qstates,
    jointPp,
    jointPnp,
    jointPpRel,
    jointT3a,
    psqEntries,
    kingBaseOff,
    kingStateOff,
    kingStateEntries,
    ppOff,
    pnpOff,
    ppRelOff,
    t3aOff,
    totalFloats,
  };
}

/** detects the fit format from a .f32 float count */
export function detectFitFormat(floatCount: number): FitFormat {
  for (const q of [1, 2, 4] as const) {
    for (const jointPp of [false, true]) {
      for (const jointPnp of [false, true]) {
        for (const jointPpRel of [false, true]) {
          for (const jointT3a of [false, true]) {
            const fmt = fitFormatOf(q, jointPp, jointPnp, jointPpRel, jointT3a);
            if (fmt.totalFloats === floatCount) return fmt;
          }
        }
      }
    }
  }
  throw new Error(`unrecognized fit length ${floatCount} floats`);
}

export interface EnginePsqTables {
  qstates: QStates;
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

/** reads the engine's present king-bucketed PSQT and optional per-state king residual tables */
export function readEngineTables(): EnginePsqTables {
  const text = readFileSync(FILE, "utf8");
  const qstates = readQStates();
  const expected = compactLayout(qstates).totalEntries;
  const [mg, eg] = SYMBOLS.map((symbol) => {
    const values = findDeclaration(text, symbol, FILE).literals.map((l) => l.value);
    if (values.length !== expected) {
      throw new Error(`${symbol} has ${values.length} entries, expected ${expected} for qstates=${qstates}`);
    }
    return Int16Array.from(values);
  });
  if (qstates === 1) return { qstates, mg, eg, kingMg: null, kingEg: null };
  const [kingMg, kingEg] = KING_SYMBOLS.map((symbol) => {
    const values = findDeclaration(text, symbol, FILE).literals.map((l) => l.value);
    if (values.length !== qstates * 64) {
      throw new Error(`${symbol} has ${values.length} entries, expected ${qstates * 64}`);
    }
    return Int16Array.from(values);
  });
  return { qstates, mg, eg, kingMg, kingEg };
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
