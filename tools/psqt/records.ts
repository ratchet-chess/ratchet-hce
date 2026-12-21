/**
 * The records the king-bucketed tables' fit reads, and the tables' index, shared by tools/psqt/meta.ts, fit.ts and
 * write.ts.
 *
 * A position is 32 bytes, Viriformat's PackedBoard as ratchet's tools/train/positions.ts writes it: the occupancy
 * (u64), a nibble per piece in square order (type 0..5 for pawn..king, bit 3 for Black), the side to move in bit 7
 * of byte 24, the search score in centipawns from White's view (i16 at 28, NO_SCORE for none) and the game's result
 * from White's view (byte 30: 0 Black wins, 1 draw, 2 White wins).
 *
 * Its metadata is four i16, what the eval said of it (meta.ts): the eval from White's view in the engine's unit, the
 * endgame scale (0..256), flags, and the result times 10,000, or -1 for none. The flags hold the phase (bits 0-4),
 * `whole` (bit 5: the scale multiplies the middlegame half too), `drawn` (bit 6: a drawn-material position, scored 0),
 * the side to move (bit 7) and whether the record has a score (bit 8).
 *
 * The tables' index follows engines/ratchet/psq.ts: a king's view of the board, mirrored so the king stands on
 * files a-d, its square as the bucket, then the piece's class and its square in that view.
 */
import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { Position } from "../texel/dataset.ts";

export const RECORD = 32;
export const META = 4;
/** records per in-memory chunk (4,194,304 records = 128 MiB of .pos / 32 MiB of .meta), supporting > 4 GiB files */
export const CHUNK_SHIFT = 22;
export const CHUNK_RECORDS = 1 << CHUNK_SHIFT;
export const CHUNK_MASK = CHUNK_RECORDS - 1;
const READ_SLICE = 32 * 1024 * 1024;
export const NO_SCORE = -32768;

/** reads a fixed-record binary file into SharedArrayBuffer chunks of CHUNK_RECORDS each, supporting > 4 GiB files */
export function loadSharedChunks(path: string, recordBytes: number): { chunks: SharedArrayBuffer[]; count: number } {
  const size = statSync(path).size;
  if (size % recordBytes !== 0) throw new Error(`${path}: size ${size} is not a multiple of ${recordBytes}`);
  const count = size / recordBytes;
  const chunks: SharedArrayBuffer[] = [];
  const fd = openSync(path, "r");
  try {
    let rem = count;
    while (rem > 0) {
      const n = Math.min(rem, CHUNK_RECORDS);
      const bytes = n * recordBytes;
      const sab = new SharedArrayBuffer(bytes);
      const view = new Uint8Array(sab);
      let off = 0;
      while (off < bytes) {
        const len = Math.min(READ_SLICE, bytes - off);
        const got = readSync(fd, view, off, len, null);
        if (got <= 0) throw new Error(`${path}: unexpected EOF at chunk ${chunks.length} offset ${off}`);
        off += got;
      }
      chunks.push(sab);
      rem -= n;
    }
  } finally {
    closeSync(fd);
  }
  return { chunks, count };
}
/** the engine's units in a centipawn */
export const UNITS_PER_CP = 1;
export const PHASE_MAX = 24;
/** the eval's bound, in the engine's unit */
export const EVAL_MAX = 15000;

/** the king squares of a mirrored view: files a-d of every rank */
export const BUCKETS = 32;
/** the classes of one bucket: the view's own pawn..queen, then the other side's */
export const CLASSES = 10;
/** one bucket's entries in one phase */
export const STRIDE = CLASSES * 64;
/** the tables' entries for 1-state legacy fits: each bucket's two phases, then the king's two flat tables */
export const TABLE = BUCKETS * 2 * STRIDE + 128;

/** supported queen-presence bucket counts: 1 (none), 2 (enemy queen), 4 (own x enemy queen) */
export type QStates = 1 | 2 | 4;

/** supported KB_PSQ bucket geometries for qstates=2 */
export type KbLayoutName = "full64" | "compact44" | "compact36";

export interface KbLayoutSpec {
  name: KbLayoutName;
  /** integer id passed to tools/psqt/terms-kernel.ts (0=full64, 1=compact44, 2=compact36) */
  id: number;
  q0Buckets: number;
  q1Buckets: number;
}

export const KB_LAYOUTS: Record<KbLayoutName, KbLayoutSpec> = {
  full64: { name: "full64", id: 0, q0Buckets: 32, q1Buckets: 32 },
  compact44: { name: "compact44", id: 1, q0Buckets: 32, q1Buckets: 12 },
  compact36: { name: "compact36", id: 2, q0Buckets: 28, q1Buckets: 8 },
};

export const KB_LAYOUT_LIST: readonly KbLayoutSpec[] = [KB_LAYOUTS.full64, KB_LAYOUTS.compact44, KB_LAYOUTS.compact36];

/** resolves a KbLayoutName string or throws on unknown name */
export function parseKbLayout(name: string): KbLayoutSpec {
  if (name === "full64" || name === "compact44" || name === "compact36") return KB_LAYOUTS[name];
  throw new Error(`unknown --kb-layout ${name} (expected full64, compact44, or compact36)`);
}

/** bucket index within `qs` for `spec`, given a view's relative king square */
export function kbBucketOf(spec: KbLayoutSpec, qs: number, relKingSq: number): number {
  const mir = (relKingSq & 7) >= 4 ? relKingSq ^ 7 : relKingSq;
  const r = mir >> 3;
  const maxR = ((qs === 0 ? spec.q0Buckets : spec.q1Buckets) >> 2) - 1;
  return ((r > maxR ? maxR : r) << 2) | (mir & 3);
}

/** whether queen state `qs` under `qstates` can hold an own queen */
export function hasOwnQueen(qstates: QStates, qs: number): boolean {
  return qstates === 4 ? ((qs >> 1) & 1) !== 0 : true;
}

/** whether queen state `qs` under `qstates` can hold an enemy queen */
export function hasOppQueen(qstates: QStates, qs: number): boolean {
  return qstates === 1 ? true : (qs & 1) !== 0;
}

/** view queen-state index (0..qstates-1) from own and opponent queen presence flags (0 or 1) */
export function qStateOf(qstates: QStates, ownQ: number, oppQ: number): number {
  if (qstates === 1) return 0;
  return qstates === 2 ? oppQ : (ownQ << 1) | oppQ;
}

/** compact per-state layout inside KB_PSQ_MG/EG: pawns omit ranks 1 & 8 (48 sq); dead queen classes omitted */
export interface CompactLayout {
  qstates: QStates;
  kbLayout: KbLayoutSpec;
  buckets: Int32Array;
  stateOff: Int32Array;
  bucketStride: Int32Array;
  eneOff: Int32Array;
  totalEntries: number;
}

/** computes the compact KB_PSQ_MG/EG layout for `qstates` and `kbLayout` (legacy 1-state keeps uncompacted 32 * 640) */
export function compactLayout(qstates: QStates, kbLayout: KbLayoutSpec = KB_LAYOUTS.full64): CompactLayout {
  const buckets = new Int32Array(qstates);
  const stateOff = new Int32Array(qstates);
  const bucketStride = new Int32Array(qstates);
  const eneOff = new Int32Array(qstates);
  if (qstates === 1) {
    buckets[0] = BUCKETS;
    stateOff[0] = 0;
    bucketStride[0] = STRIDE;
    eneOff[0] = 5 * 64;
    return {
      qstates,
      kbLayout: KB_LAYOUTS.full64,
      buckets,
      stateOff,
      bucketStride,
      eneOff,
      totalEntries: BUCKETS * STRIDE,
    };
  }
  let off = 0;
  for (let qs = 0; qs < qstates; qs++) {
    const ownQ = hasOwnQueen(qstates, qs);
    const oppQ = hasOppQueen(qstates, qs);
    const eOff = ownQ ? 304 : 240;
    const stride = eOff + (oppQ ? 304 : 240);
    const nBuckets = qstates === 2 ? (qs === 0 ? kbLayout.q0Buckets : kbLayout.q1Buckets) : BUCKETS;
    buckets[qs] = nBuckets;
    stateOff[qs] = off;
    bucketStride[qs] = stride;
    eneOff[qs] = eOff;
    off += nBuckets * stride;
  }
  return { qstates, kbLayout, buckets, stateOff, bucketStride, eneOff, totalEntries: off };
}

/** offset of (class 0..9, square 0..63) within one bucket of state `qs`, or -1 when impossible */
export function compactEntryOff(layout: CompactLayout, qs: number, cls: number, sq: number): number {
  if (layout.qstates === 1) return cls * 64 + sq;
  const isEne = cls >= 5;
  const type = isEne ? cls - 5 : cls;
  const base = isEne ? layout.eneOff[qs] : 0;
  if (type === 0) {
    const r = sq >> 3;
    return r === 0 || r === 7 ? -1 : base + sq - 8;
  }
  if (type === 4) {
    if (isEne ? !hasOppQueen(layout.qstates, qs) : !hasOwnQueen(layout.qstates, qs)) return -1;
    return base + 240 + sq;
  }
  return base + 48 + (type - 1) * 64 + sq;
}

/** returns (whiteHasQueen | (blackHasQueen << 1)) from `pieces` */
export function queenFlags(pieces: Pieces): number {
  let wQ = 0;
  let bQ = 0;
  for (let k = 0; k < pieces.count; k++) {
    if (pieces.types[k] === 4) {
      if (pieces.colors[k] === 0) wQ = 1;
      else bQ = 1;
    }
  }
  return wQ | (bQ << 1);
}

/** a position's pieces in square order, with both kings' squares */
export interface Pieces {
  count: number;
  colors: Uint8Array;
  types: Uint8Array;
  squares: Uint8Array;
  whiteKing: number;
  blackKing: number;
}

export function blankPieces(): Pieces {
  return {
    count: 0,
    colors: new Uint8Array(32),
    types: new Uint8Array(32),
    squares: new Uint8Array(32),
    whiteKing: 0,
    blackKing: 0,
  };
}

/** the pieces of the record at byte `at`, into `out` */
export function readPieces(records: Uint8Array, at: number, out: Pieces): Pieces {
  const lo = records[at] | (records[at + 1] << 8) | (records[at + 2] << 16) | (records[at + 3] << 24);
  const hi = records[at + 4] | (records[at + 5] << 8) | (records[at + 6] << 16) | (records[at + 7] << 24);
  let count = 0;
  for (let s = 0; s < 64; s++) {
    if (!((s < 32 ? lo >>> s : hi >>> (s - 32)) & 1)) continue;
    const byte = records[at + 8 + (count >> 1)];
    const nibble = count & 1 ? byte >> 4 : byte & 15;
    const color = nibble >> 3;
    const type = nibble & 7;
    out.colors[count] = color;
    out.types[count] = type;
    out.squares[count] = s;
    if (type === 5) {
      if (color === 0) out.whiteKing = s;
      else out.blackKing = s;
    }
    count++;
  }
  out.count = count;
  return out;
}

/** the record's score in centipawns from White's view, or NO_SCORE */
export function scoreOf(records: Uint8Array, at: number): number {
  return ((records[at + 28] | (records[at + 29] << 8)) << 16) >> 16;
}

/** the record's board as the host's setBoard takes it, into `board`; returns the side to move */
export function boardOf(records: Uint8Array, at: number, pieces: Pieces, board: Uint8Array): number {
  board.fill(0);
  readPieces(records, at, pieces);
  for (let k = 0; k < pieces.count; k++) board[pieces.squares[k]] = (pieces.colors[k] << 3) | (pieces.types[k] + 1);
  return records[at + 24] >> 7;
}

/** writes a Texel dataset's position as a record at byte `at` of `out` */
export function packRecord(out: Uint8Array, at: number, p: Position): void {
  out.fill(0, at, at + RECORD);
  let lo = 0;
  let hi = 0;
  let count = 0;
  for (let s = 0; s < 64; s++) {
    const piece = p.board[s];
    if (!piece) continue;
    if (s < 32) lo |= 1 << s;
    else hi |= 1 << (s - 32);
    const nibble = ((piece >> 3) << 3) | ((piece & 7) - 1);
    const byte = at + 8 + (count >> 1);
    if (count & 1) out[byte] |= nibble << 4;
    else out[byte] = nibble;
    count++;
  }
  for (let i = 0; i < 4; i++) {
    out[at + i] = (lo >>> (8 * i)) & 255;
    out[at + 4 + i] = (hi >>> (8 * i)) & 255;
  }
  out[at + 24] = p.side ? 0x80 : 0;
  const score = Number.isNaN(p.score) ? NO_SCORE : Math.max(-32000, Math.min(32000, Math.round(p.score)));
  out[at + 28] = score & 255;
  out[at + 29] = (score >> 8) & 255;
  out[at + 30] = p.result >= 0.75 ? 2 : p.result >= 0.25 ? 1 : 0;
}

/** a position's metadata, decoded */
export interface Meta {
  /** the eval from White's view, in the engine's unit */
  eval: number;
  scale: number;
  phase: number;
  whole: number;
  drawn: number;
  scored: number;
  /** the result from White's view, 0 to 1, or -1 for none */
  result: number;
}

/** the metadata of position `p`, into `out` */
export function readMeta(meta: Int16Array, p: number, out: Meta): Meta {
  const at = p * META;
  const flags = meta[at + 2];
  out.eval = meta[at];
  out.scale = meta[at + 1];
  out.phase = flags & 31;
  out.whole = (flags >> 5) & 1;
  out.drawn = (flags >> 6) & 1;
  out.scored = (flags >> 8) & 1;
  out.result = meta[at + 3] < 0 ? -1 : meta[at + 3] / 10000;
  return out;
}

export function blankMeta(): Meta {
  return { eval: 0, scale: 0, phase: 0, whole: 0, drawn: 0, scored: 0, result: -1 };
}

/**
 * The share of a table's middlegame and endgame entries in a position's eval, as engines/ratchet/eval.ts tapers
 * them: [middlegame, endgame]. Both are 0 for a drawn-material position.
 */
export function shares(m: Meta, out: Float64Array): Float64Array {
  if (m.drawn) {
    out[0] = 0;
    out[1] = 0;
  } else if (m.phase === PHASE_MAX) {
    out[0] = 1;
    out[1] = 0;
  } else {
    const scale = m.scale / 256;
    out[0] = (m.whole ? scale : 1) * (m.phase / PHASE_MAX);
    out[1] = scale * ((PHASE_MAX - m.phase) / PHASE_MAX);
  }
  return out;
}

/** the mirror (7 to flip files, else 0) that puts a view's king on files a-d */
export function mirrorOf(kingSquare: number): number {
  return (kingSquare & 7) >= 4 ? 7 : 0;
}

/** the bucket of a king on `kingSquare` of its own view, after `mirror` */
export function bucketOf(kingSquare: number, mirror: number): number {
  const s = kingSquare ^ mirror;
  return (s >> 3) * 4 + (s & 7);
}

/**
 * Sums the tables' entries for a position: [middlegame, endgame] from White's view, White's view of the board less
 * Black's, as psq.ts sums them. `mg` and `eg` hold [bucket][class][square]; kings add nothing.
 */
export function tableSum(pieces: Pieces, mg: ArrayLike<number>, eg: ArrayLike<number>, out: Float64Array): void {
  let sumMg = 0;
  let sumEg = 0;
  for (let view = 0; view < 2; view++) {
    const king = view === 0 ? pieces.whiteKing : pieces.blackKing ^ 56;
    const mirror = mirrorOf(king);
    const bucket = bucketOf(king, mirror) * STRIDE;
    let viewMg = 0;
    let viewEg = 0;
    for (let k = 0; k < pieces.count; k++) {
      const type = pieces.types[k];
      if (type === 5) continue;
      const other = pieces.colors[k] === view ? 0 : 5;
      const square = (view ? pieces.squares[k] ^ 56 : pieces.squares[k]) ^ mirror;
      const entry = bucket + (other + type) * 64 + square;
      viewMg += mg[entry];
      viewEg += eg[entry];
    }
    sumMg += view === 0 ? viewMg : -viewMg;
    sumEg += view === 0 ? viewEg : -viewEg;
  }
  out[0] = sumMg;
  out[1] = sumEg;
}

/**
 * Sums compact queen-state king-bucketed PSQTs (and optional per-state king residuals) for `pieces`:
 * [middlegame, endgame] from White's view. Works for qstates 1, 2 (oppQ), and 4 (ownQ x oppQ).
 */
export function tableSumQ(
  pieces: Pieces,
  layout: CompactLayout,
  mg: ArrayLike<number>,
  eg: ArrayLike<number>,
  kingMg: ArrayLike<number> | null,
  kingEg: ArrayLike<number> | null,
  out: Float64Array,
): void {
  if (layout.qstates === 1) {
    tableSum(pieces, mg, eg, out);
    return;
  }
  const qf = queenFlags(pieces);
  const wQ = qf & 1;
  const bQ = (qf >> 1) & 1;
  let sumMg = 0;
  let sumEg = 0;
  for (let view = 0; view < 2; view++) {
    const king = view === 0 ? pieces.whiteKing : pieces.blackKing ^ 56;
    const mirror = mirrorOf(king);
    const qs = qStateOf(layout.qstates, view === 0 ? wQ : bQ, view === 0 ? bQ : wQ);
    const bk = layout.qstates === 2 ? kbBucketOf(layout.kbLayout, qs, king) : bucketOf(king, mirror);
    const base = layout.stateOff[qs] + bk * layout.bucketStride[qs];
    let viewMg = kingMg ? kingMg[qs * 64 + king] : 0;
    let viewEg = kingEg ? kingEg[qs * 64 + king] : 0;
    for (let k = 0; k < pieces.count; k++) {
      const type = pieces.types[k];
      if (type === 5) continue;
      const cls = (pieces.colors[k] === view ? 0 : 5) + type;
      const sq = (view ? pieces.squares[k] ^ 56 : pieces.squares[k]) ^ mirror;
      const off = compactEntryOff(layout, qs, cls, sq);
      if (off < 0) continue;
      const entry = base + off;
      viewMg += mg[entry];
      viewEg += eg[entry];
    }
    sumMg += view === 0 ? viewMg : -viewMg;
    sumEg += view === 0 ? viewEg : -viewEg;
  }
  out[0] = sumMg;
  out[1] = sumEg;
}
