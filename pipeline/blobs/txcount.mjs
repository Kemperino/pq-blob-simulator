#!/usr/bin/env node
// Signed transactions per day on each chain, from its own RPC: samples blocks evenly over the last 24 hours and
// counts the transactions that carry a user signature (not OP Stack deposits, not Arbitrum system or retryable
// transactions). Writes data/raw/txcounts.json.
//   node pipeline/blobs/txcount.mjs [chain ...] [--samples N]
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import * as L from "./lib.mjs";
import { CHAINS } from "./analyze.mjs";

// Transaction types without a user signature: OP deposit; Arbitrum deposit, unsigned, contract, retry,
// submit-retryable and internal.
const UNSIGNED = new Set(["0x7e", "0x64", "0x65", "0x66", "0x68", "0x69", "0x6a"]);
const OUT = new URL("../../data/raw/txcounts.json", import.meta.url);

const args = process.argv.slice(2);
const sIdx = args.indexOf("--samples");
const samples = sIdx >= 0 ? Number(args.splice(sIdx, 2)[1]) : 96;
const out = existsSync(OUT) ? JSON.parse(readFileSync(OUT)) : {};

for (const name of args.length ? args : Object.keys(CHAINS)) {
  const { rpc } = CHAINS[name];
  try {
    const block = async (n) => (await L.rpcBatch(rpc, [["eth_getBlockByNumber", [n === "latest" ? n : "0x" + n.toString(16), false]]]))[0];
    const head = await block("latest");
    const headN = parseInt(head.number), headT = parseInt(head.timestamp);
    // Find the block 24 hours back by interpolation, then refine once.
    let back = await block(Math.max(1, headN - 100000));
    let perSec = (headN - parseInt(back.number)) / (headT - parseInt(back.timestamp));
    const startN = Math.max(1, Math.round(headN - perSec * 86400));
    const start = await block(startN);
    const blocksPerDay = ((headN - startN) / (headT - parseInt(start.timestamp))) * 86400;
    const nums = Array.from({ length: samples }, (_, i) => Math.round(startN + ((i + 0.5) * (headN - startN)) / samples));
    const blocks = await L.rpcBatch(rpc, nums.map((n) => ["eth_getBlockByNumber", ["0x" + n.toString(16), true]]), 4);
    let signed = 0, all = 0;
    const perBlock = [];
    for (const b of blocks) {
      const s = b.transactions.filter((t) => !UNSIGNED.has(t.type)).length;
      signed += s;
      all += b.transactions.length;
      perBlock.push(s);
    }
    const mean = signed / samples;
    const sd = Math.sqrt(perBlock.reduce((a, x) => a + (x - mean) ** 2, 0) / (samples - 1));
    out[name] = {
      fetchedAt: new Date().toISOString(), samples, blocksPerDay,
      signedPerDay: mean * blocksPerDay, allPerDay: (all / samples) * blocksPerDay,
      // Standard error of the daily estimate from block-to-block variation.
      signedPerDayStdErr: (sd / Math.sqrt(samples)) * blocksPerDay,
    };
    console.log(name, Math.round(out[name].signedPerDay), "signed/day ±", Math.round(out[name].signedPerDayStdErr), "of", Math.round(out[name].allPerDay));
  } catch (e) {
    console.error(name, "failed:", e.message);
  }
}
writeFileSync(OUT, JSON.stringify(out, null, 1));
