// The cost model: how many blob bytes post-quantum (PQ) signatures add per chain, and what that does to the
// EIP-4844 blob fee. Pure functions; the page (app.js) and the tests import it.
//
// Per-chain byte costs come from pipeline/blobs/analyze.mjs, which rebuilds real L2 batches with leanSPHINCS proof
// frames in place of their ECDSA signatures and recompresses them with the chain's own compressor.

export const GAS_PER_BLOB = 131072;
export const BLOB_BASE_COST = 8192; // EIP-7918: the blob fee floor is base fee x 8192 / 131072 = base fee / 16
export const MIN_BLOB_BASE_FEE = 1;
export const SLOTS_PER_DAY = 7200;

// The measurements use the 160-bit parameters (6,772 B signature, 40 B key). Another scheme shifts the bytes a PQ
// transaction adds by its size difference, since signature bytes do not compress.
export const MEASURED_SCHEME = { sigBytes: 6772, pkBytes: 40 };
// limits: signing requests per key for the standard and automated key profiles.
export const SCHEMES = {
  ls160: { label: "leanSPHINCS, 160-bit (repo, 14 Dec 2026)", sigBytes: 6772, pkBytes: 40, limits: [130687, 33981680] },
  ls143: { label: "leanSPHINCS, 143-bit (EIP-8141 text, hegota-devnet-0)", sigBytes: 5646, pkBytes: 36, limits: [340000, 32610000] },
};

export const CAPACITY = {
  bpo2: { label: "BPO2, live (14 / 21)", target: 14, max: 21, updateFraction: 11684671 },
  // go-ethereum params/config.go DefaultBPO3BlobConfig; EIP-8138 leaves BPO3's values TODO.
  bpo3: { label: "BPO3, no date (21 / 32, geth default)", target: 21, max: 32, updateFraction: 20609697 },
  // The staged-capacity proposal (gist nflaig): 22 / 33 with the update fraction scaled to capacity.
  bpo2833: { label: "Proposal (22 / 33)", target: 22, max: 33, updateFraction: 18361626 },
};

// Used for chains without a batch measurement when the snapshot carries no average of the measured chains
// (p.fallback, which build_snapshot.py computes weighted by signed transactions).
export const FALLBACK = { inline: [[0, 6830, 6870], [1, 6810, 6850]], aggDeltaPerTx: -45 };

export const DEFAULTS = {
  scheme: "ls160",
  capacity: "bpo2",
  // Aggregation (future, EIP-8288-style): each L2 batch carries one aggregate proof, ~322 KB compressed as the
  // EIP-8288 OP Stack proof of concept measured it.
  proofBytes: 322000,
  elasticity: 1,
  // Calldata fallback: gas per calldata byte a batcher pays instead of blobs, or 0 for none. The default is Glamsterdam.
  calldataGas: 64,
};

// The EIP-7623 floor (live since Pectra) charges 40 gas per nonzero calldata byte; compressed batches are nearly all
// nonzero bytes. Glamsterdam (mainnet 26 Jan 2027) ships EIP-7976, 64 gas for every byte, and its mainnet
// configuration sets 200M gas as the clients' default gas limit target (EIP-8261; validators can still choose).
// gasLimit: the block gas limit that comes with each price.
export const CALLDATA = {
  0: { label: "Off: data waits for blobs" },
  40: { label: "40 gas/byte, 60M blocks (today)", gasLimit: 60e6 },
  64: { label: "64 gas/byte, 200M blocks (Glamsterdam)", gasLimit: 200e6 },
};
// Mean gas used per mainnet block, 1,024 blocks to 18 Dec 2026 (51% of 60M). The fit check assumes L1 use stays there.
export const L1_GAS_USED = 30.7e6;

// The blob fee (wei per blob gas) above which a batch byte is cheaper as calldata. A blob carries 131,072 gas and
// 130,044 usable bytes; calldata costs calldataGas x base fee per byte. Priority fees are left out.
export function calldataCeiling(calldataGas, baseFeeWei) {
  return calldataGas > 0 ? (calldataGas * baseFeeWei * 130044) / GAS_PER_BLOB : Infinity;
}

// Linear interpolation in a measured curve [[share, standard, automated], ...].
function interp(curve, share, col) {
  if (share <= curve[0][0]) return curve[0][col];
  for (let i = 1; i < curve.length; i++) {
    if (share <= curve[i][0]) {
      const [a, b] = [curve[i - 1], curve[i]];
      return a[col] + ((b[col] - a[col]) * (share - a[0])) / (b[0] - a[0]);
    }
  }
  return curve.at(-1)[col];
}

// Compressed bytes one PQ transaction adds to its chain's batches over the same transaction signed with ECDSA.
export function inlineAddedBytes(c, p) {
  const curve = c.measured?.inline ?? p.fallback?.inline ?? FALLBACK.inline;
  const s = SCHEMES[p.scheme];
  const shift = s.sigBytes + s.pkBytes - MEASURED_SCHEME.sigBytes - MEASURED_SCHEME.pkBytes;
  return interp(curve, c.pqShare, 1) + shift; // column 1: the standard key profile
}

// One proof per batch: a chain that posts a batch every batchIntervalSec seconds posts a proof as often.
export function proofBytesPerDay(p, batchIntervalSec) {
  return (p.proofBytes * 86400) / batchIntervalSec;
}

// chains: [{ key, blobsPerDay, signedTxPerDay, usableBytesPerBlob, batchIntervalSec, measured, pqShare,
//            mode: "inline" | "aggregated", stateDiffs }]
export function chainResults(chains, p) {
  const rows = chains.map((c) => {
    // A chain that posts state diffs carries no signatures in its blobs, and a chain that posts no Ethereum blobs
    // (alt-DA, or not labelled) adds no Ethereum blob demand.
    const pqTxPerDay = c.stateDiffs || !c.blobsPerDay ? 0 : (c.signedTxPerDay || 0) * c.pqShare;
    // An ERC-4337 bundle carries one more signature per user operation in its calldata; a PQ account's user
    // operation carries a leanSPHINCS signature there instead. Those signatures are calldata, not PROOF frames, so
    // EIP-8288 aggregation does not remove them: under aggregation only the transaction's own frame shrinks.
    const userOps = c.measured?.userOpsPerTx ?? 0;
    const perSig = inlineAddedBytes(c, p);
    const perTx = perSig * (1 + userOps);
    const perTxAgg = (c.measured?.aggDeltaPerTx ?? p.fallback?.aggDeltaPerTx ?? FALLBACK.aggDeltaPerTx) + userOps * perSig;
    const inline = pqTxPerDay * perTx;
    const agg = pqTxPerDay * perTxAgg;
    const proof = c.batchIntervalSec ? proofBytesPerDay(p, c.batchIntervalSec) : 0;
    const mode = c.mode;
    let addedBytesPerDay = 0;
    let fixedBytesPerDay = 0;
    if (pqTxPerDay > 0 && mode === "inline") addedBytesPerDay = inline;
    if (pqTxPerDay > 0 && mode === "aggregated") {
      addedBytesPerDay = agg;
      fixedBytesPerDay = proof;
    }
    const addedBlobsPerDay = (addedBytesPerDay + fixedBytesPerDay) / c.usableBytesPerBlob;
    return {
      ...c,
      mode,
      pqTxPerDay,
      inlineBytesPerPqTx: perTx,
      // Bytes per PQ transaction in the mode used, with the chain's proof stream shared over its PQ transactions.
      bytesPerPqTx: pqTxPerDay > 0 ? (addedBytesPerDay + fixedBytesPerDay) / pqTxPerDay : mode === "aggregated" ? perTxAgg : perTx,
      addedBytesPerDay,
      fixedBytesPerDay,
      baselineBlobsPerBlock: c.blobsPerDay / SLOTS_PER_DAY,
      addedBlobsPerBlock: addedBlobsPerDay / SLOTS_PER_DAY,
    };
  });
  return { rows };
}

export function floorPrice(baseFeeWei) {
  return (baseFeeWei * BLOB_BASE_COST) / GAS_PER_BLOB;
}

// Demand responds to price with constant elasticity: D(p) = D * (p / pRef)^-elasticity for p >= pRef, where D is
// the demand (blobs per block) at today's price pRef. The fee controller moves the price until demand equals the
// target, so the equilibrium is where D(p) = target, and never below the EIP-7918 floor. Under the target the
// controller keeps lowering the fee, so it ends at the floor. With elasticity 0 no demand leaves, so the fee has no
// equilibrium. With a calldata ceiling the fee stops there and the blobs that do not fit at that fee move to calldata.
export function equilibrium({ demand, target, pRef, floor, elasticity, ceiling = Infinity }) {
  if (demand <= target) return { price: Math.max(floor, MIN_BLOB_BASE_FEE), pricedOut: 0, toCalldata: 0 };
  const price = elasticity > 0 ? Math.max(floor, pRef * (demand / target) ** (1 / elasticity)) : Infinity;
  if (price <= ceiling) return { price, pricedOut: demand - target, toCalldata: 0 };
  // At the ceiling, demand is D(ceiling); what remains above the target goes to calldata.
  const atCeiling = ceiling > pRef ? demand * (ceiling / pRef) ** -elasticity : demand;
  return { price: Math.max(floor, ceiling), pricedOut: demand - atCeiling, toCalldata: atCeiling - target, capped: true };
}

// One EIP-4844 excess update with the EIP-7918 reserve price, from a block's excess, blobs used, and base fee, in
// the order of EIP-7918's calc_excess_blob_gas.
export function nextExcess(excess, used, baseFeeWei, { target, max, updateFraction }) {
  if (excess + used * GAS_PER_BLOB < target * GAS_PER_BLOB) return 0;
  const p = MIN_BLOB_BASE_FEE * Math.exp(excess / updateFraction);
  if (BLOB_BASE_COST * baseFeeWei > GAS_PER_BLOB * p) return excess + (used * GAS_PER_BLOB * (max - target)) / max;
  return excess + (used - target) * GAS_PER_BLOB;
}
export const feeAt = (excess, updateFraction) => MIN_BLOB_BASE_FEE * Math.exp(excess / updateFraction);

// Block-by-block EIP-4844 fee update with the EIP-7918 reserve price. Demand is continuous (fractional blobs).
export function simulate({ demand, target, max, updateFraction, pRef, baseFeeWei, elasticity, blocks }) {
  let excess = updateFraction * Math.log(Math.max(pRef, MIN_BLOB_BASE_FEE) / MIN_BLOB_BASE_FEE);
  const price = [];
  const used = [];
  for (let i = 0; i < blocks; i++) {
    const p = MIN_BLOB_BASE_FEE * Math.exp(excess / updateFraction);
    const want = p <= pRef ? demand : demand * (p / pRef) ** -elasticity;
    const u = Math.min(max, want);
    price.push(p);
    used.push(u);
    excess = nextExcess(excess, u, baseFeeWei, { target, max, updateFraction });
  }
  return { price, used };
}

// Replays the real block sequence through the fee controller twice: as it was (real blobs) and with the scenario.
// blobs[i] and baseFee(i) are block i's real blobs and execution base fee; blocks are grouped into hours of
// hourBlocks[h] blocks, and added[h] is the PQ blobs per block the scenario adds in hour h on average.
// PQ makes real batches bigger, so the extra blobs land where real blobs landed: each block gets a share of the
// hour's extra blobs in proportion to its own real blobs. Blobs that do not fit under the max wait for the next
// block (a queue), as batchers retry. Demand above the real blobs falls with elasticity against what the block
// would have paid without PQ: (fee / fee without PQ)^-elasticity; that part is dropped, not queued.
// With calldataGas > 0, a block whose blob fee is above the calldata ceiling sends its extra blobs and the queue to
// calldata instead; the real blobs stay in blobs. The extra calldata's effect on the execution base fee is left out.
// Returns per hour: mean fee with and without PQ, mean blobs included, the share of blocks at the max, and the mean
// calldata gas per block; and the largest and final queue, in blobs.
export function replayBlocks({ blobs, baseFee, hourBlocks, added, cap, elasticity, startFee, calldataGas = 0 }) {
  let excess = cap.updateFraction * Math.log(Math.max(startFee, MIN_BLOB_BASE_FEE)), base = excess, queue = 0, maxQueue = 0;
  const H = hourBlocks.length;
  const fee = new Float64Array(H), feeBase = new Float64Array(H), used = new Float64Array(H), full = new Float64Array(H), calldata = new Float64Array(H);
  for (let h = 0, i = 0; h < H; h++) {
    const n = hourBlocks[h];
    let real = 0;
    for (let k = 0; k < n; k++) real += blobs[i + k];
    const scale = real > 0 ? ((added[h] || 0) * n) / real : 0;
    let feeSum = 0, baseSum = 0, usedSum = 0, fullCount = 0, cdSum = 0;
    for (let k = 0; k < n; k++, i++) {
      const p = feeAt(excess, cap.updateFraction), p0 = feeAt(base, cap.updateFraction), bf = baseFee(i);
      const extra = blobs[i] * scale + queue;
      let want, u;
      const ceiling = calldataCeiling(calldataGas, bf);
      if (p > ceiling) {
        // Calldata is cheaper than this block's blob fee: the extra data goes there at the calldata price, less what
        // that price drives away.
        u = blobs[i];
        cdSum += (ceiling <= p0 ? extra : extra * (ceiling / p0) ** -elasticity) * 130044 * calldataGas;
        queue = 0;
      } else {
        want = blobs[i] + (p <= p0 ? extra : extra * (p / p0) ** -elasticity);
        u = Math.min(cap.max, want);
        queue = want - u;
      }
      if (queue > maxQueue) maxQueue = queue;
      feeSum += p; baseSum += p0; usedSum += u;
      if (u >= cap.max) fullCount++;
      excess = nextExcess(excess, u, bf, cap);
      base = nextExcess(base, blobs[i], bf, cap);
    }
    fee[h] = feeSum / n;
    feeBase[h] = baseSum / n;
    used[h] = usedSum / n;
    full[h] = fullCount / n;
    calldata[h] = cdSum / n;
  }
  return { fee, feeBase, used, full, calldata, maxQueue, endQueue: queue };
}

// The page's block file (pipeline/build_snapshot.py): per block one byte of blobs, then per block a uint16 of the
// base fee on a log scale from 1e6 to 1e12 wei (0.02% steps; the replay matches its float64 result).
export const BASE_FEE_LOG = [Math.log(1e6), Math.log(1e12)];
export function decodeBlocks(buffer, n) {
  const blobs = new Uint8Array(buffer, 0, n);
  const enc = new Uint16Array(buffer.slice(n, n + 2 * n));
  const [lo, hi] = BASE_FEE_LOG;
  return { blobs, baseFee: (i) => Math.exp(lo + (enc[i] / 65535) * (hi - lo)) };
}

// Wei of blob fee for `bytes` of batch data at blob price `p` (blobs are paid whole; this assumes full blobs).
export function blobFeeWei(bytes, p, usableBytesPerBlob) {
  return (bytes / usableBytesPerBlob) * GAS_PER_BLOB * p;
}

// Everything the page shows, for one set of chains and parameters.
export function run(chains, p, net) {
  const cap = CAPACITY[p.capacity];
  const { rows } = chainResults(chains, p);
  const added = rows.reduce((s, r) => s + r.addedBlobsPerBlock, 0);
  const demand = net.baselineBlobsPerBlock + added;
  const floor = floorPrice(net.baseFeeWei);
  const pRef = Math.max(net.blobBaseFeeWei, floor);
  const eq = equilibrium({ demand, target: cap.target, pRef, floor, elasticity: p.elasticity, ceiling: calldataCeiling(p.calldataGas, net.baseFeeWei) });
  return { cap, rows, added, demand, floor, pRef, eq };
}
