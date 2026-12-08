# CellGraft Results

Every number below is computed directly from the shipped Relate directory store (`data/cellgraft.relate`, 6.0 MB, 20,413 `Gene` nodes, 2,058 Replogle K562 `GroundTruth` nodes, 292 CellGemma `Run` nodes, 433,373 relationships) using deterministic greedy decoding (`google/cellgemma-e4b`, K562 control cell 0). Target genes are always excluded from their own cosine retrieval vectors.

---

## 1. Benchmark Summary (`cellgraft ask benchmark_summary`)

| Group | Runs | Mean cos vs Truth | Direct Top-10 / 2,058 | ≤1-Hop Top-10 / 2,058 | Mean cos vs Null | Mean KG Specificity |
|---|---:|---:|---:|---:|---:|---:|
| `real_full` (real name + STRING KG) | 59 | **+0.785** | **48 / 59 (81%)** | **51 / 59 (86%)** | 0.178 | 0.818 |
| `or1a1_zero_shot` (`OR1A1` + STRING KG) | 59 | **+0.773** | **35 / 59 (59%)** | **45 / 59 (76%)** | 0.303 | 0.697 |
| `causal_swap` (Name A + Donor KG B, scored vs B) | 30 | **+0.822** | **22 / 30 (73%)** | **30 / 30 (100%)** | 0.220 | 0.772 |
| `name_only` (real name, 0 STRING edges) | 10 | **+0.527** | 2 / 10 (20%) | 2 / 10 (20%) | 0.281 | 0.719 |
| `density_curve` (`OR1A1`, `k = 1..18`) | 42 | +0.769 | 15 / 42 | 27 / 42 | 0.395 | 0.605 |
| `hspa5_surgery` (branch dissection) | 8 | +0.693 | 2 / 8 | 2 / 8 | 0.085 | 0.907 |
| `real_edge_ablation` (`PSMB5`, `HSPA5`) | 6 | +0.691 | 3 / 6 | 3 / 6 | 0.233 | 0.755 |
| `unscreened_real` (absent from Replogle K562) | 64 | — | — | — | 0.337 | 0.657 |
| `unscreened_blind` (`OR1A1` on unscreened) | 8 | — | — | — | 0.557 | 0.443 |
| `control_empty` (`OR1A1`, `TAS2R1`, `OR51E2`) | 3 | — | — | — | 0.525 | 0.475 |
| `control_random` (`OR1A1` + 20 random edges) | 3 | — | — | — | 0.474 | 0.526 |

**Key statistical comparisons:**
- **Zero-shot `OR1A1` (`n = 59`)**: Direct Top-50 = **47 / 59 (80%)**, median direct rank **#6 / 2,058** (real ceiling: **#2**); median ≤1-hop rank **#2 / 2,058**.
- **Paired `OR1A1` vs `name_only` (`n = 10`)**: Mean cosine **+0.796** (median rank **#4**) vs **+0.527** (median rank **#296**); one-sided paired Wilcoxon signed-rank **`p = 0.0068`**.

---

## 2. Sparse-Neighborhood Advantage Over STRING 1-Hop Averaging (`cellgraft ask sparse_neighbor_wins`)

Across all **17 benchmark genes with ≤4 Replogle-screened STRING neighbors**:
- **Blinded `OR1A1` CellGemma:** mean cosine **`+0.701`**
- **STRING 1-hop neighbor average (on identical predicted genes):** mean cosine **`+0.525`**
- **Advantage:** **`+0.177`** (**12 / 17 wins**, one-sided paired Wilcoxon **`p = 0.0153`**)

Notable sparse-neighbor wins:
- `ATF5` (1 Replogle neighbor): `OR1A1 = +0.875` (**rank #2 / 2,058**) vs STRING-1hop `+0.522` (`+0.353`)
- `HSPA5` (4 Replogle neighbors): `OR1A1 = +0.730` (**rank #3 / 2,058**, `spec = 1.00`) vs STRING-1hop `+0.517` (`+0.213`)
- `HSPA8` (2 Replogle neighbors): `OR1A1 = +0.679` (**rank #7 / 2,058**) vs STRING-1hop `+0.556` (`+0.123`)
- `GATA1` (0 Replogle neighbors): `OR1A1 = +0.540` (`spec = 0.87`, downregulates `HBG2, HBG1, HBZ`) vs STRING-1hop `0.000`
- `SLC39A9` (2 Replogle neighbors): `OR1A1 = +0.697` vs STRING-1hop `+0.129` (`+0.568`)

On densely screened homogeneous complexes (e.g., 17–19 Replogle neighbors in proteasome or ribosome), simple STRING 1-hop neighbor averaging is equally strong or stronger (`mean delta = +0.004` across all 59 genes).

---

## 3. Full 6×5 Causal KG Swap Matrix (`cellgraft ask swap_scoreboard`)

Pitting 6 orthogonal gene names (`PSMB5`, `HSPA5`, `CDK1`, `SF3B1`, `MED12`, `POLR2A`) against every other gene's STRING ego-subgraph (**30 directed swaps**):

- **`30 / 30` (100%)** had higher cosine similarity to the **donor KG** than to the kept gene name.
- **`29 / 30` (96.7%)** cleared the strict `cos(Donor KG) > cos(Name) + 0.05` margin (the sole tie was `POLR2A -> SF3B1`: `+0.808` vs `+0.780`, top-1 match `SF3B5`, a spliceosome subunit).
- **`30 / 30` (100%)** retrieved the donor pathway within **≤1-hop Top-10 / 2,058** (`22 / 30` Direct Top-10).
- Mean `cos(Donor KG) = +0.822` (median rank **#4 / 2,058**) vs mean `cos(Name) = +0.507` (median rank **#248 / 2,058**); paired Wilcoxon **`p = 9.31 × 10⁻¹⁰`**.
- Example (`cellgraft ask swap_gene_flip name_gene=CDK1 kg_gene=HSPA5`): Top 9 predicted UP genes (`SDF2L1, HSP90B1, PDIA4, CRELD2, HERPUD1, MANF, PDIA6, NUCB2, DDIT3`) are **9 / 9 `donor_kg_only`** and match Replogle K562's true top-8 `HSPA5` Z-scores (ranks 1–8).

---

## 4. Ego-Graph Density Curves & the `HSPA5` Competing-Attractor Switch

### Six Flagship Density Curves (`OR1A1` + top `k` STRING neighbors)
| Gene | `k=1` | `k=3` | `k=5` | `k=8` | `k=12` | `k=15` | `k=18` | `k=20` |
|---|---|---|---|---|---|---|---|---|
| `HSPA5` | #570 (-0.04) | #235 (0.11) | #66 (0.24) | #102 (0.24) | #131 (0.32) | #125 (0.28) | #95 (0.51) | **#3 (0.82)** |
| `POLR2A` | #41 (0.07) | #83 (0.09) | #42 (0.11) | **#1 (0.43)** | **#1 (0.36)** | **#1 (0.50)** | **#1 (0.54)** | **#1 (0.51)** |
| `PSMB5` | #660 (0.12) | #33 (0.61) | #31 (0.48) | **#5 (0.72)** | **#5 (0.74)** | #7 (0.73) | #7 (0.72) | #6 (0.72) |
| `MED12` | #131 (0.32) | #66 (0.39) | #116 (0.37) | #105 (0.34) | #30 (0.45) | #39 (0.44) | **#17 (0.55)** | #18 (0.60) |
| `SF3B1` | #513 (0.13) | #18 (0.55) | #39 (0.62) | #61 (0.57) | #49 (0.65) | #34 (0.65) | #50 (0.66) | #45 (0.69) |
| `CDK1` | #3 (0.70) | #3 (0.73) | #3 (0.72) | #3 (0.74) | #2 (0.74) | #3 (0.72) | #2 (0.74) | #3 (0.73) |

*(Format: `#direct_rank (cos_vs_real)`.)* Both `HSPA5` (`k=18 → 20`) and `POLR2A` (`k=5 → 8`, jumping `#42 → #1`) exhibit sharp topological thresholds.

### `HSPA5` Competing-Attractor Dissection (`cellgraft ask hspa5_branch_switch`)
- `k = 1..3` (1–5 edges): Baseline (`0/4` PERK/CHOP ISR, `0/7` ER-lumenal UPR).
- `k = 5..18` (11–83 edges, once `ATF6` and `ERN1` join `EIF2AK3`): Locked in **PERK/CHOP ISR (`4/4`: `DDIT3, DDIT4, TRIB3, ATF5`; `0–1/7` UPR)** — including all five single leave-one-in tests (`top15 + PDIA4 / DNAJC1 / DNAJB9 / HSPA8 / DERL1`).
- **`surgery__HSPA5__drop_upr_sensors`** (remove `EIF2AK3, ATF6, ERN1`; `k = 17`, 76 edges) and **`surgery__HSPA5__drop_top5`** (`k = 15`, 52 edges): Deleting the 3 UPR sensor edges immediately unlocks **`7/7` ER-lumenal UPR (`SDF2L1, HSP90B1, PDIA4, CRELD2, HERPUD1, PDIA6, MANF`)**!
- Full **`k = 20`** (93 edges): All 5 ERAD/folding clique partners together outvote the 3 sensor edges and snap into **`7/7` ER-lumenal UPR** (rank **#3 / 2,058**).

### Real-Name Progressive Edge Ablation (`cellgraft ask real_edge_ablation`)
- `PSMB5`: Full (`#5`, `vsFull=1.000`) → drop top 50% (`#5`, `0.851`) → drop top 75% (`#4`, `0.800`) → **olfactory KG on real name (`#118`, `0.317`, `HSPA1A/UBC` erased)** → empty (`#1001`, `0.062`).
- `HSPA5`: Full (`#3`, `vsFull=1.000`) → drop top 50% (`#3`, `0.863`, `7/7` UPR) → drop top 75% (`#98`, `0.538`, flips to `4/4` ISR!) → **olfactory KG on real name (`#629`, `-0.149`)** → empty (`#1614`, `0.011`).

---

## 5. Unscreened Human Genes & Honest Limits

- **Unscreened human genes (`n = 64` absent from Replogle K562):** **`37 / 64`** clear `KG Specificity ≥ 0.55`. Immunoproteasome subunits `PSMB8`, `PSMB9`, `PSMB10` all map to proteasome `PSMA4` (`cos = +0.876..+0.889`, `spec = 0.79–0.81`); ER-stress/ERAD genes (`PDIA4`, `DDIT3`, `DERL1`, `HERPUD1`, `CANX`, `XBP1`, `ATF6`, `ERN1`) hit `0.85–1.00` specificity.
- **Unscreened graph-only vs real-name agreement (`n = 8`):** **4 / 8** (`ERN1` 11/20, `LMO2` 11/20, `PSMB8` 10/20, `CDK4` 10/20) share ≥50% of their top-20 UP genes when blinded to `OR1A1`, while `EIF2AK3`, `PDIA4`, `TAL1`, and `USP14` diverge (`0–1/20`), showing that gene-name priors still matter for unscreened targets.
- **Null-prior fallback (`cellgraft ask null_prior_failures`):** **16 / 59** zero-shot benchmark runs have `cos_vs_null ≥ 0.45` (some genuinely overlap K562 erythroid arrest such as `CDK1`, `GINS1`, `ORC1`, while weak/isolated signaling and retromer genes such as `GAB2`, `VPS29`, `DLD`, `ATP1A1`, `EIF5A` collapse to baseline).
- **Single-cell & K562 scope:** All 292 runs evaluate K562 control cell 0 under greedy decoding; Stage 1 ranked `+GENE/-GENE` tokens are scored directly rather than Stage 2 `ExpressionDecoder` raw deltas.
