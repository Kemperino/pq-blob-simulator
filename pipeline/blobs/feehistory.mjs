#!/usr/bin/env node
// Every Ethereum block of the last N days from eth_feeHistory (1,024 blocks per call): blob fee, execution base fee,
// and blobs used (blobGasUsedRatio × the max of the active blob schedule). Writes
//   data/raw/blocks.bin   per block: uint8 blobs, float64 blob base fee (wei), float64 base fee (wei)
//   data/raw/hourly.json  per hour: blocks, blobs, mean and max blob fee, median base fee (for the page)
//   node pipeline/blobs/feehistory.mjs [--days 183]
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import * as L from "./lib.mjs";

const args = process.argv.slice(2);
const i = args.indexOf("--days");
const days = i >= 0 ? Number(args[i + 1]) : 183;
const key = readFileSync(`${homedir()}/.config/pq-blob-simulator/alchemy`, "utf8").trim();
const rpc = `https://eth-mainnet.g.alchemy.com/v2/${key}`;
const MAX_BLOBS = 21; // BPO2, active since 7 Jan 2026: the whole window

const call = async (method, params) => (await L.rpcBatch(rpc, [[method, params]]))[0];
const head = await call("eth_getBlockByNumber", ["latest", false]);
const headN = parseInt(head.number), headT = parseInt(head.timestamp);
// Midnight UTC `days` ago, at 12 s per slot (missed slots make the first block a little later, never earlier).
const startT = Math.floor(headT / 86400) * 86400 - days * 86400, endT = Math.floor(headT / 86400) * 86400;
let first = headN - Math.ceil((headT - startT) / 12);
while (parseInt((await call("eth_getBlockByNumber", ["0x" + first.toString(16), false])).timestamp) < startT) first += 50;
while (parseInt((await call("eth_getBlockByNumber", ["0x" + (first - 1).toString(16), false])).timestamp) >= startT) first--;

const blobs = [], blobFee = [], baseFee = [];
const chunks = [];
for (let n = first; n <= headN; n += 1024) chunks.push(n);
// Several chunks per HTTP request; feeHistory's newest block is the last of its range.
for (let c = 0; c < chunks.length; c += 8) {
  const calls = chunks.slice(c, c + 8).map((n) => { const last = Math.min(n + 1023, headN); return ["eth_feeHistory", ["0x" + (last - n + 1).toString(16), "0x" + last.toString(16), []]]; });
  const res = await L.rpcBatch(rpc, calls, 8);
  for (const [ri, r] of res.entries()) {
    const k = r.blobGasUsedRatio.length;
    if (parseInt(r.oldestBlock, 16) !== chunks[c + ri]) throw new Error(`feeHistory returned ${r.oldestBlock} for ${chunks[c + ri]}`);
    for (let j = 0; j < k; j++) {
      blobs.push(Math.round(r.blobGasUsedRatio[j] * MAX_BLOBS));
      blobFee.push(parseInt(r.baseFeePerBlobGas[j], 16));
      baseFee.push(parseInt(r.baseFeePerGas[j], 16));
    }
  }
  if (c % 160 === 0) console.log(`${blobs.length} blocks`);
}
// Timestamps: blocks are numbered from `first`; map each block to its hour by interpolating between sampled blocks.
const n = blobs.length;
const anchors = [];
for (let a = 0; a < n; a += 300) anchors.push([a, parseInt((await call("eth_getBlockByNumber", ["0x" + (first + a).toString(16), false])).timestamp)]);
anchors.push([n - 1, parseInt((await call("eth_getBlockByNumber", ["0x" + (first + n - 1).toString(16), false])).timestamp)]);
const hours = new Map();
for (let s = 0; s < anchors.length - 1; s++) {
  const [a0, t0] = anchors[s], [a1, t1] = anchors[s + 1];
  for (let a = a0; a < (s === anchors.length - 2 ? a1 + 1 : a1); a++) {
    const t = t0 + ((t1 - t0) * (a - a0)) / Math.max(1, a1 - a0);
    if (t >= endT) continue;
    const h = Math.floor(t / 3600) * 3600;
    if (!hours.has(h)) hours.set(h, { blocks: 0, blobs: 0, feeSum: 0, feeMax: 0, base: [] });
    const e = hours.get(h);
    e.blocks++; e.blobs += blobs[a]; e.feeSum += blobFee[a]; e.feeMax = Math.max(e.feeMax, blobFee[a]); e.base.push(baseFee[a]);
  }
}
const hourly = [...hours.entries()].sort((x, y) => x[0] - y[0]).map(([h, e]) => {
  e.base.sort((x, y) => x - y);
  return [h, e.blocks, e.blobs, Math.round(e.feeSum / e.blocks), e.feeMax, e.base[e.base.length >> 1]];
});
const buf = Buffer.alloc(n * 17);
for (let a = 0; a < n; a++) { buf.writeUInt8(blobs[a], a * 17); buf.writeDoubleLE(blobFee[a], a * 17 + 1); buf.writeDoubleLE(baseFee[a], a * 17 + 9); }
writeFileSync(new URL("../../data/raw/blocks.bin", import.meta.url), buf);
writeFileSync(new URL("../../data/raw/hourly.json", import.meta.url), JSON.stringify({
  fetchedAt: new Date().toISOString(), firstBlock: first, blocks: n, maxBlobs: MAX_BLOBS,
  columns: ["hourStartUnix", "blocks", "blobs", "meanBlobFeeWei", "maxBlobFeeWei", "medianBaseFeeWei"], hourly,
}));
console.log(`wrote ${n} blocks from ${first}, ${hourly.length} hours`);
