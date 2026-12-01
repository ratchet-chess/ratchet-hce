/**
 * The Ratchet engine's stats build: index.ts's exports, plus the readers of core/stat.ts, the counters and the log that
 * the gated hooks fill. tools/build.sh's stats mode compiles it with `--use STATS=1`; bench/read.ts loads it beside
 * the normal build, and test/stats-signature.ts checks that both have one node signature.
 *
 * The hooks are in the engine's own files, each inside `if (isDefined(STATS))` on the line of the decision it
 * counts. No tree and no package holds this build: tools/build.sh makes it only when asked.
 */
export {
  statSlots,
  statClear,
  statCount,
  statHits,
  statSum,
  statLeast,
  statMost,
  statScratch,
  logMask,
  logReset,
  logPtr,
  logLen,
  logDropped,
} from "../../core/stat";
export * from "./index";
