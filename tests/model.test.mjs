import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, CAPACITY, calldataCeiling, inlineAddedBytes, chainResults, equilibrium, simulate, floorPrice, replayBlocks, nextExcess } from "../site/model.js";

const p = (over = {}) => ({ ...DEFAULTS, ...over });
const measured = { inline: [[0.1, 6900, 6950], [1, 6800, 6850]], aggDeltaPerTx: -40 };
const chain = (over = {}) => ({ key: "c", blobsPerDay: 7200, signedTxPerDay: 1e6, usableBytesPerBlob: 130044, measured, pqShare: 1, mode: "inline", ...over });

test("inline bytes follow the measured curve by share, shifted by the scheme's size", () => {
  assert.equal(inlineAddedBytes(chain({ pqShare: 1 }), p()), 6800);
  assert.equal(inlineAddedBytes(chain({ pqShare: 0.55 }), p()), 6850);
  assert.equal(inlineAddedBytes(chain({ pqShare: 0.01 }), p()), 6900); // below the first point: flat
  // The 143-bit set is 1,126 B smaller in signature and 4 B in key.
  assert.equal(inlineAddedBytes(chain({ pqShare: 1 }), p({ scheme: "ls143" })), 6800 - 1126 - 4);
});

test("only chains that post signatures to Ethereum blobs add demand", () => {
  const { rows } = chainResults([chain({ pqShare: 0.1 }), chain({ stateDiffs: true }), chain({ blobsPerDay: 0 })], p());
  assert.equal(rows[0].pqTxPerDay, 1e5);
  assert.equal(rows[0].addedBlobsPerBlock, (1e5 * 6900) / 130044 / 7200);
  assert.equal(rows[1].addedBlobsPerBlock, 0);
  assert.equal(rows[2].addedBlobsPerBlock, 0);
  // Each user operation in a bundle is one more signature.
  const ops = chainResults([chain({ pqShare: 0.1, measured: { ...measured, userOpsPerTx: 0.5 } })], p());
  assert.equal(ops.rows[0].addedBlobsPerBlock, (1e5 * 1.5 * 6900) / 130044 / 7200);
  // Under aggregation the user operations' signatures stay inline; only the transaction's frame shrinks.
  const opsAgg = chainResults([chain({ pqShare: 0.1, mode: "aggregated", measured: { ...measured, userOpsPerTx: 0.5 } })], p());
  assert.equal(opsAgg.rows[0].addedBytesPerDay, 1e5 * (-40 + 0.5 * 6900));
});

test("aggregation: measured per-transaction delta plus one proof per batch", () => {
  const perDay = (322000 * 3600) / 130044 / 7200; // a batch every 24 s is 3,600 proofs a day
  const own = chainResults([chain({ mode: "aggregated", batchIntervalSec: 24 })], p());
  assert.ok(Math.abs(own.rows[0].addedBlobsPerBlock - (perDay + (1e6 * -40) / 130044 / 7200)) < 1e-12);
  const slow = chainResults([chain({ mode: "aggregated", signedTxPerDay: 0.001, batchIntervalSec: 240 })], p());
  assert.ok(Math.abs(slow.rows[0].addedBlobsPerBlock - perDay / 10) < 1e-9);
});

test("the excess resets to zero when it and the block's blobs fall short of the target, before the floor rule", () => {
  // EIP-7918 calc_excess_blob_gas checks the shortfall first: excess 0, 3 blobs, any base fee -> 0.
  assert.equal(nextExcess(0, 3, 1e9, CAPACITY.bpo2), 0);
  assert.equal(nextExcess(100 * 131072, 3, 1e18, CAPACITY.bpo2), 100 * 131072 + (3 * 131072 * 7) / 21);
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
  assert.equal(equilibrium({ ...args, demand: 7, floor: 1e7 }).price, 1e7);
});

test("the block replay holds a fee steady at target demand and compounds it above", () => {
  const cap = CAPACITY.bpo2;
  const blobs = new Uint8Array(1200).fill(14), args = { blobs, baseFee: () => 0, hourBlocks: [300, 300, 300, 300], cap, startFee: 1e8 };
  const flat = replayBlocks({ ...args, added: [0, 0, 0, 0], elasticity: 1 });
  assert.ok(Math.abs(flat.fee[3] / 1e8 - 1) < 1e-9);
  // Real blobs that vary from block to block are not cut back when nothing is added.
  const bursty = replayBlocks({ ...args, blobs: Uint8Array.from({ length: 1200 }, (_, i) => (i % 2 ? 21 : 7)), added: [0, 0, 0, 0], elasticity: 2 });
  assert.deepEqual([...bursty.fee], [...bursty.feeBase]);
  // 7 blobs more per block for an hour, with no response: the fee grows by exp(300 * 7 * 131072 / fraction).
  const up = replayBlocks({ ...args, added: [7, 0, 0, 0], elasticity: 0 });
  assert.ok(Math.abs(Math.log(up.fee[1] / 1e8) - (300 * 7 * 131072) / cap.updateFraction) < 1e-6);
});

test("extra PQ blobs land with real batches, and blobs over the max wait for the next block", () => {
  const cap = CAPACITY.bpo2;
  // Real batches in every other block: 14 blobs, then 0. 7 more blobs per block on average arrive with the batches
  // (28 demanded), so 7 cannot fit under the max of 21 and go into the following, empty block.
  const blobs = Uint8Array.from({ length: 600 }, (_, i) => (i % 2 ? 0 : 14));
  const r = replayBlocks({ blobs, baseFee: () => 0, hourBlocks: [300, 300], added: [7, 0], cap, elasticity: 0, startFee: 1e8 });
  assert.ok(Math.abs(r.used[0] - 14) < 1e-9); // all 7 + 7 extra per block included: nothing lost
  assert.ok(Math.abs(r.full[0] - 0.5) < 1e-9); // every batch block is full
});

test("with no demand response the fee has no equilibrium; a calldata ceiling caps it and moves the rest", () => {
  const args = { demand: 28, target: 14, pRef: 1e7, floor: 0 };
  assert.equal(equilibrium({ ...args, elasticity: 0 }).price, Infinity);
  // Elasticity 1: unbounded the fee would double to 2e7; capped at 1.5e7, 28 / 1.5 blobs still want in, 14 fit.
  const capped = equilibrium({ ...args, elasticity: 1, ceiling: 1.5e7 });
  assert.equal(capped.price, 1.5e7);
  assert.ok(Math.abs(capped.toCalldata - (28 / 1.5 - 14)) < 1e-9);
  assert.ok(Math.abs(capped.pricedOut - (28 - 28 / 1.5)) < 1e-9);
  assert.equal(equilibrium({ ...args, elasticity: 1, ceiling: 3e7 }).price, 2e7); // under the ceiling: unchanged
  assert.equal(equilibrium({ ...args, elasticity: 0, ceiling: 3e7 }).toCalldata, 14);
});

test("the replay sends extra data to calldata once blobs cost more, instead of queueing it", () => {
  const cap = CAPACITY.bpo2, ceiling = 2e8;
  const bf = (ceiling * 131072) / (40 * 130044); // a base fee that puts the 40 gas/byte ceiling at 2e8
  assert.ok(Math.abs(calldataCeiling(40, bf) / ceiling - 1) < 1e-12);
  // 14 real blobs per block and 14 more added: 7 per block over the max.
  const args = { blobs: new Uint8Array(1200).fill(14), baseFee: () => bf, hourBlocks: [300, 300, 300, 300], added: [14, 14, 14, 14], cap, elasticity: 0, startFee: 1e8 };
  const none = replayBlocks(args);
  assert.ok(Math.abs(none.endQueue - 7 * 1200) < 1e-6);
  const cd = replayBlocks({ ...args, calldataGas: 40 });
  // The fee overshoots the ceiling by at most one full block's step, and nothing waits.
  assert.ok(Math.max(...cd.fee) < ceiling * Math.exp((7 * 131072) / cap.updateFraction));
  assert.ok(cd.endQueue < 21);
  assert.ok(cd.calldata[3] > 0);
});
