// Checks the page's fee replay against the real fees, with no PQ added.
//  1. Exact: data/raw/blocks.bin through Ethereum's integer fee rule (fake_exponential), from the first block's
//     header excess blob gas; every block's fee must match.
//  2. Page: site/data/blocks.bin.gz through site/model.js replayBlocks, as the page runs it; hourly error.
//   node pipeline/blobs/replay_check.mjs        (needs ~/.config/pq-blob-simulator/alchemy for step 1)
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { gunzipSync } from "node:zlib";
import { CAPACITY, replayBlocks, decodeBlocks } from "../../site/model.js";

const raw = readFileSync(new URL("../../data/raw/blocks.bin", import.meta.url));
const hourly = JSON.parse(readFileSync(new URL("../../data/raw/hourly.json", import.meta.url)));
const key = readFileSync(`${homedir()}/.config/pq-blob-simulator/alchemy`, "utf8").trim();
const head = await (await fetch(`https://eth-mainnet.g.alchemy.com/v2/${key}`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["0x" + hourly.firstBlock.toString(16), false] }) })).json();
let excess = BigInt(head.result.excessBlobGas);
const F = 11684671n, G = 131072n, T = 14n, M = 21n, C = 8192n;
const fake = (num) => { let i = 1n, out = 0n, acc = F; while (acc > 0n) { out += acc; acc = (acc * num) / (F * i); i++; } return out / F; };
let bad = 0;
const n = raw.length / 17;
for (let i = 0; i < n; i++) {
  if (fake(excess) !== BigInt(Math.round(raw.readDoubleLE(i * 17 + 1)))) bad++;
  const used = BigInt(raw[i * 17]) * G, base = BigInt(Math.round(raw.readDoubleLE(i * 17 + 9)));
  const fee = fake(excess);
  // EIP-7918 calc_excess_blob_gas: shortfall check first, then the reserve-price branch.
  excess = excess + used < T * G ? 0n : C * base > G * fee ? excess + (used * (M - T)) / M : excess + used - T * G;
}
console.log(`exact integer replay: ${n} blocks, ${bad} fee mismatches`);

const snap = JSON.parse(readFileSync(new URL("../../site/data/snapshot.json", import.meta.url)));
const H = snap.history.hourly;
const buf = gunzipSync(readFileSync(new URL("../../site/data/blocks.bin.gz", import.meta.url)));
const data = decodeBlocks(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), H.blockCount);
const r = replayBlocks({ ...data, hourBlocks: H.blocks, added: [], cap: CAPACITY.bpo2, elasticity: 1, startFee: H.firstFee ?? H.fee[0] });
const err = H.fee.map((f, i) => Math.abs(r.feeBase[i] / f - 1)).sort((a, b) => a - b);
const q = (p) => (100 * err[Math.floor(p * (err.length - 1))]).toFixed(2) + "%";
console.log(`page replay: ${H.fee.length} hours, hourly fee error median ${q(0.5)}, p90 ${q(0.9)}, p99 ${q(0.99)}, max ${q(1)}`);
