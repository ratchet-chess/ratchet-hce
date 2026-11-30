/**
 * The stats build's gate: the Ratchet engine's stats build has the node signature of its normal build.
 *
 * The stats build (engines/ratchet/stats.ts, `--use STATS=1`) adds the gated hooks' counters and log, and must
 * search exactly as the normal build does, or every count it gives is of another search. The gate makes the stats
 * build first, from the files as they are, so it never compares a stale one.
 *
 *   bun test/stats-signature.ts
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const run = (cmd: string, args: string[]): string => {
  const r = spawnSync(cmd, args, { cwd: root, input: "", encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed:\n${r.stdout}${r.stderr}`);
  return r.stdout;
};
const signature = (args: string[]): [string, number] => {
  const found = /d(\d+)\s+signature (\d+)/.exec(
    run("bun", ["bench/search.ts", "--engine", "ratchet", "--repeat", "1", "--warmup", "1", ...args]),
  );
  if (!found) throw new Error(`no signature from bench/search.ts ${args.join(" ")}`);
  return [found[1], Number(found[2])];
};

run("sh", ["tools/build.sh", "stats"]);
const [depth, normal] = signature([]);
const [, stats] = signature(["--wasm", "build/ratchet-stats.wasm"]);
const equal = normal === stats;
console.log(`${equal ? "ok  " : "FAIL"} ratchet: stats build ${stats} nodes at depth ${depth}, normal build ${normal}`);
process.exit(equal ? 0 : 1);
