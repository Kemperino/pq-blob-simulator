# PQ blob cost simulator

Estimates how much Ethereum blob demand and the blob fee rise when L2 users move from ECDSA to leanSPHINCS
post-quantum signatures, per chain and per adoption share. It compares signatures carried inline in batches
with EIP-8288 STARK aggregation.

The byte costs are measured, not estimated: `pipeline/blobs/analyze.mjs` decodes real blob batches of each chain,
replaces the ECDSA signature of every transaction whose account moves to PQ with an EIP-8141 leanSPHINCS proof
frame, and recompresses the batch with the chain's own compressor. Batches are sampled at even intervals over the last
18 days (12 per chain by default).

## Layout

- `site/`: the static page. `model.js` is the whole cost model; `app.js` draws it; `data/snapshot.json` is its only data.
- `pipeline/blobs/analyze.mjs`: decodes OP Stack channels (v0 and span batches) and Nitro batches sampled from
  Blobscan at even intervals (`--batches 12 --days 18`),
  maps every transaction to its sender on the chain's RPC, and measures the compressed bytes of each scenario.
- `pipeline/blobs/feehistory.mjs`: every Ethereum block of the last 6 months (blob fee, base fee, blobs) via
  Alchemy's `eth_feeHistory`, aggregated per hour for the page's fee replay. `replay_check.mjs` runs them back
  through the model's fee rule.
- `pipeline/blobs/txhistory.mjs`: daily signed transactions for chains Dune does not index (X Layer), sampled from
  576 blocks per day.
- `pipeline/blobs/txcount.mjs`: signed transactions per day on each chain's RPC, from blocks sampled over 24 hours.
- `pipeline/blobs/lib.mjs`: blob decoders, RLP, Keccak-256, and the structural model of leanSPHINCS signatures.
- `pipeline/blobs/gen_signatures.py`, `check_signatures.mjs`: make real signatures with the lean-sphincs reference
  signer and check the structural model against them (`data/fixtures/leansphincs-160/`).
- `pipeline/fetch_public.py`: Blobscan (blobs per rollup, 7 days), Ethereum RPC (fees, blob schedule, blobs per
  inbox), growthepie and CoinGecko into `data/raw/`.
- `pipeline/build_snapshot.py`: merges `data/raw/` (and Dune results, when present) into `site/data/snapshot.json`.
- `pipeline/scenarios.mjs`: prints the headline scenarios for the current snapshot.
- `server.mjs`: serves `site/` on `PORT` (used by the Amp Box deployment).

The Alchemy key is read from `~/.config/pq-blob-simulator/alchemy` and never printed.

## Refresh the data

```sh
python3 pipeline/fetch_public.py              # RPC_URL=https://... to use your own Ethereum endpoint
node pipeline/blobs/txcount.mjs --samples 288
node pipeline/blobs/analyze.mjs                # 12 batches per chain over 18 days; an hour or more
node pipeline/blobs/feehistory.mjs             # every Ethereum block of 6 months, via Alchemy
node pipeline/blobs/gasused.mjs                # gas used by the same blocks, via Alchemy
node pipeline/blobs/txhistory.mjs xlayer
python3 pipeline/build_snapshot.py
node pipeline/blobs/replay_check.mjs           # exact and page fee replays against the real fees
node pipeline/scenarios.mjs
```

## Dune history

`pipeline/dune/queries/` holds the queries behind `data/raw/dune/*.csv` (6 months, one row per day, saved through
the Dune MCP). `build_snapshot.py` uses the last 10 days as the page's default window and stores the whole history
for the page's history chart and window selector. X Layer, which Dune does not index, gets its daily
signed transactions from `pipeline/blobs/txhistory.mjs` (576 sampled blocks per day) and is windowed like the rest.

## Test and run

```sh
npm test
PORT=8000 node server.mjs
```
