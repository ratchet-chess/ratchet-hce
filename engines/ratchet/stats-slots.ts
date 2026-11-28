/**
 * The stats build's numbers: each hook's counter slot (`S_`, below core/stat.ts's 1024) and log record kind (`K_`,
 * below 64). The hooks and bench/read.ts both import this file, so it holds only plain number constants, valid
 * AssemblyScript and TypeScript alike; the runner names a slot in its counts by its constant.
 */

/** the runner's record where the tables are emptied */
export const K_CLEARED = 62;
/** the runner's record at each search's start: word 1 the position's or game's index, word 2 its ply */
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
