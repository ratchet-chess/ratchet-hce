/**
 * Checks that this tree's builds are byte-identical to a parent ref's: the core, the normal build, the WASI build and
 * each map's tuning build. A commit that adds or moves a stats hook passes it, by AGENTS.md § Engineering rules.
 *
 *   bun tools/same-bytes.ts <parent-ref> [map.json...]
 *
 * The parent is built in a detached worktree under tmp/, which the tool removes after. This tree is built where it
 * is, from its files as they stand, as `bun run build:wasm` builds it. The maps default to every map in
 * tools/texel/maps/ that both sides hold. It prints each build's hash on both sides, and exits 1 at any difference.
 */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

const [ref, ...mapArgs] = process.argv.slice(2);
if (!ref) throw new Error("usage: bun tools/same-bytes.ts <parent-ref> [map.json...]");
const root = join(import.meta.dirname, "..");
const run = (cwd: string, cmd: string, args: string[]) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const sha = run(root, "git", ["rev-parse", "--short", `${ref}^{commit}`]).trim();
const parent = join(root, "tmp", `same-bytes-${sha}`);
const MAPS = "tools/texel/maps";
const mapsOf = (dir: string) =>
  existsSync(join(dir, MAPS)) ? readdirSync(join(dir, MAPS)).filter((f) => f.endsWith(".json")) : [];

const hashOf = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

const exec = promisify(execFile);
/** a build step; its output is shown only when it fails */
async function step(cwd: string, cmd: string, args: string[]) {
  try {
    await exec(cmd, args, { cwd, maxBuffer: 1 << 26 });
  } catch (e) {
    const { stdout, stderr } = e as { stdout?: string; stderr?: string };
    console.error(`${cwd}: ${cmd} ${args.join(" ")} failed\n${stdout ?? ""}${stderr ?? ""}`);
    throw e;
  }
}

/** builds one side and returns each build's hash by its name */
async function build(dir: string, maps: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  await step(dir, "sh", ["tools/build.sh"]);
  for (const f of ["build/core.wasm", "build/ratchet.wasm", "build/wasi/ratchet.wasm"])
    out.set(f, hashOf(join(dir, f)));
  // the tuning build writes these at the root; a file this tool made is removed
  const made = ["tunables.json", "basis.json"].filter((f) => !existsSync(join(dir, f)));
  for (const map of maps) {
    await step(dir, "bun", ["tools/tuning-build.ts", join(MAPS, map)]);
    out.set(`tuning ${map}`, hashOf(join(dir, "build/ratchet-spsa.wasm")));
  }
  for (const f of made) rmSync(join(dir, f), { force: true });
  return out;
}

if (existsSync(parent)) run(root, "git", ["worktree", "remove", "--force", parent]);
run(root, "git", ["worktree", "add", "--detach", "--quiet", parent, sha]);
let same = true;
try {
  symlinkSync(join(root, "node_modules"), join(parent, "node_modules"));
  const mine = mapsOf(root);
  const theirs = new Set(mapsOf(parent));
  const maps = mapArgs.length ? mapArgs : mine.filter((m) => theirs.has(m));
  const [before, after] = await Promise.all([build(parent, maps), build(root, maps)]);
  console.log(`builds against ${sha}:`);
  for (const [name, h] of before) {
    const ok = after.get(name) === h;
    same &&= ok;
    console.log(
      `${ok ? "same" : "DIFF"}  ${name}  ${h.slice(0, 16)}${ok ? "" : ` -> ${after.get(name)?.slice(0, 16)}`}`,
    );
  }
} finally {
  run(root, "git", ["worktree", "remove", "--force", parent]);
}
if (!same) process.exit(1);
