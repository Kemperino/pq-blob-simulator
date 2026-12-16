// Prints the headline scenarios for the current snapshot: node pipeline/scenarios.mjs
import { readFileSync } from "node:fs";
import { DEFAULTS, CAPACITY, run, blobFeeWei } from "../site/model.js";

const snap = JSON.parse(readFileSync(new URL("../site/data/snapshot.json", import.meta.url)));
const net = { ...snap.network, blobBaseFeeWei: snap.network.blobBaseFeeMedianWei, baseFeeWei: snap.network.baseFeeMedianWei };
const usd = (wei) => (wei * net.ethUsd) / 1e18;

function scenario(share, mode, over = {}) {
  return run(snap.chains.map((c) => ({ ...c, pqShare: share, mode })), { ...DEFAULTS, ...over }, net);
}

console.log(`baseline ${net.baselineBlobsPerBlock.toFixed(2)} blobs/block, blob fee ${net.blobBaseFeeWei} wei, floor ${(net.baseFeeWei / 16).toFixed(0)} wei, ETH $${net.ethUsd}`);
for (const c of snap.chains.filter((c) => c.measured)) {
  const m = c.measured;
  console.log(`${c.key.padEnd(11)} ${m.batches} batches, ${m.txs} tx, ${m.txsPerBlob.toFixed(0)} tx/blob, ${m.bytesPerTx.toFixed(0)} B/tx, sig ${m.ecdsaSigBytesPerTx.toFixed(1)} B, repeat ${(m.repeatShare * 100).toFixed(0)}%, inline ${m.inline.map((x) => x[1].toFixed(0)).join("/")} B, agg ${m.aggDeltaPerTx.toFixed(1)} B, userOps/tx ${m.userOpsPerTx.toFixed(3)}, fit ${m.compressorFit.map((x) => x.toFixed(3)).join(",")}`);
}
console.log("share  inline  agg24s  agg120s  shared  cheapest   (blobs per block)");
for (const s of [0.01, 0.05, 0.1, 0.25, 0.5, 1]) {
  const r = [scenario(s, "inline"), scenario(s, "aggregated"), scenario(s, "aggregated", { intervalSec: 120 }), scenario(s, "aggregated", { sharedAggregator: true }), scenario(s, "cheapest")];
  console.log(`${(s * 100).toString().padStart(4)}%  ${r.map((x) => x.demand.toFixed(1).padStart(7)).join(" ")}`);
}
for (const cap of Object.keys(CAPACITY)) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    scenario(mid, "inline", { capacity: cap }).demand > CAPACITY[cap].target ? (hi = mid) : (lo = mid);
  }
  const pqTxS = scenario(lo, "inline", { capacity: cap }).rows.reduce((a, x) => a + x.pqTxPerDay, 0) / 86400;
  console.log(`${cap}: inline PQ reaches the target at ${(lo * 100).toFixed(1)}% of signed txs (${pqTxS.toFixed(1)} PQ tx/s)`);
}
for (const e of [0.5, 1, 2]) {
  for (const s of [0.1, 0.25, 1]) {
    const r = scenario(s, "inline", { elasticity: e });
    const perTx = r.rows.reduce((a, x) => a + x.inlineBytesPerPqTx * x.pqTxPerDay, 0) / r.rows.reduce((a, x) => a + x.pqTxPerDay, 0);
    console.log(`elasticity ${e}, ${s * 100}% inline: fee x${(r.eq.price / r.pRef).toPrecision(3)}, ${(100 * (1 - r.cap.target / Math.max(r.demand, r.cap.target))).toFixed(0)}% of demand over target, blob fee per PQ tx $${usd(blobFeeWei(perTx, r.eq.price, 130044)).toPrecision(2)}`);
  }
}
const signed = snap.chains.reduce((a, c) => a + (c.blobsPerDay && !c.stateDiffs ? c.signedTxPerDay || 0 : 0), 0);
console.log(`signed tx in Ethereum blobs: ${(signed / 86400).toFixed(1)}/s`);
