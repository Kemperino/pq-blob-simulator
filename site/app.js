import { DEFAULTS, SCHEMES, CAPACITY, run, simulate, blobFeeWei, proofBytesPerDay } from "./model.js";

const $ = (id) => document.getElementById(id);
const SHARES = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100];
const COLORS = ["#3b5bdb", "#0ca678", "#f08c00", "#e8590c", "#ae3ec9", "#1098ad", "#d6336c", "#5c940d", "#7048e8", "#868e96", "#495057"];

const state = { ...DEFAULTS, share: 0.1, mode: "inline", overrides: {} };
let snap, net, charts = {};

const fmt = (x, d = 1) => (x == null || !isFinite(x) ? "–" : x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }));
const int = (x) => (x == null ? "–" : Math.round(x).toLocaleString("en-US"));
const usd = (wei) => (wei * net.ethUsd) / 1e18;
function money(x) {
  if (!isFinite(x)) return "unbounded";
  if (x >= 1) return "$" + fmt(x, 2);
  if (x >= 0.01) return "$" + fmt(x, 3);
  return "$" + x.toPrecision(2);
}
function mult(x) {
  if (!isFinite(x)) return "unbounded";
  if (x >= 1e4) return "×" + x.toExponential(1).replace("e+", "e");
  return "×" + fmt(x, x < 10 ? 2 : 0);
}
function wei(x) {
  if (!isFinite(x)) return "unbounded";
  return x >= 1e9 ? fmt(x / 1e9, 2) + " gwei" : fmt(x / 1e6, 2) + "M wei";
}

function chainInputs(share = null, mode = null) {
  return snap.chains.map((c) => {
    const o = state.overrides[c.key] || {};
    return {
      ...c,
      pqShare: share ?? o.pqShare ?? state.share,
      mode: mode ?? o.mode ?? state.mode,
    };
  });
}

function scenario(over = {}, share = null, mode = null) {
  return run(chainInputs(share, mode), { ...state, ...over }, net);
}

// The uniform PQ share at which inline signatures push demand to the target.
function shareAtTarget() {
  let lo = 0, hi = 1;
  if (scenario({}, 1, "inline").demand <= scenario().cap.target) return null;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    scenario({}, mid, "inline").demand > scenario().cap.target ? (hi = mid) : (lo = mid);
  }
  return lo;
}

function kpi(label, value, detail, cls = "") {
  return `<div class="kpi ${cls}"><div class="label">${label}</div><div class="value">${value}</div><div class="detail">${detail}</div></div>`;
}

function render() {
  const r = scenario();
  const { cap, eq, demand, pRef } = r;
  const pqTxS = r.rows.reduce((a, x) => a + x.pqTxPerDay, 0) / 86400;
  const userTxS = r.rows.reduce((a, x) => a + (x.blobsPerDay && !x.stateDiffs ? (x.txPerDay || 0) * x.userSignedShare : 0), 0) / 86400;
  const ratio = eq.price / pRef;
  const pricedOut = demand > cap.target ? 1 - cap.target / demand : 0;
  // Blob bytes of an average user transaction today, over the chains that post signatures to Ethereum blobs.
  const active = r.rows.filter((x) => x.blobsPerDay && !x.stateDiffs && x.txPerDay);
  const ecdsaBytes = active.reduce((a, x) => a + x.blobsPerDay * x.usableBytesPerBlob, 0) / active.reduce((a, x) => a + x.txPerDay, 0);
  const pqBytes = state.mode === "inline" ? r.perTxInline : state.aggPerTxDeltaBytes;
  $("kpis").innerHTML = [
    kpi("Blob demand", `${fmt(demand)} <small>blobs/block</small>`, `today ${fmt(net.baselineBlobsPerBlock)} · target ${cap.target} · max ${cap.max}`, demand > cap.target ? "warn" : "ok"),
    kpi("PQ transactions", `${fmt(pqTxS)}/s`, `of ${fmt(userTxS)} user tx/s on chains posting blobs`),
    kpi("Blob fee at equilibrium", mult(ratio), `${wei(pRef)} today → ${wei(eq.price)}`, ratio > 1.05 ? "warn" : ""),
    kpi("Demand priced out", `${fmt(pricedOut * 100, 0)}%`, pricedOut ? `${fmt(demand - cap.target)} blobs/block over target` : "fits under the target"),
    kpi("Blob fee per PQ tx", money(usd(blobFeeWei(ecdsaBytes + pqBytes, eq.price, 130044))), `at equilibrium · an ECDSA tx pays ${money(usd(blobFeeWei(ecdsaBytes, pRef, 130044)))} today`),
  ].join("");

  $("share-out").textContent = `${fmt(state.share * 100, 1)}%`;
  $("repeat-out").textContent = `${fmt(state.repeatShare * 100, 0)}%`;
  $("elasticity-out").textContent = fmt(state.elasticity, 2);
  $("interval-out").textContent = `${state.intervalSec} s`;
  document.querySelectorAll(".agg").forEach((el) => el.classList.toggle("off", state.mode !== "aggregated"));

  const s = shareAtTarget();
  const perChainProof = proofBytesPerDay(state) / 130044 / 7200;
  const breakEven = proofBytesPerDay(state) / r.perTxInline / 86400;
  $("hint").innerHTML = (s == null
    ? `Even 100% inline PQ stays under the target of ${cap.target}. `
    : `Inline signatures reach the target of ${cap.target} blobs at <b>${fmt(s * 100, 1)}% PQ adoption</b>. `) +
    `One inline PQ transaction adds ${int(r.perTxInline)} B, about ${fmt(r.perTxInline / ecdsaBytes, 0)}× a whole ECDSA transaction today. ` +
    `A proof every ${state.intervalSec} s costs a chain ${fmt(perChainProof, 2)} blobs per block (less for chains that post batches less often), so aggregation beats inline above about ${fmt(breakEven, 1)} PQ tx/s per chain.`;

  renderTable(r);
  renderCharts(r);
}

function renderTable(r) {
  const head = `<tr><th>Chain</th><th>Stack</th><th>Blobs/day</th><th>Blobs/block</th><th>Tx/day</th><th>Blob B/tx</th><th>PQ share</th><th>Mode</th><th>PQ tx/s</th><th>Added blobs/block</th><th>Sources</th></tr>`;
  const rows = r.rows.map((c) => {
    const o = state.overrides[c.key] || {};
    const inactive = !c.blobsPerDay || c.stateDiffs || !c.txPerDay;
    const why = !c.blobsPerDay ? "no Ethereum blobs" : c.stateDiffs ? "posts state diffs" : !c.txPerDay ? "no tx data yet" : "";
    return `<tr class="${inactive ? "inactive" : ""}">
      <td>${c.name}${why ? ` <span class="src">(${why})</span>` : ""}</td><td>${c.stack}</td>
      <td>${int(c.blobsPerDay)}</td><td>${fmt(c.baselineBlobsPerBlock, 2)}</td><td>${int(c.txPerDay)}</td><td>${int(c.baselineBytesPerTx)}</td>
      <td><input type="range" min="0" max="100" step="1" value="${Math.round(c.pqShare * 100)}" data-key="${c.key}" data-f="pqShare" ${inactive ? "disabled" : ""}> ${fmt(c.pqShare * 100, 0)}%${o.pqShare != null ? " *" : ""}</td>
      <td><select data-key="${c.key}" data-f="mode" ${inactive ? "disabled" : ""}>
        <option value="" ${o.mode ? "" : "selected"}>scenario</option>
        <option value="inline" ${o.mode === "inline" ? "selected" : ""}>inline</option>
        <option value="aggregated" ${o.mode === "aggregated" ? "selected" : ""}>aggregated</option>
        <option value="cheapest" ${o.mode === "cheapest" ? "selected" : ""}>cheapest</option></select>
        ${inactive ? "" : `<span class="src">${c.mode}</span>`}</td>
      <td>${fmt(c.pqTxPerDay / 86400, 1)}</td><td>${fmt(c.addedBlobsPerBlock, 2)}</td>
      <td class="src">${c.sources.blobs}; ${c.sources.tx}</td></tr>`;
  });
  if (r.sharedBlobsPerBlock) rows.push(`<tr><td>Shared aggregator</td><td>EIP-8288</td><td colspan="7"></td><td>${fmt(r.sharedBlobsPerBlock, 2)}</td><td></td></tr>`);
  rows.push(`<tr class="inactive"><td>Other submitters</td><td>unchanged</td><td>${int(net.otherBlobsPerDay)}</td><td>${fmt(net.otherBlobsPerDay / 7200, 2)}</td><td colspan="7"></td></tr>`);
  $("chains").innerHTML = head + rows.join("");
}

function line(label, data, color, extra = {}) {
  return { label, data, borderColor: color, backgroundColor: color, pointRadius: 0, borderWidth: 2, tension: 0.2, ...extra };
}

function chart(id, config) {
  if (charts[id]) {
    charts[id].data = config.data;
    charts[id].options = config.options;
    charts[id].update("none");
  } else charts[id] = new Chart($(id), config);
}

function renderCharts(r) {
  const cap = r.cap;
  const pts = (fn) => SHARES.map((s) => ({ x: s, y: fn(s / 100) }));
  const capLines = [
    line(`Target (${cap.target})`, pts(() => cap.target), "#868e96", { borderDash: [6, 4], borderWidth: 1.5 }),
    line(`Max (${cap.max})`, pts(() => cap.max), "#c2410c", { borderDash: [6, 4], borderWidth: 1.5 }),
  ];
  const xAxis = { type: "linear", min: 0, max: 100, title: { display: true, text: "PQ share of user transactions, %" } };
  chart("c-adoption", {
    type: "line",
    data: { datasets: [
      line("Inline signatures", pts((s) => scenario({}, s, "inline").demand), COLORS[0]),
      line(`Aggregated, proof per chain every ${state.intervalSec} s`, pts((s) => scenario({ sharedAggregator: false }, s, "aggregated").demand), COLORS[1]),
      line(`Aggregated, one shared proof every ${state.intervalSec} s`, pts((s) => scenario({ sharedAggregator: true }, s, "aggregated").demand), COLORS[2]),
      line("Cheapest per chain", pts((s) => scenario({ sharedAggregator: false }, s, "cheapest").demand), COLORS[4], { borderDash: [2, 2] }),
      ...capLines,
    ] },
    options: { animation: false, maintainAspectRatio: false, scales: { x: xAxis, y: { type: "logarithmic", title: { display: true, text: "blobs per block (log)" } } },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } } },
  });

  const shown = r.rows.filter((c) => c.blobsPerDay > 20).sort((a, b) => b.baselineBlobsPerBlock + b.addedBlobsPerBlock - a.baselineBlobsPerBlock - a.addedBlobsPerBlock);
  chart("c-chains", {
    type: "bar",
    data: { labels: shown.map((c) => c.name), datasets: [
      { label: "Today", data: shown.map((c) => c.baselineBlobsPerBlock), backgroundColor: "#3b5bdb" },
      { label: "Added by PQ", data: shown.map((c) => c.addedBlobsPerBlock), backgroundColor: "#a5b4fc" },
    ] },
    options: { animation: false, maintainAspectRatio: false, indexAxis: "y", scales: { x: { stacked: true, title: { display: true, text: "blobs per block" } }, y: { stacked: true } },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } } },
  });

  const sim = simulate({ demand: r.demand, target: cap.target, max: cap.max, updateFraction: cap.updateFraction, pRef: r.pRef, baseFeeWei: net.baseFeeWei, elasticity: state.elasticity, blocks: 600 });
  chart("c-path", {
    type: "line",
    data: { datasets: [
      line("Blob fee, × today", sim.price.map((p, i) => ({ x: (i * 12) / 60, y: p / r.pRef })), COLORS[3], { yAxisID: "y" }),
      line("Blobs included per block", sim.used.map((u, i) => ({ x: (i * 12) / 60, y: u })), COLORS[0], { yAxisID: "y1", borderWidth: 1.5 }),
    ] },
    options: { animation: false, maintainAspectRatio: false, scales: {
      x: { type: "linear", max: 120, title: { display: true, text: "minutes" } },
      y: Math.max(...sim.price) / r.pRef > 20
        ? { type: "logarithmic", position: "left", title: { display: true, text: "fee, × today (log)" } }
        : { type: "linear", position: "left", min: 0, title: { display: true, text: "fee, × today" } },
      y1: { position: "right", min: 0, max: cap.max + 2, grid: { drawOnChartArea: false }, title: { display: true, text: "blobs per block" } } },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } } },
  });

  const els = [0.25, 0.5, 1, 2];
  chart("c-fee", {
    type: "line",
    data: { datasets: els.map((e, i) => line(`elasticity ${e}`, pts((s) => {
      const x = scenario({ elasticity: e }, s);
      return Math.min(1e12, Math.max(1, x.eq.price / x.pRef));
    }), COLORS[i + 3], { borderWidth: e === state.elasticity ? 3 : 1.5 })) },
    options: { animation: false, maintainAspectRatio: false, scales: { x: xAxis, y: { type: "logarithmic", min: 1, title: { display: true, text: "fee, × today (log)" } } },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } } },
  });
}

function bind() {
  for (const [k, v] of Object.entries(SCHEMES)) $("scheme").add(new Option(`${v.label}: ${v.sigBytes.toLocaleString()} B`, k));
  for (const [k, v] of Object.entries(CAPACITY)) $("capacity").add(new Option(v.label, k));
  $("scheme").value = state.scheme;
  $("capacity").value = state.capacity;
  $("repeat").value = state.repeatShare * 100;
  $("elasticity").value = state.elasticity;
  $("interval").value = state.intervalSec;
  $("proof").value = state.proofBytes / 1000;
  $("share").value = state.share * 100;
  const on = (id, fn, ev = "input") => $(id).addEventListener(ev, (e) => { fn(e.target); render(); });
  on("share", (t) => (state.share = t.value / 100));
  on("mode", (t) => (state.mode = t.value), "change");
  on("scheme", (t) => (state.scheme = t.value), "change");
  on("capacity", (t) => (state.capacity = t.value), "change");
  on("repeat", (t) => (state.repeatShare = t.value / 100));
  on("elasticity", (t) => (state.elasticity = +t.value));
  on("interval", (t) => (state.intervalSec = +t.value));
  on("proof", (t) => (state.proofBytes = t.value * 1000));
  on("shared", (t) => (state.sharedAggregator = t.checked), "change");
  $("chains").addEventListener("change", (e) => {
    const { key, f } = e.target.dataset;
    if (!key) return;
    const o = (state.overrides[key] ||= {});
    if (f === "pqShare") o.pqShare = e.target.value / 100;
    else o.mode = e.target.value || undefined;
    render();
  });
}

function renderSources() {
  const dune = snap.dune ? `<span class="badge live">Dune connected</span>` : `<span class="badge pending">Dune pending</span>`;
  $("data-status").innerHTML = `Data from ${new Date(snap.generatedAt).toUTCString().slice(5, 22)} UTC ${dune}<br>ETH $${int(net.ethUsd)} · blob fee ${wei(net.blobBaseFeeWei)} (median)`;
  $("sources").innerHTML = snap.sources.map((s) => `<li><b>${s.name}</b>: ${s.what}${s.window ? `, ${s.window}` : ""}${s.rows ? `, ${s.rows} rows` : ""}.</li>`).join("") +
    `<li><b>leanSPHINCS</b>: sizes from ethereum/lean-sphincs and EIP-8141; compression measured on the repo's test signatures.</li>` +
    `<li><b>Aggregation</b>: proof size and per-transaction bytes from the EIP-8288 OP Stack proof of concept (ethresear.ch).</li>` +
    `<li>Every user transaction counts as user-signed until Dune separates system transactions.</li>`;
}

snap = await (await fetch("data/snapshot.json")).json();
net = { ...snap.network, blobBaseFeeWei: snap.network.blobBaseFeeMedianWei, baseFeeWei: snap.network.baseFeeMedianWei };
bind();
renderSources();
render();
