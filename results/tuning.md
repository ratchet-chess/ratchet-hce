# Tuning

Shipped eval fits and shipped SPSA checkpoints for RatchetHCE, recorded manually when each change is admitted to `main`. Auto-writing this file through `tools/results.ts tuning` is retired.

## Linear and table eval fits (`tools/psqt/`)

Sparse linear table fits (`psq-tables.ts`, `kp-tables.ts`) and joint classical eval refits (`params.ts`) trained with pinned `K` (`tools/texel/maps/ratchet.json`) and exact `eval.ts` phase/scaling multipliers. Offline validation loss ranks candidates; admission is proved by two-stage `[0, 5]` nElo Wald SPRT (`6+0.06` HASH 16 then `24+0.24` HASH 32) and the conversion suite.

| fit | entries | K | data & protocol | stage 2 SPRT (`24+0.24` H32) | SPEED | commit | date |
|---|---:|---:|---|---|---:|---|---|
| `kb32-10` mirrored PSQTs | 39,040 active (41,088) | 1.022 | 43.1M own self-play + 10% `da2-cw5`; 50/50 WDL/score; `l2 0.01`; hierarchical base | H1: nElo +87.2 ± 21.3, Elo +52.3 ± 13.0 (1,024g) | 0.972 | `af5867f` | 2026-12-06 |
| `pawnpair-kmir` | 6,864 | 1.022 | 168.4M Gen-3 + 4% Gen-3 endgame + `da2-cw5`; 50/50 WDL/score; per-source `scoreK`; `kpTable` | H1: nElo +45.9 ± 16.0, Elo +24.5 ± 8.6 (1,816g) | 0.976 | `a9f8a09` | 2026-12-10 |
| `kb32-oppq` + joint `pawnpair-kmir` | 80,848 (73,728 PSQ + 256 king + 6,864 PP) | 1.022 | calibrated Gen-3 + endgame + `da2-cw5` blend; 2-state enemy queen; joint `kp-tables.ts` refit | H1: nElo +33.1 ± 12.5, Elo +18.5 ± 7.0 (2,984g) | 0.997 | `2abae54` | 2026-12-11 |
| `J3` joint classical refit | 81,527 (679 `params.ts` + 80,848 tables) | 1.022 | calibrated Gen-3 + endgame + `da2-cw5` blend; `terms-fit.ts --joint-tables`; `l2 0.02`, `terms-l2 0.002`; `MAT`/`TEMPO`/`SCALE`/`COMPLEXITY`/`SAFETY` held | H1: nElo +4.4 ± 3.6, Elo +2.2 ± 1.8 (36,640g) | 0.999 | `6d7f3af` | 2026-12-11 |
| `PP_REL v2 (pzm-p1)` + joint refit | 89,667 (3,264 `PP_REL` v2 + 85,712 tables + 691 `params.ts`) | 1.022 | Gen-3 + 4% endgame + `da2-cw5`; `terms-fit.ts --joint-tables --joint-pprel --pprel-zero-mean`; parity-clean `BB` zero-mean; `l2 0.02`, `pairMul=1`, `ppRelMul=1`, `terms-l2 0.002`, `phase-score-k`, live `complexity` | 4-arm LTC `ROBIN` (`24+0.24` H32, 1,800g): fit +19.3 ± 14.3 Elo (900g), direct +27.9 ± 19.7 Elo (300g), `b150` 1.74 vs 2.18 (accepted without extra SPRT) | 0.955 | `0aeb899` | 2026-12-25 |
| `passers-rqf` (`L3_PASSERS` + `ROOK_QUEEN_FILE`) + joint refit | 89,675 (3,264 `PP_REL` v2 + 85,712 tables + 699 `params.ts`) | 1.022 | Gen-3 + 4% endgame + `da2-cw5`; rank-weighted promo-king distance, file-specific king-ahead, ahead-enemy, behind-major X-ray, `ROOK_QUEEN_FILE`; `l2 0.02`, `pairMul=1`, `ppRelMul=1`, `terms-l2 0.002`, `phase-score-k`, live `complexity` | 3-arm LTC `ROBIN` (`24+0.24` H32, 900g): fit +8.9 ± 17.0 Elo (600g), `b150` 2.09 vs 2.13, `End<=12` `b150` 2.80 vs 3.63 (accepted without extra SPRT) | 0.997 | `fd6f9d8` | 2026-12-25 |
| `shst9-mg` (`KP_SHIELD9_MG` + `KP_STORM9_MG`) + joint refit | 91,723 (2,048 `shst9-mg` + 3,264 `PP_REL` v2 + 85,712 tables + 699 `params.ts`) | 1.022 | Gen-3 + 4% endgame + `da2-cw5`; `kpTable`-cached 3x3 king-wing-mirrored shield and storm MG masks (`2x512` each); `--warm-start --prior-l2 --shst9-mg-only --shst9-zero-empty --shst9-grad-l2 0.0001`; `l2 0.02`, `shSt9Mul=4`, `terms-l2 0.002`, `phase-score-k`, live `complexity` | 4-arm LTC `ROBIN` (`24+0.24` H32, 1,200g): fit +19.6 ± 18.6 Elo (600g), direct +31.4 ± 28.0 Elo (200g), `b150` 1.62 vs 2.02, `b250` 0.32 vs 0.70, `CELLS=trivial` 310/310 (accepted without extra SPRT) | 0.999 | `d003f3f` | 2026-12-25 |

## SPSA checkpoints (`tools/spsa.ts`)

Shipped full-set real-clock (`MODE=scaled`) SPSA checkpoints for search constants, `TEMPO_*`, and `SAFETY_*_MG` scalars, proved by node-clock SPRT against `main` and the conversion suite.

| checkpoint | modes | games | tune clock & schedule | proof SPRT | SPEED | commit | date |
|---|---:|---:|---|---|---:|---|---|
| Checkpoint Tune 1 | 68 | 100,000 | `14.4+0.144` scaled HASH 32 (`noob_4moves.epd`) | `24+0.24` H32: H1, nElo +15.8 ± 11.4, Elo +8.8 ± 6.3 (3,568g) | 1.025 | `a0c4848` | 2026-11-30 |
| Checkpoint Tune 2 | 81 (12 basis groups) | 81,920 (60k STC + 21.9k LTC) | two-clock EB (`Fam+HT`): `8+0.08` H16 + `40+0.4` H64 scaled (`noob_4moves.epd`, `gamma 0.05`) | `60+0.6` H128: H1, nElo +46.2 ± 14.2, Elo +21.4 ± 6.6 (2,288g) | 0.998 | `35bc36f` | 2026-12-08 |
| Checkpoint Tune 3 | 84 (12 basis groups) | 81,920 (60k STC + 21.9k LTC) | two-clock EB (`grouped_mix`/`damp_pv`, WH flips) + `rho=0.35` post-tune EB: `8+0.08` H16 + `40+0.4` H64 scaled (`noob_4moves.epd`, `gamma 0.05`) | `60+0.6` H128: H1, nElo +22.8 ± 11.3, Elo +9.3 ± 4.6 (3,616g) | 0.999 | `46d66c0` | 2026-12-15 |

## Legacy Texel fits (`tools/texel/main.ts`)

Historical runs written by the retired `tools/results.ts tuning` flow on the pre-king-bucket flat-PSQT eval, preserved for source citations in `engines/ratchet/params.ts`.

- **train** and **valid** are the mean squared error of σ(K·score) against the game results, on the
  training positions and on the held-out validation positions (a hash split of the dataset).
- **before** is the subject at its defaults. **after** is the subject at the rounded tuned values,
  scored by the subject itself. **valid after (linear)** is what the trace predicted for the same
  values; its distance from **valid after** is how far the subject's eval is from linear in its
  elements.
- **tuned** counts the elements the run moved freely; **changed**, those that ended off their default.
- **protocol** names the dataset, the optimizer and its settings, and the trace.

| subject | K | train before | train after | valid before | valid after | valid after (linear) | tuned | changed | protocol | commit | date |
|---|---|---|---|---|---|---|---|---|---|---|---|
| ratchet | 1.022 | 0.10116 | 0.10067 | 0.10143 | 0.10096 | 0.10096 | 1425 | 1415 | da2-uho102k-cw5-20261121; K held; hold TEMPO_,SAFETY_; adam α 0.5 cosine, at most 1200 epochs, patience 1200; trace Δ ×4, tol 2 cp; touched ≥ 100 | b66d745 | 2026-11-22 |
| ratchet | 1.436 | 0.06477 | 0.05911 | 0.06503 | 0.05958 | 0.05963 | 860 | 857 | zurichess-own-20261103; adam α 0.1, at most 2000 epochs, patience 100; trace Δ ×4, tol 2 cp; touched ≥ 100 | 7422bf2 | 2026-11-04 |
| ratchet | 1.151 | 0.05322 | 0.05307 | 0.05366 | 0.05356 | 0.05358 | 1513 | 1498 | zurichess-own-20261103; adam α 0.1, at most 3000 epochs, patience 100; trace Δ ×4, tol 2 cp; touched ≥ 100 | 446d004 | 2026-11-04 |
| ratchet | 1.166 | 0.06011 | 0.05322 | 0.06047 | 0.05366 | 0.05376 | 1514 | 1508 | zurichess-own-20261103; adam α 0.1, at most 6000 epochs, patience 100; trace Δ ×4, tol 2 cp; touched ≥ 100 | 446d004 | 2026-11-04 |
| ratchet | 1.151 | 0.05366 | 0.05362 | 0.05425 | 0.05421 | 0.05423 | 1477 | 1440 | zurichess-own-20261103; K held; adam α 0.1, at most 3000 epochs, patience 100; trace Δ ×4, tol 2 cp; touched ≥ 100 | ba69c5b | 2026-11-05 |
| ratchet | 1.151 | 0.05410 | 0.05366 | 0.05471 | 0.05425 | 0.05390 | 1478 | 1439 | zurichess-own-20261103; K held; adam α 0.1, at most 6000 epochs, patience 100; trace Δ ×4, tol 2 cp; touched ≥ 100 | 40f5711 | 2026-11-05 |
| ratchet | 1.151 | 0.05412 | 0.05358 | 0.05466 | 0.05416 |  | 10 | 10 | zurichess-own-20261103; K held; local over the adapter, at most 30 passes, steps grow to ×16 | f906c7e | 2026-11-12 |
| ratchet | 1.506 | 0.06631 | 0.06011 | 0.06662 | 0.06066 | 0.06067 | 748 | 746 | zurichess-quiet.resolved; adam α 0.1, at most 2000 epochs, patience 100; trace Δ ×4, tol 2 cp; touched ≥ 100 | 9e38450 | 2026-11-03 |
