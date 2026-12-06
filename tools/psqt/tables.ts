/**
 * The king-bucketed tables as engines/ratchet/psq-tables.ts holds them, read and written for tools/psqt/fit.ts and
 * write.ts. Each table is [bucket][class][square], as tools/psqt/records.ts indexes it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findDeclaration } from "../texel/source.ts";
import { BUCKETS, STRIDE } from "./records.ts";

const FILE = join(import.meta.dirname, "../../engines/ratchet/psq-tables.ts");
const SYMBOLS = ["KB_PSQ_MG", "KB_PSQ_EG"] as const;

/** the engine's tables: [middlegame, endgame] */
export function readTables(): [Int16Array, Int16Array] {
  const text = readFileSync(FILE, "utf8");
  const [mg, eg] = SYMBOLS.map((symbol) => {
    const values = findDeclaration(text, symbol, FILE).literals.map((l) => l.value);
    if (values.length !== BUCKETS * STRIDE) throw new Error(`${symbol} has ${values.length} entries`);
    return Int16Array.from(values);
  });
  return [mg, eg];
}

/** writes the tables into the engine's file, sixteen entries a line, and leaves the rest of the file as it is */
export function writeTables(mg: Int16Array, eg: Int16Array): void {
  let text = readFileSync(FILE, "utf8");
  for (const [symbol, table] of [
    [SYMBOLS[0], mg],
    [SYMBOLS[1], eg],
  ] as const) {
    const literals = findDeclaration(text, symbol, FILE).literals;
    const open = text.lastIndexOf("[", literals[0].start);
    const close = text.indexOf("]", literals[literals.length - 1].end);
    const lines: string[] = [];
    for (let i = 0; i < table.length; i += 16) {
      lines.push(`  ${Array.from(table.subarray(i, i + 16), (v) => String(v).padStart(5)).join(",")},`);
    }
    text = `${text.slice(0, open + 1)}\n${lines.join("\n")}\n${text.slice(close)}`;
  }
  writeFileSync(FILE, text);
}
