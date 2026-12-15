import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, inlineAddedBytes, chainResults, equilibrium, simulate, floorPrice } from "../site/model.js";

const p = (over = {}) => ({ ...DEFAULTS, ...over });
const chain = (over = {}) => ({ key: "c", blobsPerDay: 7200, txPerDay: 1e6, userSignedShare: 1, usableBytesPerBlob: 130044, pqShare: 1, mode: "inline", ...over });

test("an inline PQ transaction adds the signature, public key and key hash, less the ECDSA signature", () => {
  assert.equal(inlineAddedBytes(p({ repeatShare: 0 })), 6772 + 40 + 32 - 67);
  // Every signer repeats: the key and key hash compress away and the signature shrinks by the measured 22%.
  assert.equal(inlineAddedBytes(p({ repeatShare: 1 })), 6772 * 0.78 - 67);
});

test("only user-signed transactions of chains that post signatures to Ethereum blobs add demand", () => {
  const { rows } = chainResults(
    [chain({ userSignedShare: 0.5, pqShare: 0.2 }), chain({ stateDiffs: true }), chain({ blobsPerDay: 0 })],
    p({ repeatShare: 0 }),
  );
  assert.equal(rows[0].pqTxPerDay, 1e5);
  assert.equal(rows[0].addedBlobsPerBlock, (1e5 * 6777) / 130044 / 7200);
  assert.equal(rows[1].addedBlobsPerBlock, 0);
  assert.equal(rows[2].addedBlobsPerBlock, 0);
});

test("aggregation charges one proof per interval per chain, or one in total with a shared aggregator", () => {
  const chains = [chain({ mode: "aggregated" }), chain({ mode: "aggregated" })];
  const own = chainResults(chains, p({ intervalSec: 24 }));
  const perChain = (322000 * 3600) / 130044 / 7200; // 3,600 proofs a day
  assert.ok(Math.abs(own.rows[0].addedBlobsPerBlock - perChain) < 1e-12);
  // A chain that posts a batch every 240 s posts a proof at most every 240 s.
  const slow = chainResults([chain({ mode: "aggregated", batchIntervalSec: 240 })], p({ intervalSec: 24 }));
  assert.ok(Math.abs(slow.rows[0].addedBlobsPerBlock - perChain / 10) < 1e-12);
  // "cheapest" keeps a small chain inline and aggregates a large one.
  const pick = chainResults([chain({ mode: "cheapest", txPerDay: 1e4 }), chain({ mode: "cheapest", txPerDay: 1e7 })], p({ intervalSec: 24 }));
  assert.deepEqual(pick.rows.map((r) => r.mode), ["inline", "aggregated"]);
  const shared = chainResults(chains, p({ intervalSec: 24, sharedAggregator: true }));
  assert.equal(shared.rows[0].addedBlobsPerBlock + shared.rows[1].addedBlobsPerBlock, 0);
  assert.ok(Math.abs(shared.sharedBlobsPerBlock - perChain) < 1e-12);
});

test("full blocks raise the blob fee by exp(7 * 131072 / 11684671) per block at 14 / 21", () => {
  const { price } = simulate({ demand: 21, target: 14, max: 21, updateFraction: 11684671, pRef: 1e9, baseFeeWei: 0, elasticity: 0, blocks: 11 });
  assert.ok(Math.abs(price[1] / price[0] - 1.0817) < 1e-4);
  assert.ok(Math.abs(price[10] / price[0] - Math.exp((70 * 131072) / 11684671)) < 1e-9);
});

test("below the EIP-7918 floor the excess keeps growing even under target", () => {
  const baseFeeWei = 16e9; // floor = 1e9
  const { price } = simulate({ demand: 5, target: 14, max: 21, updateFraction: 11684671, pRef: 0.5e9, baseFeeWei, elasticity: 1, blocks: 50 });
  assert.equal(floorPrice(baseFeeWei), 1e9);
  assert.ok(price[49] > price[0]);
});

test("the simulated fee settles at the analytic equilibrium", () => {
  const args = { demand: 28, target: 14, max: 21, updateFraction: 11684671, pRef: 1e7, baseFeeWei: 0, elasticity: 2 };
  const eq = equilibrium({ ...args, floor: 0 });
  assert.ok(Math.abs(eq.price / 1e7 - Math.sqrt(2)) < 1e-12);
  const { price, used } = simulate({ ...args, blocks: 3000 });
  assert.ok(Math.abs(price.at(-1) / eq.price - 1) < 0.01);
  assert.ok(Math.abs(used.at(-1) - 14) < 0.1);
  // Demand under target leaves the price where it is, at most falling to the floor.
  assert.equal(equilibrium({ ...args, demand: 7, floor: 1e7 }).price, 1e7);
});
