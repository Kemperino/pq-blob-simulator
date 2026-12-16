# PQ blob cost simulator

Estimates how much Ethereum blob demand and the blob fee rise when L2 users move from ECDSA to leanSPHINCS
post-quantum signatures, per chain and per adoption share. It compares signatures carried inline in batches
with EIP-8288 STARK aggregation.

The byte costs are measured, not estimated: `pipeline/blobs/analyze.mjs` decodes each chain's latest blob batches,
replaces the ECDSA signature of every transaction whose account moves to PQ with an EIP-8141 leanSPHINCS proof
frame, and recompresses the batch with the chain's own compressor.

## Layout

- `site/`: the static page. `model.js` is the whole cost model; `app.js` draws it; `data/snapshot.json` is its only data.
- `pipeline/blobs/analyze.mjs`: decodes OP Stack channels (v0 and span batches) and Nitro batches from Blobscan,
  maps every transaction to its sender on the chain's RPC, and measures the compressed bytes of each scenario.
- `pipeline/blobs/txcount.mjs`: signed transactions per day on each chain's RPC, from blocks sampled over 24 hours.
- `pipeline/blobs/lib.mjs`: blob decoders, RLP, Keccak-256, and the structural model of leanSPHINCS signatures.
- `pipeline/blobs/gen_signatures.py`, `check_signatures.mjs`: make real signatures with the lean-sphincs reference
  signer and check the structural model against them (`data/fixtures/leansphincs-160/`).
- `pipeline/fetch_public.py`: Blobscan (blobs per rollup, 7 days), Ethereum RPC (fees, blob schedule, blobs per
  inbox), growthepie and CoinGecko into `data/raw/`.
- `pipeline/build_snapshot.py`: merges `data/raw/` (and Dune results, when present) into `site/data/snapshot.json`.
- `pipeline/scenarios.mjs`: prints the headline scenarios for the current snapshot.
- `server.mjs`: serves `site/` on `PORT` (used by the Amp Box deployment).

## Refresh the data

```sh
python3 pipeline/fetch_public.py              # RPC_URL=https://... to use your own Ethereum endpoint
node pipeline/blobs/txcount.mjs --samples 288
node pipeline/blobs/analyze.mjs --batches 3   # about 30 minutes for all chains
python3 pipeline/build_snapshot.py
node pipeline/scenarios.mjs
```

## Plug in Dune

Run the queries in `pipeline/dune/queries/` in order (00 checks the transaction type names that 01 filters
on). Save each result's rows as JSON under `data/raw/dune/`, using the file name in the query's first
comment, either as a bare list of rows or as Dune's `{"result": {"rows": [...]}}`. Then run
`build_snapshot.py`. Dune values take precedence:

| File | Replaces |
|---|---|
| `chain_daily_tx.json` | growthepie transaction counts for chains without an RPC count |
| `blob_submitters_daily.json` | Blobscan blobs per chain (30 days instead of 7) |
| `blocks_daily.json` | the baseline blobs per block |

The page shows "Dune connected" once `chain_daily_tx.json` exists.

## Test and run

```sh
npm test
PORT=8000 node server.mjs
```
