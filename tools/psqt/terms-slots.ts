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
export const F_PASSED_OUR_KING_AHEAD = 42;
export const F_PASSED_ENEMY_KING_AHEAD = 43;
export const F_PASSED_MULTI_CONN = 44;
export const F_PASSED_MULTI_SPLIT = 45;
/** shelter [onKing][file][ownDist] (128) and storm [blocked][edgeFile][theirDist] (64) */
export const F_SHELTER = 46;
export const F_STORM = 174;

// ---- pieces.ts linear terms ----
/** piece x pawn count (N, B, R, Q) centered at pawns - 4 */
export const F_PIECE_OWN_PAWN = 238;
export const F_PIECE_ENE_PAWN = 242;
export const F_MOB_KNIGHT = 246;
export const F_MOB_BISHOP = 255;
export const F_MOB_ROOK = 269;
export const F_MOB_QUEEN = 284;
export const F_OUTPOST_KNIGHT = 312;
export const F_OUTPOST_BISHOP = 316;
export const F_BEHIND_KNIGHT = 320;
export const F_BEHIND_BISHOP = 321;
export const F_BISHOP_PAIR = 322;
export const F_BISHOP_LONG = 323;
export const F_BISHOP_PAWNS = 324;
export const F_BISHOP_RAMMED = 325;
export const F_BISHOP_BAD_PAWNS = 326;
export const F_BISHOP_XRAY_PAWNS = 327;
export const F_ROOK_FILE = 328;
export const F_FLANK_ATTACK = 330;
export const F_PASSED_ADVANCE = 331;
export const F_PASSED_OWN_BLOCKED = 363;
export const F_PASSED_SAFE_PATH = 364;
export const F_PASSED_ROOK_BEHIND = 365;
export const F_PASSED_ENEMY_ROOK_BEHIND = 366;
export const F_PASSED_DEFENDED_STOP_SAFE = 367;
export const F_PASSED_DEFENDED_STOP_ATT = 368;
export const F_PASSED_SQUARE = 369;
export const F_THREAT_WEAK_PAWN = 370;
export const F_THREAT_MINOR_BY_PAWN = 371;
export const F_THREAT_MINOR_BY_MINOR = 372;
export const F_THREAT_MINOR_BY_MAJOR = 373;
export const F_THREAT_ROOK_BY_LESSER = 374;
export const F_THREAT_MINOR_BY_KING = 375;
export const F_THREAT_ROOK_BY_KING = 376;
export const F_THREAT_QUEEN = 377;
export const F_THREAT_OVERLOADED = 378;
export const F_THREAT_PUSH = 379;
export const F_PASSED_OUR_KING_PROMO = 380;
export const F_PASSED_THEIR_KING_PROMO = 381;
export const F_PASSED_AHEAD_ENEMY = 382;
export const F_ROOK_QUEEN_FILE = 383;

/** total linear eval-term (MG, EG) feature pairs */
export const TERM_PAIRS = 384;

// ---- weight vector layout (MG at 2*i, EG at 2*i + 1 for term blocks) ----
export const T_LEAF_OFF = 0;
export const T_SH_PAR_OFF = 768;
export const T_ST_PAR_OFF = 800;
export const T_MOB_PAR_OFF = 832;
/** total weights in terms-only mode */
export const TERM_WEIGHTS = 840;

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
export const J_PNP_LEAF_OFF = J_PP_LEAF_OFF + 4608 * 2;
export const J_FM_PAR_OFF = J_PNP_LEAF_OFF + 12288 * 2;
export const J_FM_LEAF_OFF = J_FM_PAR_OFF + 1024;
/** total weights in joint terms + kb32-oppq + pawnpair-kmir + pnp-pmir + kp-filemask-full EG mode */
export const JOINT_WEIGHTS = J_FM_LEAF_OFF + 4096;
/** optional compact PP_REL v2 (1,632 dual-phase entries = 3,264 floats) appended after KP_FM_EG */
export const J_PPREL_LEAF_OFF = JOINT_WEIGHTS;
export const JOINT_PPREL_WEIGHTS = J_PPREL_LEAF_OFF + 1632 * 2;
/** optional 3x3 king-pawn shield + storm bitmask tables (512 shared parents + 1,024 leaves x 2 tables x MG/EG) */
export const J_SHST9_PAR_OFF = JOINT_PPREL_WEIGHTS;
export const J_SHST9_LEAF_OFF = J_SHST9_PAR_OFF + 512 * 4;
export const JOINT_SHST9_WEIGHTS = J_SHST9_LEAF_OFF + 1024 * 4;
