/**
 * Compact Piece x Piece relative-offset tables (PP_REL v2) read and written inside engines/ratchet/pprel-tables.ts,
 * for tools/psqt/terms-fit.ts and write.ts. Holds 1,632 dual-phase entries per phase in 1-cp engine units:
 * - PP_OO_SAME (192): own-own same-type pairs (NN, BB, RR; 3 x 64 by |dr|, |df|)
 * - PP_OO_DIFF (720): own-own diff-type pairs (NB, NR, NQ, BR, BQ, RQ; 6 x 120 by r_b - r_a + 7, |df|)
 * - PP_OE_DIFF (720): exact antisymmetric net White-Black opposite-color diff-type pairs (NB..RQ; 6 x 120 by
 *                     r_B - r_W + 7, |df|, negated when tW > tB)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findDeclaration } from "../texel/source.ts";
import type { Pieces } from "./records.ts";

export const PP_OO_SAME_OFF = 0; // 3 * 64 = 192 (N, B, R)
export const PP_OO_DIFF_OFF = 192; // 6 * 120 = 720
export const PP_OE_DIFF_OFF = 912; // 6 * 120 = 720 (exact net antisymmetric White-Black)
export const PP_REL_LEN = 1632;
export const PP_REL_TABLE = PP_REL_LEN * 2; // 3,264 floats (MG then EG)

export const DIFF_PAIR_IDX = new Int8Array(16).fill(-1);
{
  let k = 0;
  for (let a = 0; a < 4; a++) {
    for (let b = a + 1; b < 4; b++) DIFF_PAIR_IDX[a * 4 + b] = k++;
  }
}

const FILE = join(import.meta.dirname, "../../engines/ratchet/pprel-tables.ts");
const SYMBOLS = ["PP_REL_MG", "PP_REL_EG"] as const;

export interface PpRelTables {
  mg: Int16Array;
  eg: Int16Array;
}

export function zeroPpRelTables(): PpRelTables {
  return { mg: new Int16Array(PP_REL_LEN), eg: new Int16Array(PP_REL_LEN) };
}

/** evaluates piece x piece relative-offset sum (White - Black) in out[0]=mg, out[1]=eg */
export function ppRelSum(pieces: Pieces, tbl: PpRelTables, out: Float64Array): void {
  const wT: number[] = [];
  const wS: number[] = [];
  const bT: number[] = [];
  const bS: number[] = [];
  for (let j = 0; j < pieces.count; j++) {
    const t = pieces.types[j];
    if (t === 0 || t === 5) continue;
    if (pieces.colors[j] === 0) {
      wT.push(t - 1);
      wS.push(pieces.squares[j]);
    } else {
      bT.push(t - 1);
      bS.push(pieces.squares[j]);
    }
  }
  let mg = 0;
  let eg = 0;
  // Own-own pairs (White positive, Black negative with rank flip)
  for (let us = 0; us < 2; us++) {
    const sg = us === 0 ? 1 : -1;
    const vflip = us === 0 ? 0 : 56;
    const oT = us === 0 ? wT : bT;
    const oS = us === 0 ? wS : bS;
    for (let i = 0; i < oT.length; i++) {
      const ti = oT[i];
      const si = oS[i] ^ vflip;
      const ri = si >> 3;
      const fi = si & 7;
      for (let j = i + 1; j < oT.length; j++) {
        const tj = oT[j];
        if (ti === tj && ti === 3) continue;
        const sj = oS[j] ^ vflip;
        let slot: number;
        if (ti === tj) {
          slot = PP_OO_SAME_OFF + ti * 64 + Math.abs((sj >> 3) - ri) * 8 + Math.abs((sj & 7) - fi);
        } else {
          const a = ti < tj ? ti : tj;
          const b = ti < tj ? tj : ti;
          const sa = ti < tj ? si : sj;
          const sb = ti < tj ? sj : si;
          slot =
            PP_OO_DIFF_OFF +
            DIFF_PAIR_IDX[a * 4 + b] * 120 +
            ((sb >> 3) - (sa >> 3) + 7) * 8 +
            Math.abs((sb & 7) - (sa & 7));
        }
        mg += sg * tbl.mg[slot];
        eg += sg * tbl.eg[slot];
      }
    }
  }
  // Opposite-color diff-type pairs (one pass over White x Black, exact antisymmetric net table)
  for (let i = 0; i < wT.length; i++) {
    const tW = wT[i];
    const sW = wS[i];
    const rW = sW >> 3;
    const fW = sW & 7;
    for (let j = 0; j < bT.length; j++) {
      const tB = bT[j];
      if (tW === tB) continue;
      const sB = bS[j];
      const dr = (sB >> 3) - rW + 7;
      const df = Math.abs((sB & 7) - fW);
      if (tW < tB) {
        const slot = PP_OE_DIFF_OFF + DIFF_PAIR_IDX[tW * 4 + tB] * 120 + dr * 8 + df;
        mg += tbl.mg[slot];
        eg += tbl.eg[slot];
      } else {
        const slot = PP_OE_DIFF_OFF + DIFF_PAIR_IDX[tB * 4 + tW] * 120 + dr * 8 + df;
        mg -= tbl.mg[slot];
        eg -= tbl.eg[slot];
      }
    }
  }
  out[0] = mg;
  out[1] = eg;
}

/** reads the engine's present piece x piece relative tables from engines/ratchet/pprel-tables.ts */
export function readPpRelTables(): PpRelTables {
  const text = readFileSync(FILE, "utf8");
  const [mg, eg] = SYMBOLS.map((symbol) => {
    const values = findDeclaration(text, symbol, FILE).literals.map((l) => l.value);
    if (values.length !== PP_REL_LEN) {
      throw new Error(`${symbol} has ${values.length} entries, expected ${PP_REL_LEN}`);
    }
    return Int16Array.from(values);
  });
  return { mg, eg };
}

/** writes the fitted piece x piece relative tables into engines/ratchet/pprel-tables.ts, sixteen entries a line */
export function writePpRelTables(mg: Int16Array, eg: Int16Array): void {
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
