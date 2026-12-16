#!/usr/bin/env node
// Daily signed transactions for an OP Stack chain that Dune does not index, from its own RPC: for each day, samples
// evenly spaced blocks across the day and counts the transactions that are not deposits (type 0x7e). OP Stack blocks
// come at a fixed interval from genesis, so a day's block range is exact. Writes data/raw/<chain>_tx_daily.csv.
//   node pipeline/blobs/txhistory.mjs xlayer [--days 183] [--samples 96]
import { writeFileSync } from "node:fs";
import * as L from "./lib.mjs";
import { CHAINS, rpcFor } from "./analyze.mjs";

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? Number(args.splice(i, 2)[1]) : def; };
const days = opt("--days", 183), samples = opt("--samples", 96);
const name = args[0];
const rpc = rpcFor(name);
const block = async (n, full = false) => (await L.rpcBatch(rpc, [["eth_getBlockByNumber", [n === "latest" ? n : "0x" + n.toString(16), full]]]))[0];

// Fixed block time: derive genesis number and time from two blocks a long way apart.
const head = await block("latest");
const headN = parseInt(head.number), headT = parseInt(head.timestamp);
const old = await block(headN - 10_000_000);
const blockTime = (headT - parseInt(old.timestamp)) / 10_000_000;
if (Math.abs(blockTime - Math.round(blockTime)) > 1e-6) throw new Error(`block time not constant: ${blockTime}`);
const at = (t) => headN - Math.round((headT - t) / blockTime);

const today = Math.floor(headT / 86400) * 86400;
const rows = ["day,signed,signed_stderr,samples"];
for (let d = days; d >= 1; d--) {
  const start = today - d * 86400, n0 = at(start), n1 = at(start + 86400);
  const nums = Array.from({ length: samples }, (_, i) => Math.round(n0 + ((i + 0.5) * (n1 - n0)) / samples));
  const blocks = await L.rpcBatch(rpc, nums.map((n) => ["eth_getBlockByNumber", ["0x" + n.toString(16), true]]), 16);
  for (const [i, b] of blocks.entries()) if (Math.abs(parseInt(b.timestamp) - (start + (nums[i] - n0) * blockTime)) > blockTime) throw new Error(`block ${nums[i]} has an unexpected timestamp`);
  const per = blocks.map((b) => b.transactions.filter((t) => t.type !== "0x7e").length);
  const mean = per.reduce((a, x) => a + x, 0) / samples;
  const sd = Math.sqrt(per.reduce((a, x) => a + (x - mean) ** 2, 0) / (samples - 1));
  const perDay = (n1 - n0);
  rows.push(`${new Date(start * 1000).toISOString().slice(0, 10)},${Math.round(mean * perDay)},${Math.round((sd / Math.sqrt(samples)) * perDay)},${samples}`);
  if (d % 30 === 0) console.log(name, rows.at(-1));
}
writeFileSync(new URL(`../../data/raw/${name}_tx_daily.csv`, import.meta.url), `# ${name} signed transactions per day from ${CHAINS[name].stack} RPC block samples, fetched ${new Date().toISOString()}\n` + rows.join("\n") + "\n");
console.log("wrote", rows.length - 1, "days");
