# UCI `eval` commands and JSON schema

Ratchet HCE extends UCI with `eval` subcommands for inspecting its hand-crafted evaluation. Both the WASI build
(`core/uci.ts`) and the TypeScript UCI host (`host/uci/`) emit identical output.

## Commands

| Command | Output | POV |
|---|---|---|
| `eval` | Single line `eval cp <n>` | Side to move |
| `eval detail` | Stockfish-15-style term table, phase/scale line, active motifs, `Final evaluation`, trailing `eval cp <n>` | Table and `Final evaluation`: White; trailing `eval cp`: side to move |
| `eval detail quiet` | Same table preceded by `Quiet leaf: <pv> \| Root static: ... -> Quiet: ...`, traced at the quiet leaf | Header, table, and `Final evaluation`: White; trailing `eval cp`: root side to move |
| `eval json` | Single-line JSON object (`schema: 1`) | Both White and side-to-move fields included |
| `eval json quiet` | Single-line JSON object (`schema: 1`) with a `quiet` block and the quiet leaf's breakdown | Root fields: root POV and White POV; `eval` fields: leaf POV and White POV |

`eval quiet` is accepted as shorthand for `eval detail quiet`.

## Quiet-leaf mode

Passing `quiet` runs a cold quiescence search (`explainQsearch` in `engines/ratchet/explain.ts`) before tracing the
board. The search resolves captures, queen promotions, and check evasions with exact static evaluation and no
transposition table or history distortion. It replays the resulting principal variation to a quiet or terminal leaf,
runs the breakdown there, and unmakes every move to restore the root position.

When the reached leaf is checkmate, stalemate, or a repetition/fifty-move draw, `eval detail quiet` omits the term
table and reports the terminal tag. In `eval json quiet`, `quiet.terminal` names the terminal state and `eval.branch`
repeats it.

## JSON schema (`schema: 1`)

Every `eval json` response is one newline-terminated JSON object. Every `mg`, `eg`, and `mopup` score is in exact
centipawns at quarter-centipawn precision (`.25`, `.5`, or `.75`), matching the engine's internal unit (`unitsPerCp: 4`).
Sums therefore reconcile with zero rounding error.

### Top-level fields

| Field | Type | Meaning |
|---|---|---|
| `schema` | `1` | Schema version integer |
| `engine` | `"RatchetHCE"` | Engine identifier |
| `mode` | `"static" \| "quiet"` | Whether quiet-leaf resolution ran |
| `unitsPerCp` | `number` | Engine internal units per centipawn (`4`) |
| `sideToMove` | `"w" \| "b"` | Side to move at the root position |
| `inCheck` | `boolean` | Whether the root side to move is in check |
| `rootCp` | `number` | Root static score in centipawns (root side to move) |
| `rootWhiteCp` | `number` | Root static score in centipawns (White POV) |
| `quiet` | `object` *(optional)* | Present only when `mode` is `"quiet"` |
| `eval` | `object` | Summary, phase, scaling, endgame rule, and totals for the evaluated leaf |
| `terms` | `object` | Per-subsystem middlegame and endgame breakdown |
| `motifs` | `array` | Active named motifs with algebraic square lists |
| `pieces` | `array` | Direct per-piece attribution on the evaluated leaf board |

### `quiet` object (`mode: "quiet"` only)

| Field | Type | Meaning |
|---|---|---|
| `pv` | `string[]` | UCI moves played from the root to the quiet or terminal leaf |
| `terminal` | `"none" \| "checkmate" \| "stalemate" \| "draw"` | Terminal state at the leaf |
| `scoreCp` | `number` | Quiescence score in host centipawns or mate band (root side to move) |
| `scoreUnits` | `number` | Quiescence score in engine units (root side to move) |
| `leafSideToMove` | `"w" \| "b"` | Side to move at the reached leaf |
| `leafInCheck` | `boolean` | Whether the leaf side to move is in check |

### `eval` object

| Field | Type | Meaning |
|---|---|---|
| `whiteCp`, `sideCp` | `number` | Final evaluated score in centipawns (White POV and leaf side-to-move POV) |
| `whiteUnits`, `sideUnits` | `number` | Exact final score in engine units |
| `taperedWhiteUnits` | `number` | White-POV score in engine units before clamping to `[-30000, 30000]` |
| `phase`, `phaseMax` | `number` | Taper phase (`0..24`) and maximum phase (`24`) |
| `scale`, `scaleBase` | `number` | Endgame scale factor (`0..256`) and divisor (`256`) |
| `scaleWhole` | `boolean` | True when `scale` applies to both MG and EG halves (`cannotWin` / wrong bishop) |
| `branch` | `string` | Active endgame scaling rule (see § Endgame branches) or terminal name |
| `mopup` | `number` | KXK / KBNK mop-up or KPK bitbase term in exact quarter-cp (White POV) |
| `total` | `{ mg, eg }` | Sum of all `terms` in exact quarter-cp (White POV) |

On non-terminal positions outside `drawn`, `kpk`, `knnkp`, and `kbnk`, the integer recombination from `eval.total` reproduces
`eval.whiteUnits` exactly:

```text
mg = round(total.mg * unitsPerCp)
eg = round(total.eg * unitsPerCp)
if phase < phaseMax:
  eg = trunc((eg * scale) / scaleBase)
  if scaleWhole: mg = trunc((mg * scale) / scaleBase)
  v = trunc((mg * phase + eg * (phaseMax - phase)) / phaseMax)
else:
  v = mg
whiteUnits = clamp(v + round(mopup * unitsPerCp), -30000, 30000)
```

### `terms` object

Each color-split term holds `{ w: { mg, eg }, b: { mg, eg }, mg, eg }`, where `mg = w.mg - b.mg` and
`eg = w.eg - b.eg`:

`material`, `psqt`, `pawns`, `shelter`, `knights`, `bishops`, `rooks`, `queens`, `mobility`, `kingSafety`, `threats`,
`passed`, `space`.

Two global terms hold `{ mg, eg }` in White POV:

- `complexity`: endgame initiative adjustment (`mg` is always `0`).
- `tempo`: side-to-move bonus, positive for White to move and negative for Black to move.

The sum of every term's `mg` and `eg` equals `eval.total.mg` and `eval.total.eg` exactly.

### `motifs[]` entries

| Field | Type | Meaning |
|---|---|---|
| `id` | `string` | Motif identifier (see § Motif catalog) |
| `side` | `"w" \| "b"` | Color whose term owns this entry |
| `term` | `string` | Parent key in `terms` |
| `squares` | `string[]` | Algebraic squares (`a1`..`h8`) involved, or `[]` for board-wide pair tables |
| `target` | `string` *(optional)* | Target king square for shelter and king-safety motifs |
| `count` | `number` *(optional)* | Attacker count (`kingZoneAttack`) or flank hit count (`flankAttacks`) |
| `mg`, `eg` | `number` | Contribution in exact quarter-cp, in `side`'s own view |

For every term that emits motifs (`pawns`, `shelter`, `knights`, `bishops`, `rooks`, `kingSafety`, `threats`,
`passed`), summing `motifs` by `(term, side)` equals `terms[term][side]` exactly.

### `pieces[]` entries

One entry per piece on the evaluated leaf board (ordered `a1`..`h8`):

| Field | Type | Meaning |
|---|---|---|
| `sq` | `string` | Algebraic square (`a1`..`h8`) |
| `piece` | `string` | FEN piece letter (`P`, `N`, `B`, `R`, `Q`, `K`, `p`, `n`, `b`, `r`, `q`, `k`) |
| `side` | `"w" \| "b"` | Piece color |
| `material` | `{ mg, eg }` | Base material plus king-bucketed PSQT base offset for this piece |
| `psqt` | `{ mg, eg }` | Piece-ownership sum of both king perspectives plus piece-pawn and piece-piece placement for this piece |
| `mobility` | `{ mg, eg, count }` | Mobility score and safe-square count (`0` for pawns and kings) |
| `terms` | `{ mg, eg }` | Piece-specific bonus/penalty attributed directly to this square (knights, bishops, rooks, passed pawns) |

Summing `material`, `psqt`, and `mobility` across `pieces` per color equals `terms.material`, `terms.psqt`, and
`terms.mobility` exactly.

## Endgame branches

| `branch` | Meaning |
|---|---|
| `drawn` | Insufficient material or drawn KPK bitbase |
| `kpk` | Won KPK bitbase position (`mopup` holds the exact KPK score) |
| `knnkp` | Specialized KNNvKP score (`mopup` holds the exact KNNvKP score) |
| `kbnk` | Specialized KBNK score (`mopup` holds the exact KBNK score) |
| `fortress` | Recognized endgame fortress or draw scaling (`KQKRPs` b–g, `KPsK`, `KRPKB`, `KBPPKB`; `scaleWhole: true`) |
| `full-phase` | Maximum phase (`24/24`); no complexity or endgame scaling applied |
| `no-pawns-minor` | Stronger side has no pawns and at most one minor (`scale: 0`, `scaleWhole: true`) |
| `no-pawns-graded` | Stronger side has no pawns and leads by at most a minor (`scaleWhole: true`) |
| `wrong-bishop` | Bishop and rook pawns with wrong queening color (`scale: 0`, `scaleWhole: true`) |
| `ocb` | Pure opposite-colored bishops endgame |
| `ocb-pieces` | Opposite-colored bishops with additional pieces |
| `minor-pawn-draw` | Drawn minor-and-pawn vs. pawnless minor rule |
| `minors-one-pawn` | Minor-and-pawn vs. minor general damping |
| `rook-pawn-draw` | Drawn KRPKR Philidor / back-rank / span, KRPPvKRP active-king, or doubled KRPPvKR rule |
| `rook-one-wing` | One-wing rook endgame with small pawn lead and active defending king |
| `one-queen` | Single-queen endgame scaled by opponent minor count |
| `one-wing` | Stronger side's pawns confined to one flank |
| `base` | General pawn-count endgame scale |

Terminal leaves in `quiet` mode report `checkmate`, `stalemate`, or `draw`.

## Motif catalog

| Parent `term` | Motif `id` values |
|---|---|
| `pawns` | `isolatedPawn`, `backwardPawn`, `doubledPawn`, `blockedPawn`, `connectedPawn`, `candidatePasser`, `pawnPairs`, `pawnFiles` |
| `shelter` | `kingShield`, `pawnStorm` |
| `knights` | `knightOutpost`, `minorBehindPawn`, `farKnight` |
| `bishops` | `bishopPair`, `bishopBadPawns`, `bishopXrayPawns`, `bishopOutpost`, `minorBehindPawn`, `bishopLongDiagonal`, `bishopKingRing` |
| `rooks` | `rookOpenFile`, `rookSemiOpenFile`, `rookQueenFile`, `trappedRook`, `buriedRook` |
| `kingSafety` | `flankAttacks`, `kingZoneAttack` |
| `passed` | `passedPawn`, `defendedPasserStop`, `safePasserPath`, `rookBehindPasser`, `enemyRookBehindPasser`, `unstoppablePasser` |
| `threats` | `weakPawnThreat`, `minorByPawnThreat`, `minorByMinorThreat`, `minorByMajorThreat`, `rookByLesserThreat`, `pieceByKingThreat`, `queenThreat`, `overloadedPiece`, `pawnPushThreat` |

`pawnPairs` and `pawnFiles` represent Ratchet HCE's king-wing-mirrored pawn-pair (`PP_OO`, `PP_OE`) and endgame
king-file pawn-file-mask (`KP_FM_EG`) tables in `engines/ratchet/kp-tables.ts`. Because those tables score board-wide
pawn relations rather than single squares, they emit `squares: []` so named pawn motifs keep exact square attribution.

## Notes for UI and tool consumers

- **In-check static evaluation:** Unlike Stockfish 15 (`Final evaluation: none (in check)`), Ratchet HCE still evaluates
  positions in check. `eval detail` appends `[in check]`, `eval json` sets `"inCheck": true`, and `quiet` mode resolves
  check evasions before tracing.
- **Endgame scale magnitudes:** Ratchet HCE's endgame weights are tuned at roughly 2.5× the middlegame scale before
  `scale / 256` reduces the endgame half, and some individual linear offsets (such as `flankAttacks` or endgame PSQT and
  mobility offsets) absorb interactions with material and king safety. User-facing explainers should display
  White-vs-Black deltas or tapered contributions rather than raw single-side endgame magnitudes.
- **King-bucketed PSQT attribution:** Each piece's `pieces[].psqt` sums both the own-king and enemy-king perspective
  contributions for that piece, so mirroring colors swaps White and Black values identically.
- **Null-move threat probing:** To ask what the opponent threatens if given a free move, flip the side-to-move field in
  the FEN (when not in check) and run a normal `go` search.

## Example

For `r1bqk2r/pppp1ppp/2n2n2/2b1N3/2B1P3/8/PPPP1PPP/RNBQK2R b KQkq - 0 4` (White's knight on `e5` hangs to `Nxe5`):

`eval detail quiet`:

```text
Quiet leaf: c6e5 | Root static: +1.50 -> Quiet: -4.38 (white side)
 Contributing terms for the classical eval:
+-------------+---------------+---------------+---------------+
|    Term     |     White     |     Black     |     Total     |
|             |    MG     EG  |    MG     EG  |    MG     EG  |
+-------------+---------------+---------------+---------------+
|    Material |  41.73 100.30 |  45.45 104.89 |  -3.72  -4.59 |
|        PSQT |   0.72 -14.67 |   1.47 -12.73 |  -0.76  -1.94 |
|       Pawns |   2.58   0.24 |   1.37  -0.03 |  +1.21  +0.27 |
...
|       Total |   ----   ---- |   ----   ---- |  -4.26  -7.44 |
+-------------+---------------+---------------+---------------+
Phase: 23/24 | Scale: 256/256 (base) | Mop-up: 0.00
Motifs:
  w connectedPawn (pawns): a2 b2 c2 d2 f2 g2 h2 (+0.65 / -0.25)
  ...
  w kingZoneAttack (kingSafety): c5 e5 -> e1 (-0.48 / -0.38)
Final evaluation: -4.38 (white side)
eval cp 438
```

`eval json quiet` (formatted for readability; wire output is one line):

```json
{
  "schema": 1,
  "engine": "RatchetHCE",
  "mode": "quiet",
  "unitsPerCp": 4,
  "sideToMove": "b",
  "inCheck": false,
  "rootCp": -150,
  "rootWhiteCp": 150,
  "quiet": {
    "pv": ["c6e5"],
    "terminal": "none",
    "scoreCp": 438,
    "scoreUnits": 1755,
    "leafSideToMove": "w",
    "leafInCheck": false
  },
  "eval": {
    "whiteCp": -438,
    "sideCp": -438,
    "whiteUnits": -1755,
    "sideUnits": -1755,
    "taperedWhiteUnits": -1755,
    "phase": 23,
    "phaseMax": 24,
    "scale": 256,
    "scaleBase": 256,
    "scaleWhole": false,
    "branch": "base",
    "mopup": 0,
    "total": { "mg": -425.5, "eg": -743.5 }
  },
  "terms": { "...": "..." },
  "motifs": [ "..." ],
  "pieces": [ "..." ]
}
```
