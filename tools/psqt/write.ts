/**
 * Writes a fit of tools/psqt/fit.ts into the engine:
 * - engines/ratchet/psq-tables.ts takes KB_PSQ_MG/EG (and KB_KING_MG/EG when KB_QSTATES > 1)
 * - engines/ratchet/params.ts takes the fitted KING_MG/EG (and MAT_MG/EG when present) differences via the Texel map
 * - engines/ratchet/kp-tables.ts takes PP_OO_MG/EG and PP_OE_MG/EG when the fit ran with --joint-pp
 * - engines/ratchet/pnp-tables.ts takes PNP_MG/EG when the fit included pnp-pmir
 * - engines/ratchet/kp-tables.ts also takes KP_FM_EG when the fit included kp-filemask-full EG
 *
 *   bun tools/psqt/write.ts <fit.f32>
 *
 * Run it once for a fit, on the tree the fit's metadata was read from: the king's differences are added to the
 * squares' present values, so a second run adds them again.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadMap } from "../texel/map.ts";
import { writeInPlace } from "../texel/write.ts";
import { PP_OE_LEN, PP_OO_LEN, writePawnPairTables } from "./kp-tables.ts";
import { PNP_LEN, writePnpTables } from "./pnp-tables.ts";
import { PP_REL_LEN, writePpRelTables } from "./pprel-tables.ts";
import { SHST9_LEN, writeShSt9Tables } from "./shst9-tables.ts";
import { KP_FM_LEN, writeT3aTables } from "./t3a-tables.ts";
import { detectFitFormat, readKbLayout, readQStates, writeTables } from "./tables.ts";

const path = process.argv[2];
if (!path) {
  console.error("usage: bun tools/psqt/write.ts <fit.f32>");
  process.exit(1);
}
const file = readFileSync(path);
const fit = new Float32Array(file.buffer, file.byteOffset, file.byteLength / 4);
const stored = (x: number) => Math.max(-32767, Math.min(32767, Math.round(x)));
if (fit.length === KP_FM_LEN) {
  writeT3aTables(Int16Array.from(fit, stored));
  console.log("wrote engines/ratchet/kp-tables.ts (KP_FM_EG only)");
  process.exit(0);
}
const engineQStates = readQStates();
const engineLayout = readKbLayout();
const fmt = detectFitFormat(fit.length, engineLayout);
if (fmt.qstates !== engineQStates) {
  throw new Error(`fit has qstates=${fmt.qstates}, but engines/ratchet/psq-tables.ts has KB_QSTATES=${engineQStates}`);
}
if (engineQStates === 2 && fmt.kbLayout.name !== engineLayout.name) {
  throw new Error(`fit has kbLayout=${fmt.kbLayout.name}, but engines/ratchet/psq-tables.ts has ${engineLayout.name}`);
}

const mg = Int16Array.from(fit.subarray(0, fmt.psqEntries), stored);
const eg = Int16Array.from(fit.subarray(fmt.psqEntries, fmt.psqEntries * 2), stored);
const kingMg =
  fmt.kingStateEntries > 0
    ? Int16Array.from(fit.subarray(fmt.kingStateOff, fmt.kingStateOff + fmt.kingStateEntries), stored)
    : null;
const kingEg =
  fmt.kingStateEntries > 0
    ? Int16Array.from(
        fit.subarray(fmt.kingStateOff + fmt.kingStateEntries, fmt.kingStateOff + fmt.kingStateEntries * 2),
        stored,
      )
    : null;
writeTables(mg, eg, kingMg, kingEg);

const map = loadMap(join(import.meta.dirname, "../texel/maps/ratchet.json"));
const values: Record<string, number> = {};
for (const e of map.elements) {
  const phase = e.block === "KING_MG" ? 0 : e.block === "KING_EG" ? 1 : -1;
  if (phase < 0) continue;
  if (e.indices.length !== 1) throw new Error(`${e.name} is tied to other squares, and the fit has one value a square`);
  values[e.name] = e.default + Math.round(fit[fmt.kingBaseOff + phase * 64 + e.indices[0]]);
}
if (Object.keys(values).length !== 128) throw new Error("the map does not hold the king's 128 squares");
if (fmt.jointMat) {
  let matCount = 0;
  for (const e of map.elements) {
    const phase = e.block === "MAT_MG" ? 0 : e.block === "MAT_EG" ? 1 : -1;
    if (phase < 0 || e.fixed) continue;
    if (e.indices.length !== 1) throw new Error(`${e.name} is tied to other pieces`);
    const idx = e.indices[0];
    if (idx < 1 || idx > 5) throw new Error(`unexpected MAT index ${idx} for ${e.name}`);
    values[e.name] = e.default + Math.round(fit[fmt.matOff + phase * 5 + (idx - 1)]);
    matCount++;
  }
  if (matCount !== 10) throw new Error(`expected 10 free MAT_* entries in map, found ${matCount}`);
}
const changed = writeInPlace(map, values);

const extras: string[] = changed.slice();
if (fmt.jointPp) {
  const o0 = fmt.ppOff;
  const o1 = o0 + PP_OO_LEN;
  const o2 = o1 + PP_OO_LEN;
  const o3 = o2 + PP_OE_LEN;
  writePawnPairTables(
    Int16Array.from(fit.subarray(o0, o1), stored),
    Int16Array.from(fit.subarray(o1, o2), stored),
    Int16Array.from(fit.subarray(o2, o3), stored),
    Int16Array.from(fit.subarray(o3, o3 + PP_OE_LEN), stored),
  );
  extras.push("kp-tables.ts");
}
if (fmt.jointPnp) {
  const o0 = fmt.pnpOff;
  const o1 = o0 + PNP_LEN;
  writePnpTables(
    Int16Array.from(fit.subarray(o0, o1), stored),
    Int16Array.from(fit.subarray(o1, o1 + PNP_LEN), stored),
  );
  extras.push("pnp-tables.ts");
}
if (fmt.jointT3a) {
  writeT3aTables(Int16Array.from(fit.subarray(fmt.t3aOff, fmt.t3aOff + KP_FM_LEN), stored));
  extras.push("kp-tables.ts(fmEg)");
}
if (fmt.jointPpRel) {
  const o0 = fmt.ppRelOff;
  const o1 = o0 + PP_REL_LEN;
  writePpRelTables(
    Int16Array.from(fit.subarray(o0, o1), stored),
    Int16Array.from(fit.subarray(o1, o1 + PP_REL_LEN), stored),
  );
  extras.push("pprel-tables.ts");
}
if (fmt.jointShSt9) {
  const o0 = fmt.shSt9Off;
  const o1 = o0 + SHST9_LEN;
  const o2 = o1 + SHST9_LEN;
  const o3 = o2 + SHST9_LEN;
  writeShSt9Tables(
    Int16Array.from(fit.subarray(o0, o1), stored),
    Int16Array.from(fit.subarray(o1, o2), stored),
    Int16Array.from(fit.subarray(o2, o3), stored),
    Int16Array.from(fit.subarray(o3, o3 + SHST9_LEN), stored),
  );
  extras.push("kp-tables.ts(shst9)");
}
console.log(
  `wrote engines/ratchet/psq-tables.ts (qstates=${fmt.qstates}, ` +
    `layout=${fmt.kbLayout.name})${extras.map((f) => ` and ${f}`).join("")}`,
);
