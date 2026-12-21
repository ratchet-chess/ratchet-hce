/**
 * Every tunable constant of the Ratchet engine, the one file the Texel and SPSA maps
 * point at. Scores are in centipawns (eval.ts UNITS_PER_CP = 1), so a middlegame pawn
 * is about 100.
 *
 * A constant taken from another engine is converted by that engine's middlegame
 * pawn and labeled with it, as a seed: SPSA retunes the search margins after each
 * eval retune. A constant with no engine named is Ratchet's own seed.
 */

// ---------------------------------------------------------------- eval

/** material by piece type (none, P, N, B, R, Q, K), middlegame and endgame; single material anchor */
export const MAT_MG: StaticArray<i32> = [0, 98, 486, 598, 689, 1179, 0];
export const MAT_EG: StaticArray<i32> = [0, 307, 846, 967, 1548, 2557, 0];

/**
 * The side to move's bonus, added as a (middlegame, endgame) pair before the
 * blend (Stash 37 Initiative). Feature: Tempo.
 */
export const TEMPO_MG = 28;
export const TEMPO_EG = 49;

/**
 * KXK mop-up, vendor/cpw/pages/Mop-up_Evaluation.wiki: per step of the bare
 * king's center distance, and per step the kings close.
 */
export const MOPUP_EDGE = 20;
export const MOPUP_CLOSE = 8;
/**
 * KBNK: fixed known-win base (independent of 4v4-pawn-centered MAT_EG, placing KBNK above KBNvKP and below
 * KBNPK/KRK/KBBK/KQK) and per-step corner bonus for the bishop's color (eval.ts cornerDistance). MOPUP_CORNER is
 * twice MOPUP_EDGE, so a step along an edge toward that corner gains even where the edge term falls.
 * Feature: KBNK_Endgame.
 */
export const KBNK_WIN = 700;
export const MOPUP_CORNER = 40;
/**
 * Known-win score for a bitbase-won KPK ending (kpk.ts): fixed base (independent of 4v4-pawn-centered MAT_EG[PAWN]),
 * per relative rank of the pawn, and per step the strong king nears the pawn's stop square (Stockfish 15 Endgame<KPK>
 * and Stash 37 eval_kpk). Scaled below Ratchet's KNPvK, KBPvK, KBNvK, and KRvK evals because Ratchet has no separate
 * known-win score band. Feature: KPK.
 */
export const KPK_WIN = 425;
export const KPK_RANK = 16;
export const KPK_KING = 2;

// King piece-square tables from White's side, indexed by square: a1 = 0, so rank 1 is
// the first row. Non-king piece-square tables are horizontally mirrored and king-bucketed
// in psq-tables.ts.
export const KING_MG: StaticArray<i32> = [
  -64, -43, 7, -19, 51,  6,  -21,  -29,
   -9,  11,  48, 65, 75,   49,  21,  13,
   63,   55,   84, 79,  92,  85,  83,  71,
   45,  22, 62, 53, 70, 49,  58,  64,
    37, 50, 49, 60, 8,  38,   51,   35,
  91, 81, 120, 39, 25, 93,   119, 53,
   -38, -46, -11, -58, -51, 7,   -28,  -53,
  -227,  -236, -151,  -193,  -214,  -141,  -198,  -209,
];
export const KING_EG: StaticArray<i32> = [
     14,  -31,   63,   87,    28,   36,   -26,   5,
   -7,  -17,   68,    66,   80,    48,     -9,   -15,
   7,  -2,   78,    75,   81,    63,   -5,   5,
   59,  71,   127,   134,   139,   132,  50,    31,
   95,  81,   152,   139,   203,   150,   96,    91,
   51,  74,   100,   128,    163,   110,   68,    94,
  81,  126,    141,  150,  166,  127,  138,  106,
  134,  199,   229,  148,  194,  213,  186, 121,
];

// ---------------------------------------------------------------- pawns
// Stash 37 kp_eval.c, converted by its PAWN_MG_SCORE 103; each pair is (middlegame, endgame). Feature: Pawn_Structure.

/**
 * A backward pawn that is not isolated, on a file an enemy pawn closes: its
 * stop square attacked by an enemy pawn and out of reach of its own,
 * Ethereal 12.75 PawnBackwards. Feature: Backward_Pawn.
 */
export const PAWN_BACKWARD_MG = -3;
export const PAWN_BACKWARD_EG = -5;
/** the same on a file no enemy pawn closes, Stash 37 BackwardPenalty. Feature: Backward_Pawn. */
export const PAWN_BACKWARD_OPEN_MG = -13;
export const PAWN_BACKWARD_OPEN_EG = -30;
/** a pawn with a friendly pawn directly behind it, Stash 37 DoubledPenalty. Feature: Doubled_Pawn. */
export const PAWN_DOUBLED_MG = -20;
export const PAWN_DOUBLED_EG = -45;
/**
 * A pawn with a friendly pawn two ranks behind it, Weiss 4024a5e PawnDoubled2;
 * Lynx 8940a21e file-indexed table not taken. Feature: Doubled_Pawn.
 */
export const PAWN_DOUBLED2_MG = -11;
export const PAWN_DOUBLED2_EG = -8;
/** an isolated pawn on a file an enemy pawn closes, Stash 37 IsolatedPenalty. Feature: Isolated_Pawn. */
export const PAWN_ISOLATED_MG = 1;
export const PAWN_ISOLATED_EG = -41;
/**
 * An isolated pawn on a file no enemy pawn closes, Stockfish 8c3d9d99
 * WeakUnopposed; flat Weiss 2.0 form not taken. Feature: Isolated_Pawn.
 */
export const PAWN_ISOLATED_OPEN_MG = -14;
export const PAWN_ISOLATED_OPEN_EG = -54;
/**
 * A pawn rammed against an enemy pawn on relative ranks 5 and 6,
 * Stockfish 7225d254 BlockedPawn. Feature: Pawn_Rams_(Bitboards).
 */
export const PAWN_BLOCKED_5_MG = -7;
export const PAWN_BLOCKED_5_EG = -31;
export const PAWN_BLOCKED_6_MG = 24;
export const PAWN_BLOCKED_6_EG = -57;
/**
 * A passed pawn by relative rank: no enemy pawn ahead on its file or the next;
 * Stash 37 PassedBonus. Feature: Passed_Pawn.
 */
export const PAWN_PASSED_MG: StaticArray<i32> = [0, -57, -52, -31, 19, -12, 21, 0];
export const PAWN_PASSED_EG: StaticArray<i32> = [0, -13, 16, 37, 49, 22, 58, 0];
/**
 * A candidate by relative rank: not passed, no enemy pawn ahead on its file,
 * and every square of its path an enemy pawn attacks is attacked as often by
 * its own; seeded from Ethereal 12.75 PawnCandidatePasser at its PawnValue 82.
 * Feature: Candidate_Passed_Pawn.
 */
export const PAWN_CANDIDATE_MG: StaticArray<i32> = [0, -8, -11, -3, -5, 23, 0, 0];
export const PAWN_CANDIDATE_EG: StaticArray<i32> = [0, -4, 5, 15, 35, 4, 0, 0];
/**
 * A pawn with a friendly pawn beside it on the next file, by relative rank;
 * Stash 37 PhalanxBonus. Feature: Connected_Pawns.
 */
export const PAWN_PHALANX_MG: StaticArray<i32> = [0, 19, 36, 37, 51, 162, 357, 0];
export const PAWN_PHALANX_EG: StaticArray<i32> = [0, -12, 2, 28, 83, 243, 636, 0];
/**
 * A pawn defending a friendly pawn, by the defender's relative rank;
 * Stash 37 DefenderBonus. Feature: Connected_Pawns.
 */
export const PAWN_DEFENDER_MG: StaticArray<i32> = [0, 5, -3, 9, 55, 149, 0, 0];
export const PAWN_DEFENDER_EG: StaticArray<i32> = [0, -3, 10, 34, 83, 190, 0, 0];
/**
 * A passed pawn, per step of its stop square's distance (capped at 5) from its own king, by relative rank
 * (Stockfish 15 evaluate.cpp passed king_proximity, Weiss 2.0 EvalPassedPawns, Ethereal 12.75 evaluatePassed).
 * Rejected: uncapped distance to the pawn square itself and Stash 37's 2-D PassedOurKingDistance table.
 * Feature: King_Pawn_Tropism.
 */
export const PASSED_OUR_KING_MG: StaticArray<i32> = [0, 1, 3, 2, -3, 13, 24, 0];
export const PASSED_OUR_KING_EG: StaticArray<i32> = [0, -1, -9, -14, -15, -21, -54, 0];
/** the same from the enemy king */
export const PASSED_THEIR_KING_MG: StaticArray<i32> = [0, 9, 7, 6, 4, 7, -2, 0];
export const PASSED_THEIR_KING_EG: StaticArray<i32> = [0, 3, 5, 12, 23, 60, 85, 0];
/**
 * Own or enemy king standing strictly ahead of a passed pawn's rank (vendor/cpw/pages/Passed_Pawn.wiki).
 * Rejected: Stockfish 15's separate distance term to blockSq + push and rank-indexed ahead arrays (sparse on rank 7);
 * Weiss 2.0 omits an ahead indicator. Feature: King_Pawn_Tropism.
 */
export const PASSED_OUR_KING_AHEAD_MG = -15;
export const PASSED_OUR_KING_AHEAD_EG = 25;
export const PASSED_ENEMY_KING_AHEAD_MG = 3;
export const PASSED_ENEMY_KING_AHEAD_EG = -15;
/**
 * Multiple passed pawns on one side, split by adjacent-file (connected) vs non-adjacent (split) files
 * (vendor/cpw/pages/Passed_Pawn.wiki, Ethereal 12.75 evaluatePassed). Rejected: rank-indexed connected-passer
 * tables (Stockfish 15 evaluate.cpp passed), which overlap PAWN_PHALANX and PAWN_DEFENDER. Feature: Passed_Pawn.
 */
export const PASSED_MULTI_CONN_MG = -8;
export const PASSED_MULTI_CONN_EG = 54;
export const PASSED_MULTI_SPLIT_MG = 2;
export const PASSED_MULTI_SPLIT_EG = 17;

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

/**
 * Per non-king piece (N, B, R, Q), linear value adjustment per own and enemy pawn centered at 4 pawns (`pawns - 4`),
 * extracted out of L2 piece-pawn tables so piece-count x pawn-count slopes stay explicit (Laser 1.7 OWN_OPP_IMBALANCE,
 * Stockfish 15 material.cpp QuadraticOurs/QuadraticTheirs, vendor/cpw/pages/Material.wiki). Rejected: Stockfish 15's
 * full non-pawn quadratic imbalance matrix and Stash 37's total-pawn-only ClosedPosKnight scalar. Feature: Material.
 */
export const PIECE_OWN_PAWN_MG: StaticArray<i32> = [16, 21, 3, -49];
export const PIECE_OWN_PAWN_EG: StaticArray<i32> = [32, 35, 48, 97];
export const PIECE_ENE_PAWN_MG: StaticArray<i32> = [2, 3, -4, -21];
export const PIECE_ENE_PAWN_EG: StaticArray<i32> = [32, 39, 41, 101];

/** mobility by count, Stash 37 KnightMobility, BishopMobility, RookMobility and QueenMobility. Feature: Mobility. */
export const MOB_KNIGHT_MG: StaticArray<i32> = [
  -74, -42, -20, -3, 9, 18, 28, 38,
  46,
];
export const MOB_KNIGHT_EG: StaticArray<i32> = [
  -100, -55, -17, 7, 22, 34, 38, 39,
  33,
];
export const MOB_BISHOP_MG: StaticArray<i32> = [
  -30, -15, -5, -1, 4, 6, 8, 8,
  9, 8, 7, 5, 0, -4,
];
export const MOB_BISHOP_EG: StaticArray<i32> = [
  -75, -44, -18, -1, 10, 18, 22, 21,
  20, 16, 13, 10, 6, 1,
];
export const MOB_ROOK_MG: StaticArray<i32> = [
  -67, -32, -8, -2, 3, 4, 7, 8,
  12, 13, 12, 12, 11, 13, 13,
];
export const MOB_ROOK_EG: StaticArray<i32> = [
  -123, -85, -51, -25, -6, 5, 14, 21,
  26, 30, 35, 39, 41, 42, 39,
];
export const MOB_QUEEN_MG: StaticArray<i32> = [
  -19, -13, -6, -3, 0, 1, 2, 3,
  3, 2, 3, 3, 4, 4, 4, 5,
  5, 7, 12, 16, 18, 17, 12, 5,
  -5, -15, -27, -40,
];
export const MOB_QUEEN_EG: StaticArray<i32> = [
  -151, -121, -90, -60, -31, -3, 22, 42,
  58, 69, 77, 82, 86, 88, 89, 87,
  80, 69, 55, 38, 18, -4, -27, -49,
  -72, -94, -116, -139,
];
/** outposts by [outside file][pawn-defended], Ethereal 12.75 KnightOutpost and BishopOutpost. Feature: Outposts. */
export const OUTPOST_KNIGHT_MG: StaticArray<i32> = [
  0, 14, 27, 32,
];
export const OUTPOST_KNIGHT_EG: StaticArray<i32> = [
  -13, 1, -5, 4,
];
export const OUTPOST_BISHOP_MG: StaticArray<i32> = [
  4, 21, 9, 33,
];
export const OUTPOST_BISHOP_EG: StaticArray<i32> = [
  -7, 7, 2, 10,
];
/**
 * A minor directly behind any pawn, Ethereal 12.75 KnightBehindPawn and
 * BishopBehindPawn. Feature: Minor_Behind_Pawn.
 */
export const BEHIND_KNIGHT_MG = 10;
export const BEHIND_KNIGHT_EG = 29;
export const BEHIND_BISHOP_MG = 18;
export const BEHIND_BISHOP_EG = 20;
/** the bishop pair, Ethereal 12.75 BishopPair. Feature: Bishop_Pair. */
export const BISHOP_PAIR_MG = 34;
export const BISHOP_PAIR_EG = 105;
/**
 * A bishop that sees both center squares from a long diagonal, Ethereal 12.75
 * BishopLongDiagonal. Feature: Bishop_Long_Diagonal.
 */
export const BISHOP_LONG_MG = 24;
export const BISHOP_LONG_EG = 61;
/** per own pawn on the bishop's color, Laser 1.7 BISHOP_PAWN_COLOR_PENALTY. Feature: Bad_Bishop. */
export const BISHOP_PAWNS_MG = -9;
export const BISHOP_PAWNS_EG = -10;
/** per rammed own pawn on the bishop's color, Laser 1.7 BISHOP_RAMMED_PAWN_COLOR_PENALTY. Feature: Bad_Bishop. */
export const BISHOP_RAMMED_MG = -4;
export const BISHOP_RAMMED_EG = -20;
/**
 * Same-color own pawns times central blocked own pawns, Weiss 11a0f72
 * BishopBadP (CPW Bad_Bishop). Feature: Bad_Bishop.
 */
export const BISHOP_BAD_PAWNS_MG = -1;
export const BISHOP_BAD_PAWNS_EG = -2;
/** enemy pawns on a bishop's empty-board diagonals, Stockfish a91cb9fc BishopXRayPawns. Feature: Bishop_X-Ray_Pawns. */
export const BISHOP_XRAY_PAWNS_MG = -15;
export const BISHOP_XRAY_PAWNS_EG = -6;
/** a rook on a semi-open and an open file, Ethereal 12.75 RookFile. Feature: Rook_on_Open_File. */
export const ROOK_FILE_MG: StaticArray<i32> = [
  15, 26,
];
export const ROOK_FILE_EG: StaticArray<i32> = [
  13, 9,
];

// King safety, Ethereal 12.75 evaluateKings and evaluateKingsPawns: MG and EG safety terms share one 1:1 safety
// unit in unpacked i32, capped at pieces.ts KS_MAX_MG before squaring and shifted by KS_SHIFT_MG (11, / 2048) in MG
// and KS_SHIFT_EG (5, / 32) in EG.
// Features: King_Safety#Attacking_King_Zone, King_Safety#Pawn_Shield, King_Safety#Pawn_Storm.
/**
 * The pawn shield by [king's file][file][own pawn's distance, 7 for none],
 * Ethereal 12.75 KingShelter. Feature: King_Safety#Pawn_Shield.
 */
export const SHELTER_MG: StaticArray<i32> = [
  -31, 5, 17, 20, 16, -12, -113, -18,
  -7, 18, 0, 2, 4, 63, -44, -17,
  -12, 2, 5, 12, 10, 48, 29, 3,
  -23, 5, 3, 14, 13, 24, -16, -8,
  -14, 16, 18, 28, 19, 21, -88, -8,
  -9, 2, -5, 3, 7, 21, -40, -4,
  -6, 0, 0, 10, 13, 26, -63, -7,
  -30, 0, 10, 14, 11, -6, -113, -21,
  0, 45, 25, -10, -55, -220, -212, -37,
  0, 17, 3, -8, 11, 33, -86, -22,
  0, 22, -2, 1, 4, -23, -53, -9,
  0, 26, 4, 8, 42, 20, -95, -22,
  0, 19, -5, -1, 18, -8, -102, -19,
  0, 18, 3, 1, 24, -22, -116, -15,
  0, 14, -5, -9, 10, -31, -109, -28,
  0, 30, 11, -18, -43, -97, -186, -53,
];
export const SHELTER_EG: StaticArray<i32> = [
  4, 17, 8, 6, 15, 21, 65, 4,
  -9, -8, 8, -5, 4, -44, 45, 1,
  8, 6, 7, -6, 5, -15, 3, 16,
  5, 7, 5, -12, -19, -3, 3, -8,
  9, 7, 8, -15, -22, 1, 7, -2,
  0, 1, 7, -9, -11, -1, 16, 14,
  -8, 4, 10, -11, -11, -14, -2, 0,
  -2, 13, 4, 4, 6, 18, 17, 2,
  0, -19, 5, 30, 60, 133, 19, -7,
  0, 0, 22, 12, 3, 6, -3, 10,
  0, -16, -5, -11, -21, 6, 27, -1,
  0, -2, 12, -1, -37, -29, 39, -4,
  0, 0, 13, 5, -26, -25, 47, -8,
  0, -11, 1, -9, -24, 25, 16, 6,
  0, -7, 20, 1, -12, 12, 51, 8,
  0, -20, 5, 9, 34, 12, 40, -5,
];
/**
 * The pawn storm by [blocked][file from the edge][enemy pawn's distance, 7 for
 * none], Ethereal 12.75 KingStorm; a blocked file has an enemy pawn, at
 * distance 1 or more, so those rows' first and last cells are never read.
 * Feature: King_Safety#Pawn_Storm.
 */
export const STORM_MG: StaticArray<i32> = [
  56, 110, 51, -14, -7, -6, -4, -23,
  79, 98, 49, 10, -3, -8, -1, -18,
  81, 101, 56, 19, 4, -3, -11, -9,
  84, 86, 41, 4, 2, 4, -5, -11,
  0, -22, 19, 2, 2, 1, 61, 0,
  0, -18, 42, 16, -12, -17, 37, 0,
  0, -41, 59, 7, -15, -12, 30, 0,
  0, -1, 58, 12, 4, 13, 82, 0,
];
export const STORM_EG: StaticArray<i32> = [
  68, 14, 0, 7, 2, 1, 12, 8,
  40, 2, 0, -8, -1, 5, 9, 7,
  36, 6, -2, -12, -6, 3, 9, 4,
  33, -20, 2, -3, -10, -9, -3, -2,
  0, -19, -35, -19, -16, -20, -10, 0,
  0, -51, -50, -39, -7, 1, 16, 0,
  0, -75, -40, -19, 3, -6, -5, 0,
  0, -32, -45, -23, -4, -8, -26, 0,
];
/**
 * Shelter's and storm's share of the safety sum, Ethereal 12.75 SafetyShelter
 * and SafetyStorm. Features: King_Safety#Pawn_Shield, King_Safety#Pawn_Storm.
 */
export const SAFETY_SHELTER_MG: StaticArray<i32> = [
  -115, -40, -42, 23, 57, 87, -499, -39,
  0, -83, -86, -47, 51, -40, -284, -113,
];
export const SAFETY_SHELTER_EG: StaticArray<i32> = [
  14, -57, 6, 305, 147, -1127, 816, -331,
  0, 147, 495, 237, -122, -924, -881, -341,
];
export const SAFETY_STORM_MG: StaticArray<i32> = [
  140, 175, 107, 34, 45, 35, 29, 21,
  0, 2, 97, 12, -19, -17, 189, 0,
];
export const SAFETY_STORM_EG: StaticArray<i32> = [
  370, 367, 721, 20, -52, -156, -23, -237,
  0, 0, 250, -322, 250, 60, 1388, 0,
];
/** per attacker reaching the king's area */
export const SAFETY_KNIGHT_MG = 87;
export const SAFETY_KNIGHT_EG = 599;
export const SAFETY_BISHOP_MG = 97;
export const SAFETY_BISHOP_EG = 480;
export const SAFETY_ROOK_MG = 110;
export const SAFETY_ROOK_EG = 334;
export const SAFETY_QUEEN_MG = 68;
export const SAFETY_QUEEN_EG = 301;
/**
 * Per attack on the area; Ethereal 12.75 SafetyAttackValue times 9/12, its
 * rescale of the count to a 9-square area left out.
 * Feature: King_Safety#Attacking_King_Zone.
 */
export const SAFETY_ATTACK_MG = 40;
export const SAFETY_ATTACK_EG = 46;
/** per weak square of the area */
export const SAFETY_WEAK_MG = 74;
export const SAFETY_WEAK_EG = -9;
/** the attacker has no queen */
export const SAFETY_NO_QUEEN_MG = -407;
export const SAFETY_NO_QUEEN_EG = -531;
/** per safe check */
export const SAFETY_CHECK_QUEEN_MG = 129;
export const SAFETY_CHECK_QUEEN_EG = 1283;
export const SAFETY_CHECK_ROOK_MG = 302;
export const SAFETY_CHECK_ROOK_EG = 1240;
export const SAFETY_CHECK_BISHOP_MG = 186;
export const SAFETY_CHECK_BISHOP_EG = 1637;
export const SAFETY_CHECK_KNIGHT_MG = 233;
export const SAFETY_CHECK_KNIGHT_EG = 1080;
/**
 * Per unsafe check, Stash 37 UnsafeCheck; its S(18, 85) restated for
 * Ethereal 12.75 evaluateKings' divisors, then converted.
 * Feature: King_Safety#Attacking_King_Zone.
 */
export const SAFETY_UNSAFE_MG = 26;
export const SAFETY_UNSAFE_EG = 40;
/** the sum's offset */
export const SAFETY_OFFSET_MG = -18;
export const SAFETY_OFFSET_EG = -72;

// The king's flank: its wing, four files wide, on its side's first five ranks (pieces.ts KING_FLANK). 0 turns a value
// off. The SAFETY_FLANK_ values were fit alone with every other value fixed: results/tuning.md, the local-search row.
/**
 * per flank square the enemy attacks, and per one it attacks twice, in the safety sum; Clockwork bedb1e8's four
 * KS_FLANK weights in its sum. Not taken: Stockfish 11 Evaluation::king's one count, squared, inside its king danger,
 * since this sum is squared whole. Feature: King_Safety#Square_Control.
 */
export const SAFETY_FLANK_ATTACK_MG = 15;
export const SAFETY_FLANK_ATTACK_EG = -2;
export const SAFETY_FLANK_ATTACK2_MG = 16;
export const SAFETY_FLANK_ATTACK2_EG = -3;
/** per flank square the king's side defends, and per one it defends twice */
export const SAFETY_FLANK_DEFENSE_MG = -2;
export const SAFETY_FLANK_DEFENSE_EG = -2;
export const SAFETY_FLANK_DEFENSE2_MG = -18;
export const SAFETY_FLANK_DEFENSE2_EG = 12;
/**
 * a penalty outside the sum, so it counts before two attackers reach the king's area: per attacked flank square,
 * with a square attacked twice counted twice; Stockfish 11 FlankAttacks. Feature: King_Safety#Square_Control.
 */
export const FLANK_ATTACK_MG = -7;
export const FLANK_ATTACK_EG = -4;

// Passed pawns outside the king-pawn table, Ethereal 12.75 evaluatePassed and Weiss c735b8f EvalPassedPawns.
// Feature: Passed_Pawn.
/**
 * By [can advance][safe to advance][rank]; each cell is Ethereal 12.75
 * PassedPawn's less its blocked and unsafe cell, since pawns.ts has the rank's
 * base value. Feature: Passed_Pawn.
 */
export const PASSED_ADVANCE_MG: StaticArray<i32> = [
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 11, 10, 14, 3, 12, 3, 0,
  0, -1, -2, 3, 3, 1, 65, 0,
  0, 0, -4, 1, 14, 42, 162, 0,
];
export const PASSED_ADVANCE_EG: StaticArray<i32> = [
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 9, 0, -7, 0, -4, -18, 0,
  0, -2, 0, 6, 10, 25, 80, 0,
  0, 10, 11, 21, 37, 78, 153, 0,
];
/** no enemy piece or attack on the pawn or its path, Ethereal 12.75 PassedSafePromotionPath. Feature: Passed_Pawn. */
export const PASSED_SAFE_PATH_MG = 11;
export const PASSED_SAFE_PATH_EG = 25;
/** an own rook behind the pawn on its file, Weiss c735b8f PassedRookBack. Feature: Tarrasch_Rule. */
export const PASSED_ROOK_BEHIND_MG = -9;
export const PASSED_ROOK_BEHIND_EG = 43;
/** an enemy rook or queen behind the passer on its file (Sirius idea, no constants taken) */
export const PASSED_ENEMY_ROOK_BEHIND_MG = 7;
export const PASSED_ENEMY_ROOK_BEHIND_EG = -50;
/**
 * A passer whose stop square is occupied by an own piece, contrasting own vs enemy blockade inside PASSED_ADVANCE
 * (Stockfish 15 evaluate.cpp passed, Ethereal 12.75 evaluatePassed). Rejected: expanding PASSED_ADVANCE to 48
 * entries (rank-7 sparsity blowup). Feature: Passed_Pawn.
 */
export const PASSED_OWN_BLOCKED_MG = -8;
export const PASSED_OWN_BLOCKED_EG = -11;
/**
 * A passer with an empty, defended stop square, split by whether an enemy piece also attacks that square
 * (Stockfish 15 evaluate.cpp passed defended1/unsafeSquares, Ethereal 12.75 evaluatePassed). Rejected: Weiss 2.0
 * EvalPassedPawns (no defended-stop split) and an occupancy-blind flat defended-stop bonus. Feature: Passed_Pawn.
 */
export const PASSED_DEFENDED_STOP_SAFE_MG = 5;
export const PASSED_DEFENDED_STOP_SAFE_EG = 3;
export const PASSED_DEFENDED_STOP_ATT_MG = 5;
export const PASSED_DEFENDED_STOP_ATT_EG = 18;
/**
 * Rule of the square for an uncatchable passer in pawn endings, Weiss 3e95de9
 * PassedSquare (CPW Rule_of_the_Square). Feature: Rule_of_the_Square.
 */
export const PASSED_SQUARE_EG = 148;

// Threats, Ethereal 12.75 evaluateThreats: against the side named, except the push.
// Features: Hanging_Piece, Overloading, Threat_by_Pawn_Push.
export const THREAT_WEAK_PAWN_MG = -18;
export const THREAT_WEAK_PAWN_EG = -60;
export const THREAT_MINOR_BY_PAWN_MG = -83;
export const THREAT_MINOR_BY_PAWN_EG = -88;
export const THREAT_MINOR_BY_MINOR_MG = -26;
export const THREAT_MINOR_BY_MINOR_EG = -59;
export const THREAT_MINOR_BY_MAJOR_MG = -30;
export const THREAT_MINOR_BY_MAJOR_EG = -81;
export const THREAT_ROOK_BY_LESSER_MG = -68;
export const THREAT_ROOK_BY_LESSER_EG = -64;
export const THREAT_MINOR_BY_KING_MG = -21;
export const THREAT_MINOR_BY_KING_EG = -35;
export const THREAT_ROOK_BY_KING_MG = -3;
export const THREAT_ROOK_BY_KING_EG = -38;
export const THREAT_QUEEN_MG = -55;
export const THREAT_QUEEN_EG = -65;
export const THREAT_OVERLOADED_MG = -2;
export const THREAT_OVERLOADED_EG = -9;
export const THREAT_PUSH_MG = 12;
export const THREAT_PUSH_EG = 18;

// Complexity, Ethereal 12.75 evaluateComplexity: the endgame half's adjustment, seeded from its four terms.
// Feature: Initiative.
export const COMPLEXITY_PAWNS = 3;
export const COMPLEXITY_FLANKS = 135;
export const COMPLEXITY_ENDGAME = 66;
export const COMPLEXITY_OFFSET = -211;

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
export const ASP_DELTA = 12;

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
export const DRAW_JITTER = 1;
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
export const RFP_MARGIN = 80;
export const RFP_QUAD = 4;
export const RFP_IMPROVING = 67;

/**
 * Razoring, Stash f91e750 search: depth <= 3, static eval + 120 per ply <=
 * alpha, at its PAWN_MG_SCORE 103. Feature: Razoring.
 */
export const RAZOR_DEPTH = 3;
/** at this depth or less, razoring returns qsearch's score without the null-window test */
export const RAZOR_QS_DEPTH = 2;
export const RAZOR_MARGIN = 204;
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
export const NMP_EVAL_DIV = 331;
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
export const NMP_EVAL_MARGIN = 37;
/**
 * 1: the null move also needs the static eval at or above beta + NMP_STATIC_BASE - NMP_STATIC_PER * depth,
 * Weiss c735b8f AlphaBeta: 138 and 13 at its P_MG 104, a gate that eases with depth. 0 turns it off. Stockfish 11
 * search's gate also eases when improving, the form not taken. Feature: Null_Move_Pruning.
 */
export const NMP_STATIC = 1;
export const NMP_STATIC_BASE = 173;
export const NMP_STATIC_PER = 16;

/**
 * ProbCut, Stash f91e750 search: depth >= 6, beta + 152 at its PAWN_MG_SCORE
 * 103, a capture's reduced search at depth - 4. Feature: ProbCut.
 */
export const PROBCUT_DEPTH = 6;
export const PROBCUT_MARGIN = 184;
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
export const SE_MARGIN = 15;
export const SE_MARGIN_DIV = 16;
/**
 * A double extension at a non-PV node whose singular search fails low by more
 * than 14, while the line has at most 10: Stash f91e750 search at its
 * PAWN_MG_SCORE 103. Feature: Singular_Extensions.
 */
export const SE_DOUBLE_MARGIN = 25;
export const SE_DOUBLE_MAX = 10;
/**
 * A double extension becomes a triple when the TT move is quiet and the singular search fails low by more than this,
 * Stash f91e750 search's 120 at its PAWN_MG_SCORE 103; 100000000 turns it off. Clockwork 641d9f5 Worker::search lowers
 * the margin by the move's history instead. Feature: Singular_Extensions.
 */
export const SE_TRIPLE_MARGIN = 154;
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
 * late move pruning's move count at depth d, (BASE + PER_DEPTH * d + PER_DEPTH_SQ * d * d) >> 8, one set not improving
 * and one improving; initSearch fills a table from them to LMP_ROW, and the search reads it up to LMP_DEPTH. The form
 * is Ethereal 1eff740 initSearch, a quadratic by depth per row. The seeds are the values that give Ethereal 12.75
 * LateMovePruningCounts exactly at depths 1 to 8; the improving row needs the linear term for that. Not taken:
 * Stockfish 7cdd5e89 search's
 * (3 + depth * depth) / (2 - improving), and Ethereal 1eff740's own coefficients, which each play another tree.
 * search.ts counts moves played against it, where Ethereal counts quiets seen.
 * Features: Futility_Pruning#Move_Count_Based_Pruning, Improving.
 */
export const LMP_DEPTH = 8;
export const LMP_BASE = 642;
export const LMP_PER_DEPTH = -23;
export const LMP_PER_DEPTH_SQ = 88;
export const LMP_IMPROVING_BASE = 1246;
export const LMP_IMPROVING_PER_DEPTH = -326;
export const LMP_IMPROVING_PER_DEPTH_SQ = 273;

/**
 * Futility on the reduced depth, Ethereal 0e47e9b search: eval + 77 + 52 per
 * ply <= alpha at its PawnValue 82; history limits by improving, Ethereal 12.75
 * FutilityPruningHistoryLimit. Features: Futility_Pruning, Improving.
 */
export const FUT_DEPTH = 8;
export const FUT_BASE = 126;
export const FUT_PER_DEPTH = 137;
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
export const SEE_QUIET = 41;
export const SEE_NOISY = 21;
/**
 * A quiet's bar moves by its history, in 1/1024 of SEE's unit per point: Clockwork f236181 Worker::search's form, at
 * Clockwork 641d9f5's see_pvs_hist_mult 17 and f236181 SEE::value's pawn 100, on a sum of tables with this limit; 0
 * turns it off. Stockfish 17 search moves a capture's bar by its capture history, the form not taken.
 * Feature: Static_Exchange_Evaluation#Pruning.
 */
export const SEE_HISTORY = 20;

/**
 * Futility for the bad captures, Clockwork 662c568 Worker::search: at depth <= 8, not in check, once the picker
 * reaches them, static eval + 75 per ply <= alpha ends the move loop, and the score rises to that estimate; converted
 * by Clockwork 641d9f5's PAWN_MAT middlegame pawn 112. A depth of 0 turns it off. Stockfish 15 search's test per
 * capture, with the victim and capture history, is the form not taken. Feature: Futility_Pruning.
 */
export const BAD_NOISY_FUT_DEPTH = 8;
export const BAD_NOISY_FUT_MARGIN = 43;

/**
 * The reduced depth futility and history pruning read: depth less one ply, less base + ln(depth) ln(moves) / div, the
 * logs scaled by 256 and the sum in 1/256 ply, Ethereal 0e47e9b search's lmrDepth. It has its own values, so LMR's
 * can move without moving the pruning. Its seeds are LMR's: Ethereal 12.75 initSearch's 0.75 less the ply that
 * Ethereal counts for the move itself, and 2.25, where 0e47e9b initSearch has 0.7844 and 2.4696.
 * Features: Futility_Pruning, History_Leaf_Pruning.
 */
export const PRUNE_BASE = -68;
export const PRUNE_DIV = 410;

// ------------------------ search: reductions

/**
 * Late move reductions in 1/256 ply, the terms summed before the sum is cut to whole plies (Clockwork 641d9f5
 * Worker::search), where Ethereal 12.75 search adds whole plies. The sum counts plies past the move's own, so 0 is no
 * reduction, where Ethereal's R = 1 is. Base + ln(depth) ln(moves) / div is Ethereal 12.75 initSearch's 0.75 +
 * ln d ln m / 2.25 less that one ply, with the logs scaled by 256. A non-PV node, a node not improving and a move
 * from before the quiet stage are its terms, and history moves the sum by LMR_HISTORY_STEP for each LMR_HISTORY_DIV of
 * history, a fraction of a ply, capped at LMR_HISTORY_MAX steps.
 * Features: Late_Move_Reductions, Improving.
 */
export const LMR_MIN_DEPTH = 3;
export const LMR_BASE = -19;
export const LMR_DIV = 552;
export const LMR_NON_PV = 337;
/**
 * 1: the non-PV term skips a node whose TT entry has the PV bit, a node that is or was on a PV (Berserk f05f9dc
 * Negamax); qsearch then keeps the bit when it stores. 0 turns it off. Clockwork 04f2f0e Worker::search takes a ply
 * off at every such node and adds one when the TT score is at or below alpha, the form not taken.
 * Feature: Late_Move_Reductions.
 */
export const LMR_TT_PV = 1;
export const LMR_NOT_IMPROVING = 252;
export const LMR_EARLY_STAGE = 259;
export const LMR_HISTORY_STEP = 295;
export const LMR_HISTORY_DIV = 13524;
export const LMR_HISTORY_MAX = 2;
/**
 * Terms that reduce more, in 1/256 ply, at Clockwork 641d9f5 Worker::search's tuned values: a cut node (Weiss 95b0951
 * AlphaBeta adds two plies); a quiet when the TT move is noisy; a node whose children have failed high more than
 * LMR_FAIL_HIGH_COUNT times; and each time a move has raised alpha here. 0 turns a term off.
 * Feature: Late_Move_Reductions.
 */
export const LMR_CUT_NODE = 316;
export const LMR_TT_NOISY = 246;
export const LMR_FAIL_HIGH = 243;
export const LMR_FAIL_HIGH_COUNT = 3;
export const LMR_ALPHA_RAISE = 144;
/**
 * Late move reductions on noisy moves: their own base and divisor, Weiss 95b0951 InitReductions' 0.38 +
 * ln d ln m / 3.76, restated for a sum where 0 is no reduction and a node neither PV nor improving adds 2. Capture
 * history moves it by whole steps, at Weiss AlphaBeta's divisor 8870 scaled from its table's limit 14387 to 16384. A
 * depth of 200 turns them off. Feature: Late_Move_Reductions.
 */
export const LMR_NOISY_MIN_DEPTH = 3;
export const LMR_NOISY_BASE = -400;
export const LMR_NOISY_DIV = 1001;
export const LMR_NOISY_HISTORY_DIV = 8054;
/**
 * The re-search after a reduced search beats alpha: a ply deeper if it beat the best by more than LMR_DEEPER,
 * Clockwork 641d9f5 Worker::search's 94 by its PAWN_MAT middlegame pawn 112; else a ply shallower if it beat the best
 * by less than LMR_SHALLOWER per ply of depth. 100000000 and 0 turn them off.
 * Feature: Late_Move_Reductions#Re-searches.
 */
export const LMR_DEEPER = 42;
export const LMR_SHALLOWER = 1;
/** 1: a quiet's continuation history takes the re-search's result; 0 turns it off */
export const LMR_CONT_UPDATE = 1;

// ------------------------ search: move ordering and history

/** SEE values by piece type (none, P, N, B, R, Q, K); the king is never captured */
export const SEE_VALUE: StaticArray<i32> = [0, 100, 300, 300, 500, 900, 0];

/** most valuable victim by piece type, Clockwork 641d9f5 score_move. Feature: MVV-LVA. */
export const MVV: StaticArray<i32> = [0, 800, 2400, 2400, 4800, 7200, 0];

/**
 * A capture is tried among the good ones if SEE >= -score / this,
 * Clockwork 641d9f5 MovePicker::next's movepicker_see_capthist_divisor 51 at
 * its PAWN_MAT 112. Feature: Static_Exchange_Evaluation#Move_Ordering.
 */
export const GOOD_CAPTURE_DIV = 56;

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
export const HIST_DEEP_MARGIN = 54;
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
 * pat + its victim's endgame value (MAT_EG) + QS_DELTA cannot reach alpha. QS_DELTA is Stash's
 * 98 at its PAWN_MG_SCORE 103, where vendor/cpw/pages/Delta_Pruning.wiki names 200 centipawns. The
 * victim is in the eval's unit, as stand pat and alpha are, so SEE_VALUE, which is narrower, does not fit this test.
 * Ethereal 12.75 qsearch's one test per node, on the best capture, is the form rejected.
 * QS_SEE 1: when stand pat + QS_DELTA alone cannot reach alpha, a capture that wins nothing by SEE is skipped too
 * (Stash 007850d qsearch); 0 turns it off.
 * Features: Delta_Pruning, Quiescence_Search.
 * QS_EVASIONS 1: in check, once a move has a score that is not a mate, only captures and promotions that pass SEE are
 * searched (Weiss 95b0951 Quiescence); 0 searches every evasion, as Stash does. Stockfish 15 qsearch stops after two
 * quiet evasions, the form not taken.
 */
export const QS_DELTA = 138;
export const QS_SEE = 1;
export const QS_EVASIONS = 1;

// ------------------------ search: correction history

/**
 * Correction history, Stash f91e750 update_correction_histories: each table's
 * entry within 32 at its PAWN_MG_SCORE 103 (CORRECTION_HISTORY_MAX); an update
 * weighs 1 + depth, at most 16, of 256.
 * Feature: Static_Evaluation_Correction_History.
 */
export const CORR_MAX = 52;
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
export const CORR_HUBER = 123;

// ---------------------------------------------------------------- time
// Fractional constants use the uniform 1/4096 binary radix so tuning builds expose each as a standard UCI spin option.

/**
 * Weiss c735b8f InitTimeManagement: sudden death uses a share of the time left
 * (out of 4096), at most TM_SHARE_CAP (out of 4096) of the clock; its 0.022
 * scaled so that the soft limit's score factor keeps mean time use. Feature: Time_Management.
 */
export const TM_SHARE = 121;
export const TM_SHARE_CAP = 819;
/**
 * With moves to go, soft share out of 4096 over min(moves to go, TM_MTG_CAP) + TM_MTG_PAD
 * (Ethereal 0e47e9b tm_init denominator pad; Weiss c735b8f InitTimeManagement's unpadded
 * 0.7 / mtg hoards early clock, and an unpadded higher share spends the reserve too close to
 * the control). The cyclic hard multiplier caps TM_HARD_MUL at (TM_MTG_HARD_BASE +
 * TM_MTG_HARD_PER * mtg) / 4096 (Stockfish 19 TimeManagement::init maxScale 1.3 + 0.11 * mtg).
 * Features: Time_Management, Time_Management#Soft_Bound.
 */
export const TM_MTG_SHARE = 5325;
export const TM_MTG_CAP = 50;
export const TM_MTG_PAD = 3;
export const TM_MTG_HARD_BASE = 5325;
export const TM_MTG_HARD_PER = 451;
/** the increments counted ahead (Weiss c735b8f InitTimeManagement's 50). Feature: Time_Management. */
export const TM_INC_MOVES = 50;
/**
 * With an increment under the overhead, caps the multi-move net overhead reserve at this
 * share (out of 4096) of the clock. Replaces Stockfish 23493de0 TimeManagement::init's
 * one-move-per-20-ms fall (which held back half of a low clock); single-overhead deduction
 * (Ethereal 60f4d5c tm_init, Lynx ae1c2768 TimeManager.cs) is rejected for flagging in
 * ultra-fast sudden death. Feature: Time_Management.
 */
export const TM_SD_RESERVE_CAP = 614;
/**
 * Hard limit: multiplier (out of 4096) of the soft limit, at most TM_HARD_CAP
 * (out of 4096) of the clock (Weiss c735b8f InitTimeManagement). Feature: Time_Management#Soft_Bound.
 */
export const TM_HARD_MUL = 20480;
export const TM_HARD_CAP = 3277;
/** clock milliseconds held back per move for the host and the match runner */
export const TM_OVERHEAD = 10;
/**
 * Node share of the best move (out of 4096), Weiss 1401211 IterativeDeepening's form with Weiss 693b322
 * IterativeDeepening's values: stop past soft * (0.52 + 3.73 * (1 - share)). 1401211 measured 0.5 + 2.5 beside its
 * live `uncertain` veto; 693b322 tuned these after Weiss 7608ca3 AspirationWindow left that veto always false.
 * Feature: Best_Move_Node_Share.
 */
export const TM_NODE_BASE = 2130;
export const TM_NODE_MUL = 15278;
/**
 * Score fall over three iterations, Berserk 787b2e1b Search: base, per-cp slope,
 * min, and max all out of 4096 (0.113 + 0.026 per cp, within 0.503 and 1.656).
 * Feature: Extra_Time_on_Falling_Score.
 */
export const TM_FALL_BASE = 462;
export const TM_FALL_PER = 107;
export const TM_FALL_MIN = 2059;
export const TM_FALL_MAX = 6783;
/**
 * The soft limit in milliseconds with one legal move, Weiss d7d1334 IterativeDeepening's cap.
 * Feature: Time_Management#Premature_Termination.
 */
export const TM_ONE_MOVE = 500;
