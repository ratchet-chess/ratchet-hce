/**
 * Feature and weight indices shared by tools/psqt/terms-kernel.ts (AssemblyScript) and
 * tools/psqt/terms-map.ts / terms-fit.ts (TypeScript). Holds only plain numeric constants so both
 * toolchains import it directly, matching engines/ratchet/stats-slots.ts.
 */

// ---- pawns.ts linear terms ----
export const F_PAWN_BACKWARD = 0;
export const F_PAWN_BACKWARD_OPEN = 1;
export const F_PAWN_DOUBLED = 2;
export const F_PAWN_DOUBLED2 = 3;
export const F_PAWN_ISOLATED = 4;
export const F_PAWN_ISOLATED_OPEN = 5;
export const F_PAWN_BLOCKED_5 = 6;
export const F_PAWN_BLOCKED_6 = 7;
/** rank tables: r in 1..6 (6 slots) or 1..5 (5 slots), indexed by r - 1 */
export const F_PAWN_PASSED = 8;
export const F_PAWN_CANDIDATE = 14;
export const F_PAWN_PHALANX = 19;
export const F_PAWN_DEFENDER = 25;
export const F_PASSED_OUR_KING = 30;
export const F_PASSED_THEIR_KING = 36;
/** shelter [onKing][file][ownDist] (128) and storm [blocked][edgeFile][theirDist] (64) */
export const F_SHELTER = 42;
export const F_STORM = 170;

// ---- pieces.ts linear terms ----
export const F_MOB_KNIGHT = 234;
export const F_MOB_BISHOP = 243;
export const F_MOB_ROOK = 257;
export const F_MOB_QUEEN = 272;
export const F_OUTPOST_KNIGHT = 300;
export const F_OUTPOST_BISHOP = 304;
export const F_BEHIND_KNIGHT = 308;
export const F_BEHIND_BISHOP = 309;
export const F_BISHOP_PAIR = 310;
export const F_BISHOP_LONG = 311;
export const F_BISHOP_PAWNS = 312;
export const F_BISHOP_RAMMED = 313;
export const F_BISHOP_BAD_PAWNS = 314;
export const F_BISHOP_XRAY_PAWNS = 315;
export const F_ROOK_FILE = 316;
export const F_FLANK_ATTACK = 318;
export const F_PASSED_ADVANCE = 319;
export const F_PASSED_SAFE_PATH = 351;
export const F_PASSED_ROOK_BEHIND = 352;
export const F_PASSED_ENEMY_ROOK_BEHIND = 353;
export const F_PASSED_DEFENDED_STOP = 354;
export const F_PASSED_SQUARE = 355;
export const F_THREAT_WEAK_PAWN = 356;
export const F_THREAT_MINOR_BY_PAWN = 357;
export const F_THREAT_MINOR_BY_MINOR = 358;
export const F_THREAT_MINOR_BY_MAJOR = 359;
export const F_THREAT_ROOK_BY_LESSER = 360;
export const F_THREAT_MINOR_BY_KING = 361;
export const F_THREAT_ROOK_BY_KING = 362;
export const F_THREAT_QUEEN = 363;
export const F_THREAT_OVERLOADED = 364;
export const F_THREAT_PUSH = 365;

/** total linear eval-term (MG, EG) feature pairs */
export const TERM_PAIRS = 366;

// ---- weight vector layout (MG at 2*i, EG at 2*i + 1 for term blocks) ----
export const T_LEAF_OFF = 0;
export const T_SH_PAR_OFF = 732;
export const T_ST_PAR_OFF = 764;
export const T_MOB_PAR_OFF = 796;
/** total weights in terms-only mode */
export const TERM_WEIGHTS = 804;

// ---- joint PSQT (qstates=2) + pawnpair-kmir layout appended after TERM_WEIGHTS ----
export const J_BUCKET = 1280;
export const J_FLAT_OFF = TERM_WEIGHTS;
export const J_KB_OFF = J_FLAT_OFF + J_BUCKET;
export const J_STATE_OFF = J_KB_OFF + 32 * J_BUCKET;
export const J_LEAF_OFF = J_STATE_OFF + 2 * J_BUCKET;
export const J_KING_BASE_OFF = J_LEAF_OFF + 64 * J_BUCKET;
export const J_KING_STATE_OFF = J_KING_BASE_OFF + 128;
export const J_PP_PAR_OFF = J_KING_STATE_OFF + 2 * 128;
export const J_PP_LEAF_OFF = J_PP_PAR_OFF + 2304 * 2;
export const J_PNP_BSHADE_OFF = J_PP_LEAF_OFF + 4608 * 2;
export const J_PNP_LEAF_OFF = J_PNP_BSHADE_OFF + 192 * 2;
export const J_PPREL_LEAF_OFF = J_PNP_LEAF_OFF + 12288 * 2;
export const J_FM_PAR_OFF = J_PPREL_LEAF_OFF + 2352 * 2;
export const J_FM_LEAF_OFF = J_FM_PAR_OFF + 1024;
/** total weights in joint terms + kb32-oppq + pawnpair-kmir + pnp-pmir + pp-rel + kp-filemask-full EG mode */
export const JOINT_WEIGHTS = J_FM_LEAF_OFF + 4096;
