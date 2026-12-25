/**
 * The king-pawn eval and its table, after Stash 37 kp_eval.c: pawn structure
 * (backward, doubled, isolated, phalanx, defenders), passed and candidate pawns by
 * rank, and each passer's distance to both kings, each form named where it is
 * applied. Its value depends only on the pawns and the kings, so
 * it is cached by a key of both (Stash 37 king_pawn_probe). An entry also keeps the
 * passed-pawn set, which endgame scaling reads. King shelter and pawn storm follow
 * Ethereal 12.75 evaluateKingsPawns, as a value here and a share of the safety sum
 * that pieces.ts reads with the span of each color's pawns.
 *
 * Every score is a packed (middlegame, endgame) pair, White's view.
 * Features: Pawn_Structure, Passed_Pawn, Candidate_Passed_Pawn, King_Pawn_Tropism.
 * Features: Pawn_Hash_Table, King_Safety#Pawn_Shield, King_Safety#Pawn_Storm.
 */
import { FILE_A, KING, PAWN } from "../../core/constants";
import { bb } from "../../core/position";
import { bit } from "../../core/tables";
import { Z_PIECE } from "../../core/zobrist";
import {
  PASSED_ENEMY_KING_AHEAD_EG,
  PASSED_ENEMY_KING_AHEAD_MG,
  PASSED_MULTI_CONN_EG,
  PASSED_MULTI_CONN_MG,
  PASSED_MULTI_SPLIT_EG,
  PASSED_MULTI_SPLIT_MG,
  PASSED_OUR_KING_AHEAD_EG,
  PASSED_OUR_KING_AHEAD_MG,
  PASSED_OUR_KING_EG,
  PASSED_OUR_KING_MG,
  PASSED_OUR_KING_PROMO_EG,
  PASSED_OUR_KING_PROMO_MG,
  PASSED_THEIR_KING_EG,
  PASSED_THEIR_KING_MG,
  PASSED_THEIR_KING_PROMO_EG,
  PASSED_THEIR_KING_PROMO_MG,
  PAWN_BACKWARD_EG,
  PAWN_BACKWARD_MG,
  PAWN_BACKWARD_OPEN_EG,
  PAWN_BACKWARD_OPEN_MG,
  PAWN_BLOCKED_5_EG,
  PAWN_BLOCKED_5_MG,
  PAWN_BLOCKED_6_EG,
  PAWN_BLOCKED_6_MG,
  PAWN_CANDIDATE_EG,
  PAWN_CANDIDATE_MG,
  PAWN_DEFENDER_EG,
  PAWN_DEFENDER_MG,
  PAWN_DOUBLED2_EG,
  PAWN_DOUBLED2_MG,
  PAWN_DOUBLED_EG,
  PAWN_DOUBLED_MG,
  PAWN_ISOLATED_EG,
  PAWN_ISOLATED_MG,
  PAWN_ISOLATED_OPEN_EG,
  PAWN_ISOLATED_OPEN_MG,
  PAWN_PASSED_EG,
  PAWN_PASSED_MG,
  PAWN_PHALANX_EG,
  PAWN_PHALANX_MG,
  SAFETY_SHELTER_EG,
  SAFETY_SHELTER_MG,
  SAFETY_STORM_EG,
  SAFETY_STORM_MG,
  SHELTER_EG,
  SHELTER_MG,
  STORM_EG,
  STORM_MG,
} from "./params";
import {
  KP_FM_EG,
  KP_SHIELD9_MG,
  KP_STORM9_MG,
  PP_OE_EG,
  PP_OE_MG,
  PP_OO_EG,
  PP_OO_MG,
} from "./kp-tables";
import { DIST, FILE_H, RANK_1, pawnAttacks, pawnAttacks2, relRank } from "./geometry";
import { S, egOf, mgOf } from "./score";
import { pawnKey } from "./state";
import { E_SUB_BASE, E_SUB_PASSERS, E_SUB_PAWNS, E_SUB_SHELTER, X_EVAL } from "./stats-slots";

// ---------------------------------------------------------------- masks

/** by color and square: the squares ahead on its file */
export const FORWARD = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 128));

/** pre-packed SWAR (mg, eg) tables filled by initPawns() for the cached search path */
const PAWN_PHALANX_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 8));
const PAWN_DEFENDER_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 8));
const PAWN_PASSED_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 8));
const PAWN_CANDIDATE_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 8));
const PASSED_OUR_KING_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 8));
const PASSED_THEIR_KING_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 8));
const SHELTER_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 128));
const STORM_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 64));
/** 3-bit reversal table for horizontally mirroring 3-file king-shelter and storm windows */
export const REV3: StaticArray<u8> = [0, 4, 2, 6, 1, 5, 3, 7];

/**
 * Pre-packed SWAR (mg, eg) pawn-pair tables expanded at init from kp-tables.ts, mirrored to own king's wing.
 * Stride 64 with row 0 and column 0 zeroed so biased byte offsets (((q + 1) << 2), 4..192) index row = byte << 6
 * directly and unrolled 2-byte loads read 0 on an odd trailing zero byte.
 */
export const PP_OO = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 49 * 64));
export const PP_OE = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 49 * 64));
/** 8-bit bit reversal table for horizontally mirroring pawn file-presence masks */
export const BITREV8 = changetype<StaticArray<u8>>(memory.data(256, 64));

export function initPawns(): void {
  for (let s = 0; s < 64; s++) {
    const f = s & 7;
    const r = s >> 3;
    let w: u64 = 0;
    let b: u64 = 0;
    for (let rr = r + 1; rr < 8; rr++) w |= (<u64>1) << <u64>(rr * 8 + f);
    for (let rr = r - 1; rr >= 0; rr--) b |= (<u64>1) << <u64>(rr * 8 + f);
    FORWARD[s] = w;
    FORWARD[64 + s] = b;
  }
  for (let r = 0; r < 8; r++) {
    PAWN_PHALANX_S[r] = S(PAWN_PHALANX_MG[r], PAWN_PHALANX_EG[r]);
    PAWN_DEFENDER_S[r] = S(PAWN_DEFENDER_MG[r], PAWN_DEFENDER_EG[r]);
    PAWN_PASSED_S[r] = S(PAWN_PASSED_MG[r], PAWN_PASSED_EG[r]);
    PAWN_CANDIDATE_S[r] = S(PAWN_CANDIDATE_MG[r], PAWN_CANDIDATE_EG[r]);
    PASSED_OUR_KING_S[r] = S(PASSED_OUR_KING_MG[r], PASSED_OUR_KING_EG[r]);
    PASSED_THEIR_KING_S[r] = S(PASSED_THEIR_KING_MG[r], PASSED_THEIR_KING_EG[r]);
  }
  for (let i = 0; i < 128; i++) SHELTER_S[i] = S(SHELTER_MG[i], SHELTER_EG[i]);
  for (let i = 0; i < 64; i++) STORM_S[i] = S(STORM_MG[i], STORM_EG[i]);
  for (let a = 0; a < 49; a++) {
    PP_OO[a << 6] = 0;
    PP_OE[a << 6] = 0;
  }
  let tri = 0;
  for (let a = 0; a < 48; a++) {
    const row = (a + 1) << 6;
    PP_OO[row + a + 1] = 0;
    for (let b = a + 1; b < 48; b++) {
      const score = S(<i32>PP_OO_MG[tri], <i32>PP_OO_EG[tri]);
      PP_OO[row + b + 1] = score;
      PP_OO[((b + 1) << 6) + a + 1] = score;
      tri++;
    }
  }
  for (let a = 0; a < 48; a++) {
    const src = a * 48;
    const dst = (a + 1) << 6;
    for (let b = 0; b < 48; b++) {
      PP_OE[dst + b + 1] = S(<i32>PP_OE_MG[src + b], <i32>PP_OE_EG[src + b]);
    }
  }
  for (let x = 0; x < 256; x++) {
    let r = 0;
    for (let i = 0; i < 8; i++) if ((x >> i) & 1) r |= 1 << (7 - i);
    BITREV8[x] = <u8>r;
  }
  clearPawns();
}

// ---------------------------------------------------------------- table

/** entries, a power of two */
const SIZE = 8192;
/** words in an entry, one cache line: key, passers, spans, value, and unpacked i32 safety shares */
const WORDS = 8;
const kpTable = memory.data(sizeof<u64>() * WORDS * SIZE, 64);
const kpScratch = memory.data(sizeof<u64>() * WORDS, 64);
const KP_KEY: usize = 0;
const KP_PASSED_W: usize = 8;
const KP_SPAN_W: usize = 24;
const KP_SPAN_B: usize = 32;
const KP_VALUE: usize = 40;
const KP_SAFETY_MG_W: usize = 44;
const KP_SAFETY_EG_W: usize = 52;

/** per-miss scratch for each color's pawn attacks, shared by sideValue's two calls without stack args */
const kpAtt = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));

/** active 64-byte entry holding the last kingPawn() result, avoiding copy traffic on table hits */
let kpEntry: usize = kpScratch;

/** the passed pawns of color `us`, from the last kingPawn() */
@inline export function passedAt(us: i32): u64 {
  return load<u64>(kpEntry + (<usize>us << 3), KP_PASSED_W);
}

/** the span of color `us`'s pawns, from the last kingPawn() */
@inline export function spanAt(us: i32): u64 {
  return load<u64>(kpEntry + (<usize>us << 3), KP_SPAN_W);
}

/** color `us`'s king's middlegame share of the safety sum, unpacked i32, from the last kingPawn() */
@inline export function safetyMgAt(us: i32): i32 {
  return load<i32>(kpEntry + (<usize>us << 2), KP_SAFETY_MG_W);
}

/** color `us`'s king's endgame share of the safety sum, unpacked i32, from the last kingPawn() */
@inline export function safetyEgAt(us: i32): i32 {
  return load<i32>(kpEntry + (<usize>us << 2), KP_SAFETY_EG_W);
}

export function clearPawns(): void {
  for (let i = 0; i < SIZE; i++) store<u64>(kpTable + (<usize>i << 6), 0);
}

@inline function northFill(b: u64): u64 {
  b |= b << 8;
  b |= b << 16;
  return b | (b << 32);
}

@inline function southFill(b: u64): u64 {
  b |= b >> 8;
  b |= b >> 16;
  return b | (b >> 32);
}

/** squares strictly behind any bit in `b` from color `us`'s view */
@inline function rearFill(b: u64, us: i32): u64 {
  return us == 0 ? southFill(b >> 8) : northFill(b << 8);
}

/**
 * The king-pawn value, White's view, cached in kpTable by the pawn key with both kings
 * (Stash 37 king_pawn_probe, king_pawn_key); 0 marks an empty slot since a real board's key is non-zero.
 * Feature: Pawn_Hash_Table.
 */
@inline export function kingPawn(wk: i32, bk: i32): i32 {
  const key = pawnKey ^ Z_PIECE[(KING << 6) + wk] ^ Z_PIECE[((8 | KING) << 6) + bk];
  const idx = <i32>key & (SIZE - 1);
  const entry = kpTable + (<usize>idx << 6);
  if (load<u64>(entry, KP_KEY) == key) {
    kpEntry = entry;
    if (isDefined(STATS)) statKpLoad(idx, X_EVAL + E_SUB_BASE + E_SUB_PAWNS * 4);
    return load<i32>(entry, KP_VALUE);
  }
  return kingPawnMiss(entry, key, idx, wk, bk);
}

/** computes and stores a king-pawn table miss; sideValueCached stays a 2-caller helper so evalWith stays compact */
function kingPawnMiss(entry: usize, key: u64, idx: i32, wk: i32, bk: i32): i32 {
  kpEntry = entry;
  const att0 = pawnAttacks(bb[PAWN], 0);
  const att1 = pawnAttacks(bb[8 | PAWN], 1);
  kpAtt[0] = att0;
  kpAtt[1] = att1;
  // the squares each side's pawns may one day attack (Stash 37 compute_attack_span). Feature: Attack_Spans.
  store<u64>(entry, northFill(att0), KP_SPAN_W);
  store<u64>(entry, southFill(att1), KP_SPAN_B);
  const v = sideValueCached(0, wk, bk) - sideValueCached(1, bk, wk);
  store<u64>(entry, key, KP_KEY);
  store<i32>(entry, v, KP_VALUE);
  if (isDefined(STATS)) statKpStore(idx, X_EVAL + E_SUB_BASE + E_SUB_PAWNS * 4);
  return v;
}

/** uncached king-pawn eval from params.ts, for evaluateScratch() and the tuner */
export function kingPawnScratch(wk: i32, bk: i32): i32 {
  kpEntry = kpScratch;
  const att0 = pawnAttacks(bb[PAWN], 0);
  const att1 = pawnAttacks(bb[8 | PAWN], 1);
  kpAtt[0] = att0;
  kpAtt[1] = att1;
  store<u64>(kpScratch, northFill(att0), KP_SPAN_W);
  store<u64>(kpScratch, southFill(att1), KP_SPAN_B);
  return sideValueScratch(0, wk, bk) - sideValueScratch(1, bk, wk);
}

// ---------------------------------------------------------------- terms

/** 8-bit mask of files holding at least one pawn in `pawns` */
@inline function fileMaskOf(pawns: u64): i32 {
  let files = pawns | (pawns >> 8);
  files |= files >> 16;
  return <i32>((files | (files >> 32)) & 0xff);
}

/**
 * Endgame king-file pawn-file-mask table (`kp-filemask-full`, EG-only): scores mirrored 8-bit own, enemy, open, and
 * semi-open pawn file masks indexed by mirrored king file (0..3) and cached in kpTable (Stash 37 king_pawn_probe,
 * Caissa 1.2 PSQT.cpp king-wing mirror), generalizing Chess 4.6's per-file pawn descriptors and Stockfish 15's
 * open/semi-open file structure to full 8-file bitmask patterns. Rejected: middlegame file-mask weights (added
 * opening capture noise with negligible opening gain), own+enemy masks only without open/semi-open groups
 * (`kp-filemask`), scalar pawn-island counts (removed in Crafty 10.18 lineage and Stockfish 15), and uncached
 * per-node file scans.
 * Features: Pawn_Structure, Pawn_Hash_Table.
 */
@inline function kpFileMaskValue(oRaw: i32, eRaw: i32, kFlip: i32, kf: i32): i32 {
  const oMask = kFlip != 0 ? <i32>unchecked(BITREV8[oRaw]) : oRaw;
  const eMask = kFlip != 0 ? <i32>unchecked(BITREV8[eRaw]) : eRaw;
  const openM = ~(oMask | eMask) & 0xff;
  const semiM = ~oMask & eMask & 0xff;
  const eg =
    <i32>unchecked(KP_FM_EG[(kf << 8) | oMask]) +
    <i32>unchecked(KP_FM_EG[((4 | kf) << 8) | eMask]) +
    <i32>unchecked(KP_FM_EG[((8 | kf) << 8) | openM]) +
    <i32>unchecked(KP_FM_EG[((12 | kf) << 8) | semiM]);
  return S(0, eg);
}

/** one color's king-pawn terms, its own view; writes its passers and safety share directly into kpEntry */
@inline function sideValue(cached: bool, us: i32, ourKing: i32, theirKing: i32): i32 {
  const them = us ^ 1;
  const ours = bb[(us << 3) | PAWN];
  const theirs = bb[(them << 3) | PAWN];
  const ourAtt = kpAtt[us];
  const theirAtt = kpAtt[them];
  const kFlip = (ourKing & 7) >= 4 ? 7 : 0;
  const kf = (ourKing ^ kFlip) & 7;
  const oFiles = ours ? fileMaskOf(ours) : 0;
  const eFiles = theirs ? fileMaskOf(theirs) : 0;
  const fm = kpFileMaskValue(oFiles, eFiles, kFlip, kf);
  if (!ours) {
    store<u64>(kpEntry + (<usize>us << 3), 0, KP_PASSED_W);
    if (isDefined(STATS)) {
      const pBase = X_EVAL + E_SUB_BASE + E_SUB_PAWNS * 4 + (us << 1);
      statSet(pBase, mgOf(fm));
      statSet(pBase + 1, egOf(fm));
      const kBase = X_EVAL + E_SUB_BASE + E_SUB_PASSERS * 4 + (us << 1);
      statSet(kBase, 0);
      statSet(kBase + 1, 0);
    }
    return (
      fm +
      (cached
        ? shelterCached(us, 0, theirs, 0, theirs & ~ourAtt, ourKing)
        : shelterScratch(us, 0, theirs, 0, theirs & ~ourAtt, ourKing))
    );
  }

  let v = fm;

  // isolated, per pawn, split by open vs closed file (Stockfish 8c3d9d99 WeakUnopposed); flat Weiss 2.0 EvalPawns
  // and file-count Stash 37 evaluate_doubled_isolated not taken. Feature: Isolated_Pawn.
  const adjFiles = (<u64>(((oFiles << 1) & 0xfe) | (oFiles >> 1))) * 0x0101010101010101;
  const isolated = ours & ~adjFiles;

  // doubled, directly stacked (Weiss 2.0 EvalPawns) and spaced by one rank (Weiss 4024a5e PawnDoubled2);
  // Lynx 8940a21e file-indexed table not taken. Feature: Doubled_Pawn.
  v += S(PAWN_DOUBLED_MG, PAWN_DOUBLED_EG) * <i32>popcnt(ours & (ours << 8));
  v += S(PAWN_DOUBLED2_MG, PAWN_DOUBLED2_EG) * <i32>popcnt(ours & (ours << 16));

  // blocked pawns on relative ranks 5 and 6, Stockfish 7225d254 BlockedPawn. Feature: Pawn_Rams_(Bitboards).
  const blocked = ours & (us == 0 ? theirs >> 8 : theirs << 8);
  if (blocked) {
    const r5 = us == 0 ? RANK_1 << 32 : RANK_1 << 24;
    const r6 = us == 0 ? RANK_1 << 40 : RANK_1 << 16;
    v += S(PAWN_BLOCKED_5_MG, PAWN_BLOCKED_5_EG) * <i32>popcnt(blocked & r5);
    v += S(PAWN_BLOCKED_6_MG, PAWN_BLOCKED_6_EG) * <i32>popcnt(blocked & r6);
  }

  // backward, Stash 37 evaluate_backward's stop-square test: a stop square attacked by their pawns and out of our
  // span. Not isolated, and one value each for an open and a closed file (Ethereal 12.75 evaluatePawns
  // PawnBackwards); Stash 37 scores only the open file. Features: Backward_Pawn, Isolated_Pawn.
  const ourSpan = spanAt(us);
  const stops = us == 0 ? ours << 8 : ours >> 8;
  const stuck = stops & theirAtt & ~ourSpan;
  const backward = (us == 0 ? stuck >> 8 : stuck << 8) & ~isolated;
  if (isolated | backward) {
    const closed = rearFill(theirs, us);
    if (isolated) {
      v += S(PAWN_ISOLATED_MG, PAWN_ISOLATED_EG) * <i32>popcnt(isolated & closed);
      v += S(PAWN_ISOLATED_OPEN_MG, PAWN_ISOLATED_OPEN_EG) * <i32>popcnt(isolated & ~closed);
    }
    if (backward) {
      v += S(PAWN_BACKWARD_MG, PAWN_BACKWARD_EG) * <i32>popcnt(backward & closed);
      v += S(PAWN_BACKWARD_OPEN_MG, PAWN_BACKWARD_OPEN_EG) * <i32>popcnt(backward & ~closed);
    }
  }

  // phalanx and defenders, Stash 37 evaluate_connected. Feature: Connected_Pawns.
  let phalanx = ours & ((ours >> 1) & ~FILE_H);
  while (phalanx) {
    const r = relRank(<i32>ctz(phalanx), us);
    v += cached ? PAWN_PHALANX_S[r] : S(PAWN_PHALANX_MG[r], PAWN_PHALANX_EG[r]);
    phalanx &= phalanx - 1;
  }
  let defenders = ours & pawnAttacks(ours, them);
  while (defenders) {
    const r = relRank(<i32>ctz(defenders), us);
    v += cached ? PAWN_DEFENDER_S[r] : S(PAWN_DEFENDER_MG[r], PAWN_DEFENDER_EG[r]);
    defenders &= defenders - 1;
  }

  // king-wing-mirrored own-own and own-enemy pawn pairs, cached in kpTable (Stash 37 king_pawn_probe) with the
  // horizontal king-wing mirror of Caissa 1.2 PSQT.cpp; extending the pawn-hash pair tables of Fizbo 814cfb9
  // pawn.cpp O_PP (same-color pairs) and Nalwald 4cb80e3 pawnRelativePst. Rejected: adjacent-file-only pairs
  // (pawnpair-local), pawn-file-mirrored pairs (pawnpair-all), and a king-king table (kingpair), all of which
  // trailed across every validation slice. Legal positions have at most 8 pawns per side on ranks 2-7, so biased
  // byte offsets (((q + 1) << 2), 4..192) pack into one u64 register per side.
  // Features: Pawn_Structure, Pawn_Hash_Table.
  const xor = (us != 0 ? 56 : 0) ^ ((ourKing & 7) >= 4 ? 7 : 0);
  let ownPack: u64 = 0;
  let b = ours & 0x00ffffffffffff00;
  while (b) {
    ownPack = (ownPack << 8) | <u64>(((<i32>ctz(b) ^ xor) - 7) << 2);
    b &= b - 1;
  }
  if (ownPack) {
    let enePack: u64 = 0;
    b = theirs & 0x00ffffffffffff00;
    while (b) {
      enePack = (enePack << 8) | <u64>(((<i32>ctz(b) ^ xor) - 7) << 2);
      b &= b - 1;
    }
    const ooBase = changetype<usize>(PP_OO);
    const oeBase = changetype<usize>(PP_OE);
    let o = ownPack;
    do {
      const rowOff = (<usize>o & 0xff) << 6;
      o >>= 8;
      if (o) {
        const ooRow = ooBase + rowOff;
        let o2 = o;
        do {
          v += load<i32>(ooRow + (<usize>o2 & 0xff)) + load<i32>(ooRow + (<usize>(o2 >> 8) & 0xff));
          o2 >>= 16;
        } while (o2);
      }
      if (enePack) {
        const oeRow = oeBase + rowOff;
        let e = enePack;
        do {
          v += load<i32>(oeRow + (<usize>e & 0xff)) + load<i32>(oeRow + (<usize>(e >> 8) & 0xff));
          e >>= 16;
        } while (e);
      }
    } while (o);
  }

  // passed pawns: most-advanced pawn on its file only (Stockfish f2430bf0, Fruit 2.1 pawn_comp_info; Weiss 2.0
  // EvalPawns rear twin not taken), each passer's stop-square king distance capped at 5, rank-scaled promotion-square
  // king distance, file-specific king-on-ahead, and multi-passer terms (Stockfish 15 evaluate.cpp passed, Ethereal
  // 12.75 evaluatePassed, Weiss 2.0 EvalPassedPawns; Stash 37 evaluate_passed_pos 2-D table and rank-only king-ahead
  // checks not taken). A candidate has its own table (Ethereal 12.75 evaluatePawns PawnCandidatePasser) and is not in
  // the passed set (Stash 37 evaluate_passed, vendor/cpw/pages/Candidate_Passed_Pawn.wiki).
  // Features: Passed_Pawn, Candidate_Passed_Pawn, King_Pawn_Tropism.
  const theirSpan = spanAt(them);
  const front = ours & ~rearFill(ours | theirs, us);
  const passed = front & ~theirSpan;
  store<u64>(kpEntry + (<usize>us << 3), passed, KP_PASSED_W);
  let pk = 0;
  if (passed) {
    const ourDist = ourKing << 6;
    const theirDist = theirKing << 6;
    const ourKingBit = bit(ourKing);
    const theirKingBit = bit(theirKing);
    b = passed;
    do {
      const s = <i32>ctz(b);
      const r = relRank(s, us);
      const rw = r - 1;
      const stopSq = us == 0 ? s + 8 : s - 8;
      const ourD = min(<i32>DIST[ourDist | stopSq], 5);
      const theirD = min(<i32>DIST[theirDist | stopSq], 5);
      let pv =
        (cached ? PAWN_PASSED_S[r] : S(PAWN_PASSED_MG[r], PAWN_PASSED_EG[r])) +
        (cached ? PASSED_OUR_KING_S[r] : S(PASSED_OUR_KING_MG[r], PASSED_OUR_KING_EG[r])) * ourD +
        (cached ? PASSED_THEIR_KING_S[r] : S(PASSED_THEIR_KING_MG[r], PASSED_THEIR_KING_EG[r])) * theirD;
      if (rw) {
        const promoSq = us == 0 ? 56 + (s & 7) : s & 7;
        const ahead = FORWARD[(us << 6) + s];
        pv +=
          S(PASSED_OUR_KING_PROMO_MG, PASSED_OUR_KING_PROMO_EG) * (<i32>DIST[ourDist | promoSq] * rw) +
          S(PASSED_THEIR_KING_PROMO_MG, PASSED_THEIR_KING_PROMO_EG) * (<i32>DIST[theirDist | promoSq] * rw);
        if (ourKingBit & ahead) pv += S(PASSED_OUR_KING_AHEAD_MG, PASSED_OUR_KING_AHEAD_EG) * rw;
        if (theirKingBit & ahead) pv += S(PASSED_ENEMY_KING_AHEAD_MG, PASSED_ENEMY_KING_AHEAD_EG) * rw;
      }
      v += pv;
      if (isDefined(STATS)) pk += pv;
      b &= b - 1;
    } while (b);
    if (passed & (passed - 1)) {
      const pFiles = fileMaskOf(passed);
      const mv =
        pFiles & (pFiles << 1)
          ? S(PASSED_MULTI_CONN_MG, PASSED_MULTI_CONN_EG)
          : S(PASSED_MULTI_SPLIT_MG, PASSED_MULTI_SPLIT_EG);
      v += mv;
      if (isDefined(STATS)) pk += mv;
    }
  }
  const semi = front & theirSpan;
  if (semi) {
    const bad = (theirAtt & ~ourAtt) | (pawnAttacks2(theirs, them) & ~pawnAttacks2(ours, us));
    let cand = semi & ~rearFill(bad, us);
    while (cand) {
      const r = relRank(<i32>ctz(cand), us);
      v += cached ? PAWN_CANDIDATE_S[r] : S(PAWN_CANDIDATE_MG[r], PAWN_CANDIDATE_EG[r]);
      cand &= cand - 1;
    }
  }

  if (isDefined(STATS)) {
    const pw = v - pk;
    const pBase = X_EVAL + E_SUB_BASE + E_SUB_PAWNS * 4 + (us << 1);
    statSet(pBase, mgOf(pw));
    statSet(pBase + 1, egOf(pw));
    const kBase = X_EVAL + E_SUB_BASE + E_SUB_PASSERS * 4 + (us << 1);
    statSet(kBase, mgOf(pk));
    statSet(kBase + 1, egOf(pk));
  }

  // exclude pawns attacked by enemy pawns from shield and storm (Stockfish 7f2c8a2b evaluate_shelter, Lynx 21a3016e)
  // Features: King_Safety#Pawn_Shield, King_Safety#Pawn_Storm.
  return (
    v +
    (cached
      ? shelterCached(us, ours, theirs, ours & ~theirAtt, theirs & ~ourAtt, ourKing)
      : shelterScratch(us, ours, theirs, ours & ~theirAtt, theirs & ~ourAtt, ourKing))
  );
}

function sideValueCached(us: i32, ourKing: i32, theirKing: i32): i32 {
  return sideValue(true, us, ourKing, theirKing);
}

function sideValueScratch(us: i32, ourKing: i32, theirKing: i32): i32 {
  return sideValue(false, us, ourKing, theirKing);
}

/**
 * 3x3 multi-file king-pawn shield and storm middlegame bitmask tables cached in kpTable (Stash 37 king_pawn_probe,
 * Caissa 1.2 PSQT.cpp king-wing mirror, Ethereal 12.75 evaluateKingsPawns; vendor/cpw/pages/King_Safety.wiki,
 * vendor/cpw/pages/Pawn_Hash_Table.wiki). For kings on relative ranks 1-3 (`kr <= 2`), extracts the 9-bit own-pawn
 * shield window (`kr+1..kr+3`) and enemy-pawn storm window (`kr+2..kr+4`) across three king-wing-mirrored files,
 * split into wing (`a/b`, mirrored `g/h`) vs center (`c/d`, mirrored `e/f`) buckets (`2 x 512` MG each).
 * Rejected: 1-D per-file shelter/storm arrays alone (miss cross-file fianchetto/hook interactions), dual MG+EG
 * 9-bit tables (sparse endgame overfit and double static size), excluding pawn-attacked pawns (erases lever
 * contact pawns), and 4-king-file buckets (sparse center patterns).
 * Features: King_Safety#Pawn_Shield, King_Safety#Pawn_Storm, Pawn_Hash_Table.
 */
@inline function kpShelterMask(us: i32, ours: u64, theirs: u64, ourKing: i32): i32 {
  const relK = us == 0 ? ourKing : ourKing ^ 56;
  if (relK >> 3 > 2) return 0;
  const kFlip = (relK & 7) >= 4 ? 7 : 0;
  const kf = (relK ^ kFlip) & 7;
  const f0 = kf == 0 ? 0 : kf - 1;
  const flankOff = kf <= 1 ? 0 : 512;
  const rawStart = kFlip == 0 ? f0 : 5 - f0;
  const step = us == 0 ? 8 : -8;
  const rowBase = (ourKing >> 3) * 8 + rawStart;
  let s0 = <i32>((ours >> <u64>(rowBase + step)) & 7);
  let s1 = <i32>((ours >> <u64>(rowBase + step * 2)) & 7);
  let s2 = <i32>((ours >> <u64>(rowBase + step * 3)) & 7);
  let t0 = <i32>((theirs >> <u64>(rowBase + step * 2)) & 7);
  let t1 = <i32>((theirs >> <u64>(rowBase + step * 3)) & 7);
  let t2 = <i32>((theirs >> <u64>(rowBase + step * 4)) & 7);
  if (kFlip != 0) {
    s0 = <i32>unchecked(REV3[s0]);
    s1 = <i32>unchecked(REV3[s1]);
    s2 = <i32>unchecked(REV3[s2]);
    t0 = <i32>unchecked(REV3[t0]);
    t1 = <i32>unchecked(REV3[t1]);
    t2 = <i32>unchecked(REV3[t2]);
  }
  const shIdx = flankOff | (s2 << 6) | (s1 << 3) | s0;
  const stIdx = flankOff | (t2 << 6) | (t1 << 3) | t0;
  return S(<i32>unchecked(KP_SHIELD9_MG[shIdx]) + <i32>unchecked(KP_STORM9_MG[stIdx]), 0);
}

/**
 * The pawn shield and storm around a color's king, its own view, on the king's file
 * and its neighbors, Ethereal 12.75 evaluateKingsPawns; records its share of the
 * safety sum directly in kpEntry. A distance counts ranks from the king, 7 for no pawn.
 * A file is blocked when an enemy pawn stands directly ahead of an own pawn. Ethereal's
 * test, ourDist != 7 && ourDist == theirDist - 1, also holds for an own pawn six ranks
 * ahead on a file with no enemy pawn, the form not taken.
 * Features: King_Safety#Pawn_Shield, King_Safety#Pawn_Storm.
 */
@inline function shelter(
  cached: bool,
  us: i32,
  rawOurs: u64,
  rawTheirs: u64,
  ours: u64,
  theirs: u64,
  king: i32,
): i32 {
  const kingFile = king & 7;
  const kingRank = king >> 3;
  const ahead: u64 = us == 0 ? <u64>-1 << <u64>(kingRank * 8) : <u64>-1 >> <u64>((7 - kingRank) * 8);
  let v = kpShelterMask(us, rawOurs, rawTheirs, king);
  let safetyMg = 0;
  let safetyEg = 0;
  for (let f = max(kingFile - 1, 0), last = min(kingFile + 1, 7); f <= last; f++) {
    const file = (FILE_A << <u64>f) & ahead;
    const ownDist = rankDistance(ours & file, us, kingRank);
    const theirDist = rankDistance(theirs & file, us, kingRank);
    const onKing = f == kingFile ? 1 : 0;
    const sh = (onKing << 6) | (f << 3) | ownDist;
    v += cached ? SHELTER_S[sh] : S(SHELTER_MG[sh], SHELTER_EG[sh]);
    const sa = (onKing << 3) | ownDist;
    safetyMg += SAFETY_SHELTER_MG[sa];
    safetyEg += SAFETY_SHELTER_EG[sa];
    const blocked = theirDist != 7 && ownDist == theirDist - 1 ? 1 : 0;
    const st = (blocked << 5) | (min(f, 7 - f) << 3) | theirDist;
    v += cached ? STORM_S[st] : S(STORM_MG[st], STORM_EG[st]);
    const ss = (blocked << 3) | theirDist;
    safetyMg += SAFETY_STORM_MG[ss];
    safetyEg += SAFETY_STORM_EG[ss];
  }
  store<i32>(kpEntry + (<usize>us << 2), safetyMg, KP_SAFETY_MG_W);
  store<i32>(kpEntry + (<usize>us << 2), safetyEg, KP_SAFETY_EG_W);
  if (isDefined(STATS)) {
    const base = X_EVAL + E_SUB_BASE + E_SUB_SHELTER * 4 + (us << 1);
    statSet(base, mgOf(v));
    statSet(base + 1, egOf(v));
  }
  return v;
}

function shelterCached(us: i32, rawOurs: u64, rawTheirs: u64, ours: u64, theirs: u64, king: i32): i32 {
  return shelter(true, us, rawOurs, rawTheirs, ours, theirs, king);
}

function shelterScratch(us: i32, rawOurs: u64, rawTheirs: u64, ours: u64, theirs: u64, king: i32): i32 {
  return shelter(false, us, rawOurs, rawTheirs, ours, theirs, king);
}

/** ranks from the king to the nearest of these pawns, seen from color `us`; 7 if none */
@inline function rankDistance(pawns: u64, us: i32, kingRank: i32): i32 {
  if (!pawns) return 7;
  return us == 0 ? (<i32>ctz(pawns) >> 3) - kingRank : kingRank - ((63 - <i32>clz(pawns)) >> 3);
}
