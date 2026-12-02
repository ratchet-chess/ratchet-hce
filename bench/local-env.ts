/**
 * The settings of this checkout, in its gitignored tools/local.env, such as BENCH, the testing platform's checkout.
 * It is in bench/ and not tools/, because a tree holds bench/ but not tools/ (tools/tree.sh), and the oracle's read
 * loads it in a runner. A tree has no tools/local.env, so a setting is read only where no option gives it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** the settings file: the checkout's gitignored tools/local.env */
export const envFile = join(import.meta.dirname, "..", "tools", "local.env");

/** a value of tools/local.env that may be absent, as may the file */
export function optionalEnv(name: string): string | undefined {
  if (!existsSync(envFile)) return undefined;
  const line = readFileSync(envFile, "utf8")
    .split("\n")
    .find((l) => l.startsWith(`${name}=`));
  return line?.slice(name.length + 1).trim() || undefined;
}

/** a value of tools/local.env */
export function localEnv(name: string): string {
  const value = optionalEnv(name);
  if (!value) throw new Error(`${envFile} has no ${name}`);
  return value;
}
