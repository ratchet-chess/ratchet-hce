/**
 * King-pawn tables read and written inside engines/ratchet/kp-tables.ts, for tools/psqt/kp-fit.ts and kp-write.ts.
 * Own-own pairs store only the 1,128 unordered pairs (0 <= a < b < 48) in row-major upper-triangle order; own-enemy
 * pairs store all 2,304 ordered (own, enemy) pairs (48 x 48), both mirrored to the own king's wing (files a-d).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findDeclaration } from "../texel/source.ts";
import { type Pieces, mirrorOf } from "./records.ts";

export const PP_OO_LEN = (48 * 47) / 2;
export const PP_OE_LEN = 48 * 48;
export const KP_PP_TABLE = (PP_OO_LEN + PP_OE_LEN) * 2;

const FILE = join(import.meta.dirname, "../../engines/ratchet/kp-tables.ts");
const SYMBOLS = ["PP_OO_MG", "PP_OO_EG", "PP_OE_MG", "PP_OE_EG"] as const;
const LENS = [PP_OO_LEN, PP_OO_LEN, PP_OE_LEN, PP_OE_LEN] as const;

export interface PawnPairTables {
  /** expanded symmetric 48 x 48 own-own middlegame/endgame tables */
  ooMg: Int16Array;
  ooEg: Int16Array;
  /** 48 x 48 own-enemy middlegame/endgame tables */
  oeMg: Int16Array;
  oeEg: Int16Array;
}

/** expands the upper-triangle own-own and full own-enemy arrays into 48 x 48 tables */
export function expandPawnPairs(
  ooMgTri: ArrayLike<number>,
  ooEgTri: ArrayLike<number>,
  oeMg: ArrayLike<number>,
  oeEg: ArrayLike<number>,
): PawnPairTables {
  const ooMg = new Int16Array(PP_OE_LEN);
  const ooEg = new Int16Array(PP_OE_LEN);
  let tri = 0;
  for (let a = 0; a < 48; a++) {
    for (let b = a + 1; b < 48; b++) {
      ooMg[a * 48 + b] = ooMg[b * 48 + a] = ooMgTri[tri];
      ooEg[a * 48 + b] = ooEg[b * 48 + a] = ooEgTri[tri];
      tri++;
    }
  }
  return { ooMg, ooEg, oeMg: Int16Array.from(oeMg), oeEg: Int16Array.from(oeEg) };
}

/** reads the engine's present pawn-pair tables from engines/ratchet/kp-tables.ts */
export function readPawnPairTables(): PawnPairTables {
  const text = readFileSync(FILE, "utf8");
  const arrays = SYMBOLS.map((symbol, i) => {
    const values = findDeclaration(text, symbol, FILE).literals.map((l) => l.value);
    if (values.length !== LENS[i]) throw new Error(`${symbol} has ${values.length} entries, expected ${LENS[i]}`);
    return Int16Array.from(values);
  });
  return expandPawnPairs(arrays[0], arrays[1], arrays[2], arrays[3]);
}

/** writes the fitted pawn-pair tables into engines/ratchet/kp-tables.ts, sixteen entries a line */
export function writePawnPairTables(ooMg: Int16Array, ooEg: Int16Array, oeMg: Int16Array, oeEg: Int16Array): void {
  let text = readFileSync(FILE, "utf8");
  for (const [symbol, table] of [
    [SYMBOLS[0], ooMg],
    [SYMBOLS[1], ooEg],
    [SYMBOLS[2], oeMg],
    [SYMBOLS[3], oeEg],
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

/** sums the king-wing-mirrored pawn-pair tables for `pieces` into `out` ([mg, eg], White's view) */
export function pawnPairSum(pieces: Pieces, tables: PawnPairTables, out: Float64Array): void {
  let sumMg = 0;
  let sumEg = 0;
  const wP: number[] = [];
  const bP: number[] = [];
  for (let k = 0; k < pieces.count; k++) {
    if (pieces.types[k] !== 0) continue;
    if (pieces.colors[k] === 0) wP.push(pieces.squares[k]);
    else bP.push(pieces.squares[k]);
  }
  for (let us = 0; us < 2; us++) {
    const own = us === 0 ? wP : bP;
    if (own.length === 0) continue;
    const ene = us === 0 ? bP : wP;
    const ourKing = us === 0 ? pieces.whiteKing : pieces.blackKing;
    const xor = (us === 0 ? 0 : 56) ^ mirrorOf(ourKing);
    const sign = us === 0 ? 1 : -1;
    let mg = 0;
    let eg = 0;
    for (let i = 0; i < own.length; i++) {
      const q1 = (own[i] ^ xor) - 8;
      if (q1 < 0 || q1 >= 48) continue;
      const row = q1 * 48;
      for (let j = i + 1; j < own.length; j++) {
        const q2 = (own[j] ^ xor) - 8;
        if (q2 < 0 || q2 >= 48) continue;
        mg += tables.ooMg[row + q2];
        eg += tables.ooEg[row + q2];
      }
      for (let j = 0; j < ene.length; j++) {
        const q2 = (ene[j] ^ xor) - 8;
        if (q2 < 0 || q2 >= 48) continue;
        mg += tables.oeMg[row + q2];
        eg += tables.oeEg[row + q2];
      }
    }
    sumMg += sign * mg;
    sumEg += sign * eg;
  }
  out[0] = sumMg;
  out[1] = sumEg;
}
