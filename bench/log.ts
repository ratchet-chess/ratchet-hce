/**
 * The stats log's reader: walks bench/read.ts's `log-<mode>.bin` record by record. A record is 12 i32 words, word 0
 * its kind (engines/ratchet/stats-slots.ts), plus a payload rounded up to 12 words (core/stat.ts). The log does not
 * store a payload's length, so payloadWords holds each kind's rule.
 *
 *   import { eachRecord } from "<worktree>/bench/log.ts";
 *   eachRecord(file, (w, i) => console.log(w[i + 8]), [K_LMR]);   // each LMR record's r
 *
 * The callback reads the record in place: word k is w[i + k], and the payload starts at w[i + 12]. w is a block that
 * the next read reuses, so a callback copies what it keeps.
 */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { K_QUIET_BEST, K_QUIET_GEN } from "../engines/ratchet/stats-slots.ts";

export const RECORD_WORDS = 12;

/** the payload's words before rounding, by the record's kind and its own words */
export function payloadWords(w: Int32Array, i: number): number {
  const kind = w[i];
  if (kind === K_QUIET_GEN) return 2 * w[i + 7];
  if (kind === K_QUIET_BEST) return w[i + 7];
  return 0;
}

/** the record's words, its payload's included */
export const recordWords = (w: Int32Array, i: number) =>
  RECORD_WORDS + Math.ceil(payloadWords(w, i) / RECORD_WORDS) * RECORD_WORDS;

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
