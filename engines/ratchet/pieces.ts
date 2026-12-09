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
import { bb, castling, side } from "../../core/position";
import { BETWEEN, KING_ATT, KNIGHT_ATT, bishopAttacks, bit, rookAttacks } from "../../core/tables";
import { DARK, FILE_H, RANK_1, distance, pawnAttacks, relRank } from "./geometry";
import {
  BEHIND_BISHOP_EG,
  BEHIND_BISHOP_MG,
  BEHIND_KNIGHT_EG,
  BEHIND_KNIGHT_MG,
  BISHOP_BAD_PAWNS_EG,
  BISHOP_BAD_PAWNS_MG,
  BISHOP_KING_RING_EG,
  BISHOP_KING_RING_MG,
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
  FAR_KNIGHT_EG,
  FAR_KNIGHT_MG,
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
  PASSED_DEFENDED_STOP_EG,
  PASSED_DEFENDED_STOP_MG,
  PASSED_ENEMY_ROOK_BEHIND_EG,
  PASSED_ENEMY_ROOK_BEHIND_MG,
  PASSED_ROOK_BEHIND_EG,
  PASSED_ROOK_BEHIND_MG,
  PASSED_SAFE_PATH_EG,
  PASSED_SAFE_PATH_MG,
  PASSED_SQUARE_EG,
  ROOK_BURIED_EG,
  ROOK_BURIED_MG,
  ROOK_FILE_EG,
  ROOK_FILE_MG,
  ROOK_QUEEN_FILE_EG,
  ROOK_QUEEN_FILE_MG,
  ROOK_TRAPPED_EG,
  ROOK_TRAPPED_MG,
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
  SPACE_EG,
  SPACE_MG,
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
import { FORWARD, passedOf, safetyOf, spanOf } from "./pawns";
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
const BISHOP_RAYS = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));
const ROOK_RAYS = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));
/** for each square on LONG_DIAGONALS & ~CENTER: squares strictly between it and the farther center square */
const LONG_DIAG_CLEAR = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));
/** by (color << 3) | kingFile: squares where a low-mobility rook is hemmed in by its own king */
const TRAPPED_ROOK_MASK = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 16));
/** Chebyshev king distance between squares a and b, at (a << 6) | b */
const DIST = changetype<StaticArray<u8>>(memory.data(64 * 64));

/** pre-packed (mg, eg) tables filled by initPieces() for the cached search path */
const MOB_KNIGHT_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 9));
const MOB_BISHOP_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 14));
const MOB_ROOK_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 15));
const MOB_QUEEN_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 28));
const OUTPOST_KNIGHT_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 4));
const OUTPOST_BISHOP_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 4));
/** indexed directly by distance 0..7 (0..3 are 0) so knights() reads it branchlessly */
const FAR_KNIGHT_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 8));
const ROOK_FILE_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2));
const PASSED_ADVANCE_S = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 32));

/**
 * By color and square: the king's area, Ethereal 12.75 kingAreaMasks: its moves,
 * its square and the rank ahead, a file wider on the edge.
 * Feature: King_Safety#Attacking_King_Zone.
 */
const KING_AREA = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 128));
/**
 * by color and its king's file: the king's flank, files a to d, c to f or e to h, on the color's first five ranks
 * (Clockwork 641d9f5 king_flank). Not taken: Stockfish 11 KingFlank, three files wide for a king on
 * an edge file. Feature: King_Safety#Square_Control.
 */
const KING_FLANK = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 16));

/**
 * The safety sum's divisors, Ethereal 12.75 evaluateKings's 720 and 20: the
 * square's scales by the seeds' conversion, so its output converts too. The
 * endgame half is linear in its sum, so its divisor and every SAFETY_*_EG value
 * are a quarter of that scale: the penalty is the same, and the packed sum's
 * endgame half stays within i16. Feature: King_Safety#Attacking_King_Zone.
 */
const KS_DIV_MG = 3512;
const KS_DIV_EG = 5;

export function initPieces(): void {
  for (let i = 0; i < 9; i++) MOB_KNIGHT_S[i] = S(MOB_KNIGHT_MG[i], MOB_KNIGHT_EG[i]);
  for (let i = 0; i < 14; i++) MOB_BISHOP_S[i] = S(MOB_BISHOP_MG[i], MOB_BISHOP_EG[i]);
  for (let i = 0; i < 15; i++) MOB_ROOK_S[i] = S(MOB_ROOK_MG[i], MOB_ROOK_EG[i]);
  for (let i = 0; i < 28; i++) MOB_QUEEN_S[i] = S(MOB_QUEEN_MG[i], MOB_QUEEN_EG[i]);
  for (let i = 0; i < 4; i++) {
    OUTPOST_KNIGHT_S[i] = S(OUTPOST_KNIGHT_MG[i], OUTPOST_KNIGHT_EG[i]);
    OUTPOST_BISHOP_S[i] = S(OUTPOST_BISHOP_MG[i], OUTPOST_BISHOP_EG[i]);
    FAR_KNIGHT_S[i] = 0;
    FAR_KNIGHT_S[4 + i] = S(FAR_KNIGHT_MG[i], FAR_KNIGHT_EG[i]);
  }
  for (let i = 0; i < 2; i++) ROOK_FILE_S[i] = S(ROOK_FILE_MG[i], ROOK_FILE_EG[i]);
  for (let i = 0; i < 32; i++) PASSED_ADVANCE_S[i] = S(PASSED_ADVANCE_MG[i], PASSED_ADVANCE_EG[i]);
  for (let f = 0; f < 8; f++) {
    const first = f <= 2 ? 0 : f <= 4 ? 2 : 4;
    const files = (FILE_A | (FILE_A << 1) | (FILE_A << 2) | (FILE_A << 3)) << <u64>first;
    KING_FLANK[f] = files & 0x000000ffffffffff;
    KING_FLANK[8 + f] = files & 0xffffffffff000000;
    let trappedFiles: u64 = 0;
    if (f != 4) {
      for (let rf = 0; rf < 8; rf++) {
        if (rf != f && f < rf == f > 4) trappedFiles |= FILE_A << <u64>rf;
      }
    }
    TRAPPED_ROOK_MASK[f] = trappedFiles & (RANK_1 | (RANK_1 << 8));
    TRAPPED_ROOK_MASK[8 + f] = trappedFiles & ((RANK_1 << 48) | (RANK_1 << 56));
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
    for (let t = 0; t < 64; t++) DIST[(s << 6) | t] = <u8>distance(s, t);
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
const zoneWeight = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 2));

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
@inline function record(us: i32, type: i32, att: u64, weight: i32): u64 {
  const them = us ^ 1;
  const prev = attacked[us];
  attacked2[us] |= att & prev;
  attacked[us] = prev | att;
  attackedBy[(us << 3) | type] |= att;
  const zone = att & kingZone[them];
  if (zone) {
    zoneAttacks[them] += <i32>popcnt(zone);
    zoneAttackers[them] += 1;
    zoneWeight[them] += weight;
  }
  return zone;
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
 * Knights: Ethereal 12.75 evaluateKnights, less its pawn-king and closedness
 * parts; the mobility table is Stash 37 KnightMobility.
 * Features: Outposts, Minor_Behind_Pawn, Knight_In_Siberia, Mobility, King_Safety#Attacking_King_Zone.
 */
@inline function knights(cached: bool, us: i32, ownKing: i32, theirKing: i32, outpostMask: u64): i32 {
  const o = us << 3;
  attackedBy[o | KNIGHT] = 0;
  let pieces = bb[o | KNIGHT];
  if (!pieces) return 0;
  const weight = S(SAFETY_KNIGHT_MG, SAFETY_KNIGHT_EG);
  const ownDist = ownKing << 6;
  const theirDist = theirKing << 6;
  let v = 0;
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = KNIGHT_ATT[s];
    record(us, KNIGHT, att, weight);
    if (b & outpostMask) {
      const cell = outpost(us, b);
      v += cached ? OUTPOST_KNIGHT_S[cell] : S(OUTPOST_KNIGHT_MG[cell], OUTPOST_KNIGHT_EG[cell]);
    }
    if (b & behindPawn[us]) v += S(BEHIND_KNIGHT_MG, BEHIND_KNIGHT_EG);
    const far = min(<i32>DIST[ownDist | s], <i32>DIST[theirDist | s]);
    if (cached) v += FAR_KNIGHT_S[far];
    else if (far >= 4) v += S(FAR_KNIGHT_MG[far - 4], FAR_KNIGHT_EG[far - 4]);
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
 * pawns Stockfish a91cb9fc, king-ring alignment Stockfish d1ec10cd, mobility
 * Stash 37.
 * Features: Bishop_Pair, Bad_Bishop, Bishop_X-Ray_Pawns, Bishop_on_King_Ring, Bishop_Long_Diagonal.
 * Features: Outposts, Minor_Behind_Pawn, Mobility, King_Safety#Attacking_King_Zone.
 */
@inline function bishops(cached: bool, us: i32, occ: u64, pawns: u64, blockedOwn: u64, outpostMask: u64): i32 {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  attackedBy[o | BISHOP] = 0;
  let pieces = bb[o | BISHOP];
  if (!pieces) return 0;
  const seen = occ ^ (pieces | bb[o | QUEEN]);
  const weight = S(SAFETY_BISHOP_MG, SAFETY_BISHOP_EG);
  const blockedCentral = <i32>popcnt(blockedOwn & CENTRAL_FILES);
  const pawnPen = S(BISHOP_PAWNS_MG, BISHOP_PAWNS_EG) + S(BISHOP_BAD_PAWNS_MG, BISHOP_BAD_PAWNS_EG) * blockedCentral;
  let v = 0;
  if (pieces & DARK && pieces & ~DARK) v += S(BISHOP_PAIR_MG, BISHOP_PAIR_EG);
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = bishopAttacks(s, seen);
    const zone = record(us, BISHOP, att, weight);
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
    if (!zone && (rays & kingArea[them]) != 0) {
      if ((att & kingArea[them]) != 0 || (bishopAttacks(s, pawns) & kingArea[them]) != 0) {
        v += S(BISHOP_KING_RING_MG, BISHOP_KING_RING_EG);
      }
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
 * file terms Ethereal 12.75 RookFile; queen file, trapped and mobility Stash 37.
 * Features: Rook_on_Open_File, Rook_on_Queen_File, Trapped_Pieces, Mobility, King_Safety#Attacking_King_Zone.
 */
@inline function rooks(cached: bool, us: i32, occ: u64, kingSq: i32): i32 {
  const o = us << 3;
  const t = (us ^ 1) << 3;
  attackedBy[o | ROOK] = 0;
  let pieces = bb[o | ROOK];
  if (!pieces) return 0;
  const seen = occ ^ (pieces | bb[o | QUEEN]);
  const trappedMask = TRAPPED_ROOK_MASK[o | (kingSq & 7)];
  const weight = S(SAFETY_ROOK_MG, SAFETY_ROOK_EG);
  let v = 0;
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const file = FILE_A << <u64>(s & 7);
    const att = rookAttacks(s, seen);
    record(us, ROOK, att, weight);
    if (!(file & bb[o | PAWN])) {
      const open = file & bb[t | PAWN] ? 0 : 1;
      v += cached ? ROOK_FILE_S[open] : S(ROOK_FILE_MG[open], ROOK_FILE_EG[open]);
    }
    if (file & bb[t | QUEEN]) v += S(ROOK_QUEEN_FILE_MG, ROOK_QUEEN_FILE_EG);
    const n = <i32>popcnt(att & mobility[us]);
    const mob = cached ? MOB_ROOK_S[n] : S(MOB_ROOK_MG[n], MOB_ROOK_EG[n]);
    v += mob;
    if (isDefined(STATS)) {
      const mSlot = X_EVAL + (us == 0 ? E_TMP_W_MOB : E_TMP_B_MOB);
      statSet(mSlot, statGet(mSlot) + mob);
    }
    // hemmed in by its own king, Stash 37 RookTrapped: king off the start e-file and between rook and center.
    // Feature: Trapped_Pieces.
    if ((b & trappedMask) != 0 && n <= 4) {
      v += castling & (us == 0 ? 3 : 12) ? S(ROOK_TRAPPED_MG, ROOK_TRAPPED_EG) : S(ROOK_BURIED_MG, ROOK_BURIED_EG);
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
 * Ethereal 12.75 evaluateQueens. Features: Mobility, King_Safety#Attacking_King_Zone.
 */
@inline function queens(cached: bool, us: i32, occ: u64): i32 {
  const o = us << 3;
  attackedBy[o | QUEEN] = 0;
  let pieces = bb[o | QUEEN];
  if (!pieces) return 0;
  const weight = S(SAFETY_QUEEN_MG, SAFETY_QUEEN_EG);
  let v = 0;
  do {
    const s = <i32>ctz(pieces);
    const att = bishopAttacks(s, occ) | rookAttacks(s, occ);
    record(us, QUEEN, att, weight);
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

/**
 * Phase-gated early-middlegame space, Clockwork 958d0d0 evaluate_sf_space and
 * Stockfish db59696a space (vendor/cpw/pages/Space.wiki). Feature: Space.
 */
@inline function space(us: i32, blockedCap: i32): i32 {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const mask: u64 = us == 0 ? 0x000000003c3c3c00 : 0x003c3c3c00000000;
  const ownPawns = bb[o | PAWN];
  const safe = mask & ~(ownPawns | attackedBy[t | PAWN]);
  let behind = ownPawns;
  behind |= us == 0 ? behind >> 8 : behind << 8;
  behind |= us == 0 ? behind >> 16 : behind << 16;
  const bonus = <i32>popcnt(safe) + <i32>popcnt(behind & safe & ~attacked[them]);
  const weight = <i32>popcnt(bb[o]) - 3 + blockedCap;
  if (weight <= 0) return 0;
  const factor = bonus * weight * weight;
  const smg = SPACE_MG >= 0 ? (SPACE_MG * factor) >> 10 : -((-SPACE_MG * factor) >> 10);
  const seg = SPACE_EG >= 0 ? (SPACE_EG * factor) >> 10 : -((-SPACE_EG * factor) >> 10);
  if (isDefined(STATS)) {
    const base = X_EVAL + E_SUB_BASE + E_SUB_SPACE * 4 + (us << 1);
    statSet(base, smg);
    statSet(base + 1, seg);
  }
  return S(smg, seg);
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

  // the endgame half is the eval's largest packed half; its values' scale keeps it within i16 (README, Packed eval)
  let sum = zoneWeight[us] + safetyOf[us] + S(SAFETY_OFFSET_MG, SAFETY_OFFSET_EG);
  sum += S(SAFETY_ATTACK_MG, SAFETY_ATTACK_EG) * zoneAttacks[us];
  sum += S(SAFETY_WEAK_MG, SAFETY_WEAK_EG) * <i32>popcnt(weak & kingArea[us]);
  if (!enemyQueens) sum += S(SAFETY_NO_QUEEN_MG, SAFETY_NO_QUEEN_EG);
  sum += S(SAFETY_CHECK_QUEEN_MG, SAFETY_CHECK_QUEEN_EG) * <i32>popcnt(queenChecks & safe);
  sum += S(SAFETY_CHECK_ROOK_MG, SAFETY_CHECK_ROOK_EG) * <i32>popcnt(rookChecks & safe);
  sum += S(SAFETY_CHECK_BISHOP_MG, SAFETY_CHECK_BISHOP_EG) * <i32>popcnt(bishopChecks & safe);
  sum += S(SAFETY_CHECK_KNIGHT_MG, SAFETY_CHECK_KNIGHT_EG) * <i32>popcnt(knightChecks & safe);
  const checks = (knightChecks | bishopChecks | rookChecks | queenChecks) & notThem;
  sum += S(SAFETY_UNSAFE_MG, SAFETY_UNSAFE_EG) * <i32>popcnt(checks & ~safe);
  sum +=
    S(SAFETY_FLANK_ATTACK_MG, SAFETY_FLANK_ATTACK_EG) * flankAttacks +
    S(SAFETY_FLANK_ATTACK2_MG, SAFETY_FLANK_ATTACK2_EG) * flankAttacks2;
  sum += S(SAFETY_FLANK_DEFENSE_MG, SAFETY_FLANK_DEFENSE_EG) * <i32>popcnt(ours1 & flank);
  sum += S(SAFETY_FLANK_DEFENSE2_MG, SAFETY_FLANK_DEFENSE2_EG) * <i32>popcnt(ours2 & flank);

  const mg = mgOf(sum);
  const eg = egOf(sum);
  const penaltyMg = mg > 0 ? -<i32>(<u32>(mg * mg) / <u32>KS_DIV_MG) : 0;
  const penaltyEg = eg > 0 ? -<i32>(<u32>eg / <u32>KS_DIV_EG) : 0;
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
 * Each passer's room to advance (Ethereal 12.75 evaluatePassed), rook behind
 * (Weiss c735b8f EvalPassedPawns), defended stop & enemy major behind (Sirius
 * ideas, no constants taken), and rule of the square (Weiss 3e95de9 PassedSquare,
 * vendor/cpw/pages/Rule_of_the_Square.wiki).
 * Features: Passed_Pawn, Tarrasch_Rule, Rule_of_the_Square.
 */
@inline function passers(cached: bool, us: i32, mine: u64, occ: u64, theirKing: i32): i32 {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const enemy = bb[t];
  const ourAtt = attacked[us];
  const theirAtt = attacked[them];
  const enemyNoPieces = (enemy ^ bb[t | KING] ^ bb[t | PAWN]) == 0;
  const enemyToMove = side == them ? 1 : 0;
  let v = 0;
  let b = mine;
  do {
    const s = <i32>ctz(b);
    const here = bit(s);
    const stop = up(here, us);
    const cell = ((stop & occ ? 0 : 2) + (stop & theirAtt ? 0 : 1)) * 8 + relRank(s, us);
    v += cached ? PASSED_ADVANCE_S[cell] : S(PASSED_ADVANCE_MG[cell], PASSED_ADVANCE_EG[cell]);
    if (stop & ourAtt) v += S(PASSED_DEFENDED_STOP_MG, PASSED_DEFENDED_STOP_EG);
    const ahead = FORWARD[(us << 6) + s];
    if (!((ahead | here) & (enemy | theirAtt))) v += S(PASSED_SAFE_PATH_MG, PASSED_SAFE_PATH_EG);
    const behindFile = FORWARD[(them << 6) + s];
    if (behindFile & bb[o | ROOK]) v += S(PASSED_ROOK_BEHIND_MG, PASSED_ROOK_BEHIND_EG);
    if (behindFile & (bb[t | ROOK] | bb[t | QUEEN])) v += S(PASSED_ENEMY_ROOK_BEHIND_MG, PASSED_ENEMY_ROOK_BEHIND_EG);
    if (enemyNoPieces) {
      const promoSq = us == 0 ? 56 + (s & 7) : s & 7;
      if (min(5, 7 - relRank(s, us)) < <i32>DIST[(theirKing << 6) | promoSq] - enemyToMove) v += S(0, PASSED_SQUARE_EG);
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

@inline function pieceTermsBody(cached: bool, wk: i32, bk: i32, pawns: u64, phase: i32): i32 {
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
  zoneWeight[0] = 0;
  zoneWeight[1] = 0;

  const wOutpost = ((<u64>0xffffff) << 24) & ~spanOf[1];
  const bOutpost = ((<u64>0xffffff) << 16) & ~spanOf[0];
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
  let v = knights(cached, 0, wk, bk, wOutpost);
  v -= knights(cached, 1, bk, wk, bOutpost);
  v += bishops(cached, 0, occ, pawns, wBlocked, wOutpost);
  v -= bishops(cached, 1, occ, pawns, bBlocked, bOutpost);
  v += rooks(cached, 0, occ, wk);
  v -= rooks(cached, 1, occ, bk);
  v += queens(cached, 0, occ);
  v -= queens(cached, 1, occ);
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
  if (phase >= 18) {
    const blockedCap = min(<i32>popcnt((wp << 8) & (bp | bpAtt2)) + <i32>popcnt((bp >> 8) & (wp | wpAtt2)), 9);
    v += space(0, blockedCap);
    v -= space(1, blockedCap);
  }
  const wPass = passedOf[0];
  if (wPass) v += cached ? passersCached(0, wPass, occ, bk) : passersScratch(0, wPass, occ, bk);
  const bPass = passedOf[1];
  if (bPass) v -= cached ? passersCached(1, bPass, occ, wk) : passersScratch(1, bPass, occ, wk);
  v += threats(0, occ);
  v -= threats(1, occ);
  v += kingSafety(0, occ, wk);
  v -= kingSafety(1, occ, bk);
  return v;
}

/** the terms above as a packed sum, White's view, with king safety's halves in kingSafetyMg and kingSafetyEg */
export function pieceTerms(wk: i32, bk: i32, pawns: u64, phase: i32): i32 {
  return pieceTermsBody(true, wk, bk, pawns, phase);
}

/** the same recomputed directly from params.ts, for evaluateScratch() and the tuner */
export function pieceTermsScratch(wk: i32, bk: i32, pawns: u64, phase: i32): i32 {
  return pieceTermsBody(false, wk, bk, pawns, phase);
}
