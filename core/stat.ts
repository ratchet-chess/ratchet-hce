/**
 * The stats build's store: counters by slot and a log of records, which a read's hooks fill and its runner reads.
 * No search decision reads it.
 *
 * Only a stats entry imports this file (engines/ratchet/stats.ts, compiled with `--use STATS=1`). A hook calls the
 * `@global` functions below without an import, inside `if (isDefined(STATS))`, which is settled at compile time:
 * every other build drops the hook and never resolves these names, so it holds none of this file's code or memory.
 * core/host.ts gates the WASI build's answers the same way. A `declare const STATS` anywhere defeats the gate.
 *
 * A slot keeps a count, the count of hits, and the sum, least and greatest of its values. A log record is 12 i32
 * words, word 0 its kind, plus an optional payload rounded up to 12 words. Each kind below 64 has a bit in the mask
 * the runner sets, so a read writes only the kinds it reads; the log is off until the runner sizes it. Scratch words
 * hold what one hook keeps for a later one, outside the search's own state.
 */

const SLOTS = 1024;
const count = new StaticArray<f64>(SLOTS);
const hits = new StaticArray<f64>(SLOTS);
const sum = new StaticArray<f64>(SLOTS);
const least = new StaticArray<f64>(SLOTS);
const most = new StaticArray<f64>(SLOTS);

const SCRATCH = 4096;
const scratch = new StaticArray<i32>(SCRATCH);
const KP_STATS_SIZE = 8192;
const kpParts = new StaticArray<i32>(KP_STATS_SIZE * 12);

let buf: usize = 0;
let cap: usize = 0;
let len: usize = 0;
let dropped: i32 = 0;
let mask: u64 = 0;

/** a slot's count, and its hits when `hit` */
@global export function statHit(slot: i32, hit: bool): void {
  if (isDefined(SHADOW)) {
    if (shadowMuted()) return;
  }
  unchecked((count[slot] += 1));
  if (hit) unchecked((hits[slot] += 1));
}

/** a slot's count alone: a test reached, which statFire marks when it fires */
@global @inline export function statReach(slot: i32): void {
  if (isDefined(SHADOW)) {
    if (shadowMuted()) return;
  }
  unchecked((count[slot] += 1));
}

/** a slot's hits alone: a test that statReach counted, fired */
@global @inline export function statFire(slot: i32): void {
  if (isDefined(SHADOW)) {
    if (shadowMuted()) return;
  }
  unchecked((hits[slot] += 1));
}

/** the slot of `i` in a range of 32 from `base`, such as a test's slot by depth; `i` is clamped to the range */
@global @inline export function statBin(base: i32, i: i32): i32 {
  return base + min(max(i, 0), 31);
}

/** a slot's count, and `v` into its sum, least and greatest */
@global export function statAdd(slot: i32, v: f64): void {
  if (isDefined(SHADOW)) {
    if (shadowMuted()) return;
  }
  const n = unchecked(count[slot]);
  unchecked((count[slot] = n + 1));
  unchecked((sum[slot] += v));
  if (n == 0 || v < unchecked(least[slot])) unchecked((least[slot] = v));
  if (n == 0 || v > unchecked(most[slot])) unchecked((most[slot] = v));
}

/** true when the mask asks for records of `kind` */
@global @inline export function statLogs(kind: i32): bool {
  return ((mask >> <u64>kind) & 1) != 0;
}

/** room for a record of `kind` with `extra` payload words; its word offset, or -1 when the mask skips the kind */
@global export function statRecord(kind: i32, extra: i32): i32 {
  if (isDefined(SHADOW)) {
    if (shadowMuted()) return -1;
  }
  if (!statLogs(kind)) return -1;
  const words = <usize>(12 + ((extra + 11) / 12) * 12);
  if (len + words > cap) {
    dropped++;
    return -1;
  }
  memory.fill(buf + (len << 2), 0, words << 2);
  store<i32>(buf + (len << 2), kind);
  const at = <i32>len;
  len += words;
  return at;
}

/** word `w` of the record at `at` */
@global @inline export function statWord(at: i32, w: i32, v: i32): void {
  if (isDefined(SHADOW)) {
    if (shadowMuted()) return;
  }
  store<i32>(buf + (<usize>(at + w) << 2), v);
}

/** sets scratch word `i`, which a hook keeps for a later hook, such as a record's offset by ply */
@global @inline export function statSet(i: i32, v: i32): void {
  if (isDefined(SHADOW)) {
    if (shadowMuted()) return;
  }
  unchecked((scratch[i] = v));
}

/** scratch word `i` */
@global @inline export function statGet(i: i32): i32 {
  return unchecked(scratch[i]);
}

/** copies 12 king-pawn subsystem words from scratch[base..] into kpParts[idx] */
@global export function statKpStore(idx: i32, base: i32): void {
  if (isDefined(SHADOW)) {
    if (shadowMuted()) return;
  }
  const dst = idx * 12;
  for (let i = 0; i < 12; i++) unchecked((kpParts[dst + i] = scratch[base + i]));
}

/** restores 12 king-pawn subsystem words from kpParts[idx] into scratch[base..] */
@global export function statKpLoad(idx: i32, base: i32): void {
  if (isDefined(SHADOW)) {
    if (shadowMuted()) return;
  }
  const src = idx * 12;
  for (let i = 0; i < 12; i++) unchecked((scratch[base + i] = kpParts[src + i]));
}

// ---- the runner's calls, exported by a stats entry ----

/** the count of slots */
export function statSlots(): i32 {
  return SLOTS;
}

/** zeroes every slot and scratch word */
export function statClear(): void {
  for (let i = 0; i < SCRATCH; i++) unchecked((scratch[i] = 0));
  for (let i = 0; i < SLOTS; i++) {
    unchecked((count[i] = 0));
    unchecked((hits[i] = 0));
    unchecked((sum[i] = 0));
    unchecked((least[i] = 0));
    unchecked((most[i] = 0));
  }
}

/** a slot's count */
export function statCount(slot: i32): f64 {
  return count[slot];
}

/** a slot's hits */
export function statHits(slot: i32): f64 {
  return hits[slot];
}

/** a slot's sum */
export function statSum(slot: i32): f64 {
  return sum[slot];
}

/** a slot's least value, 0 when it has none */
export function statLeast(slot: i32): f64 {
  return least[slot];
}

/** a slot's greatest value, 0 when it has none */
export function statMost(slot: i32): f64 {
  return most[slot];
}

/** scratch word `i`, for the runner: a value a hook left, such as the last eval's parts */
export function statScratch(i: i32): i32 {
  return scratch[i];
}

/** the kinds to log: bit k of `hi:lo` asks for kind k */
export function logMask(lo: u32, hi: u32): void {
  mask = (<u64>hi << 32) | <u64>lo;
}

/** empties the log; the first call sizes its buffer at `words`, which a later call cannot change */
export function logReset(words: i32): void {
  if (!buf) {
    cap = <usize>words;
    buf = heap.alloc(cap << 2);
  }
  len = 0;
  dropped = 0;
}

/** the log's address in memory */
export function logPtr(): usize {
  return buf;
}

/** the log's length in words */
export function logLen(): i32 {
  return <i32>len;
}

/** the records the log had no room for since its reset */
export function logDropped(): i32 {
  return dropped;
}
