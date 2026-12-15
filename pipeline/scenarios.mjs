// Prints the headline scenarios for the current snapshot: node pipeline/scenarios.mjs
import { readFileSync } from "node:fs";
import { DEFAULTS, CAPACITY, run, blobFeeWei } from "../site/model.js";

const snap = JSON.parse(readFileSync(new URL("../site/data/snapshot.json", import.meta.url)));
const net = { ...snap.network, blobBaseFeeWei: snap.network.blobBaseFeeMedianWei, baseFeeWei: snap.network.baseFeeMedianWei };

function scenario(share, mode, over = {}) {
  const p = { ...DEFAULTS, ...over };
  const chains = snap.chains.map((c) => ({ ...c, pqShare: share, mode }));
  return run(chains, p, net);
}

const usd = (wei) => (wei * net.ethUsd) / 1e18;
console.log(`baseline ${net.baselineBlobsPerBlock.toFixed(2)} blobs/block, blob fee ${net.blobBaseFeeWei} wei, floor ${(net.baseFeeWei / 16).toFixed(0)} wei, ETH $${net.ethUsd}`);
console.log("share  inline  agg24s  agg120s  shared24s cheapest   (blobs per block)");
for (const s of [0.01, 0.05, 0.1, 0.25, 0.5, 1]) {
  const r = [scenario(s, "inline"), scenario(s, "aggregated"), scenario(s, "aggregated", { intervalSec: 120 }), scenario(s, "aggregated", { sharedAggregator: true }), scenario(s, "cheapest")];
  console.log(`${(s * 100).toString().padStart(4)}%  ${r.map((x) => x.demand.toFixed(1).padStart(7)).join(" ")}`);
}
for (const cap of Object.keys(CAPACITY)) {
  // The PQ share at which inline signatures push demand to the target.
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    scenario(mid, "inline", { capacity: cap }).demand > CAPACITY[cap].target ? (hi = mid) : (lo = mid);
  }
  const r = scenario(lo, "inline", { capacity: cap });
  const pqTxS = r.rows.reduce((a, x) => a + x.pqTxPerDay, 0) / 86400;
  console.log(`${cap}: inline PQ reaches target at ${(lo * 100).toFixed(1)}% of user txs (${pqTxS.toFixed(1)} PQ tx/s)`);
}
for (const e of [0.5, 1, 2]) {
  for (const s of [0.1, 0.25, 1]) {
    const r = scenario(s, "inline", { elasticity: e });
    const cost = usd(blobFeeWei(r.perTxInline, r.eq.price, 130044));
    console.log(`elasticity ${e}, ${s * 100}% inline: price x${(r.eq.price / r.pRef).toExponential(2)}, priced out ${r.eq.pricedOut.toFixed(1)} blobs/block, added cost per PQ tx $${cost.toExponential(2)}`);
  }
}
const base = scenario(1, "inline").rows.find((x) => x.key === "base");
console.log(`Base: ${base.baselineBytesPerTx.toFixed(0)} B/tx today; at 100% inline +${base.addedBlobsPerBlock.toFixed(1)} blobs/block`);
