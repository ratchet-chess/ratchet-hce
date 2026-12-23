/**
 * Runs all eight repository gates concurrently, sharing one normal-build node signature between
 * test/wasi-signature.ts and test/stats-signature.ts. Each gate's output is buffered and printed
 * in canonical order once all gates finish.
 *
 *   bun test/run.ts
 */
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { checkStatsSignature } from "./stats-signature.ts";
import { checkWasiSignatures, searchSignature } from "./wasi-signature.ts";

const root = join(import.meta.dirname, "..");

interface GateResult {
  name: string;
  ok: boolean;
  output: string;
  ms: number;
}

/** spawns a standalone gate script and captures combined output with elapsed time */
function runGate(name: string, script: string, extraEnv?: Record<string, string>): Promise<GateResult> {
  const t0 = performance.now();
  return new Promise((resolve) => {
    const child = spawn("bun", [script], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    });
    let output = "";
    child.stdout.on("data", (d: Buffer) => {
      output += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      output += d.toString();
    });
    child.on("error", (err) => {
      resolve({ name, ok: false, output: `${output}${err.message}\n`, ms: performance.now() - t0 });
    });
    child.on("close", (status) => {
      resolve({ name, ok: status === 0, output, ms: performance.now() - t0 });
    });
  });
}

/** wraps an in-process async gate check into a GateResult, catching errors without unhandled rejections */
async function wrapGate(name: string, fn: () => Promise<{ ok: boolean; lines: string[] }>): Promise<GateResult> {
  const t0 = performance.now();
  try {
    const { ok, lines } = await fn();
    return { name, ok, output: `${lines.join("\n")}\n`, ms: performance.now() - t0 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { name, ok: false, output: `${msg}\n`, ms: performance.now() - t0 };
  }
}

const started = performance.now();
// cap window workers at 8 so concurrent signature benches keep L3/memory bandwidth
const windowJobs = process.env.WINDOW_JOBS ?? String(Math.max(1, Math.min(8, availableParallelism() - 3)));
const normalP = searchSignature("ratchet");
// attach a no-op catch handler so an early normal-bench failure never triggers an unhandled rejection
normalP.catch(() => {});

const results = await Promise.all([
  runGate("perft", "test/perft.ts"),
  runGate("state", "test/state.ts"),
  runGate("eval-mirror", "test/eval-mirror.ts"),
  runGate("eval-explain", "test/eval-explain.ts"),
  runGate("window", "test/window.ts", { WINDOW_JOBS: windowJobs }),
  wrapGate("wasi-signature", () => checkWasiSignatures(normalP)),
  wrapGate("stats-signature", async () => {
    const { ok, line } = await checkStatsSignature(normalP);
    return { ok, lines: [line] };
  }),
  runGate("uci-analysis", "test/uci-analysis.ts"),
]);

for (const r of results) {
  const sec = (r.ms / 1000).toFixed(1);
  console.log(`--- ${r.name} (${r.ok ? "ok" : "FAIL"}, ${sec}s) ---`);
  process.stdout.write(r.output);
}

const failed = results.filter((r) => !r.ok);
const totalSec = ((performance.now() - started) / 1000).toFixed(1);
if (failed.length) {
  console.log(
    `${failed.length}/${results.length} gate(s) failed (${failed.map((f) => f.name).join(", ")}) in ${totalSec}s`,
  );
  process.exit(1);
}
console.log(`all ${results.length} gates passed in ${totalSec}s`);
