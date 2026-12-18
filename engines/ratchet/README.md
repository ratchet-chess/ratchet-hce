# The Ratchet engine

Ratchet's own program on the core (`AGENTS.md` § Ratchet engine). Each function's comment names the
engine or page its form follows; `params.ts` holds every tunable constant. This file holds only the
invariants that span files.

- **Score unit.** The eval and the search work in a quarter centipawn (`eval.ts` `UNITS_PER_CP`).
  The hand-seeded middlegame pawn is 400. The host sees centipawns, `searchScore` and `evaluate`
  divided by the unit, and mate scores unchanged: a mate in n plies is `MATE - n`.
- **Seeded margins.** A search constant taken from another engine is that engine's value converted
  by its middlegame pawn. Margins are rebalanced by SPSA checkpoints rather than reconverted by
  formula. Every eval fit holds `K` at the Texel map's `k`, so linear refits keep the eval's scale. A refit
  of `K` is followed by a retest of the margins.
- **Packed eval.** Material and queen-state king-bucketed PSQT sums are one packed i32 per term, the endgame half in the
  high 16 bits (`score.ts` `S`). Signed material stays separate from each king perspective's packed PSQT accumulator
  (including its queen-state king value, `psq-tables.ts`, `psq.ts`), keeping each half well within i16. King safety's
  square can leave i16, so
  its halves stay unpacked (`pieces.ts`), and `eval.ts` bounds the eval. King safety's packed sum has the
  largest endgame half. Its `SAFETY_*_EG` values are a quarter of their seeds' scale, with a divisor to match
  (`pieces.ts` `KS_DIV_EG`), which keeps that half within i16. The bound is measured, not proved:
  an off-tree probe checks the sum's range. A fit that raises those values is followed by that read.
- **Eval cache.** `evalCached` keys the eval by the position's hash alone, so the eval reads nothing the hash
  does not cover. A build that changes an eval constant at run time clears the cache or scores through
  `evaluateScratch`.
- **Incremental state.** `state.ts` keeps signed material and each king perspective's packed queen-state PSQT sum
  (including its king value) beside the core's make and unmake, lazily invalidating the affected perspective(s) when a
  king moves or queen presence transitions and refreshing on an eval cache miss. `pnp.ts` and `pprel.ts` lazily update
  the piece-pawn (`pnp-tables.ts`) and piece-piece (`pprel-tables.ts`) sums from packed per-ply moves and co-store both
  in `evalCache`. `pawns.ts` caches pawn pairs and endgame king-file pawn-file masks (`kp-tables.ts`) inside `kpTable`.
  `evaluate` and the tuner recompute from `params.ts`, `psq-tables.ts`, `kp-tables.ts`, `pnp-tables.ts`, and
  `pprel-tables.ts`. `test/eval-mirror.ts`
  checks that the two agree at every node and that the eval is color-symmetric.
- **TT entry.** Eight bytes, three to a 32-byte bucket, behind one word that holds their three
  21-bit key fragments. An entry holds the move, the score, the raw eval, the depth, and a flags byte
  of bound (2 bits), PV (1) and generation (5). A fragment of 0 marks an empty slot. The move keeps
  the core's low 15 bits. `ttMoveOf` restores its flags from the board and checks that it is legal.
  Mate scores are stored relative to the node.
- **TT cutoffs.** The table lookup cuts only. A stored bound that does not cut is left alone, and
  the window is never tightened from it. `boundCuts` in `search.ts` names the verified form and the
  rejected one. The table score may replace the static eval that pruning reads, and the stand pat in
  the quiescence search. Both uses are heuristics outside this rule.
- **Window gate.** On the plain configuration with the table off, every windowed search is in
  Fishburn's relation to the full-window value (`test/window.ts`). The plain configuration is every
  `off` value of the flag map (`tools/texel/maps/ratchet-flags.json`).
- **Determinism.** `go(depth)` empties the TT, the histories and the correction history first, so its node signature depends
  only on the build and the position. `goClock` keeps them all between the moves of a game.
- **Stats hooks.** A hook that counts for a read is inside `if (isDefined(STATS))` and computes its arguments
  there, so a build without `STATS` holds none of it. Only `tools/build.sh`'s stats and shadow modes define `STATS`,
  and only `stats.ts` (and `shadow.ts` over it) imports `core/stat.ts`. A hook writes only that store, so the stats
  and shadow builds search as the normal one does (`test/stats-signature.ts`). Read-only counterfactual probes stay
  behind `isDefined(SHADOW)` in `tools/build.sh`'s shadow mode (`shadow.ts`).
- **Analysis and explain.** `MultiPV` above 1 and `go ... searchmoves` dispatch through `searchRoot` in `search.ts`,
  leaving `search()` untouched for unrestricted single-PV play. `explain.ts`, `explain-trace.ts` and
  `explain-pieces.ts` run only on UCI `eval detail` and `eval json` (including `quiet` leaf resolution), lazily
  heap-allocate their scratch and output buffers on first use so normal play keeps the exact static memory layout of
  a plain build, and are pinned to `evaluateUnits()` and color symmetry by `test/eval-explain.ts`.
