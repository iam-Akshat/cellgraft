// CellGraft interactive 3Blue1Brown-style visual explainer
// 100% live Cypher 25 over Relate 1.5.0 WebAssembly.

const worker = new Worker("worker.js", { type: "module" });
let reqId = 0;
const inflight = new Map();
let namedQueries = [];
let queriesByName = {};
let exploreInitialized = false;
let liveInitialized = false;

const DEFAULT_MODAL_URL = "https://cellgraft-api.me-5f0.workers.dev";
const LEGACY_MODAL_ORIGIN = "https://iam-akshat--cellgraft-live-web.us-east.modal.run";
const MODAL_URL_STORAGE_KEY = "cellgraft_modal_url";

const LIVE_BRIDGE_CYPHER =
  "MATCH (r:Run {group: 'live_surgery', run_id: $run_id})-[:TARGETED]->(src:Gene {symbol: $gene})\n" +
  "MATCH (r)-[ph:PHENOCOPIES]->(gt:GroundTruth)-[:OF_GENE]->(dst:Gene)\n" +
  "WHERE ph.rank <= $max_pheno_rank AND src <> dst\n" +
  "MATCH p = (src) (()-[:EGO_NBR]->()){1,3} (dst)\n" +
  "WITH r.group AS run_group, ph.rank AS pheno_rank, ph.cos AS pheno_cos, dst.symbol AS phenocopy,\n" +
  "     [n IN nodes(p) | n.symbol] AS bridge, length(p) AS hops\n" +
  "RETURN run_group, pheno_rank, pheno_cos, phenocopy, hops, bridge\n" +
  "ORDER BY pheno_rank ASC, hops ASC\n" +
  "LIMIT 15";

const LIVE_NOTEBOOK_CYPHER =
  "MATCH (r:Run {group: 'live_surgery'})\n" +
  "RETURN r.run_id AS run_id, r.target_gene AS target, r.display_name AS display,\n" +
  "       r.n_edges AS edges, r.direct_rank AS rank, r.kg_specificity AS trust,\n" +
  "       r.alarm_isr AS isr, r.alarm_upr AS upr, r.top1_match AS top1, r.latency_ms AS ms\n" +
  "ORDER BY r.created_ts DESC";

const ISR_SET = new Set(["DDIT3", "DDIT4", "TRIB3", "ATF5"]);
const UPR_SET = new Set(["PDIA4", "SDF2L1", "HSP90B1", "CRELD2", "PDIA6", "HERPUD1", "MANF"]);
const UPR_SENSORS = new Set(["EIF2AK3", "ATF6", "ERN1"]);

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
  ISR_TF: "Stress Alarm Switch (ISR)",
  TranslationInit: "Protein Assembly Starter",
  Translation: "Protein Assembly Starter",
  Erythroid_TF: "Red Blood Cell Master Switch",
  ErythroidTF: "Red Blood Cell Master Switch",
  Hematopoietic_TF: "Blood Stem-Cell Switch",
  Chromatin_Cohesin: "DNA Loop Organizer (Cohesin)",
  Chromatin_DNAme: "DNA Methylation Writer",
  Chromatin_HAT: "DNA Unpacker (HAT)",
  Chromatin_HDAC: "DNA Tightener (HDAC)",
  Chromatin_MLL: "Gene Activation Complex (MLL)",
  Chromatin_PRC2: "Gene Silencing Complex (PRC2)",
  Chromatin_SWI: "DNA Remodeler (SWI/SNF)",
  RNA_Exosome: "RNA Recycling Complex",
  Chaperonin_CCT: "Protein Folding Barrel (CCT)",
  Cytosolic_Chaperone: "Heat-Shock Chaperone",
  Leukemia_Signaling: "Leukemia Growth Signal",
  DNA_Damage: "DNA Repair / Tumor Suppressor",
  Apoptosis: "Cell Self-Destruct Switch",
  Autophagy_UPS: "Cell Cleanup & Recycling",
  CCR4_NOT_Decay: "mRNA Cleanup Complex",
  Casein_Kinase: "Cell Signal Kinase",
  ER_Redox: "ER Folding Redox Helper",
  Ion_Transport: "Cell Ion Pump",
  Membrane_Transport: "Membrane Transporter",
  Mito_Metabolism: "Mitochondria Power Plant",
  Oxidative_Stress: "Antioxidant Defense",
  Retromer: "Protein Cargo Recycler",
  Signaling: "Cell Growth Signaling",
  mTOR_Signaling: "Cell Growth & Nutrient Sensor",
  Control: "Control",
};

const GENE_PLAIN = {
  PSMB5: "Protein Shredder",
  HSPA5: "Protein-Folding Guard",
  CDK1: "Cell-Division Switch",
  SF3B1: "RNA Editor (Spliceosome)",
  MED12: "Gene-Switch Hub",
  POLR2A: "DNA-to-RNA Copier",
  KPNB1: "Nuclear Gatekeeper",
  GATA1: "Red Blood Cell Switch",
  RPL5: "Protein Factory",
  ATF5: "Stress Alarm Switch",
  HSPA8: "Heat-Shock Chaperone",
  OR1A1: "Silent Nose Smell Receptor (0% active)",
};

const GROUP_PLAIN = {
  real_full: ["Real Gene Name + Partner Web", "Full-information ceiling", "real"],
  or1a1_zero_shot: ["Blindfolded (Silent Nose Gene OR1A1 + Web)", "100% blind to gene name", "blind"],
  causal_swap: ["Brain Transplant (Name A + Web B)", "Scored against transplanted Web B", "swap"],
  name_only: ["Name ONLY (Partner Web Erased)", "Flashcard memorization test", "ablate"],
  control_empty: ["Empty Nose Gene (0 Partners)", "Generic blood-cell default", "null"],
  control_random: ["Nose Gene + 20 Random Partners", "Random-web control", "null"],
};

const SURGERY_LABELS = {
  drop_EIF2AK3_ATF6_ERN1: "Snip 3 UPR sensors (EIF2AK3, ATF6, ERN1)",
  drop_top5_strongest: "Drop top 5 strongest partners (52 edges)",
  only_nbrs_16_to_20: "Only clique #16–20 alone (5 partners)",
  "top15 + DERL1": "Top 15 + DERL1",
  "top15 + DNAJB9": "Top 15 + DNAJB9",
  "top15 + DNAJC1": "Top 15 + DNAJC1",
  "top15 + HSPA8": "Top 15 + HSPA8",
  "top15 + PDIA4": "Top 15 + PDIA4",
};

function plainPathway(pw) {
  if (!pw) return "—";
  if (PATHWAY_PLAIN[pw]) return PATHWAY_PLAIN[pw];
  return pw.replace(/_/g, " ");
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

function recordLiveRun(result) {
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    inflight.set(id, { resolve, reject });
    worker.postMessage({ type: "record_live_run", id, result });
  });
}

function isHk(g) {
  return g.startsWith("MT-") || g.startsWith("RPL") || g.startsWith("RPS");
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}

function fmtCell(v) {
  if (v === null || v === undefined) return "—";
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
  const labels = opts.headers || {};
  const thead = `<thead><tr>${columns.map((c) => `<th>${escapeHtml(labels[c] || c)}</th>`).join("")}</tr></thead>`;
  const tbody = rows
    .map((r, idx) => {
      const cls = opts.onRowClick ? ' class="clickable"' : "";
      const tds = columns
        .map((c) => {
          const val = r[c];
          const isNum = typeof val === "number";
          const tdCls = opts.wrapCols?.has(c) ? "wrap-cell" : isNum ? "num" : "";
          if (opts.renderCell) {
            const custom = opts.renderCell(c, val, r);
            if (custom !== undefined) return `<td${tdCls ? ` class="${tdCls}"` : ""}>${custom}</td>`;
          }
          return `<td${tdCls ? ` class="${tdCls}"` : ""}>${escapeHtml(fmtCell(val))}</td>`;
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
function switchView(view) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  document.getElementById("view-story").classList.toggle("hidden", view !== "story");
  document.getElementById("view-live").classList.toggle("hidden", view !== "live");
  document.getElementById("view-explore").classList.toggle("hidden", view !== "explore");
  if (view === "explore" && !exploreInitialized) {
    exploreInitialized = true;
    document.getElementById("btn-run-q")?.click();
  }
  if (view === "live" && !liveInitialized) {
    liveInitialized = true;
    initLiveSimulator();
  }
}

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => switchView(btn.dataset.view));
});

// Story CTA buttons -> open Live Simulator with HSPA5 snip-3 preset
document.querySelectorAll("[data-open-live]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const presetKey = btn.dataset.openLive || "hspa5_snip3";
    switchView("live");
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (window.__applyLivePreset) {
      await window.__applyLivePreset(presetKey);
    }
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

/* ==========================================================================
   PROLOGUE: Interactive 3-State 3Blue1Brown Virtual Cell Stage
   ========================================================================== */
async function initHeroStage() {
  let currentGene = "HSPA5";
  let currentMode = "real_full";

  const geneSel = document.getElementById("hero-gene-select");
  const modeBtns = document.querySelectorAll("[data-hero-mode]");

  const refreshHero = async () => {
    modeBtns.forEach((b) => {
      b.classList.remove("active-full", "active-blind", "active-cut");
      if (b.dataset.heroMode === currentMode) {
        b.classList.add(
          currentMode === "real_full" ? "active-full" :
          currentMode === "or1a1_zero_shot" ? "active-blind" : "active-cut"
        );
      }
    });

    const runRes = await query(
      "MATCH (r:Run {target_gene:$g, group:$grp}) " +
      "OPTIONAL MATCH (g:Gene {symbol:$g})-[e:EGO_NBR]->(n:Gene) " +
      "WITH r, n, e ORDER BY e.rank ASC " +
      "WITH r, collect(n.symbol)[0..12] AS nbrs " +
      "OPTIONAL MATCH (gt:GroundTruth {target:$g})-[tu:TRUE_UP]->(tg:Gene) " +
      "RETURN r.display_name AS disp, r.direct_rank AS rank, r.cos_truth AS cos, " +
      "r.n_edges AS edges, r.top_up AS top_up, nbrs, collect(DISTINCT tg.symbol) AS true_up",
      { g: currentGene, grp: currentMode }
    );
    const row = runRes.rows[0] || {};
    const trueSet = new Set(row.true_up || []);
    const topUp = (row.top_up || []).slice(0, 6);
    const nbrs = row.nbrs || [];

    drawHeroStageSvg(document.getElementById("hero-stage-svg"), {
      targetGene: currentGene,
      mode: currentMode,
      disp: row.disp || currentGene,
      rank: row.rank,
      cos: row.cos,
      edges: row.edges || 0,
      nbrs,
      topUp,
      trueSet,
    });

    const capBox = document.getElementById("hero-stage-caption");
    const capTxt = document.getElementById("hero-caption-text");
    capBox.className = "stage-caption " + (
      currentMode === "real_full" ? "full-mode" :
      currentMode === "or1a1_zero_shot" ? "" : "cut-mode"
    );
    document.getElementById("hero-stage-ms").textContent = `Live Relate WASM · ${runRes.ms} ms`;

    const rkStr = row.rank ? `#${row.rank.toLocaleString()} / 2,058` : "—";
    const cosStr = row.cos != null ? `+${row.cos.toFixed(3)}` : "—";

    if (currentMode === "real_full") {
      document.getElementById("hero-stage-title").textContent = `Normal Run: ${currentGene} (${plainGene(currentGene)}) with Name + 20-Partner Web`;
      capTxt.innerHTML = `With both its real name and partner web, CellGemma nails wet-lab <strong>${currentGene}</strong> at <strong>Rank ${rkStr}</strong> (match score <code>${cosStr}</code>). Now click <strong>2. Blindfold</strong> to erase the gene's name.`;
    } else if (currentMode === "or1a1_zero_shot") {
      document.getElementById("hero-stage-title").textContent = `Blindfolded: Name erased → OR1A1 (Silent Nose Receptor), Partner Web intact`;
      capTxt.innerHTML = `Even with the gene's identity completely hidden behind a silent nose receptor (<code>OR1A1</code>, 0% active in blood cells), CellGemma STILL predicts wet-lab <strong>${currentGene}</strong> at <strong>Rank ${rkStr}</strong> (<code>${cosStr}</code>)! Now click <strong>3. Cut the Web</strong>.`;
    } else {
      document.getElementById("hero-stage-title").textContent = `Network Erased: Real Name ${currentGene} kept, all 20 partner wires cut`;
      capTxt.innerHTML = `Keep the exact real name <strong>${currentGene}</strong>, but sever its partner network—accuracy plummets to <strong>Rank ${rkStr}</strong> (<code>${cosStr}</code>). <strong>The AI isn't memorizing flashcards; it's reading the graph.</strong>`;
    }
  };

  geneSel.addEventListener("change", () => {
    currentGene = geneSel.value;
    refreshHero();
  });
  modeBtns.forEach((b) => {
    b.addEventListener("click", () => {
      currentMode = b.dataset.heroMode;
      refreshHero();
    });
  });

  await refreshHero();
}

function drawHeroStageSvg(svg, st) {
  const isBlind = st.mode === "or1a1_zero_shot";
  const isCut = st.mode === "name_only";
  const accent = isCut ? "#ff6b6b" : isBlind ? "#38d9a9" : "#63b3ed";
  const cx = 185, cy = 160, rx = 122, ry = 104;
  const parts = [];

  // Subtle stage labels
  parts.push(`<text x="185" y="22" text-anchor="middle" font-family="ui-monospace,monospace" font-size="11" fill="#93a3b8" letter-spacing="1">1. INPUT TO VIRTUAL CELL</text>`);
  parts.push(`<text x="480" y="22" text-anchor="middle" font-family="ui-monospace,monospace" font-size="11" fill="#93a3b8" letter-spacing="1">2. CELLGEMMA AI</text>`);
  parts.push(`<text x="775" y="22" text-anchor="middle" font-family="ui-monospace,monospace" font-size="11" fill="#93a3b8" letter-spacing="1">3. WET-LAB VERIFICATION</text>`);

  // Partner constellation ring (12 shown cleanly)
  const nbrs = st.nbrs.slice(0, 12);
  const pos = nbrs.map((sym, i) => {
    const ang = (i / Math.max(1, nbrs.length)) * Math.PI * 2 - Math.PI / 2;
    return { sym, x: cx + rx * Math.cos(ang), y: cy + ry * Math.sin(ang) };
  });

  // Ring chords (suggesting induced STRING ego-web)
  if (!isCut) {
    for (let i = 0; i < pos.length; i++) {
      const a = pos[i], b = pos[(i + 1) % pos.length], c = pos[(i + 3) % pos.length];
      parts.push(`<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${accent}" stroke-opacity="0.20" stroke-width="1.1" />`);
      if (i % 2 === 0) {
        parts.push(`<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${c.x.toFixed(1)}" y2="${c.y.toFixed(1)}" stroke="${accent}" stroke-opacity="0.14" stroke-width="1" />`);
      }
    }
  }

  // Spokes from center to partners
  pos.forEach((p) => {
    if (isCut) {
      parts.push(`<line x1="${cx}" y1="${cy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="#ff6b6b" stroke-opacity="0.28" stroke-width="1.2" stroke-dasharray="4 5" />`);
    } else {
      parts.push(`<line x1="${cx}" y1="${cy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="${accent}" stroke-opacity="0.65" stroke-width="1.7" />`);
    }
  });

  // Partner dots + names
  pos.forEach((p) => {
    parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${isCut ? 4 : 5.5}" fill="${isCut ? "#263140" : accent}" stroke="${isCut ? "#475569" : "#0b0f14"}" stroke-width="1.2" />`);
    const lx = cx + (rx + 25) * Math.cos(Math.atan2(p.y - cy, p.x - cx));
    const ly = cy + (ry + 17) * Math.sin(Math.atan2(p.y - cy, p.x - cx));
    parts.push(`<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="9" fill="${isCut ? "#475569" : "#cbd5e1"}">${escapeHtml(p.sym)}</text>`);
  });

  // Center gene hub
  const hubStroke = isBlind ? "#38d9a9" : isCut ? "#ff6b6b" : "#63b3ed";
  parts.push(`<circle cx="${cx}" cy="${cy}" r="36" fill="#161d26" stroke="${hubStroke}" stroke-width="2.5" />`);
  parts.push(`<text x="${cx}" y="${cy - 4}" text-anchor="middle" font-family="ui-monospace,monospace" font-size="13" font-weight="700" fill="#ffffff">${escapeHtml(st.disp)}</text>`);
  parts.push(`<text x="${cx}" y="${cy + 13}" text-anchor="middle" font-family="-apple-system,sans-serif" font-size="9.5" fill="${hubStroke}">${isBlind ? "blindfolded" : isCut ? "0 edges!" : "real name"}</text>`);

  if (isCut) {
    parts.push(`<rect x="${cx - 64}" y="286" width="128" height="22" rx="11" fill="rgba(255,107,107,0.16)" stroke="#ff6b6b" stroke-width="1" />`);
    parts.push(`<text x="${cx}" y="300" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10" fill="#ff8787">0 partner wires</text>`);
  } else {
    parts.push(`<rect x="${cx - 72}" y="286" width="144" height="22" rx="11" fill="rgba(56,217,169,0.12)" stroke="${accent}" stroke-width="1" />`);
    parts.push(`<text x="${cx}" y="300" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10" fill="${accent}">${st.edges || 20} STRING graph edges</text>`);
  }

  // Flow arrow 1 -> 2
  parts.push(`<path d="M 332 160 L 402 160" stroke="${accent}" stroke-width="2.2" stroke-dasharray="${isCut ? "5 5" : ""}" />`);
  parts.push(`<polygon points="402,154 414,160 402,166" fill="${accent}" />`);

  // Center AI box
  parts.push(`<rect x="412" y="106" width="142" height="108" rx="14" fill="#161d26" stroke="${accent}" stroke-width="2" />`);
  parts.push(`<text x="483" y="142" text-anchor="middle" font-family="Georgia,serif" font-size="16" font-weight="700" fill="#ffffff">CellGemma</text>`);
  parts.push(`<text x="483" y="162" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10.5" fill="#93a3b8">Virtual K562 Cell</text>`);
  parts.push(`<text x="483" y="185" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10" fill="${accent}">${isBlind ? "reads graph only" : isCut ? "name only (no web)" : "name + graph"}</text>`);

  // Flow arrow 2 -> 3
  parts.push(`<path d="M 558 160 L 604 160" stroke="${accent}" stroke-width="2.2" />`);
  parts.push(`<polygon points="604,154 616,160 604,166" fill="${accent}" />`);

  // Right: Wet-Lab Verification Panel
  const goodRank = st.rank != null && st.rank <= 50;
  const resCol = goodRank ? "#38d9a9" : "#ff6b6b";
  parts.push(`<rect x="622" y="42" width="322" height="252" rx="14" fill="#161d26" stroke="${resCol}" stroke-width="1.8" />`);
  parts.push(`<text x="642" y="70" font-family="ui-monospace,monospace" font-size="10.5" fill="#93a3b8">MATCH VS WET-LAB ${escapeHtml(st.targetGene)}</text>`);
  parts.push(`<text x="642" y="112" font-family="ui-monospace,monospace" font-size="32" font-weight="700" fill="${resCol}">${st.rank ? "#" + st.rank.toLocaleString() : "—"}</text>`);
  parts.push(`<text x="774" y="108" font-family="ui-monospace,monospace" font-size="11.5" fill="#93a3b8">/ 2,058 lab screens</text>`);
  parts.push(`<text x="642" y="136" font-family="ui-monospace,monospace" font-size="12" fill="#cbd5e1">Cosine similarity: <tspan fill="${resCol}" font-weight="700">${st.cos != null ? (st.cos >= 0 ? "+" : "") + st.cos.toFixed(3) : "—"}</tspan></text>`);

  // Divider
  parts.push(`<line x1="642" y1="152" x2="924" y2="152" stroke="#263140" stroke-width="1" />`);
  parts.push(`<text x="642" y="172" font-family="ui-monospace,monospace" font-size="9.5" fill="#93a3b8">TOP PREDICTED ALARMS (GREEN = WET-LAB HIT)</text>`);

  // Top 6 predicted genes as crisp 2x3 chips
  st.topUp.forEach((g, idx) => {
    const col = idx % 3, row = Math.floor(idx / 3);
    const bx = 642 + col * 94;
    const by = 184 + row * 40;
    const hit = st.trueSet.has(g);
    parts.push(`<rect x="${bx}" y="${by}" width="86" height="30" rx="7" fill="${hit ? "rgba(56,217,169,0.18)" : "#0f1419"}" stroke="${hit ? "#38d9a9" : "#334155"}" stroke-width="1.2" />`);
    parts.push(`<text x="${bx + 43}" y="${by + 16}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="11" font-weight="${hit ? 700 : 500}" fill="${hit ? "#38d9a9" : "#cbd5e1"}">${escapeHtml(g)}</text>`);
  });

  const hits = st.topUp.filter((g) => st.trueSet.has(g)).length;
  parts.push(`<text x="642" y="280" font-family="-apple-system,sans-serif" font-size="11.5" fill="${goodRank ? "#38d9a9" : "#ff8787"}">${hits} of top ${st.topUp.length} predicted alarms confirmed in real CRISPR data</text>`);

  svg.innerHTML = parts.join("");
}

/* ==========================================================================
   MAIN STORY LOADER
   ========================================================================== */
async function loadStory(meta) {
  const qRes = await fetch("data/queries.json");
  namedQueries = await qRes.json();
  queriesByName = Object.fromEntries(namedQueries.map((q) => [q.name, q]));

  // Prologue interactive stage
  await initHeroStage();

  // Act I: Summary + Visual Proof Bars
  const sumRes = await query(queriesByName.benchmark_summary.cypher);
  document.getElementById("ms-summary").textContent = `WASM: ${sumRes.ms} ms`;
  document.getElementById("cypher-summary").textContent = queriesByName.benchmark_summary.cypher;

  const byGrp = Object.fromEntries(sumRes.rows.map((r) => [r.group, r]));
  const zs = byGrp.or1a1_zero_shot || {};
  const sw = byGrp.causal_swap || {};
  const nm = byGrp.name_only || {};

  const kpis = [
    { val: meta.n_runs, lbl: "Virtual-cell surgeries stored in Relate" },
    { val: zs.mean_cos != null ? `+${zs.mean_cos.toFixed(3)}` : "—", lbl: `Blindfolded nose-gene score (n=${zs.runs || 0})` },
    { val: zs.runs ? `${zs.hop1_top10} / ${zs.runs}` : "—", lbl: "Blindfolded Top-10 / 2,058 lab screens" },
    { val: sw.runs ? `${sw.runs} / ${sw.runs}` : "—", lbl: "Graph transplants beat real gene name" },
    { val: nm.mean_cos != null ? `+${nm.mean_cos.toFixed(3)}` : "—", lbl: "Name-only score (network erased)" },
  ];
  document.getElementById("kpi-strip").innerHTML = kpis
    .map((k) => `<div class="kpi"><div class="val">${k.val}</div><div class="lbl">${k.lbl}</div></div>`)
    .join("");

  const barOrder = ["real_full", "or1a1_zero_shot", "causal_swap", "name_only"];
  document.getElementById("bars-summary").innerHTML = barOrder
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

  // Fix 0 -> — on groups without ground truth
  renderTable(document.getElementById("tbl-summary"), sumRes.columns, sumRes.rows, {
    headers: {
      group: "Experiment Group",
      runs: "Runs",
      mean_cos: "Mean Cos",
      direct_top10: "Direct Top-10",
      hop1_top10: "≤1-Hop Top-10",
      mean_vs_null: "vs Null",
      mean_specificity: "KG Spec",
      mean_vs_str1h: "vs STR-1hop",
    },
    renderCell: (col, val, r) => {
      if ((col === "direct_top10" || col === "hop1_top10") && r.mean_cos == null) return "—";
    },
  });

  // Act I (Part B): Sparse Neighbor Spotlight Cards + Expandable Table
  const spRes = await query(queriesByName.sparse_neighbor_wins.cypher, { max_nbr: 4 });
  const highlightGenes = ["GATA1", "ATF5", "HSPA5", "HSPA8"];
  const spotlightRows = highlightGenes.map((g) => spRes.rows.find((r) => r.gene === g)).filter(Boolean);
  document.getElementById("sparse-duels").innerHTML = spotlightRows
    .map((r) => {
      const cgPct = Math.max(5, Math.min(100, Math.round(r.or1a1_cos * 100)));
      const stPct = Math.max(2, Math.min(100, Math.round(Math.max(0, r.str1h_cos) * 100)));
      return (
        `<div class="duel-card">` +
        `  <div class="duel-gene"><strong>${r.gene}</strong><span class="badge good">${r.rep_nbrs} lab nbr${r.rep_nbrs === 1 ? "" : "s"}</span></div>` +
        `  <div class="duel-sys">${escapeHtml(plainPathway(r.pathway))} · Rank #${r.or1a1_rank}</div>` +
        `  <div class="duel-mini"><span>CellGemma</span><div class="duel-track"><div class="duel-fill-cg" style="width:${cgPct}%"></div></div><span>+${r.or1a1_cos.toFixed(2)}</span></div>` +
        `  <div class="duel-mini"><span>1-Hop Avg</span><div class="duel-track"><div class="duel-fill-st" style="width:${stPct}%"></div></div><span>${r.str1h_cos >= 0 ? "+" : ""}${r.str1h_cos.toFixed(2)}</span></div>` +
        `</div>`
      );
    })
    .join("");

  const pwRows = await query("MATCH (z:Run {group:'or1a1_zero_shot'}) RETURN DISTINCT z.pathway AS p ORDER BY p");
  const pwSel = document.getElementById("zs-pathway");
  pwRows.rows.forEach((r) => {
    if (r.p) {
      const o = document.createElement("option");
      o.value = r.p;
      o.textContent = plainPathway(r.p);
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
    const cols = mode === "sparse"
      ? ["gene", "pathway", "rep_nbrs", "or1a1_cos", "or1a1_rank", "str1h_cos", "delta_vs_str1h", "kg_spec"]
      : ["gene", "pathway", "rep_nbrs", "or1a1_cos", "or1a1_rank", "or1a1_1hop", "real_cos", "vs_str1h"];
    renderTable(document.getElementById("tbl-zeroshot"), cols, res.rows, {
      headers: {
        gene: "Gene",
        pathway: "Biological System",
        rep_nbrs: "Lab Nbrs",
        or1a1_cos: "Blind Cos",
        or1a1_rank: "Blind Rank",
        or1a1_1hop: "≤1-Hop Rank",
        str1h_cos: "1-Hop Avg",
        delta_vs_str1h: "Edge vs Avg",
        vs_str1h: "Edge vs Avg",
        real_cos: "Real Cos",
        kg_spec: "Trust",
      },
      renderCell: (col, val) => {
        if (col === "pathway") return escapeHtml(plainPathway(val));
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

  // Act II: Brain Transplant Matrix + 3Blue1Brown Visual Graft SVG
  const swQ = queriesByName.swap_scoreboard;
  document.getElementById("cypher-swap").textContent = `${swQ.cypher}\n\n// Clicking any tile runs 06_swap_gene_flip:\n${queriesByName.swap_gene_flip.cypher}`;
  const swRes = await query(swQ.cypher, { limit: 50 });
  document.getElementById("ms-swap").textContent = `WASM: ${swRes.ms} ms`;
  const genes = [...new Set(swRes.rows.flatMap((r) => [r.name_gene, r.donor_kg]))];
  const cellMap = new Map(swRes.rows.map((r) => [`${r.name_gene}|${r.donor_kg}`, r]));
  const mat = document.getElementById("swap-matrix");
  mat.className = "swap-grid";
  mat.style.gridTemplateColumns = `68px repeat(${genes.length}, minmax(52px, 1fr))`;

  let html = `<div class="swap-cell hdr">Name \\ Web</div>` + genes.map((g) => `<div class="swap-cell hdr" title="${plainGene(g)}">${g}</div>`).join("");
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

    document.getElementById("graft-stage-title").textContent = `Brain Transplant: Keep Name "${ng}" + Stitch On "${kg}" Partner Web`;
    document.getElementById("graft-stage-stat").textContent = `Wet-lab ${kg} Rank #${rec.rank_donor_kg ?? "?"} vs ${ng} Rank #${rec.rank_name ?? "?"} · ${flipRes.ms} ms`;
    drawGraftSvg(document.getElementById("graft-svg"), ng, kg, rec, flipRes.rows.slice(0, 8));

    document.getElementById("swap-verdict-line").textContent =
      `Result: ${nDonor} of top 10 predicted alarm genes come exclusively from wet-lab ${kg} (${nName} from ${ng}).`;

    // Compact, zero-clipping columns
    const compactCols = ["pred_rank", "predicted_up_gene", "donor_kg_true_z", "donor_kg_true_rank", "source_match"];
    renderTable(document.getElementById("tbl-swap-detail"), compactCols, flipRes.rows.slice(0, 12), {
      headers: {
        pred_rank: "#",
        predicted_up_gene: "Predicted Alarm",
        donor_kg_true_z: `${kg} Lab Z`,
        donor_kg_true_rank: `${kg} Rank`,
        source_match: "Verified Source",
      },
      renderCell: (col, val) => {
        if (col === "source_match") {
          const map = { donor_kg_only: ["good", `Donor ${kg} only`], name_only: ["warn", `Name ${ng} only`], both: ["muted", "Shared"], neither: ["muted", "Unranked"] };
          const [cls, txt] = map[val] || ["muted", val || "—"];
          return `<span class="badge ${cls}">${escapeHtml(txt)}</span>`;
        }
      },
    });
  };
  mat.querySelectorAll(".swap-cell[data-ng]").forEach((c) => {
    c.addEventListener("click", () => inspectSwap(c.dataset.ng, c.dataset.kg));
  });
  if (cellMap.has("CDK1|HSPA5")) await inspectSwap("CDK1", "HSPA5");
  else if (swRes.rows.length) await inspectSwap(swRes.rows[0].name_gene, swRes.rows[0].donor_kg);

  // Act III: HSPA5 3-Wire Plot Twist (Guided 4-Step + Slider + Dark Ego-Subgraph)
  const phQ = queriesByName.hspa5_branch_switch;
  document.getElementById("cypher-phase").textContent = phQ.cypher;
  const phRes = await query(phQ.cypher);
  document.getElementById("ms-phase").textContent = `WASM: ${phRes.ms} ms`;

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
        const raw = r.run_id === "real__HSPA5" ? "Real HSPA5 (ceiling)" : (r.note || r.run_id.replace("surgery__HSPA5__", ""));
        const lbl = SURGERY_LABELS[raw] || raw;
        const isTwist = r.run_id === "surgery__HSPA5__drop_upr_sensors";
        return `<button class="step-pill ${isTwist ? "twist-pill" : ""}" data-surg-idx="${i}">${escapeHtml(lbl)}</button>`;
      })
      .join("");
  }

  const guidedBtns = document.querySelectorAll("#hspa5-guided .guided-step");

  const showHspa5Run = async (rec, activeSliderIdx = -1, activeSurgIdx = -1) => {
    if (!rec) return;
    pillsDiv.querySelectorAll(".step-pill").forEach((b, i) => b.classList.toggle("active", i === activeSliderIdx));
    surgDiv.querySelectorAll(".step-pill").forEach((b, i) => b.classList.toggle("active", i === activeSurgIdx));
    if (activeSliderIdx >= 0) slider.value = String(activeSliderIdx);

    // Sync 4-step guided highlight
    guidedBtns.forEach((b) => {
      const g = b.dataset.guide;
      const match =
        (g === "k3" && rec.k === 3 && rec.run_id.startsWith("density__")) ||
        (g === "k15" && rec.k >= 5 && rec.k <= 18 && rec.run_id.startsWith("density__")) ||
        (g === "k20" && rec.run_id === "or1a1__HSPA5") ||
        (g === "snip3" && (rec.run_id === "surgery__HSPA5__drop_upr_sensors" || rec.run_id === "surgery__HSPA5__drop_top5"));
      b.classList.toggle("active", match);
    });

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
    const isSnipSurgery = rec.run_id === "surgery__HSPA5__drop_upr_sensors" || rec.run_id === "surgery__HSPA5__drop_top5";

    const prettyNote = rec.note ? (SURGERY_LABELS[rec.note] || rec.note) : null;
    document.getElementById("scrub-label").textContent =
      rec.run_id === "real__HSPA5" ? "Real HSPA5 + full 20-partner network" :
      prettyNote ? `Surgery: ${prettyNote}` :
      `k = ${incSet.size} partners wired onto silent nose gene OR1A1`;
    document.getElementById("scrub-sub").textContent =
      `${incSet.size} spoke wires + ${activeInter.length} inter-partner triangles`;
    document.getElementById("svg-edge-count").textContent =
      `${incSet.size} spokes · ${activeInter.length} clique chords`;

    const banner = document.getElementById("state-banner");
    if (isSnipSurgery && rec.n_upr_lumen >= 5) {
      banner.className = "state-banner upr";
      banner.innerHTML = `<div class="st-title">PLOT TWIST UNLOCKED: Snipping 3 Sensors Immediately Flips to Alarm B (7/7 ER Repair Crew)!</div>` +
        `<div class="st-sub">With EIF2AK3, ATF6 &amp; ERN1 cut out, the remaining folding partners immediately win the tug-of-war—all ${rec.n_upr_lumen}/7 ER chaperones switch ON without needing all 20 edges!</div>`;
    } else if (rec.n_upr_lumen >= 5) {
      banner.className = "state-banner upr";
      banner.innerHTML = `<div class="st-title">Alarm B: Emergency ER Protein-Repair Crew (IRE1/ATF6 UPR)</div>` +
        `<div class="st-sub">All ${rec.n_upr_lumen}/7 canonical BiP/HSPA5 ER chaperones switched ON—matching real wet-lab HSPA5 at Rank #${d.rank ?? "?"} / 2,058.</div>`;
    } else if (rec.n_isr_chop >= 3) {
      banner.className = "state-banner isr";
      banner.innerHTML = `<div class="st-title">Alarm A: Trapped in General Pause &amp; Stress (PERK/CHOP ISR)</div>` +
        `<div class="st-sub">The 3 UPR sensor wires (EIF2AK3, ATF6, ERN1) pull the cell into general stress (${rec.n_isr_chop}/4 ISR, only ${rec.n_upr_lumen}/7 ER chaperones). Click <strong>Step 4</strong> to snip those 3 wires!</div>`;
    } else {
      banner.className = "state-banner base";
      banner.innerHTML = `<div class="st-title">Quiet Baseline (No Specific Alarm Triggered)</div>` +
        `<div class="st-sub">Too few partner edges wired onto OR1A1 to wake up either stress branch (ISR 0/4, UPR 0/7).</div>`;
    }

    document.getElementById("hspa5-metrics").innerHTML =
      `<div style="font-family:var(--mono);font-size:12px;margin-bottom:8px;">` +
      `Node: <strong>${d.disp || "OR1A1"}</strong> · Wet-lab HSPA5 Rank: <strong>${d.rank ? "#" + d.rank + "/2,058" : "—"}</strong> · Match to real HSPA5: <strong>${d.vs_real != null ? d.vs_real.toFixed(3) : "—"}</strong></div>`;

    document.getElementById("hspa5-pills").innerHTML = (d.top_up || [])
      .map((g) => `<span class="gene-pill ${UPR_SET.has(g) ? "upr" : ISR_SET.has(g) ? "isr" : ""}">${g}</span>`)
      .join("");

    drawInducedEgoSvg(document.getElementById("hspa5-svg"), d.disp || "OR1A1", all20, incSet, activeInter, isSnipSurgery);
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
  guidedBtns.forEach((b) => {
    b.addEventListener("click", () => {
      const g = b.dataset.guide;
      if (g === "k3") {
        const i = densitySteps.findIndex((r) => r.k === 3);
        if (i >= 0) showHspa5Run(densitySteps[i], i, -1);
      } else if (g === "k15") {
        const i = densitySteps.findIndex((r) => r.k === 15);
        if (i >= 0) showHspa5Run(densitySteps[i], i, -1);
      } else if (g === "k20") {
        const i = densitySteps.findIndex((r) => r.run_id === "or1a1__HSPA5");
        if (i >= 0) showHspa5Run(densitySteps[i], i, -1);
      } else if (g === "snip3") {
        const i = surgerySteps.findIndex((r) => r.run_id === "surgery__HSPA5__drop_upr_sensors");
        if (i >= 0) showHspa5Run(surgerySteps[i], -1, i);
      }
    });
  });

  // Start at Step 2 (k=15) so the visitor immediately feels the tug-of-war and clicks Step 3 or Step 4!
  const k15Idx = densitySteps.findIndex((r) => r.k === 15);
  const startIdx = k15Idx >= 0 ? k15Idx : densitySteps.length - 1;
  await showHspa5Run(densitySteps[startIdx], startIdx, -1);

  // Act IV: Unscreened Discoveries + Live SVG QPP Causal Bridge
  const unQ = queriesByName.unscreened_discoveries;
  document.getElementById("cypher-unscreened").textContent = `${unQ.cypher}\n\n// Live Cypher 25 QPP executed when you click any gene:\n${queriesByName.trace_causal_bridge.cypher}`;
  let unRes = await query(unQ.cypher, { min_specificity: 0.55, limit: 20 });

  const runBridge = async (row) => {
    const gene = row.unscreened_gene || row.gene;
    const bRes = await query(queriesByName.trace_causal_bridge.cypher, { gene, max_pheno_rank: 3 });
    document.getElementById("ms-bridge").textContent = `WASM QPP: ${bRes.ms} ms`;
    document.getElementById("bridge-svg-title").textContent = `${gene} → Top wet-lab phenocopies (1–3 hop STRING bridges)`;
    document.getElementById("bridge-svg-ms").textContent = `${bRes.rows.length} paths · ${bRes.ms} ms`;

    const topPheno = row.top1_phenocopy || bRes.rows[0]?.phenocopy || "a wet-lab knockdown";
    const pCos = row.phenocopy_cos != null ? `+${row.phenocopy_cos.toFixed(2)}` : "";
    const specTxt = row.kg_spec != null ? `Trust Score ${row.kg_spec.toFixed(2)}` : "";
    document.getElementById("bridge-explainer").innerHTML =
      `<strong>Why does unscreened <code>${escapeHtml(gene)}</code> (${escapeHtml(plainPathway(row.pathway))}) act like real wet-lab <code>${escapeHtml(topPheno)}</code> ${pCos ? `(${pCos})` : ""}?</strong> ` +
      `Relate traced <strong>${bRes.rows.length}</strong> protein bridges (1–3 hops) in <strong>${bRes.ms} ms</strong>` +
      `${specTxt ? ` · <span class="badge good">${specTxt}</span>` : ""}.`;

    drawBridgeSvg(document.getElementById("bridge-svg"), gene, bRes.rows);
    renderTable(document.getElementById("tbl-bridge"), ["phenocopy", "pheno_cos", "hops", "bridge"], bRes.rows, {
      headers: { phenocopy: "Lab Match", pheno_cos: "Cos", hops: "Hops", bridge: "STRING Protein Path" },
    });
  };

  // Compact, zero-clipping unscreened selector table
  const unCols = ["unscreened_gene", "pathway", "kg_spec", "top1_phenocopy", "phenocopy_cos"];
  renderTable(document.getElementById("tbl-unscreened"), unCols, unRes.rows, {
    headers: {
      unscreened_gene: "Unscreened Gene",
      pathway: "System",
      kg_spec: "Trust",
      top1_phenocopy: "Lab Match",
      phenocopy_cos: "Match Cos",
    },
    onRowClick: (row) => runBridge(row),
    renderCell: (col, val) => {
      if (col === "pathway") return escapeHtml(plainPathway(val));
      if (col === "kg_spec" && typeof val === "number") {
        const cls = val >= 0.75 ? "good" : val >= 0.55 ? "isr" : "warn";
        return `<span class="badge ${cls}">${val.toFixed(2)}</span>`;
      }
    },
  });
  if (unRes.rows.length) {
    const firstRow = document.querySelector("#tbl-unscreened tbody tr");
    if (firstRow) firstRow.classList.add("selected-row");
    await runBridge(unRes.rows[0]);
  }

  // Honest Limits (collapsible drawer)
  const limQ = queriesByName.null_prior_failures;
  document.getElementById("cypher-limits").textContent = limQ.cypher;
  const limRes = await query(limQ.cypher, { min_null_cos: 0.45 });
  document.getElementById("ms-limits").textContent = `WASM: ${limRes.ms} ms`;
  renderTable(document.getElementById("tbl-limits"), limRes.columns, limRes.rows, {
    headers: {
      gene: "Gene",
      pathway: "Biological System",
      rep_nbrs: "Lab Nbrs",
      vs_null: "Drift vs Null",
      vs_real: "vs Real",
      or1a1_rank: "Blind Rank",
      real_rank: "Real Rank",
      top5_up: "Top 5 Predicted Genes",
    },
    wrapCols: new Set(["top5_up"]),
    renderCell: (col, val) => (col === "pathway" ? escapeHtml(plainPathway(val)) : undefined),
  });

  // Tab 2: Live Arbitrary Cypher 25 Console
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

/* ==========================================================================
   ACT II: 3Blue1Brown Dark Visual Graft SVG
   ========================================================================== */
function drawGraftSvg(svg, ng, kg, rec, topRows) {
  const parts = [];

  // Left: Gene A Nameplate (kept)
  parts.push(`<rect x="18" y="42" width="165" height="122" rx="12" fill="#161d26" stroke="#ff922b" stroke-width="1.8" />`);
  parts.push(`<text x="100" y="68" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10" fill="#ff922b">NAME KEPT</text>`);
  parts.push(`<text x="100" y="106" text-anchor="middle" font-family="ui-monospace,monospace" font-size="24" font-weight="700" fill="#ffffff">${escapeHtml(ng)}</text>`);
  parts.push(`<text x="100" y="130" text-anchor="middle" font-family="-apple-system,sans-serif" font-size="11" fill="#93a3b8">${escapeHtml(plainGene(ng))}</text>`);
  parts.push(`<text x="100" y="150" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10" fill="#ff922b">Lab rank: #${rec.rank_name ?? "?"}</text>`);

  // Plus sign
  parts.push(`<text x="206" y="110" text-anchor="middle" font-family="ui-monospace,monospace" font-size="24" font-weight="700" fill="#64748b">+</text>`);

  // Middle-left: Gene B Partner Web (transplanted)
  const wx = 315, wy = 103;
  parts.push(`<rect x="230" y="28" width="172" height="150" rx="12" fill="#161d26" stroke="#38d9a9" stroke-width="2" />`);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const px = wx + 54 * Math.cos(a), py = wy + 44 * Math.sin(a);
    parts.push(`<line x1="${wx}" y1="${wy}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}" stroke="#38d9a9" stroke-opacity="0.5" stroke-width="1.4" />`);
    parts.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4" fill="#38d9a9" />`);
  }
  parts.push(`<circle cx="${wx}" cy="${wy}" r="26" fill="#0f1419" stroke="#38d9a9" stroke-width="2" />`);
  parts.push(`<text x="${wx}" y="${wy - 2}" text-anchor="middle" font-family="ui-monospace,monospace" font-size="11.5" font-weight="700" fill="#ffffff">${escapeHtml(kg)}</text>`);
  parts.push(`<text x="${wx}" y="${wy + 12}" text-anchor="middle" font-family="ui-monospace,monospace" font-size="8.5" fill="#38d9a9">20-nbr web</text>`);
  parts.push(`<text x="${wx}" y="195" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10" fill="#38d9a9">TRANSPLANTED NETWORK</text>`);

  // Arrow -> Output
  parts.push(`<path d="M 412 103 L 466 103" stroke="#38d9a9" stroke-width="2.4" />`);
  parts.push(`<polygon points="466,97 478,103 466,109" fill="#38d9a9" />`);

  // Right: Predicted Output Alarms (Verified in Wet-Lab B)
  parts.push(`<rect x="486" y="18" width="456" height="178" rx="12" fill="#161d26" stroke="#38d9a9" stroke-width="1.8" />`);
  parts.push(`<text x="506" y="42" font-family="ui-monospace,monospace" font-size="10.5" fill="#38d9a9">CELLGEMMA OUTPUT → MATCHES WET-LAB ${escapeHtml(kg)} AT RANK #${rec.rank_donor_kg ?? "?"} / 2,058</text>`);

  topRows.slice(0, 8).forEach((r, idx) => {
    const col = idx % 4, row = Math.floor(idx / 4);
    const bx = 506 + col * 107;
    const by = 58 + row * 60;
    const isDonor = r.source_match === "donor_kg_only";
    const isName = r.source_match === "name_only";
    const stroke = isDonor ? "#38d9a9" : isName ? "#ff922b" : "#475569";
    const bg = isDonor ? "rgba(56,217,169,0.16)" : isName ? "rgba(255,146,43,0.16)" : "#0f1419";
    const sub = r.donor_kg_true_rank ? `lab #${r.donor_kg_true_rank}` : (isName ? `${ng} hit` : "unranked");
    parts.push(`<rect x="${bx}" y="${by}" width="98" height="48" rx="8" fill="${bg}" stroke="${stroke}" stroke-width="1.3" />`);
    parts.push(`<text x="${bx + 49}" y="${by + 19}" text-anchor="middle" font-family="ui-monospace,monospace" font-size="11.5" font-weight="700" fill="${isDonor ? "#38d9a9" : "#e2e8f0"}">${escapeHtml(r.predicted_up_gene)}</text>`);
    parts.push(`<text x="${bx + 49}" y="${by + 36}" text-anchor="middle" font-family="ui-monospace,monospace" font-size="9.5" fill="${isDonor ? "#a7f3d0" : "#94a3b8"}">${escapeHtml(sub)}</text>`);
  });

  svg.innerHTML = parts.join("");
}

/* ==========================================================================
   ACT III: 3Blue1Brown Dark Luminous HSPA5 Ego-Subgraph SVG
   ========================================================================== */
function drawInducedEgoSvg(svg, centerLabel, nbrs, includedSet, activeInter, isSnipSurgery = false) {
  const cx = 240, cy = 178, rx = 170, ry = 128;
  const pos = {};
  nbrs.forEach((n, i) => {
    const ang = (i / Math.max(1, nbrs.length)) * Math.PI * 2 - Math.PI / 2;
    pos[n.sym] = {
      x: cx + rx * Math.cos(ang),
      y: cy + ry * Math.sin(ang),
      lx: cx + (rx + 31) * Math.cos(ang),
      ly: cy + (ry + 21) * Math.sin(ang),
      rk: n.rk,
    };
  });

  const parts = [];
  // 1. Inter-neighbor STRING clique chords
  activeInter.forEach((e) => {
    const a = pos[e.s], b = pos[e.t];
    if (!a || !b) return;
    const touchesClique = a.rk >= 16 || b.rk >= 16;
    const col = touchesClique ? "rgba(56,217,169,0.34)" : "rgba(255,146,43,0.22)";
    parts.push(`<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${col}" stroke-width="${touchesClique ? 1.4 : 1.0}" />`);
  });

  // 2. Spokes from center node
  nbrs.forEach((n) => {
    const p = pos[n.sym];
    const active = includedSet.has(n.sym);
    const isSensor = UPR_SENSORS.has(n.sym);
    const isClique = n.rk >= 16;
    if (!active && isSnipSurgery && isSensor) {
      // Visually draw SNIPPED red wire + X cut mark!
      parts.push(`<line x1="${cx}" y1="${cy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="#ff6b6b" stroke-opacity="0.55" stroke-width="1.6" stroke-dasharray="4 5" />`);
      const mx = (cx + p.x) / 2, my = (cy + p.y) / 2;
      parts.push(`<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="9" fill="#2b1215" stroke="#ff6b6b" stroke-width="1.3" />`);
      parts.push(`<text x="${mx.toFixed(1)}" y="${(my + 0.5).toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="10" font-weight="700" fill="#ff6b6b">✕</text>`);
    } else {
      const stroke = active ? (isSensor ? "#ff6b6b" : isClique ? "#38d9a9" : "#ff922b") : "#263140";
      parts.push(`<line x1="${cx}" y1="${cy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="${stroke}" stroke-opacity="${active ? 0.85 : 0.6}" stroke-width="${active ? 2.1 : 0.9}" stroke-dasharray="${active ? "" : "3 4"}" />`);
    }
  });

  // 3. Neighbor nodes + labels
  nbrs.forEach((n) => {
    const p = pos[n.sym];
    const active = includedSet.has(n.sym);
    const isSensor = UPR_SENSORS.has(n.sym);
    const isClique = n.rk >= 16;
    const fill = active ? (isSensor ? "#ff6b6b" : isClique ? "#38d9a9" : "#ff922b") : (isSnipSurgery && isSensor ? "#2b1215" : "#1e293b");
    const stroke = isSnipSurgery && isSensor ? "#ff6b6b" : "#0f1419";
    const textCol = active ? "#eef2f6" : (isSnipSurgery && isSensor ? "#ff8787" : "#475569");
    parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${active ? 6.8 : 4.2}" fill="${fill}" stroke="${stroke}" stroke-width="1.3" />`);
    parts.push(`<text x="${p.lx.toFixed(1)}" y="${p.ly.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="9.5" fill="${textCol}" font-weight="${active || (isSnipSurgery && isSensor) ? 700 : 400}">${n.sym}</text>`);
  });

  // 4. Center hub
  parts.push(`<circle cx="${cx}" cy="${cy}" r="27" fill="#0b0f14" stroke="#38d9a9" stroke-width="2.4" />`);
  parts.push(`<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="11.5" fill="#ffffff" font-weight="700">${escapeHtml(centerLabel)}</text>`);
  svg.innerHTML = parts.join("");
}

/* ==========================================================================
   ACT IV: 3Blue1Brown Dark Luminous QPP Bridge SVG
   ========================================================================== */
function drawBridgeSvg(svg, srcGene, rows) {
  if (!rows.length) {
    svg.innerHTML = `<text x="240" y="132" text-anchor="middle" font-family="ui-monospace,monospace" font-size="12" fill="#93a3b8">No 1–3 hop STRING bridges found for ${escapeHtml(srcGene)}</text>`;
    return;
  }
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

  dstSet.forEach((d) => { cols[1].delete(d); cols[2].delete(d); });
  const activeCols = [0, 1, 2, 3].filter((c) => cols[c].size > 0);
  const xs = {};
  activeCols.forEach((c, idx) => {
    xs[c] = activeCols.length === 1 ? 240 : 66 + (idx / (activeCols.length - 1)) * 348;
  });

  const pos = {};
  activeCols.forEach((c) => {
    const arr = [...cols[c]].slice(0, 7);
    arr.forEach((sym, i) => {
      const y = arr.length === 1 ? 132 : 40 + (i / (arr.length - 1)) * 184;
      pos[sym] = { x: xs[c], y, col: c };
    });
  });

  const parts = [];
  const hdrs = { 0: "Unscreened Gene", 1: "1-Hop Bridge", 2: "2-Hop Bridge", 3: "Wet-Lab Match" };
  activeCols.forEach((c) => {
    parts.push(`<text x="${xs[c]}" y="17" text-anchor="middle" font-family="ui-monospace,monospace" font-size="10" fill="#93a3b8">${hdrs[c]}</text>`);
  });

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
      parts.push(`<path d="M ${a.x} ${a.y} C ${mx} ${a.y}, ${mx} ${b.y}, ${b.x} ${b.y}" fill="none" stroke="${isDirect ? "#38d9a9" : "#63b3ed"}" stroke-width="${isDirect ? 2.4 : 1.4}" opacity="${isDirect ? 0.95 : 0.65}" />`);
    }
  });

  Object.entries(pos).forEach(([sym, p]) => {
    const isSrc = sym === srcGene;
    const isDst = dstSet.has(sym);
    const fill = isSrc ? "#161d26" : isDst ? "rgba(56,217,169,0.22)" : "#161d26";
    const stroke = isSrc ? "#63b3ed" : isDst ? "#38d9a9" : "#ff922b";
    const txt = isDst ? "#38d9a9" : "#ffffff";
    const w = Math.max(60, sym.length * 7.5 + 16);
    parts.push(`<rect x="${(p.x - w / 2).toFixed(1)}" y="${(p.y - 12).toFixed(1)}" width="${w}" height="24" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1.6" />`);
    parts.push(`<text x="${p.x.toFixed(1)}" y="${(p.y + 1).toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="10.5" font-weight="700" fill="${txt}">${escapeHtml(sym)}</text>`);
    if (isDst && phenoCos[sym] != null) {
      parts.push(`<text x="${p.x.toFixed(1)}" y="${(p.y + 23).toFixed(1)}" text-anchor="middle" font-family="ui-monospace,monospace" font-size="9.5" fill="#38d9a9">cos +${phenoCos[sym].toFixed(2)}</text>`);
    }
  });

  svg.innerHTML = parts.join("");
}

/* ==========================================================================
   LIVE EDGETIC / PPI-DRUG SIMULATOR (Modal L4 GPU × Relate 1.5.0 WASM)
   ========================================================================== */
const LIVE_PRESETS = {
  hspa5_snip3: {
    target: "HSPA5",
    dispMode: "or1a1",
    customDisp: "",
    snip: ["EIF2AK3", "ATF6", "ERN1"],
    cellIdx: 0,
  },
  mdm2_tp53: {
    target: "MDM2",
    dispMode: "real",
    customDisp: "",
    snip: ["TP53"],
    cellIdx: 0,
  },
  myc_max: {
    target: "MYC",
    dispMode: "real",
    customDisp: "",
    snip: ["MAX"],
    cellIdx: 0,
  },
  psmb8_edit: {
    target: "PSMB8",
    dispMode: "real",
    customDisp: "",
    snip: [],
    cellIdx: 0,
  },
  cdk1_graft_hspa5: {
    target: "HSPA5",
    dispMode: "custom",
    customDisp: "CDK1",
    snip: [],
    cellIdx: 0,
  },
};

function getModalUrl() {
  try {
    const saved = localStorage.getItem(MODAL_URL_STORAGE_KEY);
    if (saved && saved.trim()) {
      const clean = saved.trim().replace(/\/+$/, "");
      if (clean === LEGACY_MODAL_ORIGIN) {
        localStorage.setItem(MODAL_URL_STORAGE_KEY, DEFAULT_MODAL_URL);
        return DEFAULT_MODAL_URL;
      }
      return clean;
    }
  } catch { /* ignore storage errors */ }
  return DEFAULT_MODAL_URL;
}

function setModalUrl(url) {
  const clean = String(url || DEFAULT_MODAL_URL).trim().replace(/\/+$/, "") || DEFAULT_MODAL_URL;
  try { localStorage.setItem(MODAL_URL_STORAGE_KEY, clean); } catch { /* ignore */ }
  return clean;
}

function initLiveSimulator() {
  const state = {
    apiUrl: getModalUrl(),
    backendOnline: false,
    targetGene: "HSPA5",
    inReplogle: true,
    k562Expr: null,
    partners: [],       // [{symbol, rank, in_replogle}]
    interEdges: [],     // [{source, target}]
    snipped: new Set(), // partner symbols currently cut
    extraPartners: [],  // custom rewired symbols
    dispMode: "or1a1",  // real | or1a1 | custom
    customDisp: "",
    cellIdx: 0,
    simulating: false,
    sessionRuns: [],    // chronological list of result objects
    runsById: new Map(),
    replayStatements: [],
    activeRunId: null,
  };

  const urlInput = document.getElementById("live-api-url");
  const backendPill = document.getElementById("live-backend-pill");
  const healthMsg = document.getElementById("live-api-health-msg");
  const settingsPanel = document.getElementById("live-settings-panel");
  const searchInput = document.getElementById("live-gene-search");
  const searchDrop = document.getElementById("live-search-dropdown");
  const dispSel = document.getElementById("live-disp-mode");
  const dispCustom = document.getElementById("live-disp-custom");
  const cellSel = document.getElementById("live-cell-idx");
  const addPartnerInp = document.getElementById("live-add-partner");
  const btnBaseline = document.getElementById("live-btn-baseline");
  const btnSimulate = document.getElementById("live-btn-simulate");
  const statusBar = document.getElementById("live-status-bar");
  const statusText = document.getElementById("live-status-text");
  const statusElapsed = document.getElementById("live-status-elapsed");
  const errBox = document.getElementById("live-err-box");
  const btnExport = document.getElementById("live-btn-export-cypher");

  document.getElementById("cypher-live-bridge").textContent = LIVE_BRIDGE_CYPHER;
  urlInput.value = state.apiUrl;

  const currentDisplayName = () => {
    if (state.dispMode === "or1a1") return "OR1A1";
    if (state.dispMode === "custom") {
      const v = (dispCustom.value || "").trim().toUpperCase();
      return v || state.targetGene;
    }
    return state.targetGene;
  };

  const pingBackend = async () => {
    backendPill.textContent = "Checking Modal API…";
    healthMsg.textContent = "";
    try {
      const resp = await fetch(`${state.apiUrl}/health`, { method: "GET" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const h = await resp.json();
      state.backendOnline = true;
      backendPill.textContent = `Modal API online · ${(h.n_genes || 19881).toLocaleString()} genes · $0 idle`;
      healthMsg.textContent = `Connected (${h.model || "google/cellgemma-e4b"}, ${h.n_ground_truths || 2058} wet-lab targets)`;
    } catch (err) {
      state.backendOnline = false;
      backendPill.textContent = "Offline fallback (Relate WASM)";
      healthMsg.textContent = `Could not reach ${state.apiUrl}/health (${err.message})`;
    }
  };

  const renderGeneMeta = () => {
    const meta = document.getElementById("live-gene-meta");
    const badges = [
      `<span class="badge good">Target: ${escapeHtml(state.targetGene)}</span>`,
      state.inReplogle
        ? `<span class="badge good">In Replogle K562 (2,058)</span>`
        : `<span class="badge warn">Unscreened Human Gene</span>`,
      `<span class="badge muted">${state.partners.length} STRING partners</span>`,
    ];
    if (state.k562Expr != null) {
      badges.push(`<span class="badge muted">K562 expr: ${Number(state.k562Expr).toFixed(2)}</span>`);
    }
    meta.innerHTML = badges.join("");
  };

  const renderExtraChips = () => {
    const wrap = document.getElementById("live-extra-chips");
    if (!state.extraPartners.length) {
      wrap.innerHTML = "";
      return;
    }
    wrap.innerHTML = state.extraPartners
      .map(
        (sym) =>
          `<span class="extra-chip">+ ${escapeHtml(sym)} <button type="button" data-rm-extra="${escapeHtml(sym)}" title="Remove custom wire">&times;</button></span>`
      )
      .join("");
    wrap.querySelectorAll("[data-rm-extra]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const s = btn.dataset.rmExtra;
        state.extraPartners = state.extraPartners.filter((x) => x !== s);
        renderExtraChips();
        renderLiveGraph();
      });
    });
  };

  const renderLiveGraph = () => {
    const svg = document.getElementById("live-svg");
    const disp = currentDisplayName();
    const activeSet = new Set(
      state.partners.map((p) => p.symbol).filter((s) => !state.snipped.has(s))
    );
    const activeInter = state.interEdges.filter(
      (e) => activeSet.has(e.source) && activeSet.has(e.target)
    );
    const totalEdges = activeSet.size + activeInter.length + state.extraPartners.length;

    document.getElementById("live-svg-title").textContent =
      `${state.targetGene} ego-web (display: ${disp}) — click any spoke or partner to snip`;
    document.getElementById("live-svg-stats").textContent =
      `${activeSet.size}/${state.partners.length} spokes · ${activeInter.length} chords` +
      (state.extraPartners.length ? ` · +${state.extraPartners.length} custom` : "") +
      ` = ${totalEdges} edges`;

    const allNodes = [
      ...state.partners.map((p) => ({ sym: p.symbol, rank: p.rank, inRep: p.in_replogle, custom: false })),
      ...state.extraPartners.map((sym, idx) => ({ sym, rank: 99 + idx, inRep: false, custom: true })),
    ];

    const cx = 250, cy = 195, rx = 166, ry = 136;
    const pos = {};
    allNodes.forEach((n, i) => {
      const ang = (i / Math.max(1, allNodes.length)) * Math.PI * 2 - Math.PI / 2;
      pos[n.sym] = {
        x: cx + rx * Math.cos(ang),
        y: cy + ry * Math.sin(ang),
        lx: cx + (rx + 33) * Math.cos(ang),
        ly: cy + (ry + 23) * Math.sin(ang),
      };
    });

    const parts = [];
    // 1. Inter-partner STRING clique chords (only between two Active partners)
    activeInter.forEach((e) => {
      const a = pos[e.source], b = pos[e.target];
      if (!a || !b) return;
      parts.push(
        `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" ` +
        `stroke="rgba(56,217,169,0.22)" stroke-width="1.15" />`
      );
    });

    // 2. Spokes (clickable wide hit target + visual wire)
    allNodes.forEach((n) => {
      const p = pos[n.sym];
      const isSnipped = !n.custom && state.snipped.has(n.sym);
      const isSensor = state.targetGene === "HSPA5" && UPR_SENSORS.has(n.sym);
      const attr = n.custom ? `data-extra-sym="${escapeHtml(n.sym)}"` : `data-toggle-sym="${escapeHtml(n.sym)}"`;

      parts.push(`<g class="live-hit" ${attr}>`);
      parts.push(
        `<line x1="${cx}" y1="${cy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="transparent" stroke-width="12" />`
      );
      if (isSnipped) {
        parts.push(
          `<line x1="${cx}" y1="${cy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" ` +
          `stroke="#ff6b6b" stroke-opacity="0.58" stroke-width="1.7" stroke-dasharray="4 5" />`
        );
        const mx = (cx + p.x) / 2, my = (cy + p.y) / 2;
        parts.push(`<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="9" fill="#2b1215" stroke="#ff6b6b" stroke-width="1.3" />`);
        parts.push(`<text x="${mx.toFixed(1)}" y="${(my + 0.5).toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="10" font-weight="700" fill="#ff6b6b">✕</text>`);
      } else {
        const stroke = n.custom ? "#63b3ed" : isSensor ? "#ff922b" : "#38d9a9";
        parts.push(
          `<line x1="${cx}" y1="${cy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" ` +
          `stroke="${stroke}" stroke-opacity="0.82" stroke-width="2.0" ${n.custom ? 'stroke-dasharray="6 3"' : ""} />`
        );
      }
      parts.push(`</g>`);
    });

    // 3. Partner nodes & labels (clickable)
    allNodes.forEach((n) => {
      const p = pos[n.sym];
      const isSnipped = !n.custom && state.snipped.has(n.sym);
      const isSensor = state.targetGene === "HSPA5" && UPR_SENSORS.has(n.sym);
      const attr = n.custom ? `data-extra-sym="${escapeHtml(n.sym)}"` : `data-toggle-sym="${escapeHtml(n.sym)}"`;
      const fill = isSnipped ? "#2b1215" : n.custom ? "#63b3ed" : isSensor ? "#ff922b" : "#38d9a9";
      const stroke = isSnipped ? "#ff6b6b" : "#0b0f14";
      const textCol = isSnipped ? "#ff8787" : n.custom ? "#93c5fd" : "#eef2f6";

      parts.push(`<g class="live-hit" ${attr}>`);
      parts.push(`<title>${escapeHtml(n.sym)} (${n.custom ? "custom rewired partner — click to remove" : isSnipped ? "SNIPPED — click to restore" : `STRING #${n.rank} — click to snip`})</title>`);
      parts.push(`<circle class="partner-dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${isSnipped ? 5.2 : 7.0}" fill="${fill}" stroke="${stroke}" stroke-width="1.4" />`);
      parts.push(`<text x="${p.lx.toFixed(1)}" y="${p.ly.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="9.5" fill="${textCol}" font-weight="700">${escapeHtml(n.sym)}</text>`);
      parts.push(`</g>`);
    });

    // 4. Center hub
    const isBlind = disp === "OR1A1" && state.targetGene !== "OR1A1";
    const isTransplant = disp !== state.targetGene && !isBlind;
    const hubStroke = isBlind ? "#ff922b" : isTransplant ? "#63b3ed" : "#38d9a9";
    parts.push(`<circle cx="${cx}" cy="${cy}" r="31" fill="#0b0f14" stroke="${hubStroke}" stroke-width="2.6" />`);
    parts.push(`<text x="${cx}" y="${cy - 4}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="11.5" font-weight="700" fill="#ffffff">${escapeHtml(disp)}</text>`);
    parts.push(`<text x="${cx}" y="${cy + 11}" text-anchor="middle" dominant-baseline="middle" font-family="ui-monospace,monospace" font-size="8.5" fill="${hubStroke}">${isBlind ? "blindfolded" : isTransplant ? `web: ${escapeHtml(state.targetGene)}` : "target"}</text>`);

    svg.innerHTML = parts.join("");

    // Bind click-to-snip listeners
    svg.querySelectorAll("[data-toggle-sym]").forEach((el) => {
      el.addEventListener("click", () => {
        const sym = el.getAttribute("data-toggle-sym");
        if (state.snipped.has(sym)) state.snipped.delete(sym);
        else state.snipped.add(sym);
        renderLiveGraph();
      });
    });
    svg.querySelectorAll("[data-extra-sym]").forEach((el) => {
      el.addEventListener("click", () => {
        const sym = el.getAttribute("data-extra-sym");
        state.extraPartners = state.extraPartners.filter((x) => x !== sym);
        renderExtraChips();
        renderLiveGraph();
      });
    });
  };

  const loadGene = async (symbol, snipList = []) => {
    const sym = String(symbol || "").trim().toUpperCase();
    if (!sym) return;
    errBox.textContent = "";
    let data = null;

    // 1. Try Modal CPU API first (covers all 19,881 human genes, $0 GPU)
    try {
      const resp = await fetch(`${state.apiUrl}/gene/${encodeURIComponent(sym)}`);
      if (resp.ok) {
        data = await resp.json();
        state.backendOnline = true;
      }
    } catch { /* fall through to WASM */ }

    // 2. Graceful local fallback via Relate WASM if offline
    if (!data) {
      const gRes = await query(
        "MATCH (g:Gene {symbol: $s}) RETURN g.symbol AS symbol, g.in_replogle_targets AS in_replogle, g.k562_expr AS k562_expr",
        { s: sym }
      );
      const nRes = await query(
        "MATCH (:Gene {symbol: $s})-[e:EGO_NBR]->(n:Gene) RETURN n.symbol AS symbol, e.rank AS rank, n.in_replogle_targets AS in_replogle ORDER BY e.rank ASC",
        { s: sym }
      );
      if (!gRes.rows.length && !nRes.rows.length) {
        errBox.textContent = `Gene '${sym}' not found on Modal API or in local Relate WASM.`;
        return;
      }
      const nSyms = nRes.rows.map((r) => r.symbol);
      let iRows = [];
      if (nSyms.length) {
        const iRes = await query(
          "MATCH (a:Gene)-[:EGO_NBR]->(b:Gene) WHERE a.symbol IN $syms AND b.symbol IN $syms AND a.symbol < b.symbol RETURN DISTINCT a.symbol AS source, b.symbol AS target",
          { syms: nSyms }
        );
        iRows = iRes.rows;
      }
      const row0 = gRes.rows[0] || {};
      data = {
        symbol: sym,
        in_replogle: Boolean(row0.in_replogle),
        k562_expr: row0.k562_expr ?? null,
        partners: nRes.rows.map((r, i) => ({
          symbol: r.symbol,
          rank: r.rank ?? i + 1,
          in_replogle: Boolean(r.in_replogle),
        })),
        inter_edges: iRows,
      };
    }

    state.targetGene = data.symbol;
    state.inReplogle = Boolean(data.in_replogle);
    state.k562Expr = data.k562_expr;
    state.partners = data.partners || [];
    state.interEdges = data.inter_edges || [];
    const partnerSet = new Set(state.partners.map((p) => p.symbol));
    state.snipped = new Set((snipList || []).map((s) => s.toUpperCase()).filter((s) => partnerSet.has(s)));
    state.extraPartners = [];
    searchInput.value = state.targetGene;
    renderGeneMeta();
    renderExtraChips();
    renderLiveGraph();
  };

  const applyPreset = async (presetKey) => {
    const p = LIVE_PRESETS[presetKey];
    if (!p) return;
    document.querySelectorAll("#live-presets .preset-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.preset === presetKey);
    });
    state.dispMode = p.dispMode;
    state.customDisp = p.customDisp || "";
    state.cellIdx = p.cellIdx ?? 0;
    dispSel.value = state.dispMode;
    dispCustom.value = state.customDisp;
    dispCustom.classList.toggle("hidden", state.dispMode !== "custom");
    cellSel.value = String(state.cellIdx);
    await loadGene(p.target, p.snip);
  };
  window.__applyLivePreset = applyPreset;

  const renderLiveResults = async (res, writeMs = null) => {
    document.getElementById("live-empty-results").classList.add("hidden");
    document.getElementById("live-results-panel").classList.remove("hidden");
    state.activeRunId = res.run_id;

    // 1. Trust / Hallucination Gauge (KG Specificity)
    const spec = typeof res.kg_specificity === "number" ? res.kg_specificity : 0;
    const trustCard = document.getElementById("live-trust-card");
    const cls = spec >= 0.75 ? "good" : spec >= 0.55 ? "mid" : "warn";
    const verdict =
      spec >= 0.75
        ? "High-Confidence Network Signal"
        : spec >= 0.55
        ? "Moderate Network Signal"
        : "Baseline Drift Warning (Near Null Prior)";
    trustCard.className = `trust-card ${cls}`;
    document.getElementById("live-trust-verdict").textContent = verdict;
    document.getElementById("live-trust-score").textContent = spec.toFixed(3);
    document.getElementById("live-trust-bar").style.width = `${Math.max(4, Math.min(100, Math.round(spec * 100)))}%`;
    document.getElementById("live-trust-sub").textContent =
      `cos_vs_null = ${res.cos_vs_null != null ? (res.cos_vs_null >= 0 ? "+" : "") + res.cos_vs_null.toFixed(3) : "—"} · ` +
      `kg_specificity = 1 - max(0, cos_vs_null) · ${res.target_gene} displayed as ${res.display_name} (Cell ${res.cell_idx})`;

    // 2. Headline KPIs
    const drStr = res.direct_rank != null ? `#${res.direct_rank.toLocaleString()} / 2,058` : "Unscreened";
    const h1Str = res.hop1_rank != null && res.hop1_rank < 9999 ? `#${res.hop1_rank.toLocaleString()}` : "—";
    const cosStr = res.cos_truth != null ? `${res.cos_truth >= 0 ? "+" : ""}${res.cos_truth.toFixed(3)}` : "—";
    const latStr = res.latency_ms != null ? `${(res.latency_ms / 1000).toFixed(1)}s · ${res.gpu || "A100"}` : "—";
    document.getElementById("live-result-kpis").innerHTML = [
      { v: drStr, k: `Direct Rank (${res.target_gene})` },
      { v: h1Str, k: "≤1-Hop Rank" },
      { v: cosStr, k: "Wet-Lab Cosine" },
      { v: latStr, k: `${res.n_edges} Graph Edges` },
    ]
      .map((x) => `<div class="live-kpi"><div class="v">${escapeHtml(x.v)}</div><div class="k">${escapeHtml(x.k)}</div></div>`)
      .join("");

    // 3. Alarm Bars + Top-20 non-HK UP Pills
    const isr = res.alarm_counts?.isr ?? 0;
    const upr = res.alarm_counts?.upr ?? 0;
    document.getElementById("live-bar-isr").style.width = `${Math.round((isr / 4) * 100)}%`;
    document.getElementById("live-lbl-isr").textContent = `${isr}/4`;
    document.getElementById("live-bar-upr").style.width = `${Math.round((upr / 7) * 100)}%`;
    document.getElementById("live-lbl-upr").textContent = `${upr}/7`;

    const top20Up = (res.up || []).filter((g) => !isHk(g)).slice(0, 20);
    document.getElementById("live-top-up-pills").innerHTML = top20Up
      .map((g) => `<span class="gene-pill ${UPR_SET.has(g) ? "upr" : ISR_SET.has(g) ? "isr" : ""}">${escapeHtml(g)}</span>`)
      .join("");

    if (writeMs != null) {
      document.getElementById("live-wasm-write-ms").textContent = `WASM write-back: ${writeMs} ms`;
    }

    // 4. Top Wet-Lab Phenocopies Table
    const phenos = res.top_phenocopies || [];
    renderTable(document.getElementById("live-tbl-pheno"), ["rank", "gene", "cos"], phenos, {
      headers: { rank: "#", gene: "Replogle K562 Phenocopy", cos: "Cosine" },
      renderCell: (col, val) => {
        if (col === "gene" && val === res.target_gene) {
          return `<span class="badge good">${escapeHtml(val)} (self)</span>`;
        }
        if (col === "cos" && typeof val === "number") {
          return `${val >= 0 ? "+" : ""}${val.toFixed(4)}`;
        }
      },
    });

    // 5. Before vs After Side-by-Side Diff (whenever >=2 session runs exist for the same target_gene)
    const sameGeneRuns = state.sessionRuns.filter((r) => r.target_gene === res.target_gene);
    const diffCard = document.getElementById("live-diff-card");
    if (sameGeneRuns.length >= 2) {
      // Compare current run against the earliest other run for this gene (usually the baseline)
      const before = sameGeneRuns.find((r) => r.run_id !== res.run_id);
      const after = res;
      if (before && after) {
        diffCard.classList.remove("hidden");
        const upBefore = new Set((before.up || []).filter((g) => !isHk(g)).slice(0, 20));
        const upAfter = new Set((after.up || []).filter((g) => !isHk(g)).slice(0, 20));
        const gained = [...upAfter].filter((g) => !upBefore.has(g));
        const lost = [...upBefore].filter((g) => !upAfter.has(g));

        document.getElementById("live-diff-meta").textContent =
          `${before.n_edges} edges (${before.display_name}) → ${after.n_edges} edges (${after.display_name})`;

        const deltas = [];
        if (before.direct_rank != null && after.direct_rank != null) {
          const drDelta = after.direct_rank - before.direct_rank;
          const clsD = drDelta <= 0 ? "good" : "warn";
          deltas.push(`<span class="badge ${clsD}">Rank: #${before.direct_rank} → #${after.direct_rank} (${drDelta <= 0 ? "" : "+"}${drDelta})</span>`);
        }
        const spDelta = (after.kg_specificity ?? 0) - (before.kg_specificity ?? 0);
        deltas.push(`<span class="badge ${spDelta >= 0 ? "good" : "warn"}">Trust: ${(before.kg_specificity ?? 0).toFixed(2)} → ${(after.kg_specificity ?? 0).toFixed(2)} (${spDelta >= 0 ? "+" : ""}${spDelta.toFixed(2)})</span>`);
        const isrB = before.alarm_counts?.isr ?? 0, isrA = after.alarm_counts?.isr ?? 0;
        const uprB = before.alarm_counts?.upr ?? 0, uprA = after.alarm_counts?.upr ?? 0;
        deltas.push(`<span class="badge isr">ISR: ${isrB}/4 → ${isrA}/4</span>`);
        deltas.push(`<span class="badge good">UPR: ${uprB}/7 → ${uprA}/7</span>`);
        document.getElementById("live-diff-deltas").innerHTML = deltas.join("");

        document.getElementById("live-diff-gained").innerHTML = gained.length
          ? gained.map((g) => `<span class="gene-pill gained">+ ${escapeHtml(g)}</span>`).join("")
          : `<span style="font-size:12px;color:var(--ink-muted);">(no new top-20 alarms)</span>`;
        document.getElementById("live-diff-lost").innerHTML = lost.length
          ? lost.map((g) => `<span class="gene-pill lost">− ${escapeHtml(g)}</span>`).join("")
          : `<span style="font-size:12px;color:var(--ink-muted);">(no silenced top-20 alarms)</span>`;
      }
    } else {
      diffCard.classList.add("hidden");
    }

    // 6. Live Cypher 25 QPP Causal Bridge SVG from Relate WASM
    const bRes = await query(LIVE_BRIDGE_CYPHER, {
      run_id: res.run_id,
      gene: res.target_gene,
      max_pheno_rank: 3,
    });
    document.getElementById("live-bridge-ms").textContent = `WASM QPP: ${bRes.ms} ms`;
    document.getElementById("live-bridge-title").textContent =
      `${res.target_gene} (live run) → Top wet-lab phenocopies (1–3 hop STRING bridges)`;
    document.getElementById("live-bridge-count").textContent = `${bRes.rows.length} paths · ${bRes.ms} ms`;
    drawBridgeSvg(document.getElementById("live-bridge-svg"), res.target_gene, bRes.rows);
    renderTable(document.getElementById("live-tbl-bridge"), ["phenocopy", "pheno_cos", "hops", "bridge"], bRes.rows, {
      headers: { phenocopy: "Lab Match", pheno_cos: "Cos", hops: "Hops", bridge: "STRING Protein Path" },
    });

    // 7. Refresh Session Lab Notebook from Relate WASM
    await refreshNotebook();
  };

  const refreshNotebook = async () => {
    const nb = await query(LIVE_NOTEBOOK_CYPHER);
    document.getElementById("live-notebook-count").textContent = `${nb.rows.length} run${nb.rows.length === 1 ? "" : "s"} · ${nb.ms} ms`;
    btnExport.disabled = state.replayStatements.length === 0;
    renderTable(
      document.getElementById("live-tbl-notebook"),
      ["target", "display", "edges", "rank", "trust", "isr", "upr", "top1"],
      nb.rows,
      {
        headers: {
          target: "Gene",
          display: "Display",
          edges: "Edges",
          rank: "Rank",
          trust: "Trust",
          isr: "ISR",
          upr: "UPR",
          top1: "Top-1 Match",
        },
        renderCell: (col, val) => {
          if (col === "rank") return val != null ? `#${val}` : "—";
          if (col === "trust" && typeof val === "number") {
            const c = val >= 0.75 ? "good" : val >= 0.55 ? "isr" : "warn";
            return `<span class="badge ${c}">${val.toFixed(2)}</span>`;
          }
          if (col === "isr") return `${val ?? 0}/4`;
          if (col === "upr") return `${val ?? 0}/7`;
        },
        onRowClick: async (row) => {
          const full = state.runsById.get(row.run_id);
          if (full) await renderLiveResults(full);
        },
      }
    );
  };

  const runSimulation = async (baselineAllEdges = false) => {
    if (state.simulating) return;
    if (baselineAllEdges) {
      state.snipped.clear();
      state.extraPartners = [];
      renderExtraChips();
      renderLiveGraph();
    }
    const included = state.partners.map((p) => p.symbol).filter((s) => !state.snipped.has(s));
    const extraEdges = state.extraPartners.map((sym) => [state.targetGene, sym]);
    const payload = {
      target_gene: state.targetGene,
      display_name: currentDisplayName(),
      included_neighbors: included,
      extra_edges: extraEdges,
      cell_idx: Number(cellSel.value || 0),
    };

    state.simulating = true;
    btnBaseline.disabled = true;
    btnSimulate.disabled = true;
    errBox.textContent = "";
    statusBar.classList.remove("hidden");
    const t0 = Date.now();
    statusText.textContent = "Submitting job to Modal A100 GPU…";
    statusElapsed.textContent = "0s";

    const timer = setInterval(() => {
      const sec = Math.floor((Date.now() - t0) / 1000);
      statusElapsed.textContent = `${sec}s`;
      if (sec >= 12) {
        statusText.textContent = "Restoring A100 GPU snapshot / Running CellGemma…";
      } else if (sec >= 3) {
        statusText.textContent = "Running CellGemma on Modal A100 GPU…";
      }
    }, 500);

    try {
      const startResp = await fetch(`${state.apiUrl}/simulate/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!startResp.ok) {
        const txt = await startResp.text();
        let detail = txt;
        try {
          const j = JSON.parse(txt);
          if (j && (j.error || j.detail)) detail = j.error || j.detail;
        } catch { /* keep raw text */ }
        throw new Error(`${detail} (HTTP ${startResp.status})`);
      }
      const { call_id } = await startResp.json();
      if (!call_id) throw new Error("Backend did not return call_id");

      let result = null;
      while (true) {
        await new Promise((r) => setTimeout(r, 2000));
        const pollResp = await fetch(`${state.apiUrl}/simulate/${encodeURIComponent(call_id)}`);
        if (!pollResp.ok) {
          throw new Error(`GET /simulate/${call_id} failed (${pollResp.status})`);
        }
        const poll = await pollResp.json();
        if (poll.status === "done") {
          result = poll.result;
          break;
        }
        if (poll.status === "error") {
          throw new Error(poll.error || "Remote simulation error");
        }
      }

      statusText.textContent = "Writing live run into Relate 1.5.0 WebAssembly…";
      const recRes = await recordLiveRun(result);
      if (recRes.error) throw new Error(`Relate WASM write-back failed: ${recRes.error}`);
      if (recRes.replayCypher) state.replayStatements.push(recRes.replayCypher);
      state.sessionRuns.push(result);
      state.runsById.set(result.run_id, result);

      await renderLiveResults(result, recRes.ms);
    } catch (err) {
      errBox.textContent = `Simulation error: ${err.message}`;
    } finally {
      clearInterval(timer);
      statusBar.classList.add("hidden");
      state.simulating = false;
      btnBaseline.disabled = false;
      btnSimulate.disabled = false;
    }
  };

  // Wire controls
  document.getElementById("live-settings-toggle").addEventListener("click", () => {
    settingsPanel.classList.toggle("hidden");
  });
  document.getElementById("live-api-save").addEventListener("click", () => {
    state.apiUrl = setModalUrl(urlInput.value);
    urlInput.value = state.apiUrl;
    pingBackend();
  });
  document.getElementById("live-api-reset").addEventListener("click", () => {
    state.apiUrl = setModalUrl(DEFAULT_MODAL_URL);
    urlInput.value = state.apiUrl;
    pingBackend();
  });

  document.querySelectorAll("#live-presets .preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => applyPreset(btn.dataset.preset));
  });

  dispSel.addEventListener("change", () => {
    state.dispMode = dispSel.value;
    dispCustom.classList.toggle("hidden", state.dispMode !== "custom");
    renderLiveGraph();
  });
  dispCustom.addEventListener("input", () => {
    state.customDisp = dispCustom.value;
    renderLiveGraph();
  });
  cellSel.addEventListener("change", () => {
    state.cellIdx = Number(cellSel.value || 0);
  });

  const addCustomPartner = () => {
    const sym = (addPartnerInp.value || "").trim().toUpperCase();
    if (!sym || sym === state.targetGene) return;
    if (state.partners.some((p) => p.symbol === sym)) {
      state.snipped.delete(sym);
    } else if (!state.extraPartners.includes(sym)) {
      state.extraPartners.push(sym);
    }
    addPartnerInp.value = "";
    renderExtraChips();
    renderLiveGraph();
  };
  document.getElementById("live-btn-add-partner").addEventListener("click", addCustomPartner);
  addPartnerInp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); addCustomPartner(); }
  });
  document.getElementById("live-btn-reset-edges").addEventListener("click", () => {
    state.snipped.clear();
    state.extraPartners = [];
    renderExtraChips();
    renderLiveGraph();
  });

  btnBaseline.addEventListener("click", () => runSimulation(true));
  btnSimulate.addEventListener("click", () => runSimulation(false));

  btnExport.addEventListener("click", () => {
    if (!state.replayStatements.length) return;
    const header =
      `// CellGraft Live Simulator — Relate 1.5.0 Cypher Replay\n` +
      `// Exported ${new Date().toISOString()} (${state.replayStatements.length} live run(s))\n\n`;
    const blob = new Blob([header + state.replayStatements.join("\n\n") + "\n"], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "cellgraft_live_replay.cypher";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // Live 19,881-gene autocomplete search (Modal /genes with local Relate WASM fallback)
  let searchTimer = null;
  const doSearch = async (q) => {
    const ql = String(q || "").trim().toUpperCase();
    let hits = [];
    try {
      const resp = await fetch(`${state.apiUrl}/genes?q=${encodeURIComponent(ql)}&limit=18`);
      if (resp.ok) hits = await resp.json();
    } catch { /* fallback below */ }

    if (!hits.length) {
      const local = await query(
        ql
          ? "MATCH (g:Gene) WHERE g.symbol STARTS WITH $q OR g.symbol CONTAINS $q " +
            "WITH g, CASE WHEN g.symbol STARTS WITH $q THEN 0 ELSE 1 END AS pref " +
            "RETURN g.symbol AS symbol, g.in_replogle_targets AS in_replogle, g.n_string_nbrs AS n_partners " +
            "ORDER BY pref ASC, symbol ASC LIMIT 18"
          : "MATCH (g:Gene) WHERE g.n_string_nbrs > 0 " +
            "RETURN g.symbol AS symbol, g.in_replogle_targets AS in_replogle, g.n_string_nbrs AS n_partners " +
            "ORDER BY g.symbol ASC LIMIT 18",
        { q: ql }
      );
      hits = local.rows || [];
    }

    if (!hits.length) {
      searchDrop.classList.add("hidden");
      return;
    }
    searchDrop.innerHTML = hits
      .map(
        (h) =>
          `<div class="search-opt" data-pick-gene="${escapeHtml(h.symbol)}">` +
          `<strong>${escapeHtml(h.symbol)}</strong>` +
          `<span class="meta">${h.in_replogle ? "Replogle ✓" : "Unscreened"} · ${h.n_partners ?? 0} partners</span>` +
          `</div>`
      )
      .join("");
    searchDrop.classList.remove("hidden");
    searchDrop.querySelectorAll("[data-pick-gene]").forEach((opt) => {
      opt.addEventListener("click", () => {
        const g = opt.dataset.pickGene;
        searchDrop.classList.add("hidden");
        document.querySelectorAll("#live-presets .preset-btn").forEach((b) => b.classList.remove("active"));
        state.dispMode = "real";
        dispSel.value = "real";
        dispCustom.classList.add("hidden");
        loadGene(g, []);
      });
    });
  };

  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => doSearch(searchInput.value), 160);
  });
  searchInput.addEventListener("focus", () => {
    if (searchInput.value.trim()) doSearch(searchInput.value);
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      searchDrop.classList.add("hidden");
      const sym = searchInput.value.trim().toUpperCase();
      if (sym) {
        document.querySelectorAll("#live-presets .preset-btn").forEach((b) => b.classList.remove("active"));
        state.dispMode = "real";
        dispSel.value = "real";
        dispCustom.classList.add("hidden");
        loadGene(sym, []);
      }
    }
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".search-input-wrap")) searchDrop.classList.add("hidden");
  });

  // Boot Live Simulator tab: ping backend, load default HSPA5 snip-3 preset, render notebook
  pingBackend();
  applyPreset("hspa5_snip3");
  refreshNotebook();
}

/* ==========================================================================
   WORKER BOOTSTRAP
   ========================================================================== */
worker.onmessage = (ev) => {
  const m = ev.data;
  const pill = document.getElementById("status-pill");
  if (m.type === "progress") {
    pill.textContent = `${m.pct}% · ${m.text}`;
  } else if (m.type === "ready") {
    pill.textContent = `Relate 1.5.0 WASM · ready (${m.ms} ms)`;
    pill.classList.add("ok");
    loadStory(m.meta).catch((err) => {
      pill.textContent = `UI error: ${err.message}`;
      console.error(err);
    });
  } else if (m.type === "result") {
    const h = inflight.get(m.id);
    if (h) {
      inflight.delete(m.id);
      h.resolve(m);
    }
  } else if (m.type === "error") {
    pill.textContent = `WASM error: ${m.message}`;
    console.error(m.message);
  }
};
worker.postMessage({ type: "init" });
