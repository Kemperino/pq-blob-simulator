import { DEFAULTS, SCHEMES, CAPACITY, CALLDATA, BASE_FEE_SCALES, run, blobFeeWei, proofBytesPerDay, replayBlocks, decodeBlocks } from "./model.js";

const $ = (id) => document.getElementById(id);
// The same script serves the simulator and the methodology page; the methodology page shows the default scenario.
const METHOD_PAGE = document.body.dataset.page === "method";
const SHARES = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100];
const COLORS = ["#627eea", "#2b2f77", "#38bdf8", "#e0457b", "#a78bfa", "#0ea5e9", "#4f46e5", "#94a3b8"];
const ELASTICITY_COLORS = ["#0f172a", "#e0457b", "#a78bfa", "#627eea", "#2b2f77"];

const state = { ...DEFAULTS, share: 0.1, mode: "inline", overrides: {}, windowDays: 10 };
let snap, baseNet, net, winChains, blockData, charts = {};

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

// Chain and network inputs averaged over days [from, to) of the Dune history. Chains without history (X Layer's
// transaction count, chains with no Ethereum blobs) keep their snapshot values.
function windowed(from, to) {
  const h = snap.history;
  if (!h) return { chains: snap.chains, net: baseNet };
  const mean = (a) => a.slice(from, to).reduce((s, x) => s + x, 0) / (to - from);
  const chains = snap.chains.map((c) => {
    const hc = h.chains[c.key];
    if (!hc) return c;
    const blobsPerDay = mean(hc.blobs);
    const signedTxPerDay = hc.signedTx ? mean(hc.signedTx) : c.signedTxPerDay;
    return { ...c, blobsPerDay, signedTxPerDay, blobBytesPerSignedTx: signedTxPerDay ? (blobsPerDay * c.usableBytesPerBlob) / signedTxPerDay : null };
  });
  const sum = (a) => a.slice(from, to).reduce((s, x) => s + x, 0);
  const baselineBlobsPerBlock = sum(h.blobs) / sum(h.blocks);
  const chainBlobs = chains.reduce((s, c) => s + (c.blobsPerDay || 0), 0);
  return { chains, net: { ...baseNet, baselineBlobsPerBlock, otherBlobsPerDay: (baselineBlobsPerBlock * sum(h.blocks)) / (to - from) - chainBlobs } };
}

function applyWindow() {
  const n = snap.history?.days.length ?? 0;
  const w = windowed(Math.max(0, n - state.windowDays), n);
  winChains = w.chains;
  net = w.net;
}

function chainInputs(share = null, mode = null, chains = winChains) {
  return chains.map((c) => {
    const o = state.overrides[c.key] || {};
    return {
      ...c,
      pqShare: share ?? o.pqShare ?? state.share,
      mode: mode ?? o.mode ?? state.mode,
      calldataSwitch: o.calldataSwitch ?? !!c.calldataSwitch,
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
  const userTxS = r.rows.reduce((a, x) => a + (x.blobsPerDay && !x.stateDiffs ? x.signedTxPerDay || 0 : 0), 0) / 86400;
  const ratio = eq.price / pRef;
  const pricedOut = demand > cap.target ? eq.pricedOut / demand : 0;
  const toCalldata = eq.toCalldata ? eq.toCalldata / demand : 0;
  // Compressed bytes of an average signed transaction today and of a PQ one, weighted by PQ transactions.
  const measuredRows = r.rows.filter((x) => x.measured && x.blobsPerDay);
  const wt = (x) => x.signedTxPerDay * Math.max(x.pqShare, 1e-6);
  const w = measuredRows.reduce((a, x) => a + wt(x), 0) || 1;
  const avg = (f) => measuredRows.reduce((a, x) => a + f(x) * wt(x), 0) / w;
  // Today's blob bytes per signed transaction: 7 days of blobs over the RPC transaction count. The decoded batches
  // are a few minutes each, too few to set an average.
  const ecdsaBytes = avg((x) => x.blobBytesPerSignedTx ?? x.measured.bytesPerTx);
  const perTxInline = avg((x) => x.inlineBytesPerPqTx);
  // In the mode each chain uses; under aggregation this includes the chain's share of its proof stream.
  const pqDelta = avg((x) => x.bytesPerPqTx);
  if (METHOD_PAGE) return renderMethod(r, ecdsaBytes);
  $("kpis").innerHTML = [
    kpi("Blob demand", `${fmt(demand)} <small>blobs/block</small>`, `${state.windowDays}-day avg ${fmt(net.baselineBlobsPerBlock)} · target ${cap.target} · max ${cap.max}`, demand > cap.target ? "warn" : "ok"),
    kpi("PQ transactions", `${fmt(pqTxS)}/s`, `of ${fmt(userTxS)} signed tx/s on chains posting blobs`),
    kpi("Blob fee at equilibrium", mult(ratio), eq.overflow ? "no equilibrium: the calldata would need more gas than blocks have" : !isFinite(eq.price) ? "no equilibrium: chains that do not switch to calldata still exceed the target" : eq.capped ? `${wei(pRef)} today → ${wei(eq.price)}, set by calldata at ${fmt(eq.baseFeeMult, 2)}× today's base fee` : isFinite(eq.price) ? `${wei(pRef)} today → ${wei(eq.price)}` : "no equilibrium: no demand leaves, so the fee keeps rising", ratio > 1.05 ? "warn" : ""),
    toCalldata
      ? kpi("Demand off blobs", isFinite(toCalldata) ? `${fmt((pricedOut + toCalldata) * 100, 0)}%` : "–", isFinite(toCalldata) ? `${fmt(toCalldata * 100, 0)}% to calldata (${fmt((eq.toCalldata * 130044 * state.calldataGas) / 1e6, 0)}M gas/block of a ${CALLDATA[state.calldataGas].gasLimit / 1e6}M block) · ${fmt(pricedOut * 100, 0)}% ${state.elasticity > 0 ? "priced out" : "never fits"}` : "more than calldata can carry")
      : kpi("Demand priced out", `${fmt(pricedOut * 100, 0)}%`, !pricedOut ? "fits under the target" : state.elasticity > 0 ? `${fmt(demand - cap.target)} blobs/block over target` : `${fmt(demand - cap.target)} blobs/block over target never fit: the backlog grows`),
    kpi("Blob fee per PQ tx", money(usd(blobFeeWei(ecdsaBytes + pqDelta, eq.price, 130044))), `at equilibrium · an ECDSA tx pays ${money(usd(blobFeeWei(ecdsaBytes, pRef, 130044)))} today`),
  ].join("");

  $("share-out").textContent = `${fmt(state.share * 100, 1)}%`;
  $("elasticity-out").textContent = fmt(state.elasticity, 2);
  document.querySelectorAll(".agg").forEach((el) => el.classList.toggle("off", state.mode !== "aggregated"));

  const s = shareAtTarget();
  const base = r.rows.find((c) => c.key === "base");
  const baseProof = base?.batchIntervalSec ? proofBytesPerDay(state, base.batchIntervalSec) / 130044 / 7200 : null;
  $("hint").innerHTML = (s == null
    ? `Even 100% inline PQ stays under the target of ${cap.target}. `
    : `Inline signatures reach the target of ${cap.target} blobs at <b>${fmt(s * 100, 1)}% PQ adoption</b>. `) +
    `On the decoded batches, one inline PQ transaction adds ${int(perTxInline)} B, ${fmt(perTxInline / ecdsaBytes, 0)}× a whole ${int(ecdsaBytes)} B ECDSA transaction today. ` +
    (baseProof ? `If L2s aggregated (not live), one proof per batch would cost Base ${fmt(baseProof, 2)} blobs per block, whatever its PQ traffic.` : "");

  renderTable(r);
  renderCharts(r);
}

// The live numbers in the methodology section, and its per-chain comparison.
function renderMethod(r, ecdsaBytes) {
  const { cap } = r;
  const ms = r.rows.filter((c) => c.measured).map((c) => c.measured);
  if (ms.length) {
    const nb = ms.map((m) => m.batches), first = ms.map((m) => m.firstBatch).filter(Boolean).sort()[0], last = ms.map((m) => m.lastBatch).filter(Boolean).sort().at(-1);
    const rebuilt = ms.flatMap((m) => m.rebuiltOverPosted ?? []).filter((x) => x != null);
    const range = Math.min(...nb) === Math.max(...nb) ? `${nb[0]}` : `${Math.min(...nb)} to ${Math.max(...nb)}`;
    $("m-sample").textContent = `${range} batches per chain, ${ms.reduce((a, m) => a + m.txs, 0).toLocaleString("en-US")} transactions in all` +
      (first ? `, spread from ${first.slice(0, 10)} to ${last.slice(0, 10)}` : "") +
      (rebuilt.length ? `. Rebuilt without changes, every batch compresses to within ${fmt(100 * Math.max(...rebuilt.map((x) => Math.abs(x - 1))), 1)}% of the size the chain posted` : "");
  }
  const up = Math.exp(((cap.max - cap.target) * 131072) / cap.updateFraction) - 1;
  const down = 1 - Math.exp((-cap.target * 131072) / cap.updateFraction);
  $("m-step").textContent = `At ${cap.target} / ${cap.max}, a full block raises the fee ${fmt(up * 100, 1)}%, so it doubles in ${Math.ceil(Math.log(2) / Math.log(1 + up))} full blocks (under 2 minutes); an empty block lowers it ${fmt(down * 100, 1)}%.`;
  const atFloor = net.blobBaseFeeWei <= r.floor * 1.05;
  $("m-floor").textContent = `Over the last 1,024 blocks the median execution base fee was ${fmt(net.baseFeeWei / 1e9, 3)} gwei, a floor of ${wei(r.floor)}, and the median blob fee was ${wei(net.blobBaseFeeWei)}: ${atFloor ? "blob fees sit at the floor, set by execution demand, not blob demand" : "blob fees are above the floor"}.`;
  $("m-cost").textContent = `Today an average ${int(ecdsaBytes)}-byte transaction pays ${money(usd(blobFeeWei(ecdsaBytes, r.pRef, 130044)))} in blob fees, at ETH $${int(net.ethUsd)}.`;
  const rows = r.rows.filter((c) => c.measured);
  const head = `<tr><th>Chain</th><th>Batch format</th><th>Compressor</th><th title="Compressed bytes an ECDSA signature takes in the batch">ECDSA sig</th><th>B/tx today</th><th title="Share of transactions whose sender already sent one in the same batch">Repeat senders</th><th title="1 + ERC-4337 user operations per transaction">Signatures/tx</th><th title="At the scenario's PQ share and key profile">B per PQ tx</th><th>Batch every</th><th title="If aggregated (future): one proof per batch">Proof, blobs/block</th><th>Sampled</th></tr>`;
  $("method-chains").innerHTML = head + rows.map((c) => {
    const m = c.measured;
    const proof = proofBytesPerDay(state, c.batchIntervalSec) / c.usableBytesPerBlob / 7200;
    return `<tr><td>${c.name}</td><td>${c.batchFormat ?? c.stack}</td><td>${m.compressor}</td><td>${fmt(m.ecdsaSigBytesPerTx, 1)}</td>
      <td>${int(c.blobBytesPerSignedTx ?? m.bytesPerTx)}</td><td>${fmt(m.repeatShare * 100, 0)}%</td><td>${fmt(1 + m.userOpsPerTx, 2)}</td>
      <td>${int(c.inlineBytesPerPqTx)}</td><td>${c.batchIntervalSec ? int(c.batchIntervalSec) + " s" : "–"}</td><td>${fmt(proof, 2)}</td><td title="${m.batches} batches">${int(m.txs)} tx</td></tr>`;
  }).join("");
}

function renderTable(r) {
  const head = `<tr><th>Chain</th><th>Stack</th><th>Blobs/day</th><th>Blobs/block</th><th>Signed tx/day</th><th title="Cross-check: growthepie transactions per day, 7 days">growthepie</th><th title="Blob bytes per signed transaction today">B/tx</th><th title="Share of a decoded batch's transactions whose sender already sent one in it">Repeat</th><th>PQ share</th><th>Mode</th><th title="Whether the chain's batcher posts calldata when blobs cost more (data: calldata batches since blobs launched)">Calldata fallback</th><th>PQ tx/s</th><th title="Compressed bytes a PQ transaction adds, with its user operations and, under aggregation, its share of the chain's proofs">B per PQ tx</th><th>Added blobs/block</th></tr>`;
  const rows = r.rows.map((c) => {
    const o = state.overrides[c.key] || {};
    const inactive = !c.blobsPerDay || c.stateDiffs || !c.signedTxPerDay;
    const why = !c.blobsPerDay ? "no Ethereum blobs" : c.stateDiffs ? "posts state diffs" : !c.signedTxPerDay ? "no tx data" : !c.measured ? "not decoded" : "";
    const m = c.measured;
    return `<tr class="${inactive ? "inactive" : ""}">
      <td title="${[c.sources.blobs, c.sources.signedTx, m ? `${m.batches} decoded batches, ${m.txs.toLocaleString()} transactions, ${m.compressor}` : ""].filter(Boolean).join(" · ")}">${c.name}${why ? `<div class="src">${why}</div>` : ""}</td><td>${c.stack}</td>
      <td>${int(c.blobsPerDay)}</td><td>${fmt(c.baselineBlobsPerBlock, 2)}</td><td>${int(c.signedTxPerDay)}</td><td class="src">${int(c.txPerDay)}</td>
      <td>${c.blobBytesPerSignedTx ? int(c.blobBytesPerSignedTx) : "–"}</td><td>${m ? fmt(m.repeatShare * 100, 0) + "%" : "–"}</td>
      <td><input type="range" min="0" max="100" step="1" value="${Math.round(c.pqShare * 100)}" data-key="${c.key}" data-f="pqShare" ${inactive ? "disabled" : ""}> ${fmt(c.pqShare * 100, 0)}%${o.pqShare != null ? " *" : ""}</td>
      <td><select data-key="${c.key}" data-f="mode" ${inactive ? "disabled" : ""}>
        <option value="" ${o.mode ? "" : "selected"}>scenario</option>
        <option value="inline" ${o.mode === "inline" ? "selected" : ""}>inline</option>
        <option value="aggregated" ${o.mode === "aggregated" ? "selected" : ""}>aggregated</option>
</select>
        ${inactive ? "" : `<span class="src">${c.mode}</span>`}</td>
      <td><input type="checkbox" data-key="${c.key}" data-f="calldataSwitch" ${c.calldataSwitch ? "checked" : ""} ${inactive ? "disabled" : ""}>${c.calldataEvidence ? `<div class="src">${c.calldataEvidence}</div>` : ""}</td>
      <td>${fmt(c.pqTxPerDay / 86400, 1)}</td><td>${inactive ? "–" : int(c.bytesPerPqTx)}</td><td>${fmt(c.addedBlobsPerBlock, 2)}</td></tr>`;
  });
  rows.push(`<tr class="inactive"><td>Other submitters<div class="src">unlabeled, no PQ added</div></td><td>unchanged</td><td>${int(net.otherBlobsPerDay)}</td><td>${fmt(net.otherBlobsPerDay / 7200, 2)}</td><td colspan="10"></td></tr>`);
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
    line(`Target (${cap.target})`, pts(() => cap.target), "#94a3b8", { borderDash: [6, 4], borderWidth: 1.5 }),
    line(`Max (${cap.max})`, pts(() => cap.max), "#e0457b", { borderDash: [6, 4], borderWidth: 1.5 }),
  ];
  const xAxis = { type: "linear", min: 0, max: 100, title: { display: true, text: "PQ share of signed transactions, %" } };
  chart("c-adoption", {
    type: "line",
    data: { datasets: [
      line("Inline signatures", pts((s) => scenario({}, s, "inline").demand), COLORS[0]),
      line("Aggregated, one proof per batch (future)", pts((s) => scenario({}, s, "aggregated").demand), COLORS[1]),
      ...capLines,
    ] },
    options: { animation: false, maintainAspectRatio: false, scales: { x: xAxis, y: { type: "logarithmic", title: { display: true, text: "blobs per block (log)" } } },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } } },
  });

  const shown = r.rows.filter((c) => c.blobsPerDay > 20).sort((a, b) => b.baselineBlobsPerBlock + b.addedBlobsPerBlock - a.baselineBlobsPerBlock - a.addedBlobsPerBlock);
  chart("c-chains", {
    type: "bar",
    data: { labels: shown.map((c) => c.name), datasets: [
      { label: "Today", data: shown.map((c) => c.baselineBlobsPerBlock), backgroundColor: "#2b2f77" },
      { label: "Added by PQ", data: shown.map((c) => c.addedBlobsPerBlock), backgroundColor: "#8fa4f3" },
    ] },
    options: { animation: false, maintainAspectRatio: false, indexAxis: "y", scales: { x: { stacked: true, title: { display: true, text: "blobs per block" } }, y: { stacked: true } },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } } },
  });

  if (snap.history) renderHistory();

  const els = [0, 0.25, 0.5, 1, 2];
  chart("c-fee", {
    type: "line",
    data: { datasets: els.map((e, i) => line(`elasticity ${e}`, pts((s) => {
      const x = scenario({ elasticity: e }, s);
      return isFinite(x.eq.price) ? Math.min(1e12, Math.max(1, x.eq.price / x.pRef)) : null;
    }), ELASTICITY_COLORS[i], { borderWidth: e === state.elasticity ? 3 : 1.5 })) },
    options: { animation: false, maintainAspectRatio: false, scales: { x: xAxis, y: { type: "logarithmic", min: 1, title: { display: true, text: "fee, × today (log)" } } },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } } },
  });
}

// Six months of daily blob demand: as it was, and with the scenario's PQ transactions added on that day's traffic.
function renderHistory() {
  const h = snap.history;
  const cap = CAPACITY[state.capacity];
  const actual = [], withPq = [], over = [];
  h.days.forEach((d, i) => {
    const w = windowed(i, i + 1);
    const r = run(chainInputs(null, null, w.chains), state, w.net);
    actual.push({ x: d, y: w.net.baselineBlobsPerBlock });
    withPq.push({ x: d, y: r.demand });
    over.push({ x: d, y: (100 * h.blocksOverTarget[i]) / h.blocks[i] });
  });
  const daysOver = withPq.filter((p) => p.y > cap.target).length;
  if (h.hourly) renderFeeReplay(withPq.map((p, i) => p.y - actual[i].y));
  $("history-note").textContent = `With this scenario, average demand would have exceeded the target on ${daysOver} of ${h.days.length} days. Shaded: the share of blocks that were already over the target that day. Data window for the other charts: the last ${state.windowDays} days.`;
  const ts = (d) => Date.parse(d + "T00:00:00Z");
  chart("c-history", {
    type: "line",
    data: { datasets: [
      line("Blobs per block, actual", actual.map((p) => ({ x: ts(p.x), y: p.y })), COLORS[1]),
      line("With PQ in this scenario", withPq.map((p) => ({ x: ts(p.x), y: p.y })), COLORS[0]),
      line(`Target (${cap.target})`, actual.map((p) => ({ x: ts(p.x), y: cap.target })), "#94a3b8", { borderDash: [6, 4], borderWidth: 1.5 }),
      line("Blocks over target, % (right)", over.map((p) => ({ x: ts(p.x), y: p.y })), "rgba(224,69,123,.25)", { yAxisID: "y1", fill: true, borderWidth: 0, backgroundColor: "rgba(224,69,123,.15)" }),
    ] },
    options: { animation: false, maintainAspectRatio: false,
      scales: {
        x: { type: "linear", min: ts(h.days[0]), max: ts(h.days.at(-1)), ticks: { callback: (v) => new Date(v).toISOString().slice(5, 10), maxTicksLimit: 12 } },
        y: { type: "logarithmic", title: { display: true, text: "blobs per block, daily average (log)" } },
        y1: { position: "right", min: 0, max: 100, grid: { drawOnChartArea: false }, title: { display: true, text: "% of blocks over target" } } },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } },
        tooltip: { callbacks: { title: (items) => new Date(items[0].parsed.x).toISOString().slice(0, 10) } } } },
  });
}

// Hour by hour over six months: the blob fee Ethereum charged, and the fee the same blocks would have produced with
// the scenario's PQ blobs added. Each day's added blobs are spread over its hours in proportion to that hour's blobs.
function renderFeeReplay(addedPerDay) {
  const h = snap.history, H = h.hourly, cap = CAPACITY[state.capacity];
  const day0 = Date.parse(h.days[0] + "T00:00:00Z") / 1000;
  const hours = H.blocks.map((b, i) => ({ blocks: b, blobs: H.blobs[i], fee: H.fee[i], baseFee: H.baseFee[i] }));
  const dayMean = addedPerDay.map((_, d) => {
    let bl = 0, bk = 0;
    for (let i = d * 24; i < d * 24 + 24 && i < hours.length; i++) { bl += hours[i].blobs; bk += hours[i].blocks; }
    return bl / bk;
  });
  const added = hours.map((x, i) => {
    const d = Math.floor((H.start + i * 3600 - day0) / 86400);
    return d >= 0 && d < addedPerDay.length ? (addedPerDay[d] * (x.blobs / x.blocks)) / dayMean[d] : 0;
  });
  if (!blockData) return;
  // Share of the PQ data from chains whose batchers switch to calldata.
  const rows = scenario().rows, addSum = rows.reduce((a, x) => a + x.addedBlobsPerBlock, 0);
  const share = addSum ? rows.reduce((a, x) => a + (x.calldataSwitch ? x.addedBlobsPerBlock : 0), 0) / addSum : 0;
  // Share of the real blobs from switching chains (unlabeled submitters do not switch).
  const baseShare = rows.reduce((a, x) => a + (x.calldataSwitch ? x.baselineBlobsPerBlock : 0), 0) / net.baselineBlobsPerBlock;
  const lim = CALLDATA[state.calldataGas].gasLimit;
  const r = replayBlocks({ ...blockData, hourBlocks: H.blocks, added, cap, elasticity: state.elasticity, startFee: H.firstFee ?? H.fee[0],
    l1: { calldataGas: state.calldataGas, gasLimit: lim, baseFeeScale: state.baseFeeScale, share, baseShare } });
  let fullReal = 0;
  for (let i = 0; i < H.blockCount; i++) if (blockData.blobs[i] >= cap.max) fullReal++;
  const q = (arr, p) => { const a = Float64Array.from(arr).sort(); return a[Math.floor(p * (a.length - 1))]; };
  const atFloor = (fees) => fees.filter((f, i) => f < 1.1 * ((H.baseFee[i] * state.baseFeeScale) / 16)).length / fees.length;
  const g = (w) => (!isFinite(w) || w > 1e15 ? "unbounded" : w >= 1e9 ? fmt(w / 1e9, 2) + " gwei" : fmt(w / 1e6, 1) + "M wei");
  // Calldata gas per block, as a share of the 30M gas target of a 60M gas block.
  const cdHours = [...r.calldata].filter((x) => x > 0).length;
  const cdMean = r.calldata.reduce((a, x, i) => a + x * H.blocks[i], 0) / H.blockCount;
  const mMed = q(r.baseMult, 0.5), mP99 = q(r.baseMult, 0.99);
  const x = (v) => (v > 1e4 ? "<b>without bound</b>" : fmt(v, v < 10 ? 2 : 0) + "×");
  const cdFit = `That is ${fmt((100 * cdMean) / lim, 0)}% of a ${int(lim / 1e6)}M gas block. L1 users give up that space as the execution base fee rises: its median is ${x(mMed)} the real one and its 99th percentile ${x(mP99)}, which raises the calldata price and the blob fee floor with it.`;
  const cdNote = state.calldataGas
    ? !share ? "No chain in this scenario switches to calldata. "
    : cdHours
      ? `Chains that switch to calldata post ${fmt(share * 100, 0)}% of the PQ data and ${fmt(baseShare * 100, 0)}% of today's blobs. Calldata used in ${fmt((100 * cdHours) / r.calldata.length, 1)}% of hours: ${fmt(cdMean / 1e6, 1)}M gas per block on average, ${fmt(Math.max(...r.calldata) / 1e6, 0)}M in the busiest hour. ${cdFit} `
      : "Blobs stayed cheaper than calldata in every block. "
    : "";
  const backlog = r.endQueue > 7200 ? `The queue of unposted blobs ends at ${int(r.endQueue)} blobs (${fmt(r.endQueue / 7200, 1)} days of full blocks at the max), so this demand does not fit. ` : r.maxQueue > 50 ? `At worst ${int(r.maxQueue)} blobs waited in the queue. ` : "";
  $("replay-note").innerHTML = `Median hourly blob fee <b>${g(q(H.fee, 0.5))}</b> actual → <b>${g(q(r.fee, 0.5))}</b> with PQ; ` +
    `99th percentile ${g(q(H.fee, 0.99))} → ${g(q(r.fee, 0.99))}. Hours within 10% of the floor: ${fmt(atFloor(H.fee) * 100, 0)}% → ${fmt(atFloor([...r.fee]) * 100, 0)}%. ` +
    `Blocks at the ${cap.max}-blob max: ${fmt((100 * fullReal) / H.blockCount, 1)}% → ${fmt((100 * r.full.reduce((x, f, i) => x + f * H.blocks[i], 0)) / H.blockCount, 1)}%. ` + cdNote + backlog +
    `Replay of ${int(H.blockCount)} real blocks at elasticity ${fmt(state.elasticity, 2)}; extra blobs arrive with each block's real batches and overflow waits for the next block.`;
  const t0 = H.start * 1000;
  // Plot every 6th hour to keep the chart light.
  const pts = (arr) => Array.from({ length: Math.ceil(arr.length / 6) }, (_, k) => ({ x: t0 + k * 6 * 3600000, y: arr[k * 6] < 1e15 ? arr[k * 6] / 1e9 : null }));
  chart("c-replay", {
    type: "line",
    data: { datasets: [
      line("Blob fee, actual", pts(H.fee), COLORS[1], { borderWidth: 1 }),
      line("Blob fee with PQ in this scenario", pts([...r.fee]), COLORS[3], { borderWidth: 1 }),
      line("EIP-7918 floor", pts(H.baseFee.map((b) => (b * state.baseFeeScale) / 16)), "#94a3b8", { borderDash: [4, 3], borderWidth: 1 }),
    ] },
    options: { animation: false, maintainAspectRatio: false,
      scales: { x: { type: "linear", min: t0, max: t0 + H.fee.length * 3600000, ticks: { callback: (v) => new Date(v).toISOString().slice(5, 10), maxTicksLimit: 12 } },
        y: { type: "logarithmic", title: { display: true, text: "gwei per blob gas (log)" } } },
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } },
        tooltip: { callbacks: { title: (items) => new Date(items[0].parsed.x).toISOString().slice(0, 13).replace("T", " ") + ":00 UTC" } } } },
  });
}

function bind() {
  for (const [k, v] of Object.entries(SCHEMES)) $("scheme").add(new Option(`${v.label}: ${v.sigBytes.toLocaleString()} B`, k));
  for (const [k, v] of Object.entries(CAPACITY)) $("capacity").add(new Option(v.label, k));
  for (const [k, v] of Object.entries(CALLDATA)) $("calldata").add(new Option(v.label, k));
  $("calldata").value = state.calldataGas;
  for (const [k, v] of Object.entries(BASE_FEE_SCALES)) $("basefee").add(new Option(v, k));
  $("basefee").value = state.baseFeeScale;
  $("window").value = state.windowDays;
  $("scheme").value = state.scheme;
  $("capacity").value = state.capacity;
  $("elasticity").value = state.elasticity;
  $("proof").value = state.proofBytes / 1000;
  $("share").value = state.share * 100;
  const on = (id, fn, ev = "input") => $(id).addEventListener(ev, (e) => { fn(e.target); render(); });
  on("share", (t) => (state.share = t.value / 100));
  on("window", (t) => { state.windowDays = +t.value; applyWindow(); }, "change");
  if (!snap.history) $("window").closest("label").style.display = "none";
  on("mode", (t) => (state.mode = t.value), "change");
  on("scheme", (t) => (state.scheme = t.value), "change");
  on("capacity", (t) => (state.capacity = t.value), "change");
  on("elasticity", (t) => (state.elasticity = +t.value));
  on("calldata", (t) => (state.calldataGas = +t.value), "change");
  on("basefee", (t) => (state.baseFeeScale = +t.value), "change");
  on("proof", (t) => (state.proofBytes = t.value * 1000));
  $("chains").addEventListener("change", (e) => {
    const { key, f } = e.target.dataset;
    if (!key) return;
    const o = (state.overrides[key] ||= {});
    if (f === "pqShare") o.pqShare = e.target.value / 100;
    else if (f === "calldataSwitch") o.calldataSwitch = e.target.checked;
    else o.mode = e.target.value || undefined;
    render();
  });
}

function renderSources() {
  const dune = snap.dune ? `<span class="badge live">Dune connected</span>` : `<span class="badge pending">Dune pending</span>`;
  $("data-status").innerHTML = `Data from ${new Date(snap.generatedAt).toUTCString().slice(5, 22)} UTC ${dune}<br>ETH $${int(net.ethUsd)} · blob fee ${wei(net.blobBaseFeeWei)} (median)`;
  if (!$("sources")) return;
  $("sources").innerHTML = snap.sources.map((s) => `<li><b>${s.name}</b>: ${s.what}${s.window ? `, ${s.window}` : ""}${s.rows ? `, ${s.rows} rows` : ""}.</li>`).join("") +
    `<li><b>leanSPHINCS</b>: sizes from ethereum/lean-sphincs at 27c690a; repeat structure checked on real signatures from its reference signer.</li>` +
    `<li><b>Aggregation (future)</b>: proof size from the EIP-8288 OP Stack proof of concept (ethresear.ch); the claim layout from EIP PR #12787.</li>` +
    `<li>Chains marked "not decoded" use growthepie transaction counts and the average measured byte costs.</li>`;
}

snap = await (await fetch("data/snapshot.json")).json();
baseNet = { ...snap.network, blobBaseFeeWei: snap.network.blobBaseFeeMedianWei, baseFeeWei: snap.network.baseFeeMedianWei };
applyWindow();
state.fallback = snap.fallback;
if (snap.history?.hourly && !METHOD_PAGE) {
  // Every block of the history, for the fee replay (3 MB gzip, decompressed here so any static host can serve it);
  // the page renders without it first.
  fetch("data/blocks.bin.gz")
    .then((r) => r.arrayBuffer())
    .then((b) => {
      // A host may already have decompressed it (Content-Encoding: gzip); gzip data starts with 1f 8b.
      const u = new Uint8Array(b, 0, 2);
      return u[0] === 0x1f && u[1] === 0x8b ? new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer() : b;
    })
    .then((b) => { blockData = decodeBlocks(b, snap.history.hourly.blockCount); render(); })
    .catch((e) => { $("replay-note").textContent = `The block data could not be loaded (${e.message}), so the fee replay is not shown.`; });
}
if (!METHOD_PAGE) bind();
renderSources();
render();
