// Replays the real block sequence (data/raw/blocks.bin) through site/model.js's fee update and compares the blob fee
// it produces with the fee Ethereum charged. Starts from the first block's real fee; uses each block's real blob
// count and base fee.  node pipeline/blobs/replay_check.mjs
import { readFileSync } from "node:fs";
import { CAPACITY, nextExcess, feeAt } from "../../site/model.js";
const buf = readFileSync(new URL("../../data/raw/blocks.bin", import.meta.url));
const n = buf.length / 17, cap = CAPACITY.bpo2;
let excess = cap.updateFraction * Math.log(buf.readDoubleLE(1));
let worst = 0, sumErr = 0, worstAt = 0;
for (let i = 0; i < n; i++) {
  const real = buf.readDoubleLE(i * 17 + 1), sim = feeAt(excess, cap.updateFraction);
  const err = Math.abs(sim / real - 1);
  sumErr += err;
  if (err > worst) { worst = err; worstAt = i; }
  excess = nextExcess(excess, buf.readUInt8(i * 17), buf.readDoubleLE(i * 17 + 9), cap);
}
console.log(`${n} blocks: mean fee error ${(100 * sumErr / n).toFixed(4)}%, worst ${(100 * worst).toFixed(4)}% at block ${worstAt}`);
