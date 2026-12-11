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
import { Z_PIECE } from "../../core/zobrist";
import {
  PASSED_OUR_KING_EG,
  PASSED_OUR_KING_MG,
  PASSED_THEIR_KING_EG,
  PASSED_THEIR_KING_MG,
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
import { PP_OE_EG, PP_OE_MG, PP_OO_EG, PP_OO_MG } from "./kp-tables";
import { FILE_H, RANK_1, distance, pawnAttacks, pawnAttacks2, relRank } from "./geometry";
import { S, egOf, mgOf } from "./score";
import { pawnKey } from "./state";
import { E_SUB_BASE, E_SUB_PASSERS, E_SUB_PAWNS, E_SUB_SHELTER, E_TMP_KP_PASS, X_EVAL } from "./stats-slots";

// ---------------------------------------------------------------- masks

/** by color and square: the squares ahead on its file */
export const FORWARD = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 128));
/** by color and square: the squares ahead on the neighboring files, which its pawn may one day attack */
const SPAN = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 128));

/** pre-packed SWAR (mg, eg) pawn-pair tables expanded at init from kp-tables.ts, mirrored to own king's wing */
const PP_OO = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2304));
const PP_OE = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2304));
/** preallocated scratch buffers for mirrored pawn indices (0..47) inside sideValue */
const PP_OWN = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
const PP_ENE = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));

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
    const side = (f > 0 ? FILE_A << <u64>(f - 1) : 0) | (f < 7 ? FILE_A << <u64>(f + 1) : 0);
    let wAhead: u64 = 0;
    let bAhead: u64 = 0;
    for (let rr = r + 1; rr < 8; rr++) wAhead |= (<u64>0xff) << <u64>(rr * 8);
    for (let rr = r - 1; rr >= 0; rr--) bAhead |= (<u64>0xff) << <u64>(rr * 8);
    SPAN[s] = side & wAhead;
    SPAN[64 + s] = side & bAhead;
  }
  let tri = 0;
  for (let a = 0; a < 48; a++) {
    PP_OO[a * 48 + a] = 0;
    for (let b = a + 1; b < 48; b++) {
      const score = S(<i32>PP_OO_MG[tri], <i32>PP_OO_EG[tri]);
      PP_OO[a * 48 + b] = score;
      PP_OO[b * 48 + a] = score;
      tri++;
    }
  }
  for (let i = 0; i < 2304; i++) PP_OE[i] = S(<i32>PP_OE_MG[i], <i32>PP_OE_EG[i]);
  clearPawns();
}

// ---------------------------------------------------------------- table

/** entries, a power of two */
const SIZE = 8192;
/** words in an entry, one cache line: the key; the value and both safety shares; the passed sets; the spans */
const WORDS = 8;
const kpTable = memory.data(sizeof<u64>() * WORDS * SIZE, 64);
const KP_KEY: usize = 0;
const KP_VALUE: usize = 8;
const KP_SAFETY_W: usize = 12;
const KP_SAFETY_B: usize = 16;
const KP_PASSED_W: usize = 24;
const KP_PASSED_B: usize = 32;
const KP_SPAN_W: usize = 40;
const KP_SPAN_B: usize = 48;

/** the passed pawns of each color, from the last kingPawn() */
export const passedOf = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
/** the span of each color's pawns, from the last kingPawn() */
export const spanOf = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
/** each color's king's share of the safety sum, packed, from the last kingPawn() */
export const safetyOf = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2));

export function clearPawns(): void {
  for (let i = 0; i < SIZE; i++) store<u64>(kpTable + (<usize>i << 6), 0);
}

/**
 * The king-pawn value, White's view, and the passed sets in passedOf. `cached`
 * probes and fills the table; the tuner and `evaluateScratch` pass false, since a tuning
 * build changes the constants under a filled table, and the eval gate checks the cached path against it.
 */
export function kingPawn(cached: bool, wk: i32, bk: i32): i32 {
  // the pawn key with both kings, Stash 37 king_pawn_key; never 0 for a real board, so 0 marks an empty slot
  // Feature: Pawn_Hash_Table.
  const key = pawnKey ^ Z_PIECE[(KING << 6) + wk] ^ Z_PIECE[((8 | KING) << 6) + bk];
  const entry = kpTable + (<usize>(key & <u64>(SIZE - 1)) << 6);
  if (cached && load<u64>(entry, KP_KEY) == key) {
    safetyOf[0] = load<i32>(entry, KP_SAFETY_W);
    safetyOf[1] = load<i32>(entry, KP_SAFETY_B);
    passedOf[0] = load<u64>(entry, KP_PASSED_W);
    passedOf[1] = load<u64>(entry, KP_PASSED_B);
    spanOf[0] = load<u64>(entry, KP_SPAN_W);
    spanOf[1] = load<u64>(entry, KP_SPAN_B);
    if (isDefined(STATS)) statKpLoad(<i32>(key & <u64>(SIZE - 1)), X_EVAL + E_SUB_BASE + E_SUB_PAWNS * 4);
    return load<i32>(entry, KP_VALUE);
  }
  const wp = bb[PAWN];
  const bp = bb[8 | PAWN];
  const att0 = pawnAttacks(wp, 0);
  const att1 = pawnAttacks(bp, 1);
  const att20 = pawnAttacks2(wp, 0);
  const att21 = pawnAttacks2(bp, 1);
  passedOf[0] = 0;
  passedOf[1] = 0;
  const v =
    sideValue(0, wp, bp, att0, att1, att20, att21, wk, bk) - sideValue(1, bp, wp, att1, att0, att21, att20, bk, wk);
  if (cached) {
    store<u64>(entry, key, KP_KEY);
    store<i32>(entry, v, KP_VALUE);
    store<i32>(entry, safetyOf[0], KP_SAFETY_W);
    store<i32>(entry, safetyOf[1], KP_SAFETY_B);
    store<u64>(entry, passedOf[0], KP_PASSED_W);
    store<u64>(entry, passedOf[1], KP_PASSED_B);
    store<u64>(entry, spanOf[0], KP_SPAN_W);
    store<u64>(entry, spanOf[1], KP_SPAN_B);
    if (isDefined(STATS)) statKpStore(<i32>(key & <u64>(SIZE - 1)), X_EVAL + E_SUB_BASE + E_SUB_PAWNS * 4);
  }
  return v;
}

// ---------------------------------------------------------------- terms

/** one color's king-pawn terms, its own view; it records its passers in passedOf */
function sideValue(
  us: i32,
  ours: u64,
  theirs: u64,
  ourAtt: u64,
  theirAtt: u64,
  ourAtt2: u64,
  theirAtt2: u64,
  ourKing: i32,
  theirKing: i32,
): i32 {
  const them = us ^ 1;
  let v = 0;

  // the squares our pawns may one day attack (Stash 37 compute_attack_span). Feature: Attack_Spans.
  let span: u64 = 0;
  let b = ours;
  while (b) {
    span |= SPAN[(us << 6) + <i32>ctz(b)];
    b &= b - 1;
  }

  spanOf[us] = span;

  // isolated, per pawn, split by open vs closed file (Stockfish 8c3d9d99 WeakUnopposed); flat Weiss 2.0 EvalPawns
  // and file-count Stash 37 evaluate_doubled_isolated not taken. Feature: Isolated_Pawn.
  let isolated: u64 = 0;
  for (let f = 0; f < 8; f++) {
    const file = FILE_A << <u64>f;
    const neighbors = ((file >> 1) & ~FILE_H) | ((file << 1) & ~FILE_A);
    if (!(neighbors & ours)) isolated |= ours & file;
  }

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
  const stops = us == 0 ? ours << 8 : ours >> 8;
  const stuck = stops & theirAtt & ~span;
  const backward = (us == 0 ? stuck >> 8 : stuck << 8) & ~isolated;
  if (isolated | backward) {
    let closed: u64 = 0;
    b = theirs;
    while (b) {
      closed |= FORWARD[(them << 6) + <i32>ctz(b)];
      b &= b - 1;
    }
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
    v += S(PAWN_PHALANX_MG[r], PAWN_PHALANX_EG[r]);
    phalanx &= phalanx - 1;
  }
  let defenders = ours & pawnAttacks(ours, them);
  while (defenders) {
    const r = relRank(<i32>ctz(defenders), us);
    v += S(PAWN_DEFENDER_MG[r], PAWN_DEFENDER_EG[r]);
    defenders &= defenders - 1;
  }

  // king-wing-mirrored own-own and own-enemy pawn pairs, cached in kpTable (Stash 37 king_pawn_probe) with the
  // horizontal king-wing mirror of Caissa 1.2 PSQT.cpp; extending the pawn-hash pair tables of Fizbo 814cfb9
  // pawn.cpp O_PP (same-color pairs) and Nalwald 4cb80e3 pawnRelativePst. Rejected: adjacent-file-only pairs
  // (pawnpair-local), pawn-file-mirrored pairs (pawnpair-all), and a king-king table (kingpair), all of which
  // trailed across every validation slice. Features: Pawn_Structure, Pawn_Hash_Table.
  const xor = (us != 0 ? 56 : 0) ^ ((ourKing & 7) >= 4 ? 7 : 0);
  let nOwn = 0;
  b = ours;
  while (b) {
    const q = (<i32>ctz(b) ^ xor) - 8;
    b &= b - 1;
    if (<u32>q < 48 && nOwn < 16) unchecked((PP_OWN[nOwn++] = q));
  }
  if (nOwn > 0) {
    let nEne = 0;
    b = theirs;
    while (b) {
      const q = (<i32>ctz(b) ^ xor) - 8;
      b &= b - 1;
      if (<u32>q < 48 && nEne < 16) unchecked((PP_ENE[nEne++] = q));
    }
    for (let i = 0; i < nOwn; i++) {
      const row = unchecked(PP_OWN[i]) * 48;
      for (let j = i + 1; j < nOwn; j++) {
        v += unchecked(PP_OO[row + unchecked(PP_OWN[j])]);
      }
      for (let j = 0; j < nEne; j++) {
        v += unchecked(PP_OE[row + unchecked(PP_ENE[j])]);
      }
    }
  }

  // passed pawns: most-advanced pawn on its file only (Stockfish f2430bf0, Fruit 2.1 pawn_comp_info; Weiss 2.0
  // EvalPawns rear twin not taken). A candidate has its own table (Ethereal 12.75 evaluatePawns PawnCandidatePasser)
  // and is not in the passed set (Stash 37 evaluate_passed, vendor/cpw/pages/Candidate_Passed_Pawn.wiki).
  // Features: Passed_Pawn, Candidate_Passed_Pawn.
  let passed: u64 = 0;
  if (isDefined(STATS)) statSet(X_EVAL + E_TMP_KP_PASS, 0);
  b = ours;
  while (b) {
    const s = <i32>ctz(b);
    const path = FORWARD[(us << 6) + s];
    if (!(path & (ours | theirs))) {
      const r = relRank(s, us);
      if (!(SPAN[(us << 6) + s] & theirs)) {
        v += S(PAWN_PASSED_MG[r], PAWN_PASSED_EG[r]);
        if (isDefined(STATS)) {
          statSet(X_EVAL + E_TMP_KP_PASS, statGet(X_EVAL + E_TMP_KP_PASS) + S(PAWN_PASSED_MG[r], PAWN_PASSED_EG[r]));
        }
        passed |= (<u64>1) << <u64>s;
      } else if (!(path & theirAtt & ~ourAtt) && !(path & theirAtt2 & ~ourAtt2)) {
        v += S(PAWN_CANDIDATE_MG[r], PAWN_CANDIDATE_EG[r]);
      }
    }
    b &= b - 1;
  }
  passedOf[us] = passed;

  // each passer, by both kings' distance to it, linear per rank, Ethereal 12.75 evaluatePassed; Stash 37
  // evaluate_passed_pos PassedOurKingDistance is a 2-D table, which adds cells that only sparse data fills
  // Features: Passed_Pawn, King_Pawn_Tropism.
  b = passed;
  while (b) {
    const s = <i32>ctz(b);
    const r = relRank(s, us);
    v += S(PASSED_OUR_KING_MG[r], PASSED_OUR_KING_EG[r]) * distance(ourKing, s);
    v += S(PASSED_THEIR_KING_MG[r], PASSED_THEIR_KING_EG[r]) * distance(theirKing, s);
    if (isDefined(STATS)) {
      statSet(
        X_EVAL + E_TMP_KP_PASS,
        statGet(X_EVAL + E_TMP_KP_PASS) +
          S(PASSED_OUR_KING_MG[r], PASSED_OUR_KING_EG[r]) * distance(ourKing, s) +
          S(PASSED_THEIR_KING_MG[r], PASSED_THEIR_KING_EG[r]) * distance(theirKing, s),
      );
    }
    b &= b - 1;
  }

  if (isDefined(STATS)) {
    const pk = statGet(X_EVAL + E_TMP_KP_PASS);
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
  return v + shelter(us, ours & ~theirAtt, theirs & ~ourAtt, ourKing);
}

/**
 * The pawn shield and storm around a color's king, its own view, on the king's file
 * and its neighbors, Ethereal 12.75 evaluateKingsPawns; records its share of the
 * safety sum in safetyOf. A distance counts ranks from the king, 7 for no pawn.
 * A file is blocked when an enemy pawn stands directly ahead of an own pawn. Ethereal's
 * test, ourDist != 7 && ourDist == theirDist - 1, also holds for an own pawn six ranks
 * ahead on a file with no enemy pawn, the form not taken.
 * Features: King_Safety#Pawn_Shield, King_Safety#Pawn_Storm.
 */
function shelter(us: i32, ours: u64, theirs: u64, king: i32): i32 {
  const kingFile = king & 7;
  const kingRank = king >> 3;
  const ahead: u64 = us == 0 ? <u64>-1 << <u64>(kingRank * 8) : <u64>-1 >> <u64>((7 - kingRank) * 8);
  let v = 0;
  let safety = 0;
  for (let f = max(kingFile - 1, 0), last = min(kingFile + 1, 7); f <= last; f++) {
    const file = (FILE_A << <u64>f) & ahead;
    const ownDist = rankDistance(ours & file, us, kingRank);
    const theirDist = rankDistance(theirs & file, us, kingRank);
    const onKing = f == kingFile ? 1 : 0;
    const sh = (onKing << 6) | (f << 3) | ownDist;
    v += S(SHELTER_MG[sh], SHELTER_EG[sh]);
    const sa = (onKing << 3) | ownDist;
    safety += S(SAFETY_SHELTER_MG[sa], SAFETY_SHELTER_EG[sa]);
    const blocked = theirDist != 7 && ownDist == theirDist - 1 ? 1 : 0;
    const st = (blocked << 5) | (min(f, 7 - f) << 3) | theirDist;
    v += S(STORM_MG[st], STORM_EG[st]);
    const ss = (blocked << 3) | theirDist;
    safety += S(SAFETY_STORM_MG[ss], SAFETY_STORM_EG[ss]);
  }
  safetyOf[us] = safety;
  if (isDefined(STATS)) {
    const base = X_EVAL + E_SUB_BASE + E_SUB_SHELTER * 4 + (us << 1);
    statSet(base, mgOf(v));
    statSet(base + 1, egOf(v));
  }
  return v;
}

/** ranks from the king to the nearest of these pawns, seen from color `us`; 7 if none */
@inline function rankDistance(pawns: u64, us: i32, kingRank: i32): i32 {
  if (!pawns) return 7;
  return us == 0 ? (<i32>ctz(pawns) >> 3) - kingRank : kingRank - ((63 - <i32>clz(pawns)) >> 3);
}
