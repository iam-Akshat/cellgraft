// CellGraft interactive browser app — 100% live Cypher 25 over Relate 1.5.0 WebAssembly.

const worker = new Worker("worker.js", { type: "module" });
let reqId = 0;
const inflight = new Map();
let namedQueries = [];
let queriesByName = {};

const ISR_SET = new Set(["DDIT3", "DDIT4", "TRIB3", "ATF5"]);
const UPR_SET = new Set(["PDIA4", "SDF2L1", "HSP90B1", "CRELD2", "PDIA6", "HERPUD1", "MANF"]);

const PATHWAY_PLAIN = {
  Proteasome: "Protein Shredder (Proteasome)",
  ER_Stress_UPR: "Protein-Folding Emergency (ER/UPR)",
  ER_Stress: "Protein-Folding Emergency (ER/UPR)",
  CellCycle: "Cell-Division Engine",
  Spliceosome: "RNA Editor (Spliceosome)",
  Splicing: "RNA Editor (Spliceosome)",
  Ribosome: "Protein Factory (Ribosome)",
  Mediator: "Gene-Switch Hub (Mediator)",
  RNA_Pol_II: "DNA-to-RNA Copier (Pol II)",
  PolII: "DNA-to-RNA Copier (Pol II)",
  RNA_Pol_I_rRNA: "Ribosome RNA Copier (Pol I)",
  NuclearTransport: "Nuclear Gatekeeper",
  ER_Translocon: "Protein Delivery Channel",
  ER_Transloc: "Protein Delivery Channel",
  ISR_tRNA: "Translation Stress Sensor",
  ISR_Stress: "Translation Stress Sensor",
  TranslationInit: "Protein Assembly Starter",
  Translation: "Protein Assembly Starter",
  Erythroid_TF: "Red Blood Cell Master Switch",
  ErythroidTF: "Red Blood Cell Master Switch",
  Chromatin_Cohesin: "DNA Loop Organizer (Cohesin)",
  RNA_Exosome: "RNA Recycling Complex",
  Chaperonin_CCT: "Protein Folding Barrel (CCT)",
  Cytosolic_Chaperone: "Heat-Shock Chaperone",
  Leukemia_Signaling: "Leukemia Growth Signal",
  DNA_Damage: "DNA Repair / Tumor Suppressor",
};

const GENE_PLAIN = {
  PSMB5: "Protein Shredder",
  HSPA5: "Protein-Folding Emergency",
  CDK1: "Cell-Division Switch",
  SF3B1: "RNA Spliceosome",
  MED12: "Gene-Switch Hub",
  POLR2A: "DNA-to-RNA Copier",
  GATA1: "Red Blood Cell Master Switch",
  RPL5: "Protein Factory (Ribosome)",
  OR1A1: "Silent Nose Receptor (0% active)",
};

const GROUP_PLAIN = {
  real_full: ["Real Gene Name + Partner Network", "Upper bound (full info)", "real"],
  or1a1_zero_shot: ["Silent Nose Gene (OR1A1) + Partner Network", "100% blind to gene identity", "blind"],
  causal_swap: ["Graph Transplant (Name A + Network B)", "Scored against donor network B", "swap"],
  name_only: ["Gene Name ONLY (Network Removed)", "Memorization ablation", "ablate"],
  control_empty: ["Empty Nose Gene (0 Partners)", "Baseline blood-cell null prior", "null"],
  control_random: ["Nose Gene + 20 Random Partners", "Random-network control", "null"],
};

function plainPathway(pw) {
  return PATHWAY_PLAIN[pw] || pw || "—";
}
function plainGene(g) {
  return GENE_PLAIN[g] || g;
}

function query(cypher, params = {}) {
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    inflight.set(id, { resolve, reject });
    worker.postMessage({ type: "query", id, cypher, params });
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}

function fmtCell(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toFixed(3);
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (Array.isArray(v)) return v.join(", ");
  return String(v);
}

function renderTable(el, columns, rows, opts = {}) {
  if (!rows.length) {
    el.innerHTML = `<div style="padding:12px;color:var(--ink-muted);font-size:13px;">(no rows)</div>`;
    return;
  }
  const thead = `<thead><tr>${columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr></thead>`;
  const tbody = rows
    .map((r, idx) => {
      const cls = opts.onRowClick ? ' class="clickable"' : "";
      const tds = columns
        .map((c) => {
          const val = r[c];
          const isNum = typeof val === "number";
          if (opts.renderCell) {
            const custom = opts.renderCell(c, val, r);
            if (custom !== undefined) return `<td${isNum ? ' class="num"' : ""}>${custom}</td>`;
          }
          return `<td${isNum ? ' class="num"' : ""}>${escapeHtml(fmtCell(val))}</td>`;
        })
        .join("");
      return `<tr${cls} data-row-idx="${idx}">${tds}</tr>`;
    })
    .join("");
  el.innerHTML = `<table>${thead}<tbody>${tbody}</tbody></table>`;
  if (opts.onRowClick) {
    el.querySelectorAll("tbody tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        el.querySelectorAll("tbody tr").forEach((x) => x.classList.remove("selected-row"));
        tr.classList.add("selected-row");
        opts.onRowClick(rows[Number(tr.dataset.rowIdx)]);
      });
    });
  }
}

// Navigation tabs
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const view = btn.dataset.view;
    document.getElementById("view-story").classList.toggle("hidden", view !== "story");
    document.getElementById("view-explore").classList.toggle("hidden", view !== "explore");
  });
});

// Show/hide Cypher toggles
document.querySelectorAll("[data-toggle-cypher]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const pre = document.getElementById(btn.dataset.toggleCypher);
    pre.classList.toggle("open");
    btn.textContent = pre.classList.contains("open") ? "Hide Cypher" : "Show Cypher";
  });
});

async function loadStory(meta) {
  const qRes = await fetch("data/queries.json");
  namedQueries = await qRes.json();
  queriesByName = Object.fromEntries(namedQueries.map((q) => [q.name, q]));

  // Chapter 1: Summary + Visual Proof Bars
  const sumRes = await query(queriesByName.benchmark_summary.cypher);
  document.getElementById("ms-summary").textContent = `WASM: ${sumRes.ms} ms`;
  document.getElementById("cypher-summary").textContent = queriesByName.benchmark_summary.cypher;

  const byGrp = Object.fromEntries(sumRes.rows.map((r) => [r.group, r]));
  const zs = byGrp.or1a1_zero_shot || {};
  const sw = byGrp.causal_swap || {};
  const real = byGrp.real_full || {};
  const nm = byGrp.name_only || {};

  const kpis = [
    { val: meta.n_runs, lbl: "Virtual-cell surgeries in Relate" },
    { val: zs.mean_cos != null ? `+${zs.mean_cos.toFixed(3)}` : "—", lbl: `Blinded nose-gene score (n=${zs.runs || 0})` },
    { val: zs.runs ? `${zs.hop1_top10} / ${zs.runs}` : "—", lbl: "Blinded Top-10 / 2,058 wet-lab screens" },
    { val: nm.mean_cos != null ? `+${nm.mean_cos.toFixed(3)}` : "—", lbl: "Name-only score (network removed)" },
    { val: sw.runs || "—", lbl: "Directed pathway graph transplants" },
  ];
  document.getElementById("kpi-strip").innerHTML = kpis
    .map((k) => `<div class="kpi"><div class="val">${k.val}</div><div class="lbl">${k.lbl}</div></div>`)
    .join("");

  const barOrder = ["real_full", "or1a1_zero_shot", "causal_swap", "name_only", "control_random", "control_empty"];
  const barsEl = document.getElementById("bars-summary");
  barsEl.innerHTML = barOrder
    .filter((g) => byGrp[g] && byGrp[g].mean_cos != null)
    .map((g) => {
      const row = byGrp[g];
      const [title, sub, cls] = GROUP_PLAIN[g] || [g, "", "null"];
      const pct = Math.max(4, Math.min(100, Math.round(row.mean_cos * 100)));
      return (
        `<div class="bar-item">` +
        `<div class="bar-label"><strong>${title}</strong><span>${sub} (n=${row.runs})</span></div>` +
        `<div class="bar-track"><div class="bar-fill ${cls}" style="width:${pct}%"></div></div>` +
        `<div class="bar-val">cos +${row.mean_cos.toFixed(3)}</div>` +
        `</div>`
      );
    })
    .join("");
  renderTable(document.getElementById("tbl-summary"), sumRes.columns, sumRes.rows);

  // Chapter 2: Zero-shot vs STRING-1hop
  const pwRows = await query("MATCH (z:Run {group:'or1a1_zero_shot'}) RETURN DISTINCT z.pathway AS p ORDER BY p");
  const pwSel = document.getElementById("zs-pathway");
  pwRows.rows.forEach((r) => {
    if (r.p) {
      const o = document.createElement("option");
      o.value = r.p;
      o.textContent = `${plainPathway(r.p)} (${r.p})`;
      pwSel.appendChild(o);
    }
  });
  const refreshZS = async () => {
    const mode = document.getElementById("zs-filter").value;
    const pw = pwSel.value;
    let res;
    if (mode === "sparse") {
      const q = queriesByName.sparse_neighbor_wins;
      document.getElementById("cypher-zeroshot").textContent = q.cypher;
      res = await query(q.cypher, { max_nbr: 4 });
    } else {
      const q = queriesByName.zero_shot_scoreboard;
      document.getElementById("cypher-zeroshot").textContent = q.cypher;
      res = await query(q.cypher, { pathway: pw, limit: 60 });
    }
    document.getElementById("ms-zeroshot").textContent = `WASM: ${res.ms} ms`;
    renderTable(document.getElementById("tbl-zeroshot"), res.columns, res.rows, {
      renderCell: (col, val) => {
        if (col === "pathway") return `${escapeHtml(plainPathway(val))}`;
        if ((col === "vs_str1h" || col === "delta_vs_str1h") && typeof val === "number") {
          const cls = val > 0.05 ? "good" : val < -0.05 ? "warn" : "muted";
          return `<span class="badge ${cls}">${val >= 0 ? "+" : ""}${val.toFixed(3)}</span>`;
        }
      },
    });
  };
  document.getElementById("zs-filter").addEventListener("change", refreshZS);
  pwSel.addEventListener("change", refreshZS);
  await refreshZS();

  // Chapter 3: Causal Swap Matrix + Visual Transplant Card
  const swQ = queriesByName.swap_scoreboard;
  document.getElementById("cypher-swap").textContent = `${swQ.cypher}\n\n// Clicking any cell runs 06_swap_gene_flip:\n${queriesByName.swap_gene_flip.cypher}`;
  const swRes = await query(swQ.cypher, { limit: 50 });
  document.getElementById("ms-swap").textContent = `WASM: ${swRes.ms} ms`;
  const genes = [...new Set(swRes.rows.flatMap((r) => [r.name_gene, r.donor_kg]))];
  const cellMap = new Map(swRes.rows.map((r) => [`${r.name_gene}|${r.donor_kg}`, r]));
  const mat = document.getElementById("swap-matrix");
  mat.className = "swap-grid";
  mat.style.gridTemplateColumns = `84px repeat(${genes.length}, minmax(66px, 1fr))`;

  let html = `<div class="swap-cell hdr">Name \\ KG</div>` + genes.map((g) => `<div class="swap-cell hdr" title="${plainGene(g)}">${g}</div>`).join("");
  for (const ng of genes) {
    html += `<div class="swap-cell hdr" title="${plainGene(ng)}">${ng}</div>`;
    for (const kg of genes) {
      if (ng === kg) {
        html += `<div class="swap-cell diag">—</div>`;
      } else {
        const rec = cellMap.get(`${ng}|${kg}`);
        if (!rec) {
          html += `<div class="swap-cell diag">·</div>`;
        } else {
          const cls = rec.follows_graph ? "win" : "mid";
          html += `<div class="swap-cell ${cls}" data-ng="${ng}" data-kg="${kg}" title="Keep ${ng}, graft ${kg}'s network: wet-lab rank #${rec.rank_donor_kg} (cos +${rec.cos_donor_kg.toFixed(2)})">#${rec.rank_donor_kg}<br><small>+${rec.cos_donor_kg.toFixed(2)}</small></div>`;
        }
      }
    }
  }
  mat.innerHTML = html;

  const inspectSwap = async (ng, kg) => {
    mat.querySelectorAll(".swap-cell").forEach((c) => c.classList.toggle("selected", c.dataset.ng === ng && c.dataset.kg === kg));
    const flipRes = await query(queriesByName.swap_gene_flip.cypher, { name_gene: ng, kg_gene: kg });
    const rec = cellMap.get(`${ng}|${kg}`) || {};
    document.getElementById("ms-swap").textContent = `WASM flip check: ${flipRes.ms} ms`;

    const top10 = flipRes.rows.slice(0, 10);
    const nDonor = top10.filter((r) => r.source_match === "donor_kg_only").length;
    const nName = top10.filter((r) => r.source_match === "name_only").length;

    const pills = flipRes.rows.slice(0, 8).map((r) => {
      const ok = r.source_match === "donor_kg_only";
      const rk = r.donor_kg_true_rank ? ` (lab #${r.donor_kg_true_rank})` : "";
      return `<span class="gene-pill ${ok ? "upr" : ""}">${r.predicted_up_gene}${rk}</span>`;
    }).join("");

    document.getElementById("transplant-card").innerHTML =
      `<div class="transplant-flow">` +
      `  <div class="flow-box"><strong>${ng}</strong><span>Name kept · ${escapeHtml(plainGene(ng))}</span></div>` +
      `  <div class="flow-op">+</div>` +
      `  <div class="flow-box donor"><strong>${kg} network</strong><span>Transplanted · ${escapeHtml(plainGene(kg))}</span></div>` +
      `  <div class="flow-op">&rarr;</div>` +
      `  <div class="flow-box donor"><strong>Rank #${rec.rank_donor_kg ?? "?"} / 2,058</strong><span>Matches wet-lab ${kg} (vs #${rec.rank_name ?? "?"} for ${ng})</span></div>` +
      `</div>` +
      `<div class="flip-headline">${nDonor} of top 10 predicted cell alarms verified in wet-lab ${kg} only (${nName} from ${ng})</div>` +
      `<div class="pill-list">${pills}</div>`;

    renderTable(document.getElementById("tbl-swap-detail"), flipRes.columns, flipRes.rows, {
      renderCell: (col, val) => {
        if (col === "source_match") {
          const cls = val === "donor_kg_only" ? "good" : val === "name_only" ? "warn" : "muted";
          return `<span class="badge ${cls}">${val}</span>`;
        }
      },
    });
  };
  mat.querySelectorAll(".swap-cell[data-ng]").forEach((c) => {
    c.addEventListener("click", () => inspectSwap(c.dataset.ng, c.dataset.kg));
  });
  if (cellMap.has("CDK1|HSPA5")) await inspectSwap("CDK1", "HSPA5");
  else if (swRes.rows.length) await inspectSwap(swRes.rows[0].name_gene, swRes.rows[0].donor_kg);

  // Chapter 4: HSPA5 Phase Transition Scrubber + Real Induced Clique Edges
  const phQ = queriesByName.hspa5_branch_switch;
  document.getElementById("cypher-phase").textContent = phQ.cypher;
  const phRes = await query(phQ.cypher);
  document.getElementById("ms-phase").textContent = `WASM: ${phRes.ms} ms`;

  // Split density progression steps vs surgical leave-one-in runs
  const densitySteps = phRes.rows
    .filter((r) => r.run_id === "ctrl_empty__OR1A1" || r.run_id.startsWith("density__") || r.run_id === "or1a1__HSPA5")
    .sort((a, b) => (a.k || 0) - (b.k || 0));
  const surgerySteps = phRes.rows.filter((r) => r.run_id.startsWith("surgery__") || r.run_id === "real__HSPA5");

  const all20Res = await query("MATCH (:Gene {symbol:'HSPA5'})-[e:EGO_NBR]->(n:Gene) RETURN n.symbol AS sym, e.rank AS rk ORDER BY e.rank ASC");
  const all20 = all20Res.rows;
  const all20Syms = all20.map((x) => x.sym);
  const interRes = await query(
    "MATCH (a:Gene)-[:EGO_NBR]->(b:Gene) WHERE a.symbol IN $syms AND b.symbol IN $syms AND a.symbol < b.symbol " +
    "RETURN DISTINCT a.symbol AS s, b.symbol AS t",
    { syms: all20Syms }
  );
  const interEdges = interRes.rows;

  const slider = document.getElementById("hspa5-slider");
  slider.max = String(Math.max(0, densitySteps.length - 1));

  const pillsDiv = document.getElementById("step-pills");
  pillsDiv.innerHTML = densitySteps
    .map((r, i) => {
      const cls = r.n_upr_lumen >= 5 ? "upr-step" : r.n_isr_chop >= 3 ? "isr-step" : "";
      return `<button class="step-pill ${cls}" data-step-idx="${i}">k=${r.k ?? 0}</button>`;
    })
    .join("");

  const surgDiv = document.getElementById("hspa5-surgeries");
  if (surgerySteps.length) {
    surgDiv.classList.remove("hidden");
    surgDiv.innerHTML = `<span class="lbl">Surgical controls:</span>` + surgerySteps
      .map((r, i) => {
        const shortLbl = r.run_id === "real__HSPA5" ? "Real HSPA5 (ceiling)" : (r.note || r.run_id.replace("surgery__HSPA5__", ""));
        return `<button class="step-pill" data-surg-idx="${i}">${escapeHtml(shortLbl)}</button>`;
      })
      .join("");
  }

  const showHspa5Run = async (rec, activeSliderIdx = -1, activeSurgIdx = -1) => {
    if (!rec) return;
    pillsDiv.querySelectorAll(".step-pill").forEach((b, i) => b.classList.toggle("active", i === activeSliderIdx));
    surgDiv.querySelectorAll(".step-pill").forEach((b, i) => b.classList.toggle("active", i === activeSurgIdx));
    if (activeSliderIdx >= 0) slider.value = String(activeSliderIdx);

    const isrPct = Math.round((rec.n_isr_chop / 4) * 100);
    const uprPct = Math.round((rec.n_upr_lumen / 7) * 100);
    document.getElementById("bar-isr").style.width = `${isrPct}%`;
    document.getElementById("lbl-isr").textContent = `${rec.n_isr_chop}/4`;
    document.getElementById("bar-upr").style.width = `${uprPct}%`;
    document.getElementById("lbl-upr").textContent = `${rec.n_upr_lumen}/7`;

    const detail = await query(
      "MATCH (r:Run {run_id:$rid}) OPTIONAL MATCH (r)-[i:INCLUDED_NBR]->(n:Gene) " +
      "RETURN r.display_name AS disp, r.direct_rank AS rank, r.cos_vs_real AS vs_real, r.n_edges AS edges, " +
      "r.top_up AS top_up, collect({sym:n.symbol, rank:i.rank}) AS nbrs",
      { rid: rec.run_id }
    );
    document.getElementById("ms-phase").textContent = `WASM: ${detail.ms} ms`;
    const d = detail.rows[0] || {};
    const incSet = new Set((d.nbrs || []).filter((x) => x.sym).map((x) => x.sym));
    const activeInter = interEdges.filter((e) => incSet.has(e.s) && incSet.has(e.t));

    document.getElementById("scrub-label").textContent =
      rec.run_id === "real__HSPA5" ? "Real HSPA5 + full 20-partner network" :
      rec.note ? `Surgery: ${rec.note} (${incSet.size} partners)` :
      `k = ${incSet.size} partners wired onto silent nose gene OR1A1`;
    document.getElementById("scrub-sub").textContent =
      `${incSet.size} spoke edges + ${activeInter.length} inter-partner triangles`;
    document.getElementById("svg-edge-count").textContent =
      `${incSet.size} spokes · ${activeInter.length} clique chords`;

    // State banner
    const banner = document.getElementById("state-banner");
    if (rec.n_upr_lumen >= 5) {
      banner.className = "state-banner upr";
      banner.innerHTML = `<div class="st-title">Alarm B: Emergency ER Protein-Repair Crew (IRE1/ATF6 UPR)</div>` +
        `<div class="st-sub">Phase transition complete! All ${rec.n_upr_lumen}/7 canonical BiP/HSPA5 ER chaperones switched ON — matches real wet-lab HSPA5 at Rank #${d.rank ?? "?"} / 2,058.</div>`;
    } else if (rec.n_isr_chop >= 3) {
      banner.className = "state-banner isr";
      banner.innerHTML = `<div class="st-title">Alarm A: General Pause &amp; Stress Response (PERK/CHOP ISR)</div>` +
        `<div class="st-sub">${rec.n_isr_chop}/4 integrated stress markers (DDIT3, DDIT4, TRIB3, ATF5) are ON, while ER-lumenal chaperones are still 0/7. Drag past k=15 to trigger the switch!</div>`;
    } else {
      banner.className = "state-banner base";
      banner.innerHTML = `<div class="st-title">Baseline / Mild Generic Stress</div>` +
        `<div class="st-sub">Too few partner edges to activate a specific ER-stress branch (ISR 0/4, UPR 0/7).</div>`;
    }

    document.getElementById("hspa5-metrics").innerHTML =
      `<div style="font-family:var(--mono);font-size:12px;margin-bottom:8px;">` +
      `Node name: <strong>${d.disp || "OR1A1"}</strong> · Lab HSPA5 Rank: <strong>${d.rank ? "#" + d.rank + "/2,058" : "—"}</strong> · Match to real HSPA5: <strong>${d.vs_real != null ? d.vs_real.toFixed(3) : "—"}</strong></div>`;

    document.getElementById("hspa5-pills").innerHTML = (d.top_up || [])
      .map((g) => `<span class="gene-pill ${UPR_SET.has(g) ? "upr" : ISR_SET.has(g) ? "isr" : ""}">${g}</span>`)
      .join("");

    drawInducedEgoSvg(document.getElementById("hspa5-svg"), d.disp || "OR1A1", all20, incSet, activeInter);
  };

  slider.addEventListener("input", () => {
    const idx = Number(slider.value);
    showHspa5Run(densitySteps[idx], idx, -1);
  });
  pillsDiv.querySelectorAll(".step-pill").forEach((b) => {
    b.addEventListener("click", () => {
      const idx = Number(b.dataset.stepIdx);
      showHspa5Run(densitySteps[idx], idx, -1);
    });
  });
  surgDiv.querySelectorAll(".step-pill").forEach((b) => {
    b.addEventListener("click", () => {
      const idx = Number(b.dataset.surgIdx);
      showHspa5Run(surgerySteps[idx], -1, idx);
    });
  });

  // Start at k=15 if available so user can drag 1 step to watch the flip! Or k=20 if not.
  const initIdx = densitySteps.findIndex((r) => r.k === 20);
  const startIdx = initIdx >= 0 ? initIdx : densitySteps.length - 1;
  await showHspa5Run(densitySteps[startIdx], startIdx, -1);

  // Chapter 5: Unscreened Discoveries + Live SVG QPP Causal Bridge
  const unQ = queriesByName.unscreened_discoveries;
  document.getElementById("cypher-unscreened").textContent = `${unQ.cypher}\n\n// Live Cypher 25 QPP executed when you click any gene:\n${queriesByName.trace_causal_bridge.cypher}`;
  let unRes = await query(unQ.cypher, { min_specificity: 0.5, limit: 25 });
  let fallbackGenes = false;
  if (!unRes.rows.length) {
    // On smoke dataset (before Phase 1 unscreened runs land), show sparse zero-shot genes instead
    fallbackGenes = true;
    unRes = await query(queriesByName.zero_shot_scoreboard.cypher, { pathway: "", limit: 12 });
  }

  const runBridge = async (gene) => {
    const bRes = await query(queriesByName.trace_causal_bridge.cypher, { gene, max_pheno_rank: 3 });
    document.getElementById("ms-bridge").textContent = `WASM QPP: ${bRes.ms} ms`;
    document.getElementById("bridge-svg-title").textContent = `${gene} → Top wet-lab phenocopies (1–3 hop STRING bridges)`;
    document.getElementById("bridge-svg-ms").textContent = `${bRes.rows.length} paths · ${bRes.ms} ms`;
    drawBridgeSvg(document.getElementById("bridge-svg"), gene, bRes.rows);
    renderTable(document.getElementById("tbl-bridge"), bRes.columns, bRes.rows);
  };

  renderTable(document.getElementById("tbl-unscreened"), unRes.columns, unRes.rows, {
    onRowClick: (row) => runBridge(row.unscreened_gene || row.gene),
    renderCell: (col, val) => {
      if (col === "pathway") return escapeHtml(plainPathway(val));
      if (col === "kg_spec" && typeof val === "number") {
        const cls = val >= 0.7 ? "good" : val >= 0.55 ? "isr" : "warn";
        return `<span class="badge ${cls}">${val.toFixed(2)}</span>`;
      }
    },
  });
  const firstGene = fallbackGenes ? (unRes.rows.find((r) => r.gene === "HSPA5")?.gene || unRes.rows[0]?.gene) : unRes.rows[0]?.unscreened_gene;
  if (firstGene) await runBridge(firstGene);

  // Chapter 6: Honest Limits
  const limQ = queriesByName.null_prior_failures;
  document.getElementById("cypher-limits").textContent = limQ.cypher;
  const limRes = await query(limQ.cypher, { min_null_cos: 0.45 });
  document.getElementById("ms-limits").textContent = `WASM: ${limRes.ms} ms`;
  renderTable(document.getElementById("tbl-limits"), limRes.columns, limRes.rows, {
    renderCell: (col, val) => (col === "pathway" ? escapeHtml(plainPathway(val)) : undefined),
  });

  // Explore tab
  const qSel = document.getElementById("q-select");
  qSel.innerHTML = "";
  namedQueries.forEach((q) => {
    const o = document.createElement("option");
    o.value = q.name;
    o.textContent = `${q.name} — ${q.title}`;
    qSel.appendChild(o);
  });
  const selectExploreQuery = () => {
    const q = queriesByName[qSel.value];
    document.getElementById("q-about").textContent = q.about;
    document.getElementById("cypher-editor").value = q.cypher;
    const pDiv = document.getElementById("q-params");
    pDiv.innerHTML = "";
    Object.entries(q.params || {}).forEach(([k, v]) => {
      const lbl = document.createElement("label");
      lbl.textContent = `$${k}:`;
      const inp = document.createElement("input");
      inp.type = "text";
      inp.dataset.param = k;
      inp.value = typeof v === "string" ? v : JSON.stringify(v);
      pDiv.appendChild(lbl);
      pDiv.appendChild(inp);
    });
  };
  qSel.addEventListener("change", selectExploreQuery);
  selectExploreQuery();

  document.getElementById("btn-run-q").addEventListener("click", async () => {
    const cypher = document.getElementById("cypher-editor").value;
    const params = {};
    document.querySelectorAll("#q-params input[data-param]").forEach((inp) => {
      try { params[inp.dataset.param] = JSON.parse(inp.value); }
      catch { params[inp.dataset.param] = inp.value; }
    });
    const res = await query(cypher, params);
    document.getElementById("explore-err").textContent = res.error || "";
    document.getElementById("explore-ms").textContent = res.error ? "" : `${res.rows.length} rows in ${res.ms} ms`;
    renderTable(document.getElementById("tbl-explore"), res.columns, res.rows);
  });
}

function drawInducedEgoSvg(svg, centerLabel, nbrs, includedSet, activeInter) {
  const cx = 240, cy = 175, rx = 172, ry = 128;
  const pos = {};
  nbrs.forEach((n, i) => {
    const ang = (i / Math.max(1, nbrs.length)) * Math.PI * 2 - Math.PI / 2;
    pos[n.sym] = {
      x: cx + rx * Math.cos(ang),
      y: cy + ry * Math.sin(ang),
      lx: cx + (rx + 30) * Math.cos(ang),
      ly: cy + (ry + 20) * Math.sin(ang),
      rk: n.rk,
    };
  });

  const parts = [];
  // 1. Inter-neighbor STRING clique chords (drawn first underneath)
  activeInter.forEach((e) => {
    const a = pos[e.s], b = pos[e.t];
    if (!a || !b) return;
    const touchesClique = a.rk >= 16 || b.rk >= 16;
    const col = touchesClique ? "rgba(13,110,91,0.38)" : "rgba(200,85,31,0.22)";
    parts.push(`<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${col}" stroke-width="${touchesClique ? 1.4 : 1.0}" />`);
  });

  // 2. Spokes from center node
  nbrs.forEach((n) => {
    const p = pos[n.sym];
    const active = includedSet.has(n.sym);
    const isClique = n.rk >= 16;
    const stroke = active ? (isClique ? "#0d6e5b" : "#c8551f") : "#e4e1d8";
    parts.push(`<line x1="${cx}" y1="${cy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="${stroke}" stroke-width="${active ? 2.1 : 0.9}" stroke-dasharray="${active ? "" : "3 3"}" />`);
  });

  // 3. Neighbor nodes + labels
  nbrs.forEach((n) => {
    const p = pos[n.sym];
    const active = includedSet.has(n.sym);
    const isClique = n.rk >= 16;
    const fill = active ? (isClique ? "#0d6e5b" : "#c8551f") : "#e9e6dd";
    const textCol = active ? "#16191c" : "#a1a1aa";
    parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${active ? 6.5 : 4}" fill="${fill}" stroke="#fff" stroke-width="1.2" />`);
    parts.push(`<text x="${p.lx.toFixed(1)}" y="${p.ly.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="9.5" fill="${textCol}" font-weight="${active ? 700 : 400}">${n.sym}</text>`);
  });

  // 4. Center hub
  parts.push(`<circle cx="${cx}" cy="${cy}" r="25" fill="#16191c" stroke="#fff" stroke-width="2" />`);
  parts.push(`<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="11" fill="#fff" font-weight="700">${centerLabel}</text>`);
  svg.innerHTML = parts.join("");
}

function drawBridgeSvg(svg, srcGene, rows) {
  if (!rows.length) {
    svg.innerHTML = `<text x="240" y="130" text-anchor="middle" font-family="ui-monospace,monospace" font-size="12" fill="#6b7280">No 1–3 hop STRING bridges found for ${escapeHtml(srcGene)}</text>`;
    return;
  }
  // Collect distinct layered nodes across top 10 paths
  const paths = rows.slice(0, 10).map((r) => r.bridge).filter((b) => Array.isArray(b) && b.length >= 2);
  const cols = [new Set([srcGene]), new Set(), new Set(), new Set()];
  const dstSet = new Set();
  const phenoCos = {};
  rows.forEach((r) => { phenoCos[r.phenocopy] = r.pheno_cos; });

  paths.forEach((p) => {
    const last = p[p.length - 1];
    dstSet.add(last);
    if (p.length === 2) {
      cols[3].add(last);
    } else if (p.length === 3) {
      cols[1].add(p[1]);
      cols[3].add(last);
    } else if (p.length >= 4) {
      cols[1].add(p[1]);
      cols[2].add(p[2]);
      cols[3].add(last);
    }
  });

  // Remove destinations from intermediate cols
  dstSet.forEach((d) => { cols[1].delete(d); cols[2].delete(d); });
  const activeCols = [0, 1, 2, 3].filter((c) => cols[c].size > 0);
  const xs = {};
  activeCols.forEach((c, idx) => {
    xs[c] = activeCols.length === 1 ? 240 : 62 + (idx / (activeCols.length - 1)) * 356;
  });

  const pos = {};
  activeCols.forEach((c) => {
    const arr = [...cols[c]].slice(0, 7);
    arr.forEach((sym, i) => {
      const y = arr.length === 1 ? 130 : 38 + (i / (arr.length - 1)) * 184;
      pos[sym] = { x: xs[c], y, col: c };
    });
  });

  const parts = [];
  // Column headers
  const hdrs = { 0: "Query Gene", 1: "1-Hop Bridge", 2: "2-Hop Bridge", 3: "Lab Phenocopy" };
  activeCols.forEach((c) => {
    parts.push(`<text x="${xs[c]}" y="16" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10" fill="#6b7280">${hdrs[c]}</text>`);
  });

  // Edges
  const drawn = new Set();
  paths.forEach((p) => {
    for (let i = 0; i < p.length - 1; i++) {
      const a = pos[p[i]], b = pos[p[i + 1]];
      if (!a || !b) continue;
      const key = `${p[i]}>${p[i + 1]}`;
      if (drawn.has(key)) continue;
      drawn.add(key);
      const mx = (a.x + b.x) / 2;
      const isDirect = b.col === 3 && a.col === 0;
      parts.push(`<path d="M ${a.x} ${a.y} C ${mx} ${a.y}, ${mx} ${b.y}, ${b.x} ${b.y}" fill="none" stroke="${isDirect ? "#0d6e5b" : "#94a3b8"}" stroke-width="${isDirect ? 2.2 : 1.5}" opacity="0.85" />`);
    }
  });

  // Nodes
  Object.entries(pos).forEach(([sym, p]) => {
    const isSrc = sym === srcGene;
    const isDst = dstSet.has(sym);
    const fill = isSrc ? "#16191c" : isDst ? "#0d6e5b" : "#ffffff";
    const stroke = isSrc ? "#16191c" : isDst ? "#0d6e5b" : "#c8551f";
    const txt = isSrc || isDst ? "#ffffff" : "#16191c";
    const w = Math.max(58, sym.length * 7.5 + 16);
    parts.push(`<rect x="${(p.x - w / 2).toFixed(1)}" y="${(p.y - 12).toFixed(1)}" width="${w}" height="24" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />`);
    parts.push(`<text x="${p.x.toFixed(1)}" y="${(p.y + 1).toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="10.5" font-weight="700" fill="${txt}">${sym}</text>`);
    if (isDst && phenoCos[sym] != null) {
      parts.push(`<text x="${p.x.toFixed(1)}" y="${(p.y + 22).toFixed(1)}" text-anchor="middle" font-family="ui-monospace,monospace" font-size="9.5" fill="#0d6e5b">cos +${phenoCos[sym].toFixed(2)}</text>`);
    }
  });

  svg.innerHTML = parts.join("");
}

worker.onmessage = (ev) => {
  const m = ev.data;
  const pill = document.getElementById("status-pill");
  if (m.type === "progress") {
    pill.textContent = `${m.pct}% · ${m.text}`;
  } else if (m.type === "ready") {
    pill.textContent = `Relate 1.5.0 WASM · ready (${m.ms} ms)`;
    pill.classList.add("ok");
    loadStory(m.meta).catch((e) => {
      pill.textContent = `UI error: ${e.message}`;
      pill.classList.remove("ok");
    });
  } else if (m.type === "result") {
    const p = inflight.get(m.id);
    if (p) {
      inflight.delete(m.id);
      p.resolve(m);
    }
  } else if (m.type === "fatal") {
    pill.textContent = `WASM error: ${m.error}`;
    pill.classList.remove("ok");
  }
};
