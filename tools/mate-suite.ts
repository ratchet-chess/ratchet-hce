/**
 * The conversion suite's positions: won basic endings the engine must mate from.
 * test/window.ts reads them for the mate band. ratchet-bench's tools/mate-suite.ts
 * runs the suite from its own copy and scores it.
 *
 *   bun tools/mate-suite.ts positions <per-ending>   EPD on stdout
 *
 * Every position has White to move with the extra piece, so with fastchess
 * -noswap the engine listed first is always the side that must mate. A fixed
 * seed keeps the set identical between runs, so rates are comparable.
 */
const SEED = 0x5eed;

const ENDINGS = [
  { name: "KQK", piece: "Q", dirs: [-9, -8, -7, -1, 1, 7, 8, 9] },
  { name: "KRK", piece: "R", dirs: [-8, -1, 1, 8] },
];

/** mulberry32: a small seeded PRNG, so the suite needs no stored position file */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const file = (s: number) => s & 7;
const rank = (s: number) => s >> 3;
const adjacent = (a: number, b: number) => Math.max(Math.abs(file(a) - file(b)), Math.abs(rank(a) - rank(b))) <= 1;

/** true if a slider on `from` attacks `target` along `dirs`, with `blocker` the only other piece in the way */
function slides(from: number, target: number, blocker: number, dirs: number[]): boolean {
  for (const d of dirs) {
    let s = from;
    for (;;) {
      const next = s + d;
      if (next < 0 || next > 63 || Math.abs(file(next) - file(s)) > 1) break;
      if (next === target) return true;
      if (next === blocker) break;
      s = next;
    }
  }
  return false;
}

function fen(wk: number, piece: string, ps: number, bk: number): string {
  const board = Array.from({ length: 64 }, () => "");
  board[wk] = "K";
  board[ps] = piece;
  board[bk] = "k";
  const ranks: string[] = [];
  for (let r = 7; r >= 0; r--) {
    let row = "";
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = board[r * 8 + f];
      if (!p) {
        empty++;
        continue;
      }
      if (empty) row += empty;
      row += p;
      empty = 0;
    }
    ranks.push(row + (empty || ""));
  }
  return `${ranks.join("/")} w - - 0 1`;
}

function positions(perEnding: number): string[] {
  const next = rng(SEED);
  const sq = () => Math.floor(next() * 64);
  const out: string[] = [];
  for (const e of ENDINGS) {
    const seen = new Set<string>();
    while (seen.size < perEnding) {
      const wk = sq();
      const ps = sq();
      const bk = sq();
      if (wk === ps || wk === bk || ps === bk || adjacent(wk, bk)) continue;
      // White is to move, so Black must not be in check
      if (slides(ps, bk, wk, e.dirs)) continue;
      const f = fen(wk, e.piece, ps, bk);
      if (seen.has(f)) continue;
      seen.add(f);
      out.push(`${f.split(" ").slice(0, 4).join(" ")} id "${e.name}-${seen.size}";`);
    }
  }
  return out;
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "positions") console.log(positions(Number(args[0])).join("\n"));
else throw new Error("usage: bun tools/mate-suite.ts positions <per-ending>");
