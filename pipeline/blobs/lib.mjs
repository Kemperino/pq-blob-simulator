// Decoders for OP Stack and Arbitrum Nitro blob batches, and a structural model of leanSPHINCS signatures.
// Node standard library only (brotli and zlib come from node:zlib).
import { brotliDecompressSync, brotliCompressSync, inflateSync, constants as Z } from "node:zlib";
import { createHash } from "node:crypto";

// ---------------------------------------------------------------- HTTP and JSON-RPC

export async function getJSON(url, body, tries = 10) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
      if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i >= tries - 1) throw e;
      // Exponential backoff with jitter, capped at 60 s: rate limits here last tens of seconds.
      await new Promise((res) => setTimeout(res, Math.min(60000, 1500 * 2 ** i) * (0.5 + Math.random())));
    }
  }
}

// Batched JSON-RPC: calls is [[method, params], ...]; returns results in order.
export async function rpcBatch(url, calls, chunk = 25) {
  const out = [];
  for (let i = 0; i < calls.length; i += chunk) {
    const body = calls.slice(i, i + chunk).map(([method, params], j) => ({ jsonrpc: "2.0", id: i + j, method, params }));
    let res;
    for (let attempt = 0; ; attempt++) {
      res = await getJSON(url, body);
      const limited = !Array.isArray(res) || res.some((r) => r.error && /limit|rate|too many/i.test(r.error.message));
      if (!limited) break;
      if (attempt >= 8) throw new Error(`RPC batch failed: ${JSON.stringify(res).slice(0, 200)}`);
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
    const byId = new Map(res.map((r) => [r.id, r]));
    for (const c of body) {
      const r = byId.get(c.id);
      if (!r || r.error) throw new Error(`RPC ${c.method} failed: ${JSON.stringify(r?.error)}`);
      out.push(r.result);
    }
  }
  return out;
}

export const hexToBuf = (h) => Buffer.from(h.startsWith("0x") ? h.slice(2) : h, "hex");

// ---------------------------------------------------------------- blob encodings

// OP Stack (op-service/eth/blob.go ToData): 4 field elements carry 127 bytes; bytes [1:5] of the first hold the
// version and a 3-byte length.
export function opBlobToData(b) {
  if (b[1] !== 0) throw new Error(`OP blob: version ${b[1]}`);
  const len = (b[2] << 16) | (b[3] << 8) | b[4];
  const out = Buffer.alloc(130044);
  b.copy(out, 0, 5, 32);
  let opos = 28, ipos = 32;
  const enc = [b[0], 0, 0, 0];
  const field = () => {
    if (b[ipos] & 0xc0) throw new Error("OP blob: invalid field element");
    b.copy(out, opos, ipos + 1, ipos + 32);
    const v = b[ipos];
    opos += 32; ipos += 32;
    return v;
  };
  const reassemble = () => {
    opos--;
    out[opos - 32] = (enc[2] & 0x3f) | ((enc[3] & 0x30) << 2);
    out[opos - 64] = (enc[1] & 0x0f) | ((enc[3] & 0x0f) << 4);
    out[opos - 96] = (enc[0] & 0x3f) | ((enc[1] & 0x30) << 2);
  };
  for (let i = 1; i < 4; i++) enc[i] = field();
  reassemble();
  for (let r = 1; r < 1024 && opos < len; r++) {
    for (let j = 0; j < 4; j++) enc[j] = field();
    reassemble();
  }
  return out.subarray(0, len);
}

// Arbitrum Nitro (util/blobs/blobs.go DecodeBlobs): 31 bytes per field element, then the 6 spare bits of every
// field element; the concatenation over all blobs of a transaction is one RLP byte string.
export function arbBlobsToData(blobs) {
  const parts = [];
  for (const b of blobs) {
    const body = Buffer.alloc(4096 * 31);
    for (let f = 0; f < 4096; f++) b.copy(body, f * 31, f * 32 + 1, f * 32 + 32);
    const spare = [];
    let acc = 0, bits = 0;
    for (let f = 0; f < 4096; f++) {
      acc |= b[f * 32] << bits;
      bits += 6;
      if (bits >= 8) { spare.push(acc & 0xff); acc >>= 8; bits -= 8; }
    }
    parts.push(body, Buffer.from(spare));
  }
  const [data] = rlpItem(Buffer.concat(parts), 0);
  return data;
}

// ---------------------------------------------------------------- RLP

// Decodes the item at `pos`; returns [value (Buffer or array of values), nextPos, headerLength].
export function rlpItem(buf, pos) {
  const b = buf[pos];
  if (b < 0x80) return [buf.subarray(pos, pos + 1), pos + 1, 0];
  if (b < 0xb8) { const l = b - 0x80; return [buf.subarray(pos + 1, pos + 1 + l), pos + 1 + l, 1]; }
  if (b < 0xc0) {
    const ll = b - 0xb7; const l = buf.readUIntBE(pos + 1, ll);
    return [buf.subarray(pos + 1 + ll, pos + 1 + ll + l), pos + 1 + ll + l, 1 + ll];
  }
  let l, start;
  if (b < 0xf8) { l = b - 0xc0; start = pos + 1; } else { const ll = b - 0xf7; l = buf.readUIntBE(pos + 1, ll); start = pos + 1 + ll; }
  const items = [];
  let p = start;
  while (p < start + l) { const [v, n] = rlpItem(buf, p); items.push(v); p = n; }
  items.raw = buf.subarray(pos, start + l);
  return [items, start + l, start - pos];
}

// ---------------------------------------------------------------- OP Stack frames, channels, span batches

export function opFrames(data) {
  if (data[0] !== 0) throw new Error(`derivation version ${data[0]}`);
  const frames = [];
  let p = 1;
  while (p < data.length) {
    const id = data.subarray(p, p + 16).toString("hex");
    const num = data.readUInt16BE(p + 16);
    const len = data.readUInt32BE(p + 18);
    const body = data.subarray(p + 22, p + 22 + len);
    const last = data[p + 22 + len] === 1;
    frames.push({ id, num, body, last });
    p += 23 + len;
  }
  return frames;
}

// Returns { algo, compressed, raw } for a complete channel.
export function opChannel(frames) {
  frames.sort((a, b) => a.num - b.num);
  const compressed = Buffer.concat(frames.map((f) => f.body));
  if (compressed[0] === 1) return { algo: "brotli", compressed, raw: brotliDecompressSync(compressed.subarray(1)) };
  if ((compressed[0] & 0x0f) === 8) return { algo: "zlib", compressed, raw: inflateSync(compressed) };
  throw new Error(`unknown channel compression ${compressed[0]}`);
}

function uvarint(buf, p) {
  let x = 0, s = 1;
  for (;;) { const b = buf[p++]; x += (b & 0x7f) * s; if (b < 0x80) return [x, p]; s *= 128; }
}

// Parses a span batch (without its version byte) far enough to locate its signatures and recipients.
// Offsets are relative to `buf`.
export function spanBatch(buf) {
  let p = 0, relTs, blockCount;
  [relTs, p] = uvarint(buf, p);
  [, p] = uvarint(buf, p); // l1_origin_num
  p += 40; // parent_check, l1_origin_check
  [blockCount, p] = uvarint(buf, p);
  p += Math.ceil(blockCount / 8); // origin_bits
  const blockTxCounts = [];
  for (let i = 0; i < blockCount; i++) { let c; [c, p] = uvarint(buf, p); blockTxCounts.push(c); }
  const n = blockTxCounts.reduce((a, b) => a + b, 0);
  const bitBytes = Math.ceil(n / 8);
  const zeroTo = buf.subarray(p, p + bitBytes);
  p += 2 * bitBytes; // zero_to_bits, y_parity_bits
  const sigStart = p;
  p += 64 * n;
  // Standard bitlists are big-endian integers: bit i (from the least significant end) is tx i.
  const bit = (bytes, i) => (bytes[bytes.length - 1 - (i >> 3)] >> (i & 7)) & 1;
  const tos = [];
  for (let i = 0; i < n; i++) {
    if (bit(zeroTo, i)) tos.push(null);
    else { tos.push(buf.subarray(p, p + 20).toString("hex")); p += 20; }
  }
  return { relTs, blockCount, blockTxCounts, n, sigStart, sigEnd: sigStart + 64 * n, tos };
}

// ---------------------------------------------------------------- Arbitrum Nitro batches

// Returns the signed L2 transactions (raw EIP-2718 bytes) in a Nitro batch payload, in order.
export function arbSignedTxs(payload) {
  if (payload[0] !== 0x00) throw new Error(`Nitro header byte ${payload[0]}`);
  const raw = brotliDecompressSync(payload.subarray(1));
  const txs = [];
  let p = 0;
  const segKinds = {};
  while (p < raw.length) {
    const [seg, next] = rlpItem(raw, p);
    p = next;
    const kind = seg[0];
    segKinds[kind] = (segKinds[kind] || 0) + 1;
    if (kind === 0) walkL2(seg.subarray(1), txs);
    if (kind === 1) walkL2(brotliDecompressSync(seg.subarray(1)), txs);
  }
  return { raw, txs, segKinds };
}

function walkL2(msg, txs) {
  const kind = msg[0];
  if (kind === 4) txs.push(msg.subarray(1)); // L2MessageKind_SignedTx
  else if (kind === 3) { // L2MessageKind_Batch: 8-byte big-endian length, then a nested message
    let p = 1;
    while (p + 8 <= msg.length) {
      const l = Number(msg.readBigUInt64BE(p));
      walkL2(msg.subarray(p + 8, p + 8 + l), txs);
      p += 8 + l;
    }
  }
}

// Byte ranges of v, r and s in a raw signed transaction (legacy or typed).
export function txSigRange(tx) {
  const typed = tx[0] < 0x80;
  const [items] = rlpItem(tx, typed ? 1 : 0);
  const n = items.length;
  const v = items[n - 3], s = items[n - 1];
  const start = v.byteOffset - tx.byteOffset - (v.length === 1 && v[0] < 0x80 ? 0 : 1);
  return { start, end: s.byteOffset - tx.byteOffset + s.length };
}

// ---------------------------------------------------------------- Keccak-256 (for Arbitrum transaction hashes)

const RC = [0x1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n, 0x808bn, 0x80000001n, 0x8000000080008081n,
  0x8000000000008009n, 0x8an, 0x88n, 0x80008009n, 0x8000000an, 0x8000808bn, 0x800000000000008bn, 0x8000000000008089n,
  0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n, 0x800an, 0x800000008000000an, 0x8000000080008081n,
  0x8000000000008080n, 0x80000001n, 0x8000000080008008n];
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const M64 = (1n << 64n) - 1n;
const rotl = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64);
function keccakF(s) {
  for (let r = 0; r < 24; r++) {
    const c = [0, 1, 2, 3, 4].map((x) => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
    for (let x = 0; x < 5; x++) { const d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1); for (let y = 0; y < 25; y += 5) s[x + y] ^= d; }
    const b = new Array(25);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(s[x + 5 * y], ROT[x + 5 * y]);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 25; y += 5) s[x + y] = b[x + y] ^ (~b[((x + 1) % 5) + y] & M64 & b[((x + 2) % 5) + y]);
    s[0] ^= RC[r];
  }
}
export function keccak256(data) {
  const rate = 136;
  const padded = Buffer.alloc(Math.floor(data.length / rate) * rate + rate);
  data.copy(padded);
  padded[data.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const s = new Array(25).fill(0n);
  for (let o = 0; o < padded.length; o += rate) {
    for (let i = 0; i < rate / 8; i++) s[i] ^= padded.readBigUInt64LE(o + 8 * i);
    keccakF(s);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) out.writeBigUInt64LE(s[i], 8 * i);
  return out;
}

// ---------------------------------------------------------------- compression

export const brotli = (buf, quality = 11, lgwin = 24) =>
  brotliCompressSync(buf, { params: { [Z.BROTLI_PARAM_QUALITY]: quality, [Z.BROTLI_PARAM_LGWIN]: lgwin, [Z.BROTLI_PARAM_SIZE_HINT]: buf.length } }).length;

// ---------------------------------------------------------------- leanSPHINCS structure

// Parameters of ethereum/lean-sphincs at 27c690a (evm/sphincs.py): hash values of 20 bytes, layers 5 + 5 + 20
// (bottom first), FORS 17 trees of height 10, WOTS+C 40 chains, a 4-byte counter per layer.
export const LS = { N: 20, LAYERS: [5, 5, 20], K: 17, A: 10, V: 40, PK: 40, SIG: 6772 };

const H = (...parts) => createHash("sha256").update(parts.join("|")).digest();
const bytes = (n, ...seed) => {
  const out = Buffer.alloc(n);
  for (let o = 0, i = 0; o < n; o += 32, i++) H(...seed, i).copy(out, o, 0, Math.min(32, n - o));
  return out;
};

// A byte string with the same layout and the same repeats across one key's signatures as a leanSPHINCS
// signature, without valid hashes. Bytes that depend on the message (randomizer, FORS opening, the bottom one-time
// signature) are fresh; tree nodes, and one-time signatures of tree roots, are functions of the key and their
// position, as in sign() of evm/sphincs.py. `kept` is the signing profile b: the signer uses the first 2^b leaves of
// the top tree and the 20 - b nodes above them are the same in every signature (surrogates).
export function syntheticSignature(key, msgId, kept = 10) {
  const { N, LAYERS, K, A, V } = LS;
  const r = H("index", key, msgId);
  const leaf = [r.readUInt32BE(0) % 32, r.readUInt32BE(4) % 32, r.readUInt32BE(8) % 2 ** kept];
  const tree = [leaf[2] * 32 + leaf[1], leaf[2], 0]; // the tree each layer's leaf sits in
  const parts = [bytes(N, "R", key, msgId), bytes(K * (A + 1) * N, "fors", key, msgId)];
  for (let layer = 0; layer < 3; layer++) {
    // The bottom layer signs the FORS root (fresh); each layer above signs the root of the tree below it.
    const signs = layer === 0 ? ["fors", msgId] : ["root", layer - 1, tree[layer - 1]];
    parts.push(bytes(4 + V * N, "wots", key, layer, ...signs));
    for (let z = 0; z < LAYERS[layer]; z++) {
      if (layer === 2 && z >= kept) parts.push(bytes(N, "surrogate", key, z));
      else parts.push(bytes(N, "node", key, layer, tree[layer], z, (leaf[layer] >> z) ^ 1));
    }
  }
  const sig = Buffer.concat(parts);
  if (sig.length !== LS.SIG) throw new Error(`synthetic signature is ${sig.length} bytes`);
  return sig;
}

export const publicKey = (key) => bytes(LS.PK, "pk", key);
export const keyHash = (key) => bytes(32, "pkhash", key);

// RLP encoding of byte strings, unsigned integers and lists.
export function rlp(x) {
  const len = (n, off) => (n < 56 ? Buffer.from([off + n]) : (() => { const b = Buffer.from(n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, "0"), "hex"); return Buffer.concat([Buffer.from([off + 55 + b.length]), b]); })());
  if (Array.isArray(x)) { const body = Buffer.concat(x.map(rlp)); return Buffer.concat([len(body.length, 0xc0), body]); }
  if (typeof x === "number") x = x === 0 ? Buffer.alloc(0) : Buffer.from(x.toString(16).padStart(Math.ceil(x.toString(16).length / 2) * 2, "0"), "hex");
  if (x.length === 1 && x[0] < 0x80) return x;
  return Buffer.concat([len(x.length, 0x80), x]);
}

// What a PQ transaction carries in place of today's ECDSA signature, under EIP-8141 (frame transactions, PROOF
// frames): the explicit 20-byte sender (an ECDSA transaction recovers it), a leanSPHINCS PROOF frame
// [mode 3, flags 0, target LEANSPHINCS_VERIFIER, [execution gas, 0], 0, key hash || zero msg || pk || signature]
// and the sender's VERIFY frame [mode 1, approve flags, target = sender (empty), [gas, 0], 0, empty]. The rest of the
// transaction (nonce, fees, recipient, value, calldata) stays as it is in today's batch.
const VERIFIER = Buffer.from("00000000000000000000000000000000000081a3", "hex");
const VERIFY_FRAME = rlp([1, 3, Buffer.alloc(0), [30000, 0], 0, Buffer.alloc(0)]);
const PROOF_GAS = 21200 + 575;
const senderBytes = (key) => (/^0x[0-9a-f]{40}$/.test(key) ? Buffer.from(key.slice(2), "hex") : bytes(20, "sender", key));
export function proofFrame(key, msgId, kept = 10) {
  const data = Buffer.concat([keyHash(key), Buffer.alloc(32), publicKey(key), syntheticSignature(key, msgId, kept)]);
  return Buffer.concat([senderBytes(key), rlp([3, 0, VERIFIER, [PROOF_GAS, 0], 0, data]), VERIFY_FRAME]);
}
// Under EIP-8288 aggregation the block keeps each PROOF frame's claim and its proof's length (EIP PR #12787, the
// elided form of EIP-8141's signature hash); the proof leaves the block.
export function strippedProofFrame(key) {
  const data = rlp([Buffer.concat([keyHash(key), Buffer.alloc(32)]), LS.PK + LS.SIG]);
  return Buffer.concat([senderBytes(key), rlp([3, 0, VERIFIER, [PROOF_GAS, 0], 0, data]), VERIFY_FRAME]);
}
