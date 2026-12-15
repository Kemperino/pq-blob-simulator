# PQ blob cost simulator

Estimates how much Ethereum blob demand and the blob fee rise when L2 users move from ECDSA to leanSPHINCS
post-quantum signatures, per chain and per adoption share. It compares signatures carried inline in batches
with EIP-8288 STARK aggregation.

## Layout

- `site/`: the static page. `model.js` is the whole cost model; `app.js` draws it; `data/snapshot.json` is its only data.
- `pipeline/fetch_public.py`: pulls growthepie, Blobscan, an Ethereum RPC (`RPC_URL`) and CoinGecko into `data/raw/`.
- `pipeline/build_snapshot.py`: merges `data/raw/` (and Dune results, when present) into `site/data/snapshot.json`.
- `pipeline/dune/queries/`: the Dune queries that replace the public estimates.
- `pipeline/scenarios.mjs`: prints the headline scenarios for the current snapshot.
- `server.mjs`: serves `site/` on `PORT` (used by the Amp Box deployment).

## Refresh the data

```sh
python3 pipeline/fetch_public.py          # or: RPC_URL=https://... python3 pipeline/fetch_public.py rpc
python3 pipeline/build_snapshot.py
node pipeline/scenarios.mjs
```

## Plug in Dune

Run the queries in `pipeline/dune/queries/` in order (00 checks the transaction type names that 01 and 03
filter on). Save each result's rows as JSON under `data/raw/dune/`, using the file name in the query's first
comment, either as a bare list of rows or as Dune's `{"result": {"rows": [...]}}`. Then run
`build_snapshot.py`. Dune values take precedence:

| File | Replaces |
|---|---|
| `chain_daily_tx.json` | growthepie transaction counts; adds the user-signed share |
| `blob_submitters_daily.json` | Blobscan blobs per chain (30 days instead of 24 hours) |
| `repeat_senders.json` | the global repeat-signer default, per chain |
| `blocks_daily.json` | the baseline blobs per block |

The page shows "Dune connected" once `chain_daily_tx.json` exists.

## Test and run

```sh
npm test
PORT=8000 node server.mjs
```
