/**
 * A read's counters as tables: for each slot base, a row per offset with its count, hits, hit share, and the mean,
 * least and greatest of its values. An offset is a depth for most bases; engines/ratchet/stats-slots.ts's comment on
 * each `S_` constant says what its offsets are.
 *
 *   bun bench/counts.ts <read-dir> [base...] [--mode <m>]
 *   <read-dir>   a bench/read.ts output, with its counts-<mode>.json
 *   base         a slot base, with or without its `S_` (default: every base that counted)
 *   --mode <m>   cold, kept or lines (default: every mode the folder holds)
 *
 * A base's last row sums its offsets. The value columns show only for a base that sums values, such as LMR's r.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Slot = { count: number; hits: number; sum: number; least: number; most: number };

const args = process.argv.slice(2);
const at = args.indexOf("--mode");
const modeArg = at >= 0 ? args.splice(at, 2)[1] : undefined;
const [dir, ...wanted] = args;
if (!dir) throw new Error("usage: bun bench/counts.ts <read-dir> [base...] [--mode <m>]");
const modes = modeArg ? [modeArg] : ["cold", "kept", "lines"].filter((m) => existsSync(join(dir, `counts-${m}.json`)));
if (!modes.length) throw new Error(`${dir}: no counts-<mode>.json`);

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "-");
const num = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(2));

for (const mode of modes) {
  const counts = JSON.parse(readFileSync(join(dir, `counts-${mode}.json`), "utf8")) as Record<string, Slot>;
  // each base's slots by offset; read.ts names offset 0 by the base alone
  const byBase = new Map<string, Map<number, Slot>>();
  for (const [name, slot] of Object.entries(counts)) {
    const [base, off] = name.split("+");
    if (!byBase.has(base)) byBase.set(base, new Map());
    byBase.get(base)!.set(Number(off ?? 0), slot);
  }
  const bases = wanted.length ? wanted.map((b) => b.replace(/^S_/, "")) : [...byBase.keys()];
  console.log(`== ${mode}`);
  for (const base of bases) {
    const rows = byBase.get(base);
    if (!rows) {
      console.log(`\n${base}: nothing counted`);
      continue;
    }
    const offs = [...rows.keys()].sort((a, b) => a - b);
    const valued = [...rows.values()].some((s) => s.sum !== 0 || s.least !== 0 || s.most !== 0);
    const head = ["offset", "count", "hits", "hit share", ...(valued ? ["mean", "least", "most"] : [])];
    const table: string[][] = [];
    const total = { count: 0, hits: 0, sum: 0, least: Infinity, most: -Infinity };
    for (const off of offs) {
      const s = rows.get(off)!;
      total.count += s.count;
      total.hits += s.hits;
      total.sum += s.sum;
      total.least = Math.min(total.least, s.least);
      total.most = Math.max(total.most, s.most);
      const values = valued ? [num(s.sum / s.count), num(s.least), num(s.most)] : [];
      table.push([String(off), String(s.count), String(s.hits), pct(s.hits, s.count), ...values]);
    }
    const values = valued ? [num(total.sum / total.count), num(total.least), num(total.most)] : [];
    table.push(["all", String(total.count), String(total.hits), pct(total.hits, total.count), ...values]);
    const widths = head.map((h, k) => Math.max(h.length, ...table.map((r) => r[k].length)));
    const line = (r: string[]) => r.map((c, k) => c.padStart(widths[k])).join("  ");
    console.log(`\n${base}\n${line(head)}`);
    for (const r of table) console.log(line(r));
  }
}
