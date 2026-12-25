/**
 * Exact linear eval-term feature extractor and fused forward/backward trainer kernel for tools/psqt/terms-fit.ts,
 * in AssemblyScript. Reads 32-byte Viriformat .pos records, 8-byte .meta records, and optional 2-byte .eg raw
 * endgame scores inside WASM memory, extracts all linear eval terms of engines/ratchet/{pawns,pieces}.ts (and
 * optionally kb32-oppq PSQT + pawnpair-kmir + pnp-pmir + kp-filemask-full EG), evaluates live complexity()
 * and per-phase scoreK, and runs squared-error sigmoid gradient accumulation in L1-resident scratch buffers.
 *
 * `sh tools/build.sh terms-kernel` compiles this into build/terms-kernel.wasm; no engine build includes it.
 */
import { BISHOP, FILE_A, KING, KNIGHT, PAWN, QUEEN, ROOK } from "../../core/constants";
import { BETWEEN, KING_ATT, KNIGHT_ATT, bishopAttacks, bit, initTables, rookAttacks } from "../../core/tables";
import { DARK, FILE_H, RANK_1, distance, pawnAttacks, relRank } from "../../engines/ratchet/geometry";
import {
  F_BEHIND_BISHOP,
  F_BEHIND_KNIGHT,
  F_BISHOP_BAD_PAWNS,
  F_BISHOP_LONG,
  F_BISHOP_PAIR,
  F_BISHOP_PAWNS,
  F_BISHOP_RAMMED,
  F_BISHOP_XRAY_PAWNS,
  F_FLANK_ATTACK,
  F_MOB_BISHOP,
  F_MOB_KNIGHT,
  F_MOB_QUEEN,
  F_MOB_ROOK,
  F_OUTPOST_BISHOP,
  F_OUTPOST_KNIGHT,
  F_PASSED_ADVANCE,
  F_PASSED_AHEAD_ENEMY,
  F_PASSED_DEFENDED_STOP_ATT,
  F_PASSED_DEFENDED_STOP_SAFE,
  F_PASSED_ENEMY_KING_AHEAD,
  F_PASSED_ENEMY_ROOK_BEHIND,
  F_PASSED_MULTI_CONN,
  F_PASSED_MULTI_SPLIT,
  F_PASSED_OUR_KING,
  F_PASSED_OUR_KING_AHEAD,
  F_PASSED_OUR_KING_PROMO,
  F_PASSED_OWN_BLOCKED,
  F_PASSED_ROOK_BEHIND,
  F_PASSED_SAFE_PATH,
  F_PASSED_SQUARE,
  F_PASSED_THEIR_KING,
  F_PASSED_THEIR_KING_PROMO,
  F_PAWN_BACKWARD,
  F_PAWN_BACKWARD_OPEN,
  F_PAWN_BLOCKED_5,
  F_PAWN_BLOCKED_6,
  F_PAWN_CANDIDATE,
  F_PAWN_DEFENDER,
  F_PAWN_DOUBLED,
  F_PAWN_DOUBLED2,
  F_PAWN_ISOLATED,
  F_PAWN_ISOLATED_OPEN,
  F_PAWN_PASSED,
  F_PAWN_PHALANX,
  F_PIECE_ENE_PAWN,
  F_PIECE_OWN_PAWN,
  F_ROOK_FILE,
  F_ROOK_QUEEN_FILE,
  F_SHELTER,
  F_STORM,
  F_THREAT_MINOR_BY_KING,
  F_THREAT_MINOR_BY_MAJOR,
  F_THREAT_MINOR_BY_MINOR,
  F_THREAT_MINOR_BY_PAWN,
  F_THREAT_OVERLOADED,
  F_THREAT_PUSH,
  F_THREAT_QUEEN,
  F_THREAT_ROOK_BY_KING,
  F_THREAT_ROOK_BY_LESSER,
  F_THREAT_WEAK_PAWN,
  J_BUCKET,
  J_FLAT_OFF,
  J_FM_LEAF_OFF,
  J_FM_PAR_OFF,
  J_KB_OFF,
  J_KING_BASE_OFF,
  J_KING_STATE_OFF,
  J_LEAF_OFF,
  J_PNP_LEAF_OFF,
  J_PPREL_LEAF_OFF,
  J_PP_LEAF_OFF,
  J_PP_PAR_OFF,
  J_SHST9_LEAF_OFF,
  J_SHST9_PAR_OFF,
  J_STATE_OFF,
  TERM_PAIRS,
  T_MOB_PAR_OFF,
  T_SH_PAR_OFF,
  T_ST_PAR_OFF,
} from "./terms-slots";

// ---------------------------------------------------------------- static geometry tables

const CENTER: u64 = 0x0000001818000000;
const CENTRAL_FILES: u64 = (FILE_A << 2) | (FILE_A << 3) | (FILE_A << 4) | (FILE_A << 5);
const LONG_DIAGONALS: u64 = 0x8142241818244281;
const KINGSIDE: u64 = 0xf0f0f0f0f0f0f0f0;
const QUEENSIDE: u64 = ~KINGSIDE;
const PHASE_MAX = 24;
const EVAL_MAX: f32 = 15000.0;
const NO_SCORE = -32768;
const STRIDE = 640;

const FORWARD = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 128));
const SPAN = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 128));
const BISHOP_RAYS = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));
const ROOK_RAYS = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));
const LONG_DIAG_CLEAR = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));
const KING_FLANK = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 16));
const DIST = changetype<StaticArray<u8>>(memory.data(64 * 64));
const BITREV8 = changetype<StaticArray<u8>>(memory.data(256));
const REV3 = changetype<StaticArray<u8>>(memory.data(8));
const DIFF_PAIR_IDX = changetype<StaticArray<i8>>(memory.data(16));

// ---------------------------------------------------------------- per-position scratch

const bb = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 16));
const pColor = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 32));
const pType = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 32));
const pSq = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 32));
const wPawns = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
const bPawns = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
const ppOwn = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
const ppEne = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
const wPt = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
const wSq = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
const bPt = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
const bSq = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));

const passedOf = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const spanOf = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const attacked = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const attacked2 = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const attackedBy = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 16));
const mobility = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const rammed = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const behindPawn = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));

/** per-position active sparse eval-term list (pair index and signed float coefficient) */
const MAX_T_ACTIVE = 256;
const tPair = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * MAX_T_ACTIVE));
const tMg = changetype<StaticArray<f32>>(memory.data(sizeof<f32>() * MAX_T_ACTIVE));
const tEg = changetype<StaticArray<f32>>(memory.data(sizeof<f32>() * MAX_T_ACTIVE));

/** per-position split MG and EG unscaled emitted (weightIndex, value) lists */
const MAX_FEATS = 4096;
const mgIdx = changetype<StaticArray<u32>>(memory.data(sizeof<u32>() * MAX_FEATS));
const mgVal = changetype<StaticArray<f32>>(memory.data(sizeof<f32>() * MAX_FEATS));
const egIdx = changetype<StaticArray<u32>>(memory.data(sizeof<u32>() * MAX_FEATS));
const egVal = changetype<StaticArray<f32>>(memory.data(sizeof<f32>() * MAX_FEATS));

let pCount = 0;
let wKing = 0;
let bKing = 0;
let side = 0;
let tLen = 0;
let nfMg = 0;
let nfEg = 0;

@inline function pushMg(idx: i32, val: f32): void {
  const n = nfMg;
  unchecked((mgIdx[n] = <u32>idx));
  unchecked((mgVal[n] = val));
  nfMg = n + 1;
}

@inline function pushEg(idx: i32, val: f32): void {
  const n = nfEg;
  unchecked((egIdx[n] = <u32>idx));
  unchecked((egVal[n] = val));
  nfEg = n + 1;
}

/** exact continuous/piecewise float equivalent of eval.ts `eg + complexity(eg, pawns)` */
@inline function applyComplexity(x: f32, c: f32): f32 {
  if (x > 0.0) {
    const v = x + c;
    return v > 0.0 ? v : 0.0;
  }
  if (x < 0.0) {
    const v = x - c;
    return v < 0.0 ? v : 0.0;
  }
  return 0.0;
}

/** compact qstates=2 layout constants (matches tools/psqt/records.ts compactLayout(2)) */
const Q2_STRIDE_0 = 544;
const Q2_STRIDE_1 = 608;
const Q2_ENE_OFF = 304;

@inline function kbQ0Buckets(layoutId: i32): i32 {
  return layoutId == 2 ? 28 : 32;
}

@inline function kbBucket(layoutId: i32, qs: i32, relKingSq: i32): i32 {
  const mir = (relKingSq & 7) >= 4 ? relKingSq ^ 7 : relKingSq;
  const r = mir >> 3;
  const maxR = qs == 0 ? (layoutId == 2 ? 6 : 7) : layoutId == 1 ? 2 : layoutId == 2 ? 1 : 7;
  return ((r > maxR ? maxR : r) << 2) | (mir & 3);
}

export function base(): usize {
  return __heap_base;
}

export function init(): void {
  initTables();
  for (let s = 0; s < 64; s++) {
    const f = s & 7;
    const r = s >> 3;
    let w: u64 = 0;
    let b: u64 = 0;
    for (let rr = r + 1; rr < 8; rr++) w |= (<u64>1) << <u64>(rr * 8 + f);
    for (let rr = r - 1; rr >= 0; rr--) b |= (<u64>1) << <u64>(rr * 8 + f);
    FORWARD[s] = w;
    FORWARD[64 + s] = b;
    const sideFiles = (f > 0 ? FILE_A << <u64>(f - 1) : 0) | (f < 7 ? FILE_A << <u64>(f + 1) : 0);
    let wAhead: u64 = 0;
    let bAhead: u64 = 0;
    for (let rr = r + 1; rr < 8; rr++) wAhead |= (<u64>0xff) << <u64>(rr * 8);
    for (let rr = r - 1; rr >= 0; rr--) bAhead |= (<u64>0xff) << <u64>(rr * 8);
    SPAN[s] = sideFiles & wAhead;
    SPAN[64 + s] = sideFiles & bAhead;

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
    for (let t = 0; t < 64; t++) DIST[(s << 6) | t] = <u8>distance(s, t);
  }
  for (let x = 0; x < 256; x++) {
    let r = 0;
    for (let i = 0; i < 8; i++) if ((x >> i) & 1) r |= 1 << (7 - i);
    BITREV8[x] = <u8>r;
  }
  REV3[0] = 0;
  REV3[1] = 4;
  REV3[2] = 2;
  REV3[3] = 6;
  REV3[4] = 1;
  REV3[5] = 5;
  REV3[6] = 3;
  REV3[7] = 7;
  for (let f = 0; f < 8; f++) {
    const first = f <= 2 ? 0 : f <= 4 ? 2 : 4;
    const files = (FILE_A | (FILE_A << 1) | (FILE_A << 2) | (FILE_A << 3)) << <u64>first;
    KING_FLANK[f] = files & 0x000000ffffffffff;
    KING_FLANK[8 + f] = files & 0xffffffffff000000;
  }
  let kPair = 0;
  for (let a = 0; a < 4; a++) {
    for (let b = 0; b < 4; b++) {
      DIFF_PAIR_IDX[a * 4 + b] = <i8>(a < b ? kPair++ : -1);
    }
  }
}

// ---------------------------------------------------------------- board decode & eval-term extraction

@inline function up(b: u64, us: i32): u64 {
  return us == 0 ? b << 8 : b >> 8;
}

@inline function rankDistance(pawns: u64, us: i32, kingRank: i32): i32 {
  if (!pawns) return 7;
  return us == 0 ? (<i32>ctz(pawns) >> 3) - kingRank : kingRank - ((63 - <i32>clz(pawns)) >> 3);
}

@inline function pushBoth(pair: i32, coef: i32): void {
  if (coef == 0) return;
  const n = tLen;
  const f = <f32>coef;
  unchecked((tPair[n] = pair));
  unchecked((tMg[n] = f));
  unchecked((tEg[n] = f));
  tLen = n + 1;
}

@inline function pushEgOnly(pair: i32, coef: i32): void {
  if (coef == 0) return;
  const n = tLen;
  unchecked((tPair[n] = pair));
  unchecked((tMg[n] = 0.0));
  unchecked((tEg[n] = <f32>coef));
  tLen = n + 1;
}

function unpackRecord(recPtr: usize): void {
  for (let i = 0; i < 16; i++) unchecked((bb[i] = 0));
  let occ = load<u64>(recPtr);
  let count = 0;
  while (occ) {
    const s = <i32>ctz(occ);
    occ &= occ - 1;
    const byte = <i32>load<u8>(recPtr + 8 + <usize>(count >> 1));
    const nibble = (count & 1) != 0 ? byte >> 4 : byte & 15;
    const color = nibble >> 3;
    const type = nibble & 7;
    const m = bit(s);
    const o = color << 3;
    unchecked((bb[o] |= m));
    unchecked((bb[o | (type + 1)] |= m));
    unchecked((pColor[count] = color));
    unchecked((pType[count] = type));
    unchecked((pSq[count] = s));
    if (type == 5) {
      if (color == 0) wKing = s;
      else bKing = s;
    }
    count++;
  }
  pCount = count;
  side = <i32>(load<u8>(recPtr + 24) >> 7);
}

function extractPawnsSide(
  us: i32,
  ours: u64,
  theirs: u64,
  ourAtt: u64,
  theirAtt: u64,
  ourAtt2: u64,
  theirAtt2: u64,
  ourKing: i32,
  theirKing: i32,
): void {
  const them = us ^ 1;
  const sign = us == 0 ? 1 : -1;

  let span: u64 = 0;
  let b = ours;
  while (b) {
    span |= unchecked(SPAN[(us << 6) + <i32>ctz(b)]);
    b &= b - 1;
  }
  unchecked((spanOf[us] = span));

  let isolated: u64 = 0;
  for (let f = 0; f < 8; f++) {
    const file = FILE_A << <u64>f;
    const neighbors = ((file >> 1) & ~FILE_H) | ((file << 1) & ~FILE_A);
    if (!(neighbors & ours)) isolated |= ours & file;
  }

  pushBoth(F_PAWN_DOUBLED, sign * <i32>popcnt(ours & (ours << 8)));
  pushBoth(F_PAWN_DOUBLED2, sign * <i32>popcnt(ours & (ours << 16)));

  const blocked = ours & (us == 0 ? theirs >> 8 : theirs << 8);
  if (blocked) {
    const r5 = us == 0 ? RANK_1 << 32 : RANK_1 << 24;
    const r6 = us == 0 ? RANK_1 << 40 : RANK_1 << 16;
    pushBoth(F_PAWN_BLOCKED_5, sign * <i32>popcnt(blocked & r5));
    pushBoth(F_PAWN_BLOCKED_6, sign * <i32>popcnt(blocked & r6));
  }

  const stops = us == 0 ? ours << 8 : ours >> 8;
  const stuck = stops & theirAtt & ~span;
  const backward = (us == 0 ? stuck >> 8 : stuck << 8) & ~isolated;
  if (isolated | backward) {
    let closed: u64 = 0;
    b = theirs;
    while (b) {
      closed |= unchecked(FORWARD[(them << 6) + <i32>ctz(b)]);
      b &= b - 1;
    }
    if (isolated) {
      pushBoth(F_PAWN_ISOLATED, sign * <i32>popcnt(isolated & closed));
      pushBoth(F_PAWN_ISOLATED_OPEN, sign * <i32>popcnt(isolated & ~closed));
    }
    if (backward) {
      pushBoth(F_PAWN_BACKWARD, sign * <i32>popcnt(backward & closed));
      pushBoth(F_PAWN_BACKWARD_OPEN, sign * <i32>popcnt(backward & ~closed));
    }
  }

  let phalanx = ours & ((ours >> 1) & ~FILE_H);
  while (phalanx) {
    const r = relRank(<i32>ctz(phalanx), us);
    if (r >= 1 && r <= 6) pushBoth(F_PAWN_PHALANX + (r - 1), sign);
    phalanx &= phalanx - 1;
  }
  let defenders = ours & pawnAttacks(ours, them);
  while (defenders) {
    const r = relRank(<i32>ctz(defenders), us);
    if (r >= 1 && r <= 5) pushBoth(F_PAWN_DEFENDER + (r - 1), sign);
    defenders &= defenders - 1;
  }

  let passed: u64 = 0;
  const ourKingBit = bit(ourKing);
  const theirKingBit = bit(theirKing);
  b = ours;
  while (b) {
    const s = <i32>ctz(b);
    const path = unchecked(FORWARD[(us << 6) + s]);
    if (!(path & (ours | theirs))) {
      const r = relRank(s, us);
      if (!(unchecked(SPAN[(us << 6) + s]) & theirs)) {
        if (r >= 1 && r <= 6) {
          const rw = r - 1;
          const stopSq = us == 0 ? s + 8 : s - 8;
          pushBoth(F_PAWN_PASSED + rw, sign);
          pushBoth(F_PASSED_OUR_KING + rw, sign * min(distance(ourKing, stopSq), 5));
          pushBoth(F_PASSED_THEIR_KING + rw, sign * min(distance(theirKing, stopSq), 5));
          if (rw) {
            const promoSq = us == 0 ? 56 + (s & 7) : s & 7;
            pushBoth(F_PASSED_OUR_KING_PROMO, sign * distance(ourKing, promoSq) * rw);
            pushBoth(F_PASSED_THEIR_KING_PROMO, sign * distance(theirKing, promoSq) * rw);
            if (ourKingBit & path) pushBoth(F_PASSED_OUR_KING_AHEAD, sign * rw);
            if (theirKingBit & path) pushBoth(F_PASSED_ENEMY_KING_AHEAD, sign * rw);
          }
        }
        passed |= bit(s);
      } else if (!(path & theirAtt & ~ourAtt) && !(path & theirAtt2 & ~ourAtt2)) {
        if (r >= 1 && r <= 5) pushBoth(F_PAWN_CANDIDATE + (r - 1), sign);
      }
    }
    b &= b - 1;
  }
  if (passed & (passed - 1)) {
    const pFiles = fileMaskOf(passed);
    pushBoth(pFiles & (pFiles << 1) ? F_PASSED_MULTI_CONN : F_PASSED_MULTI_SPLIT, sign);
  }
  unchecked((passedOf[us] = passed));

  const shOurs = ours & ~theirAtt;
  const shTheirs = theirs & ~ourAtt;
  const kingFile = ourKing & 7;
  const kingRank = ourKing >> 3;
  const ahead: u64 = us == 0 ? <u64>-1 << <u64>(kingRank * 8) : <u64>-1 >> <u64>((7 - kingRank) * 8);
  for (let f = max(kingFile - 1, 0), last = min(kingFile + 1, 7); f <= last; f++) {
    const file = (FILE_A << <u64>f) & ahead;
    const ownDist = rankDistance(shOurs & file, us, kingRank);
    const theirDist = rankDistance(shTheirs & file, us, kingRank);
    const onKing = f == kingFile ? 1 : 0;
    const sh = (onKing << 6) | (f << 3) | ownDist;
    pushBoth(F_SHELTER + sh, sign);
    const blockedFile = theirDist != 7 && ownDist == theirDist - 1 ? 1 : 0;
    const ef = f < 7 - f ? f : 7 - f;
    const st = (blockedFile << 5) | (ef << 3) | theirDist;
    pushBoth(F_STORM + st, sign);
  }
}

@inline function recordAtt(us: i32, type: i32, att: u64): void {
  const prev = unchecked(attacked[us]);
  unchecked((attacked2[us] |= att & prev));
  unchecked((attacked[us] = prev | att));
  unchecked((attackedBy[(us << 3) | type] |= att));
}

@inline function outpostCell(us: i32, b: u64): i32 {
  const outside = (b & (FILE_A | FILE_H)) != 0 ? 2 : 0;
  return outside + ((b & unchecked(attackedBy[(us << 3) | PAWN])) != 0 ? 1 : 0);
}

function extractKnights(us: i32, outpostMask: u64, ownP: i32, eneP: i32): void {
  const o = us << 3;
  const sign = us == 0 ? 1 : -1;
  unchecked((attackedBy[o | KNIGHT] = 0));
  let pieces = unchecked(bb[o | KNIGHT]);
  if (!pieces) return;
  const cnt = <i32>popcnt(pieces);
  pushBoth(F_PIECE_OWN_PAWN, sign * cnt * ownP);
  pushBoth(F_PIECE_ENE_PAWN, sign * cnt * eneP);
  const mob = unchecked(mobility[us]);
  const beh = unchecked(behindPawn[us]);
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = unchecked(KNIGHT_ATT[s]);
    recordAtt(us, KNIGHT, att);
    if (b & outpostMask) pushBoth(F_OUTPOST_KNIGHT + outpostCell(us, b), sign);
    if (b & beh) pushBoth(F_BEHIND_KNIGHT, sign);
    const n = <i32>popcnt(att & mob);
    pushBoth(F_MOB_KNIGHT + n, sign);
    pieces &= pieces - 1;
  } while (pieces);
}

function extractBishops(
  us: i32,
  occ: u64,
  pawns: u64,
  blockedOwn: u64,
  outpostMask: u64,
  ownP: i32,
  eneP: i32,
): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const sign = us == 0 ? 1 : -1;
  unchecked((attackedBy[o | BISHOP] = 0));
  let pieces = unchecked(bb[o | BISHOP]);
  if (!pieces) return;
  const cnt = <i32>popcnt(pieces);
  pushBoth(F_PIECE_OWN_PAWN + 1, sign * cnt * ownP);
  pushBoth(F_PIECE_ENE_PAWN + 1, sign * cnt * eneP);
  const seen = occ ^ (pieces | unchecked(bb[o | QUEEN]));
  const blockedCentral = <i32>popcnt(blockedOwn & CENTRAL_FILES);
  const ownPawns = unchecked(bb[o | PAWN]);
  const theirPawns = unchecked(bb[t | PAWN]);
  const ram = unchecked(rammed[us]);
  const beh = unchecked(behindPawn[us]);
  const mob = unchecked(mobility[us]);
  if ((pieces & DARK) != 0 && (pieces & ~DARK) != 0) pushBoth(F_BISHOP_PAIR, sign);
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = bishopAttacks(s, seen);
    recordAtt(us, BISHOP, att);
    const shade = (b & DARK) != 0 ? DARK : ~DARK;
    const ownShade = <i32>popcnt(ownPawns & shade);
    pushBoth(F_BISHOP_PAWNS, sign * ownShade);
    if (blockedCentral) pushBoth(F_BISHOP_BAD_PAWNS, sign * blockedCentral * ownShade);
    pushBoth(F_BISHOP_RAMMED, sign * <i32>popcnt(ram & shade));
    const rays = unchecked(BISHOP_RAYS[s]);
    pushBoth(F_BISHOP_XRAY_PAWNS, sign * <i32>popcnt(rays & theirPawns));
    if (b & outpostMask) pushBoth(F_OUTPOST_BISHOP + outpostCell(us, b), sign);
    if (b & beh) pushBoth(F_BEHIND_BISHOP, sign);
    if ((b & LONG_DIAGONALS & ~CENTER) != 0 && !(pawns & unchecked(LONG_DIAG_CLEAR[s]))) {
      pushBoth(F_BISHOP_LONG, sign);
    }
    const n = <i32>popcnt(att & mob);
    pushBoth(F_MOB_BISHOP + n, sign);
    pieces &= pieces - 1;
  } while (pieces);
}

function extractRooks(us: i32, occ: u64, ownP: i32, eneP: i32): void {
  const o = us << 3;
  const t = (us ^ 1) << 3;
  const sign = us == 0 ? 1 : -1;
  unchecked((attackedBy[o | ROOK] = 0));
  let pieces = unchecked(bb[o | ROOK]);
  if (!pieces) return;
  const cnt = <i32>popcnt(pieces);
  pushBoth(F_PIECE_OWN_PAWN + 2, sign * cnt * ownP);
  pushBoth(F_PIECE_ENE_PAWN + 2, sign * cnt * eneP);
  const eneQueens = unchecked(bb[t | QUEEN]);
  const seen = occ ^ (pieces | unchecked(bb[o | QUEEN]));
  const ownPawns = unchecked(bb[o | PAWN]);
  const theirPawns = unchecked(bb[t | PAWN]);
  const mob = unchecked(mobility[us]);
  do {
    const s = <i32>ctz(pieces);
    const file = FILE_A << <u64>(s & 7);
    const att = rookAttacks(s, seen);
    recordAtt(us, ROOK, att);
    if (!(file & ownPawns)) {
      const open = (file & theirPawns) != 0 ? 0 : 1;
      pushBoth(F_ROOK_FILE + open, sign);
    }
    if (file & eneQueens) pushBoth(F_ROOK_QUEEN_FILE, sign);
    const n = <i32>popcnt(att & mob);
    pushBoth(F_MOB_ROOK + n, sign);
    pieces &= pieces - 1;
  } while (pieces);
}

function extractQueens(us: i32, occ: u64, ownP: i32, eneP: i32): void {
  const o = us << 3;
  const sign = us == 0 ? 1 : -1;
  unchecked((attackedBy[o | QUEEN] = 0));
  let pieces = unchecked(bb[o | QUEEN]);
  if (!pieces) return;
  const cnt = <i32>popcnt(pieces);
  pushBoth(F_PIECE_OWN_PAWN + 3, sign * cnt * ownP);
  pushBoth(F_PIECE_ENE_PAWN + 3, sign * cnt * eneP);
  const mob = unchecked(mobility[us]);
  do {
    const s = <i32>ctz(pieces);
    const att = bishopAttacks(s, occ) | rookAttacks(s, occ);
    recordAtt(us, QUEEN, att);
    const n = <i32>popcnt(att & mob);
    pushBoth(F_MOB_QUEEN + n, sign);
    pieces &= pieces - 1;
  } while (pieces);
}

function extractPassers(us: i32, mine: u64, occ: u64, theirKing: i32): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const sign = us == 0 ? 1 : -1;
  const enemy = unchecked(bb[t]);
  const ourAtt = unchecked(attacked[us]);
  const theirAtt = unchecked(attacked[them]);
  const enemyNoPieces = (enemy ^ unchecked(bb[t | KING]) ^ unchecked(bb[t | PAWN])) == 0;
  const enemyToMove = side == them ? 1 : 0;
  const ownRooks = unchecked(bb[o | ROOK]);
  const ownMajors = ownRooks | unchecked(bb[o | QUEEN]);
  const enemyMajors = unchecked(bb[t | ROOK]) | unchecked(bb[t | QUEEN]);
  let b = mine;
  do {
    const s = <i32>ctz(b);
    const here = bit(s);
    const stop = up(here, us);
    const r = relRank(s, us);
    const rw = r - 1;
    const ahead = unchecked(FORWARD[(us << 6) + s]);
    const behindFile = unchecked(FORWARD[(them << 6) + s]);
    const behindOcc = behindFile & occ;
    let clearOwnMaj = false;
    let clearEneMaj = false;
    if (behindOcc) {
      const nearBit = bit(us == 0 ? 63 - <i32>clz(behindOcc) : <i32>ctz(behindOcc));
      clearOwnMaj = (nearBit & ownMajors) != 0;
      clearEneMaj = (nearBit & enemyMajors) != 0;
    }
    const stopTheirAtt = (stop & theirAtt) != 0 || clearEneMaj;
    const cell = (((stop & occ) != 0 ? 0 : 2) + (stopTheirAtt ? 0 : 1)) * 8 + r;
    // row 0 (blocked and unsafe) is fixed at 0 in params.ts
    if (cell >= 8 && r >= 1 && r <= 6) pushBoth(F_PASSED_ADVANCE + cell, sign);
    if (rw) {
      if (stop & occ) {
        if (stop & unchecked(bb[o])) pushBoth(F_PASSED_OWN_BLOCKED, sign * rw);
      } else if ((stop & ourAtt) != 0 || clearOwnMaj) {
        pushBoth(stopTheirAtt ? F_PASSED_DEFENDED_STOP_ATT : F_PASSED_DEFENDED_STOP_SAFE, sign * rw);
      }
      if ((ahead ^ stop) & enemy) pushBoth(F_PASSED_AHEAD_ENEMY, sign * rw);
      if (!clearEneMaj && !((ahead | here) & (enemy | theirAtt))) pushBoth(F_PASSED_SAFE_PATH, sign * rw);
    }
    if (behindFile & ownRooks) pushBoth(F_PASSED_ROOK_BEHIND, sign);
    if (behindFile & enemyMajors) pushBoth(F_PASSED_ENEMY_ROOK_BEHIND, sign);
    if (enemyNoPieces) {
      const promoSq = us == 0 ? 56 + (s & 7) : s & 7;
      if (min(5, 7 - r) < <i32>unchecked(DIST[(theirKing << 6) | promoSq]) - enemyToMove) {
        pushEgOnly(F_PASSED_SQUARE, sign);
      }
    }
    b &= b - 1;
  } while (b);
}

function extractThreats(us: i32, occ: u64): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const sign = us == 0 ? 1 : -1;
  const pawns = unchecked(bb[o | PAWN]);
  const minors = unchecked(bb[o | KNIGHT]) | unchecked(bb[o | BISHOP]);
  const rookSet = unchecked(bb[o | ROOK]);
  const queenSet = unchecked(bb[o | QUEEN]);
  const byPawns = unchecked(attackedBy[t | PAWN]);
  const byMinors = unchecked(attackedBy[t | KNIGHT]) | unchecked(attackedBy[t | BISHOP]);
  const byMajors = unchecked(attackedBy[t | ROOK]) | unchecked(attackedBy[t | QUEEN]);
  const byKing = unchecked(attackedBy[t | KING]);
  const ours1 = unchecked(attacked[us]);
  const ours2 = unchecked(attacked2[us]);
  const theirs1 = unchecked(attacked[them]);
  const theirs2 = unchecked(attacked2[them]);
  const ourPawnAtt = unchecked(attackedBy[o | PAWN]);

  const poor = (theirs1 & ~ours1) | (theirs2 & ~ours2 & ~ourPawnAtt);
  const weakMinors = minors & poor;
  const overloaded = (minors | rookSet | queenSet) & ours1 & ~ours2 & theirs1 & ~theirs2;

  const third = us == 0 ? RANK_1 << 16 : RANK_1 << 40;
  const safeEmpty = ~(occ | byPawns);
  let push = up(pawns, us) & safeEmpty;
  push |= up(push & third, us) & safeEmpty;
  push &= ours1 | ~theirs1;
  const pushAttacks = pawnAttacks(push, us) & (unchecked(bb[t]) ^ unchecked(bb[t | PAWN])) & ~ourPawnAtt;
  const byKingPoor = byKing & poor;

  pushBoth(F_THREAT_WEAK_PAWN, sign * <i32>popcnt(pawns & ~byPawns & poor));
  pushBoth(F_THREAT_MINOR_BY_PAWN, sign * <i32>popcnt(minors & byPawns));
  pushBoth(F_THREAT_MINOR_BY_MINOR, sign * <i32>popcnt(minors & byMinors));
  pushBoth(F_THREAT_MINOR_BY_MAJOR, sign * <i32>popcnt(weakMinors & byMajors));
  pushBoth(F_THREAT_ROOK_BY_LESSER, sign * <i32>popcnt(rookSet & (byPawns | byMinors)));
  pushBoth(F_THREAT_MINOR_BY_KING, sign * <i32>popcnt(minors & byKingPoor));
  pushBoth(F_THREAT_ROOK_BY_KING, sign * <i32>popcnt(rookSet & byKingPoor));
  pushBoth(F_THREAT_QUEEN, sign * <i32>popcnt(queenSet & theirs1));
  pushBoth(F_THREAT_OVERLOADED, sign * <i32>popcnt(overloaded));
  pushBoth(F_THREAT_PUSH, sign * <i32>popcnt(pushAttacks));
}

function extractFlank(us: i32, kingSq: i32): void {
  const them = us ^ 1;
  const flank = unchecked(KING_FLANK[(us << 3) + (kingSq & 7)]);
  const cnt = <i32>popcnt(unchecked(attacked[them]) & flank) + <i32>popcnt(unchecked(attacked2[them]) & flank);
  // pieces.ts adds S(-FLANK_ATTACK_MG, -FLANK_ATTACK_EG) * cnt for White and subtracts for Black
  pushBoth(F_FLANK_ATTACK, us == 0 ? -cnt : cnt);
}

/** extracts all linear eval terms for the already-unpacked board */
function extractTerms(): void {
  tLen = 0;

  const wp = unchecked(bb[PAWN]);
  const bp = unchecked(bb[8 | PAWN]);
  const pawns = wp | bp;
  const wL = (wp << 7) & ~FILE_H;
  const wR = (wp << 9) & ~FILE_A;
  const bL = (bp >> 9) & ~FILE_H;
  const bR = (bp >> 7) & ~FILE_A;
  const wpAtt = wL | wR;
  const bpAtt = bL | bR;
  const wpAtt2 = wL & wR;
  const bpAtt2 = bL & bR;

  extractPawnsSide(0, wp, bp, wpAtt, bpAtt, wpAtt2, bpAtt2, wKing, bKing);
  extractPawnsSide(1, bp, wp, bpAtt, wpAtt, bpAtt2, wpAtt2, bKing, wKing);

  const occ = unchecked(bb[0]) | unchecked(bb[8]);
  const wkAtt = unchecked(KING_ATT[wKing]);
  const bkAtt = unchecked(KING_ATT[bKing]);
  unchecked((attackedBy[PAWN] = wpAtt));
  unchecked((attackedBy[8 | PAWN] = bpAtt));
  unchecked((attackedBy[KING] = wkAtt));
  unchecked((attackedBy[8 | KING] = bkAtt));
  unchecked((attacked[0] = wpAtt | wkAtt));
  unchecked((attacked2[0] = wpAtt & wkAtt));
  unchecked((attacked[1] = bpAtt | bkAtt));
  unchecked((attacked2[1] = bpAtt & bkAtt));

  const wBlocked = wp & (occ >> 8);
  const bBlocked = bp & (occ << 8);
  unchecked((mobility[0] = ~(bpAtt | bit(wKing) | wBlocked | (wp & ((RANK_1 << 8) | (RANK_1 << 16))))));
  unchecked((mobility[1] = ~(wpAtt | bit(bKing) | bBlocked | (bp & ((RANK_1 << 40) | (RANK_1 << 48))))));
  const ramW = wp & (bp >> 8);
  unchecked((rammed[0] = ramW));
  unchecked((rammed[1] = ramW << 8));
  unchecked((behindPawn[0] = pawns >> 8));
  unchecked((behindPawn[1] = pawns << 8));

  const wPawns = <i32>popcnt(wp) - 4;
  const bPawns = <i32>popcnt(bp) - 4;
  const wOutpost = ((<u64>0xffffff) << 24) & ~unchecked(spanOf[1]);
  const bOutpost = ((<u64>0xffffff) << 16) & ~unchecked(spanOf[0]);

  extractKnights(0, wOutpost, wPawns, bPawns);
  extractKnights(1, bOutpost, bPawns, wPawns);
  extractBishops(0, occ, pawns, wBlocked, wOutpost, wPawns, bPawns);
  extractBishops(1, occ, pawns, bBlocked, bOutpost, bPawns, wPawns);
  extractRooks(0, occ, wPawns, bPawns);
  extractRooks(1, occ, bPawns, wPawns);
  extractQueens(0, occ, wPawns, bPawns);
  extractQueens(1, occ, bPawns, wPawns);

  const wPass = unchecked(passedOf[0]);
  if (wPass) extractPassers(0, wPass, occ, bKing);
  const bPass = unchecked(passedOf[1]);
  if (bPass) extractPassers(1, bPass, occ, wKing);
  extractThreats(0, occ);
  extractThreats(1, occ);
  extractFlank(0, wKing);
  extractFlank(1, bKing);
}

/** verification export: unpacks one 32-byte record and writes exact dense mg/eg feature vectors and curMg/curEg */
export function extractFeatures(
  recPtr: usize,
  outMgPtr: usize,
  outEgPtr: usize,
  outCurPtr: usize,
  curTermsPtr: usize,
): void {
  memory.fill(outMgPtr, 0, <usize>TERM_PAIRS << 2);
  memory.fill(outEgPtr, 0, <usize>TERM_PAIRS << 2);
  unpackRecord(recPtr);
  extractTerms();
  let curMg: f32 = 0.0;
  let curEg: f32 = 0.0;
  for (let i = 0; i < tLen; i++) {
    const p = unchecked(tPair[i]);
    const fm = unchecked(tMg[i]);
    const fe = unchecked(tEg[i]);
    const mp = outMgPtr + (<usize>p << 2);
    const ep = outEgPtr + (<usize>p << 2);
    store<f32>(mp, load<f32>(mp) + fm);
    store<f32>(ep, load<f32>(ep) + fe);
    curMg += fm * load<f32>(curTermsPtr + (<usize>(p * 2) << 2));
    curEg += fe * load<f32>(curTermsPtr + (<usize>(p * 2 + 1) << 2));
  }
  store<f32>(outCurPtr, curMg);
  store<f32>(outCurPtr + 4, curEg);
}

// ---------------------------------------------------------------- joint PSQT (qstates=2) + pawnpair-kmir helpers

@inline function compactOffQ2(qs: i32, cls: i32, sq: i32): i32 {
  const isEne = cls >= 5;
  const type = isEne ? cls - 5 : cls;
  const baseOff = isEne ? Q2_ENE_OFF : 0;
  if (type == 0) {
    const r = sq >> 3;
    return r == 0 || r == 7 ? -1 : baseOff + sq - 8;
  }
  if (type == 4) {
    if (isEne && qs == 0) return -1;
    return baseOff + 240 + sq;
  }
  return baseOff + 48 + (type - 1) * 64 + sq;
}

@inline function emitTermFeatures(
  hasMg: bool,
  hasEg: bool,
  touchPtr: usize,
  curTermsPtr: usize,
  curOut: usize,
): void {
  let curMg: f32 = 0.0;
  let curEg: f32 = 0.0;
  for (let i = 0; i < tLen; i++) {
    const p = unchecked(tPair[i]);
    const fm = unchecked(tMg[i]);
    const fe = unchecked(tEg[i]);
    if (touchPtr != 0) {
      const tp = touchPtr + (<usize>p << 2);
      store<u32>(tp, load<u32>(tp) + 1);
    }
    if (hasMg && fm != 0.0) curMg += fm * load<f32>(curTermsPtr + (<usize>(p * 2) << 2));
    if (hasEg && fe != 0.0) curEg += fe * load<f32>(curTermsPtr + (<usize>(p * 2 + 1) << 2));

    let parBase = -1;
    if (p >= F_SHELTER && p < F_SHELTER + 128) {
      const sh = p - F_SHELTER;
      parBase = T_SH_PAR_OFF + (((sh >> 6) << 3) | (sh & 7)) * 2;
    } else if (p >= F_STORM && p < F_STORM + 64) {
      const st = p - F_STORM;
      parBase = T_ST_PAR_OFF + (((st >> 5) << 3) | (st & 7)) * 2;
    } else if (p >= F_MOB_KNIGHT && p < F_MOB_QUEEN + 28) {
      const pt = p < F_MOB_BISHOP ? 0 : p < F_MOB_ROOK ? 1 : p < F_MOB_QUEEN ? 2 : 3;
      parBase = T_MOB_PAR_OFF + pt * 2;
    }

    if (hasMg && fm != 0.0) {
      pushMg(p * 2, fm);
      if (parBase >= 0) pushMg(parBase, fm);
    }
    if (hasEg && fe != 0.0) {
      pushEg(p * 2 + 1, fe);
      if (parBase >= 0) pushEg(parBase + 1, fe);
    }
  }
  store<f32>(curOut, curMg);
  store<f32>(curOut + 4, curEg);
}

@inline function fileMaskOf(pawns: u64): i32 {
  let files = pawns | (pawns >> 8);
  files |= files >> 16;
  return <i32>((files | (files >> 32)) & 0xff);
}

/** appends endgame kp-filemask-full (king-file-shared parent + king-file leaf) features and adds present EG sum */
function emitKpFmEg(hasEg: bool, curFmEgPtr: usize, parOff: i32, leafOff: i32, curOut: usize): void {
  if (!hasEg) return;
  const wFilesRaw = unchecked(bb[PAWN]) ? fileMaskOf(unchecked(bb[PAWN])) : 0;
  const bFilesRaw = unchecked(bb[8 | PAWN]) ? fileMaskOf(unchecked(bb[8 | PAWN])) : 0;
  let sumEg: f32 = 0.0;
  for (let us = 0; us < 2; us++) {
    const sign: f32 = us == 0 ? 1.0 : -1.0;
    const ourKing = us == 0 ? wKing : bKing;
    const kFlip = (ourKing & 7) >= 4 ? 7 : 0;
    const kf = (ourKing ^ kFlip) & 7;
    const oRaw = us == 0 ? wFilesRaw : bFilesRaw;
    const eRaw = us == 0 ? bFilesRaw : wFilesRaw;
    const oM = kFlip != 0 ? <i32>unchecked(BITREV8[oRaw]) : oRaw;
    const eM = kFlip != 0 ? <i32>unchecked(BITREV8[eRaw]) : eRaw;
    const openM = ~(oM | eM) & 0xff;
    const semiM = ~oM & eM & 0xff;
    const i0 = (kf << 8) | oM;
    const i1 = ((4 | kf) << 8) | eM;
    const i2 = ((8 | kf) << 8) | openM;
    const i3 = ((12 | kf) << 8) | semiM;
    const fmEg =
      <i32>load<i16>(curFmEgPtr + (<usize>i0 << 1)) +
      <i32>load<i16>(curFmEgPtr + (<usize>i1 << 1)) +
      <i32>load<i16>(curFmEgPtr + (<usize>i2 << 1)) +
      <i32>load<i16>(curFmEgPtr + (<usize>i3 << 1));
    if (us == 0) sumEg += <f32>fmEg;
    else sumEg -= <f32>fmEg;
    pushEg(parOff + oM, sign);
    pushEg(parOff + 256 + eM, sign);
    pushEg(parOff + 512 + openM, sign);
    pushEg(parOff + 768 + semiM, sign);
    pushEg(leafOff + i0, sign);
    pushEg(leafOff + i1, sign);
    pushEg(leafOff + i2, sign);
    pushEg(leafOff + i3, sign);
  }
  store<f32>(curOut + 4, load<f32>(curOut + 4) + sumEg);
}

/** appends compact PP_REL v2 (1,632 entries: OO_SAME, OO_DIFF, net antisymmetric OE_DIFF) features and cur sum */
function emitPpRel(
  hasMg: bool,
  hasEg: bool,
  ooOnly: bool,
  curPpRelMgPtr: usize,
  curPpRelEgPtr: usize,
  curOut: usize,
): void {
  let nW = 0;
  let nB = 0;
  for (let j = 0; j < pCount; j++) {
    const type = unchecked(pType[j]);
    if (type < 1 || type > 4) continue;
    if (unchecked(pColor[j]) == 0) {
      unchecked((wPt[nW] = type - 1));
      unchecked((wSq[nW++] = unchecked(pSq[j])));
    } else {
      unchecked((bPt[nB] = type - 1));
      unchecked((bSq[nB++] = unchecked(pSq[j])));
    }
  }
  if (nW + nB < 2) return;
  let sumMg: i32 = 0;
  let sumEg: i32 = 0;

  for (let us = 0; us < 2; us++) {
    const nO = us == 0 ? nW : nB;
    if (nO < 2) continue;
    const sgI = us == 0 ? 1 : -1;
    const sgF: f32 = us == 0 ? 1.0 : -1.0;
    const vflip = us == 0 ? 0 : 56;
    for (let i = 0; i < nO; i++) {
      const ti = us == 0 ? unchecked(wPt[i]) : unchecked(bPt[i]);
      const si = (us == 0 ? unchecked(wSq[i]) : unchecked(bSq[i])) ^ vflip;
      const ri = si >> 3;
      const fi = si & 7;
      for (let j = i + 1; j < nO; j++) {
        const tj = us == 0 ? unchecked(wPt[j]) : unchecked(bPt[j]);
        if (ti == tj && ti == 3) continue;
        const sj = (us == 0 ? unchecked(wSq[j]) : unchecked(bSq[j])) ^ vflip;
        let slot: i32;
        if (ti == tj) {
          slot = ti * 64 + abs((sj >> 3) - ri) * 8 + abs((sj & 7) - fi);
        } else {
          const a = ti < tj ? ti : tj;
          const b = ti < tj ? tj : ti;
          const sa = ti < tj ? si : sj;
          const sb = ti < tj ? sj : si;
          slot =
            192 +
            (<i32>unchecked(DIFF_PAIR_IDX[a * 4 + b])) * 120 +
            ((sb >> 3) - (sa >> 3) + 7) * 8 +
            abs((sb & 7) - (sa & 7));
        }
        const lBase = J_PPREL_LEAF_OFF + slot * 2;
        if (hasMg) {
          sumMg += sgI * <i32>load<i16>(curPpRelMgPtr + (<usize>slot << 1));
          pushMg(lBase, sgF);
        }
        if (hasEg) {
          sumEg += sgI * <i32>load<i16>(curPpRelEgPtr + (<usize>slot << 1));
          pushEg(lBase + 1, sgF);
        }
      }
    }
  }

  if (!ooOnly && nW > 0 && nB > 0) {
    for (let i = 0; i < nW; i++) {
      const tW = unchecked(wPt[i]);
      const sW = unchecked(wSq[i]);
      const rW = sW >> 3;
      const fW = sW & 7;
      for (let j = 0; j < nB; j++) {
        const tB = unchecked(bPt[j]);
        if (tW == tB) continue;
        const sB = unchecked(bSq[j]);
        const dr = (sB >> 3) - rW + 7;
        const df = abs((sB & 7) - fW);
        const a = tW < tB ? tW : tB;
        const b = tW < tB ? tB : tW;
        const slot = 912 + (<i32>unchecked(DIFF_PAIR_IDX[a * 4 + b])) * 120 + dr * 8 + df;
        const sgI = tW < tB ? 1 : -1;
        const sgF: f32 = tW < tB ? 1.0 : -1.0;
        const lBase = J_PPREL_LEAF_OFF + slot * 2;
        if (hasMg) {
          sumMg += sgI * <i32>load<i16>(curPpRelMgPtr + (<usize>slot << 1));
          pushMg(lBase, sgF);
        }
        if (hasEg) {
          sumEg += sgI * <i32>load<i16>(curPpRelEgPtr + (<usize>slot << 1));
          pushEg(lBase + 1, sgF);
        }
      }
    }
  }

  store<f32>(curOut, load<f32>(curOut) + <f32>sumMg);
  store<f32>(curOut + 4, load<f32>(curOut + 4) + <f32>sumEg);
}

/** appends 3x3 king-pawn shield + storm bitmask (shared parent + flank-bucket leaf) features and cur sum */
function emitShSt9(
  hasMg: bool,
  hasEg: bool,
  curShMgPtr: usize,
  curShEgPtr: usize,
  curStMgPtr: usize,
  curStEgPtr: usize,
  curOut: usize,
): void {
  const wp = unchecked(bb[PAWN]);
  const bp = unchecked(bb[8 | PAWN]);
  let sumMg: i32 = 0;
  let sumEg: i32 = 0;
  for (let us = 0; us < 2; us++) {
    const ourKing = us == 0 ? wKing : bKing;
    const relK = us == 0 ? ourKing : ourKing ^ 56;
    if (relK >> 3 > 2) continue;
    const kFlip = (relK & 7) >= 4 ? 7 : 0;
    const kf = (relK ^ kFlip) & 7;
    const f0 = kf == 0 ? 0 : kf - 1;
    const flankOff = kf <= 1 ? 0 : 512;
    const rawStart = kFlip == 0 ? f0 : 5 - f0;
    const step = us == 0 ? 8 : -8;
    const rowBase = (ourKing >> 3) * 8 + rawStart;
    const ours = us == 0 ? wp : bp;
    const theirs = us == 0 ? bp : wp;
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
    const shMask = (s2 << 6) | (s1 << 3) | s0;
    const stMask = (t2 << 6) | (t1 << 3) | t0;
    const shIdx = flankOff | shMask;
    const stIdx = flankOff | stMask;
    const sgI = us == 0 ? 1 : -1;
    const sgF: f32 = us == 0 ? 1.0 : -1.0;
    if (hasMg) {
      sumMg +=
        sgI *
        (<i32>load<i16>(curShMgPtr + (<usize>shIdx << 1)) + <i32>load<i16>(curStMgPtr + (<usize>stIdx << 1)));
      pushMg(J_SHST9_PAR_OFF + shMask * 2, sgF);
      pushMg(J_SHST9_LEAF_OFF + shIdx * 2, sgF);
      pushMg(J_SHST9_PAR_OFF + 1024 + stMask * 2, sgF);
      pushMg(J_SHST9_LEAF_OFF + 2048 + stIdx * 2, sgF);
    }
    if (hasEg) {
      sumEg +=
        sgI *
        (<i32>load<i16>(curShEgPtr + (<usize>shIdx << 1)) + <i32>load<i16>(curStEgPtr + (<usize>stIdx << 1)));
      pushEg(J_SHST9_PAR_OFF + shMask * 2 + 1, sgF);
      pushEg(J_SHST9_LEAF_OFF + shIdx * 2 + 1, sgF);
      pushEg(J_SHST9_PAR_OFF + 1024 + stMask * 2 + 1, sgF);
      pushEg(J_SHST9_LEAF_OFF + 2048 + stIdx * 2 + 1, sgF);
    }
  }
  store<f32>(curOut, load<f32>(curOut) + <f32>sumMg);
  store<f32>(curOut + 4, load<f32>(curOut + 4) + <f32>sumEg);
}

/** appends kb32-oppq PSQT + pawnpair-kmir + pnp-pmir + kp-filemask-full EG + optional PP_REL v2 + ShSt9 features */
function emitJointTables(
  hasMg: bool,
  hasEg: bool,
  jointPpRel: bool,
  ppRelOoOnly: bool,
  jointShSt9: bool,
  curKbLayoutId: i32,
  fitKbLayoutId: i32,
  curPsqMgPtr: usize,
  curPsqEgPtr: usize,
  curKingMgPtr: usize,
  curKingEgPtr: usize,
  curPpOoMgPtr: usize,
  curPpOoEgPtr: usize,
  curPpOeMgPtr: usize,
  curPpOeEgPtr: usize,
  curPnpMgPtr: usize,
  curPnpEgPtr: usize,
  curFmEgPtr: usize,
  curPpRelMgPtr: usize,
  curPpRelEgPtr: usize,
  curShMgPtr: usize,
  curShEgPtr: usize,
  curStMgPtr: usize,
  curStEgPtr: usize,
  curOut: usize,
): void {
  const wQ = unchecked(bb[QUEEN]) != 0 ? 1 : 0;
  const bQ = unchecked(bb[8 | QUEEN]) != 0 ? 1 : 0;
  const curQ0Off = kbQ0Buckets(curKbLayoutId) * Q2_STRIDE_0;
  let sumMg: f32 = 0.0;
  let sumEg: f32 = 0.0;

  for (let view = 0; view < 2; view++) {
    const king = view == 0 ? wKing : bKing ^ 56;
    const mir = (king & 7) >= 4 ? 7 : 0;
    const qs = view == 0 ? bQ : wQ;
    const curBk = kbBucket(curKbLayoutId, qs, king);
    const fitBk = kbBucket(fitKbLayoutId, qs, king);
    const sign: f32 = view == 0 ? 1.0 : -1.0;

    const cBase = (qs == 0 ? 0 : curQ0Off) + curBk * (qs == 0 ? Q2_STRIDE_0 : Q2_STRIDE_1);
    const kOff = (qs << 6) + king;
    let vMg: i32 = hasMg ? <i32>load<i16>(curKingMgPtr + (<usize>kOff << 1)) : 0;
    let vEg: i32 = hasEg ? <i32>load<i16>(curKingEgPtr + (<usize>kOff << 1)) : 0;

    const kbBase = J_KB_OFF + fitBk * J_BUCKET;
    const stBase = J_STATE_OFF + qs * J_BUCKET;
    const lfBase = J_LEAF_OFF + (qs * 32 + fitBk) * J_BUCKET;

    for (let j = 0; j < pCount; j++) {
      const type = unchecked(pType[j]);
      if (type == 5) continue;
      const cls = (unchecked(pColor[j]) == view ? 0 : 5) + type;
      const sq = (view != 0 ? unchecked(pSq[j]) ^ 56 : unchecked(pSq[j])) ^ mir;
      const cOff = compactOffQ2(qs, cls, sq);
      if (cOff >= 0) {
        const idx = cBase + cOff;
        if (hasMg) vMg += <i32>load<i16>(curPsqMgPtr + (<usize>idx << 1));
        if (hasEg) vEg += <i32>load<i16>(curPsqEgPtr + (<usize>idx << 1));
      }
      const entry = cls * 64 + sq;
      if (hasMg) {
        pushMg(J_FLAT_OFF + entry, sign);
        pushMg(kbBase + entry, sign);
        pushMg(stBase + entry, sign);
        pushMg(lfBase + entry, sign);
      }
      if (hasEg) {
        const eOff = STRIDE + entry;
        pushEg(J_FLAT_OFF + eOff, sign);
        pushEg(kbBase + eOff, sign);
        pushEg(stBase + eOff, sign);
        pushEg(lfBase + eOff, sign);
      }
    }
    const kStOff = J_KING_STATE_OFF + qs * 128;
    if (hasMg) {
      pushMg(J_KING_BASE_OFF + king, sign);
      pushMg(kStOff + king, sign);
    }
    if (hasEg) {
      pushEg(J_KING_BASE_OFF + 64 + king, sign);
      pushEg(kStOff + 64 + king, sign);
    }
    if (view == 0) {
      sumMg += <f32>vMg;
      sumEg += <f32>vEg;
    } else {
      sumMg -= <f32>vMg;
      sumEg -= <f32>vEg;
    }
  }

  let nW = 0;
  let nB = 0;
  for (let j = 0; j < pCount; j++) {
    if (unchecked(pType[j]) != 0) continue;
    if (unchecked(pColor[j]) == 0) unchecked((wPawns[nW++] = unchecked(pSq[j])));
    else unchecked((bPawns[nB++] = unchecked(pSq[j])));
  }
  for (let us = 0; us < 2; us++) {
    const nOwn = us == 0 ? nW : nB;
    if (nOwn == 0) continue;
    const nEne = us == 0 ? nB : nW;
    const flip = us == 0 ? 0 : 56;
    const mirK = ((us == 0 ? wKing : bKing) & 7) >= 4 ? 7 : 0;
    const sign: f32 = us == 0 ? 1.0 : -1.0;
    const half: f32 = sign * 0.5;

    let kOwn = 0;
    for (let i = 0; i < nOwn; i++) {
      const sq = (us == 0 ? unchecked(wPawns[i]) : unchecked(bPawns[i])) ^ flip;
      const q = (sq ^ mirK) - 8;
      if (<u32>q < 48) unchecked((ppOwn[kOwn++] = q));
    }
    let kEne = 0;
    for (let i = 0; i < nEne; i++) {
      const sq = (us == 0 ? unchecked(bPawns[i]) : unchecked(wPawns[i])) ^ flip;
      const q = (sq ^ mirK) - 8;
      if (<u32>q < 48) unchecked((ppEne[kEne++] = q));
    }

    let ppMg: i32 = 0;
    let ppEg: i32 = 0;
    for (let i = 0; i < kOwn; i++) {
      const q1 = unchecked(ppOwn[i]);
      const row = q1 * 48;
      const r1 = q1 >> 3;
      const f1 = q1 & 7;
      const mirP = f1 >= 4 ? 7 : 0;
      const p1 = r1 * 4 + ((f1 ^ mirP) & 3);
      for (let j = 0; j < kOwn; j++) {
        if (i == j) continue;
        const q2 = unchecked(ppOwn[j]);
        if (i < j) {
          const idx = row + q2;
          if (hasMg) ppMg += <i32>load<i16>(curPpOoMgPtr + (<usize>idx << 1));
          if (hasEg) ppEg += <i32>load<i16>(curPpOoEgPtr + (<usize>idx << 1));
        }
        const p2 = (q2 >> 3) * 8 + ((q2 & 7) ^ mirP);
        const pBase = J_PP_PAR_OFF + (p1 * 48 + p2) * 2;
        const lBase = J_PP_LEAF_OFF + (q1 * 48 + q2) * 2;
        if (hasMg) {
          pushMg(pBase, half);
          pushMg(lBase, half);
        }
        if (hasEg) {
          pushEg(pBase + 1, half);
          pushEg(lBase + 1, half);
        }
      }
      for (let j = 0; j < kEne; j++) {
        const q2 = unchecked(ppEne[j]);
        const idx = row + q2;
        if (hasMg) ppMg += <i32>load<i16>(curPpOeMgPtr + (<usize>idx << 1));
        if (hasEg) ppEg += <i32>load<i16>(curPpOeEgPtr + (<usize>idx << 1));
        const p2 = (q2 >> 3) * 8 + ((q2 & 7) ^ mirP);
        const pBase = J_PP_PAR_OFF + (1152 + p1 * 48 + p2) * 2;
        const lBase = J_PP_LEAF_OFF + (2304 + q1 * 48 + q2) * 2;
        if (hasMg) {
          pushMg(pBase, sign);
          pushMg(lBase, sign);
        }
        if (hasEg) {
          pushEg(pBase + 1, sign);
          pushEg(lBase + 1, sign);
        }
      }
    }
    if (us == 0) {
      sumMg += <f32>ppMg;
      sumEg += <f32>ppEg;
    } else {
      sumMg -= <f32>ppMg;
      sumEg -= <f32>ppEg;
    }
  }

  // Piece x Pawn (pnp-pmir) pure spatial residual (bishop-shade parent removed so BISHOP_PAWNS owns shade)
  if (nW + nB > 0) {
    for (let j = 0; j < pCount; j++) {
      const type = unchecked(pType[j]);
      if (type < 1 || type > 4) continue;
      const us = unchecked(pColor[j]);
      const t = type - 1;
      const vflip = us == 0 ? 0 : 56;
      const sign: f32 = us == 0 ? 1.0 : -1.0;
      const relS = unchecked(pSq[j]) ^ vflip;
      const pFlip = (relS & 7) >= 4 ? 7 : 0;
      const mP = relS ^ pFlip;
      const pIdx32 = ((mP >> 3) << 2) | (mP & 3);
      let pnpMg: i32 = 0;
      let pnpEg: i32 = 0;
      for (let pIsEne = 0; pIsEne < 2; pIsEne++) {
        const useW = (us == 0 && pIsEne == 0) || (us == 1 && pIsEne == 1);
        const pN = useW ? nW : nB;
        const base32 = ((t * 2 + pIsEne) * 32 + pIdx32) * 48;
        for (let k = 0; k < pN; k++) {
          const relP = (useW ? unchecked(wPawns[k]) : unchecked(bPawns[k])) ^ vflip;
          if (relP < 8 || relP >= 56) continue;
          const mpP = (relP ^ pFlip) - 8;
          const idx = base32 + mpP;
          if (hasMg) pnpMg += <i32>load<i16>(curPnpMgPtr + (<usize>idx << 1));
          if (hasEg) pnpEg += <i32>load<i16>(curPnpEgPtr + (<usize>idx << 1));
          const lBase = J_PNP_LEAF_OFF + idx * 2;
          if (hasMg) pushMg(lBase, sign);
          if (hasEg) pushEg(lBase + 1, sign);
        }
      }
      if (us == 0) {
        sumMg += <f32>pnpMg;
        sumEg += <f32>pnpEg;
      } else {
        sumMg -= <f32>pnpMg;
        sumEg -= <f32>pnpEg;
      }
    }
  }

  store<f32>(curOut, load<f32>(curOut) + sumMg);
  store<f32>(curOut + 4, load<f32>(curOut + 4) + sumEg);
  emitKpFmEg(hasEg, curFmEgPtr, J_FM_PAR_OFF, J_FM_LEAF_OFF, curOut);
  if (jointPpRel) emitPpRel(hasMg, hasEg, ppRelOoOnly, curPpRelMgPtr, curPpRelEgPtr, curOut);
  if (jointShSt9) emitShSt9(hasMg, hasEg, curShMgPtr, curShEgPtr, curStMgPtr, curStEgPtr, curOut);
}

const curSumBuf = memory.data(8);

/**
 * Fused forward/backward step over `count` contiguous 32-byte .pos records and 8-byte .meta records in WASM memory.
 * `phaseMask`: 0 = both MG+EG, 1 = MG-only (freeze EG), 2 = EG-only (freeze MG).
 * When `egRawPtr` is non-zero, evaluates live `complexity(egRaw, pawns)` using the passed `COMPLEXITY_*` constants.
 * When `train` is true, accumulates gradients into `gradPtr` (zeroed when `zeroGrad` is true) and increments per-pair
 * touch counts in `touchPtr` (if non-zero). When `evalOutPtr` is non-zero, writes clamped predicted evals (engine
 * units) to `evalOutPtr[0..count-1]`.
 */
export function stepBatch(
  wPtr: usize,
  gradPtr: usize,
  weights: i32,
  recPtr: usize,
  metaPtr: usize,
  egRawPtr: usize,
  count: i32,
  unitsPerLogit: f32,
  scoreKPtr: usize,
  wdl: f32,
  phaseMask: i32,
  compPawns: i32,
  compFlanks: i32,
  compEndgame: i32,
  compOffset: i32,
  jointTables: bool,
  jointPpRel: bool,
  ppRelOoOnly: bool,
  jointShSt9: bool,
  fmOnly: bool,
  curKbLayoutId: i32,
  fitKbLayoutId: i32,
  train: bool,
  zeroGrad: bool,
  curTermsPtr: usize,
  curPsqMgPtr: usize,
  curPsqEgPtr: usize,
  curKingMgPtr: usize,
  curKingEgPtr: usize,
  curPpOoMgPtr: usize,
  curPpOoEgPtr: usize,
  curPpOeMgPtr: usize,
  curPpOeEgPtr: usize,
  curPnpMgPtr: usize,
  curPnpEgPtr: usize,
  curFmEgPtr: usize,
  curPpRelMgPtr: usize,
  curPpRelEgPtr: usize,
  curShMgPtr: usize,
  curShEgPtr: usize,
  curStMgPtr: usize,
  curStEgPtr: usize,
  touchPtr: usize,
  evalOutPtr: usize,
): f64 {
  if (train && zeroGrad) memory.fill(gradPtr, 0, (<usize>weights) << 2);
  const perUnit: f32 = 1.0 / unitsPerLogit;
  const allowMg = phaseMask != 2;
  const allowEg = phaseMask != 1;
  let loss: f64 = 0.0;

  for (let p = 0; p < count; p++) {
    const rp = recPtr + (<usize>p << 5);
    const mp = metaPtr + (<usize>p << 3);
    const mEval = <f32>load<i16>(mp);
    const mScale = <i32>load<i16>(mp + 2);
    const flags = <i32>load<i16>(mp + 4);
    const mResRaw = <i32>load<i16>(mp + 6);

    const phase = flags & 31;
    const whole = (flags >> 5) & 1;
    const drawn = (flags >> 6) & 1;
    const scored = (flags >> 8) & 1;
    const sampleW: f32 = mResRaw >= 0 ? 1.0 : 0.0;
    const result: f32 = mResRaw >= 0 ? <f32>mResRaw * 0.0001 : 0.5;
    let target: f32 = result;
    if (scored != 0 && wdl < 1.0) {
      const sc = <i32>load<i16>(rp + 28);
      if (sc != NO_SCORE) {
        const spc: f32 = load<f32>(scoreKPtr + (<usize>phase << 2));
        const sProb: f32 = 1.0 / (1.0 + Mathf.exp(-(<f32>sc * spc)));
        target = wdl * result + (1.0 - wdl) * sProb;
      }
    }

    let mg: f32 = 0.0;
    let eg: f32 = 0.0;
    if (drawn == 0) {
      if (phase == PHASE_MAX) {
        mg = 1.0;
        eg = 0.0;
      } else {
        const scF: f32 = <f32>mScale * (1.0 / 256.0);
        mg = (whole != 0 ? scF : 1.0) * (<f32>phase * (1.0 / <f32>PHASE_MAX));
        eg = scF * (<f32>(PHASE_MAX - phase) * (1.0 / <f32>PHASE_MAX));
      }
    }
    const emitMg: f32 = !fmOnly && allowMg ? mg : 0.0;
    const emitEg: f32 = allowEg ? eg : 0.0;

    if (drawn != 0 || (emitMg == 0.0 && emitEg == 0.0) || (evalOutPtr == 0 && mResRaw < 0)) {
      if (evalOutPtr != 0) store<f32>(evalOutPtr + (<usize>p << 2), drawn != 0 ? 0.0 : mEval);
      const pred0: f32 = 1.0 / (1.0 + Mathf.exp(-(mEval * perUnit)));
      const err0: f32 = pred0 - target;
      loss += <f64>(sampleW * err0 * err0);
      continue;
    }

    unpackRecord(rp);
    nfMg = 0;
    nfEg = 0;
    const hasMg = emitMg != 0.0;
    const hasEg = emitEg != 0.0;
    if (fmOnly) {
      store<f32>(curSumBuf, 0.0);
      store<f32>(curSumBuf + 4, 0.0);
      emitKpFmEg(hasEg, curFmEgPtr, 0, 1024, curSumBuf);
    } else {
      extractTerms();
      emitTermFeatures(hasMg, hasEg, train ? touchPtr : 0, curTermsPtr, curSumBuf);
      if (jointTables) {
        emitJointTables(
          hasMg,
          hasEg,
          jointPpRel,
          ppRelOoOnly,
          jointShSt9,
          curKbLayoutId,
          fitKbLayoutId,
          curPsqMgPtr,
          curPsqEgPtr,
          curKingMgPtr,
          curKingEgPtr,
          curPpOoMgPtr,
          curPpOoEgPtr,
          curPpOeMgPtr,
          curPpOeEgPtr,
          curPnpMgPtr,
          curPnpEgPtr,
          curFmEgPtr,
          curPpRelMgPtr,
          curPpRelEgPtr,
          curShMgPtr,
          curShEgPtr,
          curStMgPtr,
          curStEgPtr,
          curSumBuf,
        );
      }
    }

    const curMg = load<f32>(curSumBuf);
    const curEg = load<f32>(curSumBuf + 4);
    let newMgLogit: f32 = 0.0;
    if (hasMg) {
      for (let k = 0; k < nfMg; k++) {
        newMgLogit += load<f32>(wPtr + (<usize>unchecked(mgIdx[k]) << 2)) * unchecked(mgVal[k]);
      }
    }
    let newEgLogit: f32 = 0.0;
    if (hasEg) {
      for (let k = 0; k < nfEg; k++) {
        newEgLogit += load<f32>(wPtr + (<usize>unchecked(egIdx[k]) << 2)) * unchecked(egVal[k]);
      }
    }

    const dMgUnits: f32 = hasMg ? newMgLogit * unitsPerLogit - curMg : 0.0;
    const dEgRaw: f32 = hasEg ? newEgLogit * unitsPerLogit - curEg : 0.0;
    let dEgEff: f32 = dEgRaw;
    let egGradScale: f32 = 1.0;
    if (hasEg && egRawPtr != 0 && phase < PHASE_MAX) {
      const mEgRaw = <f32>load<i16>(egRawPtr + (<usize>p << 1));
      const pawns = unchecked(bb[PAWN]) | unchecked(bb[8 | PAWN]);
      const flanks = (pawns & KINGSIDE) != 0 && (pawns & QUEENSIDE) != 0 ? compFlanks : 0;
      const pure =
        (unchecked(bb[0]) ^ unchecked(bb[KING]) ^ unchecked(bb[PAWN])) == 0 &&
        (unchecked(bb[8]) ^ unchecked(bb[8 | KING]) ^ unchecked(bb[8 | PAWN])) == 0
          ? compEndgame
          : 0;
      const c = <f32>(compPawns * <i32>popcnt(pawns) + flanks + pure + compOffset);
      const egOld = applyComplexity(mEgRaw, c);
      const egRawNew = mEgRaw + dEgRaw;
      const egNew = applyComplexity(egRawNew, c);
      dEgEff = egNew - egOld;
      if (c < 0.0 && Mathf.abs(egRawNew) < -c) egGradScale = 0.0;
    }

    const evUnits: f32 = mEval + emitMg * dMgUnits + emitEg * dEgEff;
    const out: f32 = evUnits * perUnit;

    if (evalOutPtr != 0) {
      let ev = evUnits;
      if (ev > EVAL_MAX) ev = EVAL_MAX;
      else if (ev < -EVAL_MAX) ev = -EVAL_MAX;
      store<f32>(evalOutPtr + (<usize>p << 2), ev);
    }

    const pred: f32 = 1.0 / (1.0 + Mathf.exp(-out));
    const err: f32 = pred - target;
    loss += <f64>(sampleW * err * err);
    if (!train || sampleW == 0.0) continue;
    const dOut: f32 = 2.0 * sampleW * err * pred * (1.0 - pred);
    if (hasMg) {
      const dMg = dOut * emitMg;
      for (let k = 0; k < nfMg; k++) {
        const g = gradPtr + (<usize>unchecked(mgIdx[k]) << 2);
        store<f32>(g, load<f32>(g) + dMg * unchecked(mgVal[k]));
      }
    }
    if (hasEg && egGradScale != 0.0) {
      const dEg = dOut * emitEg * egGradScale;
      for (let k = 0; k < nfEg; k++) {
        const g = gradPtr + (<usize>unchecked(egIdx[k]) << 2);
        store<f32>(g, load<f32>(g) + dEg * unchecked(egVal[k]));
      }
    }
  }
  return loss;
}

/**
 * Validation-set STM censoring and residual-asymmetry audit over `count` records.
 * Accumulates 4 float64 slots per term pair into `outPtr` (`4 * TERM_PAIRS` f64s, caller zeroes once):
 *   [alignedWeight, antiWeight, alignedResidSum, antiResidSum],
 * where `aligned` holds when side-to-move matches the feature's sign (`(val > 0) == (side == 0)`), and
 * residual is owner-oriented `(result - pred)` (`> 0` when the `+val` side outperformed `evalPtr`).
 */
export function auditStmBatch(
  recPtr: usize,
  metaPtr: usize,
  evalPtr: usize,
  count: i32,
  unitsPerLogit: f32,
  outPtr: usize,
): void {
  const invUpl: f64 = 1.0 / <f64>unitsPerLogit;
  for (let p = 0; p < count; p++) {
    const mp = metaPtr + (<usize>p << 3);
    const flags = <i32>load<i16>(mp + 4);
    const mResRaw = <i32>load<i16>(mp + 6);
    if (((flags >> 6) & 1) != 0 || mResRaw < 0) continue;

    const ev: f64 = <f64>load<f32>(evalPtr + (<usize>p << 2));
    const pred: f64 = 1.0 / (1.0 + Math.exp(-(ev * invUpl)));
    const resErr: f64 = <f64>mResRaw * 0.0001 - pred;

    unpackRecord(recPtr + (<usize>p << 5));
    extractTerms();
    for (let i = 0; i < tLen; i++) {
      const pair = unchecked(tPair[i]);
      const fm = unchecked(tMg[i]);
      const val = fm != 0.0 ? fm : unchecked(tEg[i]);
      if (val == 0.0) continue;
      const isPos = val > 0.0;
      const absVal: f64 = <f64>(isPos ? val : -val);
      const aligned = isPos == (side == 0);
      const ownerErr: f64 = isPos ? resErr : -resErr;
      const base = outPtr + (<usize>(pair * 4) << 3);
      const wOff = aligned ? base : base + 8;
      const rOff = aligned ? base + 16 : base + 24;
      store<f64>(wOff, load<f64>(wOff) + absVal);
      store<f64>(rOff, load<f64>(rOff) + absVal * ownerErr);
    }
  }
}
