/**
 * The WASI build's gate: an engine's WASI build has the node signature of the wasm the gates load.
 *
 * The gates and bench/search.ts call build/<engine>.wasm through its exports. bin/ratchet and the match tools
 * play build/wasi/<engine>.wasm, the file that ships. Both are compiled from one engine, and this gate is the
 * check that they search alike: the WASI build's `bench` must count the nodes bench/search.ts counts, at its depth.
 *
 *   bun test/wasi-signature.ts
 */
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

/** runs `cmd` asynchronously and returns stdout, rejecting with combined output on non-zero exit */
export function execAsync(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      err += d.toString();
    });
    child.on("error", reject);
    child.on("close", (status) => {
      if (status !== 0) reject(new Error(`${cmd} ${args.join(" ")} failed:\n${out}${err}`));
      else resolve(out);
    });
  });
}

/** reads `engine`'s node signature from bench/search.ts */
export async function searchSignature(
  engine: string,
  extraArgs: string[] = [],
): Promise<{ depth: string; nodes: number }> {
  const out = await execAsync("bun", [
    "bench/search.ts",
    "--engine",
    engine,
    "--repeat",
    "1",
    "--warmup",
    "1",
    ...extraArgs,
  ]);
  const found = /d(\d+)\s+signature (\d+)/.exec(out);
  if (!found) throw new Error(`no signature for ${engine} from bench/search.ts ${extraArgs.join(" ")}`);
  return { depth: found[1], nodes: Number(found[2]) };
}

/** checks every WASI build in build/wasi/ against its normal build, reusing `sharedNormal` for ratchet when given */
export async function checkWasiSignatures(
  sharedNormal?: Promise<{ depth: string; nodes: number }>,
): Promise<{ ok: boolean; lines: string[] }> {
  const files = readdirSync(join(root, "build/wasi"))
    .filter((f) => f.endsWith(".wasm"))
    .sort();
  const checks = await Promise.all(
    files.map(async (file) => {
      const engine = file.replace(/\.wasm$/, "");
      const normalP = engine === "ratchet" && sharedNormal ? sharedNormal : searchSignature(engine);
      // bare `bench` runs at the module's own benchDepth, so WASI and normal start concurrently
      const wasiP = execAsync("bun", ["vendor/uci-over-wasi/main.ts", join("build/wasi", file), "bench"]);
      const [normal, wasiOut] = await Promise.all([normalP, wasiP]);
      const nodes = Number(/Nodes searched\s*:\s*(\d+)/.exec(wasiOut)?.[1]);
      const equal = nodes === normal.nodes;
      const line =
        `${equal ? "ok  " : "FAIL"} ${engine}: WASI build ${nodes} nodes at depth ${normal.depth}, ` +
        `bench/search.ts ${normal.nodes}`;
      return { equal, line };
    }),
  );
  return { ok: checks.every((c) => c.equal), lines: checks.map((c) => c.line) };
}

if (import.meta.main) {
  const { ok, lines } = await checkWasiSignatures();
  for (const line of lines) console.log(line);
  process.exit(ok ? 0 : 1);
}
