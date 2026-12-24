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

// ---- node-entry and move-loop pruning records (all 10 sites, subtree Δnodes, pre-cascade eligibility) ----

/**
 * at a non-check node entry after staticEval and improving: word 1 flags (side, pv, cut, hit, tBound << 4, excl,
 * improving, halfmove << 8, depth << 15, ply << 21, hasTMove << 27, root << 28, parentNull << 29, parentCheck << 30,
 * hasPieces << 31); 2 pawn | nonPawn0 << 14 | tPv << 28 | gpCheck << 29 | gpNull << 30; 3 nonPawn1 | minor << 14;
 * 4 major | raw << 16; 5 corrCont | budget << 16; 6 alpha; 7 beta; 8 staticEval | pruneEval << 16; 9 tScore |
 * parentStatic << 16; 10 phase | tDepth << 5 | stmPieces << 12 | corr << 16; 11 pre-loop outcome (C_ | PF_) |
 * score << 16
 */
export const K_NODE_ENTRY = 10;
/**
 * at every non-check node exit (normal loop exit or early pre-loop cut): word 1 entryAt; 2 best (or cut return score);
 * 3 flags (bound, noisy << 2, mate << 3, upd << 4, excl << 5, exitDepth << 8, played << 16, cut << 24, raises << 28);
 * 4 staticEval; 5 final alpha; 6 beta; 7 parentRaw; 8 totalSubtreeNodes; 9 preLoopNodes; 10 nmpFailScore; 11 hashLo32
 */
export const K_NODE_EXIT = 11;
/**
 * at a move-loop pruning candidate (!root && best > -MATE_IN_MAX): word 1 entryAt; 2 depth | lmrDepth << 6 |
 * played << 12 | picked << 20 | pruneReason << 24; 3 pre-cascade eligibility & flags (ME_); 4 move; 5 hist;
 * 6 pruneEval - alpha; 7 staticEval - alpha; 8 best - alpha; 9 v - alpha (if searched); 10 outcome bits (MO_) |
 * remainingTail << 16; 11 moveSubtreeNodes (if searched)
 */
export const K_MOVE_PRUNE = 12;

/** pre-loop or early exit cut type (low 4 bits of K_NODE_ENTRY word 11, bits 24..27 of K_NODE_EXIT word 3) */
export const C_NONE = 0;
export const C_RFP = 1;
export const C_RAZOR = 2;
export const C_NMP = 3;
export const C_PROBCUT = 4;
export const C_MULTICUT = 5;
export const C_NO_MOVES = 6;

/** pre-loop action flags (bits 4..15 of K_NODE_ENTRY word 11) */
export const PF_RAZOR_DROP = 16;
export const PF_RAZOR_FAIL = 32;
export const PF_PROBCUT_TRIED = 64;
export const PF_IIR = 128;
export const PF_NMP_FAIL = 256;

/** move-loop prune reasons (bits 24..27 of K_MOVE_PRUNE word 2) */
export const MP_SEARCHED = 0;
export const MP_LMP = 1;
export const MP_FUTILITY = 2;
export const MP_HIST_PRUNE = 3;
export const MP_SEE_QUIET = 4;
export const MP_SEE_NOISY = 5;
export const MP_BAD_NOISY_FUT = 6;

/** K_MOVE_PRUNE word 3: move context and pre-cascade eligibility bits */
export const ME_NOISY = 1;
export const ME_CHECK = 2;
export const ME_PV = 4;
export const ME_IMPROVING = 8;
export const ME_CUT = 16;
export const ME_TT_ADJ = 32;
export const ME_GIVES_CHECK = 64;
export const ME_LMP = 256;
export const ME_FUT = 512;
export const ME_HIST = 1024;
export const ME_SEE = 2048;
export const ME_BAD_NOISY_FUT = 4096;

/** K_MOVE_PRUNE word 10 low 8 bits: search outcome bits when searched */
export const MO_BEAT_BEST = 1;
export const MO_BEAT_ALPHA = 2;
export const MO_BEAT_BETA = 4;
export const MO_REDUCED = 8;
export const MO_RESEARCH = 16;
export const MO_EXTENDED = 32;

// ---- shadow probe records (engines/ratchet/shadow.ts, compiled with --use STATS=1 --use SHADOW=1) ----

/**
 * Regime 1 (in-tree read-only shadow on shallow prunes): word 1 entryAt (-1 in check); 2 site | depth << 4 |
 * flags (SF_) << 12 | tailCount << 20; 3 move (0 for node-entry sites); 4 alpha; 5 beta; 6 shadowScore;
 * 7 shadowNodes; 8 bestBefore (or actual cut score for node-entry sites); 9 shadowBestMove; 10 pruneEval;
 * 11 movePruneAt (-1 for node-entry sites)
 */
export const K_SHADOW = 13;
/**
 * Regime 2 (out-of-tree deep verifier dump: RFP d >= 5, NMP cut, ProbCut cut, and the move loop's cut as their
 * control): word 1 entryAt; 2 site | depth << 4 | cutNode << 10 | side << 11 | castling << 12 | ep << 16 |
 * halfmove << 23 | improving << 30 | pvNode << 31; 3 alpha; 4 beta; 5 cutScore; 6 staticEval | pruneEval << 16;
 * 7 probcutMove, or at SH_LOOP_CUT the node's PF_ flags; 8 hashLo32; 9 hashHi32; 10 tMove; 11 tScore |
 * tBound << 16 | tDepth << 20; payload words 12..19 hold nibble-packed board[0..63], 20 parentMove, 21 gpStatic,
 * 22 ply | rootDepth << 8, 23 preLoopNodes
 */
export const K_SHADOW_DEEP = 14;
/**
 * at a singular extension test (after the excluded search): word 1 entryAt (-1 in check); 2 depth | tDepth << 7 |
 * phase << 14 | flags (SEF_) << 19 | (ext + 8) << 25; 3 tScore; 4 sBeta; 5 sv; 6 alpha; 7 beta; 8 ssDoubleBefore;
 * 9 exclNodes; 10 (rootDepth & 255) | budget << 8; 11 ply
 */
export const K_SINGULAR = 15;
/**
 * right after K_NODE_ENTRY when enabled: word 1 entryAt; 2 corrAbsSum; 3 corrFastAbs; 4 coldSlow | contWarm << 3 |
 * hasCont << 4 | diffSrc << 5; 5 evalDiff; 6 rawDiff; 7 corrPawn; 8 corrNonPawn; 9 corrMinor; 10 corrMajor;
 * 11 corrContVal
 */
export const K_NODE_CORR = 16;
/**
 * right after an LMR-considered move finishes (paired 1:1 with K_LMR): word 1 lmrAt; 2 entryAt (-1 in check);
 * 3 redNodes; 4 zwsResNodes; 5 moveNodes; 6 phase | stopped << 5 | excl << 6 | check << 7; 7 finalNewDepth;
 * 8 baseNewDepth; 9 bestBefore; 10 redScore; 11 alphaBefore
 */
export const K_LMR_WORK = 17;

/** K_SINGULAR word 2 flags (bits 19..24) */
export const SEF_PV = 1;
export const SEF_CUT = 2;
export const SEF_TT_PV = 4;
export const SEF_TT_NOISY = 8;
export const SEF_MULTICUT = 16;
export const SEF_CHECK = 32;

/** shadow probe pruning site IDs (low 4 bits of K_SHADOW / K_SHADOW_DEEP word 2) */
export const SH_RFP = 0;
export const SH_RAZOR = 1;
export const SH_NMP = 2;
export const SH_PROBCUT = 3;
export const SH_LMP = 4;
export const SH_FUTILITY = 5;
export const SH_HIST_PRUNE = 6;
export const SH_SEE_QUIET = 7;
export const SH_SEE_NOISY = 8;
export const SH_BAD_NOISY_FUT = 9;
/**
 * K_SHADOW_DEEP alone, and no pruning site: a fail high from the move loop at a node that is not a PV node, not in
 * check and not an excluded search, at the depth the loop searched. The verifier's verdict on it is the rate at
 * which the verifier contradicts the search's own result. 10 is taken: reverse futility's deep dump counts there.
 */
export const SH_LOOP_CUT = 11;

/** K_SHADOW outcome flags (bits 12..19 of word 2) */
export const SF_CAPPED = 1;
export const SF_BEAT_ALPHA = 2;
export const SF_BEAT_BETA = 4;
export const SF_TAIL = 8;
export const SF_BEAT_BEST = 16;
/** pruned move or quiet tail was completely absorbed by downstream move-loop pruners (tested == 0) */
export const SF_ABSORBED = 32;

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
/** by ply (+ 128 when excluded): the word offset of the node's K_NODE_ENTRY record, or -1 */
export const X_NODE = 2560;
/** by ply: the word offset of the current move's K_MOVE_PRUNE record, or -1 */
export const X_MOVE_PRUNE = 2816;
/** by ply (+ 128 when excluded): nodes spent in pre-loop razoring/NMP/ProbCut searches */
export const X_NODE_PRE_NODES = 3072;
/** by ply (+ 128 when excluded): failed NMP score, or 0 */
export const X_NODE_NMP_SCORE = 3328;
/** by ply (0..127): low 32 bits of nodeCount at reduced search start, then reduced-search node delta */
export const X_LMR_RED = 3584;
/** by ply (0..127): low 32 bits of nodeCount at LMR re-search start, then ZWS re-search node delta */
export const X_LMR_RES = 3712;
/** by ply (0..127): score returned by LMR reduced search */
export const X_LMR_SCORE = 3840;
/** by ply (0..127): low 32 bits of nodeCount at singular excluded-search start */
export const X_SE_START = 3968;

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

/** per-color subsystem subtotals, 4 words each from E_SUB_BASE: [wMg, wEg, bMg, bEg], each in that color's own view */
export const E_SUB_BASE = 8;
export const E_SUB_COUNT = 9;
export const E_SUB_PSQ = 0;
export const E_SUB_PAWNS = 1;
export const E_SUB_SHELTER = 2;
export const E_SUB_PASSERS = 3;
export const E_SUB_MOBILITY = 4;
export const E_SUB_PIECES = 5;
export const E_SUB_SPACE = 6;
export const E_SUB_THREATS = 7;
export const E_SUB_KING_SAFETY = 8;

/** global additive eval terms not owned by one color, White's view, in engine units */
export const E_TEMPO_MG = 44;
export const E_TEMPO_EG = 45;
export const E_COMPLEXITY_EG = 46;

/** internal scratch slots for stats-only eval accumulation */
export const E_TMP_KP_PASS = 48;
export const E_TMP_W_MOB = 49;
export const E_TMP_B_MOB = 50;
export const E_TMP_W_PIECES = 51;
export const E_TMP_B_PIECES = 52;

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
/** evalWith, a bitbase-won KPK ending scored in E_MOP */
export const B_KPK = 14;
/** evalWith, a KNNvKP ending scored in E_MOP */
export const B_KNNKP = 15;
/** cannotWin, a recognized endgame fortress or draw scaling (KQKRPs, KPsK, KRPKB, KBPPKB) */
export const B_FORTRESS = 16;
/** evalWith, a KBNK ending scored in E_MOP */
export const B_KBNK = 17;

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
/** the table's probe in the main search, by depth: the probe, and its hit */
export const S_TT_PROBE = 672;
/** a table cut at or above beta, by depth: the cut, and the cuts at a node expected to cut */
export const S_TT_CUT_HIGH = 704;
/** a table cut at or below alpha, by depth: the cut, and the cuts at a node expected to cut */
export const S_TT_CUT_LOW = 736;
/** a table cut on an exact entry, by depth: the cut, and the cuts at or above beta */
export const S_TT_CUT_EXACT = 768;
/** a table cut, by the stored depth less the node's: the cut, and the fail lows at a node expected to cut */
export const S_TT_CUT_SURPLUS = 800;
/** quiescence's table use, by Q_ below */
export const S_TT_QS = 832;
/** a node in check that the table did not cut, by depth: the node, and its hit; such a node has no entry record */
export const S_TT_CHECK = 864;

/** S_TT_QS's slots: the probe and its hit; a cut by the entry's bound, and the cuts on an entry the search stored */
export const Q_PROBE = 0;
export const Q_CUT_UPPER = 1;
export const Q_CUT_LOWER = 2;
export const Q_CUT_EXACT = 3;

/** LMR's terms, as offsets from S_LMR_TERM */
export const T_EARLY_STAGE = 0;
export const T_TT_NOISY = 1;
export const T_NON_PV = 2;
export const T_NOT_IMPROVING = 3;
export const T_CUT_NODE = 4;
export const T_FAIL_HIGH = 5;
export const T_ALPHA_RAISE = 6;
