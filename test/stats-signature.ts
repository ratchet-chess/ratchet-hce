/**
 * The stats build's gate: the Ratchet engine's stats build has the node signature of its normal build.
 *
 * The stats build (engines/ratchet/stats.ts, `--use STATS=1`) adds the gated hooks' counters and log, and must
 * search exactly as the normal build does, or every count it gives is of another search. The gate makes the stats
 * build first, from the files as they are, so it never compares a stale one.
 *
 *   bun test/stats-signature.ts
 */
import { execAsync, searchSignature } from "./wasi-signature.ts";

/** builds ratchet-stats.wasm and checks its node signature, reusing `sharedNormal` when given */
export async function checkStatsSignature(
  sharedNormal?: Promise<{ depth: string; nodes: number }>,
): Promise<{ ok: boolean; line: string }> {
  const normalP = sharedNormal ?? searchSignature("ratchet");
  const statsP = execAsync("sh", ["tools/build.sh", "stats"]).then(() =>
    searchSignature("ratchet", ["--wasm", "build/ratchet-stats.wasm"]),
  );
  const [normal, stats] = await Promise.all([normalP, statsP]);
  const equal = normal.nodes === stats.nodes;
  const line =
    `${equal ? "ok  " : "FAIL"} ratchet: stats build ${stats.nodes} nodes at depth ${normal.depth}, ` +
    `normal build ${normal.nodes}`;
  return { ok: equal, line };
}

if (import.meta.main) {
  const { ok, line } = await checkStatsSignature();
  console.log(line);
  process.exit(ok ? 0 : 1);
}
