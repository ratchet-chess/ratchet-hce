/**
 * The stats build's numbers: each hook's counter slot (`S_`, below core/stat.ts's 1024) and log record kind (`K_`,
 * below 64). The hooks and bench/read.ts both import this file, so it holds only plain number constants, valid
 * AssemblyScript and TypeScript alike; the runner names a slot in its counts by its constant.
 */

/** the runner's record where the tables are emptied */
export const K_CLEARED = 62;
/** the runner's record at each search's start: word 1 the position's or game's index, word 2 its ply */
export const K_SEARCH = 63;
