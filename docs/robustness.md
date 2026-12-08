# CellGraft Robustness Check: Multi-Placeholder & Multi-Cell Replication

To verify that Phase 1 findings (`docs/results.md`, `OR1A1` placeholder, K562 control cell 0) are not artifacts of a single placeholder token or a single baseline cell state, we ran a deterministic 64-prompt robustness suite (`pipeline/manifest_robustness.json`) on `google/cellgemma-e4b` (`do_sample=False`, `max_new_tokens=384`, NVIDIA L4, `10.9 min`, `0.52 CU`) and scored all runs with the exact rank-weighted cosine pipeline (`scripts/eval_robustness.py`, excluding target genes and `MT-/RPL/RPS` housekeeping genes) against all 2,058 Replogle K562 Perturb-seq targets, combined with the matching `cell_idx=0` / `OR1A1` runs from `.tmp/phase1_results.json`.

---

## 1. Multi-Placeholder Blinding Invariance (`R1`: `OR1A1`, `TAS2R1`, `OR51E2` × 12 Genes)

All three null placeholders (`OR1A1`, `TAS2R1`, `OR51E2`) are single-token in CellGemma's tokenizer, unexpressed in K562 (`0.000` baseline expression), and absent from Replogle K562. Each receives the full induced STRING ego-subgraph on `cell_idx = 0` across 12 diverse benchmark genes spanning 12 pathways.

### Summary by Placeholder (`n = 12` genes)

| Condition | Mean cos vs Truth (± SD) | Median Direct Rank | Median ≤1-Hop Rank | Direct Top-10 | ≤1-Hop Top-10 | Mean cos vs Real |
|---|---:|---:|---:|---:|---:|---:|
| `OR1A1` (Phase 1) | **+0.788 ± 0.098** | **#4.5** | **#1.5** | **8 / 12** | **11 / 12** | +0.632 |
| `TAS2R1` | **+0.793 ± 0.142** | **#5.0** | **#2.0** | **8 / 12** | **9 / 12** | +0.563 |
| `OR51E2` | **+0.759 ± 0.147** | **#8.0** | **#3.0** | **7 / 12** | **8 / 12** | +0.516 |
| `real_full` (ceiling) | +0.821 ± 0.061 | #2.5 | #1.0 | 11 / 12 | 12 / 12 | 1.000 |

### Pairwise Signature Cosine Between Placeholders (`n = 12` genes)

| Placeholder Pair | Mean ± SD | Median | Range |
|---|---:|---:|---:|
| `OR1A1` vs `TAS2R1` | **0.605 ± 0.226** | 0.647 | 0.022 – 0.836 |
| `OR1A1` vs `OR51E2` | **0.607 ± 0.212** | 0.625 | 0.090 – 0.881 |
| `TAS2R1` vs `OR51E2` | **0.642 ± 0.131** | 0.618 | 0.455 – 0.833 |
| **All 36 pairs** | **0.618 ± 0.190** | — | — |

### Per-Gene Breakdown (`cos (#direct / ≤1-hop)`)

| Gene | `OR1A1` | `TAS2R1` | `OR51E2` | Mean Pairwise cos |
|---|---|---|---|---:|
| `PSMB5` | +0.809 (#6 / #1) | +0.836 (#8 / #1) | +0.813 (#7 / #1) | 0.804 |
| `HSPA5` | +0.730 (#3 / #3) | +0.651 (#102 / #102) | +0.636 (#28 / #28) | 0.583 |
| `CDK1` | +0.904 (#3 / #3) | +0.909 (#3 / #3) | +0.904 (#1 / #1) | 0.811 |
| `SF3B1` | +0.823 (#45 / #1) | +0.848 (#16 / #2) | +0.833 (#35 / #4) | 0.727 |
| `MED12` | +0.797 (#18 / #2) | +0.840 (#7 / #2) | +0.886 (#2 / #2) | 0.624 |
| `POLR2A` | +0.823 (#1 / #1) | +0.855 (#2 / #1) | +0.818 (#1 / #1) | 0.543 |
| `RPL5` | +0.867 (#23 / #7) | +0.865 (#19 / #16) | +0.826 (#37 / #13) | 0.643 |
| `KPNB1` | +0.809 (#1 / #1) | +0.844 (#1 / #1) | +0.766 (#1 / #1) | 0.610 |
| `SEC61A1` | +0.814 (#2 / #1) | +0.868 (#1 / #1) | +0.772 (#9 / #4) | 0.548 |
| `EIF2B3` | +0.860 (#1 / #1) | +0.863 (#2 / #2) | +0.850 (#1 / #1) | 0.850 |
| `GATA1` | +0.540 (#193 / #193) | +0.398 (#757 / #757) | +0.379 (#805 / #805) | 0.238 |
| `HSPA8` | +0.679 (#7 / #7) | +0.737 (#3 / #3) | +0.628 (#114 / #114) | 0.437 |

**Takeaway & honest caveats:** Zero-shot graph-driven retrieval replicates across all three unexpressed null placeholders (`+0.759` to `+0.793` mean cosine, median direct rank `#4.5–#8.0`, median ≤1-hop rank `#1.5–#3.0`, pairwise cosine `0.618 ± 0.190`). Two informative edge cases emerge:
1. On `HSPA5` (`cell_idx = 0`), `OR1A1` (`7/7` UPR, `#3`) and `OR51E2` (`7/7` UPR + `GDF15/SLC3A2`, `#28`) activate ER-lumenal UPR, whereas `TAS2R1` tips onto the competing PERK/CHOP ISR branch (`GDF15, DDIT3, DDIT4, SLC3A2, CEBPB, PPP1R15A`; `0/7` UPR, `#102`) — reinforcing that `HSPA5` sits near a bistable ISR/UPR boundary.
2. On `GATA1` (0 Replogle neighbors), `OR1A1` suppresses globins (`-HBG2, -HBG1, -HBZ`, `+0.540`), whereas `TAS2R1` (`+0.398`) and `OR51E2` (`+0.379`) revert toward K562 erythroid baseline (`+HBG2, +HBZ, +HBG1`), showing placeholder sensitivity when a target has zero screened neighbors.

---

## 2. Multi-Cell Zero-Shot Invariance (`R2`: `cell_idx = 0..4` × 6 Flagship Pathways)

Blinded `OR1A1` zero-shot predictions across 5 distinct K562 control cells (`controls_sample.json["k562"]["cells"][0..4]`) on the 6 flagship pathways (`PSMB5`, `HSPA5`, `CDK1`, `SF3B1`, `MED12`, `POLR2A`; `n = 30` runs total).

### Per-Cell Summary (`n = 6` pathways per cell)

| Cell | Mean cos vs Truth (± SD) | Median Direct Rank | Median ≤1-Hop Rank | Direct Top-10 | ≤1-Hop Top-10 | Direct Top-50 |
|---|---:|---:|---:|---:|---:|---:|
| `cell_0` | **+0.815 ± 0.056** | **#4.5** | **#1.5** | 4 / 6 | **6 / 6** | 6 / 6 |
| `cell_1` | **+0.816 ± 0.069** | **#7.5** | **#2.0** | 4 / 6 | **6 / 6** | 6 / 6 |
| `cell_2` | **+0.795 ± 0.047** | **#8.5** | **#1.0** | 4 / 6 | **6 / 6** | 5 / 6 |
| `cell_3` | **+0.800 ± 0.054** | **#5.0** | **#2.0** | 5 / 6 | **6 / 6** | 5 / 6 |
| `cell_4` | **+0.789 ± 0.047** | **#9.0** | **#2.5** | 3 / 6 | **6 / 6** | 5 / 6 |
| **Across 5 cell means** | **+0.803 ± 0.012** | — | — | — | — | — |
| **All 30 runs** | **+0.803 ± 0.052** | **#7.0** | **#2.0** | **20 / 30 (67%)** | **30 / 30 (100%)** | **27 / 30 (90%)** |

### Per-Gene Rank & Cosine Stability Across Cells `0..4`

| Gene | Mean cos ± SD | Inter-Cell Pairwise cos | Direct Ranks (`c0..c4`) | ≤1-Hop Ranks (`c0..c4`) |
|---|---:|---:|---|---|
| `PSMB5` | +0.793 ± 0.031 | 0.765 | `#6, #8, #18, #7, #27` | **`#1, #1, #1, #1, #1`** |
| `HSPA5` | +0.728 ± 0.011 | 0.536 | **`#3, #3, #5, #3, #3`** | **`#3, #3, #5, #3, #3`** |
| `CDK1` | +0.862 ± 0.031 | 0.678 | **`#3, #7, #7, #7, #7`** | **`#3, #7, #7, #7, #7`** |
| `SF3B1` | +0.789 ± 0.051 | 0.528 | `#45, #39, #67, #73, #71` | **`#1, #3, #1, #2, #1`** |
| `MED12` | +0.804 ± 0.035 | 0.439 | `#18, #20, #10, #2, #11` | **`#2, #1, #1, #2, #2`** |
| `POLR2A` | +0.840 ± 0.022 | 0.490 | **`#1, #2, #3, #1, #6`** | **`#1, #1, #1, #1, #6`** |

Overall inter-cell pairwise signature cosine across all 60 cell pairs is **`0.573 ± 0.130`**, while pathway retrieval accuracy is virtually cell-invariant (`+0.803 ± 0.012` across cell means; **`30 / 30 = 100%`** within ≤1-hop Top-10 / 2,058).

---

## 3. Multi-Cell `HSPA5` Competing-Attractor Replication (`R3`: `cell_idx = 0..4`)

Counts of canonical PERK/CHOP ISR genes (`DDIT3, DDIT4, TRIB3, ATF5`; max 4) vs IRE1/ATF6 ER-lumenal UPR genes (`PDIA4, SDF2L1, HSP90B1, CRELD2, PDIA6, HERPUD1, MANF`; max 7) in top-20 predicted UP genes (non-HK), alongside `HSPA5` direct rank / 2,058.

| Cell | `ctrl_empty` (0 edges) | `k = 15` (top-15 nbrs) | `drop_upr_sensors` (`k = 17`, no `EIF2AK3/ATF6/ERN1`) | `k = 20` (full ego-graph) |
|---|---|---|---|---|
| `cell_0` | ISR `0/4`, UPR `0/7` (#481) | **ISR `4/4`**, UPR `0/7` (#125) | ISR `1/4`, **UPR `7/7`** (**#3**) | ISR `1/4`, **UPR `7/7`** (**#3**) |
| `cell_1` | ISR `0/4`, UPR `0/7` (#593) | **ISR `4/4`**, UPR `1/7` (#92) | ISR `1/4`, **UPR `7/7`** (**#3**) | ISR `1/4`, **UPR `7/7`** (**#3**) |
| `cell_2` | ISR `0/4`, UPR `0/7` (#559) | ISR `1/4`, UPR `7/7` (#3) | ISR `1/4`, **UPR `7/7`** (**#5**) | ISR `1/4`, **UPR `6/7`** (**#5**) |
| `cell_3` | ISR `0/4`, UPR `0/7` (#267) | ISR `1/4`, UPR `7/7` (#3) | ISR `1/4`, **UPR `7/7`** (**#3**) | ISR `1/4`, **UPR `7/7`** (**#3**) |
| `cell_4` | ISR `0/4`, UPR `0/7` (#341) | ISR `1/4`, UPR `6/7` (#4) | ISR `1/4`, **UPR `7/7`** (**#3**) | ISR `2/4`, **UPR `7/7`** (**#3**) |

**Takeaway:**
- **Universal null & UPR endpoints (`5 / 5` cells):** `ctrl_empty__OR1A1` never fires either branch (`0/4` ISR, `0/7` UPR in `5/5` cells); `drop_upr_sensors` deterministically unlocks **`7/7` ER-lumenal UPR in `5/5` cells** (`HSPA5` rank `#3–#5`); and full `k = 20` hits **`6–7/7` ER-lumenal UPR in `5/5` cells** (`HSPA5` rank `#3–#5`).
- **Cell-state-modulated bifurcation at `k = 15`:** In `2 / 5` cells (`cell_0` and `cell_1`), `k = 15` locks cleanly into the competing **PERK/CHOP ISR attractor (`4/4` ISR, `0–1/7` UPR, rank `#125` and `#92`)**, and deleting the 3 UPR sensor edges (`drop_upr_sensors`) or adding the 5 ERAD/folding clique partners (`k = 20`) snaps both cells straight to **`7/7` ER-lumenal UPR (rank `#3`)**. In `3 / 5` cells (`cell_2, cell_3, cell_4`), basal cell state already tips `k = 15` onto the ER-lumenal UPR side (`6–7/7` UPR, rank `#3–#4`). Together with `TAS2R1` on `cell_0`, this shows that the `HSPA5` graph lies near a genuine **ISR ↔ UPR saddle boundary** jointly modulated by basal cell state and local STRING edge composition.

---

## 4. Multi-Cell Causal Swap Replication (`R4`: `Name = CDK1 + KG = HSPA5`, `cell_idx = 0..4`)

| Cell | `cos(HSPA5)` | `cos(CDK1)` | `Δcos` | `HSPA5` Rank | `CDK1` Rank | Follows Graph? | Top-9 `donor_kg_only` | Top-9 Predicted UP Genes |
|---|---:|---:|---:|---:|---:|:---:|---:|---|
| `cell_0` | **+0.749** | +0.044 | +0.705 | **#3** | #1199 | Yes | **9 / 9** | `SDF2L1, HSP90B1, PDIA4, CRELD2, HERPUD1, MANF, PDIA6, NUCB2, DDIT3` |
| `cell_1` | **+0.757** | +0.145 | +0.613 | **#3** | #750 | Yes | **9 / 9** | `SDF2L1, HSP90B1, PDIA4, HERPUD1, MANF, CRELD2, SSR3, NUCB2, DDIT3` |
| `cell_2` | **+0.736** | +0.501 | +0.235 | **#4** | #132 | Yes | **8 / 9** | `SDF2L1, HSP90B1, PDIA4, CRELD2, HERPUD1, NUCB2, DERL3, SSR3, DDIT3` |
| `cell_3` | **+0.749** | +0.242 | +0.507 | **#3** | #777 | Yes | **8 / 9** | `SDF2L1, HSP90B1, PDIA4, CRELD2, DDIT3, MANF, HERPUD1, HSPA5, NUCB2` |
| `cell_4` | **+0.731** | +0.067 | +0.664 | **#3** | #1122 | Yes | **9 / 9** | `SDF2L1, HSP90B1, PDIA4, MANF, CRELD2, HERPUD1, NUCB2, DDIT3, DNAJC3` |
| **Mean (± SD)** | **+0.745 ± 0.011** | **+0.200 ± 0.185** | **+0.545** | **#3 (med)** | **#777 (med)** | **5 / 5 (100%)** | **8.6 / 9 (95.6%)** | `0 / 45` `CDK1` name-only genes |

Across all 5 cells, **`5 / 5 (100%)`** causal swaps override the `CDK1` token identity and track the grafted `HSPA5` STRING ego-graph (`HSPA5` direct rank `#3–#4 / 2,058`; `Δcos = +0.235` to `+0.705`). Of the 45 top-9 predicted UP slots across all 5 cells, **`43 / 45 (95.6%)`** are strict `donor_kg_only` ER-stress genes (Replogle `HSPA5` top-30 `TRUE_UP`, absent from `CDK1` top-30), while the remaining 2 slots are canonical ER-stress gene `DERL3` (`cell_2`) and `HSPA5` itself (`cell_3`, excluded from its own ground-truth top-30).
