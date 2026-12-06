/**
 * Writes a fit of tools/psqt/fit.ts into the engine: the king-bucketed tables of engines/ratchet/psq-tables.ts take
 * the fitted entries, and the king's flat tables in engines/ratchet/params.ts take the fitted differences.
 *
 *   bun tools/psqt/write.ts <fit.f32>
 *
 * Run it once for a fit, on the tree the fit's metadata was read from: the king's differences are added to the
 * squares' present values, so a second run adds them again.
 *
 * Every entry is rounded and held inside an i16. The king's squares are written through the Texel map
 * (tools/texel/maps/ratchet.json), so they keep its bounds. After a write, build, run the gates, and read the
 * eval's loss with `bun tools/psqt/meta.ts <positions-dir> --valid`. That loss is the eval's own, and the fit's
 * report is the linear model's: fit.ts says where the two part.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadMap } from "../texel/map.ts";
import { writeInPlace } from "../texel/write.ts";
import { BUCKETS, STRIDE, TABLE } from "./records.ts";
import { writeTables } from "./tables.ts";

const path = process.argv[2];
if (!path) {
  console.error("usage: bun tools/psqt/write.ts <fit.f32>");
  process.exit(1);
}
const file = readFileSync(path);
const fit = new Float32Array(file.buffer, file.byteOffset, file.byteLength / 4);
if (fit.length !== TABLE) throw new Error(`${path} holds ${fit.length} values, and a fit holds ${TABLE}`);
const stored = (x: number) => Math.max(-32767, Math.min(32767, Math.round(x)));

const mg = new Int16Array(BUCKETS * STRIDE);
const eg = new Int16Array(BUCKETS * STRIDE);
for (let b = 0; b < BUCKETS; b++) {
  for (let i = 0; i < STRIDE; i++) {
    mg[b * STRIDE + i] = stored(fit[b * 2 * STRIDE + i]);
    eg[b * STRIDE + i] = stored(fit[b * 2 * STRIDE + STRIDE + i]);
  }
}
writeTables(mg, eg);

const map = loadMap(join(import.meta.dirname, "../texel/maps/ratchet.json"));
const king = BUCKETS * 2 * STRIDE;
const values: Record<string, number> = {};
for (const e of map.elements) {
  const phase = e.block === "KING_MG" ? 0 : e.block === "KING_EG" ? 1 : -1;
  if (phase < 0) continue;
  if (e.indices.length !== 1) throw new Error(`${e.name} is tied to other squares, and the fit has one value a square`);
  values[e.name] = e.default + fit[king + phase * 64 + e.indices[0]];
}
if (Object.keys(values).length !== 128) throw new Error("the map does not hold the king's 128 squares");
const changed = writeInPlace(map, values);
console.log(`wrote engines/ratchet/psq-tables.ts${changed.map((f) => ` and ${f}`).join("")}`);
