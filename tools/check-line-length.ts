/**
 * Line-length check over tracked TypeScript sources (code and comments). Excludes vendored code and the generated
 * core/bench-fens.ts. Prints one line per finding and exits 1 if any line exceeds the limit.
 *
 *   bun tools/check-line-length.ts              check the working tree's tracked files
 *   bun tools/check-line-length.ts --ref <rev>  check the files committed at <rev>
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MAX_WIDTH = 120;
const EXCLUDED_FILES = new Set(["core/bench-fens.ts"]);
const EXCLUDED_PREFIXES = ["vendor/"];
const MAX_BATCH_BYTES = 128 * 1024 * 1024;

let ref: string | undefined;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--ref") {
    ref = args[++i];
    if (!ref) {
      console.error("usage: bun tools/check-line-length.ts [--ref <rev>]");
      process.exit(2);
    }
  } else {
    console.error(`unknown option: ${args[i]}`);
    console.error("usage: bun tools/check-line-length.ts [--ref <rev>]");
    process.exit(2);
  }
}

const isIncluded = (file: string): boolean =>
  file.length > 0 &&
  file.endsWith(".ts") &&
  !EXCLUDED_FILES.has(file) &&
  !EXCLUDED_PREFIXES.some((p) => file.startsWith(p));

function checkContent(file: string, content: string, findings: string[]): void {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > MAX_WIDTH) {
      findings.push(`${file}:${i + 1} (${lines[i].length} > ${MAX_WIDTH})`);
    }
  }
}

function checkRef(root: string, rev: string, findings: string[]): number {
  const tree = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${rev}^{tree}`], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  const entries: Array<{ object: string; file: string }> = [];
  const raw = execFileSync("git", ["ls-tree", "-r", "-z", tree], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  for (const rec of raw.split("\0")) {
    if (!rec) continue;
    const tab = rec.indexOf("\t");
    if (tab < 0) continue;
    const file = rec.slice(tab + 1);
    if (!isIncluded(file)) continue;
    const [mode, type, object] = rec.slice(0, tab).split(" ");
    if (type !== "blob" || mode === "120000") continue;
    entries.push({ object, file });
  }
  entries.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  if (entries.length === 0) return 0;

  const input = `${entries.map((e) => e.object).join("\n")}\n`;
  const batch = execFileSync("git", ["cat-file", "--batch"], {
    cwd: root,
    input,
    maxBuffer: MAX_BATCH_BYTES,
  });
  let offset = 0;
  for (const entry of entries) {
    const nl = batch.indexOf(0x0a, offset);
    if (nl < 0) throw new Error(`unexpected EOF reading git cat-file header for ${entry.file}`);
    const header = batch.subarray(offset, nl).toString("utf8");
    const parts = header.split(" ");
    const size = Number(parts[2]);
    if (parts[1] !== "blob" || !Number.isInteger(size) || size < 0) {
      throw new Error(`unexpected git cat-file header for ${entry.file}: ${header}`);
    }
    const start = nl + 1;
    const end = start + size;
    if (end + 1 > batch.length) {
      throw new Error(`truncated git cat-file blob for ${entry.file}`);
    }
    checkContent(entry.file, batch.subarray(start, end).toString("utf8"), findings);
    offset = end + 1;
  }
  if (offset !== batch.length) {
    throw new Error(`trailing bytes in git cat-file --batch output (${offset} !== ${batch.length})`);
  }
  return entries.length;
}

const root = join(import.meta.dirname, "..");
const findings: string[] = [];
let fileCount: number;

if (ref !== undefined) {
  fileCount = checkRef(root, ref, findings);
} else {
  const files = execFileSync("git", ["ls-files", "--", "*.ts"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(isIncluded)
    .sort();
  for (const file of files) {
    checkContent(file, readFileSync(join(root, file), "utf8"), findings);
  }
  fileCount = files.length;
}

for (const finding of findings) console.log(finding);
console.error(`${findings.length} line(s) over ${MAX_WIDTH} columns across ${fileCount} file(s)`);
process.exit(findings.length ? 1 : 0);
