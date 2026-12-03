/**
 * The stats build's numbers: each hook's counter slot (`S_`, below core/stat.ts's 1024) and log record kind (`K_`,
 * below 64). The hooks and bench/read.ts both import this file, so it holds only plain number constants, valid
 * AssemblyScript and TypeScript alike; the runner names a slot in its counts by its constant. A kind with a payload
 * has its length's rule in bench/log.ts's payloadWords, since the log does not store it.
 */

/** the runner's record where the tables are emptied: word 1 game/unit index, word 2 PGN index (-1 outside lines) */
export const K_CLEARED = 62;
/** the runner's record at each search's start: word 1 index, 2 ply, 3 log words following, 4 nodes (low 31 bits) */
export const K_SEARCH = 63;

// ---- the history records, in the layout of the history pass's replay (<artifacts>/scripts/hist-pass/) ----

/** at a quiet generation: words 1-4 the continuation rows, 5 the pawn row, 6 ply, 7 the count; 2 words a quiet */
export const K_QUIET_GEN = 1;
/** at rewardQuiet: the indices, rows and bonus of a butterfly, pawn and continuation update */
export const K_REWARD_QUIET = 3;
/** at rewardCont outside rewardQuiet: the piece and square, rows and bonus */
export const K_REWARD_CONT = 5;
/** at a node's end with a quiet best move: its generation record, move, cut, depth, stage and order; tried quiets */
export const K_QUIET_BEST = 6;
/** at a tried quiet before futility: its indices, rows, depths, the pruning clauses' flags and main's sum */
export const K_QUIET_TRIED = 7;
/** at a reduced quiet before LMR's history step: its indices, rows, depth, moves played and main's sum */
export const K_QUIET_REDUCED = 8;

// ---- the LMR record, for the LMR pass's replay (<artifacts>/scripts/lmr-pass/) ----

/**
 * at each reduction considered, quiet or noisy: word 1 depth | moves played << 8 | the picker's stage << 16; 2 the
 * extension; 3 the flags (L_ below); 4 alpha's raises | the children's fail-high count << 16; 5 the sum in 1024ths
 * of a ply; 6 its history term; 7 the history read; 8 r; 9 the reduced search's score less alpha, where it ran;
 * 10 alpha less the best score; 11 the outcome bits (O_ below)
 */
export const K_LMR = 9;
/** K_LMR's flags */
export const L_NOISY = 1;
export const L_PV = 2;
export const L_TT_PV = 4;
export const L_IMPROVING = 8;
export const L_CUT = 16;
export const L_FAIL_HIGH = 32;
export const L_TT_NOISY = 64;
export const L_GIVES_CHECK = 128;
export const L_ROOT = 256;
/** K_LMR's outcome bits */
export const O_REDUCED = 1;
export const O_BEAT = 2;
export const O_DEEPER = 4;
export const O_SHALLOWER = 8;
export const O_RESEARCH = 16;
export const O_RESEARCH_BEAT = 32;
export const O_PV_SEARCH = 64;
export const O_ABOVE_ALPHA = 128;
export const O_AT_BETA = 256;

// ---- scratch words: a base, plus the ply where a word is by ply ----

/** by ply: the word offset of the node's quiet-generation record, or -1 */
export const X_GEN = 0;
/** by ply: the quiet stage's searched quiets so far */
export const X_STAGE_QUIETS = 256;
/** by ply: the best move's stage */
export const X_BEST_STAGE = 512;
/** by ply: the best move's ordinal among the quiet stage's searched quiets */
export const X_BEST_ORD = 768;
/** by ply: the move's butterfly index, taken before the move is made */
export const X_BUTTERFLY = 1024;
/** by ply: the move's pawn-history index, taken before the move is made */
export const X_PAWN = 1280;
/** 1 while rewardQuiet's own rewardCont runs, so K_REWARD_CONT skips it */
export const X_NESTED = 1536;
/** by ply: the word offset of the move's K_LMR record, or -1 */
export const X_LMR = 2048;
/** by ply: the move's K_LMR outcome bits so far */
export const X_LMR_BITS = 2304;

// ---- the last eval's parts, from evalWith: words at X_EVAL plus an E_ offset; the runner reads them after it ----

/** the base of the last eval's parts */
export const X_EVAL = 1792;
/** White's middlegame half, king safety's included, before cannotWin's scale */
export const E_MG = 0;
/** White's endgame half after complexity, before endgameScale */
export const E_EG = 1;
/** the scale out of 256, cannotWin's or else endgameScale's; 256 where the phase is full */
export const E_SCALE = 2;
/** the phase, 0 to 24 */
export const E_PHASE = 3;
/** which way the eval went: B_ below */
export const E_BRANCH = 4;
/** KXK mop-up, from White's view */
export const E_MOP = 5;

/** evalWith's draw by material: the eval is 0 and no other word is set */
export const B_DRAWN = 0;
/** the full phase: the endgame half weighs nothing */
export const B_FULL_PHASE = 1;
/** cannotWin, no strong pawns and at most a minor ahead: a lone minor's 0, on both halves */
export const B_NO_PAWNS_MINOR = 2;
/** cannotWin, no strong pawns and at most a minor ahead: the graded scale, on both halves */
export const B_NO_PAWNS_GRADED = 3;
/** cannotWin, the wrong bishop with rook pawns: 0, on both halves */
export const B_WRONG_BISHOP = 4;
/** endgameScale, opposite bishops with other pieces */
export const B_OCB_PIECES = 5;
/** endgameScale, opposite bishops alone */
export const B_OCB = 6;
/** endgameScale, a minor against a minor with one strong pawn, where no draw rule holds */
export const B_MINORS_ONE_PAWN = 7;
/** endgameScale, a rook each, strong pawns on one wing, a small lead, the defending king at its pawns */
export const B_ROOK_ONE_WING = 8;
/** endgameScale, one queen on the board */
export const B_ONE_QUEEN = 9;
/** endgameScale, strong pawns on one wing */
export const B_ONE_WING = 10;
/** endgameScale, the base scale by strong pawns */
export const B_BASE = 11;
/** endgameScale, a minor and one pawn against a pawnless minor that minorPawnDraw holds */
export const B_MINOR_PAWN_DRAW = 12;
/** endgameScale, a rook and a pawn against a rook that rookPawnDraw holds */
export const B_ROOK_PAWN_DRAW = 13;

// ---- counters: a test's slots are 32 by depth (core/stat.ts statBin), its count reached and its hits fired ----

/** reverse futility: the test, and its prune */
export const S_RFP = 0;
/** razoring: the test, and its qsearch */
export const S_RAZOR = 32;
/** razoring's qsearch: run, and its cut */
export const S_RAZOR_CUT = 64;
/** null move: the test, and its search */
export const S_NMP = 96;
/** null move's search: run, and its cut */
export const S_NMP_CUT = 128;
/** ProbCut: the test, and its cut */
export const S_PROBCUT = 160;
/** internal iterative reduction: the test, and its reduction */
export const S_IIR = 192;
/** late move pruning: a quiet's test, and its prune */
export const S_LMP = 224;
/** futility on the reduced depth: a quiet's test, and its prune */
export const S_FUTILITY = 256;
/** history pruning: a quiet's test, and its prune */
export const S_HIST_PRUNE = 288;
/** SEE pruning of a quiet: the test, and its prune */
export const S_SEE_QUIET = 320;
/** SEE pruning of a noisy move: the test, and its prune */
export const S_SEE_NOISY = 352;
/** the bad captures' futility: the test, and its cut of the loop */
export const S_BAD_NOISY_FUT = 384;
/** LMR of a quiet: each reduction r in plies, from a reduced move, by depth */
export const S_LMR_QUIET = 416;
/** LMR of a noisy move: each reduction r in plies, by depth */
export const S_LMR_NOISY = 448;
/** a reduced search: run, and its re-search at full depth */
export const S_LMR_RESEARCH = 480;
/** a reduced search that beat alpha: and its deeper re-search */
export const S_LMR_DEEPER = 512;
/** a reduced search that beat alpha: and its shallower re-search */
export const S_LMR_SHALLOWER = 544;
/** LMR's terms, by term (T_ below): a reduction considered, and the term applied */
export const S_LMR_TERM = 576;
/** LMR's history term, in 1024ths of a ply, by depth */
export const S_LMR_HISTORY = 608;
/** a cut in the move loop, by the cutting move's picker stage: its count of moves played */
export const S_CUT_STAGE = 640;

/** LMR's terms, as offsets from S_LMR_TERM */
export const T_EARLY_STAGE = 0;
export const T_TT_NOISY = 1;
export const T_NON_PV = 2;
export const T_NOT_IMPROVING = 3;
export const T_CUT_NODE = 4;
export const T_FAIL_HIGH = 5;
export const T_ALPHA_RAISE = 6;
