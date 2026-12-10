/**
 * Writes a fit of tools/psqt/kp-fit.ts into engines/ratchet/kp-tables.ts.
 *
 *   bun tools/psqt/kp-write.ts <fit.f32>
 *
 * Every entry is rounded and clamped to i16. After a write, build, run the gates, and check the eval's own loss
 * with `bun tools/psqt/meta.ts <positions-dir> --valid`.
 */
import { readFileSync } from "node:fs";
import { KP_PP_TABLE, PP_OE_LEN, PP_OO_LEN, writePawnPairTables } from "./kp-tables.ts";

const path = process.argv[2];
if (!path) {
  console.error("usage: bun tools/psqt/kp-write.ts <fit.f32>");
  process.exit(1);
}
const file = readFileSync(path);
const fit = new Float32Array(file.buffer, file.byteOffset, file.byteLength / 4);
if (fit.length !== KP_PP_TABLE) throw new Error(`${path} holds ${fit.length} values, expected ${KP_PP_TABLE}`);
const stored = (x: number) => Math.max(-32767, Math.min(32767, Math.round(x)));

const ooMg = new Int16Array(PP_OO_LEN);
const ooEg = new Int16Array(PP_OO_LEN);
const oeMg = new Int16Array(PP_OE_LEN);
const oeEg = new Int16Array(PP_OE_LEN);
let off = 0;
for (let i = 0; i < PP_OO_LEN; i++) ooMg[i] = stored(fit[off++]);
for (let i = 0; i < PP_OO_LEN; i++) ooEg[i] = stored(fit[off++]);
for (let i = 0; i < PP_OE_LEN; i++) oeMg[i] = stored(fit[off++]);
for (let i = 0; i < PP_OE_LEN; i++) oeEg[i] = stored(fit[off++]);
writePawnPairTables(ooMg, ooEg, oeMg, oeEg);
console.log("wrote engines/ratchet/kp-tables.ts");
