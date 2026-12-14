/**
 * Every tunable constant of the Ratchet engine, the one file the Texel and SPSA maps
 * point at. Scores are in the engine's unit, a quarter centipawn (eval.ts
 * UNITS_PER_CP), so the hand-seeded middlegame pawn is 400.
 *
 * A constant taken from another engine is converted by that engine's middlegame
 * pawn and labeled with it, as a seed: SPSA retunes the search margins after each
 * eval retune. A constant with no engine named is Ratchet's own seed.
 */

// ---------------------------------------------------------------- eval

/** material by piece type (none, P, N, B, R, Q, K), middlegame and endgame; hand-seeded, Texel-tuned */
export const MAT_MG: StaticArray<i32> = [0, 267, 1757, 1460, 2014, 4376, 0];
export const MAT_EG: StaticArray<i32> = [0, 700, 2463, 2508, 4596, 8075, 0];

/**
 * The side to move's bonus, added as a (middlegame, endgame) pair before the
 * blend (Stash 37 Initiative). Feature: Tempo.
 */
export const TEMPO_MG = 111;
export const TEMPO_EG = 196;

/**
 * KXK mop-up, vendor/cpw/pages/Mop-up_Evaluation.wiki: per step of the bare
 * king's center distance, and per step the kings close.
 */
export const MOPUP_EDGE = 80;
export const MOPUP_CLOSE = 32;
/**
 * KBNK: per step the bare king nears a corner of the bishop's color (eval.ts cornerDistance). Twice MOPUP_EDGE, so a
 * step along an edge toward that corner gains even where the edge term falls
 */
export const MOPUP_CORNER = 160;
/**
 * Known-win score for a bitbase-won KPK ending (kpk.ts): base bonus added to MAT_EG[PAWN], per relative rank of the
 * pawn, and per step the strong king nears the pawn's stop square (Stockfish 15 Endgame<KPK> and Stash 37 eval_kpk).
 * Scaled below Ratchet's KRvK and KNPvK evals because Ratchet has no separate known-win score band. Feature: KPK.
 */
export const KPK_WIN = 1000;
export const KPK_RANK = 64;
export const KPK_KING = 8;

// King piece-square tables from White's side, indexed by square: a1 = 0, so rank 1 is
// the first row. Non-king piece-square tables are horizontally mirrored and king-bucketed
// in psq-tables.ts.
export const KING_MG: StaticArray<i32> = [
  -193, -45, 25, -81, 77,  39,  57,  -62,
   57,  97,  175, 182, 178,   195,  155,  129,
   219,   189,   165, 126,  155,  194,  313,  261,
   113,  45, 84, 86, 69, 76,  157,  208,
    -84, -173, -52, -159, -211,  -63,   -150,   -20,
  -72, -64, -181, -434, -416, -116,   19, -15,
   -291, -534, -589, -563, -637, -432,   -407,  -218,
  -1491,  -1315, -839,  -1209,  -1071,  -794,  -1241,  -1654,
];
export const KING_EG: StaticArray<i32> = [
     71,  -168,   252,   249,    123,   140,   -115,   66,
   -27,  -89,   285,    214,   305,    193,     -39,   -9,
   151,  47,   513,    453,   496,    435,   51,   149,
   226,  191,   560,   541,   602,   535,  184,    151,
   249,  230,   564,   587,   705,   515,   327,    185,
   166,  188,   537,   517,    536,   468,   240,    184,
  -82,  210,    522,  393,  499,  399,  251,  -69,
  -293,  366,   504,  329,  385,  397,  398, -191,
];

// ---------------------------------------------------------------- pawns
// Stash 37 kp_eval.c, converted by its PAWN_MG_SCORE 103; each pair is (middlegame, endgame). Feature: Pawn_Structure.

/**
 * A backward pawn that is not isolated, on a file an enemy pawn closes: its
 * stop square attacked by an enemy pawn and out of reach of its own,
 * Ethereal 12.75 PawnBackwards. Feature: Backward_Pawn.
 */
export const PAWN_BACKWARD_MG = -12;
export const PAWN_BACKWARD_EG = -28;
/** the same on a file no enemy pawn closes, Stash 37 BackwardPenalty. Feature: Backward_Pawn. */
export const PAWN_BACKWARD_OPEN_MG = -44;
export const PAWN_BACKWARD_OPEN_EG = -149;
/** a pawn with a friendly pawn directly behind it, Stash 37 DoubledPenalty. Feature: Doubled_Pawn. */
export const PAWN_DOUBLED_MG = -50;
export const PAWN_DOUBLED_EG = -214;
/**
 * A pawn with a friendly pawn two ranks behind it, Weiss 4024a5e PawnDoubled2;
 * Lynx 8940a21e file-indexed table not taken. Feature: Doubled_Pawn.
 */
export const PAWN_DOUBLED2_MG = -26;
export const PAWN_DOUBLED2_EG = -99;
/** an isolated pawn on a file an enemy pawn closes, Stash 37 IsolatedPenalty. Feature: Isolated_Pawn. */
export const PAWN_ISOLATED_MG = 0;
export const PAWN_ISOLATED_EG = -3;
/**
 * An isolated pawn on a file no enemy pawn closes, Stockfish 8c3d9d99
 * WeakUnopposed; flat Weiss 2.0 form not taken. Feature: Isolated_Pawn.
 */
export const PAWN_ISOLATED_OPEN_MG = -45;
export const PAWN_ISOLATED_OPEN_EG = -122;
/**
 * A pawn rammed against an enemy pawn on relative ranks 5 and 6,
 * Stockfish 7225d254 BlockedPawn. Feature: Pawn_Rams_(Bitboards).
 */
export const PAWN_BLOCKED_5_MG = -9;
export const PAWN_BLOCKED_5_EG = -73;
export const PAWN_BLOCKED_6_MG = 16;
export const PAWN_BLOCKED_6_EG = -162;
/**
 * A passed pawn by relative rank: no enemy pawn ahead on its file or the next;
 * Stash 37 PassedBonus. Feature: Passed_Pawn.
 */
export const PAWN_PASSED_MG: StaticArray<i32> = [0, -255, -204, -118, -20, -4, 71, 0];
export const PAWN_PASSED_EG: StaticArray<i32> = [0, -122, -35, 33, 120, 208, 329, 0];
/**
 * A candidate by relative rank: not passed, no enemy pawn ahead on its file,
 * and every square of its path an enemy pawn attacks is attacked as often by
 * its own; seeded from Ethereal 12.75 PawnCandidatePasser at its PawnValue 82.
 * Feature: Candidate_Passed_Pawn.
 */
export const PAWN_CANDIDATE_MG: StaticArray<i32> = [0, -24, -39, -5, -16, -18, 0, 0];
export const PAWN_CANDIDATE_EG: StaticArray<i32> = [0, -17, 17, 48, 113, 13, 0, 0];
/**
 * A pawn with a friendly pawn beside it on the next file, by relative rank;
 * Stash 37 PhalanxBonus. Feature: Connected_Pawns.
 */
export const PAWN_PHALANX_MG: StaticArray<i32> = [0, 57, 99, 98, 121, 376, 756, 0];
export const PAWN_PHALANX_EG: StaticArray<i32> = [0, 14, 55, 126, 294, 784, 2100, 0];
/**
 * A pawn defending a friendly pawn, by the defender's relative rank;
 * Stash 37 DefenderBonus. Feature: Connected_Pawns.
 */
export const PAWN_DEFENDER_MG: StaticArray<i32> = [0, 10, -18, 15, 109, 362, 0, 0];
export const PAWN_DEFENDER_EG: StaticArray<i32> = [0, 3, 45, 149, 287, 696, 0, 0];
/**
 * A passed pawn, per step of its distance from its own king, by relative rank;
 * seeded by lines through Stash 37 PassedOurKingDistance's 2-D table, ranks 1 and 2 from Ethereal 12.75
 * PassedFriendlyDistance at its PawnValue 82. Feature: King_Pawn_Tropism.
 */
export const PASSED_OUR_KING_MG: StaticArray<i32> = [0, 3, 7, 15, 14, 21, 81, 0];
export const PASSED_OUR_KING_EG: StaticArray<i32> = [0, -21, -39, -55, -59, -71, -207, 0];
/** the same from the enemy king */
export const PASSED_THEIR_KING_MG: StaticArray<i32> = [0, 30, 22, 11, 9, 21, -46, 0];
export const PASSED_THEIR_KING_EG: StaticArray<i32> = [0, 27, 38, 60, 83, 131, 333, 0];

// ---------------------------------------------------------------- endgame scaling
// Stash 37 eval_scale_endgame: the endgame half times a factor of 256, set by hand
// there as here, so the tuner leaves it alone. Feature: Draw_Evaluation.

/** opposite bishops with other pieces: 71 + 9 per piece and pawn of the strong side */
export const SCALE_OCB_PIECES = 71;
export const SCALE_OCB_PIECES_PER = 9;
/** opposite bishops alone: 33 + 21 per passed pawn of the strong side */
export const SCALE_OCB = 33;
export const SCALE_OCB_PASSED = 21;
/** a minor and one pawn against a minor, where no draw rule holds: Lynx 1d3047b5's half. Feature: Draw_Evaluation. */
export const SCALE_MINOR_PAWN = 128;
/**
 * a rook and a pawn against a rook, the defending king in the pawn's span and no Stash 37 defense found: Stash halves
 * it; fitted to the Syzygy tables over the Texel set's and random positions, 32. Feature: Draw_Evaluation.
 */
export const SCALE_ROOK_SPAN = 32;
/** any other ending: 177 + 13 per pawn of the strong side, at most 256 */
export const SCALE_BASE = 177;
export const SCALE_PER_PAWN = 13;

// ---------------------------------------------------------------- pieces and attack maps (pieces.ts)

// Seeds: each term's source engine, converted by its middlegame pawn: Stash 37's PAWN_MG_SCORE 103, Ethereal 12.75's
// PawnValue 82, Weiss c735b8f's P_MG 104, Laser 1.7's PIECE_VALUES pawn 100. Feature: Material.

/** mobility by count, Stash 37 KnightMobility, BishopMobility, RookMobility and QueenMobility. Feature: Mobility. */
export const MOB_KNIGHT_MG: StaticArray<i32> = [
  -613, -497, -418, -356, -313, -277, -239, -203,
  -170,
];
export const MOB_KNIGHT_EG: StaticArray<i32> = [
  -844, -385, -180, -90, -36, 10, 20, 21,
  -15,
];
export const MOB_BISHOP_MG: StaticArray<i32> = [
  -62, -2, 31, 53, 73, 87, 101, 107,
  116, 127, 130, 141, 101, 133,
];
export const MOB_BISHOP_EG: StaticArray<i32> = [
  -538, -318, -218, -156, -126, -94, -87, -97,
  -103, -137, -151, -179, -163, -244,
];
export const MOB_ROOK_MG: StaticArray<i32> = [
  213, 422, 507, 522, 538, 541, 551, 551,
  567, 572, 569, 572, 567, 592, 606,
];
export const MOB_ROOK_EG: StaticArray<i32> = [
  -992, -670, -498, -395, -321, -281, -237, -208,
  -186, -170, -143, -123, -111, -110, -127,
];
export const MOB_QUEEN_MG: StaticArray<i32> = [
  144, 670, 699, 717, 735, 739, 746, 754,
  759, 761, 767, 770, 777, 782, 785, 788,
  794, 807, 827, 869, 896, 948, 1000, 1117,
  1176, 1225, 980, 1034,
];
export const MOB_QUEEN_EG: StaticArray<i32> = [
  -1529, -1747, -1544, -1331, -1231, -1102, -982, -914,
  -857, -814, -796, -762, -759, -754, -737, -742,
  -768, -803, -854, -935, -1043, -1172, -1326, -1593,
  -1788, -1973, -1886, -2194,
];
/** outposts by [outside file][pawn-defended], Ethereal 12.75 KnightOutpost and BishopOutpost. Feature: Outposts. */
export const OUTPOST_KNIGHT_MG: StaticArray<i32> = [
  -3, 50, 82, 103,
];
export const OUTPOST_KNIGHT_EG: StaticArray<i32> = [
  -75, -20, -66, -23,
];
export const OUTPOST_BISHOP_MG: StaticArray<i32> = [
  14, 83, 7, 123,
];
export const OUTPOST_BISHOP_EG: StaticArray<i32> = [
  -45, -2, -23, 19,
];
/**
 * A minor directly behind any pawn, Ethereal 12.75 KnightBehindPawn and
 * BishopBehindPawn. Feature: Minor_Behind_Pawn.
 */
export const BEHIND_KNIGHT_MG = 63;
export const BEHIND_KNIGHT_EG = 186;
export const BEHIND_BISHOP_MG = 68;
export const BEHIND_BISHOP_EG = 81;
/** a knight four to seven squares from both kings, Ethereal 12.75 KnightInSiberia. Feature: Knight_In_Siberia. */
export const FAR_KNIGHT_MG: StaticArray<i32> = [
  -42, -57, -47, -44,
];
export const FAR_KNIGHT_EG: StaticArray<i32> = [
  46, 73, 72, 84,
];
/** the bishop pair, Ethereal 12.75 BishopPair. Feature: Bishop_Pair. */
export const BISHOP_PAIR_MG = 51;
export const BISHOP_PAIR_EG = 398;
/**
 * A bishop that sees both center squares from a long diagonal, Ethereal 12.75
 * BishopLongDiagonal. Feature: Bishop_Long_Diagonal.
 */
export const BISHOP_LONG_MG = 85;
export const BISHOP_LONG_EG = 246;
/** per own pawn on the bishop's color, Laser 1.7 BISHOP_PAWN_COLOR_PENALTY. Feature: Bad_Bishop. */
export const BISHOP_PAWNS_MG = 12;
export const BISHOP_PAWNS_EG = 42;
/** per rammed own pawn on the bishop's color, Laser 1.7 BISHOP_RAMMED_PAWN_COLOR_PENALTY. Feature: Bad_Bishop. */
export const BISHOP_RAMMED_MG = -14;
export const BISHOP_RAMMED_EG = -85;
/**
 * Same-color own pawns times central blocked own pawns, Weiss 11a0f72
 * BishopBadP (CPW Bad_Bishop). Feature: Bad_Bishop.
 */
export const BISHOP_BAD_PAWNS_MG = -1;
export const BISHOP_BAD_PAWNS_EG = -5;
/** enemy pawns on a bishop's empty-board diagonals, Stockfish a91cb9fc BishopXRayPawns. Feature: Bishop_X-Ray_Pawns. */
export const BISHOP_XRAY_PAWNS_MG = -35;
export const BISHOP_XRAY_PAWNS_EG = 7;
/**
 * A bishop aligned with the enemy king area through non-pawns when not
 * attacking its zone, Stockfish d1ec10cd BishopOnKingRing.
 * Feature: Bishop_on_King_Ring.
 */
export const BISHOP_KING_RING_MG = 40;
export const BISHOP_KING_RING_EG = 28;
/** a rook on a semi-open and an open file, Ethereal 12.75 RookFile. Feature: Rook_on_Open_File. */
export const ROOK_FILE_MG: StaticArray<i32> = [
  46, 94,
];
export const ROOK_FILE_EG: StaticArray<i32> = [
  9, -6,
];
/** a rook on the enemy queen's file, Stash 37 RookXrayQueen. Feature: Rook_on_Queen_File. */
export const ROOK_QUEEN_FILE_MG = 61;
export const ROOK_QUEEN_FILE_EG = -70;
/**
 * A rook hemmed in by its own king, with and without castling rights, Stash 37
 * RookTrapped and RookBuried. Feature: Trapped_Pieces.
 */
export const ROOK_TRAPPED_MG = -89;
export const ROOK_TRAPPED_EG = -25;
export const ROOK_BURIED_MG = -104;
export const ROOK_BURIED_EG = -21;
/**
 * Phase-gated early-middlegame space, Clockwork 958d0d0 evaluate_sf_space and
 * Stockfish db59696a space (CPW Space). Feature: Space.
 */
export const SPACE_MG = 10;
export const SPACE_EG = -69;

// King safety, Ethereal 12.75 evaluateKings and evaluateKingsPawns: the safety sum's terms, in the units its square
// reads (pieces.ts KS_DIV_MG). Every SAFETY_*_EG value is in a quarter of that unit, with a divisor to match
// (pieces.ts KS_DIV_EG).
// Features: King_Safety#Attacking_King_Zone, King_Safety#Pawn_Shield, King_Safety#Pawn_Storm.
/**
 * The pawn shield by [king's file][file][own pawn's distance, 7 for none],
 * Ethereal 12.75 KingShelter. Feature: King_Safety#Pawn_Shield.
 */
export const SHELTER_MG: StaticArray<i32> = [
  -58, 9, 76, 81, 61, -31, -404, -70,
  20, 51, -19, -2, 4, 228, -225, -79,
  14, 2, 20, 43, 33, 171, 93, -4,
  6, 5, 0, 39, 35, 57, -110, -41,
  37, 36, 39, 72, 39, 44, -441, -64,
  30, -5, -23, 7, 16, 64, -165, -31,
  32, -15, -11, 29, 38, 109, -280, -37,
  -66, -21, 39, 55, 40, -27, -460, -91,
  0, 187, 108, -16, -198, -793, -814, -129,
  0, 76, 29, -6, 56, 160, -387, -68,
  0, 79, -13, -1, 5, -96, -168, -54,
  0, 105, 10, 19, 142, 59, -538, -95,
  0, 83, -20, -6, 63, -43, -446, -75,
  0, 65, -1, -11, 74, -59, -528, -83,
  0, 52, -9, -22, 47, -96, -426, -100,
  0, 130, 57, -39, -132, -360, -730, -198,
];
export const SHELTER_EG: StaticArray<i32> = [
  128, 86, 14, -8, 40, 39, 249, 43,
  37, -38, 17, -51, -32, -242, 280, -11,
  99, 46, 40, -25, 4, -51, 57, 48,
  110, 33, 11, -70, -104, -39, 23, -69,
  117, 31, 32, -72, -114, -25, 99, -43,
  56, 22, 31, -44, -66, -13, 71, 29,
  34, 6, 21, -72, -96, -148, 14, -10,
  87, 61, -10, -25, -8, 22, 94, 33,
  0, -55, -2, 28, 150, 406, 26, 59,
  0, -4, 106, 49, 5, 2, 31, 89,
  0, -50, -21, -60, -96, 5, -3, -19,
  0, 5, 61, -4, -169, -128, 188, -23,
  0, 10, 64, 18, -119, -109, 220, -49,
  0, -31, 10, -40, -110, 47, 84, 20,
  0, -42, 81, 4, -53, 10, 177, 76,
  0, -98, -37, -85, 3, -17, 123, 53,
];
/**
 * The pawn storm by [blocked][file from the edge][enemy pawn's distance, 7 for
 * none], Ethereal 12.75 KingStorm; a blocked file has an enemy pawn, at
 * distance 1 or more, so those rows' first and last cells are never read.
 * Feature: King_Safety#Pawn_Storm.
 */
export const STORM_MG: StaticArray<i32> = [
  122, 284, 235, -49, -28, -17, -15, -78,
  145, 229, 204, 40, -16, -33, -6, -66,
  274, 245, 238, 74, 11, -13, -52, -43,
  221, 175, 168, 11, 1, 6, -25, -47,
  0, -88, 91, 21, 10, 11, 241, 0,
  0, -73, 182, 64, -48, -67, 139, 0,
  0, -166, 241, 27, -62, -54, 107, 0,
  0, -5, 220, 43, 12, 40, 299, 0,
];
export const STORM_EG: StaticArray<i32> = [
  204, 104, 104, 87, 38, 30, 64, -31,
  122, 35, 51, 2, 22, 30, 41, -1,
  100, -23, 13, -38, -12, 21, 50, 15,
  109, -54, 40, -3, -42, -42, -12, -20,
  0, -78, -138, -75, -64, -73, -84, 0,
  0, -205, -223, -164, -32, 10, 36, 0,
  0, -302, -166, -76, 19, -6, -42, 0,
  0, -127, -210, -119, -41, -47, -94, 0,
];
/**
 * Shelter's and storm's share of the safety sum, Ethereal 12.75 SafetyShelter
 * and SafetyStorm. Features: King_Safety#Pawn_Shield, King_Safety#Pawn_Storm.
 */
export const SAFETY_SHELTER_MG: StaticArray<i32> = [
  -302, -104, -109, 60, 148, 229, -1306, -101,
  0, -217, -225, -124, 133, -106, -743, -297,
];
export const SAFETY_SHELTER_EG: StaticArray<i32> = [
  9, -37, 4, 200, 96, -738, 534, -217,
  0, 96, 324, 155, -80, -605, -577, -223,
];
export const SAFETY_STORM_MG: StaticArray<i32> = [
  366, 458, 280, 88, 119, 91, 77, 55,
  0, 5, 255, 32, -50, -44, 496, 0,
];
export const SAFETY_STORM_EG: StaticArray<i32> = [
  242, 240, 472, 13, -34, -102, -15, -155,
  0, 0, 164, -211, 164, 39, 909, 0,
];
/** per attacker reaching the king's area */
export const SAFETY_KNIGHT_MG = 228;
export const SAFETY_KNIGHT_EG = 392;
export const SAFETY_BISHOP_MG = 255;
export const SAFETY_BISHOP_EG = 314;
export const SAFETY_ROOK_MG = 287;
export const SAFETY_ROOK_EG = 219;
export const SAFETY_QUEEN_MG = 179;
export const SAFETY_QUEEN_EG = 197;
/**
 * Per attack on the area; Ethereal 12.75 SafetyAttackValue times 9/12, its
 * rescale of the count to a 9-square area left out.
 * Feature: King_Safety#Attacking_King_Zone.
 */
export const SAFETY_ATTACK_MG = 105;
export const SAFETY_ATTACK_EG = 30;
/** per weak square of the area */
export const SAFETY_WEAK_MG = 193;
export const SAFETY_WEAK_EG = -6;
/** the attacker has no queen */
export const SAFETY_NO_QUEEN_MG = -1067;
export const SAFETY_NO_QUEEN_EG = -348;
/** per safe check */
export const SAFETY_CHECK_QUEEN_MG = 339;
export const SAFETY_CHECK_QUEEN_EG = 840;
export const SAFETY_CHECK_ROOK_MG = 792;
export const SAFETY_CHECK_ROOK_EG = 812;
export const SAFETY_CHECK_BISHOP_MG = 488;
export const SAFETY_CHECK_BISHOP_EG = 1072;
export const SAFETY_CHECK_KNIGHT_MG = 609;
export const SAFETY_CHECK_KNIGHT_EG = 707;
/**
 * Per unsafe check, Stash 37 UnsafeCheck; its S(18, 85) restated for
 * Ethereal 12.75 evaluateKings' divisors, then converted.
 * Feature: King_Safety#Attacking_King_Zone.
 */
export const SAFETY_UNSAFE_MG = 67;
export const SAFETY_UNSAFE_EG = 26;
/** the sum's offset */
export const SAFETY_OFFSET_MG = -47;
export const SAFETY_OFFSET_EG = -47;

// The king's flank: its wing, four files wide, on its side's first five ranks (pieces.ts KING_FLANK). 0 turns a value
// off. The SAFETY_FLANK_ values were fit alone with every other value fixed: results/tuning.md, the local-search row.
/**
 * per flank square the enemy attacks, and per one it attacks twice, in the safety sum; Clockwork bedb1e8's four
 * KS_FLANK weights in its sum. Not taken: Stockfish 11 Evaluation::king's one count, squared, inside its king danger,
 * since this sum is squared whole. Feature: King_Safety#Square_Control.
 */
export const SAFETY_FLANK_ATTACK_MG = 38;
export const SAFETY_FLANK_ATTACK_EG = -1;
export const SAFETY_FLANK_ATTACK2_MG = 42;
export const SAFETY_FLANK_ATTACK2_EG = -2;
/** per flank square the king's side defends, and per one it defends twice */
export const SAFETY_FLANK_DEFENSE_MG = -6;
export const SAFETY_FLANK_DEFENSE_EG = -1;
export const SAFETY_FLANK_DEFENSE2_MG = -47;
export const SAFETY_FLANK_DEFENSE2_EG = 8;
/**
 * a penalty outside the sum, so it counts before two attackers reach the king's area: per attacked flank square,
 * with a square attacked twice counted twice; Stockfish 11 FlankAttacks. Feature: King_Safety#Square_Control.
 */
export const FLANK_ATTACK_MG = -24;
export const FLANK_ATTACK_EG = -17;

// Passed pawns outside the king-pawn table, Ethereal 12.75 evaluatePassed and Weiss c735b8f EvalPassedPawns.
// Feature: Passed_Pawn.
/**
 * By [can advance][safe to advance][rank]; each cell is Ethereal 12.75
 * PassedPawn's less its blocked and unsafe cell, since pawns.ts has the rank's
 * base value. Feature: Passed_Pawn.
 */
export const PASSED_ADVANCE_MG: StaticArray<i32> = [
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 25, 22, 48, 18, 54, 27, 0,
  0, 33, 14, 22, 12, 19, 193, 0,
  0, 25, 4, 8, 37, 153, 452, 0,
];
export const PASSED_ADVANCE_EG: StaticArray<i32> = [
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 92, 41, 8, 28, 28, -133, 0,
  0, 76, 66, 90, 109, 94, 279, 0,
  0, 115, 87, 137, 223, 342, 572, 0,
];
/** no enemy piece or attack on the pawn or its path, Ethereal 12.75 PassedSafePromotionPath. Feature: Passed_Pawn. */
export const PASSED_SAFE_PATH_MG = -6;
export const PASSED_SAFE_PATH_EG = 136;
/** an own rook behind the pawn on its file, Weiss c735b8f PassedRookBack. Feature: Tarrasch_Rule. */
export const PASSED_ROOK_BEHIND_MG = -32;
export const PASSED_ROOK_BEHIND_EG = 161;
/** an enemy rook or queen behind the passer on its file (Sirius idea, no constants taken) */
export const PASSED_ENEMY_ROOK_BEHIND_MG = 30;
export const PASSED_ENEMY_ROOK_BEHIND_EG = -186;
/** a passer whose stop square is defended by an own piece (Sirius idea, no constants taken) */
export const PASSED_DEFENDED_STOP_MG = 21;
export const PASSED_DEFENDED_STOP_EG = 40;
/**
 * Rule of the square for an uncatchable passer in pawn endings, Weiss 3e95de9
 * PassedSquare (CPW Rule_of_the_Square). Feature: Rule_of_the_Square.
 */
export const PASSED_SQUARE_EG = 618;

// Threats, Ethereal 12.75 evaluateThreats: against the side named, except the push.
// Features: Hanging_Piece, Overloading, Threat_by_Pawn_Push.
export const THREAT_WEAK_PAWN_MG = -70;
export const THREAT_WEAK_PAWN_EG = -239;
export const THREAT_MINOR_BY_PAWN_MG = -288;
export const THREAT_MINOR_BY_PAWN_EG = -263;
export const THREAT_MINOR_BY_MINOR_MG = -35;
export const THREAT_MINOR_BY_MINOR_EG = -177;
export const THREAT_MINOR_BY_MAJOR_MG = -115;
export const THREAT_MINOR_BY_MAJOR_EG = -259;
export const THREAT_ROOK_BY_LESSER_MG = -158;
export const THREAT_ROOK_BY_LESSER_EG = -212;
export const THREAT_MINOR_BY_KING_MG = -85;
export const THREAT_MINOR_BY_KING_EG = -105;
export const THREAT_ROOK_BY_KING_MG = -39;
export const THREAT_ROOK_BY_KING_EG = -100;
export const THREAT_QUEEN_MG = -158;
export const THREAT_QUEEN_EG = -204;
export const THREAT_OVERLOADED_MG = -10;
export const THREAT_OVERLOADED_EG = -11;
export const THREAT_PUSH_MG = 44;
export const THREAT_PUSH_EG = 78;

// Complexity, Ethereal 12.75 evaluateComplexity: the endgame half's adjustment, seeded from its four terms.
// Feature: Initiative.
export const COMPLEXITY_PAWNS = 12;
export const COMPLEXITY_FLANKS = 538;
export const COMPLEXITY_ENDGAME = 264;
export const COMPLEXITY_OFFSET = -844;

// ---------------------------------------------------------------- search

/*
 * A value's comment cites the seed it started from, in its source's unit. The values
 * here are tuned since, so a seed records where a value began, not what it is.
 */

// ------------------------ search: iterative deepening

/**
 * Aspiration windows, Ethereal 0e47e9b aspirationWindow: from depth 4, delta 10
 * at its PawnValue 82, widened by half; search.ts think names where the form
 * differs. Feature: Aspiration_Windows.
 */
export const ASP_DEPTH = 4;
export const ASP_DELTA = 48;

// ------------------------ search: table, draws and repetition

/**
 * 1: at a node not expected to cut, the table cuts on a fail low only (Ethereal 311d110 search); 0 turns it off.
 * Stockfish 43e100ae Search::Worker::search's form, the node type equal to the bound's side up to a depth, is not
 * taken. Feature: Transposition_Table#Transposition_Table_Cutoffs.
 */
export const TT_CUT_NODE = 1;
/**
 * 1: a result for a key the table already holds overwrites an entry left by an earlier search, however deep that entry
 * is (Berserk fe1363a TTPut). 0 keeps a deeper entry of any age against a result that is not exact. A probe does not
 * refresh an entry's age, as in Berserk: with a refresh, the entry a node stores over would always be of this search.
 * Feature: Transposition_Table#Aging.
 */
export const TT_AGE_STORE = 1;
/**
 * A draw by repetition or the fifty-move rule scores +DRAW_JITTER or -DRAW_JITTER by a bit of the node count, so drawn
 * lines do not all look equal to the search: Stash 767fdb1 draw_score's (nodes & 2) - 1 at its PAWN_MG_SCORE 74. 0
 * scores every draw 0. Weiss e9021fb AlphaBeta's 8 - (nodes & 7) leans every draw toward the side to move, the form
 * not taken. Feature: Draw_Score_Randomization.
 */
export const DRAW_JITTER = 6;
/**
 * 1: a node with depth left whose side to move can repeat an earlier position raises alpha to the draw score before
 * its table probe (cycle.ts upcomingRepetition; Stockfish 91a76331 search's Step 3). The repeating move's child
 * returns the draw score, so on the plain tree the raise changes no value. 2: the horizon node raises too, before its
 * quiescence search (Stockfish e4f8a4fa search; Stash 079fcba search), where the quiet repeating move is not in the
 * tree and the raise adds it. 0 turns both off. Stockfish b7b7a3f3 qsearch raises inside the quiescence search as
 * well, the placement not taken. Feature: Upcoming_Repetition_Detection.
 */
export const UPCOMING_REP = 2;

// ------------------------ search: pruning before the move loop

/**
 * reverse futility, Stash f91e750 search: depth <= 7, 86 per ply less 79 when improving, at its PAWN_MG_SCORE 103.
 * The margin per ply grows by RFP_QUAD for each ply of depth, as Lynx f87f5d5f NegaMax adds a term quadratic in depth
 * and lowers its linear term. Features: Reverse_Futility_Pruning, Improving.
 */
export const RFP_DEPTH = 7;
export const RFP_MARGIN = 320;
export const RFP_QUAD = 17;
export const RFP_IMPROVING = 269;

/**
 * Razoring, Stash f91e750 search: depth <= 3, static eval + 120 per ply <=
 * alpha, at its PAWN_MG_SCORE 103. Feature: Razoring.
 */
export const RAZOR_DEPTH = 3;
/** at this depth or less, razoring returns qsearch's score without the null-window test */
export const RAZOR_QS_DEPTH = 2;
export const RAZOR_MARGIN = 817;
/**
 * 1: the last clause of Stash 13ac9e7 search's razoring. When the null-window qsearch does not fail low and beats beta
 * by one ply's margin, the node is searched a ply shallower. 0 turns it off. Clockwork 641d9f5 Worker::search tests
 * qsearch at alpha itself, down to depth 7 with a wider margin, the form not taken. Feature: Razoring.
 */
export const RAZOR_DROP = 1;

/**
 * Null move, Ethereal 12.75 search's base and eval cap with a granular depth
 * slope `(depth * NMP_DEPTH_MUL) >> 8` (Clockwork 641d9f5 Worker::search)
 * seeded at 64 (depth / 4, Weiss 95b0951 AlphaBeta). Not taken: Stockfish 15
 * search's steeper depth / 3 and Clockwork 641d9f5's improving term in R.
 * Feature: Depth_Reduction_R.
 */
export const NMP_DEPTH = 2;
export const NMP_BASE = 4;
export const NMP_DEPTH_MUL = 89;
export const NMP_EVAL_DIV = 1324;
export const NMP_EVAL_MAX = 3;
/**
 * 1: the null move is tried at an expected cut node only (Stash f91e750 search); 0 tries it at every non-PV node, as
 * Ethereal 12.75 search does. Feature: Null_Move_Pruning.
 */
export const NMP_CUT_NODE = 1;
/**
 * The null move needs the eval at or above beta by this much: Stash 8546bfe search's 30 at its PAWN_MG_SCORE 103. 0
 * gives the plain test, eval >= beta. Feature: Null_Move_Pruning.
 */
export const NMP_EVAL_MARGIN = 149;
/**
 * 1: the null move also needs the static eval at or above beta + NMP_STATIC_BASE - NMP_STATIC_PER * depth,
 * Weiss c735b8f AlphaBeta: 138 and 13 at its P_MG 104, a gate that eases with depth. 0 turns it off. Stockfish 11
 * search's gate also eases when improving, the form not taken. Feature: Null_Move_Pruning.
 */
export const NMP_STATIC = 1;
export const NMP_STATIC_BASE = 690;
export const NMP_STATIC_PER = 62;

/**
 * ProbCut, Stash f91e750 search: depth >= 6, beta + 152 at its PAWN_MG_SCORE
 * 103, a capture's reduced search at depth - 4. Feature: ProbCut.
 */
export const PROBCUT_DEPTH = 6;
export const PROBCUT_MARGIN = 737;
export const PROBCUT_REDUCTION = 4;

/**
 * Internal iterative reduction, Berserk 03cebd6 Negamax: PV or cut node,
 * depth >= 4, no TT move. Feature: Internal_Iterative_Reductions.
 */
export const IIR_DEPTH = 4;

// ------------------------ search: extensions

/**
 * Singular extensions, Stash f91e750 search's gate and margin: TT depth >= depth - 3, singular beta = TT score -
 * 10 d / 16 at its PAWN_MG_SCORE 103. SE_DEPTH 6: the least depth, Stockfish 11 search's; Stash's 7 gives the play
 * before it, and Weiss c735b8f AlphaBeta's 5 is the form not taken. Feature: Singular_Extensions.
 */
export const SE_DEPTH = 6;
/**
 * The singular search's depth is depth / 2 plus this. 0 is Clockwork 641d9f5 Worker::search's; 1 is Stash f91e750
 * search's and gives the play before it. Ethereal f71ac47 singularity's (depth - 1) / 2 is the form not taken.
 * Feature: Singular_Extensions.
 */
export const SE_SEARCH_ADD = 0;
export const SE_TT_DEPTH = 3;
export const SE_MARGIN = 61;
export const SE_MARGIN_DIV = 16;
/**
 * A double extension at a non-PV node whose singular search fails low by more
 * than 14, while the line has at most 10: Stash f91e750 search at its
 * PAWN_MG_SCORE 103. Feature: Singular_Extensions.
 */
export const SE_DOUBLE_MARGIN = 98;
export const SE_DOUBLE_MAX = 10;
/**
 * A double extension becomes a triple when the TT move is quiet and the singular search fails low by more than this,
 * Stash f91e750 search's 120 at its PAWN_MG_SCORE 103; 100000000 turns it off. Clockwork 641d9f5 Worker::search lowers
 * the margin by the move's history instead. Feature: Singular_Extensions.
 */
export const SE_TRIPLE_MARGIN = 615;
/**
 * plies taken off a TT move that is not singular, where the TT score itself does not reach beta; 0 turns each off.
 * SE_NEG_CUT: at a cut node, Weiss c735b8f AlphaBeta; Berserk d7e1f05 Negamax takes two.
 * SE_NEG_ALPHA: when the TT score is at or below alpha, Ethereal f71ac47 singularity
 * Feature: Singular_Extensions.
 */
export const SE_NEG_CUT = 1;
export const SE_NEG_ALPHA = 1;
/**
 * The check extension's plies, on the move in the parent (Stash f91e750
 * search); 0 turns it off, for the flag screen. Feature: Check_Extensions.
 */
export const CHECK_EXT = 1;

// ------------------------ search: pruning in the move loop

/**
 * late move pruning's move count at depth d, (BASE + PER_DEPTH * d + PER_DEPTH_SQ * d * d) >> 10, one set not improving
 * and one improving; initSearch fills a table from them to LMP_ROW, and the search reads it up to LMP_DEPTH. The form
 * is Ethereal 1eff740 initSearch, a quadratic by depth per row. The seeds are the values that give Ethereal 12.75
 * LateMovePruningCounts exactly at depths 1 to 8; the improving row needs the linear term for that. Not taken:
 * Stockfish 7cdd5e89 search's
 * (3 + depth * depth) / (2 - improving), and Ethereal 1eff740's own coefficients, which each play another tree.
 * search.ts counts moves played against it, where Ethereal counts quiets seen.
 * Features: Futility_Pruning#Move_Count_Based_Pruning, Improving.
 */
export const LMP_DEPTH = 8;
export const LMP_BASE = 2569;
export const LMP_PER_DEPTH = -94;
export const LMP_PER_DEPTH_SQ = 353;
export const LMP_IMPROVING_BASE = 4983;
export const LMP_IMPROVING_PER_DEPTH = -1305;
export const LMP_IMPROVING_PER_DEPTH_SQ = 1093;

/**
 * Futility on the reduced depth, Ethereal 0e47e9b search: eval + 77 + 52 per
 * ply <= alpha at its PawnValue 82; history limits by improving, Ethereal 12.75
 * FutilityPruningHistoryLimit. Features: Futility_Pruning, Improving.
 */
export const FUT_DEPTH = 8;
export const FUT_BASE = 503;
export const FUT_PER_DEPTH = 548;
export const FUT_HISTORY: StaticArray<i32> = [12000, 6000];

/**
 * History pruning at Ethereal 0e47e9b search's continuation pruning depths: search's `hist`, the sum of butterfly, 1-
 * and 2-ply continuation history, below a limit per ply of reduced depth, from one ply, by improving. Ethereal's one
 * flat limit for each continuation table, ContinuationPruningHistoryLimit, is the form not taken.
 * Features: History_Leaf_Pruning, Improving.
 */
export const HIST_PRUNE_DEPTH: StaticArray<i32> = [3, 2];
export const HIST_PRUNE_LIMIT: StaticArray<i32> = [-91, -634];

/**
 * SEE pruning, Ethereal 12.75 search: depth <= 9, quiets below SEEQuietMargin -64 per ply, noisy below SEENoisyMargin
 * -19 per ply squared. As seeds, at its SEEPieceValues pawn 100, they are 256 and 76 in SEE_VALUE's unit.
 * Feature: Static_Exchange_Evaluation#Pruning.
 */
export const SEE_DEPTH = 9;
export const SEE_QUIET = 162;
export const SEE_NOISY = 85;
/**
 * A quiet's bar moves by its history, in 1/1024 of SEE's unit per point: Clockwork f236181 Worker::search's form, at
 * Clockwork 641d9f5's see_pvs_hist_mult 17 and f236181 SEE::value's pawn 100, on a sum of tables with this limit; 0
 * turns it off. Stockfish 17 search moves a capture's bar by its capture history, the form not taken.
 * Feature: Static_Exchange_Evaluation#Pruning.
 */
export const SEE_HISTORY = 80;

/**
 * Futility for the bad captures, Clockwork 662c568 Worker::search: at depth <= 8, not in check, once the picker
 * reaches them, static eval + 75 per ply <= alpha ends the move loop, and the score rises to that estimate; converted
 * by Clockwork 641d9f5's PAWN_MAT middlegame pawn 112. A depth of 0 turns it off. Stockfish 15 search's test per
 * capture, with the victim and capture history, is the form not taken. Feature: Futility_Pruning.
 */
export const BAD_NOISY_FUT_DEPTH = 8;
export const BAD_NOISY_FUT_MARGIN = 173;

/**
 * The reduced depth futility and history pruning read: depth less one ply, less base + ln(depth) ln(moves) / div, the
 * logs scaled by 1024 and the sum in 1/1024 ply, Ethereal 0e47e9b search's lmrDepth. It has its own values, so LMR's
 * can move without moving the pruning. Its seeds are LMR's: Ethereal 12.75 initSearch's 0.75 less the ply that
 * Ethereal counts for the move itself, and 2.25, where 0e47e9b initSearch has 0.7844 and 2.4696.
 * Features: Futility_Pruning, History_Leaf_Pruning.
 */
export const PRUNE_BASE = -272;
export const PRUNE_DIV = 1639;

// ------------------------ search: reductions

/**
 * Late move reductions in 1/1024 ply, the terms summed before the sum is cut to whole plies (Clockwork 641d9f5
 * Worker::search), where Ethereal 12.75 search adds whole plies. The sum counts plies past the move's own, so 0 is no
 * reduction, where Ethereal's R = 1 is. Base + ln(depth) ln(moves) / div is Ethereal 12.75 initSearch's 0.75 +
 * ln d ln m / 2.25 less that one ply, with the logs scaled by 1024. A non-PV node, a node not improving and a move
 * from before the quiet stage are its terms, and history moves the sum by LMR_HISTORY_STEP for each LMR_HISTORY_DIV of
 * history, a fraction of a ply, capped at LMR_HISTORY_MAX steps.
 * Features: Late_Move_Reductions, Improving.
 */
export const LMR_MIN_DEPTH = 3;
export const LMR_BASE = -75;
export const LMR_DIV = 2208;
export const LMR_NON_PV = 1348;
/**
 * 1: the non-PV term skips a node whose TT entry has the PV bit, a node that is or was on a PV (Berserk f05f9dc
 * Negamax); qsearch then keeps the bit when it stores. 0 turns it off. Clockwork 04f2f0e Worker::search takes a ply
 * off at every such node and adds one when the TT score is at or below alpha, the form not taken.
 * Feature: Late_Move_Reductions.
 */
export const LMR_TT_PV = 1;
export const LMR_NOT_IMPROVING = 1008;
export const LMR_EARLY_STAGE = 1037;
export const LMR_HISTORY_STEP = 1180;
export const LMR_HISTORY_DIV = 13524;
export const LMR_HISTORY_MAX = 2;
/**
 * Terms that reduce more, in 1/1024 ply, at Clockwork 641d9f5 Worker::search's tuned values: a cut node (Weiss 95b0951
 * AlphaBeta adds two plies); a quiet when the TT move is noisy; a node whose children have failed high more than
 * LMR_FAIL_HIGH_COUNT times; and each time a move has raised alpha here. 0 turns a term off.
 * Feature: Late_Move_Reductions.
 */
export const LMR_CUT_NODE = 1262;
export const LMR_TT_NOISY = 983;
export const LMR_FAIL_HIGH = 971;
export const LMR_FAIL_HIGH_COUNT = 3;
export const LMR_ALPHA_RAISE = 577;
/**
 * Late move reductions on noisy moves: their own base and divisor, Weiss 95b0951 InitReductions' 0.38 +
 * ln d ln m / 3.76, restated for a sum where 0 is no reduction and a node neither PV nor improving adds 2. Capture
 * history moves it by whole steps, at Weiss AlphaBeta's divisor 8870 scaled from its table's limit 14387 to 16384. A
 * depth of 200 turns them off. Feature: Late_Move_Reductions.
 */
export const LMR_NOISY_MIN_DEPTH = 3;
export const LMR_NOISY_BASE = -1600;
export const LMR_NOISY_DIV = 4003;
export const LMR_NOISY_HISTORY_DIV = 8054;
/**
 * The re-search after a reduced search beats alpha: a ply deeper if it beat the best by more than LMR_DEEPER,
 * Clockwork 641d9f5 Worker::search's 94 by its PAWN_MAT middlegame pawn 112; else a ply shallower if it beat the best
 * by less than LMR_SHALLOWER per ply of depth. 100000000 and 0 turn them off.
 * Feature: Late_Move_Reductions#Re-searches.
 */
export const LMR_DEEPER = 167;
export const LMR_SHALLOWER = 3;
/** 1: a quiet's continuation history takes the re-search's result; 0 turns it off */
export const LMR_CONT_UPDATE = 1;

// ------------------------ search: move ordering and history

/** SEE values by piece type (none, P, N, B, R, Q, K); the king is never captured */
export const SEE_VALUE: StaticArray<i32> = [0, 400, 1200, 1200, 2000, 3600, 0];

/** most valuable victim by piece type, Clockwork 641d9f5 score_move. Feature: MVV-LVA. */
export const MVV: StaticArray<i32> = [0, 800, 2400, 2400, 4800, 7200, 0];

/**
 * A capture is tried among the good ones if SEE >= -score / this,
 * Clockwork 641d9f5 MovePicker::next's movepicker_see_capthist_divisor 51 at
 * its PAWN_MAT 112. Feature: Static_Exchange_Evaluation#Move_Ordering.
 */
export const GOOD_CAPTURE_DIV = 14;

/**
 * 1: a queen promotion without a capture is picked among the captures, as Stockfish 10 make_promotions lists it, so a
 * node that skips its quiets still tries it; 0 leaves it first among the quiets. Feature: Move_Ordering.
 */
export const PROMO_NOISY = 1;

/**
 * what a quiet's history knows, each part with an off value that gives the play before it.
 * THREAT_HISTORY 1: the butterfly table is also indexed by whether the move's from and to squares are attacked by the
 * opponent (Ethereal 341c43f underlying_quiet_history); 0 turns it off.
 * PAWN_HISTORY 1: a table by pawn structure, piece and square orders quiets beside the others
 * (Stockfish b0658f09 PawnHistory's 512 structures); 0 turns it off.
 * HIST_DEEP_MARGIN: a cut that beats beta by this much rewards and penalizes as from one ply deeper, Clockwork 641d9f5
 * Worker::search's 100 by its PAWN_MAT middlegame pawn 112; 100000000 turns it off
 * Features: Threat_History, Pawn_History, History_Heuristic.
 */
export const THREAT_HISTORY = 1;
export const PAWN_HISTORY = 1;
export const HIST_DEEP_MARGIN = 214;
/**
 * 1: capture history is also indexed by whether the opponent attacks the capture's from square and its to square
 * (Ethereal b0e3d52 underlying_capture_history). Each node that scores a capture then makes its attacked squares, a
 * quiescence node too. 0: by piece, square and victim alone, the first quarter of the table.
 * Features: History_Heuristic#Capture_History, Threat_History.
 */
export const CAPTURE_THREATS = 1;

/**
 * 1: the move six plies back orders quiets and takes their bonus, Clockwork 3dd022c History::get_conthist and
 * update_quiet_stats; 0 turns it off. It stays out of the history sum that pruning and reductions read, as the 4-ply
 * table does. Stockfish 7cdd5e89 update_continuation_histories gives this table a smaller bonus, the form not taken.
 * Feature: History_Heuristic#Continuation_History.
 */
export const CONT6 = 1;

/**
 * History bonus and malus, Weiss c735b8f Bonus and Malus:
 * min(2418, 251 d - 267) and min(693, 532 d - 163). Feature: History_Heuristic.
 */
export const HIST_BONUS_MUL = 361;
export const HIST_BONUS_SUB = 246;
export const HIST_BONUS_MAX = 2330;
export const HIST_MALUS_MUL = 542;
export const HIST_MALUS_SUB = 151;
export const HIST_MALUS_MAX = 707;
/**
 * 1: a fail high, or a TT cut on a lower bound, takes the malus of depth + 1 from the continuation entries of the
 * parent's move, when that move is quiet and was the first one played at its node (at a TT cut: the first or second).
 * Stockfish 11 update_all_stats' and search's "extra penalty". 0 turns it off. Stockfish also counts the parent's
 * first killer. Feature: History_Heuristic#Continuation_History.
 */
export const HIST_PRIOR_MALUS = 1;
/**
 * From this depth, or at any depth at a PV node, a node where no move raised alpha gives the bonus to the continuation
 * entries of the parent's quiet move, which caused the fail low (Stockfish 8fd34d77 search; Stockfish 11 search's
 * depth 3). 0 turns it off. Feature: History_Heuristic#Continuation_History.
 */
export const HIST_PRIOR_BONUS_DEPTH = 3;
/**
 * The share, out of 1024, of a cut's bonus and malus that the quiets take at a node that ends below beta with a
 * quiet best move, one that raised alpha: the best move takes the bonus and every other quiet tried takes the malus
 * (Stockfish 11 search runs update_all_stats for any best move). 0 turns it off, so only a cut updates, as in
 * Weiss c735b8f AlphaBeta and Ethereal 12.75 search. Stockfish also sets the killer and moves capture history
 * there, the parts not taken. Feature: History_Heuristic.
 */
export const HIST_ALPHA_BONUS = 67;

// ------------------------ search: quiescence

/**
 * qsearch futility, the per-capture shape of Stash f91e750 qsearch: a capture that gives no check is skipped if stand
 * pat + its victim's effective endgame value (MAT_EG + KB_BASE_EG) + QS_DELTA cannot reach alpha. QS_DELTA is Stash's
 * 98 at its PAWN_MG_SCORE 103, where vendor/cpw/pages/Delta_Pruning.wiki names 200 centipawns, which is 800 here. The
 * victim is in the eval's unit, as stand pat and alpha are, so SEE_VALUE, which is narrower, does not fit this test.
 * Ethereal 12.75 qsearch's one test per node, on the best capture, is the form rejected.
 * QS_SEE 1: when stand pat + QS_DELTA alone cannot reach alpha, a capture that wins nothing by SEE is skipped too
 * (Stash 007850d qsearch); 0 turns it off.
 * Features: Delta_Pruning, Quiescence_Search.
 * QS_EVASIONS 1: in check, once a move has a score that is not a mate, only captures and promotions that pass SEE are
 * searched (Weiss 95b0951 Quiescence); 0 searches every evasion, as Stash does. Stockfish 15 qsearch stops after two
 * quiet evasions, the form not taken.
 */
export const QS_DELTA = 551;
export const QS_SEE = 1;
export const QS_EVASIONS = 1;

// ------------------------ search: correction history

/**
 * Correction history, Stash f91e750 update_correction_histories: each table's
 * entry within 32 at its PAWN_MG_SCORE 103 (CORRECTION_HISTORY_MAX); an update
 * weighs 1 + depth, at most 16, of 256.
 * Feature: Static_Evaluation_Correction_History.
 */
export const CORR_MAX = 208;
/**
 * 1: a sixth table, by the last two moves, corrects the static eval (Clockwork e774be4 History::get_correction); 0
 * turns it off. Each table has its own weight out of 256 (Weiss 2a3f84c GetCorrectionHistory; unweighted Stash dcc25ed
 * sum not taken). Feature: Static_Evaluation_Correction_History.
 */
export const CORR_CONT = 1;
export const CORR_W_PAWN = 367;
export const CORR_W_NONPAWN_US = 254;
export const CORR_W_NONPAWN_THEM = 256;
export const CORR_W_MINOR = 372;
export const CORR_W_MAJOR = 328;
export const CORR_W_CONT = 360;
/**
 * Decoupled Ridge-LMS correction update, Ratchet's own form: each table decays by CORR_GAMMA_* / 256 and steps by
 * ((SQRT_W[min(10, depth)] * CORR_STEP_* + 8) >> 4) / 256 of the residual, with slow tables (pawns and pieces)
 * clipped to ±CORR_HUBER while continuation correction takes the unclipped residual. Not taken: coupled EMA
 * (Stash 302136d add_correction_history, Lynx ae1c2768 UpdateCorrectionHistory), which couples decay to step size
 * across every table equally. Feature: Static_Evaluation_Correction_History.
 */
export const CORR_GAMMA_PAWN = 2;
export const CORR_GAMMA_PIECE = 5;
export const CORR_GAMMA_CONT = 16;
export const CORR_STEP_PAWN = 8;
export const CORR_STEP_PIECE = 15;
export const CORR_STEP_CONT = 21;
export const CORR_HUBER = 491;

// ---------------------------------------------------------------- time
// Integer-scaled constants so tuning builds expose every time parameter as a standard UCI spin option.

/**
 * Weiss c735b8f InitTimeManagement: sudden death uses a share of the time left
 * (out of 10000), at most TM_SHARE_CAP (out of 1000) of the clock; its 0.022
 * scaled so that the soft limit's score factor keeps mean time use. Feature: Time_Management.
 */
export const TM_SHARE = 296;
export const TM_SHARE_CAP = 200;
/**
 * With moves to go, soft share out of 1000 over min(moves to go, TM_MTG_CAP) + TM_MTG_PAD
 * (Ethereal 0e47e9b tm_init denominator pad; Weiss c735b8f InitTimeManagement's unpadded
 * 0.7 / mtg hoards early clock, and an unpadded higher share spends the reserve too close to
 * the control). The cyclic hard multiplier caps TM_HARD_MUL at (TM_MTG_HARD_BASE +
 * TM_MTG_HARD_PER * mtg) / 1000 (Stockfish 19 TimeManagement::init maxScale 1.3 + 0.11 * mtg).
 * Features: Time_Management, Time_Management#Soft_Bound.
 */
export const TM_MTG_SHARE = 1300;
export const TM_MTG_CAP = 50;
export const TM_MTG_PAD = 3;
export const TM_MTG_HARD_BASE = 1300;
export const TM_MTG_HARD_PER = 110;
/** the increments counted ahead (Weiss c735b8f InitTimeManagement's 50). Feature: Time_Management. */
export const TM_INC_MOVES = 50;
/**
 * With an increment under the overhead, caps the multi-move net overhead reserve at this
 * share (out of 1000) of the clock. Replaces Stockfish 23493de0 TimeManagement::init's
 * one-move-per-20-ms fall (which held back half of a low clock); single-overhead deduction
 * (Ethereal 60f4d5c tm_init, Lynx ae1c2768 TimeManager.cs) is rejected for flagging in
 * ultra-fast sudden death. Feature: Time_Management.
 */
export const TM_SD_RESERVE_CAP = 150;
/**
 * Hard limit: multiplier (out of 1000) of the soft limit, at most TM_HARD_CAP
 * (out of 1000) of the clock (Weiss c735b8f InitTimeManagement). Feature: Time_Management#Soft_Bound.
 */
export const TM_HARD_MUL = 5000;
export const TM_HARD_CAP = 800;
/** clock milliseconds held back per move for the host and the match runner */
export const TM_OVERHEAD = 10;
/**
 * Node share of the best move (out of 1000), Weiss 1401211 IterativeDeepening's form with Weiss 693b322
 * IterativeDeepening's values: stop past soft * (0.52 + 3.73 * (1 - share)). 1401211 measured 0.5 + 2.5 beside its
 * live `uncertain` veto; 693b322 tuned these after Weiss 7608ca3 AspirationWindow left that veto always false.
 * Feature: Best_Move_Node_Share.
 */
export const TM_NODE_BASE = 520;
export const TM_NODE_MUL = 3730;
/**
 * Score fall over three iterations, Berserk 787b2e1b Search: base, min, and max
 * out of 10000, per-unit slope out of 100000 (0.1127 + 0.0262 per centipawn,
 * within 0.5028 and 1.6561 at 4 units per centipawn). Feature: Extra_Time_on_Falling_Score.
 */
export const TM_FALL_BASE = 1127;
export const TM_FALL_PER = 655;
export const TM_FALL_MIN = 5028;
export const TM_FALL_MAX = 16561;
/**
 * The soft limit in milliseconds with one legal move, Weiss d7d1334 IterativeDeepening's cap.
 * Feature: Time_Management#Premature_Termination.
 */
export const TM_ONE_MOVE = 500;
