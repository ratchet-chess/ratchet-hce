/**
 * Maps linear eval-term feature pairs (tools/psqt/terms-slots.ts) to the free elements of
 * engines/ratchet/params.ts (via tools/texel/maps/ratchet.json), reads their present values, folds hierarchical
 * weights (shelter, storm, and mobility parents) back into the flat params.ts layout, and writes params.ts.
 */
import { join } from "node:path";
import { type LoadedMap, loadMap } from "../texel/map.ts";
import { writeInPlace } from "../texel/write.ts";
import * as ts from "./terms-slots.ts";

export interface TermEntry {
  /** weight slot index in [0, 2 * TERM_PAIRS): 2 * pair for MG, 2 * pair + 1 for EG */
  slot: number;
  pair: number;
  phase: 0 | 1;
  /** element name in tools/texel/maps/ratchet.json */
  name: string;
  /** block name in tools/texel/maps/ratchet.json */
  block: string;
  /** index inside the block (-1 for scalars) */
  index: number;
  /** current value in engines/ratchet/params.ts */
  current: number;
  /** optional parent weight slot added when folding hierarchical weights, or -1 */
  parentSlot: number;
  /** unambiguous chess sign for audit warnings (+1 bonus, -1 penalty, 0 unconstrained) */
  expectedSign: -1 | 0 | 1;
}

export interface TermsSpec {
  map: LoadedMap;
  entries: TermEntry[];
  bySlot: Map<number, TermEntry>;
  /** length 2 * TERM_PAIRS float32 array of current params.ts values (0 for unused/fixed slots) */
  currentVec: Float32Array;
}

interface PairBinding {
  pair: number;
  mgBlock: string | null;
  egBlock: string;
  count: number;
  indexOffset: number;
  expectedSign?: -1 | 0 | 1;
}

const BINDINGS: PairBinding[] = [
  {
    pair: ts.F_PAWN_BACKWARD,
    mgBlock: "PAWN_BACKWARD_MG",
    egBlock: "PAWN_BACKWARD_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_PAWN_BACKWARD_OPEN,
    mgBlock: "PAWN_BACKWARD_OPEN_MG",
    egBlock: "PAWN_BACKWARD_OPEN_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_PAWN_DOUBLED,
    mgBlock: "PAWN_DOUBLED_MG",
    egBlock: "PAWN_DOUBLED_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_PAWN_DOUBLED2,
    mgBlock: "PAWN_DOUBLED2_MG",
    egBlock: "PAWN_DOUBLED2_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  { pair: ts.F_PAWN_ISOLATED, mgBlock: "PAWN_ISOLATED_MG", egBlock: "PAWN_ISOLATED_EG", count: 1, indexOffset: 0 },
  {
    pair: ts.F_PAWN_ISOLATED_OPEN,
    mgBlock: "PAWN_ISOLATED_OPEN_MG",
    egBlock: "PAWN_ISOLATED_OPEN_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  { pair: ts.F_PAWN_BLOCKED_5, mgBlock: "PAWN_BLOCKED_5_MG", egBlock: "PAWN_BLOCKED_5_EG", count: 1, indexOffset: 0 },
  { pair: ts.F_PAWN_BLOCKED_6, mgBlock: "PAWN_BLOCKED_6_MG", egBlock: "PAWN_BLOCKED_6_EG", count: 1, indexOffset: 0 },
  { pair: ts.F_PAWN_PASSED, mgBlock: "PAWN_PASSED_MG", egBlock: "PAWN_PASSED_EG", count: 6, indexOffset: 1 },
  { pair: ts.F_PAWN_CANDIDATE, mgBlock: "PAWN_CANDIDATE_MG", egBlock: "PAWN_CANDIDATE_EG", count: 5, indexOffset: 1 },
  { pair: ts.F_PAWN_PHALANX, mgBlock: "PAWN_PHALANX_MG", egBlock: "PAWN_PHALANX_EG", count: 6, indexOffset: 1 },
  { pair: ts.F_PAWN_DEFENDER, mgBlock: "PAWN_DEFENDER_MG", egBlock: "PAWN_DEFENDER_EG", count: 5, indexOffset: 1 },
  {
    pair: ts.F_PASSED_OUR_KING,
    mgBlock: "PASSED_OUR_KING_MG",
    egBlock: "PASSED_OUR_KING_EG",
    count: 6,
    indexOffset: 1,
  },
  {
    pair: ts.F_PASSED_THEIR_KING,
    mgBlock: "PASSED_THEIR_KING_MG",
    egBlock: "PASSED_THEIR_KING_EG",
    count: 6,
    indexOffset: 1,
  },
  {
    pair: ts.F_PASSED_OUR_KING_AHEAD,
    mgBlock: "PASSED_OUR_KING_AHEAD_MG",
    egBlock: "PASSED_OUR_KING_AHEAD_EG",
    count: 1,
    indexOffset: 0,
  },
  {
    pair: ts.F_PASSED_ENEMY_KING_AHEAD,
    mgBlock: "PASSED_ENEMY_KING_AHEAD_MG",
    egBlock: "PASSED_ENEMY_KING_AHEAD_EG",
    count: 1,
    indexOffset: 0,
  },
  {
    pair: ts.F_PASSED_MULTI_CONN,
    mgBlock: "PASSED_MULTI_CONN_MG",
    egBlock: "PASSED_MULTI_CONN_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
  {
    pair: ts.F_PASSED_MULTI_SPLIT,
    mgBlock: "PASSED_MULTI_SPLIT_MG",
    egBlock: "PASSED_MULTI_SPLIT_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
  { pair: ts.F_SHELTER, mgBlock: "SHELTER_MG", egBlock: "SHELTER_EG", count: 128, indexOffset: 0 },
  { pair: ts.F_STORM, mgBlock: "STORM_MG", egBlock: "STORM_EG", count: 64, indexOffset: 0 },
  { pair: ts.F_PIECE_OWN_PAWN, mgBlock: "PIECE_OWN_PAWN_MG", egBlock: "PIECE_OWN_PAWN_EG", count: 4, indexOffset: 0 },
  { pair: ts.F_PIECE_ENE_PAWN, mgBlock: "PIECE_ENE_PAWN_MG", egBlock: "PIECE_ENE_PAWN_EG", count: 4, indexOffset: 0 },
  { pair: ts.F_MOB_KNIGHT, mgBlock: "MOB_KNIGHT_MG", egBlock: "MOB_KNIGHT_EG", count: 9, indexOffset: 0 },
  { pair: ts.F_MOB_BISHOP, mgBlock: "MOB_BISHOP_MG", egBlock: "MOB_BISHOP_EG", count: 14, indexOffset: 0 },
  { pair: ts.F_MOB_ROOK, mgBlock: "MOB_ROOK_MG", egBlock: "MOB_ROOK_EG", count: 15, indexOffset: 0 },
  { pair: ts.F_MOB_QUEEN, mgBlock: "MOB_QUEEN_MG", egBlock: "MOB_QUEEN_EG", count: 28, indexOffset: 0 },
  {
    pair: ts.F_OUTPOST_KNIGHT,
    mgBlock: "OUTPOST_KNIGHT_MG",
    egBlock: "OUTPOST_KNIGHT_EG",
    count: 4,
    indexOffset: 0,
  },
  {
    pair: ts.F_OUTPOST_BISHOP,
    mgBlock: "OUTPOST_BISHOP_MG",
    egBlock: "OUTPOST_BISHOP_EG",
    count: 4,
    indexOffset: 0,
  },
  {
    pair: ts.F_BEHIND_KNIGHT,
    mgBlock: "BEHIND_KNIGHT_MG",
    egBlock: "BEHIND_KNIGHT_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
  {
    pair: ts.F_BEHIND_BISHOP,
    mgBlock: "BEHIND_BISHOP_MG",
    egBlock: "BEHIND_BISHOP_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
  {
    pair: ts.F_BISHOP_PAIR,
    mgBlock: "BISHOP_PAIR_MG",
    egBlock: "BISHOP_PAIR_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
  {
    pair: ts.F_BISHOP_LONG,
    mgBlock: "BISHOP_LONG_MG",
    egBlock: "BISHOP_LONG_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
  {
    pair: ts.F_BISHOP_PAWNS,
    mgBlock: "BISHOP_PAWNS_MG",
    egBlock: "BISHOP_PAWNS_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_BISHOP_RAMMED,
    mgBlock: "BISHOP_RAMMED_MG",
    egBlock: "BISHOP_RAMMED_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_BISHOP_BAD_PAWNS,
    mgBlock: "BISHOP_BAD_PAWNS_MG",
    egBlock: "BISHOP_BAD_PAWNS_EG",
    count: 1,
    indexOffset: 0,
  },
  {
    pair: ts.F_BISHOP_XRAY_PAWNS,
    mgBlock: "BISHOP_XRAY_PAWNS_MG",
    egBlock: "BISHOP_XRAY_PAWNS_EG",
    count: 1,
    indexOffset: 0,
  },
  { pair: ts.F_ROOK_FILE, mgBlock: "ROOK_FILE_MG", egBlock: "ROOK_FILE_EG", count: 2, indexOffset: 0 },
  {
    pair: ts.F_FLANK_ATTACK,
    mgBlock: "FLANK_ATTACK_MG",
    egBlock: "FLANK_ATTACK_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  { pair: ts.F_PASSED_ADVANCE, mgBlock: "PASSED_ADVANCE_MG", egBlock: "PASSED_ADVANCE_EG", count: 32, indexOffset: 0 },
  {
    pair: ts.F_PASSED_OWN_BLOCKED,
    mgBlock: "PASSED_OWN_BLOCKED_MG",
    egBlock: "PASSED_OWN_BLOCKED_EG",
    count: 1,
    indexOffset: 0,
  },
  {
    pair: ts.F_PASSED_SAFE_PATH,
    mgBlock: "PASSED_SAFE_PATH_MG",
    egBlock: "PASSED_SAFE_PATH_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
  {
    pair: ts.F_PASSED_ROOK_BEHIND,
    mgBlock: "PASSED_ROOK_BEHIND_MG",
    egBlock: "PASSED_ROOK_BEHIND_EG",
    count: 1,
    indexOffset: 0,
  },
  {
    pair: ts.F_PASSED_ENEMY_ROOK_BEHIND,
    mgBlock: "PASSED_ENEMY_ROOK_BEHIND_MG",
    egBlock: "PASSED_ENEMY_ROOK_BEHIND_EG",
    count: 1,
    indexOffset: 0,
  },
  {
    pair: ts.F_PASSED_DEFENDED_STOP_SAFE,
    mgBlock: "PASSED_DEFENDED_STOP_SAFE_MG",
    egBlock: "PASSED_DEFENDED_STOP_SAFE_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
  {
    pair: ts.F_PASSED_DEFENDED_STOP_ATT,
    mgBlock: "PASSED_DEFENDED_STOP_ATT_MG",
    egBlock: "PASSED_DEFENDED_STOP_ATT_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
  {
    pair: ts.F_PASSED_SQUARE,
    mgBlock: null,
    egBlock: "PASSED_SQUARE_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
  {
    pair: ts.F_THREAT_WEAK_PAWN,
    mgBlock: "THREAT_WEAK_PAWN_MG",
    egBlock: "THREAT_WEAK_PAWN_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_THREAT_MINOR_BY_PAWN,
    mgBlock: "THREAT_MINOR_BY_PAWN_MG",
    egBlock: "THREAT_MINOR_BY_PAWN_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_THREAT_MINOR_BY_MINOR,
    mgBlock: "THREAT_MINOR_BY_MINOR_MG",
    egBlock: "THREAT_MINOR_BY_MINOR_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_THREAT_MINOR_BY_MAJOR,
    mgBlock: "THREAT_MINOR_BY_MAJOR_MG",
    egBlock: "THREAT_MINOR_BY_MAJOR_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_THREAT_ROOK_BY_LESSER,
    mgBlock: "THREAT_ROOK_BY_LESSER_MG",
    egBlock: "THREAT_ROOK_BY_LESSER_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_THREAT_MINOR_BY_KING,
    mgBlock: "THREAT_MINOR_BY_KING_MG",
    egBlock: "THREAT_MINOR_BY_KING_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_THREAT_ROOK_BY_KING,
    mgBlock: "THREAT_ROOK_BY_KING_MG",
    egBlock: "THREAT_ROOK_BY_KING_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_THREAT_QUEEN,
    mgBlock: "THREAT_QUEEN_MG",
    egBlock: "THREAT_QUEEN_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_THREAT_OVERLOADED,
    mgBlock: "THREAT_OVERLOADED_MG",
    egBlock: "THREAT_OVERLOADED_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_THREAT_PUSH,
    mgBlock: "THREAT_PUSH_MG",
    egBlock: "THREAT_PUSH_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
  {
    pair: ts.F_PASSED_OUR_KING_PROMO,
    mgBlock: "PASSED_OUR_KING_PROMO_MG",
    egBlock: "PASSED_OUR_KING_PROMO_EG",
    count: 1,
    indexOffset: 0,
  },
  {
    pair: ts.F_PASSED_THEIR_KING_PROMO,
    mgBlock: "PASSED_THEIR_KING_PROMO_MG",
    egBlock: "PASSED_THEIR_KING_PROMO_EG",
    count: 1,
    indexOffset: 0,
  },
  {
    pair: ts.F_PASSED_AHEAD_ENEMY,
    mgBlock: "PASSED_AHEAD_ENEMY_MG",
    egBlock: "PASSED_AHEAD_ENEMY_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: -1,
  },
  {
    pair: ts.F_ROOK_QUEEN_FILE,
    mgBlock: "ROOK_QUEEN_FILE_MG",
    egBlock: "ROOK_QUEEN_FILE_EG",
    count: 1,
    indexOffset: 0,
    expectedSign: 1,
  },
];

/** parent weight slot for hierarchical eval-term blocks (shelter, storm, mobility), or -1 */
export function termParentSlot(pair: number, phase: 0 | 1): number {
  if (pair >= ts.F_SHELTER && pair < ts.F_SHELTER + 128) {
    const sh = pair - ts.F_SHELTER;
    const onKing = sh >> 6;
    const ownDist = sh & 7;
    return ts.T_SH_PAR_OFF + ((onKing << 3) | ownDist) * 2 + phase;
  }
  if (pair >= ts.F_STORM && pair < ts.F_STORM + 64) {
    const st = pair - ts.F_STORM;
    const blocked = st >> 5;
    const theirDist = st & 7;
    return ts.T_ST_PAR_OFF + ((blocked << 3) | theirDist) * 2 + phase;
  }
  if (pair >= ts.F_MOB_KNIGHT && pair < ts.F_MOB_KNIGHT + 9) return ts.T_MOB_PAR_OFF + 0 * 2 + phase;
  if (pair >= ts.F_MOB_BISHOP && pair < ts.F_MOB_BISHOP + 14) return ts.T_MOB_PAR_OFF + 1 * 2 + phase;
  if (pair >= ts.F_MOB_ROOK && pair < ts.F_MOB_ROOK + 15) return ts.T_MOB_PAR_OFF + 2 * 2 + phase;
  if (pair >= ts.F_MOB_QUEEN && pair < ts.F_MOB_QUEEN + 28) return ts.T_MOB_PAR_OFF + 3 * 2 + phase;
  return -1;
}

/** loads the eval-term parameter spec against tools/texel/maps/ratchet.json */
export function loadTermsSpec(): TermsSpec {
  const map = loadMap(join(import.meta.dirname, "../texel/maps/ratchet.json"));
  const byName = new Map(map.elements.map((e) => [e.name, e]));
  const entries: TermEntry[] = [];
  const bySlot = new Map<number, TermEntry>();
  const currentVec = new Float32Array(ts.TERM_PAIRS * 2);

  for (const b of BINDINGS) {
    const isScalar = b.count === 1 && b.indexOffset === 0;
    for (let i = 0; i < b.count; i++) {
      const pair = b.pair + i;
      const idx = b.indexOffset + i;
      const phases: Array<[0 | 1, string | null]> = [
        [0, b.mgBlock],
        [1, b.egBlock],
      ];
      for (const [phase, blockName] of phases) {
        if (!blockName) continue;
        const name = isScalar ? blockName : `${blockName}[${idx}]`;
        const el = byName.get(name);
        if (!el) throw new Error(`terms-map: missing element ${name} in ratchet.json`);
        if (el.fixed) continue;
        const slot = pair * 2 + phase;
        const entry: TermEntry = {
          slot,
          pair,
          phase,
          name,
          block: blockName,
          index: isScalar ? -1 : idx,
          current: el.default,
          parentSlot: termParentSlot(pair, phase),
          expectedSign: b.expectedSign ?? 0,
        };
        entries.push(entry);
        bySlot.set(slot, entry);
        currentVec[slot] = el.default;
      }
    }
  }
  return { map, entries, bySlot, currentVec };
}

/** folds hierarchical eval-term weights (in logit units) into flat engine-unit values per slot */
export function foldTermWeights(
  spec: TermsSpec,
  w: Float32Array,
  unitsPerLogit: number,
  touches?: Float64Array,
  opts?: { phaseMask?: number; forceMob?: boolean },
): { folded: Float32Array; values: Record<string, number> } {
  const folded = new Float32Array(ts.TERM_PAIRS * 2);
  const values: Record<string, number> = {};
  const frozenPhase = opts?.phaseMask === 1 ? 1 : opts?.phaseMask === 2 ? 0 : -1;
  const forceMob = opts?.forceMob ?? false;
  for (const e of spec.entries) {
    if (e.phase === frozenPhase) {
      folded[e.slot] = e.current;
      continue;
    }
    const isMob = e.pair >= ts.F_MOB_KNIGHT && e.pair < ts.F_MOB_QUEEN + 28;
    if (touches && touches[e.pair] === 0 && !(forceMob && isMob)) {
      folded[e.slot] = e.current;
      continue;
    }
    const raw = w[e.slot] + (e.parentSlot >= 0 ? w[e.parentSlot] : 0);
    const rounded = Math.max(-32767, Math.min(32767, Math.round(raw * unitsPerLogit)));
    folded[e.slot] = rounded;
    values[e.name] = rounded;
  }
  return { folded, values };
}

/** writes folded eval-term values into engines/ratchet/params.ts via the Texel map */
export function writeTermValues(spec: TermsSpec, values: Record<string, number>): string[] {
  return writeInPlace(spec.map, values);
}

export interface BlockAuditRow {
  stem: string;
  count: number;
  expectedSign: -1 | 0 | 1;
  mgMin: number;
  mgMax: number;
  mgNeg: number;
  egMin: number;
  egMax: number;
  egNeg: number;
  hasMg: boolean;
  signViols: number;
  phaseFlips: number;
}

export interface SignViolation {
  name: string;
  pair: number;
  value: number;
  expectedSign: -1 | 1;
  touches: number;
}

/** summarizes fitted term blocks (min/max/negative count, expected-sign inversions, and MG/EG flips) */
export function auditTermBlocks(
  spec: TermsSpec,
  values: Record<string, number>,
  touches?: Float64Array,
): { blocks: BlockAuditRow[]; violations: SignViolation[] } {
  const byPair = new Map<number, { mg?: TermEntry; eg?: TermEntry }>();
  const stems = new Map<string, { pairs: number[]; expectedSign: -1 | 0 | 1 }>();
  for (const e of spec.entries) {
    let p = byPair.get(e.pair);
    if (!p) {
      p = {};
      byPair.set(e.pair, p);
    }
    if (e.phase === 0) p.mg = e;
    else p.eg = e;
    const stem = e.block.replace(/_(MG|EG)$/, "");
    let st = stems.get(stem);
    if (!st) {
      st = { pairs: [], expectedSign: e.expectedSign };
      stems.set(stem, st);
    }
    if (st.pairs[st.pairs.length - 1] !== e.pair) st.pairs.push(e.pair);
  }

  const blocks: BlockAuditRow[] = [];
  const violations: SignViolation[] = [];
  for (const [stem, st] of stems) {
    let mgMin = Infinity;
    let mgMax = -Infinity;
    let mgNeg = 0;
    let egMin = Infinity;
    let egMax = -Infinity;
    let egNeg = 0;
    let hasMg = false;
    let signViols = 0;
    let phaseFlips = 0;
    for (const pair of st.pairs) {
      const pe = byPair.get(pair)!;
      const mgVal = pe.mg ? (values[pe.mg.name] ?? pe.mg.current) : 0;
      const egVal = pe.eg ? (values[pe.eg.name] ?? pe.eg.current) : 0;
      const t = touches ? touches[pair] : 0;
      if (pe.mg) {
        hasMg = true;
        if (mgVal < mgMin) mgMin = mgVal;
        if (mgVal > mgMax) mgMax = mgVal;
        if (mgVal < 0) mgNeg++;
        if (pe.mg.expectedSign !== 0 && mgVal * pe.mg.expectedSign < 0) {
          signViols++;
          violations.push({ name: pe.mg.name, pair, value: mgVal, expectedSign: pe.mg.expectedSign, touches: t });
        }
      }
      if (pe.eg) {
        if (egVal < egMin) egMin = egVal;
        if (egVal > egMax) egMax = egVal;
        if (egVal < 0) egNeg++;
        if (pe.eg.expectedSign !== 0 && egVal * pe.eg.expectedSign < 0) {
          signViols++;
          violations.push({ name: pe.eg.name, pair, value: egVal, expectedSign: pe.eg.expectedSign, touches: t });
        }
      }
      if (pe.mg && pe.eg && mgVal * egVal < 0 && Math.min(Math.abs(mgVal), Math.abs(egVal)) >= 5) {
        phaseFlips++;
      }
    }
    blocks.push({
      stem,
      count: st.pairs.length,
      expectedSign: st.expectedSign,
      mgMin: hasMg ? mgMin : 0,
      mgMax: hasMg ? mgMax : 0,
      mgNeg,
      egMin: Number.isFinite(egMin) ? egMin : 0,
      egMax: Number.isFinite(egMax) ? egMax : 0,
      egNeg,
      hasMg,
      signViols,
      phaseFlips,
    });
  }
  violations.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  return { blocks, violations };
}
