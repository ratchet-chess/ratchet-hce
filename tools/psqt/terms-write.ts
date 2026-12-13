/**
 * Writes a fit of tools/psqt/terms-fit.ts into the engine:
 * - engines/ratchet/params.ts takes the fitted eval terms from <prefix>.json
 * - when <prefix>.f32 is present (a --joint-tables fit), also writes engines/ratchet/psq-tables.ts, KING_MG/EG,
 *   engines/ratchet/kp-tables.ts, engines/ratchet/pnp-tables.ts, and engines/ratchet/pprel-tables.ts via write.ts.
 *
 *   bun tools/psqt/terms-write.ts <fit-prefix-or-json>
 *
 * Run once per fit on the exact tree whose metadata was fitted (KING_MG/EG in <prefix>.f32 is additive).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadTermsSpec, writeTermValues } from "./terms-map.ts";

const arg = process.argv[1] && process.argv[2] ? process.argv[2] : undefined;
if (!arg) {
  console.error("usage: bun tools/psqt/terms-write.ts <fit-prefix-or-json>");
  process.exit(1);
}
const jsonPath = arg.endsWith(".json") ? arg : `${arg}.json`;
const f32Path = jsonPath.replace(/\.json$/, ".f32");

const data = JSON.parse(readFileSync(jsonPath, "utf8")) as {
  format: string;
  jointTables: boolean;
  values: Record<string, number>;
};
if (data.format !== "ratchet-terms-fit-v1") {
  throw new Error(`${jsonPath}: unexpected format ${data.format}`);
}

const spec = loadTermsSpec();
const changed = writeTermValues(spec, data.values);
console.log(`wrote ${Object.keys(data.values).length} term values into ${changed.join(", ") || "(no change)"}`);

if (data.jointTables) {
  if (!existsSync(f32Path)) throw new Error(`${jsonPath} has jointTables=true but ${f32Path} does not exist`);
  const root = join(import.meta.dirname, "../..");
  const r = spawnSync("bun", ["tools/psqt/write.ts", f32Path], { cwd: root, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`tools/psqt/write.ts failed with status ${r.status}`);
}
