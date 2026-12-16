#!/usr/bin/env node
// Measures what leanSPHINCS signatures do to real L2 batches.
//
//   node pipeline/blobs/analyze.mjs [chain ...] [--batches N]
//
// For each chain it downloads blob transactions spread over the last 24 hours from Blobscan, decodes their batches (OP Stack
// channels or Nitro batches), finds every transaction's ECDSA signature in the decompressed batch, and looks up the
// sender of every transaction on the chain's own RPC. It then rebuilds each batch with the signatures replaced,
// recompresses it with the chain's compressor at the setting that reproduces its real size, splits it into channels
// no larger than the chain posts today, and records the compressed bytes. Results go to data/raw/blobs/<chain>.json.
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import * as L from "./lib.mjs";

const OUT = new URL("../../data/raw/blobs/", import.meta.url);
const ENTRYPOINTS = new Set(["0x0000000071727de22e5e9d8baf0edac6f37da032", "0x5ff137d4b0fdcd49dca30c7cf57e578a026d2789", "0x4337084d9e255ff0702461cf8895ce9e3b5ff108"]);
const HANDLE_OPS = new Set(["0x765e827f", "0x1fad948c"]); // handleOps of EntryPoint v0.7/v0.8 and v0.6

// genesis: the L2 genesis block number and block time from the superchain registry, which span batches need to map
// their relative timestamp to blocks. "search" finds the first OP Stack block on the chain's RPC.
export const CHAINS = {
  base: { stack: "op", blobscan: "base", rpc: "https://base-rpc.publicnode.com", genesis: { number: 0, blockTime: 2 } },
  optimism: { stack: "op", blobscan: "optimism", rpc: "https://optimism-rpc.publicnode.com", genesis: { number: 105235063, blockTime: 2 } },
  ink: { stack: "op", blobscan: "ink", rpc: "https://rpc-gel.inkonchain.com", genesis: { number: 0, blockTime: 1 } },
  unichain: { stack: "op", blobscan: "unichain", rpc: "https://mainnet.unichain.org", genesis: { number: 0, blockTime: 1 } },
  worldchain: { stack: "op", blobscan: "world", rpc: "https://worldchain-mainnet.g.alchemy.com/public", genesis: { number: 0, blockTime: 2 } },
  xlayer: { stack: "op", blobscan: "xlayer", rpc: "https://rpc.xlayer.tech", genesis: "search" },
  arbitrum: { stack: "arb", blobscan: "arbitrum", rpc: "https://arbitrum-one-rpc.publicnode.com" },
  robinhood: { stack: "arb", blobscan: "robinhood", rpc: "https://rpc.mainnet.chain.robinhood.com", rpcChunk: 10 },
};

// Alchemy endpoints, used when ~/.config/pq-blob-simulator/alchemy holds a key; the public RPCs above otherwise.
const ALCHEMY = { base: "base", optimism: "opt", ink: "ink", unichain: "unichain", worldchain: "worldchain", xlayer: "xlayer", arbitrum: "arb", robinhood: "robinhood" };
const KEY_FILE = `${homedir()}/.config/pq-blob-simulator/alchemy`;
const ALCHEMY_KEY = existsSync(KEY_FILE) ? readFileSync(KEY_FILE, "utf8").trim() : null;
export const rpcFor = (name) => (ALCHEMY_KEY && ALCHEMY[name] ? `https://${ALCHEMY[name]}-mainnet.g.alchemy.com/v2/${ALCHEMY_KEY}` : CHAINS[name].rpc);

const SHARES = [0.01, 0.1, 0.5, 1];
const SETTINGS = [[9, 22], [10, 22], [11, 22]];

// A deterministic PRNG, so runs are reproducible.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

// Blobscan answers errors with a JSON object instead of the expected shape; retry those.
async function blobscan(url, ok) {
  for (let i = 0; ; i++) {
    const res = await L.getJSON(url);
    if (ok(res)) return res;
    if (i >= 6) throw new Error(`Blobscan ${url}: ${JSON.stringify(res).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
  }
}

// `count` groups of `perGroup` consecutive blob transactions, spread evenly in time over the last `spanDays` days:
// group k is the newest `perGroup` blob transactions before now - spanDays * (k + 0.5) / count. Batch contents change
// over the day and between days (OP Mainnet swings from a few large-calldata transactions to thousands of small
// ones). Blobscan keeps blob data past the ~18 days nodes keep it.
async function blobTxs(rollup, count, perGroup, spanDays) {
  const now = Date.now(), groups = [];
  for (let k = 0; k < count; k++) {
    const end = new Date(now - (spanDays * 86400000 * (k + 0.5)) / count).toISOString();
    const url = `https://api.blobscan.com/transactions?rollups=${rollup}&ps=${perGroup}&endDate=${end}`;
    const txs = (await blobscan(url, (r) => Array.isArray(r.transactions))).transactions;
    if (txs.length) groups.push(txs.reverse()); // oldest first, so a channel's frames come in order
  }
  return groups;
}

const blobData = async (vh) => L.hexToBuf(await blobscan(`https://api.blobscan.com/blobs/${vh}/data`, (r) => typeof r === "string"));

// Each batch: { raw, compressedSize, blobs, txs: [{ start, end, hash }] } with signature ranges into raw.
async function opBatches(txs) {
  const frames = new Map();
  const blobsOf = new Map();
  for (const t of txs) {
    for (const b of t.blobs) {
      for (const f of L.opFrames(L.opBlobToData(await blobData(b.versionedHash)))) {
        if (!frames.has(f.id)) frames.set(f.id, []);
        frames.get(f.id).push(f);
        blobsOf.set(f.id, (blobsOf.get(f.id) || 0) + 1);
      }
    }
  }
  const out = [];
  for (const [id, fs] of frames) {
    const nums = new Set(fs.map((f) => f.num));
    const last = fs.find((f) => f.last);
    if (!last || nums.size !== last.num + 1) continue; // incomplete channel at the edge of the sample
    const ch = L.opChannel(fs);
    const items = [];
    const spans = [];
    let p = 0;
    while (p < ch.raw.length) {
      const [batch, next] = L.rlpItem(ch.raw, p);
      p = next;
      const base = batch.byteOffset - ch.raw.byteOffset;
      if (batch[0] === 0) {
        const [fields] = L.rlpItem(batch, 1);
        for (const tx of fields[4]) {
          // A typed transaction is an RLP byte string; a legacy one is an RLP list.
          const raw = Array.isArray(tx) ? tx.raw : tx;
          const r = L.txSigRange(raw);
          const at = raw.byteOffset - ch.raw.byteOffset;
          items.push({ start: at + r.start, end: at + r.end, hash: "0x" + L.keccak256(raw).toString("hex") });
        }
      } else if (batch[0] === 1) {
        const sb = L.spanBatch(batch.subarray(1));
        spans.push(sb);
        for (let i = 0; i < sb.n; i++) items.push({ start: base + 1 + sb.sigStart + 64 * i, end: base + 1 + sb.sigStart + 64 * (i + 1), span: true });
      } else throw new Error(`batch type ${batch[0]}`);
    }
    out.push({ id, algo: ch.algo, raw: ch.raw, compressedSize: ch.compressed.length - (ch.algo === "brotli" ? 1 : 0), blobs: blobsOf.get(id), txs: items, spans });
  }
  return out;
}

async function arbBatches(txs) {
  const out = [];
  for (const t of txs) {
    const blobs = [];
    for (const b of t.blobs) blobs.push(await blobData(b.versionedHash));
    const payload = L.arbBlobsToData(blobs);
    const { raw, txs: signed } = L.arbSignedTxs(payload);
    const items = signed.map((tx) => {
      const r = L.txSigRange(tx);
      const at = tx.byteOffset - raw.byteOffset;
      return { start: at + r.start, end: at + r.end, hash: "0x" + L.keccak256(tx).toString("hex") };
    });
    out.push({ id: t.hash, algo: "brotli", raw, compressedSize: payload.length - 1, blobs: blobs.length, txs: items });
  }
  return out;
}

// The OP Stack genesis block: the block before the first one whose first transaction is an L1-info deposit
// (type 0x7e), since the genesis block itself carries no deposit.
async function findGenesis(rpc) {
  const block = async (n) => (await L.rpcBatch(rpc, [["eth_getBlockByNumber", ["0x" + n.toString(16), true]]]))[0];
  const isOp = async (n) => (await block(n)).transactions[0]?.type === "0x7e";
  let lo = 0, hi = parseInt((await L.rpcBatch(rpc, [["eth_blockNumber", []]]))[0], 16);
  while (lo < hi) { const mid = Math.floor((lo + hi) / 2); (await isOp(mid)) ? (hi = mid) : (lo = mid + 1); }
  const [a, b] = [await block(lo), await block(lo + 1)];
  return { number: lo - 1, blockTime: parseInt(b.timestamp) - parseInt(a.timestamp) };
}

// Looks up sender, recipient, type and EntryPoint user operations of every transaction: by hash for batches that
// carry whole transactions, and by position in the chain's blocks for span batches.
async function attachSenders(cfg, batch) {
  const hashed = batch.txs.filter((t) => t.hash);
  if (hashed.length) {
    const res = await L.rpcBatch(rpcFor(cfg.name), hashed.map((t) => ["eth_getTransactionByHash", [t.hash]]), cfg.rpcChunk ?? 50);
    res.forEach((r, i) => {
      if (!r) throw new Error(`transaction ${hashed[i].hash} not found: decoding is wrong`);
      Object.assign(hashed[i], describe(r));
    });
  }
  if (!batch.spans?.length) return;
  if (cfg.genesis === "search") cfg.genesis = await findGenesis(rpcFor(cfg.name));
  const spanTxs = batch.txs.filter((t) => t.span);
  let k = 0;
  for (const sb of batch.spans) {
    const start = cfg.genesis.number + sb.relTs / cfg.genesis.blockTime;
    const blocks = await L.rpcBatch(rpcFor(cfg.name), sb.blockTxCounts.map((_, i) => ["eth_getBlockByNumber", ["0x" + (start + i).toString(16), true]]), 10);
    let j = 0;
    blocks.forEach((b, i) => {
      const user = b.transactions.filter((t) => t.type !== "0x7e");
      if (user.length !== sb.blockTxCounts[i]) throw new Error(`block ${start + i}: ${user.length} txs on chain, ${sb.blockTxCounts[i]} in batch`);
      for (const t of user) {
        const to = t.to?.toLowerCase() ?? null;
        if ((sb.tos[j] ? "0x" + sb.tos[j] : null) !== to) throw new Error(`block ${start + i}: recipient mismatch`);
        Object.assign(spanTxs[k++], describe(t));
        j++;
      }
    });
  }
}

function describe(r) {
  const to = r.to?.toLowerCase() ?? null;
  let userOps = 0;
  if (to && ENTRYPOINTS.has(to) && HANDLE_OPS.has(r.input.slice(0, 10))) {
    const word = (i) => parseInt(r.input.slice(10 + 64 * i, 10 + 64 * (i + 1)), 16);
    userOps = word(word(0) / 32);
  }
  return { from: r.from.toLowerCase(), to, type: r.type, userOps, auths: r.authorizationList?.length || 0 };
}

// Rebuilds the batch with each transaction's signature replaced by replace(tx) (or kept, when it returns null).
// Returns the bytes and, per transaction (and a final entry for the bytes after the last signature), its length and
// how many of those bytes are new proof-frame bytes.
function rebuild(batch, replace) {
  const parts = [], pieces = [];
  let p = 0;
  for (const t of batch.txs) {
    parts.push(batch.raw.subarray(p, t.start));
    const r = replace(t);
    parts.push(r ?? batch.raw.subarray(t.start, t.end));
    pieces.push({ len: t.start - p + (r ? r.length : t.end - t.start), fresh: r ? r.length : 0 });
    p = t.end;
  }
  parts.push(batch.raw.subarray(p));
  pieces.push({ len: batch.raw.length - p, fresh: 0 });
  return { buf: Buffer.concat(parts), pieces };
}

// Compressed size of a rebuilt batch split into channels of at most `cap` compressed bytes, as a batcher would. The
// batcher's size estimate counts new proof-frame bytes as incompressible (signatures are hash output) and the rest
// at the batch's own compression ratio.
function channelled({ buf, pieces }, cap, [q, w], ratio) {
  let total = 0, start = 0, end = 0, est = 0;
  const flush = () => { if (end > start) total += L.brotli(buf.subarray(start, end), q, w); start = end; est = 0; };
  for (const { len, fresh } of pieces) {
    const e = fresh + (len - fresh) * ratio;
    if (est + e > cap && est > 0) flush();
    end += len;
    est += e;
  }
  flush();
  return total;
}

async function analyze(name, nBatches, spanDays) {
  const cfg = { ...CHAINS[name], name };
  // An OP channel can span consecutive blob transactions, so each OP group takes three and keeps one complete channel.
  const groups = await blobTxs(cfg.blobscan, nBatches, cfg.stack === "op" ? 3 : 1, spanDays);
  const txs = groups.flat();
  const batches = [];
  for (const g of groups) {
    const got = cfg.stack === "op" ? await opBatches(g) : await arbBatches(g);
    if (got.length) batches.push({ ...got[0], time: g[0].blockTimestamp });
  }
  if (!batches.length) throw new Error("no complete batch in sample");
  const results = [];
  for (const b of batches) {
    await attachSenders(cfg, b);
    const n = b.txs.length;
    // The compressor setting whose one-shot size is closest to what the chain actually posted.
    const fits = SETTINGS.map((s) => ({ s, size: L.brotli(b.raw, ...s) }));
    const best = fits.reduce((a, c) => (Math.abs(c.size - b.compressedSize) < Math.abs(a.size - b.compressedSize) ? c : a));
    const cap = b.blobs * 130044;
    const ratio = best.size / b.raw.length;
    const c0 = channelled(rebuild(b, () => null), cap, best.s, ratio);
    const noSig = channelled(rebuild(b, () => Buffer.alloc(0)), cap, best.s, ratio);
    // Adoption by account: random senders move to PQ, with all their transactions, until the share of
    // transactions reaches the target.
    const bySender = new Map();
    for (const t of b.txs) bySender.set(t.from, (bySender.get(t.from) || 0) + 1);
    const order = [...bySender.keys()];
    const rand = rng(n);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    const inline = {};
    for (const share of SHARES) {
      const pq = new Set();
      let covered = 0;
      for (const s of order) { if (covered >= share * n) break; pq.add(s); covered += bySender.get(s); }
      const msg = new Map();
      const next = (t) => { const k = msg.get(t.from) || 0; msg.set(t.from, k + 1); return k; };
      const standard = channelled(rebuild(b, (t) => (pq.has(t.from) ? L.proofFrame(t.from, next(t), 10) : null)), cap, best.s, ratio);
      msg.clear();
      const automated = channelled(rebuild(b, (t) => (pq.has(t.from) ? L.proofFrame(t.from, next(t), 20) : null)), cap, best.s, ratio);
      // Whole accounts adopt, so the share reached can overshoot the target share when one sender is large.
      inline[share] = { pqTxs: covered, actualShare: covered / n, addedPerPqTx: (standard - c0) / covered, addedPerPqTxAutomated: (automated - c0) / covered };
    }
    const agg = channelled(rebuild(b, (t) => L.strippedProofFrame(t.from)), cap, best.s, ratio);
    // Everything replaced: the aggregated frame for every transaction, as a sanity bound on the frame overhead.
    const types = {};
    for (const t of b.txs) types[t.type] = (types[t.type] || 0) + 1;
    const r = {
      batch: b.id, time: b.time, blobs: b.blobs, txs: n, rawBytes: b.raw.length, postedBytes: b.compressedSize,
      compressor: { quality: best.s[0], lgwin: best.s[1], oneShotBytes: best.size, recompressedBytes: c0, rebuiltOverPosted: c0 / b.compressedSize },
      senders: bySender.size, repeatShare: 1 - bySender.size / n,
      topSenderShare: Math.max(...bySender.values()) / n,
      userOps: b.txs.reduce((a, t) => a + t.userOps, 0), entryPointTxs: b.txs.filter((t) => ENTRYPOINTS.has(t.to)).length,
      authorizations: b.txs.reduce((a, t) => a + t.auths, 0), types,
      ecdsaSigBytesPerTx: (c0 - noSig) / n, bytesPerTx: c0 / n,
      inline, aggregatedDeltaPerTx: (agg - c0) / n,
    };
    console.log(name, JSON.stringify({ txs: n, blobs: b.blobs, B_per_tx: r.bytesPerTx.toFixed(0), sig: r.ecdsaSigBytesPerTx.toFixed(1), repeat: r.repeatShare.toFixed(2), inline100: inline[1].addedPerPqTx.toFixed(0), inline10: inline[0.1].addedPerPqTx.toFixed(0), agg: r.aggregatedDeltaPerTx.toFixed(1), q: best.s[0], fit: (best.size / b.compressedSize).toFixed(3), rebuilt: (c0 / b.compressedSize).toFixed(3) }));
    results.push(r);
  }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(new URL(`${name}.json`, OUT), JSON.stringify({ chain: name, fetchedAt: new Date().toISOString(), spanDays, sampleBlobTxs: txs.map((t) => t.hash), batches: results }, null, 1));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const nIdx = args.indexOf("--batches");
  const nBatches = nIdx >= 0 ? Number(args.splice(nIdx, 2)[1]) : 12;
  const dIdx = args.indexOf("--days");
  const spanDays = dIdx >= 0 ? Number(args.splice(dIdx, 2)[1]) : 18;
  for (const name of args.length ? args : Object.keys(CHAINS)) {
    try { await analyze(name, nBatches, spanDays); } catch (e) { console.error(name, "failed:", e.stack); }
  }
}
