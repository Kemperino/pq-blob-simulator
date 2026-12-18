#!/usr/bin/env node
// Execution gas used by every block of data/raw/hourly.json (the same blocks feehistory.mjs fetched), from
// eth_feeHistory's gasUsedRatio, and the gas limit sampled across the window. Writes
//   data/raw/gasused.bin   per block: uint8 of gasUsed / gasLimit x 250
//   data/raw/gaslimit.json the gas limit of every 10,000th block
//   node pipeline/blobs/gasused.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import * as L from "./lib.mjs";

const key = readFileSync(`${homedir()}/.config/pq-blob-simulator/alchemy`, "utf8").trim();
const rpc = `https://eth-mainnet.g.alchemy.com/v2/${key}`;
const { firstBlock, blocks } = JSON.parse(readFileSync(new URL("../../data/raw/hourly.json", import.meta.url)));
const last = firstBlock + blocks - 1;

const out = Buffer.alloc(blocks);
const chunks = [];
for (let n = firstBlock; n <= last; n += 1024) chunks.push(n);
for (let c = 0; c < chunks.length; c += 8) {
  const calls = chunks.slice(c, c + 8).map((n) => { const e = Math.min(n + 1023, last); return ["eth_feeHistory", ["0x" + (e - n + 1).toString(16), "0x" + e.toString(16), []]]; });
  const res = await L.rpcBatch(rpc, calls, 8);
  for (const [ri, r] of res.entries()) {
    const start = chunks[c + ri];
    if (parseInt(r.oldestBlock, 16) !== start) throw new Error(`feeHistory returned ${r.oldestBlock} for ${start}`);
    r.gasUsedRatio.forEach((x, j) => (out[start - firstBlock + j] = Math.round(x * 250)));
  }
  if (c % 160 === 0) console.log(`${Math.min(blocks, (c + 8) * 1024)} blocks`);
}
const sample = [];
for (let n = firstBlock; n <= last; n += 10000) sample.push(n);
sample.push(last);
const heads = await L.rpcBatch(rpc, sample.map((n) => ["eth_getBlockByNumber", ["0x" + n.toString(16), false]]), 25);
const limits = heads.map((h) => [parseInt(h.number), parseInt(h.gasLimit)]);
writeFileSync(new URL("../../data/raw/gasused.bin", import.meta.url), out);
writeFileSync(new URL("../../data/raw/gaslimit.json", import.meta.url), JSON.stringify({ fetchedAt: new Date().toISOString(), limits }));
const mean = out.reduce((a, x) => a + x, 0) / blocks / 250;
console.log(`wrote ${blocks} blocks; mean gas used ${(mean * 100).toFixed(1)}% of the limit; limits ${[...new Set(limits.map((l) => l[1]))].join(", ")}`);
