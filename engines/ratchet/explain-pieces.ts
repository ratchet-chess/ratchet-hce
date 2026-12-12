/**
 * Attack-map evaluation trace for `eval detail` / `eval json`: knights, bishops, rooks, queens, mobility, space,
 * passed-pawn advance, threats, and king safety, plus `analyzePosition()` which orchestrates the full HCE breakdown
 * matching `evaluateScratch()` to the exact engine unit.
 * Features: Evaluation, Mobility, Outposts, Space, Passed_Pawn, King_Safety#Attacking_King_Zone.
 */
import { BISHOP, FILE_A, KING, KNIGHT, PAWN, QUEEN, ROOK } from "../../core/constants";
import { bb, castling, side } from "../../core/position";
import { KING_ATT, KNIGHT_ATT, bishopAttacks, bit, rookAttacks } from "../../core/tables";
import {
  CENTER,
  CENTRAL_FILES,
  LONG_DIAGONALS,
  M_BISHOP_BAD_PAWNS,
  M_BISHOP_KING_RING,
  M_BISHOP_LONG_DIAGONAL,
  M_BISHOP_OUTPOST,
  M_BISHOP_PAIR,
  M_BISHOP_XRAY_PAWNS,
  M_BURIED_ROOK,
  M_DEFENDED_PASSER_STOP,
  M_ENEMY_ROOK_BEHIND_PASSER,
  M_FAR_KNIGHT,
  M_FLANK_ATTACKS,
  M_KING_ZONE_ATTACK,
  M_KNIGHT_OUTPOST,
  M_MINOR_BEHIND_PAWN,
  M_MINOR_BY_MAJOR_THREAT,
  M_MINOR_BY_MINOR_THREAT,
  M_MINOR_BY_PAWN_THREAT,
  M_OVERLOADED_PIECE,
  M_PASSED_PAWN,
  M_PAWN_PUSH_THREAT,
  M_PIECE_BY_KING_THREAT,
  M_QUEEN_THREAT,
  M_ROOK_BEHIND_PASSER,
  M_ROOK_BY_LESSER_THREAT,
  M_ROOK_OPEN_FILE,
  M_ROOK_QUEEN_FILE,
  M_ROOK_SEMI_OPEN_FILE,
  M_SAFE_PASSER_PATH,
  M_TRAPPED_ROOK,
  M_UNSTOPPABLE_PASSER,
  M_WEAK_PAWN_THREAT,
  PHASE_MAX,
  T_BISHOPS,
  T_KING_SAFETY,
  T_KNIGHTS,
  T_MOBILITY,
  T_PASSED,
  T_ROOKS,
  T_SPACE,
  T_THREATS,
  addMotif,
  addTerm,
  analyzePawnsSide,
  analyzePsq,
  checkEarlyEndgame,
  exAtt,
  exAtt2,
  exAttBy,
  exBehind,
  exKArea,
  exKZone,
  exMobArea,
  exOutpostCell,
  exPassed,
  exRammed,
  exRecordAttack,
  exSafety,
  exSpan,
  exZoneAtts,
  exZoneCnt,
  exZoneSrc,
  exZoneWt,
  finishScalingAndMopup,
  motifCount,
  motifEg,
  motifId,
  motifMg,
  motifSide,
  northFill,
  resetAnalysis,
  setTracePhase,
  southFill,
  sqMobCnt,
  sqMobEg,
  sqMobMg,
  sqTermEg,
  sqTermMg,
  up,
} from "./explain-trace";
import { DARK, DIST, FILE_H, RANK_1, pawnAttacks, relRank } from "./geometry";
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
import { FORWARD } from "./pawns";
import {
  BISHOP_RAYS,
  KING_AREA,
  KING_FLANK,
  KS_DIV_EG,
  KS_DIV_MG,
  LONG_DIAG_CLEAR,
  ROOK_RAYS,
  TRAPPED_ROOK_MASK,
} from "./pieces";
import { S, egOf, mgOf } from "./score";

// ---------------------------------------------------------------- piece loops

function analyzeKnights(us: i32, ownKing: i32, theirKing: i32, outpostMask: u64): void {
  const o = us << 3;
  exAttBy[o | KNIGHT] = 0;
  let pieces = bb[o | KNIGHT];
  if (!pieces) return;
  const weight = S(SAFETY_KNIGHT_MG, SAFETY_KNIGHT_EG);
  const ownDist = ownKing << 6;
  const theirDist = theirKing << 6;
  let outMask: u64 = 0, outMg = 0, outEg = 0;
  let behMask: u64 = 0, behMg = 0, behEg = 0;
  let farMask: u64 = 0, farMg = 0, farEg = 0;
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = KNIGHT_ATT[s];
    exRecordAttack(us, KNIGHT, s, att, weight);
    let tMg = 0;
    let tEg = 0;
    if (b & outpostMask) {
      const cell = exOutpostCell(us, b);
      const mg = OUTPOST_KNIGHT_MG[cell];
      const eg = OUTPOST_KNIGHT_EG[cell];
      outMask |= b;
      outMg += mg;
      outEg += eg;
      tMg += mg;
      tEg += eg;
    }
    if (b & exBehind[us]) {
      behMask |= b;
      behMg += BEHIND_KNIGHT_MG;
      behEg += BEHIND_KNIGHT_EG;
      tMg += BEHIND_KNIGHT_MG;
      tEg += BEHIND_KNIGHT_EG;
    }
    const far = min(<i32>DIST[ownDist | s], <i32>DIST[theirDist | s]);
    if (far >= 4) {
      const mg = FAR_KNIGHT_MG[far - 4];
      const eg = FAR_KNIGHT_EG[far - 4];
      farMask |= b;
      farMg += mg;
      farEg += eg;
      tMg += mg;
      tEg += eg;
    }
    const n = <i32>popcnt(att & exMobArea[us]);
    const mMg = MOB_KNIGHT_MG[n];
    const mEg = MOB_KNIGHT_EG[n];
    sqMobMg[s] = mMg;
    sqMobEg[s] = mEg;
    sqMobCnt[s] = n;
    sqTermMg[s] += tMg;
    sqTermEg[s] += tEg;
    addTerm(T_KNIGHTS, us, tMg, tEg);
    addTerm(T_MOBILITY, us, mMg, mEg);
    pieces &= pieces - 1;
  } while (pieces);
  if (outMask) addMotif(M_KNIGHT_OUTPOST, us, T_KNIGHTS, outMask, outMg, outEg);
  if (behMask) addMotif(M_MINOR_BEHIND_PAWN, us, T_KNIGHTS, behMask, behMg, behEg);
  if (farMask) addMotif(M_FAR_KNIGHT, us, T_KNIGHTS, farMask, farMg, farEg);
}

function analyzeBishops(us: i32, occ: u64, pawns: u64, blockedOwn: u64, outpostMask: u64): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  exAttBy[o | BISHOP] = 0;
  let pieces = bb[o | BISHOP];
  if (!pieces) return;
  const allB = pieces;
  const seen = occ ^ (pieces | bb[o | QUEEN]);
  const weight = S(SAFETY_BISHOP_MG, SAFETY_BISHOP_EG);
  const blockedCentral = <i32>popcnt(blockedOwn & CENTRAL_FILES);
  const penMg = BISHOP_PAWNS_MG + BISHOP_BAD_PAWNS_MG * blockedCentral;
  const penEg = BISHOP_PAWNS_EG + BISHOP_BAD_PAWNS_EG * blockedCentral;
  if (pieces & DARK && pieces & ~DARK) {
    addTerm(T_BISHOPS, us, BISHOP_PAIR_MG, BISHOP_PAIR_EG);
    addMotif(M_BISHOP_PAIR, us, T_BISHOPS, allB, BISHOP_PAIR_MG, BISHOP_PAIR_EG);
  }
  let badMask: u64 = 0, badMg = 0, badEg = 0;
  let xrMask: u64 = 0, xrMg = 0, xrEg = 0;
  let outMask: u64 = 0, outMg = 0, outEg = 0;
  let behMask: u64 = 0, behMg = 0, behEg = 0;
  let ldMask: u64 = 0, ldMg = 0, ldEg = 0;
  let krMask: u64 = 0, krMg = 0, krEg = 0;
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = bishopAttacks(s, seen);
    const zone = exRecordAttack(us, BISHOP, s, att, weight);
    let tMg = 0;
    let tEg = 0;
    const shade = b & DARK ? DARK : ~DARK;
    const sameP = <i32>popcnt(bb[o | PAWN] & shade);
    const ramP = <i32>popcnt(exRammed[us] & shade);
    const bpMg = penMg * sameP + BISHOP_RAMMED_MG * ramP;
    const bpEg = penEg * sameP + BISHOP_RAMMED_EG * ramP;
    if (bpMg != 0 || bpEg != 0) {
      badMask |= b;
      badMg += bpMg;
      badEg += bpEg;
      tMg += bpMg;
      tEg += bpEg;
    }
    const rays = BISHOP_RAYS[s];
    const xrCnt = <i32>popcnt(rays & bb[t | PAWN]);
    if (xrCnt > 0) {
      const mg = BISHOP_XRAY_PAWNS_MG * xrCnt;
      const eg = BISHOP_XRAY_PAWNS_EG * xrCnt;
      xrMask |= b;
      xrMg += mg;
      xrEg += eg;
      tMg += mg;
      tEg += eg;
    }
    if (b & outpostMask) {
      const cell = exOutpostCell(us, b);
      const mg = OUTPOST_BISHOP_MG[cell];
      const eg = OUTPOST_BISHOP_EG[cell];
      outMask |= b;
      outMg += mg;
      outEg += eg;
      tMg += mg;
      tEg += eg;
    }
    if (b & exBehind[us]) {
      behMask |= b;
      behMg += BEHIND_BISHOP_MG;
      behEg += BEHIND_BISHOP_EG;
      tMg += BEHIND_BISHOP_MG;
      tEg += BEHIND_BISHOP_EG;
    }
    if ((b & LONG_DIAGONALS & ~CENTER) != 0 && !(pawns & LONG_DIAG_CLEAR[s])) {
      ldMask |= b;
      ldMg += BISHOP_LONG_MG;
      ldEg += BISHOP_LONG_EG;
      tMg += BISHOP_LONG_MG;
      tEg += BISHOP_LONG_EG;
    }
    if (!zone && (rays & exKArea[them]) != 0) {
      if ((att & exKArea[them]) != 0 || (bishopAttacks(s, pawns) & exKArea[them]) != 0) {
        krMask |= b;
        krMg += BISHOP_KING_RING_MG;
        krEg += BISHOP_KING_RING_EG;
        tMg += BISHOP_KING_RING_MG;
        tEg += BISHOP_KING_RING_EG;
      }
    }
    const n = <i32>popcnt(att & exMobArea[us]);
    const mMg = MOB_BISHOP_MG[n];
    const mEg = MOB_BISHOP_EG[n];
    sqMobMg[s] = mMg;
    sqMobEg[s] = mEg;
    sqMobCnt[s] = n;
    sqTermMg[s] += tMg;
    sqTermEg[s] += tEg;
    addTerm(T_BISHOPS, us, tMg, tEg);
    addTerm(T_MOBILITY, us, mMg, mEg);
    pieces &= pieces - 1;
  } while (pieces);
  if (badMask) addMotif(M_BISHOP_BAD_PAWNS, us, T_BISHOPS, badMask, badMg, badEg);
  if (xrMask) addMotif(M_BISHOP_XRAY_PAWNS, us, T_BISHOPS, xrMask, xrMg, xrEg);
  if (outMask) addMotif(M_BISHOP_OUTPOST, us, T_BISHOPS, outMask, outMg, outEg);
  if (behMask) addMotif(M_MINOR_BEHIND_PAWN, us, T_BISHOPS, behMask, behMg, behEg);
  if (ldMask) addMotif(M_BISHOP_LONG_DIAGONAL, us, T_BISHOPS, ldMask, ldMg, ldEg);
  if (krMask) addMotif(M_BISHOP_KING_RING, us, T_BISHOPS, krMask, krMg, krEg);
}

function analyzeRooks(us: i32, occ: u64, kingSq: i32): void {
  const o = us << 3;
  const t = (us ^ 1) << 3;
  exAttBy[o | ROOK] = 0;
  let pieces = bb[o | ROOK];
  if (!pieces) return;
  const seen = occ ^ (pieces | bb[o | QUEEN]);
  const trappedMask = TRAPPED_ROOK_MASK[o | (kingSq & 7)];
  const weight = S(SAFETY_ROOK_MG, SAFETY_ROOK_EG);
  let openMask: u64 = 0, openMg = 0, openEg = 0;
  let semiMask: u64 = 0, semiMg = 0, semiEg = 0;
  let qfMask: u64 = 0, qfMg = 0, qfEg = 0;
  let trapMask: u64 = 0, trapMg = 0, trapEg = 0;
  let burMask: u64 = 0, burMg = 0, burEg = 0;
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const file = FILE_A << <u64>(s & 7);
    const att = rookAttacks(s, seen);
    exRecordAttack(us, ROOK, s, att, weight);
    let tMg = 0;
    let tEg = 0;
    if (!(file & bb[o | PAWN])) {
      if (file & bb[t | PAWN]) {
        semiMask |= b;
        semiMg += ROOK_FILE_MG[0];
        semiEg += ROOK_FILE_EG[0];
        tMg += ROOK_FILE_MG[0];
        tEg += ROOK_FILE_EG[0];
      } else {
        openMask |= b;
        openMg += ROOK_FILE_MG[1];
        openEg += ROOK_FILE_EG[1];
        tMg += ROOK_FILE_MG[1];
        tEg += ROOK_FILE_EG[1];
      }
    }
    if (file & bb[t | QUEEN]) {
      qfMask |= b;
      qfMg += ROOK_QUEEN_FILE_MG;
      qfEg += ROOK_QUEEN_FILE_EG;
      tMg += ROOK_QUEEN_FILE_MG;
      tEg += ROOK_QUEEN_FILE_EG;
    }
    const n = <i32>popcnt(att & exMobArea[us]);
    const mMg = MOB_ROOK_MG[n];
    const mEg = MOB_ROOK_EG[n];
    if ((b & trappedMask) != 0 && n <= 4) {
      if (castling & (us == 0 ? 3 : 12)) {
        trapMask |= b;
        trapMg += ROOK_TRAPPED_MG;
        trapEg += ROOK_TRAPPED_EG;
        tMg += ROOK_TRAPPED_MG;
        tEg += ROOK_TRAPPED_EG;
      } else {
        burMask |= b;
        burMg += ROOK_BURIED_MG;
        burEg += ROOK_BURIED_EG;
        tMg += ROOK_BURIED_MG;
        tEg += ROOK_BURIED_EG;
      }
    }
    sqMobMg[s] = mMg;
    sqMobEg[s] = mEg;
    sqMobCnt[s] = n;
    sqTermMg[s] += tMg;
    sqTermEg[s] += tEg;
    addTerm(T_ROOKS, us, tMg, tEg);
    addTerm(T_MOBILITY, us, mMg, mEg);
    pieces &= pieces - 1;
  } while (pieces);
  if (openMask) addMotif(M_ROOK_OPEN_FILE, us, T_ROOKS, openMask, openMg, openEg);
  if (semiMask) addMotif(M_ROOK_SEMI_OPEN_FILE, us, T_ROOKS, semiMask, semiMg, semiEg);
  if (qfMask) addMotif(M_ROOK_QUEEN_FILE, us, T_ROOKS, qfMask, qfMg, qfEg);
  if (trapMask) addMotif(M_TRAPPED_ROOK, us, T_ROOKS, trapMask, trapMg, trapEg);
  if (burMask) addMotif(M_BURIED_ROOK, us, T_ROOKS, burMask, burMg, burEg);
}

function analyzeQueens(us: i32, occ: u64): void {
  const o = us << 3;
  exAttBy[o | QUEEN] = 0;
  let pieces = bb[o | QUEEN];
  if (!pieces) return;
  const weight = S(SAFETY_QUEEN_MG, SAFETY_QUEEN_EG);
  do {
    const s = <i32>ctz(pieces);
    const att = bishopAttacks(s, occ) | rookAttacks(s, occ);
    exRecordAttack(us, QUEEN, s, att, weight);
    const n = <i32>popcnt(att & exMobArea[us]);
    const mMg = MOB_QUEEN_MG[n];
    const mEg = MOB_QUEEN_EG[n];
    sqMobMg[s] = mMg;
    sqMobEg[s] = mEg;
    sqMobCnt[s] = n;
    addTerm(T_MOBILITY, us, mMg, mEg);
    pieces &= pieces - 1;
  } while (pieces);
}

// ---------------------------------------------------------------- space, passers, threats and king safety

function analyzeSpace(us: i32, blockedCap: i32): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const mask: u64 = us == 0 ? 0x000000003c3c3c00 : 0x003c3c3c00000000;
  const ownPawns = bb[o | PAWN];
  const safe = mask & ~(ownPawns | exAttBy[t | PAWN]);
  let behind = ownPawns;
  behind |= us == 0 ? behind >> 8 : behind << 8;
  behind |= us == 0 ? behind >> 16 : behind << 16;
  const bonus = <i32>popcnt(safe) + <i32>popcnt(behind & safe & ~exAtt[them]);
  const weight = <i32>popcnt(bb[o]) - 3 + blockedCap;
  if (weight <= 0) return;
  const factor = bonus * weight * weight;
  const smg = SPACE_MG >= 0 ? (SPACE_MG * factor) >> 10 : -((-SPACE_MG * factor) >> 10);
  const seg = SPACE_EG >= 0 ? (SPACE_EG * factor) >> 10 : -((-SPACE_EG * factor) >> 10);
  addTerm(T_SPACE, us, smg, seg);
}

function analyzePassers(us: i32, mine: u64, occ: u64, theirKing: i32): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const enemy = bb[t];
  const ourAtt = exAtt[us];
  const theirAtt = exAtt[them];
  const enemyNoPieces = (enemy ^ bb[t | KING] ^ bb[t | PAWN]) == 0;
  const enemyToMove = side == them ? 1 : 0;
  let advMg = 0, advEg = 0;
  let defMask: u64 = 0, defMg = 0, defEg = 0;
  let pathMask: u64 = 0, pathMg = 0, pathEg = 0;
  let rbMask: u64 = 0, rbMg = 0, rbEg = 0;
  let erbMask: u64 = 0, erbMg = 0, erbEg = 0;
  let sqMask: u64 = 0, sqEg = 0;
  let b = mine;
  do {
    const s = <i32>ctz(b);
    const here = bit(s);
    const stop = up(here, us);
    const cell = ((stop & occ ? 0 : 2) + (stop & theirAtt ? 0 : 1)) * 8 + relRank(s, us);
    let tMg = PASSED_ADVANCE_MG[cell];
    let tEg = PASSED_ADVANCE_EG[cell];
    advMg += tMg;
    advEg += tEg;
    if (stop & ourAtt) {
      defMask |= here;
      defMg += PASSED_DEFENDED_STOP_MG;
      defEg += PASSED_DEFENDED_STOP_EG;
      tMg += PASSED_DEFENDED_STOP_MG;
      tEg += PASSED_DEFENDED_STOP_EG;
    }
    const ahead = FORWARD[(us << 6) + s];
    if (!((ahead | here) & (enemy | theirAtt))) {
      pathMask |= here;
      pathMg += PASSED_SAFE_PATH_MG;
      pathEg += PASSED_SAFE_PATH_EG;
      tMg += PASSED_SAFE_PATH_MG;
      tEg += PASSED_SAFE_PATH_EG;
    }
    const behindFile = FORWARD[(them << 6) + s];
    if (behindFile & bb[o | ROOK]) {
      rbMask |= here;
      rbMg += PASSED_ROOK_BEHIND_MG;
      rbEg += PASSED_ROOK_BEHIND_EG;
      tMg += PASSED_ROOK_BEHIND_MG;
      tEg += PASSED_ROOK_BEHIND_EG;
    }
    if (behindFile & (bb[t | ROOK] | bb[t | QUEEN])) {
      erbMask |= here;
      erbMg += PASSED_ENEMY_ROOK_BEHIND_MG;
      erbEg += PASSED_ENEMY_ROOK_BEHIND_EG;
      tMg += PASSED_ENEMY_ROOK_BEHIND_MG;
      tEg += PASSED_ENEMY_ROOK_BEHIND_EG;
    }
    if (enemyNoPieces) {
      const promoSq = us == 0 ? 56 + (s & 7) : s & 7;
      if (min(5, 7 - relRank(s, us)) < <i32>DIST[(theirKing << 6) | promoSq] - enemyToMove) {
        sqMask |= here;
        sqEg += PASSED_SQUARE_EG;
        tEg += PASSED_SQUARE_EG;
      }
    }
    sqTermMg[s] += tMg;
    sqTermEg[s] += tEg;
    addTerm(T_PASSED, us, tMg, tEg);
    b &= b - 1;
  } while (b);
  for (let i = 0; i < motifCount; i++) {
    if (motifId[i] == M_PASSED_PAWN && motifSide[i] == us) {
      motifMg[i] += advMg;
      motifEg[i] += advEg;
      break;
    }
  }
  if (defMask) addMotif(M_DEFENDED_PASSER_STOP, us, T_PASSED, defMask, defMg, defEg);
  if (pathMask) addMotif(M_SAFE_PASSER_PATH, us, T_PASSED, pathMask, pathMg, pathEg);
  if (rbMask) addMotif(M_ROOK_BEHIND_PASSER, us, T_PASSED, rbMask, rbMg, rbEg);
  if (erbMask) addMotif(M_ENEMY_ROOK_BEHIND_PASSER, us, T_PASSED, erbMask, erbMg, erbEg);
  if (sqMask) addMotif(M_UNSTOPPABLE_PASSER, us, T_PASSED, sqMask, 0, sqEg);
}

function analyzeThreats(us: i32, occ: u64): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const pawns = bb[o | PAWN];
  const minors = bb[o | KNIGHT] | bb[o | BISHOP];
  const rookSet = bb[o | ROOK];
  const queenSet = bb[o | QUEEN];
  const byPawns = exAttBy[t | PAWN];
  const byMinors = exAttBy[t | KNIGHT] | exAttBy[t | BISHOP];
  const byMajors = exAttBy[t | ROOK] | exAttBy[t | QUEEN];
  const byKing = exAttBy[t | KING];
  const ours1 = exAtt[us];
  const ours2 = exAtt2[us];
  const theirs1 = exAtt[them];
  const theirs2 = exAtt2[them];

  const poor = (theirs1 & ~ours1) | (theirs2 & ~ours2 & ~exAttBy[o | PAWN]);
  const weakMinors = minors & poor;
  const overloaded = (minors | rookSet | queenSet) & ours1 & ~ours2 & theirs1 & ~theirs2;

  const third = us == 0 ? RANK_1 << 16 : RANK_1 << 40;
  const safeEmpty = ~(occ | byPawns);
  let push = up(pawns, us) & safeEmpty;
  push |= up(push & third, us) & safeEmpty;
  push &= ours1 | ~theirs1;
  const pushAttacks = pawnAttacks(push, us) & (bb[t] ^ bb[t | PAWN]) & ~exAttBy[o | PAWN];
  const byKingPoor = byKing & poor;

  let totalMg = 0;
  let totalEg = 0;
  const mWp = pawns & ~byPawns & poor;
  if (mWp) {
    const n = <i32>popcnt(mWp);
    const mg = THREAT_WEAK_PAWN_MG * n, eg = THREAT_WEAK_PAWN_EG * n;
    totalMg += mg; totalEg += eg;
    addMotif(M_WEAK_PAWN_THREAT, us, T_THREATS, mWp, mg, eg);
  }
  const mMp = minors & byPawns;
  if (mMp) {
    const n = <i32>popcnt(mMp);
    const mg = THREAT_MINOR_BY_PAWN_MG * n, eg = THREAT_MINOR_BY_PAWN_EG * n;
    totalMg += mg; totalEg += eg;
    addMotif(M_MINOR_BY_PAWN_THREAT, us, T_THREATS, mMp, mg, eg);
  }
  const mMm = minors & byMinors;
  if (mMm) {
    const n = <i32>popcnt(mMm);
    const mg = THREAT_MINOR_BY_MINOR_MG * n, eg = THREAT_MINOR_BY_MINOR_EG * n;
    totalMg += mg; totalEg += eg;
    addMotif(M_MINOR_BY_MINOR_THREAT, us, T_THREATS, mMm, mg, eg);
  }
  const mMj = weakMinors & byMajors;
  if (mMj) {
    const n = <i32>popcnt(mMj);
    const mg = THREAT_MINOR_BY_MAJOR_MG * n, eg = THREAT_MINOR_BY_MAJOR_EG * n;
    totalMg += mg; totalEg += eg;
    addMotif(M_MINOR_BY_MAJOR_THREAT, us, T_THREATS, mMj, mg, eg);
  }
  const mRl = rookSet & (byPawns | byMinors);
  if (mRl) {
    const n = <i32>popcnt(mRl);
    const mg = THREAT_ROOK_BY_LESSER_MG * n, eg = THREAT_ROOK_BY_LESSER_EG * n;
    totalMg += mg; totalEg += eg;
    addMotif(M_ROOK_BY_LESSER_THREAT, us, T_THREATS, mRl, mg, eg);
  }
  const mMk = minors & byKingPoor;
  const mRk = rookSet & byKingPoor;
  if (mMk | mRk) {
    const nM = <i32>popcnt(mMk), nR = <i32>popcnt(mRk);
    const mg = THREAT_MINOR_BY_KING_MG * nM + THREAT_ROOK_BY_KING_MG * nR;
    const eg = THREAT_MINOR_BY_KING_EG * nM + THREAT_ROOK_BY_KING_EG * nR;
    totalMg += mg; totalEg += eg;
    addMotif(M_PIECE_BY_KING_THREAT, us, T_THREATS, mMk | mRk, mg, eg);
  }
  const mQ = queenSet & theirs1;
  if (mQ) {
    const n = <i32>popcnt(mQ);
    const mg = THREAT_QUEEN_MG * n, eg = THREAT_QUEEN_EG * n;
    totalMg += mg; totalEg += eg;
    addMotif(M_QUEEN_THREAT, us, T_THREATS, mQ, mg, eg);
  }
  if (overloaded) {
    const n = <i32>popcnt(overloaded);
    const mg = THREAT_OVERLOADED_MG * n, eg = THREAT_OVERLOADED_EG * n;
    totalMg += mg; totalEg += eg;
    addMotif(M_OVERLOADED_PIECE, us, T_THREATS, overloaded, mg, eg);
  }
  if (pushAttacks) {
    const n = <i32>popcnt(pushAttacks);
    const mg = THREAT_PUSH_MG * n, eg = THREAT_PUSH_EG * n;
    totalMg += mg; totalEg += eg;
    addMotif(M_PAWN_PUSH_THREAT, us, T_THREATS, pushAttacks, mg, eg);
  }
  addTerm(T_THREATS, us, totalMg, totalEg);
}

function analyzeKingSafety(us: i32, occ: u64, kingSq: i32): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const enemyQueens = bb[t | QUEEN];
  const theirs1 = exAtt[them];
  const theirs2 = exAtt2[them];
  const flank = KING_FLANK[o + (kingSq & 7)];
  const flankAttMask = theirs1 & flank;
  const flankAttacks = <i32>popcnt(flankAttMask);
  const flankAttacks2 = <i32>popcnt(theirs2 & flank);
  const flankCnt = flankAttacks + flankAttacks2;
  const fMg = -FLANK_ATTACK_MG * flankCnt;
  const fEg = -FLANK_ATTACK_EG * flankCnt;
  addTerm(T_KING_SAFETY, us, fMg, fEg);
  if (flankCnt > 0) addMotif(M_FLANK_ATTACKS, us, T_KING_SAFETY, flankAttMask, fMg, fEg, kingSq, flankCnt);

  if (exZoneCnt[us] <= 1 - <i32>popcnt(enemyQueens)) return;

  const ours1 = exAtt[us];
  const ours2 = exAtt2[us];
  const weak = theirs1 & ~ours2 & (~ours1 | exAttBy[o | QUEEN] | exAttBy[o | KING]);
  const notThem = ~bb[t];
  const safe = notThem & (~ours1 | (weak & theirs2));
  const theirB = exAttBy[t | BISHOP];
  const theirR = exAttBy[t | ROOK];
  const theirQ = exAttBy[t | QUEEN];
  const bishopRays = ((theirB | theirQ) & notThem & BISHOP_RAYS[kingSq]) != 0 ? bishopAttacks(kingSq, occ) : 0;
  const rookRays = ((theirR | theirQ) & notThem & ROOK_RAYS[kingSq]) != 0 ? rookAttacks(kingSq, occ) : 0;
  const knightChecks = KNIGHT_ATT[kingSq] & exAttBy[t | KNIGHT];
  const bishopChecks = bishopRays & theirB;
  const rookChecks = rookRays & theirR;
  const queenChecks = (bishopRays | rookRays) & theirQ;

  let sum = exZoneWt[us] + exSafety[us] + S(SAFETY_OFFSET_MG, SAFETY_OFFSET_EG);
  sum += S(SAFETY_ATTACK_MG, SAFETY_ATTACK_EG) * exZoneAtts[us];
  sum += S(SAFETY_WEAK_MG, SAFETY_WEAK_EG) * <i32>popcnt(weak & exKArea[us]);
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
  addTerm(T_KING_SAFETY, us, penaltyMg, penaltyEg);
  if (penaltyMg != 0 || penaltyEg != 0) {
    addMotif(M_KING_ZONE_ATTACK, us, T_KING_SAFETY, exZoneSrc[us], penaltyMg, penaltyEg, kingSq, exZoneCnt[us]);
  }
}

// ---------------------------------------------------------------- full position orchestrator

/** fills all trace buffers for the current core board, matching `evaluateScratch()` to the exact engine unit */
export function analyzePosition(): void {
  resetAnalysis();
  const pawns = bb[PAWN] | bb[8 | PAWN];
  const rooks = bb[ROOK] | bb[8 | ROOK];
  const queens = bb[QUEEN] | bb[8 | QUEEN];
  const minors = bb[KNIGHT] | bb[BISHOP] | bb[8 | KNIGHT] | bb[8 | BISHOP];

  if (checkEarlyEndgame(pawns, rooks, queens, minors)) return;

  let phase = <i32>popcnt(minors) + 2 * <i32>popcnt(rooks) + 4 * <i32>popcnt(queens);
  if (phase > PHASE_MAX) phase = PHASE_MAX;
  setTracePhase(phase);

  const wk = <i32>ctz(bb[KING]);
  const bk = <i32>ctz(bb[8 | KING]);
  analyzePsq(wk, bk);

  const wp = bb[PAWN];
  const bp = bb[8 | PAWN];
  const wAtt0 = pawnAttacks(wp, 0);
  const bAtt0 = pawnAttacks(bp, 1);
  exSpan[0] = northFill(wAtt0);
  exSpan[1] = southFill(bAtt0);
  analyzePawnsSide(0, wk, bk, wAtt0, bAtt0);
  analyzePawnsSide(1, bk, wk, bAtt0, wAtt0);

  const occ = bb[0] | bb[8];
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
  exAttBy[PAWN] = wpAtt;
  exAttBy[8 | PAWN] = bpAtt;
  exAttBy[KING] = wkAtt;
  exAttBy[8 | KING] = bkAtt;
  exAtt[0] = wpAtt | wkAtt;
  exAtt2[0] = wpAtt & wkAtt;
  exAtt[1] = bpAtt | bkAtt;
  exAtt2[1] = bpAtt & bkAtt;
  const wBlocked = wp & (occ >> 8);
  const bBlocked = bp & (occ << 8);
  exMobArea[0] = ~(bpAtt | bit(wk) | wBlocked | (wp & ((RANK_1 << 8) | (RANK_1 << 16))));
  exMobArea[1] = ~(wpAtt | bit(bk) | bBlocked | (bp & ((RANK_1 << 40) | (RANK_1 << 48))));
  const ramW = wp & (bp >> 8);
  exRammed[0] = ramW;
  exRammed[1] = ramW << 8;
  exBehind[0] = pawns >> 8;
  exBehind[1] = pawns << 8;
  const wArea = KING_AREA[wk];
  const bArea = KING_AREA[64 + bk];
  exKArea[0] = wArea;
  exKArea[1] = bArea;
  exKZone[0] = wArea & ~wpAtt2;
  exKZone[1] = bArea & ~bpAtt2;
  exZoneAtts[1] = <i32>popcnt(wpAtt & bArea);
  exZoneAtts[0] = <i32>popcnt(bpAtt & wArea);
  exZoneCnt[0] = 0;
  exZoneCnt[1] = 0;
  exZoneWt[0] = 0;
  exZoneWt[1] = 0;
  exZoneSrc[0] = 0;
  exZoneSrc[1] = 0;

  const wOutpost = ((<u64>0xffffff) << 24) & ~exSpan[1];
  const bOutpost = ((<u64>0xffffff) << 16) & ~exSpan[0];
  analyzeKnights(0, wk, bk, wOutpost);
  analyzeKnights(1, bk, wk, bOutpost);
  analyzeBishops(0, occ, pawns, wBlocked, wOutpost);
  analyzeBishops(1, occ, pawns, bBlocked, bOutpost);
  analyzeRooks(0, occ, wk);
  analyzeRooks(1, occ, bk);
  analyzeQueens(0, occ);
  analyzeQueens(1, occ);
  if (phase >= 18) {
    const blockedCap = min(<i32>popcnt((wp << 8) & (bp | bpAtt2)) + <i32>popcnt((bp >> 8) & (wp | wpAtt2)), 9);
    analyzeSpace(0, blockedCap);
    analyzeSpace(1, blockedCap);
  }
  if (exPassed[0]) analyzePassers(0, exPassed[0], occ, bk);
  if (exPassed[1]) analyzePassers(1, exPassed[1], occ, wk);
  analyzeThreats(0, occ);
  analyzeThreats(1, occ);
  analyzeKingSafety(0, occ, wk);
  analyzeKingSafety(1, occ, bk);

  finishScalingAndMopup(wk, bk, pawns, phase);
}
