/**
 * Attack-map evaluation trace for `eval detail` / `eval json`: knights, bishops, rooks, queens, mobility,
 * passed-pawn advance, threats, and king safety, plus `analyzePosition()` which orchestrates the full HCE breakdown
 * matching `evaluateScratch()` to the exact engine unit.
 * Features: Evaluation, Mobility, Outposts, Passed_Pawn, King_Safety#Attacking_King_Zone.
 */
import { BISHOP, FILE_A, KING, KNIGHT, PAWN, QUEEN, ROOK } from "../../core/constants";
import { bb, side } from "../../core/position";
import { KING_ATT, KNIGHT_ATT, bishopAttacks, bit, rookAttacks } from "../../core/tables";
import {
  CENTER,
  CENTRAL_FILES,
  LONG_DIAGONALS,
  M_BISHOP_BAD_PAWNS,
  M_BISHOP_LONG_DIAGONAL,
  M_BISHOP_OUTPOST,
  M_BISHOP_PAIR,
  M_BISHOP_XRAY_PAWNS,
  M_DEFENDED_PASSER_STOP,
  M_ENEMY_ROOK_BEHIND_PASSER,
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
  M_PIECE_PAWN_COUNT,
  M_QUEEN_THREAT,
  M_ROOK_BEHIND_PASSER,
  M_ROOK_BY_LESSER_THREAT,
  M_ROOK_OPEN_FILE,
  M_ROOK_QUEEN_FILE,
  M_ROOK_SEMI_OPEN_FILE,
  M_SAFE_PASSER_PATH,
  M_UNSTOPPABLE_PASSER,
  M_WEAK_PAWN_THREAT,
  PHASE_MAX,
  T_BISHOPS,
  T_KING_SAFETY,
  T_KNIGHTS,
  T_MOBILITY,
  T_PASSED,
  T_QUEENS,
  T_ROOKS,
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
  exSafetyEg,
  exSafetyMg,
  exSpan,
  exZoneAtts,
  exZoneCnt,
  exZoneSrc,
  exZoneWtEg,
  exZoneWtMg,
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
import { FORWARD } from "./pawns";
import {
  BISHOP_RAYS,
  KING_AREA,
  KING_FLANK,
  KS_MAX_MG,
  KS_SHIFT_EG,
  KS_SHIFT_MG,
  LONG_DIAG_CLEAR,
  ROOK_RAYS,
} from "./pieces";

// ---------------------------------------------------------------- piece loops

function analyzeKnights(us: i32, outpostMask: u64, ownP: i32, eneP: i32): void {
  const o = us << 3;
  exAttBy[o | KNIGHT] = 0;
  let pieces = bb[o | KNIGHT];
  if (!pieces) return;
  const allP = pieces;
  const ppMg = PIECE_OWN_PAWN_MG[0] * ownP + PIECE_ENE_PAWN_MG[0] * eneP;
  const ppEg = PIECE_OWN_PAWN_EG[0] * ownP + PIECE_ENE_PAWN_EG[0] * eneP;
  let cnt = 0;
  let outMask: u64 = 0, outMg = 0, outEg = 0;
  let behMask: u64 = 0, behMg = 0, behEg = 0;
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = KNIGHT_ATT[s];
    exRecordAttack(us, KNIGHT, s, att, SAFETY_KNIGHT_MG, SAFETY_KNIGHT_EG);
    let tMg = ppMg;
    let tEg = ppEg;
    cnt++;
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
  if (ppMg != 0 || ppEg != 0) addMotif(M_PIECE_PAWN_COUNT, us, T_KNIGHTS, allP, ppMg * cnt, ppEg * cnt);
  if (outMask) addMotif(M_KNIGHT_OUTPOST, us, T_KNIGHTS, outMask, outMg, outEg);
  if (behMask) addMotif(M_MINOR_BEHIND_PAWN, us, T_KNIGHTS, behMask, behMg, behEg);
}

function analyzeBishops(us: i32, occ: u64, pawns: u64, blockedOwn: u64, outpostMask: u64, ownP: i32, eneP: i32): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  exAttBy[o | BISHOP] = 0;
  let pieces = bb[o | BISHOP];
  if (!pieces) return;
  const allB = pieces;
  const ppMg = PIECE_OWN_PAWN_MG[1] * ownP + PIECE_ENE_PAWN_MG[1] * eneP;
  const ppEg = PIECE_OWN_PAWN_EG[1] * ownP + PIECE_ENE_PAWN_EG[1] * eneP;
  let cnt = 0;
  const seen = occ ^ (pieces | bb[o | QUEEN]);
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
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = bishopAttacks(s, seen);
    exRecordAttack(us, BISHOP, s, att, SAFETY_BISHOP_MG, SAFETY_BISHOP_EG);
    let tMg = ppMg;
    let tEg = ppEg;
    cnt++;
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
  if (ppMg != 0 || ppEg != 0) addMotif(M_PIECE_PAWN_COUNT, us, T_BISHOPS, allB, ppMg * cnt, ppEg * cnt);
  if (badMask) addMotif(M_BISHOP_BAD_PAWNS, us, T_BISHOPS, badMask, badMg, badEg);
  if (xrMask) addMotif(M_BISHOP_XRAY_PAWNS, us, T_BISHOPS, xrMask, xrMg, xrEg);
  if (outMask) addMotif(M_BISHOP_OUTPOST, us, T_BISHOPS, outMask, outMg, outEg);
  if (behMask) addMotif(M_MINOR_BEHIND_PAWN, us, T_BISHOPS, behMask, behMg, behEg);
  if (ldMask) addMotif(M_BISHOP_LONG_DIAGONAL, us, T_BISHOPS, ldMask, ldMg, ldEg);
}

function analyzeRooks(us: i32, occ: u64, ownP: i32, eneP: i32): void {
  const o = us << 3;
  const t = (us ^ 1) << 3;
  exAttBy[o | ROOK] = 0;
  let pieces = bb[o | ROOK];
  if (!pieces) return;
  const allR = pieces;
  const eneQueens = bb[t | QUEEN];
  const ppMg = PIECE_OWN_PAWN_MG[2] * ownP + PIECE_ENE_PAWN_MG[2] * eneP;
  const ppEg = PIECE_OWN_PAWN_EG[2] * ownP + PIECE_ENE_PAWN_EG[2] * eneP;
  let cnt = 0;
  const seen = occ ^ (pieces | bb[o | QUEEN]);
  let openMask: u64 = 0, openMg = 0, openEg = 0;
  let semiMask: u64 = 0, semiMg = 0, semiEg = 0;
  let qfMask: u64 = 0, qfMg = 0, qfEg = 0;
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const file = FILE_A << <u64>(s & 7);
    const att = rookAttacks(s, seen);
    exRecordAttack(us, ROOK, s, att, SAFETY_ROOK_MG, SAFETY_ROOK_EG);
    let tMg = ppMg;
    let tEg = ppEg;
    cnt++;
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
    if (file & eneQueens) {
      qfMask |= b;
      qfMg += ROOK_QUEEN_FILE_MG;
      qfEg += ROOK_QUEEN_FILE_EG;
      tMg += ROOK_QUEEN_FILE_MG;
      tEg += ROOK_QUEEN_FILE_EG;
    }
    const n = <i32>popcnt(att & exMobArea[us]);
    const mMg = MOB_ROOK_MG[n];
    const mEg = MOB_ROOK_EG[n];
    sqMobMg[s] = mMg;
    sqMobEg[s] = mEg;
    sqMobCnt[s] = n;
    sqTermMg[s] += tMg;
    sqTermEg[s] += tEg;
    addTerm(T_ROOKS, us, tMg, tEg);
    addTerm(T_MOBILITY, us, mMg, mEg);
    pieces &= pieces - 1;
  } while (pieces);
  if (ppMg != 0 || ppEg != 0) addMotif(M_PIECE_PAWN_COUNT, us, T_ROOKS, allR, ppMg * cnt, ppEg * cnt);
  if (openMask) addMotif(M_ROOK_OPEN_FILE, us, T_ROOKS, openMask, openMg, openEg);
  if (semiMask) addMotif(M_ROOK_SEMI_OPEN_FILE, us, T_ROOKS, semiMask, semiMg, semiEg);
  if (qfMask) addMotif(M_ROOK_QUEEN_FILE, us, T_ROOKS, qfMask, qfMg, qfEg);
}

function analyzeQueens(us: i32, occ: u64, ownP: i32, eneP: i32): void {
  const o = us << 3;
  exAttBy[o | QUEEN] = 0;
  let pieces = bb[o | QUEEN];
  if (!pieces) return;
  const allQ = pieces;
  const ppMg = PIECE_OWN_PAWN_MG[3] * ownP + PIECE_ENE_PAWN_MG[3] * eneP;
  const ppEg = PIECE_OWN_PAWN_EG[3] * ownP + PIECE_ENE_PAWN_EG[3] * eneP;
  let cnt = 0;
  do {
    const s = <i32>ctz(pieces);
    const att = bishopAttacks(s, occ) | rookAttacks(s, occ);
    exRecordAttack(us, QUEEN, s, att, SAFETY_QUEEN_MG, SAFETY_QUEEN_EG);
    const n = <i32>popcnt(att & exMobArea[us]);
    const mMg = MOB_QUEEN_MG[n];
    const mEg = MOB_QUEEN_EG[n];
    sqMobMg[s] = mMg;
    sqMobEg[s] = mEg;
    sqMobCnt[s] = n;
    sqTermMg[s] += ppMg;
    sqTermEg[s] += ppEg;
    addTerm(T_QUEENS, us, ppMg, ppEg);
    addTerm(T_MOBILITY, us, mMg, mEg);
    cnt++;
    pieces &= pieces - 1;
  } while (pieces);
  if (ppMg != 0 || ppEg != 0) addMotif(M_PIECE_PAWN_COUNT, us, T_QUEENS, allQ, ppMg * cnt, ppEg * cnt);
}

// ---------------------------------------------------------------- passers, threats and king safety

function analyzePassers(us: i32, mine: u64, occ: u64, theirKing: i32): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const enemy = bb[t];
  const ourAtt = exAtt[us];
  const theirAtt = exAtt[them];
  const ownMajors = bb[o | ROOK] | bb[o | QUEEN];
  const enemyMajors = bb[t | ROOK] | bb[t | QUEEN];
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
    const r = relRank(s, us);
    const rw = r - 1;
    const ahead = FORWARD[(us << 6) + s];
    const behindFile = FORWARD[(them << 6) + s];
    const behindOcc = behindFile & occ;
    let clearOwnMaj = false;
    let clearEneMaj = false;
    if (behindOcc) {
      const nearBit = bit(us == 0 ? 63 - <i32>clz(behindOcc) : <i32>ctz(behindOcc));
      clearOwnMaj = (nearBit & ownMajors) != 0;
      clearEneMaj = (nearBit & enemyMajors) != 0;
    }
    const stopTheirAtt = (stop & theirAtt) != 0 || clearEneMaj;
    const cell = ((stop & occ ? 0 : 2) + (stopTheirAtt ? 0 : 1)) * 8 + r;
    let tMg = PASSED_ADVANCE_MG[cell];
    let tEg = PASSED_ADVANCE_EG[cell];
    advMg += tMg;
    advEg += tEg;
    if (rw) {
      if (stop & occ) {
        if (stop & bb[o]) {
          const bm = PASSED_OWN_BLOCKED_MG * rw;
          const be = PASSED_OWN_BLOCKED_EG * rw;
          advMg += bm;
          advEg += be;
          tMg += bm;
          tEg += be;
        }
      } else if ((stop & ourAtt) != 0 || clearOwnMaj) {
        const dm = (stopTheirAtt ? PASSED_DEFENDED_STOP_ATT_MG : PASSED_DEFENDED_STOP_SAFE_MG) * rw;
        const de = (stopTheirAtt ? PASSED_DEFENDED_STOP_ATT_EG : PASSED_DEFENDED_STOP_SAFE_EG) * rw;
        defMask |= here;
        defMg += dm;
        defEg += de;
        tMg += dm;
        tEg += de;
      }
      if ((ahead ^ stop) & enemy) {
        const am = PASSED_AHEAD_ENEMY_MG * rw;
        const ae = PASSED_AHEAD_ENEMY_EG * rw;
        advMg += am;
        advEg += ae;
        tMg += am;
        tEg += ae;
      }
      if (!clearEneMaj && !((ahead | here) & (enemy | theirAtt))) {
        const pm = PASSED_SAFE_PATH_MG * rw;
        const pe = PASSED_SAFE_PATH_EG * rw;
        pathMask |= here;
        pathMg += pm;
        pathEg += pe;
        tMg += pm;
        tEg += pe;
      }
    }
    if (behindFile & bb[o | ROOK]) {
      rbMask |= here;
      rbMg += PASSED_ROOK_BEHIND_MG;
      rbEg += PASSED_ROOK_BEHIND_EG;
      tMg += PASSED_ROOK_BEHIND_MG;
      tEg += PASSED_ROOK_BEHIND_EG;
    }
    if (behindFile & enemyMajors) {
      erbMask |= here;
      erbMg += PASSED_ENEMY_ROOK_BEHIND_MG;
      erbEg += PASSED_ENEMY_ROOK_BEHIND_EG;
      tMg += PASSED_ENEMY_ROOK_BEHIND_MG;
      tEg += PASSED_ENEMY_ROOK_BEHIND_EG;
    }
    if (enemyNoPieces) {
      const promoSq = us == 0 ? 56 + (s & 7) : s & 7;
      if (min(5, 7 - r) < <i32>DIST[(theirKing << 6) | promoSq] - enemyToMove) {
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

  const weakCnt = <i32>popcnt(weak & exKArea[us]);
  const qChk = <i32>popcnt(queenChecks & safe);
  const rChk = <i32>popcnt(rookChecks & safe);
  const bChk = <i32>popcnt(bishopChecks & safe);
  const nChk = <i32>popcnt(knightChecks & safe);
  const checks = (knightChecks | bishopChecks | rookChecks | queenChecks) & notThem;
  const unsafeChk = <i32>popcnt(checks & ~safe);
  const flankDef = <i32>popcnt(ours1 & flank);
  const flankDef2 = <i32>popcnt(ours2 & flank);

  let mg = exZoneWtMg[us] + exSafetyMg[us] + SAFETY_OFFSET_MG;
  mg += SAFETY_ATTACK_MG * exZoneAtts[us] + SAFETY_WEAK_MG * weakCnt;
  if (!enemyQueens) mg += SAFETY_NO_QUEEN_MG;
  mg += SAFETY_CHECK_QUEEN_MG * qChk + SAFETY_CHECK_ROOK_MG * rChk;
  mg += SAFETY_CHECK_BISHOP_MG * bChk + SAFETY_CHECK_KNIGHT_MG * nChk + SAFETY_UNSAFE_MG * unsafeChk;
  mg += SAFETY_FLANK_ATTACK_MG * flankAttacks + SAFETY_FLANK_ATTACK2_MG * flankAttacks2;
  mg += SAFETY_FLANK_DEFENSE_MG * flankDef + SAFETY_FLANK_DEFENSE2_MG * flankDef2;

  let eg = exZoneWtEg[us] + exSafetyEg[us] + SAFETY_OFFSET_EG;
  eg += SAFETY_ATTACK_EG * exZoneAtts[us] + SAFETY_WEAK_EG * weakCnt;
  if (!enemyQueens) eg += SAFETY_NO_QUEEN_EG;
  eg += SAFETY_CHECK_QUEEN_EG * qChk + SAFETY_CHECK_ROOK_EG * rChk;
  eg += SAFETY_CHECK_BISHOP_EG * bChk + SAFETY_CHECK_KNIGHT_EG * nChk + SAFETY_UNSAFE_EG * unsafeChk;
  eg += SAFETY_FLANK_ATTACK_EG * flankAttacks + SAFETY_FLANK_ATTACK2_EG * flankAttacks2;
  eg += SAFETY_FLANK_DEFENSE_EG * flankDef + SAFETY_FLANK_DEFENSE2_EG * flankDef2;

  const mgCapped = min(mg, KS_MAX_MG);
  const penaltyMg = mgCapped > 0 ? -((mgCapped * mgCapped) >> KS_SHIFT_MG) : 0;
  const penaltyEg = eg > 0 ? -(eg >> KS_SHIFT_EG) : 0;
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
  exZoneWtMg[0] = 0;
  exZoneWtMg[1] = 0;
  exZoneWtEg[0] = 0;
  exZoneWtEg[1] = 0;
  exZoneSrc[0] = 0;
  exZoneSrc[1] = 0;

  const wPawns = <i32>popcnt(wp) - 4;
  const bPawns = <i32>popcnt(bp) - 4;
  const wOutpost = ((<u64>0xffffff) << 24) & ~exSpan[1];
  const bOutpost = ((<u64>0xffffff) << 16) & ~exSpan[0];
  analyzeKnights(0, wOutpost, wPawns, bPawns);
  analyzeKnights(1, bOutpost, bPawns, wPawns);
  analyzeBishops(0, occ, pawns, wBlocked, wOutpost, wPawns, bPawns);
  analyzeBishops(1, occ, pawns, bBlocked, bOutpost, bPawns, wPawns);
  analyzeRooks(0, occ, wPawns, bPawns);
  analyzeRooks(1, occ, bPawns, wPawns);
  analyzeQueens(0, occ, wPawns, bPawns);
  analyzeQueens(1, occ, bPawns, wPawns);
  if (exPassed[0]) analyzePassers(0, exPassed[0], occ, bk);
  if (exPassed[1]) analyzePassers(1, exPassed[1], occ, wk);
  analyzeThreats(0, occ);
  analyzeThreats(1, occ);
  analyzeKingSafety(0, occ, wk);
  analyzeKingSafety(1, occ, bk);

  finishScalingAndMopup(wk, bk, pawns, phase);
}
