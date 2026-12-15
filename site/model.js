// The cost model: how many blob bytes post-quantum (PQ) signatures add per chain, and what that does to the
// EIP-4844 blob fee. Pure functions; the page (app.js) and the tests import it.

export const GAS_PER_BLOB = 131072;
export const BLOB_BASE_COST = 8192; // EIP-7918: the blob fee floor is base fee x 8192 / 131072 = base fee / 16
export const MIN_BLOB_BASE_FEE = 1;
export const SLOTS_PER_DAY = 7200;

export const SCHEMES = {
  ls160: { label: "leanSPHINCS, 160-bit (repo, 14 Dec 2026)", sigBytes: 6772, pkBytes: 40 },
  ls143: { label: "leanSPHINCS, 143-bit (EIP-8141 text, hegota-devnet-0)", sigBytes: 5646, pkBytes: 36 },
  ls7740: { label: "leanSPHINCS, layered (EIP-8288 PoCs)", sigBytes: 7740, pkBytes: 32 },
};

export const CAPACITY = {
  bpo2: { label: "BPO2, live (14 / 21)", target: 14, max: 21, updateFraction: 11684671 },
  bpo3: { label: "BPO3, no date (21 / 32)", target: 21, max: 32, updateFraction: 20609697 },
  bpo2833: { label: "Proposal (22 / 33)", target: 22, max: 33, updateFraction: 18361626 },
};

export const DEFAULTS = {
  scheme: "ls160",
  capacity: "bpo2",
  // Measured on the 37 test signatures of ethereum/lean-sphincs (27c690a): signatures of one key, concatenated,
  // compress from 6,772 to about 5,283 B (xz), a 22% saving. A signer's first signature in a batch saves nothing.
  sameSignerSaving: 0.22,
  repeatShare: 0.3, // share of PQ transactions whose signer already signed in the same batch
  keyBytes: 32, // the EIP-8141 claim key: keccak256 of the public key, incompressible
  ecdsaAuthBytes: 67, // compressed bytes of an ECDSA signature in an OP Stack batch (EIP-8288 OP Stack PoC)
  // EIP-8288 aggregation as the OP Stack PoC measured it: one ~322 KB (compressed) root and seal per interval,
  // and transactions of 100 to 129 B against 118 B with ECDSA.
  proofBytes: 322000,
  intervalSec: 24,
  aggPerTxDeltaBytes: 0,
  sharedAggregator: false,
  elasticity: 1,
};

// Compressed bytes one PQ transaction adds to a batch over the same transaction signed with ECDSA.
export function inlineAddedBytes(p) {
  const s = SCHEMES[p.scheme];
  const fresh = 1 - p.repeatShare;
  const sig = s.sigBytes * (1 - p.repeatShare * p.sameSignerSaving);
  return sig + (s.pkBytes + p.keyBytes) * fresh - p.ecdsaAuthBytes;
}

// A chain posts at most one proof per batch, so its proof interval is never shorter than its batch interval.
export function proofBytesPerDay(p, batchIntervalSec = 0) {
  return (p.proofBytes * 86400) / Math.max(p.intervalSec, batchIntervalSec);
}

// chains: [{ key, blobsPerDay, txPerDay, userSignedShare, usableBytesPerBlob, batchIntervalSec, pqShare,
//            mode: "inline" | "aggregated" | "cheapest", stateDiffs }]
// "cheapest" picks, per chain, whichever of inline and aggregated adds fewer bytes.
export function chainResults(chains, p) {
  const perTxInline = inlineAddedBytes(p);
  const rows = chains.map((c) => {
    // A chain that posts state diffs carries no signatures in its blobs, and a chain that posts no Ethereum blobs
    // (alt-DA, or not labelled) adds no Ethereum blob demand.
    const pqTxPerDay = c.stateDiffs || !c.blobsPerDay ? 0 : (c.txPerDay || 0) * c.userSignedShare * c.pqShare;
    const inline = pqTxPerDay * perTxInline;
    const agg = pqTxPerDay * p.aggPerTxDeltaBytes;
    const proof = p.sharedAggregator ? 0 : proofBytesPerDay(p, c.batchIntervalSec);
    const mode = c.mode === "cheapest" ? (inline <= agg + proof ? "inline" : "aggregated") : c.mode;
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
      addedBytesPerDay,
      fixedBytesPerDay,
      baselineBlobsPerBlock: c.blobsPerDay / SLOTS_PER_DAY,
      addedBlobsPerBlock: addedBlobsPerDay / SLOTS_PER_DAY,
      // Blob bytes one transaction takes today: whole blobs posted, divided by transactions.
      baselineBytesPerTx: c.txPerDay ? (c.blobsPerDay * c.usableBytesPerBlob) / c.txPerDay : null,
    };
  });
  const sharedUsed = p.sharedAggregator && rows.some((r) => r.mode === "aggregated" && r.pqTxPerDay > 0);
  const sharedBlobsPerBlock = sharedUsed ? proofBytesPerDay(p) / 130044 / SLOTS_PER_DAY : 0;
  return { rows, sharedBlobsPerBlock, perTxInline };
}

export function floorPrice(baseFeeWei) {
  return (baseFeeWei * BLOB_BASE_COST) / GAS_PER_BLOB;
}

// Demand responds to price with constant elasticity: D(p) = D * (p / pRef)^-elasticity for p >= pRef, where D is
// the demand (blobs per block) at today's price pRef. The fee controller moves the price until demand equals the
// target, so the equilibrium is where D(p) = target, and never below the EIP-7918 floor.
export function equilibrium({ demand, target, pRef, floor, elasticity }) {
  if (demand <= target) return { price: Math.max(floor, Math.min(pRef, pRef * (demand / target) ** (1 / Math.max(elasticity, 1e-9)))), pricedOut: 0 };
  if (elasticity <= 0) return { price: Infinity, pricedOut: demand - target };
  return { price: Math.max(floor, pRef * (demand / target) ** (1 / elasticity)), pricedOut: demand - target };
}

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
    if (BLOB_BASE_COST * baseFeeWei > GAS_PER_BLOB * p) {
      excess += (u * GAS_PER_BLOB * (max - target)) / max;
    } else {
      excess = Math.max(0, excess + (u - target) * GAS_PER_BLOB);
    }
  }
  return { price, used };
}

// Wei of blob fee for `bytes` of batch data at blob price `p` (blobs are paid whole; this assumes full blobs).
export function blobFeeWei(bytes, p, usableBytesPerBlob) {
  return (bytes / usableBytesPerBlob) * GAS_PER_BLOB * p;
}

// Everything the page shows, for one set of chains and parameters.
export function run(chains, p, net) {
  const cap = CAPACITY[p.capacity];
  const { rows, sharedBlobsPerBlock, perTxInline } = chainResults(chains, p);
  const added = rows.reduce((s, r) => s + r.addedBlobsPerBlock, 0) + sharedBlobsPerBlock;
  const demand = net.baselineBlobsPerBlock + added;
  const floor = floorPrice(net.baseFeeWei);
  const pRef = Math.max(net.blobBaseFeeWei, floor);
  const eq = equilibrium({ demand, target: cap.target, pRef, floor, elasticity: p.elasticity });
  return { cap, rows, sharedBlobsPerBlock, perTxInline, added, demand, floor, pRef, eq };
}
