/**
 * Endgame king-file pawn-file-mask table (`kp-filemask-full`, EG-only) read and written inside
 * engines/ratchet/kp-tables.ts, for tools/psqt/terms-fit.ts, terms-check.ts, and write.ts:
 * - KP_FM_EG: 4,096 endgame entries (4 groups [own, ene, open, semi] x 4 mirrored king files x 256 file masks).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findDeclaration } from "../texel/source.ts";
import { type Pieces, mirrorOf } from "./records.ts";

export const KP_FM_PAR_LEN = 1024;
export const KP_FM_LEN = 4096;
export const T3A_TABLE = KP_FM_LEN; // 4,096 floats (EG only)

const KP_FILE = join(import.meta.dirname, "../../engines/ratchet/kp-tables.ts");

const BITREV8 = new Uint8Array(256);
for (let x = 0; x < 256; x++) {
  let r = 0;
  for (let i = 0; i < 8; i++) if ((x >> i) & 1) r |= 1 << (7 - i);
  BITREV8[x] = r;
}

export interface T3aTables {
  fmEg: Int16Array;
}

export function zeroT3aTables(): T3aTables {
  return { fmEg: new Int16Array(KP_FM_LEN) };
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

/** reads the engine's present KP_FM_EG table from kp-tables.ts */
export function readT3aTables(): T3aTables {
  const kpText = readFileSync(KP_FILE, "utf8");
  return { fmEg: readSymbol(KP_FILE, kpText, "KP_FM_EG", KP_FM_LEN) };
}

/** writes fitted KP_FM_EG table into kp-tables.ts */
export function writeT3aTables(fmEg: Int16Array): void {
  let kpText = readFileSync(KP_FILE, "utf8");
  kpText = replaceSymbol(KP_FILE, kpText, "KP_FM_EG", fmEg);
  writeFileSync(KP_FILE, kpText);
}

/** evaluates kp-filemask-full EG-only (White - Black) in out[0]=0, out[1]=eg */
export function kpFmSum(pieces: Pieces, tbl: T3aTables, out: Float64Array): void {
  let wMask = 0;
  let bMask = 0;
  for (let k = 0; k < pieces.count; k++) {
    if (pieces.types[k] !== 0) continue;
    if (pieces.colors[k] === 0) wMask |= 1 << (pieces.squares[k] & 7);
    else bMask |= 1 << (pieces.squares[k] & 7);
  }
  let eg = 0;
  for (let us = 0; us < 2; us++) {
    const sign = us === 0 ? 1 : -1;
    const ourKing = us === 0 ? pieces.whiteKing : pieces.blackKing;
    const kFlip = mirrorOf(ourKing);
    const kf = (ourKing ^ kFlip) & 7;
    const oRaw = us === 0 ? wMask : bMask;
    const eRaw = us === 0 ? bMask : wMask;
    const oM = kFlip ? BITREV8[oRaw] : oRaw;
    const eM = kFlip ? BITREV8[eRaw] : eRaw;
    const openM = ~(oM | eM) & 0xff;
    const semiM = ~oM & eM & 0xff;
    const i0 = (kf << 8) | oM;
    const i1 = ((4 | kf) << 8) | eM;
    const i2 = ((8 | kf) << 8) | openM;
    const i3 = ((12 | kf) << 8) | semiM;
    eg += sign * (tbl.fmEg[i0] + tbl.fmEg[i1] + tbl.fmEg[i2] + tbl.fmEg[i3]);
  }
  out[0] = 0;
  out[1] = eg;
}
