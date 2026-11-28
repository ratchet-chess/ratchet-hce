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
