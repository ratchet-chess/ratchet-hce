/**
 * Piece x Pawn tables read and written inside engines/ratchet/pnp-tables.ts, for tools/psqt/terms-fit.ts and
 * write.ts. Stores 4 non-king piece types (N, B, R, Q) x 2 pawn colors (own, enemy) x 32 horizontally mirrored
 * piece squares (files a-d) x 48 pawn squares (ranks 2-7) per phase, in quarter-cp engine units.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findDeclaration } from "../texel/source.ts";
import type { Pieces } from "./records.ts";

export const PNP_LEN = 4 * 2 * 32 * 48; // 12,288 entries per phase
export const PNP_TABLE = PNP_LEN * 2; // 24,576 floats (MG then EG)

const FILE = join(import.meta.dirname, "../../engines/ratchet/pnp-tables.ts");
const SYMBOLS = ["PNP_MG", "PNP_EG"] as const;

export interface PnpTables {
  mg: Int16Array;
  eg: Int16Array;
}

/** reads the engine's present piece x pawn tables from engines/ratchet/pnp-tables.ts */
export function readPnpTables(): PnpTables {
  const text = readFileSync(FILE, "utf8");
  const [mg, eg] = SYMBOLS.map((symbol) => {
    const values = findDeclaration(text, symbol, FILE).literals.map((l) => l.value);
    if (values.length !== PNP_LEN) throw new Error(`${symbol} has ${values.length} entries, expected ${PNP_LEN}`);
    return Int16Array.from(values);
  });
  return { mg, eg };
}

/** writes the fitted piece x pawn tables into engines/ratchet/pnp-tables.ts, sixteen entries a line */
export function writePnpTables(mg: Int16Array, eg: Int16Array): void {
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

/** sums the piece-mirrored piece x pawn tables for `pieces` into `out` ([mg, eg], White's view) */
export function pnpSum(pieces: Pieces, tables: PnpTables, out: Float64Array): void {
  const wP: number[] = [];
  const bP: number[] = [];
  const wN: Array<{ t: number; s: number }> = [];
  const bN: Array<{ t: number; s: number }> = [];
  for (let k = 0; k < pieces.count; k++) {
    const t = pieces.types[k];
    const c = pieces.colors[k];
    const s = pieces.squares[k];
    if (t === 0) {
      if (c === 0) wP.push(s);
      else bP.push(s);
    } else if (t >= 1 && t <= 4) {
      if (c === 0) wN.push({ t: t - 1, s });
      else bN.push({ t: t - 1, s });
    }
  }
  let sumMg = 0;
  let sumEg = 0;
  for (let us = 0; us < 2; us++) {
    const ownN = us === 0 ? wN : bN;
    const ownP = us === 0 ? wP : bP;
    const eneP = us === 0 ? bP : wP;
    if (ownN.length === 0 || (ownP.length === 0 && eneP.length === 0)) continue;
    const vflip = us === 0 ? 0 : 56;
    const sign = us === 0 ? 1 : -1;
    let mg = 0;
    let eg = 0;
    for (let i = 0; i < ownN.length; i++) {
      const relS = ownN[i].s ^ vflip;
      const pFlip = (relS & 7) >= 4 ? 7 : 0;
      const mP = relS ^ pFlip;
      const pIdx32 = ((mP >> 3) << 2) | (mP & 3);
      const xor = vflip ^ pFlip;
      const ownBase = ((ownN[i].t * 2 + 0) * 32 + pIdx32) * 48;
      for (let j = 0; j < ownP.length; j++) {
        const q = (ownP[j] ^ xor) - 8;
        if (q < 0 || q >= 48) continue;
        mg += tables.mg[ownBase + q];
        eg += tables.eg[ownBase + q];
      }
      const eneBase = ((ownN[i].t * 2 + 1) * 32 + pIdx32) * 48;
      for (let j = 0; j < eneP.length; j++) {
        const q = (eneP[j] ^ xor) - 8;
        if (q < 0 || q >= 48) continue;
        mg += tables.mg[eneBase + q];
        eg += tables.eg[eneBase + q];
      }
    }
    sumMg += sign * mg;
    sumEg += sign * eg;
  }
  out[0] = sumMg;
  out[1] = sumEg;
}
