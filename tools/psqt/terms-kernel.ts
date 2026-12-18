/**
 * Exact linear eval-term feature extractor and fused forward/backward trainer kernel for tools/psqt/terms-fit.ts,
 * in AssemblyScript. Reads 32-byte Viriformat .pos records, 8-byte .meta records, and optional 2-byte .eg raw
 * endgame scores inside WASM memory, extracts all linear eval terms of engines/ratchet/{pawns,pieces}.ts (and
 * optionally kb32-oppq PSQT + pawnpair-kmir + pnp-pmir + pp-rel + kp-filemask-full EG), evaluates live complexity()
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
  F_BISHOP_KING_RING,
  F_BISHOP_LONG,
  F_BISHOP_PAIR,
  F_BISHOP_PAWNS,
  F_BISHOP_RAMMED,
  F_BISHOP_XRAY_PAWNS,
  F_FAR_KNIGHT,
  F_FLANK_ATTACK,
  F_MOB_BISHOP,
  F_MOB_KNIGHT,
  F_MOB_QUEEN,
  F_MOB_ROOK,
  F_OUTPOST_BISHOP,
  F_OUTPOST_KNIGHT,
  F_PASSED_ADVANCE,
  F_PASSED_DEFENDED_STOP,
  F_PASSED_ENEMY_ROOK_BEHIND,
  F_PASSED_OUR_KING,
  F_PASSED_ROOK_BEHIND,
  F_PASSED_SAFE_PATH,
  F_PASSED_SQUARE,
  F_PASSED_THEIR_KING,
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
  F_ROOK_BURIED,
  F_ROOK_FILE,
  F_ROOK_QUEEN_FILE,
  F_SHELTER,
  F_SPACE,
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
  J_PNP_BSHADE_OFF,
  J_PNP_LEAF_OFF,
  J_PPREL_LEAF_OFF,
  J_PP_LEAF_OFF,
  J_PP_PAR_OFF,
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
const EVAL_MAX: f32 = 30000.0;
const NO_SCORE = -32768;
const STRIDE = 640;

const FORWARD = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 128));
const SPAN = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 128));
const BISHOP_RAYS = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));
const ROOK_RAYS = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));
const LONG_DIAG_CLEAR = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 64));
const TRAPPED_ROOK_MASK = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 16));
const KING_AREA = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 128));
const KING_FLANK = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 16));
const DIST = changetype<StaticArray<u8>>(memory.data(64 * 64));
const BITREV8 = changetype<StaticArray<u8>>(memory.data(256));
const DIFF_OO_IDX = changetype<StaticArray<i8>>(memory.data(16));
const PP_OO_SAME_OFF = 0;
const PP_OO_DIFF_OFF = 256;
const PP_OE_DIFF_OFF = 976;
const PP_OE_SAME_OFF = 2416;

// ---------------------------------------------------------------- per-position scratch

const bb = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 16));
const pColor = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 32));
const pType = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 32));
const pSq = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 32));
const wPawns = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
const bPawns = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
const ppOwn = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));
const ppEne = changetype<StaticArray<i32>>(memory.data(sizeof<i32>() * 16));

const passedOf = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const spanOf = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const attacked = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const attacked2 = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const attackedBy = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 16));
const kingZone = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
const kingArea = changetype<StaticArray<u64>>(memory.data(sizeof<u64>() * 2));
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
let curSpaceMg: i32 = 0;
let curSpaceEg: i32 = 0;
let spaceCoef: f32 = 0;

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
const Q2_OFF_0 = 0;
const Q2_OFF_1 = 32 * 544;
const Q2_STRIDE_0 = 544;
const Q2_STRIDE_1 = 608;
const Q2_ENE_OFF = 304;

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
    const around = KING_ATT[s] | bit(s);
    let wa = around | (KING_ATT[s] << 8);
    let ba = around | (KING_ATT[s] >> 8);
    if (f == 0) {
      wa |= wa << 1;
      ba |= ba << 1;
    }
    if (f == 7) {
      wa |= wa >> 1;
      ba |= ba >> 1;
    }
    KING_AREA[s] = wa;
    KING_AREA[64 + s] = ba;
    for (let t = 0; t < 64; t++) DIST[(s << 6) | t] = <u8>distance(s, t);
  }
  let kOo = 0;
  for (let a = 0; a < 4; a++) {
    for (let b = 0; b < 4; b++) DIFF_OO_IDX[a * 4 + b] = <i8>(a < b ? kOo++ : -1);
  }
  for (let x = 0; x < 256; x++) {
    let r = 0;
    for (let i = 0; i < 8; i++) if ((x >> i) & 1) r |= 1 << (7 - i);
    BITREV8[x] = <u8>r;
  }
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
  b = ours;
  while (b) {
    const s = <i32>ctz(b);
    const path = unchecked(FORWARD[(us << 6) + s]);
    if (!(path & (ours | theirs))) {
      const r = relRank(s, us);
      if (!(unchecked(SPAN[(us << 6) + s]) & theirs)) {
        if (r >= 1 && r <= 6) {
          pushBoth(F_PAWN_PASSED + (r - 1), sign);
          pushBoth(F_PASSED_OUR_KING + (r - 1), sign * distance(ourKing, s));
          pushBoth(F_PASSED_THEIR_KING + (r - 1), sign * distance(theirKing, s));
        }
        passed |= bit(s);
      } else if (!(path & theirAtt & ~ourAtt) && !(path & theirAtt2 & ~ourAtt2)) {
        if (r >= 1 && r <= 5) pushBoth(F_PAWN_CANDIDATE + (r - 1), sign);
      }
    }
    b &= b - 1;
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

@inline function recordAtt(us: i32, type: i32, att: u64): u64 {
  const prev = unchecked(attacked[us]);
  unchecked((attacked2[us] |= att & prev));
  unchecked((attacked[us] = prev | att));
  unchecked((attackedBy[(us << 3) | type] |= att));
  return att & unchecked(kingZone[us ^ 1]);
}

@inline function outpostCell(us: i32, b: u64): i32 {
  const outside = (b & (FILE_A | FILE_H)) != 0 ? 2 : 0;
  return outside + ((b & unchecked(attackedBy[(us << 3) | PAWN])) != 0 ? 1 : 0);
}

function extractKnights(us: i32, ownKing: i32, theirKing: i32, outpostMask: u64): void {
  const o = us << 3;
  const sign = us == 0 ? 1 : -1;
  unchecked((attackedBy[o | KNIGHT] = 0));
  let pieces = unchecked(bb[o | KNIGHT]);
  if (!pieces) return;
  const ownDist = ownKing << 6;
  const theirDist = theirKing << 6;
  const mob = unchecked(mobility[us]);
  const beh = unchecked(behindPawn[us]);
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = unchecked(KNIGHT_ATT[s]);
    recordAtt(us, KNIGHT, att);
    if (b & outpostMask) pushBoth(F_OUTPOST_KNIGHT + outpostCell(us, b), sign);
    if (b & beh) pushBoth(F_BEHIND_KNIGHT, sign);
    const far = min(<i32>unchecked(DIST[ownDist | s]), <i32>unchecked(DIST[theirDist | s]));
    if (far >= 4) pushBoth(F_FAR_KNIGHT + (far - 4), sign);
    const n = <i32>popcnt(att & mob);
    pushBoth(F_MOB_KNIGHT + n, sign);
    pieces &= pieces - 1;
  } while (pieces);
}

function extractBishops(us: i32, occ: u64, pawns: u64, blockedOwn: u64, outpostMask: u64): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const sign = us == 0 ? 1 : -1;
  unchecked((attackedBy[o | BISHOP] = 0));
  let pieces = unchecked(bb[o | BISHOP]);
  if (!pieces) return;
  const seen = occ ^ (pieces | unchecked(bb[o | QUEEN]));
  const blockedCentral = <i32>popcnt(blockedOwn & CENTRAL_FILES);
  const ownPawns = unchecked(bb[o | PAWN]);
  const theirPawns = unchecked(bb[t | PAWN]);
  const ram = unchecked(rammed[us]);
  const beh = unchecked(behindPawn[us]);
  const mob = unchecked(mobility[us]);
  const tArea = unchecked(kingArea[them]);
  if ((pieces & DARK) != 0 && (pieces & ~DARK) != 0) pushBoth(F_BISHOP_PAIR, sign);
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const att = bishopAttacks(s, seen);
    const zone = recordAtt(us, BISHOP, att);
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
    if (!zone && (rays & tArea) != 0) {
      if ((att & tArea) != 0 || (bishopAttacks(s, pawns) & tArea) != 0) pushBoth(F_BISHOP_KING_RING, sign);
    }
    const n = <i32>popcnt(att & mob);
    pushBoth(F_MOB_BISHOP + n, sign);
    pieces &= pieces - 1;
  } while (pieces);
}

function extractRooks(us: i32, occ: u64, kingSq: i32): void {
  const o = us << 3;
  const t = (us ^ 1) << 3;
  const sign = us == 0 ? 1 : -1;
  unchecked((attackedBy[o | ROOK] = 0));
  let pieces = unchecked(bb[o | ROOK]);
  if (!pieces) return;
  const seen = occ ^ (pieces | unchecked(bb[o | QUEEN]));
  const trappedMask = unchecked(TRAPPED_ROOK_MASK[o | (kingSq & 7)]);
  const ownPawns = unchecked(bb[o | PAWN]);
  const theirPawns = unchecked(bb[t | PAWN]);
  const theirQueens = unchecked(bb[t | QUEEN]);
  const mob = unchecked(mobility[us]);
  do {
    const s = <i32>ctz(pieces);
    const b = bit(s);
    const file = FILE_A << <u64>(s & 7);
    const att = rookAttacks(s, seen);
    recordAtt(us, ROOK, att);
    if (!(file & ownPawns)) {
      const open = (file & theirPawns) != 0 ? 0 : 1;
      pushBoth(F_ROOK_FILE + open, sign);
    }
    if (file & theirQueens) pushBoth(F_ROOK_QUEEN_FILE, sign);
    const n = <i32>popcnt(att & mob);
    pushBoth(F_MOB_ROOK + n, sign);
    // king file != 4 guarantees castling rights are 0 in standard chess, so ROOK_BURIED always applies
    if ((b & trappedMask) != 0 && n <= 4) pushBoth(F_ROOK_BURIED, sign);
    pieces &= pieces - 1;
  } while (pieces);
}

function extractQueens(us: i32, occ: u64): void {
  const o = us << 3;
  const sign = us == 0 ? 1 : -1;
  unchecked((attackedBy[o | QUEEN] = 0));
  let pieces = unchecked(bb[o | QUEEN]);
  if (!pieces) return;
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

function extractSpaceSide(us: i32, blockedCap: i32, curSpMgVal: i32, curSpEgVal: i32): void {
  const them = us ^ 1;
  const o = us << 3;
  const t = them << 3;
  const mask: u64 = us == 0 ? 0x000000003c3c3c00 : 0x003c3c3c00000000;
  const ownPawns = unchecked(bb[o | PAWN]);
  const safe = mask & ~(ownPawns | unchecked(attackedBy[t | PAWN]));
  let behind = ownPawns;
  behind |= us == 0 ? behind >> 8 : behind << 8;
  behind |= us == 0 ? behind >> 16 : behind << 16;
  const bonus = <i32>popcnt(safe) + <i32>popcnt(behind & safe & ~unchecked(attacked[them]));
  const weight = <i32>popcnt(unchecked(bb[o])) - 3 + blockedCap;
  if (weight <= 0) return;
  const factor = bonus * weight * weight;
  const smg = curSpMgVal >= 0 ? (curSpMgVal * factor) >> 10 : -((-curSpMgVal * factor) >> 10);
  const seg = curSpEgVal >= 0 ? (curSpEgVal * factor) >> 10 : -((-curSpEgVal * factor) >> 10);
  if (us == 0) {
    curSpaceMg += smg;
    curSpaceEg += seg;
    spaceCoef += <f32>factor * (1.0 / 1024.0);
  } else {
    curSpaceMg -= smg;
    curSpaceEg -= seg;
    spaceCoef -= <f32>factor * (1.0 / 1024.0);
  }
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
  const enemyMajors = unchecked(bb[t | ROOK]) | unchecked(bb[t | QUEEN]);
  let b = mine;
  do {
    const s = <i32>ctz(b);
    const here = bit(s);
    const stop = up(here, us);
    const r = relRank(s, us);
    const cell = (((stop & occ) != 0 ? 0 : 2) + ((stop & theirAtt) != 0 ? 0 : 1)) * 8 + r;
    // row 0 (blocked and unsafe) is fixed at 0 in params.ts
    if (cell >= 8 && r >= 1 && r <= 6) pushBoth(F_PASSED_ADVANCE + cell, sign);
    if (stop & ourAtt) pushBoth(F_PASSED_DEFENDED_STOP, sign);
    const ahead = unchecked(FORWARD[(us << 6) + s]);
    if (!((ahead | here) & (enemy | theirAtt))) pushBoth(F_PASSED_SAFE_PATH, sign);
    const behindFile = unchecked(FORWARD[(them << 6) + s]);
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

/** extracts all 375 linear eval terms for the already-unpacked board */
function extractTerms(curSpMgVal: i32, curSpEgVal: i32): void {
  tLen = 0;
  curSpaceMg = 0;
  curSpaceEg = 0;
  spaceCoef = 0.0;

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

  const wArea = unchecked(KING_AREA[wKing]);
  const bArea = unchecked(KING_AREA[64 + bKing]);
  unchecked((kingArea[0] = wArea));
  unchecked((kingArea[1] = bArea));
  unchecked((kingZone[0] = wArea & ~wpAtt2));
  unchecked((kingZone[1] = bArea & ~bpAtt2));

  const wOutpost = ((<u64>0xffffff) << 24) & ~unchecked(spanOf[1]);
  const bOutpost = ((<u64>0xffffff) << 16) & ~unchecked(spanOf[0]);

  extractKnights(0, wKing, bKing, wOutpost);
  extractKnights(1, bKing, wKing, bOutpost);
  extractBishops(0, occ, pawns, wBlocked, wOutpost);
  extractBishops(1, occ, pawns, bBlocked, bOutpost);
  extractRooks(0, occ, wKing);
  extractRooks(1, occ, bKing);
  extractQueens(0, occ);
  extractQueens(1, occ);

  let phase =
    <i32>popcnt(unchecked(bb[KNIGHT]) | unchecked(bb[BISHOP]) | unchecked(bb[8 | KNIGHT]) | unchecked(bb[8 | BISHOP])) +
    2 * <i32>popcnt(unchecked(bb[ROOK]) | unchecked(bb[8 | ROOK])) +
    4 * <i32>popcnt(unchecked(bb[QUEEN]) | unchecked(bb[8 | QUEEN]));
  if (phase > PHASE_MAX) phase = PHASE_MAX;
  if (phase >= 18) {
    const blockedCap = min(<i32>popcnt((wp << 8) & (bp | bpAtt2)) + <i32>popcnt((bp >> 8) & (wp | wpAtt2)), 9);
    extractSpaceSide(0, blockedCap, curSpMgVal, curSpEgVal);
    extractSpaceSide(1, blockedCap, curSpMgVal, curSpEgVal);
  }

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
  const curSpMg = <i32>Mathf.round(load<f32>(curTermsPtr + (<usize>(F_SPACE * 2) << 2)));
  const curSpEg = <i32>Mathf.round(load<f32>(curTermsPtr + (<usize>(F_SPACE * 2 + 1) << 2)));
  extractTerms(curSpMg, curSpEg);
  let curMg: f32 = <f32>curSpaceMg;
  let curEg: f32 = <f32>curSpaceEg;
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
  store<f32>(outMgPtr + (<usize>F_SPACE << 2), spaceCoef);
  store<f32>(outEgPtr + (<usize>F_SPACE << 2), spaceCoef);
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
  let curMg: f32 = hasMg ? <f32>curSpaceMg : 0.0;
  let curEg: f32 = hasEg ? <f32>curSpaceEg : 0.0;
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
  if (spaceCoef != 0.0) {
    if (touchPtr != 0) {
      const tp = touchPtr + (<usize>F_SPACE << 2);
      store<u32>(tp, load<u32>(tp) + 1);
    }
    if (hasMg) pushMg(F_SPACE * 2, spaceCoef);
    if (hasEg) pushEg(F_SPACE * 2 + 1, spaceCoef);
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

/** appends kb32-oppq PSQT + pawnpair-kmir + pnp-pmir + pp-rel + kp-filemask-full EG features and adds present sums */
function emitJointTables(
  hasMg: bool,
  hasEg: bool,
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
  curPpRelMgPtr: usize,
  curPpRelEgPtr: usize,
  curFmEgPtr: usize,
  curOut: usize,
): void {
  const wQ = unchecked(bb[QUEEN]) != 0 ? 1 : 0;
  const bQ = unchecked(bb[8 | QUEEN]) != 0 ? 1 : 0;
  let sumMg: f32 = 0.0;
  let sumEg: f32 = 0.0;

  for (let view = 0; view < 2; view++) {
    const king = view == 0 ? wKing : bKing ^ 56;
    const mir = (king & 7) >= 4 ? 7 : 0;
    const ms = king ^ mir;
    const bk = (ms >> 3) * 4 + (ms & 7);
    const qs = view == 0 ? bQ : wQ;
    const sign: f32 = view == 0 ? 1.0 : -1.0;

    const cBase = (qs == 0 ? Q2_OFF_0 : Q2_OFF_1) + bk * (qs == 0 ? Q2_STRIDE_0 : Q2_STRIDE_1);
    const kOff = (qs << 6) + king;
    let vMg: i32 = hasMg ? <i32>load<i16>(curKingMgPtr + (<usize>kOff << 1)) : 0;
    let vEg: i32 = hasEg ? <i32>load<i16>(curKingEgPtr + (<usize>kOff << 1)) : 0;

    const kbBase = J_KB_OFF + bk * J_BUCKET;
    const stBase = J_STATE_OFF + qs * J_BUCKET;
    const lfBase = J_LEAF_OFF + (bk * 2 + qs) * J_BUCKET;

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

  // Piece x Pawn (pnp-pmir) with bshade-pawn parent for bishops
  if (nW + nB > 0) {
    for (let j = 0; j < pCount; j++) {
      const type = unchecked(pType[j]);
      if (type < 1 || type > 4) continue;
      const us = unchecked(pColor[j]);
      const t = type - 1;
      const vflip = us == 0 ? 0 : 56;
      const sign: f32 = us == 0 ? 1.0 : -1.0;
      const relS = unchecked(pSq[j]) ^ vflip;
      const bPar = ((relS >> 3) + (relS & 7)) & 1;
      const pFlip = (relS & 7) >= 4 ? 7 : 0;
      const mP = relS ^ pFlip;
      const pIdx32 = ((mP >> 3) << 2) | (mP & 3);
      const isB = t == 1;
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
          if (isB) {
            const sameShade = (bPar ^ (((relP >> 3) + (relP & 7)) & 1)) == 0 ? 0 : 1;
            const bBase = J_PNP_BSHADE_OFF + ((sameShade * 2 + pIsEne) * 48 + mpP) * 2;
            if (hasMg) pushMg(bBase, sign);
            if (hasEg) pushEg(bBase + 1, sign);
          }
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

  // Piece x Piece relative-offset (pp-rel)
  for (let us = 0; us < 2; us++) {
    const o = us << 3;
    const t = o ^ 8;
    const vflip = us == 0 ? 0 : 56;
    const sign: f32 = us == 0 ? 1.0 : -1.0;
    let prMg: i32 = 0;
    let prEg: i32 = 0;
    for (let t1 = 0; t1 < 4; t1++) {
      let m1 = unchecked(bb[o | (t1 + KNIGHT)]);
      while (m1) {
        const s1 = <i32>ctz(m1) ^ vflip;
        m1 &= m1 - 1;
        const r1 = s1 >> 3;
        const f1 = s1 & 7;
        const ownHalf = r1 >= 4 ? 1 : 0;

        let ms = m1;
        while (ms) {
          const s2 = <i32>ctz(ms) ^ vflip;
          ms &= ms - 1;
          const slot = PP_OO_SAME_OFF + t1 * 64 + abs((s2 >> 3) - r1) * 8 + abs((s2 & 7) - f1);
          if (hasMg) prMg += <i32>load<i16>(curPpRelMgPtr + (<usize>slot << 1));
          if (hasEg) prEg += <i32>load<i16>(curPpRelEgPtr + (<usize>slot << 1));
          const wBase = J_PPREL_LEAF_OFF + slot * 2;
          if (hasMg) pushMg(wBase, sign);
          if (hasEg) pushEg(wBase + 1, sign);
        }
        for (let t2 = t1 + 1; t2 < 4; t2++) {
          let m2 = unchecked(bb[o | (t2 + KNIGHT)]);
          const pOff = PP_OO_DIFF_OFF + (<i32>unchecked(DIFF_OO_IDX[t1 * 4 + t2])) * 120;
          while (m2) {
            const s2 = <i32>ctz(m2) ^ vflip;
            m2 &= m2 - 1;
            const slot = pOff + ((s2 >> 3) - r1 + 7) * 8 + abs((s2 & 7) - f1);
            if (hasMg) prMg += <i32>load<i16>(curPpRelMgPtr + (<usize>slot << 1));
            if (hasEg) prEg += <i32>load<i16>(curPpRelEgPtr + (<usize>slot << 1));
            const wBase = J_PPREL_LEAF_OFF + slot * 2;
            if (hasMg) pushMg(wBase, sign);
            if (hasEg) pushEg(wBase + 1, sign);
          }
        }
        for (let t2 = 0; t2 < 4; t2++) {
          let m2 = unchecked(bb[t | (t2 + KNIGHT)]);
          const pOff =
            t1 != t2
              ? PP_OE_DIFF_OFF + (t1 * 3 + (t2 > t1 ? t2 - 1 : t2)) * 120
              : PP_OE_SAME_OFF + (t1 * 2 + ownHalf) * 120;
          while (m2) {
            const s2 = <i32>ctz(m2) ^ vflip;
            m2 &= m2 - 1;
            const slot = pOff + ((s2 >> 3) - r1 + 7) * 8 + abs((s2 & 7) - f1);
            if (hasMg) prMg += <i32>load<i16>(curPpRelMgPtr + (<usize>slot << 1));
            if (hasEg) prEg += <i32>load<i16>(curPpRelEgPtr + (<usize>slot << 1));
            const wBase = J_PPREL_LEAF_OFF + slot * 2;
            if (hasMg) pushMg(wBase, sign);
            if (hasEg) pushEg(wBase + 1, sign);
          }
        }
      }
    }
    if (us == 0) {
      sumMg += <f32>prMg;
      sumEg += <f32>prEg;
    } else {
      sumMg -= <f32>prMg;
      sumEg -= <f32>prEg;
    }
  }

  store<f32>(curOut, load<f32>(curOut) + sumMg);
  store<f32>(curOut + 4, load<f32>(curOut + 4) + sumEg);
  emitKpFmEg(hasEg, curFmEgPtr, J_FM_PAR_OFF, J_FM_LEAF_OFF, curOut);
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
  fmOnly: bool,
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
  curPpRelMgPtr: usize,
  curPpRelEgPtr: usize,
  curFmEgPtr: usize,
  touchPtr: usize,
  evalOutPtr: usize,
): f64 {
  if (train && zeroGrad) memory.fill(gradPtr, 0, (<usize>weights) << 2);
  const perUnit: f32 = 1.0 / unitsPerLogit;
  const allowMg = phaseMask != 2;
  const allowEg = phaseMask != 1;
  const curSpMg = <i32>Mathf.round(load<f32>(curTermsPtr + (<usize>(F_SPACE * 2) << 2)));
  const curSpEg = <i32>Mathf.round(load<f32>(curTermsPtr + (<usize>(F_SPACE * 2 + 1) << 2)));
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
      extractTerms(curSpMg, curSpEg);
      emitTermFeatures(hasMg, hasEg, train ? touchPtr : 0, curTermsPtr, curSumBuf);
      if (jointTables) {
        emitJointTables(
          hasMg,
          hasEg,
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
          curPpRelMgPtr,
          curPpRelEgPtr,
          curFmEgPtr,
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
