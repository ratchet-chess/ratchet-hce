/**
 * The Ratchet engine's HCE explainability gate (`engines/ratchet/explain.ts`):
 * - exact reconciliation: every traced term sums to `eval.total`, recombines via `eval.ts`'s integer arithmetic
 *   to `evaluateUnits()`, and matches `evaluate()` in centipawns across bench, perft, and endgame-branch sets;
 * - motif and piece attribution: per-motif sums equal their parent term per color, and per-piece material, PSQT,
 *   and mobility sum to the table's Material, PSQT, and Mobility rows;
 * - color symmetry: mirroring a FEN swaps White and Black columns and negates White-POV totals identically;
 * - quiet-leaf mode: `eval json quiet` replays legal captures/evasions to a quiet (or terminal) leaf, restores the
 *   board exactly, and reconciles `quiet.scoreUnits` with the leaf's static eval.
 *
 *   bun test/eval-explain.ts
 */
import { readFileSync } from "node:fs";
import { Engine, moveToUci } from "../host/wasm.ts";
import { PERFT_SUITE } from "./boards/suite.ts";

interface Pair {
  mg: number;
  eg: number;
}

interface ColorTerm extends Pair {
  w: Pair;
  b: Pair;
}

interface Motif {
  id: string;
  side: "w" | "b";
  term: string;
  squares: string[];
  target?: string;
  count?: number;
  mg: number;
  eg: number;
}

interface PieceInfo {
  sq: string;
  piece: string;
  side: "w" | "b";
  material: Pair;
  psqt: Pair;
  mobility: Pair & { count: number };
  terms: Pair;
}

interface ExplainJson {
  schema: number;
  engine: string;
  mode: "static" | "quiet";
  unitsPerCp: number;
  sideToMove: "w" | "b";
  inCheck: boolean;
  rootCp: number;
  rootWhiteCp: number;
  quiet?: {
    pv: string[];
    terminal: "none" | "checkmate" | "stalemate" | "draw";
    scoreCp: number;
    scoreUnits: number;
    leafSideToMove: "w" | "b";
    leafInCheck: boolean;
  };
  eval: {
    whiteCp: number;
    sideCp: number;
    whiteUnits: number;
    sideUnits: number;
    taperedWhiteUnits: number;
    phase: number;
    phaseMax: number;
    scale: number;
    scaleBase: number;
    scaleWhole: boolean;
    branch: string;
    mopup: number;
    total: Pair;
  };
  terms: Record<string, ColorTerm | Pair> & {
    complexity: Pair;
    tempo: Pair;
  };
  motifs: Motif[];
  pieces: PieceInfo[];
}

const COLOR_TERMS = [
  "material",
  "psqt",
  "pawns",
  "shelter",
  "knights",
  "bishops",
  "rooks",
  "queens",
  "mobility",
  "kingSafety",
  "threats",
  "passed",
  "space",
] as const;

const MOTIF_TERMS = [
  "pawns",
  "shelter",
  "knights",
  "bishops",
  "rooks",
  "queens",
  "kingSafety",
  "threats",
  "passed",
] as const;

/** targeted positions covering every endgame branch, mop-up, tactical capture, check, checkmate, and stalemate */
const EXTRA_FENS: string[] = [
  // drawn insufficient material (K vs K, KN vs K, KNN vs K)
  "8/8/4k3/8/8/4K3/8/8 w - - 0 1",
  "8/8/4k3/8/8/4K1N1/8/8 w - - 0 1",
  "8/8/4k3/8/8/4KNN1/8/8 w - - 0 1",
  // KPK won and drawn
  "8/8/8/8/3KP3/8/8/4k3 w - - 0 1",
  "8/3k4/8/3PK3/8/8/8/8 b - - 0 1",
  // wrong-color bishop with rook pawn
  "7k/8/5K2/7P/6B1/8/8/8 w - - 0 1",
  // opposite-colored bishops (pure and with pieces)
  "8/5pk1/6p1/3B4/8/4b1P1/5P1P/6K1 w - - 0 1",
  "2r3k1/5ppp/8/3B4/8/4b3/5PPP/2R3K1 w - - 0 1",
  // minor + 1 pawn vs minor (drawn block and active)
  "8/8/4k3/4p3/4K3/5N2/8/3b4 w - - 0 1",
  "8/8/8/4k3/8/2K2P2/4N3/n7 w - - 0 1",
  // KRPKR Philidor draw and one-wing rook endgame
  "8/8/4k3/8/4P3/4K3/1r6/5R2 w - - 0 1",
  "r5k1/5pp1/6p1/8/8/6P1/5P1P/3R2K1 w - - 0 1",
  // single-queen endgame and one-wing endgame
  "6k1/5ppp/8/8/8/8/5PPP/3Q2K1 w - - 0 1",
  "6k1/5ppp/8/8/8/5N2/5PPP/6K1 w - - 0 1",
  // pawnless minor-only (cannotWin) and pawnless major-up / minor-up / KBBvKN
  "8/8/4k3/8/8/4K1B1/7p/8 w - - 0 1",
  "8/8/4k3/8/8/4K3/3R4/5n2 w - - 0 1",
  "8/8/4k3/8/8/4K3/3R2N1/4r3 w - - 0 1",
  "8/8/4k3/8/3n4/4K3/3BB3/8 w - - 0 1",
  // KNNvKP specialized score, KQKRPs b..g fortress, KPsK, KRPKB, KBPPKB, KRPPvKRP, KRPPvKR doubled
  "8/6p1/5k2/8/8/4K3/3NN3/8 w - - 0 1",
  "6k1/6p1/5r2/8/4K3/3Q4/8/8 w - - 0 1",
  "1k6/8/8/P7/P7/4K3/8/8 w - - 0 1",
  "6k1/8/6b1/7P/8/4K3/8/6R1 w - - 0 1",
  "7k/8/7P/8/4b3/4K3/8/6R1 w - - 0 1",
  "8/4k3/3p4/2p5/2K1B3/8/5b2/8 b - - 0 1",
  "8/8/4k3/3PP3/8/2K1B3/6b1/8 b - - 0 1",
  "4r3/4kp2/8/4PP2/8/4K3/8/4R3 w - - 0 1",
  "4r3/4k3/8/4P3/4P3/4K3/8/4R3 w - - 0 1",
  // KXK and KBNK mop-up
  "7k/8/5K2/8/8/8/8/6Q1 w - - 0 1",
  "7k/8/5K2/8/8/4BN2/8/8 w - - 0 1",
  // trapped / buried rook and passed pawns + outposts + threats
  "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 b kq - 0 5",
  "r3k2r/pp2qppp/2n1bn2/3Np3/2B1P3/3P4/PPP2PPP/R1BQ1RK1 w kq - 1 10",
  "4r1k1/pp3ppp/8/3P4/8/8/PP3PPP/3R2K1 w - - 0 1",
  // tactical mid-capture (White Nxe5 hangs to Nxe5)
  "r1bqk2r/pppp1ppp/2n2n2/2b1N3/2B1P3/8/PPPP1PPP/RNBQK2R b KQkq - 0 4",
  // position in check
  "rnbqkbnr/ppppp2p/5p2/6pQ/4P3/8/PPPP1PPP/RNB1KBNR b KQkq - 1 3",
  // checkmate and stalemate
  "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3",
  "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1",
];

function mirror(fen: string): string {
  const [placement, stm, castling, ep, ...rest] = fen.split(" ");
  const swapCase = (s: string) =>
    s.replace(/[a-zA-Z]/g, (c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()));
  const b = swapCase(placement.split("/").reverse().join("/"));
  const rights =
    castling === "-"
      ? "-"
      : swapCase(castling)
          .split("")
          .sort((a, c) => "KQkq".indexOf(a) - "KQkq".indexOf(c))
          .join("");
  const square = ep === "-" ? "-" : ep[0] + (9 - Number(ep[1]));
  return [b, stm === "w" ? "b" : "w", rights, square, ...rest].join(" ");
}

function recombineUnits(j: ExplainJson): number {
  const e = j.eval;
  if (e.branch === "drawn") return 0;
  if (e.branch === "kpk" || e.branch === "knnkp" || e.branch === "kbnk") return Math.round(e.mopup * j.unitsPerCp);
  let v = Math.round(e.total.mg * j.unitsPerCp);
  const phase = e.phase;
  if (phase < e.phaseMax) {
    let eg = Math.round(e.total.eg * j.unitsPerCp);
    const egScaled = eg * e.scale;
    eg = Math.trunc(egScaled / 256);
    if (e.scaleWhole) v = Math.trunc((v * e.scale) / 256);
    v = Math.trunc((v * phase + eg * (e.phaseMax - phase)) / e.phaseMax);
  }
  v += Math.round(e.mopup * j.unitsPerCp);
  return Math.max(Math.min(v, 15000), -15000);
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

const engine = await Engine.load("ratchet");
const bench = readFileSync(new URL("../bench/positions.txt", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((l) => l.slice(l.indexOf("|") + 1));
const fens = [...bench, ...PERFT_SUITE.map((c) => c.fen), ...EXTRA_FENS];

const seenBranches = new Set<string>();
let checked = 0;

for (const fen of fens) {
  engine.setPosition(fen, []);
  const wantUnits = engine.evaluateUnits();
  const wantCp = engine.evaluate();
  const raw = engine.explain({ json: true });
  const j = JSON.parse(raw) as ExplainJson;

  assert(j.schema === 1, `bad schema on ${fen}`);
  assert(j.engine === "RatchetHCE", `bad engine on ${fen}`);
  assert(j.mode === "static", `bad mode on ${fen}`);
  assert(j.unitsPerCp === 1, `bad unitsPerCp on ${fen}`);
  assert(j.eval.sideUnits === wantUnits, `sideUnits ${j.eval.sideUnits} != ${wantUnits} on ${fen}`);
  assert(j.eval.sideCp === wantCp, `sideCp ${j.eval.sideCp} != ${wantCp} on ${fen}`);
  assert(j.rootCp === wantCp, `rootCp ${j.rootCp} != ${wantCp} on ${fen}`);
  seenBranches.add(j.eval.branch);

  // 1. Term sums equal eval.total
  let sumMg = j.terms.tempo.mg;
  let sumEg = j.terms.tempo.eg + j.terms.complexity.eg;
  for (const name of COLOR_TERMS) {
    const t = j.terms[name] as ColorTerm;
    assert(t.mg === t.w.mg - t.b.mg, `${name}.mg mismatch on ${fen}`);
    assert(t.eg === t.w.eg - t.b.eg, `${name}.eg mismatch on ${fen}`);
    sumMg += t.mg;
    sumEg += t.eg;
  }
  assert(sumMg === j.eval.total.mg, `total.mg ${sumMg} != ${j.eval.total.mg} on ${fen}`);
  assert(sumEg === j.eval.total.eg, `total.eg ${sumEg} != ${j.eval.total.eg} on ${fen}`);

  // 2. Exact integer recombination matches eval.whiteUnits
  const recombined = recombineUnits(j);
  assert(recombined === j.eval.whiteUnits, `recombine ${recombined} != ${j.eval.whiteUnits} on ${fen}`);

  // 3. Motif sums equal parent term per side
  for (const name of MOTIF_TERMS) {
    const t = j.terms[name] as ColorTerm;
    for (const s of ["w", "b"] as const) {
      let mMg = 0;
      let mEg = 0;
      for (const m of j.motifs) {
        if (m.term === name && m.side === s) {
          mMg += m.mg;
          mEg += m.eg;
        }
      }
      assert(mMg === t[s].mg, `motif ${name}.${s}.mg ${mMg} != ${t[s].mg} on ${fen}`);
      assert(mEg === t[s].eg, `motif ${name}.${s}.eg ${mEg} != ${t[s].eg} on ${fen}`);
    }
  }

  // 4. Per-piece attribution sums equal Material, PSQT, and Mobility rows
  for (const s of ["w", "b"] as const) {
    let matMg = 0,
      matEg = 0,
      psqMg = 0,
      psqEg = 0,
      mobMg = 0,
      mobEg = 0;
    for (const p of j.pieces) {
      if (p.side !== s) continue;
      matMg += p.material.mg;
      matEg += p.material.eg;
      psqMg += p.psqt.mg;
      psqEg += p.psqt.eg;
      mobMg += p.mobility.mg;
      mobEg += p.mobility.eg;
    }
    const mat = j.terms.material as ColorTerm;
    const psq = j.terms.psqt as ColorTerm;
    const mob = j.terms.mobility as ColorTerm;
    assert(matMg === mat[s].mg && matEg === mat[s].eg, `pieces.material.${s} mismatch on ${fen}`);
    assert(psqMg === psq[s].mg && psqEg === psq[s].eg, `pieces.psqt.${s} mismatch on ${fen}`);
    assert(mobMg === mob[s].mg && mobEg === mob[s].eg, `pieces.mobility.${s} mismatch on ${fen}`);
  }

  // 5. Color-mirror symmetry across every term and total
  engine.setPosition(mirror(fen), []);
  const jm = JSON.parse(engine.explain({ json: true })) as ExplainJson;
  assert(jm.eval.sideUnits === j.eval.sideUnits, `mirror sideUnits mismatch on ${fen}`);
  assert(jm.eval.whiteUnits === -j.eval.whiteUnits, `mirror whiteUnits mismatch on ${fen}`);
  assert(jm.eval.branch === j.eval.branch, `mirror branch mismatch on ${fen}`);
  for (const name of COLOR_TERMS) {
    const a = j.terms[name] as ColorTerm;
    const b = jm.terms[name] as ColorTerm;
    assert(a.w.mg === b.b.mg && a.w.eg === b.b.eg, `mirror ${name} w/b mismatch on ${fen}`);
    assert(a.b.mg === b.w.mg && a.b.eg === b.w.eg, `mirror ${name} b/w mismatch on ${fen}`);
  }
  assert(jm.terms.complexity.eg === -j.terms.complexity.eg, `mirror complexity mismatch on ${fen}`);
  assert(jm.terms.tempo.mg === -j.terms.tempo.mg && jm.terms.tempo.eg === -j.terms.tempo.eg, `mirror tempo on ${fen}`);

  checked++;
}

// 6. Quiet-leaf mode verification (tactical resolution, board restoration, checkmate, stalemate, detail output)
let quietChecked = 0;
let quietResolvedMoves = 0;
for (const fen of [...EXTRA_FENS, ...bench.slice(0, 30)]) {
  engine.setPosition(fen, []);
  const beforeUnits = engine.evaluateUnits();
  const beforeLegal = engine.legalMoves().map(moveToUci).join(",");
  const qj = JSON.parse(engine.explain({ json: true, quiet: true })) as ExplainJson;
  const afterUnits = engine.evaluateUnits();
  const afterLegal = engine.legalMoves().map(moveToUci).join(",");
  assert(beforeUnits === afterUnits && beforeLegal === afterLegal, `quiet explain mutated board on ${fen}`);
  assert(qj.mode === "quiet" && qj.quiet !== undefined, `missing quiet section on ${fen}`);
  const pv = qj.quiet!.pv;
  if (pv.length > 0) quietResolvedMoves++;

  // replay quiet PV and check leaf matches
  engine.setPosition(fen, pv);
  if (qj.quiet!.terminal === "none") {
    const leafUnits = engine.evaluateUnits();
    assert(qj.eval.sideUnits === leafUnits, `quiet leaf sideUnits ${qj.eval.sideUnits} != ${leafUnits} on ${fen}`);
    const expectedFromRoot = pv.length % 2 === 0 ? leafUnits : -leafUnits;
    assert(
      qj.quiet!.scoreUnits === expectedFromRoot,
      `quiet scoreUnits ${qj.quiet!.scoreUnits} != ${expectedFromRoot} on ${fen}`,
    );
  }
  const detail = engine.explain({ quiet: false });
  assert(detail.includes("Contributing terms for the classical eval:"), `detail missing table on ${fen}`);
  assert(detail.includes("Final evaluation:"), `detail missing final line on ${fen}`);
  assert(detail.trimEnd().endsWith(`eval cp ${engine.evaluate()}`), `detail missing eval cp line on ${fen}`);
  quietChecked++;
}

// Verify specific tactical, checkmate, and stalemate cases
engine.setPosition("r1bqk2r/pppp1ppp/2n2n2/2b1N3/2B1P3/8/PPPP1PPP/RNBQK2R b KQkq - 0 4", []);
const cap = JSON.parse(engine.explain({ json: true, quiet: true })) as ExplainJson;
assert(
  cap.quiet!.pv.length > 0 && cap.quiet!.pv[0] === "c6e5",
  `expected c6e5 recapture, got ${cap.quiet!.pv.join(" ")}`,
);
const capDetail = engine.explain({ quiet: true });
assert(capDetail.startsWith("Quiet leaf: c6e5"), `expected quiet detail header, got ${capDetail.slice(0, 40)}`);

engine.setPosition("rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3", []);
const mate = JSON.parse(engine.explain({ json: true, quiet: true })) as ExplainJson;
assert(mate.quiet!.terminal === "checkmate", `expected checkmate, got ${mate.quiet!.terminal}`);

engine.setPosition("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", []);
const stale = JSON.parse(engine.explain({ json: true, quiet: true })) as ExplainJson;
assert(stale.quiet!.terminal === "stalemate" && stale.quiet!.scoreCp === 0, `expected stalemate`);

assert(
  seenBranches.size === 18,
  `expected all 18 endgame branches, saw ${seenBranches.size}: ${[...seenBranches].sort().join(",")}`,
);

console.log(
  `ok   explain: ${checked} static positions (${seenBranches.size}/18 branches), ` +
    `${quietChecked} quiet-leaf checks (${quietResolvedMoves} with tactical resolution)`,
);
