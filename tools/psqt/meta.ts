/**
 * What this tree's eval says of each position the king-bucketed tables' fit reads: per position its eval, endgame
 * scale, phase and branch, from the stats build, as the metadata records of tools/psqt/records.ts.
 *
 *   bun tools/psqt/meta.ts <positions-dir> <out-dir> [--blend <set.bin>] [--threads <n>] [--valid]
 *
 *   <positions-dir>   a folder with train.pos and valid.pos, position records split by game
 *   <out-dir>         gets train.{meta,eg}, valid.{meta,eg} in the positions' order, and meta.json
 *   --blend           a Texel dataset (tools/texel/dataset.ts) to mix into the fit. Its positions are written as
 *                     blend-train.pos and blend-valid.pos, by the set's own validation split, with their .meta and .eg
 *   --threads         worker threads (default 24)
 *   --valid           reads only the validation sets and writes nothing: the eval's loss after a table is written
 *
 * The metadata is true of one build of the eval. Make it again after any eval change, and before a fit. meta.json
 * names the stats build by its sha256, and fit.ts prints it.
 *
 * Every position's eval is rebuilt here from the parts the stats build exports (engines/ratchet/stats-slots.ts),
 * and a difference from the eval itself stops the run, since the fit rests on the same arithmetic.
 *
 * Prints, per set, the Texel loss of the eval at the K that tools/texel/maps/ratchet.json holds, and the set's own
 * best K. A best K far from the held K says the eval's scale has moved.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import * as slots from "../../engines/ratchet/stats-slots.ts";
import { Engine } from "../../host/wasm.ts";
import { RECORD as SET_RECORD, blankPosition, decodeRecord, readDatasetRaw } from "../texel/dataset.ts";
import { fitK, lossAt } from "./loss.ts";
import { EVAL_MAX, META, NO_SCORE, PHASE_MAX, RECORD, blankPieces, boardOf, packRecord, scoreOf } from "./records.ts";

const root = join(import.meta.dirname, "../..");
const STATS = join(root, "build/ratchet-stats.wasm");
/** the positions a pass of workers takes at once, which bounds the shared copy of a large file */
const CHUNK = 4_000_000;

/** a worker's share: records `start` to `end` of a position file ("pos") or a Texel dataset ("set") */
interface Share {
  kind: "pos" | "set";
  records: SharedArrayBuffer;
  meta: SharedArrayBuffer;
  egRaw: SharedArrayBuffer;
  start: number;
  end: number;
}

/** whether the scale multiplies the middlegame half too, in the eval's branch `branch` */
function isWhole(branch: number): boolean {
  return (
    branch === slots.B_NO_PAWNS_MINOR ||
    branch === slots.B_NO_PAWNS_GRADED ||
    branch === slots.B_WRONG_BISHOP ||
    branch === slots.B_FORTRESS
  );
}

/** writes the share's metadata and raw endgame scores, returning the count of rebuild diffs */
async function work(share: Share): Promise<number> {
  const engine = await Engine.load(STATS);
  const word = (e: number) => engine.stats.statScratch(slots.X_EVAL + e);
  const records = new Uint8Array(share.records);
  const meta = new Int16Array(share.meta);
  const egRawOut = new Int16Array(share.egRaw);
  const board = new Uint8Array(64);
  const pieces = blankPieces();
  const position = blankPosition();
  let differ = 0;
  for (let i = share.start; i < share.end; i++) {
    let side: number;
    let scored: number;
    let result: number;
    if (share.kind === "pos") {
      const at = i * RECORD;
      side = boardOf(records, at, pieces, board);
      engine.setBoard(board, side, 0, -1, 0, 1);
      scored = scoreOf(records, at) !== NO_SCORE ? 1 : 0;
      result = records[at + 30] * 5000;
    } else {
      const p = decodeRecord(records, i, position);
      side = p.side;
      engine.setBoard(p.board, side, p.castling, p.ep, p.halfmove, p.fullmove);
      scored = Number.isNaN(p.score) ? 0 : 1;
      result = Number.isNaN(p.result) ? -1 : Math.round(p.result * 10000);
    }
    const units = engine.evaluateUnits();
    const white = side ? -units : units;
    const branch = word(slots.E_BRANCH);
    const drawn = branch === slots.B_DRAWN ? 1 : 0;
    const phase = drawn ? 0 : word(slots.E_PHASE);
    const scale = drawn ? 0 : word(slots.E_SCALE);
    const whole = !drawn && isWhole(branch) ? 1 : 0;
    let egRaw = 0;
    if (!drawn) {
      let v = word(slots.E_MG);
      if (phase < PHASE_MAX) {
        const egWord = word(slots.E_EG);
        egRaw = egWord - word(slots.E_COMPLEXITY_EG);
        const eg = Math.trunc((egWord * scale) / 256);
        if (whole) v = Math.trunc((v * scale) / 256);
        v = Math.trunc((v * phase + eg * (PHASE_MAX - phase)) / PHASE_MAX);
      }
      v = Math.max(Math.min(v + word(slots.E_MOP), EVAL_MAX), -EVAL_MAX);
      if (v !== white) differ++;
    }
    const at = i * META;
    meta[at] = white;
    meta[at + 1] = scale;
    meta[at + 2] = phase | (whole << 5) | (drawn << 6) | (side << 7) | (scored << 8);
    meta[at + 3] = result;
    egRawOut[i] = Math.max(-32767, Math.min(32767, egRaw));
  }
  return differ;
}

if (!isMainThread) {
  parentPort!.postMessage(await work(workerData as Share));
} else {
  const args = process.argv.slice(2);
  const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const values = new Set([opt("--blend"), opt("--threads")]);
  const [posDir, outDir] = args.filter((a) => !a.startsWith("--") && !values.has(a));
  const validOnly = args.includes("--valid");
  if (!posDir || (!outDir && !validOnly)) {
    console.error(
      "usage: bun tools/psqt/meta.ts <positions-dir> <out-dir> [--blend <set.bin>] [--threads <n>] [--valid]",
    );
    process.exit(1);
  }
  const threads = Number(opt("--threads") ?? 24);
  const blend = opt("--blend");
  const k = (JSON.parse(readFileSync(join(root, "tools/texel/maps/ratchet.json"), "utf8")) as { k: number }).k;

  const build = spawnSync("sh", ["tools/build.sh", "stats"], { cwd: root, stdio: "inherit" });
  if (build.status !== 0) throw new Error("the stats build did not build");
  const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

  /** the metadata and raw endgame scores of `count` records, read by every thread at once */
  const read = async (kind: Share["kind"], records: SharedArrayBuffer, count: number, name: string) => {
    const meta = new SharedArrayBuffer(count * META * 2);
    const egRaw = new SharedArrayBuffer(count * 2);
    const differ = await Promise.all(
      Array.from({ length: threads }, (_, t) => {
        const share: Share = {
          kind,
          records,
          meta,
          egRaw,
          start: Math.floor((count * t) / threads),
          end: Math.floor((count * (t + 1)) / threads),
        };
        return new Promise<number>((resolve, reject) => {
          const worker = new Worker(new URL(import.meta.url), { workerData: share });
          worker.once("message", resolve);
          worker.once("error", reject);
        });
      }),
    );
    const total = differ.reduce((a, b) => a + b, 0);
    if (total) throw new Error(`${name}: ${total} positions whose rebuilt eval differs from the eval`);
    return { meta: new Int16Array(meta), egRaw: new Int16Array(egRaw) };
  };

  /** a position file's metadata, read in chunks via fd reads so > 4 GiB files work cleanly */
  const readFile = async (name: string, outPath?: string, egPath?: string) => {
    const posPath = join(posDir, `${name}.pos`);
    const size = statSync(posPath).size;
    if (size % RECORD !== 0) throw new Error(`${posPath}: size ${size} is not a multiple of ${RECORD}`);
    const count = size / RECORD;
    const inFd = openSync(posPath, "r");
    const outFd = outPath ? openSync(outPath, "w") : -1;
    const egFd = egPath ? openSync(egPath, "w") : -1;
    const fullMeta = outPath ? null : new Int16Array(count * META);
    const fullEg = egPath ? null : new Int16Array(count);
    const readSlice = 32 * 1024 * 1024;
    const writeAll = (fd: number, arr: Int16Array) => {
      const outBytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      let wOff = 0;
      while (wOff < outBytes.byteLength) {
        wOff += writeSync(fd, outBytes, wOff, Math.min(readSlice, outBytes.byteLength - wOff));
      }
    };
    try {
      for (let from = 0; from < count; from += CHUNK) {
        const n = Math.min(CHUNK, count - from);
        const bytes = n * RECORD;
        const shared = new SharedArrayBuffer(bytes);
        const view = new Uint8Array(shared);
        let off = 0;
        while (off < bytes) {
          const got = readSync(inFd, view, off, Math.min(readSlice, bytes - off), null);
          if (got <= 0) throw new Error(`${posPath}: unexpected EOF at record ${from}`);
          off += got;
        }
        const part = await read("pos", shared, n, name);
        if (outFd >= 0) writeAll(outFd, part.meta);
        else fullMeta!.set(part.meta, from * META);
        if (egFd >= 0) writeAll(egFd, part.egRaw);
        else fullEg!.set(part.egRaw, from);
      }
    } finally {
      closeSync(inFd);
      if (outFd >= 0) closeSync(outFd);
      if (egFd >= 0) closeSync(egFd);
    }
    return { meta: fullMeta, egRaw: fullEg, count };
  };

  const report = (name: string, meta: Int16Array, keep?: (p: number) => boolean) => {
    const evals = new Float64Array(meta.length / META);
    for (let p = 0; p < evals.length; p++) evals[p] = meta[p * META];
    const best = fitK(evals, meta, keep);
    console.log(
      `${name}: loss ${lossAt(evals, meta, k, keep).toFixed(6)} at K ${k}; ` +
        `best K ${best.toFixed(4)}, loss ${lossAt(evals, meta, best, keep).toFixed(6)}`,
    );
  };
  const save = (name: string, bytes: ArrayBufferView) => {
    if (validOnly) return;
    writeFileSync(join(outDir, name), new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  };
  if (!validOnly) mkdirSync(outDir, { recursive: true });

  const validRead = await readFile("valid");
  const validMeta = validRead.meta!;
  save("valid.meta", validMeta);
  save("valid.eg", validRead.egRaw!);
  report("valid", validMeta);

  let blendCounts: { train: number; valid: number } | undefined;
  if (blend) {
    const { header, records } = readDatasetRaw(blend);
    const { meta, egRaw } = await read("set", records.buffer as SharedArrayBuffer, header.count, "blend");
    const isValid = (i: number) => (records[i * SET_RECORD + 35] & 1) === 1;
    let valid = 0;
    for (let i = 0; i < header.count; i++) if (isValid(i)) valid++;
    blendCounts = { train: header.count - valid, valid };
    const pos = [new Uint8Array(blendCounts.train * RECORD), new Uint8Array(valid * RECORD)];
    const metas = [new Int16Array(blendCounts.train * META), new Int16Array(valid * META)];
    const egs = [new Int16Array(blendCounts.train), new Int16Array(valid)];
    const next = [0, 0];
    const position = blankPosition();
    for (let i = 0; i < header.count; i++) {
      const to = isValid(i) ? 1 : 0;
      packRecord(pos[to], next[to] * RECORD, decodeRecord(records, i, position));
      metas[to].set(meta.subarray(i * META, (i + 1) * META), next[to] * META);
      egs[to][next[to]] = egRaw[i];
      next[to]++;
    }
    save("blend-train.pos", pos[0]);
    save("blend-train.meta", metas[0]);
    save("blend-train.eg", egs[0]);
    save("blend-valid.pos", pos[1]);
    save("blend-valid.meta", metas[1]);
    save("blend-valid.eg", egs[1]);
    report("blend valid", metas[1]);
    report("blend valid, with a score", metas[1], (p) => ((metas[1][p * META + 2] >> 8) & 1) === 1);
    report("blend valid, without a score", metas[1], (p) => ((metas[1][p * META + 2] >> 8) & 1) === 0);
  }

  if (!validOnly) {
    const { count: trainCount } = await readFile("train", join(outDir, "train.meta"), join(outDir, "train.eg"));
    const record = {
      format: "ratchet-psqt-meta-v1",
      egRaw: true,
      stats: sha256(readFileSync(STATS)),
      positions: {
        manifest: sha256(readFileSync(join(posDir, "manifest.json"))),
        train: trainCount,
        valid: validMeta.length / META,
      },
      ...(blend ? { blend: { file: basename(blend), sha256: sha256(readFileSync(blend)), ...blendCounts } } : {}),
    };
    writeFileSync(join(outDir, "meta.json"), `${JSON.stringify(record, null, 2)}\n`);
    console.log(`wrote ${outDir}: the metadata of ${record.positions.train} training positions`);
  }
}
