/**
 * The stats log's reader: walks bench/read.ts's `log-<mode>.bin` or per-game `game-NN.bin` files record by record or
 * search by search. A record is 12 i32 words, word 0 its kind (engines/ratchet/stats-slots.ts), plus a payload rounded
 * up to 12 words (core/stat.ts). The log does not store a payload's length, so payloadWords holds each kind's rule.
 *
 *   import { eachRecord, eachSearch, gameLogs } from "<worktree>/bench/log.ts";
 *   eachRecord(file, (w, i) => console.log(w[i + 8]), [K_LMR]);   // each LMR record's r
 *   eachSearch(file, (w, words, info) => ...);                    // one search's records from word 0
 *
 * eachRecord reads each record in place: word k is w[i + k], and the payload starts at w[i + 12]. w is a block that
 * the next read reuses, so a callback copies what it keeps. eachSearch passes one search's full buffer starting at
 * word 0, so records holding search-relative word offsets (such as entry back-pointers) index directly into w.
 */
import { closeSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { K_CLEARED, K_QUIET_BEST, K_QUIET_GEN, K_SEARCH, K_SHADOW_DEEP } from "../engines/ratchet/stats-slots.ts";

export const RECORD_WORDS = 12;

export interface SearchHeader {
  index: number;
  ply: number;
  words: number;
  nodes: number;
  cleared: boolean;
  clearIndex: number;
  clearPgn: number;
}

/** sorted per-game log files (`game-NN.bin`) from a `bench/read.ts --per-game` output directory */
export function gameLogs(dir: string): { gameIndex: number; path: string }[] {
  return readdirSync(dir)
    .filter((f) => /^game-\d+\.bin$/.test(f))
    .map((f) => ({ gameIndex: Number(f.slice(5, -4)), path: join(dir, f) }))
    .sort((a, b) => a.gameIndex - b.gameIndex);
}

/** the payload's words before rounding, by the record's kind and its own words */
export function payloadWords(w: Int32Array, i: number): number {
  const kind = w[i];
  if (kind === K_QUIET_GEN) return 2 * w[i + 7];
  if (kind === K_QUIET_BEST) return w[i + 7];
  if (kind === K_SHADOW_DEEP) return 12;
  return 0;
}

/** the record's words, its payload's included */
export const recordWords = (w: Int32Array, i: number) =>
  RECORD_WORDS + Math.ceil(payloadWords(w, i) / RECORD_WORDS) * RECORD_WORDS;

function readExact(fd: number, dst: Uint8Array, byteOffset: number, byteLength: number, filePos: number): number {
  let done = 0;
  while (done < byteLength) {
    const got = readSync(fd, dst, byteOffset + done, byteLength - done, filePos + done);
    if (got <= 0) break;
    done += got;
  }
  return done;
}

/**
 * Calls `onRecord` for each record of `file` in order, or for those whose kind `kinds` lists. Returns the count of
 * all the file's records. A log that ends inside a record, or a kind outside 0 to 63, throws.
 */
export function eachRecord(
  file: string,
  onRecord: (w: Int32Array, i: number) => void,
  kinds?: readonly number[],
  blockWords = 1 << 24,
): number {
  const want = new Uint8Array(64).fill(kinds ? 0 : 1);
  for (const k of kinds ?? []) want[k] = 1;
  const fd = openSync(file, "r");
  const size = fstatSync(fd).size;
  if (size % 4) throw new Error(`${file}: ${size} bytes is not a count of words`);
  const w = new Int32Array(blockWords);
  const bytes = new Uint8Array(w.buffer);
  let have = 0;
  let pos = 0;
  // moves the words from `from` on to the block's start, then reads until the block or the file is full
  const fill = (from: number) => {
    w.copyWithin(0, from, have);
    have -= from;
    while (have < blockWords && pos < size) {
      const got = readSync(fd, bytes, have * 4, Math.min((blockWords - have) * 4, size - pos), pos);
      if (got <= 0) throw new Error(`${file}: a read stopped at byte ${pos}`);
      pos += got;
      have += got / 4;
    }
  };
  let records = 0;
  try {
    fill(0);
    for (let i = 0; i < have;) {
      if (have - i < RECORD_WORDS || have - i < recordWords(w, i)) {
        if (pos >= size) throw new Error(`${file}: the log ends inside a record`);
        if (i === 0) throw new Error(`${file}: a record is longer than the block of ${blockWords} words`);
        fill(i);
        i = 0;
        continue;
      }
      const kind = w[i];
      if (!(kind >= 0 && kind < 64))
        throw new Error(`${file}: a record's kind is ${kind}, at word ${pos / 4 - have + i}`);
      if (want[kind]) onRecord(w, i);
      records++;
      i += recordWords(w, i);
      if (i >= have && pos < size) {
        fill(i);
        i = 0;
      }
    }
  } finally {
    closeSync(fd);
  }
  return records;
}

/**
 * Calls `onSearch` once per K_SEARCH block in `file`, passing its full record buffer starting at word 0 so
 * search-relative offsets resolve directly. Requires K_SEARCH word 3 to hold the search's word count (as current
 * bench/read.ts writes). Returns the number of searches read.
 */
export function eachSearch(file: string, onSearch: (w: Int32Array, words: number, info: SearchHeader) => void): number {
  const fd = openSync(file, "r");
  const size = fstatSync(fd).size;
  if (size % 4) {
    closeSync(fd);
    throw new Error(`${file}: ${size} bytes is not a count of words`);
  }
  const hdr = new Int32Array(RECORD_WORDS);
  const hdrBytes = new Uint8Array(hdr.buffer);
  let buf = new Int32Array(1 << 20);
  let pos = 0;
  let searches = 0;
  let cleared = false;
  let clearIndex = 0;
  let clearPgn = -1;
  try {
    while (pos < size) {
      const got = readExact(fd, hdrBytes, 0, RECORD_WORDS * 4, pos);
      if (got < RECORD_WORDS * 4) throw new Error(`${file}: truncated header at byte ${pos}`);
      pos += RECORD_WORDS * 4;
      const kind = hdr[0];
      if (kind === K_CLEARED) {
        cleared = true;
        clearIndex = hdr[1];
        clearPgn = hdr[2];
        continue;
      }
      if (kind !== K_SEARCH) {
        throw new Error(`${file}: expected K_CLEARED or K_SEARCH at word ${(pos - RECORD_WORDS * 4) / 4}, got ${kind}`);
      }
      const words = hdr[3];
      if (words < 0 || words % RECORD_WORDS !== 0) {
        throw new Error(`${file}: invalid search word count ${words} at byte ${pos - RECORD_WORDS * 4}`);
      }
      if (pos + words * 4 > size) {
        throw new Error(`${file}: truncated search payload (${words} words) at byte ${pos}`);
      }
      if (words > buf.length) buf = new Int32Array(words);
      if (words > 0) {
        const read = readExact(fd, new Uint8Array(buf.buffer), 0, words * 4, pos);
        if (read < words * 4) throw new Error(`${file}: short read of search payload at byte ${pos}`);
        pos += words * 4;
      }
      onSearch(buf, words, {
        index: hdr[1],
        ply: hdr[2],
        words,
        nodes: hdr[4],
        cleared,
        clearIndex,
        clearPgn,
      });
      cleared = false;
      searches++;
    }
  } finally {
    closeSync(fd);
  }
  return searches;
}
