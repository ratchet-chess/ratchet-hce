/**
 * 3x3 multi-file king-pawn shield and storm bitmask tables cached in kpTable (engines/ratchet/kp-tables.ts),
 * for tools/psqt/terms-fit.ts, terms-check.ts, and write.ts:
 * - KP_SHIELD9_MG/EG: 2 flank buckets (wing a/b vs center c/d) x 512 9-bit own-pawn windows (kr+1..kr+3)
 * - KP_STORM9_MG/EG:  2 flank buckets (wing a/b vs center c/d) x 512 9-bit enemy-pawn windows (kr+2..kr+4)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findDeclaration } from "../texel/source.ts";
import { type Pieces, mirrorOf } from "./records.ts";

export const SHST9_PAR_LEN = 512;
export const SHST9_LEN = 1024;
export const SHST9_TABLE = SHST9_LEN * 4; // 4,096 floats (shieldMg, shieldEg, stormMg, stormEg)

const KP_FILE = join(import.meta.dirname, "../../engines/ratchet/kp-tables.ts");
const SYMBOLS = ["KP_SHIELD9_MG", "KP_SHIELD9_EG", "KP_STORM9_MG", "KP_STORM9_EG"] as const;
const REV3 = [0, 4, 2, 6, 1, 5, 3, 7] as const;

export interface ShSt9Tables {
  shieldMg: Int16Array;
  shieldEg: Int16Array;
  stormMg: Int16Array;
  stormEg: Int16Array;
}

export function zeroShSt9Tables(): ShSt9Tables {
  return {
    shieldMg: new Int16Array(SHST9_LEN),
    shieldEg: new Int16Array(SHST9_LEN),
    stormMg: new Int16Array(SHST9_LEN),
    stormEg: new Int16Array(SHST9_LEN),
  };
}

function readSymbol(file: string, text: string, symbol: string, expected: number): Int16Array {
  const values = findDeclaration(text, symbol, file).literals.map((l) => l.value);
  if (values.length !== expected) {
    throw new Error(`${symbol} has ${values.length} entries, expected ${expected}`);
  }
  return Int16Array.from(values);
}

function replaceSymbol(file: string, text: string, symbol: string, table: Int16Array): string {
  const literals = findDeclaration(text, symbol, file).literals;
  const open = text.lastIndexOf("[", literals[0].start);
  const close = text.indexOf("]", literals[literals.length - 1].end);
  const lines: string[] = [];
  for (let i = 0; i < table.length; i += 16) {
    lines.push(`  ${Array.from(table.subarray(i, i + 16), (v) => String(v).padStart(5)).join(",")},`);
  }
  return `${text.slice(0, open + 1)}\n${lines.join("\n")}\n${text.slice(close)}`;
}

/** reads the engine's present KP_SHIELD9_MG and KP_STORM9_MG (and optional EG) tables from kp-tables.ts */
export function readShSt9Tables(): ShSt9Tables {
  const kpText = readFileSync(KP_FILE, "utf8");
  const hasEg = kpText.includes(`const ${SYMBOLS[1]}`) && kpText.includes(`const ${SYMBOLS[3]}`);
  return {
    shieldMg: readSymbol(KP_FILE, kpText, SYMBOLS[0], SHST9_LEN),
    shieldEg: hasEg ? readSymbol(KP_FILE, kpText, SYMBOLS[1], SHST9_LEN) : new Int16Array(SHST9_LEN),
    stormMg: readSymbol(KP_FILE, kpText, SYMBOLS[2], SHST9_LEN),
    stormEg: hasEg ? readSymbol(KP_FILE, kpText, SYMBOLS[3], SHST9_LEN) : new Int16Array(SHST9_LEN),
  };
}

/** writes fitted KP_SHIELD9_MG and KP_STORM9_MG (and optional EG) tables into kp-tables.ts */
export function writeShSt9Tables(
  shieldMg: Int16Array,
  shieldEg: Int16Array,
  stormMg: Int16Array,
  stormEg: Int16Array,
): void {
  let kpText = readFileSync(KP_FILE, "utf8");
  kpText = replaceSymbol(KP_FILE, kpText, SYMBOLS[0], shieldMg);
  if (kpText.includes(`const ${SYMBOLS[1]}`)) kpText = replaceSymbol(KP_FILE, kpText, SYMBOLS[1], shieldEg);
  kpText = replaceSymbol(KP_FILE, kpText, SYMBOLS[2], stormMg);
  if (kpText.includes(`const ${SYMBOLS[3]}`)) kpText = replaceSymbol(KP_FILE, kpText, SYMBOLS[3], stormEg);
  writeFileSync(KP_FILE, kpText);
}

/** evaluates 3x3 king-pawn shield + storm bitmask sum (White - Black) in out[0]=mg, out[1]=eg */
export function shSt9Sum(pieces: Pieces, tbl: ShSt9Tables, out: Float64Array): void {
  let wp = 0n;
  let bp = 0n;
  for (let k = 0; k < pieces.count; k++) {
    if (pieces.types[k] !== 0) continue;
    const bit = 1n << BigInt(pieces.squares[k]);
    if (pieces.colors[k] === 0) wp |= bit;
    else bp |= bit;
  }
  let mg = 0;
  let eg = 0;
  for (let us = 0; us < 2; us++) {
    const ourKing = us === 0 ? pieces.whiteKing : pieces.blackKing;
    const relK = us === 0 ? ourKing : ourKing ^ 56;
    if (relK >> 3 > 2) continue;
    const kFlip = mirrorOf(ourKing);
    const kf = (ourKing ^ kFlip) & 7;
    const f0 = kf === 0 ? 0 : kf - 1;
    const flankOff = kf <= 1 ? 0 : 512;
    const rawStart = kFlip === 0 ? f0 : 5 - f0;
    const step = us === 0 ? 8 : -8;
    const rowBase = (ourKing >> 3) * 8 + rawStart;
    const ours = us === 0 ? wp : bp;
    const theirs = us === 0 ? bp : wp;
    let s0 = Number((ours >> BigInt(rowBase + step)) & 7n);
    let s1 = Number((ours >> BigInt(rowBase + step * 2)) & 7n);
    let s2 = Number((ours >> BigInt(rowBase + step * 3)) & 7n);
    let t0 = Number((theirs >> BigInt(rowBase + step * 2)) & 7n);
    let t1 = Number((theirs >> BigInt(rowBase + step * 3)) & 7n);
    let t2 = Number((theirs >> BigInt(rowBase + step * 4)) & 7n);
    if (kFlip !== 0) {
      s0 = REV3[s0];
      s1 = REV3[s1];
      s2 = REV3[s2];
      t0 = REV3[t0];
      t1 = REV3[t1];
      t2 = REV3[t2];
    }
    const shIdx = flankOff | (s2 << 6) | (s1 << 3) | s0;
    const stIdx = flankOff | (t2 << 6) | (t1 << 3) | t0;
    const sign = us === 0 ? 1 : -1;
    mg += sign * (tbl.shieldMg[shIdx] + tbl.stormMg[stIdx]);
    eg += sign * (tbl.shieldEg[shIdx] + tbl.stormEg[stIdx]);
  }
  out[0] = mg;
  out[1] = eg;
}
