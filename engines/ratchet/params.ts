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
export const MAT_MG: StaticArray<i32> = [0, 79, 448, 594, 663, 1222, 0];
export const MAT_EG: StaticArray<i32> = [0, 316, 812, 953, 1543, 2641, 0];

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
 * KBNPK/KRK/KBBK/KQK) and per-step corner bonus for the bishop's color (eval.ts cornerDistance; Stash 37
 * eval_kbnk uses 100 per step with no center-distance term). Feature: KBNK_Endgame.
 */
export const KBNK_WIN = 700;
export const MOPUP_CORNER = 100;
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
  -61, -42, 28, 17, 85,  21,  -26,  -31,
   -4,  13,  66, 96, 103,   62,  19,  11,
   70,   66,   109, 111,  122,  106,  86,  73,
   57,  36, 82, 89, 98, 64,  62,  69,
    44, 57, 73, 93, 21,  49,   45,   43,
  98, 101, 148, 66, 44, 119,   127, 46,
   -65, -42, 25, -36, -39, 21,   -42,  -67,
  -219,  -250, -157,  -218,  -227,  -151,  -213,  -204,
];
export const KING_EG: StaticArray<i32> = [
     13,  -12,   54,   96,    30,   32,   -16,   -2,
   -4,  0,   61,    75,   83,    45,     -3,   -15,
   19,  18,   69,    79,   77,    57,   5,   12,
   72,  90,   124,   134,   139,   134,  61,    43,
   108,  104,   148,   145,   216,   162,   115,    96,
   60,  87,   87,   134,    174,   107,   75,    107,
  113,  148,    119,  165,  182,  127,  162,  124,
  169,  237,   251,  197,  224,  242,  215, 155,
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
export const PAWN_BACKWARD_OPEN_MG = -12;
export const PAWN_BACKWARD_OPEN_EG = -30;
/** a pawn with a friendly pawn directly behind it, Stash 37 DoubledPenalty. Feature: Doubled_Pawn. */
export const PAWN_DOUBLED_MG = -13;
export const PAWN_DOUBLED_EG = -39;
/**
 * A pawn with a friendly pawn two ranks behind it, Weiss 4024a5e PawnDoubled2;
 * Lynx 8940a21e file-indexed table not taken. Feature: Doubled_Pawn.
 */
export const PAWN_DOUBLED2_MG = -7;
export const PAWN_DOUBLED2_EG = -10;
/** an isolated pawn on a file an enemy pawn closes, Stash 37 IsolatedPenalty. Feature: Isolated_Pawn. */
export const PAWN_ISOLATED_MG = 3;
export const PAWN_ISOLATED_EG = -38;
/**
 * An isolated pawn on a file no enemy pawn closes, Stockfish 8c3d9d99
 * WeakUnopposed; flat Weiss 2.0 form not taken. Feature: Isolated_Pawn.
 */
export const PAWN_ISOLATED_OPEN_MG = -12;
export const PAWN_ISOLATED_OPEN_EG = -51;
/**
 * A pawn rammed against an enemy pawn on relative ranks 5 and 6,
 * Stockfish 7225d254 BlockedPawn. Feature: Pawn_Rams_(Bitboards).
 */
export const PAWN_BLOCKED_5_MG = -2;
export const PAWN_BLOCKED_5_EG = -20;
export const PAWN_BLOCKED_6_MG = 17;
export const PAWN_BLOCKED_6_EG = -43;
/**
 * A passed pawn by relative rank: no enemy pawn ahead on its file or the next;
 * Stash 37 PassedBonus. Feature: Passed_Pawn.
 */
export const PAWN_PASSED_MG: StaticArray<i32> = [0, -75, -46, -18, 35, -9, 19, 0];
export const PAWN_PASSED_EG: StaticArray<i32> = [0, -20, 20, 45, 51, 10, 48, 0];
/**
 * A candidate by relative rank: not passed, no enemy pawn ahead on its file,
 * and every square of its path an enemy pawn attacks is attacked as often by
 * its own; seeded from Ethereal 12.75 PawnCandidatePasser at its PawnValue 82.
 * Feature: Candidate_Passed_Pawn.
 */
export const PAWN_CANDIDATE_MG: StaticArray<i32> = [0, -7, -11, -2, -5, 23, 0, 0];
export const PAWN_CANDIDATE_EG: StaticArray<i32> = [0, -4, 6, 14, 37, -8, 0, 0];
/**
 * A pawn with a friendly pawn beside it on the next file, by relative rank;
 * Stash 37 PhalanxBonus. Feature: Connected_Pawns.
 */
export const PAWN_PHALANX_MG: StaticArray<i32> = [0, 18, 29, 29, 36, 110, 219, 0];
export const PAWN_PHALANX_EG: StaticArray<i32> = [0, -6, 3, 22, 57, 173, 494, 0];
/**
 * A pawn defending a friendly pawn, by the defender's relative rank;
 * Stash 37 DefenderBonus. Feature: Connected_Pawns.
 */
export const PAWN_DEFENDER_MG: StaticArray<i32> = [0, 3, -5, 4, 29, 126, 0, 0];
export const PAWN_DEFENDER_EG: StaticArray<i32> = [0, -3, 11, 35, 61, 155, 0, 0];
/**
 * A passed pawn, per step of its stop square's distance (capped at 5) from its own king, by relative rank
 * (Stockfish 15 evaluate.cpp passed king_proximity, Weiss 2.0 EvalPassedPawns, Ethereal 12.75 evaluatePassed).
 * Rejected: uncapped distance to the pawn square itself and Stash 37's 2-D PassedOurKingDistance table.
 * Feature: King_Pawn_Tropism.
 */
export const PASSED_OUR_KING_MG: StaticArray<i32> = [0, 2, 5, 2, -4, 14, 25, 0];
export const PASSED_OUR_KING_EG: StaticArray<i32> = [0, -1, -9, -9, -2, -1, -33, 0];
/** the same from the enemy king */
export const PASSED_THEIR_KING_MG: StaticArray<i32> = [0, 11, 5, 5, 4, 8, -3, 0];
export const PASSED_THEIR_KING_EG: StaticArray<i32> = [0, 1, 5, 10, 16, 50, 77, 0];
/**
 * A passed pawn, per step of its promotion square's distance from each king scaled by (r - 1)
 * (Stockfish 15 evaluate.cpp passed king_proximity, Ethereal 12.75 evaluatePassed,
 * vendor/cpw/pages/King_Pawn_Tropism.wiki). Rejected: uncapping stop-square distance above 5
 * (misses escorting ahead of the pawn vs trailing behind it) and 12-entry rank arrays (rank-7 sparsity).
 * Feature: King_Pawn_Tropism.
 */
export const PASSED_OUR_KING_PROMO_MG = 0;
export const PASSED_OUR_KING_PROMO_EG = -4;
export const PASSED_THEIR_KING_PROMO_MG = -1;
export const PASSED_THEIR_KING_PROMO_EG = 3;
/**
 * Own or enemy king standing directly on a passed pawn's forward file (`ahead`), scaled by (r - 1)
 * (Stockfish 15 evaluate.cpp passed forward_file_bb, vendor/cpw/pages/Passed_Pawn.wiki).
 * Rejected: rank-only king-ahead checks (conflates off-file escorting kings with own kings trapping
 * the passer on its own file) and rank-indexed ahead arrays (sparse on rank 7); Weiss 2.0 omits it.
 * Feature: King_Pawn_Tropism.
 */
export const PASSED_OUR_KING_AHEAD_MG = -11;
export const PASSED_OUR_KING_AHEAD_EG = -3;
export const PASSED_ENEMY_KING_AHEAD_MG = -8;
export const PASSED_ENEMY_KING_AHEAD_EG = 3;
/**
 * Multiple passed pawns on one side, split by adjacent-file (connected) vs non-adjacent (split) files
 * (vendor/cpw/pages/Passed_Pawn.wiki, Ethereal 12.75 evaluatePassed). Rejected: rank-indexed connected-passer
 * tables (Stockfish 15 evaluate.cpp passed), which overlap PAWN_PHALANX and PAWN_DEFENDER. Feature: Passed_Pawn.
 */
export const PASSED_MULTI_CONN_MG = -9;
export const PASSED_MULTI_CONN_EG = 54;
export const PASSED_MULTI_SPLIT_MG = 3;
export const PASSED_MULTI_SPLIT_EG = 16;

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
export const PIECE_OWN_PAWN_MG: StaticArray<i32> = [14, 22, -9, -53];
export const PIECE_OWN_PAWN_EG: StaticArray<i32> = [32, 33, 56, 108];
export const PIECE_ENE_PAWN_MG: StaticArray<i32> = [-4, -5, -15, -26];
export const PIECE_ENE_PAWN_EG: StaticArray<i32> = [28, 39, 45, 124];

/** mobility by count, Stash 37 KnightMobility, BishopMobility, RookMobility and QueenMobility. Feature: Mobility. */
export const MOB_KNIGHT_MG: StaticArray<i32> = [
  -75, -42, -20, -3, 9, 19, 28, 38,
  46,
];
export const MOB_KNIGHT_EG: StaticArray<i32> = [
  -105, -60, -22, 4, 21, 34, 41, 45,
  42,
];
export const MOB_BISHOP_MG: StaticArray<i32> = [
  -37, -22, -12, -6, -1, 3, 6, 8,
  10, 11, 12, 11, 9, 7,
];
export const MOB_BISHOP_EG: StaticArray<i32> = [
  -57, -31, -9, 6, 14, 20, 22, 20,
  17, 10, 6, 0, -6, -13,
];
export const MOB_ROOK_MG: StaticArray<i32> = [
  -66, -31, -6, -1, 3, 5, 7, 7,
  11, 12, 11, 11, 11, 13, 12,
];
export const MOB_ROOK_EG: StaticArray<i32> = [
  -135, -95, -59, -31, -11, 2, 13, 21,
  28, 33, 40, 45, 48, 51, 50,
];
export const MOB_QUEEN_MG: StaticArray<i32> = [
  -29, -22, -15, -10, -5, -3, -1, 1,
  2, 2, 3, 4, 6, 6, 7, 8,
  8, 11, 15, 19, 21, 20, 15, 8,
  -1, -11, -22, -34,
];
export const MOB_QUEEN_EG: StaticArray<i32> = [
  -159, -130, -100, -70, -42, -15, 9, 30,
  45, 56, 64, 70, 74, 77, 80, 79,
  75, 67, 56, 43, 27, 9, -10, -29,
  -48, -67, -86, -104,
];
/** outposts by [outside file][pawn-defended], Ethereal 12.75 KnightOutpost and BishopOutpost. Feature: Outposts. */
export const OUTPOST_KNIGHT_MG: StaticArray<i32> = [
  -2, 13, 31, 37,
];
export const OUTPOST_KNIGHT_EG: StaticArray<i32> = [
  -13, -1, 3, 10,
];
export const OUTPOST_BISHOP_MG: StaticArray<i32> = [
  3, 22, 1, 34,
];
export const OUTPOST_BISHOP_EG: StaticArray<i32> = [
  -10, 0, -3, 11,
];
/**
 * A minor directly behind any pawn, Ethereal 12.75 KnightBehindPawn and
 * BishopBehindPawn. Feature: Minor_Behind_Pawn.
 */
export const BEHIND_KNIGHT_MG = 8;
export const BEHIND_KNIGHT_EG = 28;
export const BEHIND_BISHOP_MG = 14;
export const BEHIND_BISHOP_EG = 20;
/** the bishop pair, Ethereal 12.75 BishopPair. Feature: Bishop_Pair. */
export const BISHOP_PAIR_MG = 24;
export const BISHOP_PAIR_EG = 104;
/**
 * A bishop that sees both center squares from a long diagonal, Ethereal 12.75
 * BishopLongDiagonal. Feature: Bishop_Long_Diagonal.
 */
export const BISHOP_LONG_MG = 25;
export const BISHOP_LONG_EG = 69;
/** per own pawn on the bishop's color, Laser 1.7 BISHOP_PAWN_COLOR_PENALTY. Feature: Bad_Bishop. */
export const BISHOP_PAWNS_MG = -11;
export const BISHOP_PAWNS_EG = -9;
/** per rammed own pawn on the bishop's color, Laser 1.7 BISHOP_RAMMED_PAWN_COLOR_PENALTY. Feature: Bad_Bishop. */
export const BISHOP_RAMMED_MG = -5;
export const BISHOP_RAMMED_EG = -21;
/**
 * Same-color own pawns times central blocked own pawns, Weiss 11a0f72
 * BishopBadP (CPW Bad_Bishop). Feature: Bad_Bishop.
 */
export const BISHOP_BAD_PAWNS_MG = 0;
export const BISHOP_BAD_PAWNS_EG = -2;
/** enemy pawns on a bishop's empty-board diagonals, Stockfish a91cb9fc BishopXRayPawns. Feature: Bishop_X-Ray_Pawns. */
export const BISHOP_XRAY_PAWNS_MG = -17;
export const BISHOP_XRAY_PAWNS_EG = -8;
/** a rook on a semi-open and an open file, Ethereal 12.75 RookFile. Feature: Rook_on_Open_File. */
export const ROOK_FILE_MG: StaticArray<i32> = [
  9, 19,
];
export const ROOK_FILE_EG: StaticArray<i32> = [
  8, 11,
];
/**
 * A rook aligned with an enemy queen on the same file, open or closed (Stockfish 36e4a86c RookOnQueenFile,
 * Stash 37 RookXrayQueen, vendor/cpw/pages/Evaluation_of_Pieces.wiki). Rejected: Stockfish 11's inclusion
 * of own queen on the same file and open-file-only queen alignment. Feature: Rook_on_Open_File.
 */
export const ROOK_QUEEN_FILE_MG = 12;
export const ROOK_QUEEN_FILE_EG = -14;

// King safety, Ethereal 12.75 evaluateKings and evaluateKingsPawns: MG and EG safety terms share one 1:1 safety
// unit in unpacked i32, capped at pieces.ts KS_MAX_MG before squaring and shifted by KS_SHIFT_MG (11, / 2048) in MG
// and KS_SHIFT_EG (5, / 32) in EG.
// Features: King_Safety#Attacking_King_Zone, King_Safety#Pawn_Shield, King_Safety#Pawn_Storm.
/**
 * The pawn shield by [king's file][file][own pawn's distance, 7 for none],
 * Ethereal 12.75 KingShelter. Feature: King_Safety#Pawn_Shield.
 */
export const SHELTER_MG: StaticArray<i32> = [
  -31, 3, 20, 21, 18, -8, -132, -19,
  -8, 15, -3, 2, 3, 60, -65, -16,
  -13, -1, 4, 11, 12, 48, 18, 3,
  -26, 2, 2, 12, 12, 18, -28, -10,
  -16, 15, 18, 26, 19, 18, -114, -10,
  -9, 0, -5, 4, 10, 18, -50, -2,
  -6, 0, 1, 12, 14, 31, -69, -5,
  -31, -1, 15, 18, 15, -4, -119, -19,
  0, 46, 24, -11, -51, -220, -228, -43,
  0, 15, 5, -4, 17, 44, -97, -19,
  0, 19, -5, -5, 5, -19, -56, -10,
  0, 24, 2, 3, 44, 26, -137, -25,
  0, 19, -6, -5, 18, -7, -113, -21,
  0, 18, 2, -2, 25, -18, -122, -14,
  0, 13, -2, -7, 17, -19, -110, -23,
  0, 34, 13, -15, -37, -98, -200, -55,
];
export const SHELTER_EG: StaticArray<i32> = [
  -1, 15, 0, 2, 10, 16, 89, 2,
  -12, -7, 10, -4, 7, -35, 83, 3,
  -1, -1, 1, -12, -6, -15, -5, 12,
  -2, 7, 6, -9, -18, 2, 19, -6,
  0, 5, 9, -14, -22, 7, 32, -1,
  -4, -1, 6, -9, -16, 7, 27, 14,
  -10, 4, 10, -12, -9, -14, 27, 1,
  -5, 15, -1, 2, 5, 16, 38, 1,
  0, -24, -1, 24, 56, 131, 12, -6,
  0, -1, 18, 2, -1, 4, -1, 8,
  0, -11, 0, -9, -13, 10, 36, 4,
  0, -5, 12, -3, -37, -24, 51, -3,
  0, -3, 12, 3, -22, -19, 55, -8,
  0, -13, 1, -12, -21, 29, 16, 8,
  0, -5, 18, -1, -12, 8, 60, 9,
  0, -20, 3, 11, 34, 19, 51, -1,
];
/**
 * The pawn storm by [blocked][file from the edge][enemy pawn's distance, 7 for
 * none], Ethereal 12.75 KingStorm; a blocked file has an enemy pawn, at
 * distance 1 or more, so those rows' first and last cells are never read.
 * Feature: King_Safety#Pawn_Storm.
 */
export const STORM_MG: StaticArray<i32> = [
  58, 100, 56, -11, -4, -4, -3, -22,
  87, 91, 48, 12, -1, -6, 2, -15,
  87, 90, 60, 20, 4, -2, -11, -9,
  94, 72, 38, 2, -1, 2, -6, -13,
  0, -22, 23, 4, 4, 3, 64, 0,
  0, -18, 42, 15, -12, -16, 36, 0,
  0, -41, 63, 8, -15, -12, 31, 0,
  0, -1, 54, 9, 0, 9, 79, 0,
];
export const STORM_EG: StaticArray<i32> = [
  69, 25, -6, 5, -1, 0, 9, 4,
  39, 14, -2, -10, -2, 1, 6, 4,
  35, 22, -5, -14, -6, 0, 7, 3,
  30, -3, 0, -5, -11, -10, -2, -4,
  0, -19, -39, -19, -19, -19, -18, 0,
  0, -51, -51, -37, -4, 1, 11, 0,
  0, -75, -41, -20, 3, -6, -13, 0,
  0, -32, -44, -21, -3, -5, -23, 0,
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
export const FLANK_ATTACK_MG = -8;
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
  0, 7, 7, 15, 7, 13, 4, 0,
  0, 10, 0, -1, -1, -8, 56, 0,
  0, 7, -7, -9, 1, 28, 138, 0,
];
export const PASSED_ADVANCE_EG: StaticArray<i32> = [
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 16, -2, -10, -9, -12, -45, 0,
  0, 14, 6, 8, 9, 10, 83, 0,
  0, 27, 16, 24, 41, 71, 175, 0,
];
/**
 * No enemy piece, enemy attack, or clear enemy major behind on the passer or its path, scaled by (r - 1)
 * (Ethereal 12.75 PassedSafePromotionPath, Stockfish 15 evaluate.cpp passed unsafeSquares,
 * vendor/cpw/pages/Control_of_Stop_and_Telestop.wiki). Rejected: flat unscaled bonus and extra rookAttacks
 * X-ray calls. Feature: Passed_Pawn.
 */
export const PASSED_SAFE_PATH_MG = 12;
export const PASSED_SAFE_PATH_EG = 7;
/** an own rook behind the pawn on its file, Weiss c735b8f PassedRookBack. Feature: Tarrasch_Rule. */
export const PASSED_ROOK_BEHIND_MG = -12;
export const PASSED_ROOK_BEHIND_EG = 40;
/** an enemy rook or queen behind the passer on its file (Sirius idea, no constants taken) */
export const PASSED_ENEMY_ROOK_BEHIND_MG = 10;
export const PASSED_ENEMY_ROOK_BEHIND_EG = -36;
/**
 * A passer whose stop square is occupied by an own piece, scaled by (r - 1) to contrast own vs enemy blockade
 * inside PASSED_ADVANCE (Stockfish 15 evaluate.cpp passed, Ethereal 12.75 evaluatePassed,
 * vendor/cpw/pages/Blockade_of_Stop.wiki). Rejected: flat unscaled penalty (under-penalizes rank 6-7) and
 * expanding PASSED_ADVANCE to 48 entries (rank-7 sparsity). Feature: Passed_Pawn.
 */
export const PASSED_OWN_BLOCKED_MG = -5;
export const PASSED_OWN_BLOCKED_EG = -2;
/**
 * An enemy piece occupying a passer's forward file strictly ahead of its stop square (`(ahead ^ stop) & enemy`),
 * scaled by (r - 1) (Stockfish 15 evaluate.cpp passed forward_file_bb,
 * vendor/cpw/pages/Control_of_Stop_and_Telestop.wiki). Rejected: per-piece-type blocker tables (high sparsity).
 * Feature: Passed_Pawn.
 */
export const PASSED_AHEAD_ENEMY_MG = -2;
export const PASSED_AHEAD_ENEMY_EG = -7;
/**
 * A passer with an empty, defended stop square (including X-ray defense from a clear own major directly behind),
 * split by whether an enemy piece or clear enemy major behind attacks it, scaled by (r - 1) (Stockfish 15
 * evaluate.cpp passed defended1/unsafeSquares, Arasan 1.0 ROOK_BEHIND_PP, Ethereal 12.75 evaluatePassed).
 * Rejected: Weiss 2.0 EvalPassedPawns (no defended-stop split) and extra rookAttacks X-ray calls.
 * Feature: Passed_Pawn.
 */
export const PASSED_DEFENDED_STOP_SAFE_MG = 7;
export const PASSED_DEFENDED_STOP_SAFE_EG = 3;
export const PASSED_DEFENDED_STOP_ATT_MG = 5;
export const PASSED_DEFENDED_STOP_ATT_EG = 8;
/**
 * Rule of the square for an uncatchable passer in pawn endings, Weiss 3e95de9
 * PassedSquare (CPW Rule_of_the_Square). Feature: Rule_of_the_Square.
 */
export const PASSED_SQUARE_EG = 148;

// Threats, Ethereal 12.75 evaluateThreats: against the side named, except the push.
// Features: Hanging_Piece, Overloading, Threat_by_Pawn_Push.
export const THREAT_WEAK_PAWN_MG = -18;
export const THREAT_WEAK_PAWN_EG = -58;
export const THREAT_MINOR_BY_PAWN_MG = -78;
export const THREAT_MINOR_BY_PAWN_EG = -75;
export const THREAT_MINOR_BY_MINOR_MG = -9;
export const THREAT_MINOR_BY_MINOR_EG = -40;
export const THREAT_MINOR_BY_MAJOR_MG = -30;
export const THREAT_MINOR_BY_MAJOR_EG = -64;
export const THREAT_ROOK_BY_LESSER_MG = -37;
export const THREAT_ROOK_BY_LESSER_EG = -69;
export const THREAT_MINOR_BY_KING_MG = -18;
export const THREAT_MINOR_BY_KING_EG = -30;
export const THREAT_ROOK_BY_KING_MG = 13;
export const THREAT_ROOK_BY_KING_EG = -38;
export const THREAT_QUEEN_MG = -37;
export const THREAT_QUEEN_EG = -59;
export const THREAT_OVERLOADED_MG = -3;
export const THREAT_OVERLOADED_EG = 0;
export const THREAT_PUSH_MG = 12;
export const THREAT_PUSH_EG = 16;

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
 * and lowers its linear term. Replaces binary improving and opponent-worsening cliffs (Stockfish db13f963 search,
 * Berserk 899c0bee Negamax; rejected: binary Integral c3e552ce search and Caissa 1df3a863 search, and uncompensated
 * staticEval + s1 > 0 with 2 * tempo bias) with a bounded continuous static trend centered at RFP_IMPROVING using
 * clamped 2-ply (RFP_TREND_D2) and tempo-corrected 1-ply (RFP_TREND_D1) slopes, floored at RFP_MARGIN_MIN.
 * Features: Reverse_Futility_Pruning, Improving.
 */
export const RFP_DEPTH = 7;
export const RFP_MARGIN = 82;
export const RFP_QUAD = 4;
export const RFP_IMPROVING = 52;
export const RFP_TREND_D2 = 36;
export const RFP_TREND_D1 = 25;
export const RFP_MARGIN_MIN = 16;

/**
 * Razoring, Stash f91e750 search: depth <= 3, static eval + 120 per ply <= alpha, at its PAWN_MG_SCORE 103.
 * Stash 13ac9e7's depth-drop clause on a high qsearch fail-high (dead <1%) and Clockwork 641d9f5 Worker::search's
 * depth-7 alpha test are not taken. Feature: Razoring.
 */
export const RAZOR_DEPTH = 3;
/** at this depth or less, razoring returns qsearch's score without the null-window test */
export const RAZOR_QS_DEPTH = 2;
export const RAZOR_MARGIN = 204;

/**
 * Null move, Ethereal 12.75 search's base and eval term with a granular depth slope `(depth * NMP_DEPTH_MUL) >> 8`
 * (Clockwork 641d9f5 Worker::search), seeded at depth / 4 (Weiss 95b0951 AlphaBeta; Stockfish 15 search's depth / 3
 * not taken). Unverified NMP keeps a conservative eval divisor and entry margin (NMP_EVAL_MARGIN, Stash 8546bfe
 * search) so tactical sacrifices and counterattacks are not pruned away. Feature: Depth_Reduction_R.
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
 * A double extension at a non-PV node whose singular search fails low by more than SE_DOUBLE_MARGIN (Stash f91e750
 * search, bounded per line by 2 * ssDouble < rootDepth; Stash's redundant flat count cap is not taken).
 * Feature: Singular_Extensions.
 */
export const SE_DOUBLE_MARGIN = 25;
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

// ------------------------ search: fractional compute budget and move-loop pruning

/**
 * Right shift converting 1/256-ply remaining budget into the 8-bit TT depth field: 7 stores half-plies
 * (0..127.5 plies, Phalanx XII fractional TT resolution bounded to 0.5-ply grain; Cinder/Icarus whole-ply
 * truncation at shift 8 drops up to one full ply on exact-bin TT cutoffs).
 * Feature: Depth#Fractional_Plies.
 */
export const TT_DEPTH_SHIFT = 7;

/**
 * Probability-normalized fractional compute-budget step in 1/256 ply (Phalanx XII genmoves.c m->dch per-move
 * fractional depth decrement and Nalwald 6d2023a search.nim continuous all-depth score-distance reduction;
 * rejected: stacked integer-ply LMP/futility/LMR depth walls of Ethereal 12.75 search, Stockfish 7cdd5e89 search,
 * and Clockwork 641d9f5 Worker::search). Setting BUDGET_SELECTIVE to 0 forces every move to cost exactly 1.00 ply
 * with no move-loop budget pruning or reductions, giving exact fixed-depth alpha-beta for the window gate.
 *
 * Quiet moves spend BUDGET_BASE + BUDGET_RANK_SCALE * log2(played) / 256 plus node-type offsets, minus
 * BUDGET_KILLER for killers and EMA-normalized history, plus continuous score deficit
 * `(alpha - eval - effBase) / BUDGET_SCORE_DIV` (capped at BUDGET_SCORE_MAX), floored at 1.00 ply (256) so every
 * child strictly consumes budget. Noisy moves spend BUDGET_NOISY_BASE + BUDGET_NOISY_SCALE * log2(played) / 256
 * (Weiss 95b0951 InitReductions separate capture curve). Quiets and bad captures with child budgets <= -pruneFloor
 * are pruned (with BUDGET_TIP_PROTECT widening pruneFloor near the root p <= 2 and on extended tips p >= rootDepth);
 * every surviving move with fullBudget >= PLY searches at max(PLY, childBudget) so d >= 2 never drops to 0-ply qsearch.
 * Features: Depth#Fractional_Plies, Late_Move_Reductions, Futility_Pruning, Improving.
 */
export const BUDGET_SELECTIVE = 1;
export const BUDGET_BASE = 287;
export const BUDGET_RANK_SCALE = 216;
export const BUDGET_KILLER = 256;
export const BUDGET_NOISY_BASE = -386;
export const BUDGET_NOISY_SCALE = 100;
export const BUDGET_NON_PV = 254;
/**
 * 1: the non-PV term skips a node whose TT entry has the PV bit, a node that is or was on a PV (Berserk f05f9dc
 * Negamax); qsearch then keeps the bit when it stores. 0 turns it off. Clockwork 04f2f0e Worker::search takes a ply
 * off at every such node and adds one when the TT score is at or below alpha, the form not taken.
 * Feature: Late_Move_Reductions.
 */
export const LMR_TT_PV = 1;
export const BUDGET_NOT_IMP = 205;
export const BUDGET_CUT = 249;
export const BUDGET_TT_NOISY = 157;
export const BUDGET_FAIL_HIGH = 205;
export const BUDGET_FH_COUNT = 3;
/**
 * Binary quiet LMR reduction step added at interior PV nodes once an earlier move has raised alpha
 * (Reckless 6ea5b016 search; rejected: Viridithas 72c28e05 search and Stormphrax 27b35095 search linear
 * raise counts, Stockfish ebcea3ef search node-depth decrement, and feeding the step into PV budgetPrunes
 * or searchRoot). Applied only to LMR reducedRaw so PV quiet tails and root moves stay unpruned. 0 turns it off.
 * Feature: Late_Move_Reductions.
 */
export const BUDGET_ALPHA_RAISE = 138;
export const BUDGET_HIST_STEP = 207;
export const BUDGET_NOISY_HIST_STEP = 128;
/** clamp on the 1/256-ply history budget adjustment (`budgetHistTerm`) */
export const BUDGET_HIST_MAX = 513;
/**
 * Continuous score-distance budget cost (Nalwald dbb8db6 search.nim futilityReduction, Nalwald 6d2023a search.nim;
 * rejected: depth-capped futility walls of Ethereal 0e47e9b search and Clockwork 662c568 Worker::search bad-noisy
 * loop break). The baseline widens linearly with remaining budget (`BUDGET_SCORE_PER` cp per ply past 1 ply) so deep
 * sacrifices and counterattacks stay protected without a hard depth cliff. Feature: Futility_Pruning.
 */
export const BUDGET_SCORE_BASE = 135;
export const BUDGET_SCORE_PER = 95;
export const BUDGET_SCORE_DIV = 127;
export const BUDGET_SCORE_MAX = 1038;
/**
 * Negative budget floor for unified move pruning (Phalanx XII, Nalwald 6d2023a search.nim): widened near root and
 * on extended tips by BUDGET_TIP_PROTECT, and linearly widened below 3 plies by BUDGET_FLOOR_HORIZON (Ratchet's own
 * continuous horizon guard against depth 1-2 quiet-tail over-pruning; rejected: fixed depth-capped futility walls
 * of Ethereal 0e47e9b search and Clockwork 662c568 Worker::search, and aggressive deep floor cuts).
 * Features: Depth#Fractional_Plies, Futility_Pruning.
 */
export const BUDGET_PRUNE_FLOOR = 445;
export const BUDGET_TIP_PROTECT = 366;
export const BUDGET_FLOOR_HORIZON = 254;

/**
 * SEE pruning, Ethereal 12.75 search: budget <= SEE_DEPTH plies, quiets below
 * `min(0, -((SEE_QUIET * budget) >> 8) - ((hNorm * SEE_HISTORY) >> 8))`, bad captures below
 * `-((SEE_NOISY * b16 * b16) >> 8)` in SEE_VALUE's 100-cp unit. Feature: Static_Exchange_Evaluation#Pruning.
 */
export const SEE_DEPTH = 9;
export const SEE_QUIET = 42;
export const SEE_NOISY = 20;
/**
 * Quiet SEE margin shift in SEE_VALUE cp per 1x running mean |hist|, clamped so the threshold never exceeds 0
 * (Clockwork f236181 Worker::search's history-shifted quiet SEE bar over Ratchet's EMA-normalized history; raw
 * unnormalized sums and Stockfish 17's capture-history SEE shift are not taken).
 * Feature: Static_Exchange_Evaluation#Pruning.
 */
export const SEE_HISTORY = 32;

/**
 * The re-search after a reduced search beats alpha: a ply deeper if it beat the best by more than LMR_DEEPER,
 * Clockwork 641d9f5 Worker::search's 94 by its PAWN_MAT middlegame pawn 112; else a ply shallower if it beat the best
 * by less than LMR_SHALLOWER per ply of budget. 100000000 and 0 turn them off.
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
 * 1: the move six plies back joins the unified 6-table quiet score read by ordering, pruning, and LMR, and takes
 * residual updates (Clockwork 3dd022c History::get_conthist and update_quiet_stats); 0 turns it off.
 * Stockfish 7cdd5e89 update_continuation_histories gives this table a smaller independent bonus, the form not taken.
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
/**
 * Out of check in qsearch, once this many captures have been seen and best is above a mate score, skip later
 * non-checking captures that do not recapture on the previous move's square (Stockfish 93b14a17 qsearch,
 * Reckless d14dc298 qsearch; rejected: Halogen 46826d5f without exemptions and Stormphrax 50b7f891 limit of 3).
 * 0 turns it off for the window gate. Feature: Quiescence_Search.
 */
export const QS_MOVE_LIMIT = 2;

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
