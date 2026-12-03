/**
 * The Ratchet engine's shadow-probe build: stats.ts's exports plus the read-only shadow probe controls and the
 * out-of-tree Regime-2 verifier (verifyNode). tools/build.sh's shadow mode compiles it with
 * `--use STATS=1 --use SHADOW=1`; no tree and no package holds this build.
 */
export * from "./stats";
export {
  boardHashHi,
  boardHashLo,
  shadowConfig,
  shadowTotalNodes,
  verifyCapped,
  verifyNode,
} from "./shadow-probe";
