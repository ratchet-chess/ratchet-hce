/**
 * The eval terms that read attack maps: mobility, the knight, bishop and rook
 * terms, king safety, passed-pawn advance and threats. pieceTerms() builds the
 * maps in its piece loop, CPW "Attack and Defend Maps" on the fly.
 *
 * Every score is a packed (middlegame, endgame) pair, White's view. kingPawn() runs
 * first: this file reads its passedOf, spanOf and safetyOf.
 *
 * The hot per-color functions are inlined at pieceTerms()'s two calls so the constant
 * color folds its branches and turns its table reads into constant addresses. Cold
 * paths (kingSafetyAttack, passersCached/passersScratch) stay out-of-line so
 * pieceTerms() stays compact. initPieces() pre-packs the table pairs for pieceTerms();
 * pieceTermsScratch() reads params.ts directly for evaluateScratch() and the tuner.
 */
import { BISHOP, FILE_A, KING, KNIGHT, PAWN, QUEEN, ROOK } from "../../core/constants";
import { bb, side } from "../../core/position";
import { BETWEEN, KING_ATT, KNIGHT_ATT, bishopAttacks, bit, rookAttacks } from "../../core/tables";
import { DARK, DIST, FILE_H, RANK_1, pawnAttacks, relRank } from "./geometry";
import {
  BEHIND_BISHOP_EG,
  BEHIND_BISHOP_MG,
  BEHIND_KNIGHT_EG,
  BEHIND_KNIGHT_MG,
  BISHOP_BAD_PAWNS_EG,
  BISHOP_BAD_PAWNS_MG,
  BISHOP_LONG_EG,
  BISHOP_LONG_MG,
  BISHOP_PAIR_EG,
  BISHOP_PAIR_MG,
  BISHOP_PAWNS_EG,
  BISHOP_PAWNS_MG,
  BISHOP_RAMMED_EG,
  BISHOP_RAMMED_MG,
  BISHOP_XRAY_PAWNS_EG,
  BISHOP_XRAY_PAWNS_MG,
  FLANK_ATTACK_EG,
  FLANK_ATTACK_MG,
  MOB_BISHOP_EG,
  MOB_BISHOP_MG,
  MOB_KNIGHT_EG,
  MOB_KNIGHT_MG,
  MOB_QUEEN_EG,
  MOB_QUEEN_MG,
  MOB_ROOK_EG,
  MOB_ROOK_MG,
  OUTPOST_BISHOP_EG,
  OUTPOST_BISHOP_MG,
  OUTPOST_KNIGHT_EG,
  OUTPOST_KNIGHT_MG,
  PASSED_ADVANCE_EG,
  PASSED_ADVANCE_MG,
  PASSED_AHEAD_ENEMY_EG,
  PASSED_AHEAD_ENEMY_MG,
  PASSED_DEFENDED_STOP_ATT_EG,
  PASSED_DEFENDED_STOP_ATT_MG,
  PASSED_DEFENDED_STOP_SAFE_EG,
  PASSED_DEFENDED_STOP_SAFE_MG,
  PASSED_ENEMY_ROOK_BEHIND_EG,
  PASSED_ENEMY_ROOK_BEHIND_MG,
  PASSED_OWN_BLOCKED_EG,
  PASSED_OWN_BLOCKED_MG,
  PASSED_ROOK_BEHIND_EG,
  PASSED_ROOK_BEHIND_MG,
  PASSED_SAFE_PATH_EG,
  PASSED_SAFE_PATH_MG,
  PASSED_SQUARE_EG,
  PIECE_ENE_PAWN_EG,
  PIECE_ENE_PAWN_MG,
  PIECE_OWN_PAWN_EG,
  PIECE_OWN_PAWN_MG,
  ROOK_FILE_EG,
  ROOK_FILE_MG,
  ROOK_QUEEN_FILE_EG,
  ROOK_QUEEN_FILE_MG,
  SAFETY_ATTACK_EG,
  SAFETY_ATTACK_MG,
  SAFETY_BISHOP_EG,
  SAFETY_BISHOP_MG,
  SAFETY_CHECK_BISHOP_EG,
  SAFETY_CHECK_BISHOP_MG,
  SAFETY_CHECK_KNIGHT_EG,
  SAFETY_CHECK_KNIGHT_MG,
  SAFETY_CHECK_QUEEN_EG,
  SAFETY_CHECK_QUEEN_MG,
  SAFETY_CHECK_ROOK_EG,
  SAFETY_CHECK_ROOK_MG,
  SAFETY_FLANK_ATTACK2_EG,
  SAFETY_FLANK_ATTACK2_MG,
  SAFETY_FLANK_ATTACK_EG,
  SAFETY_FLANK_ATTACK_MG,
  SAFETY_FLANK_DEFENSE2_EG,
  SAFETY_FLANK_DEFENSE2_MG,
  SAFETY_FLANK_DEFENSE_EG,
  SAFETY_FLANK_DEFENSE_MG,
  SAFETY_KNIGHT_EG,
  SAFETY_KNIGHT_MG,
  SAFETY_NO_QUEEN_EG,
  SAFETY_NO_QUEEN_MG,
  SAFETY_OFFSET_EG,
  SAFETY_OFFSET_MG,
  SAFETY_QUEEN_EG,
  SAFETY_QUEEN_MG,
  SAFETY_ROOK_EG,
  SAFETY_ROOK_MG,
  SAFETY_UNSAFE_EG,
  SAFETY_UNSAFE_MG,
  SAFETY_WEAK_EG,
  SAFETY_WEAK_MG,
  THREAT_MINOR_BY_KING_EG,
  THREAT_MINOR_BY_KING_MG,
  THREAT_MINOR_BY_MAJOR_EG,
  THREAT_MINOR_BY_MAJOR_MG,
  THREAT_MINOR_BY_MINOR_EG,
  THREAT_MINOR_BY_MINOR_MG,
  THREAT_MINOR_BY_PAWN_EG,
  THREAT_MINOR_BY_PAWN_MG,
  THREAT_OVERLOADED_EG,
  THREAT_OVERLOADED_MG,
  THREAT_PUSH_EG,
  THREAT_PUSH_MG,
  THREAT_QUEEN_EG,
  THREAT_QUEEN_MG,
  THREAT_ROOK_BY_KING_EG,
  THREAT_ROOK_BY_KING_MG,
  THREAT_ROOK_BY_LESSER_EG,
  THREAT_ROOK_BY_LESSER_MG,
  THREAT_WEAK_PAWN_EG,
  THREAT_WEAK_PAWN_MG,
} from "./params";
import { FORWARD, passedAt, safetyEgAt, safetyMgAt, spanAt } from "./pawns";
import { S, egOf, mgOf } from "./score";
import {
  E_SUB_BASE,
  E_SUB_KING_SAFETY,
  E_SUB_MOBILITY,
  E_SUB_PASSERS,
  E_SUB_PIECES,
  E_SUB_SPACE,
  E_SUB_THREATS,
  E_TMP_B_MOB,
  E_TMP_B_PIECES,
  E_TMP_W_MOB,
  E_TMP_W_PIECES,
  X_EVAL,
} from "./stats-slots";

// ---------------------------------------------------------------- masks

const CENTER: u64 = 0x0000001818000000;
const CENTRAL_FILES: u64 = (FILE_A << 2) | (FILE_A << 3) | (FILE_A << 4) | (FILE_A << 5);
const LONG_DIAGONALS: u64 = 0x8142241818244281;
/** by square: empty-board bishop and rook rays, for x-ray counts and ray guards without slider lookups */
export const BISHOP_RAYS = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));
export const ROOK_RAYS = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));
/** for each square on LONG_DIAGONALS & ~CENTER: squares strictly between it and the farther center square */
export const LONG_DIAG_CLEAR = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));

/** pre-packed (mg, eg) tables filled by initPieces() for the cached search path */
const PIECE_OWN_PAWN_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 4));
const PIECE_ENE_PAWN_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 4));
const MOB_KNIGHT_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 9));
const MOB_BISHOP_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 14));
const MOB_ROOK_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 15));
const MOB_QUEEN_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 28));
const OUTPOST_KNIGHT_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 4));
const OUTPOST_BISHOP_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 4));
const ROOK_FILE_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2));
const PASSED_ADVANCE_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 32));

/**
 * By color and square: the king's area, Ethereal 12.75 kingAreaMasks: its moves,
 * its square and the rank ahead, a file wider on the edge.
 * Feature: King_Safety#Attacking_King_Zone.
 */
export const KING_AREA = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 128));
/**
 * by color and its king's file: the king's flank, files a to d, c to f or e to h, on the color's first five ranks
 * (Clockwork 641d9f5 king_flank). Not taken: Stockfish 11 KingFlank, three files wide for a king on
 * an edge file. Feature: King_Safety#Square_Control.
 */
export const KING_FLANK = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 16));

/**
 * King-safety output shifts and pre-square cap (after Ethereal 12.75 evaluateKings):
 * unpacked i32 middlegame and endgame danger share one 1:1 safety unit; middlegame danger caps at
 * KS_MAX_MG before squaring so `mg * mg` never overflows i32, then scales to centipawns by
 * `>> KS_SHIFT_MG` (/ 2048); linear endgame danger scales by `>> KS_SHIFT_EG` (/ 32).
 * Feature: King_Safety#Attacking_King_Zone.
 */
export const KS_SHIFT_MG = 11;
export const KS_SHIFT_EG = 5;
export const KS_MAX_MG = 2900;

export function initPieces(): void {
  for (let i = 0; i < 4; i++) {
    PIECE_OWN_PAWN_S[i] = S(PIECE_OWN_PAWN_MG[i], PIECE_OWN_PAWN_EG[i]);
    PIECE_ENE_PAWN_S[i] = S(PIECE_ENE_PAWN_MG[i], PIECE_ENE_PAWN_EG[i]);
  }
  for (let i = 0; i < 9; i++) MOB_KNIGHT_S[i] = S(MOB_KNIGHT_MG[i], MOB_KNIGHT_EG[i]);
  for (let i = 0; i < 14; i++) MOB_BISHOP_S[i] = S(MOB_BISHOP_MG[i], MOB_BISHOP_EG[i]);
  for (let i = 0; i < 15; i++) MOB_ROOK_S[i] = S(MOB_ROOK_MG[i], MOB_ROOK_EG[i]);
  for (let i = 0; i < 28; i++) MOB_QUEEN_S[i] = S(MOB_QUEEN_MG[i], MOB_QUEEN_EG[i]);
  for (let i = 0; i < 4; i++) {
    OUTPOST_KNIGHT_S[i] = S(OUTPOST_KNIGHT_MG[i], OUTPOST_KNIGHT_EG[i]);
    OUTPOST_BISHOP_S[i] = S(OUTPOST_BISHOP_MG[i], OUTPOST_BISHOP_EG[i]);
  }
  for (let i = 0; i < 2; i++) ROOK_FILE_S[i] = S(ROOK_FILE_MG[i], ROOK_FILE_EG[i]);
  for (let i = 0; i < 32; i++) PASSED_ADVANCE_S[i] = S(PASSED_ADVANCE_MG[i], PASSED_ADVANCE_EG[i]);
  for (let f = 0; f < 8; f++) {
    const first = f <= 2 ? 0 : f <= 4 ? 2 : 4;
    const files = (FILE_A | (FILE_A << 1) | (FILE_A << 2) | (FILE_A << 3)) << <u64>first;
    KING_FLANK[f] = files & 0x000000ffffffffff;
    KING_FLANK[8 + f] = files & 0xffffffffff000000;
  }
  for (let s = 0; s < 64; s++) {
    const bRay = bishopAttacks(s, 0);
    BISHOP_RAYS[s] = bRay;
    ROOK_RAYS[s] = rookAttacks(s, 0);
    let clear: u64 = 0;
    if (bit(s) & LONG_DIAGONALS & ~CENTER) {
      let c = bRay & CENTER;
      while (c) {
        clear |= BETWEEN[s * 64 + <i32>ctz(c)];
        c &= c - 1;
      }
    }
    LONG_DIAG_CLEAR[s] = clear;
    const around = KING_ATT[s] | bit(s);
    let w = around | (KING_ATT[s] << 8);
    let b = around | (KING_ATT[s] >> 8);
    if ((s & 7) == 0) {
      w |= w << 1;
      b |= b << 1;
    }
    if ((s & 7) == 7) {
      w |= w >> 1;
      b |= b >> 1;
    }
    KING_AREA[s] = w;
    KING_AREA[64 + s] = b;
  }
}

// ---------------------------------------------------------------- maps

/** by color: squares attacked, and attacked at least twice */
const attacked = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const attacked2 = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
/** by color << 3 | piece type: squares that type attacks */
const attackedBy = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 16));
/** by color: the king's area less squares its own pawns attack twice */
const kingZone = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
/** by color: the squares its pieces' mobility counts */
const mobility = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
/** by color: its own pawns rammed against an enemy pawn */
const rammed = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
/** by color: the squares directly behind any pawn, from its side */
const behindPawn = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
/** by color, of its own king: the area, and the attacks, attackers and weights on it */
const kingArea = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const zoneAttacks = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2));
const zoneAttackers = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2));
const zoneWeightMg = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2));
const zoneWeightEg = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2));

/** king safety's halves, White's view, from the last pieceTerms(): unpacked, since the square can leave i16 */
export let kingSafetyMg = 0;
export let kingSafetyEg = 0;

@inline function up(b: u64, us: i32): u64 {
  return us == 0 ? b << 8 : b >> 8;
}

/**
 * Records a piece's attacks in the maps; attacks on the enemy king's area count
 * past squares its pawns hold twice, Ethereal 12.75 evaluateKnights.
 * Features: Attack_and_Defend_Maps, King_Safety#Attacking_King_Zone.
 */
@inline function record(us: i32, type: i32, att: u64, weightMg: i32, weightEg: i32): void {
  const them = us ^ 1;
  const prev = attacked[us];
  attacked2[us] |= att & prev;
  attacked[us] = prev | att;
  attackedBy[(us << 3) | type] |= att;
  const zone = att & kingZone[them];
  if (zone) {
    zoneAttacks[them] += <i32>popcnt(zone);
    zoneAttackers[them] += 1;
    zoneWeightMg[them] += weightMg;
    zoneWeightEg[them] += weightEg;
  }
}

// ---------------------------------------------------------------- pieces

/**
 * A minor's outpost cell by [outside file][pawn-defended], Ethereal 12.75
 * KnightOutpost, once the square is known to sit in the outpost mask.
 * Feature: Outposts.
 */
@inline function outpost(us: i32, b: u64): i32 {
  const outside = (b & (FILE_A | FILE_H)) != 0 ? 2 : 0;
  return outside + ((b & attackedBy[(us << 3) | PAWN]) != 0 ? 1 : 0);
}

/**
 * Knights: Ethereal 12.75 evaluateKnights, less its pawn-king, closedness and
 * KnightInSiberia parts (subsumed by king-bucketed PSQTs); explicit piece x pawn-count
 * parents (Laser 1.7 OWN_OPP_IMBALANCE, Stockfish 15 material.cpp); the mobility table is Stash 37 KnightMobility.
 * Features: Material, Outposts, Minor_Behind_Pawn, Mobility, King_Safety#Attacking_King_Zone.
 */
@inline function knights(cached: bool, us: i32, outpostMask: u64, ownP: i32, eneP: i32): i32 {
  const o = us << 3;
  attackedBy[o | KNIGHT] = 0;
  let pieces = bb[o | KNIGHT];
  if (!pieces) return 0;
  let v =
    ((cached ? PIECE_OWN_PAWN_S[0] : S(PIECE_OWN_PAWN_MG[0], PIECE_OWN_PAWN_EG[0])) * ownP +
      (cached ? PIECE_ENE_PAWN_S[0] : S(PIECE_ENE_PAWN_MG[0], PIECE_ENE_PAWN_EG[0])) * eneP) *
    <i32>popcnt(pieces);
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = KNIGHT_ATT[s];
    record(us, KNIGHT, att, SAFETY_KNIGHT_MG, SAFETY_KNIGHT_EG);
    if (b & outpostMask) {
      const cell = outpost(us, b);
      v += cached ? OUTPOST_KNIGHT_S[cell] : S(OUTPOST_KNIGHT_MG[cell], OUTPOST_KNIGHT_EG[cell]);
    }
    if (b & behindPawn[us]) v += S(BEHIND_KNIGHT_MG, BEHIND_KNIGHT_EG);
    const n = <i32>popcnt(att & mobility[us]);
    const mob = cached ? MOB_KNIGHT_S[n] : S(MOB_KNIGHT_MG[n], MOB_KNIGHT_EG[n]);
    v += mob;
    if (isDefined(STATS)) {
      const mSlot = X_EVAL + (us == 0 ? E_TMP_W_MOB : E_TMP_B_MOB);
      statSet(mSlot, statGet(mSlot) + mob);
    }
    pieces &= pieces - 1;
  } while (pieces);
  if (isDefined(STATS)) {
    const pSlot = X_EVAL + (us == 0 ? E_TMP_W_PIECES : E_TMP_B_PIECES);
    statSet(pSlot, statGet(pSlot) + v);
  }
  return v;
}

/**
 * Bishops: Ethereal 12.75 evaluateBishops, seeing through own bishops and
 * queens; same-color pawn terms Laser 1.7, bad bishop Weiss 11a0f72, x-ray enemy
 * pawns Stockfish a91cb9fc, mobility Stash 37. Rejected: Stockfish d1ec10cd BishopOnKingRing
 * (subsumed by king-bucketed PSQTs and piece-pawn tables).
 * Features: Bishop_Pair, Bad_Bishop, Bishop_X-Ray_Pawns, Bishop_Long_Diagonal.
 * Features: Outposts, Minor_Behind_Pawn, Mobility, King_Safety#Attacking_King_Zone.
 */
@inline function bishops(
  cached: bool,
  us: i32,
  occ: u64,
  pawns: u64,
  blockedOwn: u64,
  outpostMask: u64,
  ownP: i32,
  eneP: i32,
): i32 {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  attackedBy[o | BISHOP] = 0;
  let pieces = bb[o | BISHOP];
  if (!pieces) return 0;
  const seen = occ ^ (pieces | bb[o | QUEEN]);
  const blockedCentral = <i32>popcnt(blockedOwn & CENTRAL_FILES);
  const pawnPen = S(BISHOP_PAWNS_MG, BISHOP_PAWNS_EG) + S(BISHOP_BAD_PAWNS_MG, BISHOP_BAD_PAWNS_EG) * blockedCentral;
  let v =
    ((cached ? PIECE_OWN_PAWN_S[1] : S(PIECE_OWN_PAWN_MG[1], PIECE_OWN_PAWN_EG[1])) * ownP +
      (cached ? PIECE_ENE_PAWN_S[1] : S(PIECE_ENE_PAWN_MG[1], PIECE_ENE_PAWN_EG[1])) * eneP) *
    <i32>popcnt(pieces);
  if (pieces & DARK && pieces & ~DARK) v += S(BISHOP_PAIR_MG, BISHOP_PAIR_EG);
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = bishopAttacks(s, seen);
    record(us, BISHOP, att, SAFETY_BISHOP_MG, SAFETY_BISHOP_EG);
    const shade = b & DARK ? DARK : ~DARK;
    v += pawnPen * <i32>popcnt(bb[o | PAWN] & shade);
    v += S(BISHOP_RAMMED_MG, BISHOP_RAMMED_EG) * <i32>popcnt(rammed[us] & shade);
    const rays = BISHOP_RAYS[s];
    v += S(BISHOP_XRAY_PAWNS_MG, BISHOP_XRAY_PAWNS_EG) * <i32>popcnt(rays & bb[t | PAWN]);
    if (b & outpostMask) {
      const cell = outpost(us, b);
      v += cached ? OUTPOST_BISHOP_S[cell] : S(OUTPOST_BISHOP_MG[cell], OUTPOST_BISHOP_EG[cell]);
    }
    if (b & behindPawn[us]) v += S(BEHIND_BISHOP_MG, BEHIND_BISHOP_EG);
    if ((b & LONG_DIAGONALS & ~CENTER) != 0 && !(pawns & LONG_DIAG_CLEAR[s])) {
      v += S(BISHOP_LONG_MG, BISHOP_LONG_EG);
    }
    const n = <i32>popcnt(att & mobility[us]);
    const mob = cached ? MOB_BISHOP_S[n] : S(MOB_BISHOP_MG[n], MOB_BISHOP_EG[n]);
    v += mob;
    if (isDefined(STATS)) {
      const mSlot = X_EVAL + (us == 0 ? E_TMP_W_MOB : E_TMP_B_MOB);
      statSet(mSlot, statGet(mSlot) + mob);
    }
    pieces &= pieces - 1;
  } while (pieces);
  if (isDefined(STATS)) {
    const pSlot = X_EVAL + (us == 0 ? E_TMP_W_PIECES : E_TMP_B_PIECES);
    statSet(pSlot, statGet(pSlot) + v);
  }
  return v;
}

/**
 * Rooks, seeing through own rooks and queens (Ethereal 12.75 evaluateRooks):
 * file terms Ethereal 12.75 RookFile, enemy-queen file alignment Stockfish 36e4a86c RookOnQueenFile / Stash 37
 * RookXrayQueen, and mobility Stash 37. Rejected: Stash 37 RookTrapped and RookBuried, same-rank connected rooks,
 * open-file doubled rooks, and 7th-rank bonuses (subsumed by king-bucketed PSQTs, mobility, piece-pawn, and PP_REL).
 * Features: Material, Rook_on_Open_File, Mobility, King_Safety#Attacking_King_Zone.
 */
@inline function rooks(cached: bool, us: i32, occ: u64, ownP: i32, eneP: i32): i32 {
  const o = us << 3;
  const t = (us ^ 1) << 3;
  attackedBy[o | ROOK] = 0;
  let pieces = bb[o | ROOK];
  if (!pieces) return 0;
  const eneQueens = bb[t | QUEEN];
  const seen = occ ^ (pieces | bb[o | QUEEN]);
  let v =
    ((cached ? PIECE_OWN_PAWN_S[2] : S(PIECE_OWN_PAWN_MG[2], PIECE_OWN_PAWN_EG[2])) * ownP +
      (cached ? PIECE_ENE_PAWN_S[2] : S(PIECE_ENE_PAWN_MG[2], PIECE_ENE_PAWN_EG[2])) * eneP) *
    <i32>popcnt(pieces);
  do {
    const s = <i32>ctz(pieces);
    const file = FILE_A << <u64>(s & 7);
    const att = rookAttacks(s, seen);
    record(us, ROOK, att, SAFETY_ROOK_MG, SAFETY_ROOK_EG);
    if (!(file & bb[o | PAWN])) {
      const open = file & bb[t | PAWN] ? 0 : 1;
      v += cached ? ROOK_FILE_S[open] : S(ROOK_FILE_MG[open], ROOK_FILE_EG[open]);
    }
    if (file & eneQueens) v += S(ROOK_QUEEN_FILE_MG, ROOK_QUEEN_FILE_EG);
    const n = <i32>popcnt(att & mobility[us]);
    const mob = cached ? MOB_ROOK_S[n] : S(MOB_ROOK_MG[n], MOB_ROOK_EG[n]);
    v += mob;
    if (isDefined(STATS)) {
      const mSlot = X_EVAL + (us == 0 ? E_TMP_W_MOB : E_TMP_B_MOB);
      statSet(mSlot, statGet(mSlot) + mob);
    }
    pieces &= pieces - 1;
  } while (pieces);
  if (isDefined(STATS)) {
    const pSlot = X_EVAL + (us == 0 ? E_TMP_W_PIECES : E_TMP_B_PIECES);
    statSet(pSlot, statGet(pSlot) + v);
  }
  return v;
}

/**
 * Queens: mobility over Stash 37 QueenMobility, seeing through nothing as
 * Ethereal 12.75 evaluateQueens, plus piece x pawn-count parent.
 * Features: Material, Mobility, King_Safety#Attacking_King_Zone.
 */
@inline function queens(cached: bool, us: i32, occ: u64, ownP: i32, eneP: i32): i32 {
  const o = us << 3;
  attackedBy[o | QUEEN] = 0;
  let pieces = bb[o | QUEEN];
  if (!pieces) return 0;
  let v =
    ((cached ? PIECE_OWN_PAWN_S[3] : S(PIECE_OWN_PAWN_MG[3], PIECE_OWN_PAWN_EG[3])) * ownP +
      (cached ? PIECE_ENE_PAWN_S[3] : S(PIECE_ENE_PAWN_MG[3], PIECE_ENE_PAWN_EG[3])) * eneP) *
    <i32>popcnt(pieces);
  do {
    const s = <i32>ctz(pieces);
    const att = bishopAttacks(s, occ) | rookAttacks(s, occ);
    record(us, QUEEN, att, SAFETY_QUEEN_MG, SAFETY_QUEEN_EG);
    const n = <i32>popcnt(att & mobility[us]);
    const mob = cached ? MOB_QUEEN_S[n] : S(MOB_QUEEN_MG[n], MOB_QUEEN_EG[n]);
    v += mob;
    if (isDefined(STATS)) {
      const mSlot = X_EVAL + (us == 0 ? E_TMP_W_MOB : E_TMP_B_MOB);
      statSet(mSlot, statGet(mSlot) + mob);
    }
    pieces &= pieces - 1;
  } while (pieces);
  if (isDefined(STATS)) {
    const pSlot = X_EVAL + (us == 0 ? E_TMP_W_PIECES : E_TMP_B_PIECES);
    statSet(pSlot, statGet(pSlot) + v);
  }
  return v;
}

// ---------------------------------------------------------------- king safety

/**
 * The penalty on a color's king, its own view, added to kingSafetyMg and
 * kingSafetyEg: Ethereal 12.75 evaluateKings's sum, without its count rescale, and
 * Stash 37 evaluate_safety's UnsafeCheck. It counts from two attackers, or one with an enemy queen.
 * The king's flank adds four counts to the sum (Clockwork bedb1e8 evaluate_king_safety) and returns a
 * penalty that needs no attacker on the area, packed, the color's own view
 * (Stockfish 11 FlankAttacks). Features: King_Safety#Attacking_King_Zone, King_Safety#Square_Control.
 */
@inline function kingSafety(us: i32, occ: u64, kingSq: i32): i32 {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const enemyQueens = bb[t | QUEEN];
  const theirs1 = attacked[them];
  const theirs2 = attacked2[them];
  const flank = KING_FLANK[o + (kingSq & 7)];
  const flankAttacks = <i32>popcnt(theirs1 & flank);
  const flankAttacks2 = <i32>popcnt(theirs2 & flank);
  const flankValue = S(-FLANK_ATTACK_MG, -FLANK_ATTACK_EG) * (flankAttacks + flankAttacks2);
  if (isDefined(STATS)) {
    const base = X_EVAL + E_SUB_BASE + E_SUB_KING_SAFETY * 4 + (us << 1);
    statSet(base, mgOf(flankValue));
    statSet(base + 1, egOf(flankValue));
  }
  if (zoneAttackers[us] <= 1 - <i32>popcnt(enemyQueens)) {
    if (us == 0) {
      kingSafetyMg = 0;
      kingSafetyEg = 0;
    }
    return flankValue;
  }
  kingSafetyAttack(us, occ, kingSq, enemyQueens, theirs1, theirs2, flank, flankAttacks, flankAttacks2);
  return flankValue;
}

function kingSafetyAttack(
  us: i32,
  occ: u64,
  kingSq: i32,
  enemyQueens: u64,
  theirs1: u64,
  theirs2: u64,
  flank: u64,
  flankAttacks: i32,
  flankAttacks2: i32,
): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const ours1 = attacked[us];
  const ours2 = attacked2[us];
  const weak = theirs1 & ~ours2 & (~ours1 | attackedBy[o | QUEEN] | attackedBy[o | KING]);
  const notThem = ~bb[t];
  const safe = notThem & (~ours1 | (weak & theirs2));
  const theirB = attackedBy[t | BISHOP];
  const theirR = attackedBy[t | ROOK];
  const theirQ = attackedBy[t | QUEEN];
  const bishopRays = ((theirB | theirQ) & notThem & BISHOP_RAYS[kingSq]) != 0 ? bishopAttacks(kingSq, occ) : 0;
  const rookRays = ((theirR | theirQ) & notThem & ROOK_RAYS[kingSq]) != 0 ? rookAttacks(kingSq, occ) : 0;
  const knightChecks = KNIGHT_ATT[kingSq] & attackedBy[t | KNIGHT];
  const bishopChecks = bishopRays & theirB;
  const rookChecks = rookRays & theirR;
  const queenChecks = (bishopRays | rookRays) & theirQ;

  // unpacked i32 accumulation with an explicit pre-square cap guarantees zero i16 or i32 overflow
  const weakCnt = <i32>popcnt(weak & kingArea[us]);
  const qChk = <i32>popcnt(queenChecks & safe);
  const rChk = <i32>popcnt(rookChecks & safe);
  const bChk = <i32>popcnt(bishopChecks & safe);
  const nChk = <i32>popcnt(knightChecks & safe);
  const checks = (knightChecks | bishopChecks | rookChecks | queenChecks) & notThem;
  const unsafeChk = <i32>popcnt(checks & ~safe);
  const flankDef = <i32>popcnt(ours1 & flank);
  const flankDef2 = <i32>popcnt(ours2 & flank);

  let mg = zoneWeightMg[us] + safetyMgAt(us) + SAFETY_OFFSET_MG;
  mg += SAFETY_ATTACK_MG * zoneAttacks[us] + SAFETY_WEAK_MG * weakCnt;
  if (!enemyQueens) mg += SAFETY_NO_QUEEN_MG;
  mg += SAFETY_CHECK_QUEEN_MG * qChk + SAFETY_CHECK_ROOK_MG * rChk;
  mg += SAFETY_CHECK_BISHOP_MG * bChk + SAFETY_CHECK_KNIGHT_MG * nChk + SAFETY_UNSAFE_MG * unsafeChk;
  mg += SAFETY_FLANK_ATTACK_MG * flankAttacks + SAFETY_FLANK_ATTACK2_MG * flankAttacks2;
  mg += SAFETY_FLANK_DEFENSE_MG * flankDef + SAFETY_FLANK_DEFENSE2_MG * flankDef2;

  let eg = zoneWeightEg[us] + safetyEgAt(us) + SAFETY_OFFSET_EG;
  eg += SAFETY_ATTACK_EG * zoneAttacks[us] + SAFETY_WEAK_EG * weakCnt;
  if (!enemyQueens) eg += SAFETY_NO_QUEEN_EG;
  eg += SAFETY_CHECK_QUEEN_EG * qChk + SAFETY_CHECK_ROOK_EG * rChk;
  eg += SAFETY_CHECK_BISHOP_EG * bChk + SAFETY_CHECK_KNIGHT_EG * nChk + SAFETY_UNSAFE_EG * unsafeChk;
  eg += SAFETY_FLANK_ATTACK_EG * flankAttacks + SAFETY_FLANK_ATTACK2_EG * flankAttacks2;
  eg += SAFETY_FLANK_DEFENSE_EG * flankDef + SAFETY_FLANK_DEFENSE2_EG * flankDef2;

  const mgCapped = min(mg, KS_MAX_MG);
  const penaltyMg = mgCapped > 0 ? -((mgCapped * mgCapped) >> KS_SHIFT_MG) : 0;
  const penaltyEg = eg > 0 ? -(eg >> KS_SHIFT_EG) : 0;
  if (us == 0) {
    kingSafetyMg = penaltyMg;
    kingSafetyEg = penaltyEg;
  } else {
    kingSafetyMg -= penaltyMg;
    kingSafetyEg -= penaltyEg;
  }
  if (isDefined(STATS)) {
    const base = X_EVAL + E_SUB_BASE + E_SUB_KING_SAFETY * 4 + (us << 1);
    statSet(base, statGet(base) + penaltyMg);
    statSet(base + 1, statGet(base + 1) + penaltyEg);
  }
}

// ---------------------------------------------------------------- passed pawns

/**
 * Each passer's room to advance (Ethereal 12.75 evaluatePassed), rank-scaled own-blocked, ahead-enemy,
 * and X-ray-aware stop/path control from the nearest clear behind major via clz/ctz (Stockfish 15 evaluate.cpp
 * passed defendedSquares/unsafeSquares/forward_file_bb, Arasan 1.0 ROOK_BEHIND_PP), rook behind (Weiss c735b8f
 * EvalPassedPawns), enemy major behind (Sirius idea, no constants taken), and rule of the square (Weiss 3e95de9
 * PassedSquare, vendor/cpw/pages/Rule_of_the_Square.wiki). Rejected: extra rookAttacks calls inside the passer loop.
 * Features: Passed_Pawn, Tarrasch_Rule, Rule_of_the_Square.
 */
@inline function passers(cached: bool, us: i32, mine: u64, occ: u64, theirKing: i32): i32 {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const enemy = bb[t];
  const ourAtt = attacked[us];
  const theirAtt = attacked[them];
  const ownMajors = bb[o | ROOK] | bb[o | QUEEN];
  const enemyMajors = bb[t | ROOK] | bb[t | QUEEN];
  const majors = ownMajors | enemyMajors;
  const enemyNoPieces = (enemy ^ bb[t | KING] ^ bb[t | PAWN]) == 0;
  const enemyToMove = side == them ? 1 : 0;
  let v = 0;
  let b = mine;
  do {
    const s = <i32>ctz(b);
    const here = bit(s);
    const stop = up(here, us);
    const r = relRank(s, us);
    const rw = r - 1;
    const ahead = FORWARD[(us << 6) + s];
    const behindFile = FORWARD[(them << 6) + s];
    const behindMaj = behindFile & majors;
    let clearOwnMaj = false;
    let clearEneMaj = false;
    if (behindMaj) {
      const behindOcc = behindFile & occ;
      const nearBit = bit(us == 0 ? 63 - <i32>clz(behindOcc) : <i32>ctz(behindOcc));
      clearOwnMaj = (nearBit & ownMajors) != 0;
      clearEneMaj = (nearBit & enemyMajors) != 0;
      if (behindMaj & bb[o | ROOK]) v += S(PASSED_ROOK_BEHIND_MG, PASSED_ROOK_BEHIND_EG);
      if (behindMaj & enemyMajors) v += S(PASSED_ENEMY_ROOK_BEHIND_MG, PASSED_ENEMY_ROOK_BEHIND_EG);
    }
    const stopTheirAtt = (stop & theirAtt) != 0 || clearEneMaj;
    const cell = ((stop & occ ? 0 : 2) + (stopTheirAtt ? 0 : 1)) * 8 + r;
    v += cached ? PASSED_ADVANCE_S[cell] : S(PASSED_ADVANCE_MG[cell], PASSED_ADVANCE_EG[cell]);
    if (rw) {
      if (stop & occ) {
        if (stop & bb[o]) v += S(PASSED_OWN_BLOCKED_MG, PASSED_OWN_BLOCKED_EG) * rw;
      } else if ((stop & ourAtt) != 0 || clearOwnMaj) {
        if (stopTheirAtt) v += S(PASSED_DEFENDED_STOP_ATT_MG, PASSED_DEFENDED_STOP_ATT_EG) * rw;
        else v += S(PASSED_DEFENDED_STOP_SAFE_MG, PASSED_DEFENDED_STOP_SAFE_EG) * rw;
      }
      if ((ahead ^ stop) & enemy) v += S(PASSED_AHEAD_ENEMY_MG, PASSED_AHEAD_ENEMY_EG) * rw;
      if (!clearEneMaj && !((ahead | here) & (enemy | theirAtt))) {
        v += S(PASSED_SAFE_PATH_MG, PASSED_SAFE_PATH_EG) * rw;
      }
    }
    if (enemyNoPieces) {
      const promoSq = us == 0 ? 56 + (s & 7) : s & 7;
      if (min(5, 7 - r) < <i32>DIST[(theirKing << 6) | promoSq] - enemyToMove) v += S(0, PASSED_SQUARE_EG);
    }
    b &= b - 1;
  } while (b);
  if (isDefined(STATS)) {
    const base = X_EVAL + E_SUB_BASE + E_SUB_PASSERS * 4 + (us << 1);
    statSet(base, statGet(base) + mgOf(v));
    statSet(base + 1, statGet(base + 1) + egOf(v));
  }
  return v;
}

function passersCached(us: i32, mine: u64, occ: u64, theirKing: i32): i32 {
  return passers(true, us, mine, occ, theirKing);
}

function passersScratch(us: i32, mine: u64, occ: u64, theirKing: i32): i32 {
  return passers(false, us, mine, occ, theirKing);
}

// ---------------------------------------------------------------- threats

/**
 * Threats against a color's pieces, and its safe pushes that attack non-pawn
 * pieces, Ethereal 12.75 evaluateThreats.
 * Features: Hanging_Piece, Overloading, Threat_by_Pawn_Push.
 */
@inline function threats(us: i32, occ: u64): i32 {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const pawns = bb[o | PAWN];
  const minors = bb[o | KNIGHT] | bb[o | BISHOP];
  const rookSet = bb[o | ROOK];
  const queenSet = bb[o | QUEEN];
  const byPawns = attackedBy[t | PAWN];
  const byMinors = attackedBy[t | KNIGHT] | attackedBy[t | BISHOP];
  const byMajors = attackedBy[t | ROOK] | attackedBy[t | QUEEN];
  const byKing = attackedBy[t | KING];
  const ours1 = attacked[us];
  const ours2 = attacked2[us];
  const theirs1 = attacked[them];
  const theirs2 = attacked2[them];

  // attacked and undefended, or attacked twice, defended at most once and not by a pawn
  const poor = (theirs1 & ~ours1) | (theirs2 & ~ours2 & ~attackedBy[o | PAWN]);
  const weakMinors = minors & poor;
  const overloaded = (minors | rookSet | queenSet) & ours1 & ~ours2 & theirs1 & ~theirs2;

  // squares a safe push reaches, single or double, and the enemy non-pawn pieces it would then attack
  const third = us == 0 ? RANK_1 << 16 : RANK_1 << 40;
  const safeEmpty = ~(occ | byPawns);
  let push = up(pawns, us) & safeEmpty;
  push |= up(push & third, us) & safeEmpty;
  push &= ours1 | ~theirs1;
  const pushAttacks = pawnAttacks(push, us) & (bb[t] ^ bb[t | PAWN]) & ~attackedBy[o | PAWN];
  const byKingPoor = byKing & poor;

  let v = S(THREAT_WEAK_PAWN_MG, THREAT_WEAK_PAWN_EG) * <i32>popcnt(pawns & ~byPawns & poor);
  v += S(THREAT_MINOR_BY_PAWN_MG, THREAT_MINOR_BY_PAWN_EG) * <i32>popcnt(minors & byPawns);
  v += S(THREAT_MINOR_BY_MINOR_MG, THREAT_MINOR_BY_MINOR_EG) * <i32>popcnt(minors & byMinors);
  v += S(THREAT_MINOR_BY_MAJOR_MG, THREAT_MINOR_BY_MAJOR_EG) * <i32>popcnt(weakMinors & byMajors);
  v += S(THREAT_ROOK_BY_LESSER_MG, THREAT_ROOK_BY_LESSER_EG) * <i32>popcnt(rookSet & (byPawns | byMinors));
  v += S(THREAT_MINOR_BY_KING_MG, THREAT_MINOR_BY_KING_EG) * <i32>popcnt(minors & byKingPoor);
  v += S(THREAT_ROOK_BY_KING_MG, THREAT_ROOK_BY_KING_EG) * <i32>popcnt(rookSet & byKingPoor);
  v += S(THREAT_QUEEN_MG, THREAT_QUEEN_EG) * <i32>popcnt(queenSet & theirs1);
  v += S(THREAT_OVERLOADED_MG, THREAT_OVERLOADED_EG) * <i32>popcnt(overloaded);
  v += S(THREAT_PUSH_MG, THREAT_PUSH_EG) * <i32>popcnt(pushAttacks);
  if (isDefined(STATS)) {
    const base = X_EVAL + E_SUB_BASE + E_SUB_THREATS * 4 + (us << 1);
    statSet(base, mgOf(v));
    statSet(base + 1, egOf(v));
  }
  return v;
}

// ---------------------------------------------------------------- the whole

@inline function pieceTermsBody(cached: bool, wk: i32, bk: i32, pawns: u64): i32 {
  const occ = bb[0] | bb[8];
  const wp = bb[PAWN];
  const bp = bb[8 | PAWN];
  const wL = (wp << 7) & ~FILE_H;
  const wR = (wp << 9) & ~FILE_A;
  const bL = (bp >> 9) & ~FILE_H;
  const bR = (bp >> 7) & ~FILE_A;
  const wpAtt = wL | wR;
  const bpAtt = bL | bR;
  const wpAtt2 = wL & wR;
  const bpAtt2 = bL & bR;
  const wkAtt = KING_ATT[wk];
  const bkAtt = KING_ATT[bk];
  attackedBy[PAWN] = wpAtt;
  attackedBy[8 | PAWN] = bpAtt;
  attackedBy[KING] = wkAtt;
  attackedBy[8 | KING] = bkAtt;
  attacked[0] = wpAtt | wkAtt;
  attacked2[0] = wpAtt & wkAtt;
  attacked[1] = bpAtt | bkAtt;
  attacked2[1] = bpAtt & bkAtt;
  // mobility area, Stash 37 evaldata_init_next: no enemy pawn attacks, own king, or own pawn that is blocked or on
  // its low ranks. Feature: Mobility.
  const wBlocked = wp & (occ >> 8);
  const bBlocked = bp & (occ << 8);
  mobility[0] = ~(bpAtt | bit(wk) | wBlocked | (wp & ((RANK_1 << 8) | (RANK_1 << 16))));
  mobility[1] = ~(wpAtt | bit(bk) | bBlocked | (bp & ((RANK_1 << 40) | (RANK_1 << 48))));
  const ramW = wp & (bp >> 8);
  rammed[0] = ramW;
  rammed[1] = ramW << 8;
  behindPawn[0] = pawns >> 8;
  behindPawn[1] = pawns << 8;
  const wArea = KING_AREA[wk];
  const bArea = KING_AREA[64 + bk];
  kingArea[0] = wArea;
  kingArea[1] = bArea;
  kingZone[0] = wArea & ~wpAtt2;
  kingZone[1] = bArea & ~bpAtt2;
  // a color's pawns count on the other's king's area once both areas are set
  zoneAttacks[1] = <i32>popcnt(wpAtt & bArea);
  zoneAttacks[0] = <i32>popcnt(bpAtt & wArea);
  zoneAttackers[0] = 0;
  zoneAttackers[1] = 0;
  zoneWeightMg[0] = 0;
  zoneWeightMg[1] = 0;
  zoneWeightEg[0] = 0;
  zoneWeightEg[1] = 0;

  const wOutpost = ((<u64>0xffffff) << 24) & ~spanAt(1);
  const bOutpost = ((<u64>0xffffff) << 16) & ~spanAt(0);
  if (isDefined(STATS)) {
    statSet(X_EVAL + E_TMP_W_MOB, 0);
    statSet(X_EVAL + E_TMP_B_MOB, 0);
    statSet(X_EVAL + E_TMP_W_PIECES, 0);
    statSet(X_EVAL + E_TMP_B_PIECES, 0);
    const sBase = X_EVAL + E_SUB_BASE + E_SUB_SPACE * 4;
    statSet(sBase, 0);
    statSet(sBase + 1, 0);
    statSet(sBase + 2, 0);
    statSet(sBase + 3, 0);
  }
  const wPawns = <i32>popcnt(wp) - 4;
  const bPawns = <i32>popcnt(bp) - 4;
  let v = knights(cached, 0, wOutpost, wPawns, bPawns);
  v -= knights(cached, 1, bOutpost, bPawns, wPawns);
  v += bishops(cached, 0, occ, pawns, wBlocked, wOutpost, wPawns, bPawns);
  v -= bishops(cached, 1, occ, pawns, bBlocked, bOutpost, bPawns, wPawns);
  v += rooks(cached, 0, occ, wPawns, bPawns);
  v -= rooks(cached, 1, occ, bPawns, wPawns);
  v += queens(cached, 0, occ, wPawns, bPawns);
  v -= queens(cached, 1, occ, bPawns, wPawns);
  if (isDefined(STATS)) {
    const wm = statGet(X_EVAL + E_TMP_W_MOB);
    const bm = statGet(X_EVAL + E_TMP_B_MOB);
    const wp2 = statGet(X_EVAL + E_TMP_W_PIECES) - wm;
    const bp2 = statGet(X_EVAL + E_TMP_B_PIECES) - bm;
    const mBase = X_EVAL + E_SUB_BASE + E_SUB_MOBILITY * 4;
    statSet(mBase, mgOf(wm));
    statSet(mBase + 1, egOf(wm));
    statSet(mBase + 2, mgOf(bm));
    statSet(mBase + 3, egOf(bm));
    const pBase = X_EVAL + E_SUB_BASE + E_SUB_PIECES * 4;
    statSet(pBase, mgOf(wp2));
    statSet(pBase + 1, egOf(wp2));
    statSet(pBase + 2, mgOf(bp2));
    statSet(pBase + 3, egOf(bp2));
  }
  const wPass = passedAt(0);
  if (wPass) v += cached ? passersCached(0, wPass, occ, bk) : passersScratch(0, wPass, occ, bk);
  const bPass = passedAt(1);
  if (bPass) v -= cached ? passersCached(1, bPass, occ, wk) : passersScratch(1, bPass, occ, wk);
  v += threats(0, occ);
  v -= threats(1, occ);
  v += kingSafety(0, occ, wk);
  v -= kingSafety(1, occ, bk);
  return v;
}

/** the terms above as a packed sum, White's view, with king safety's halves in kingSafetyMg and kingSafetyEg */
export function pieceTerms(wk: i32, bk: i32, pawns: u64): i32 {
  return pieceTermsBody(true, wk, bk, pawns);
}

/** the same recomputed directly from params.ts, for evaluateScratch() and the tuner */
export function pieceTermsScratch(wk: i32, bk: i32, pawns: u64): i32 {
  return pieceTermsBody(false, wk, bk, pawns);
}
