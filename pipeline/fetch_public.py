#!/usr/bin/env python3
"""Fetch the public inputs of the simulator into data/raw/.

  python3 pipeline/fetch_public.py            all sources
  python3 pipeline/fetch_public.py rpc        one source (growthepie, blobscan, rpc, price)

RPC_URL selects the Ethereum JSON-RPC endpoint (default: a public node).
Standard library only.
"""

import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
RPC_URL = os.environ.get("RPC_URL", "https://ethereum-rpc.publicnode.com")
UA = {"User-Agent": "pq-blob-simulator/1.0", "Content-Type": "application/json"}


def get(url, body=None, tries=4):
    data = json.dumps(body).encode() if body is not None else None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=UA)
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception:
            if attempt == tries - 1:
                raise
            time.sleep(2 * (attempt + 1))


def save(name, payload):
    os.makedirs(RAW, exist_ok=True)
    payload = {"fetchedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), **payload}
    with open(os.path.join(RAW, name), "w") as f:
        json.dump(payload, f, indent=1)
    print(f"wrote data/raw/{name}")


def fetch_growthepie(days=7):
    """Daily transaction count, active addresses and DA bytes per chain, averaged over the last `days` full days."""
    rows = get("https://api.growthepie.com/v1/fundamentals.json")
    last = max(r["date"] for r in rows if r["metric_key"] == "txcount")
    # The latest day can be partial, so the window ends the day before it.
    end = datetime.fromisoformat(last).date() - timedelta(days=1)
    start = end - timedelta(days=days - 1)
    out = {}
    for r in rows:
        if r["metric_key"] not in ("txcount", "daa", "blob_size_bytes"):
            continue
        if not (start.isoformat() <= r["date"] <= end.isoformat()):
            continue
        out.setdefault(r["origin_key"], {}).setdefault(r["metric_key"], []).append(r["value"])
    chains = {k: {m: sum(v) / len(v) for m, v in metrics.items()} for k, metrics in out.items()}
    save("growthepie.json", {"window": f"{start} to {end}", "days": days, "chains": chains})


def fetch_blobscan(hours=24):
    """Every blob transaction of the last `hours`, grouped by the rollup label Blobscan gives it."""
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    groups, total_blobs, total_txs, page, oldest = {}, 0, 0, 1, None
    while True:
        txs = get(f"https://api.blobscan.com/transactions?ps=100&p={page}")["transactions"]
        if not txs:
            break
        for t in txs:
            ts = datetime.fromisoformat(t["blockTimestamp"].replace("Z", "+00:00"))
            if ts < since:
                txs = None
                break
            oldest = ts
            blobs = int(t["blobGasUsed"]) // 131072
            key = t.get("rollup") or t.get("category") or "unknown"
            g = groups.setdefault(key, {"blobs": 0, "txs": 0, "to": {}, "from": {}})
            g["blobs"] += blobs
            g["txs"] += 1
            g["to"][t["to"]] = g["to"].get(t["to"], 0) + 1
            g["from"][t["from"]] = g["from"].get(t["from"], 0) + 1
            total_blobs += blobs
            total_txs += 1
        if txs is None:
            break
        page += 1
    span_h = (datetime.now(timezone.utc) - oldest).total_seconds() / 3600
    overall = get("https://api.blobscan.com/stats/overall")["data"]
    fullness = {}
    for r in overall:
        m = r["metrics"]
        if r["dimension"]["type"] == "rollup" and m.get("totalBlobSize"):
            fullness[r["dimension"]["name"]] = int(m["totalBlobUsageSize"]) / int(m["totalBlobSize"])
    save("blobscan.json", {
        "window": f"last {hours} h", "spanHours": span_h, "totalBlobs": total_blobs, "totalTxs": total_txs,
        "rollups": groups, "fullnessAllTime": fullness,
    })


def fetch_rpc(blocks=1024):
    """Blob fee, execution base fee and blob use of the last `blocks` blocks, and the active blob schedule."""
    fh = get(RPC_URL, {"jsonrpc": "2.0", "id": 1, "method": "eth_feeHistory", "params": [hex(blocks), "latest", []]})["result"]
    cfg = get(RPC_URL, {"jsonrpc": "2.0", "id": 2, "method": "eth_config", "params": []})
    blob_fee = [int(x, 16) for x in fh["baseFeePerBlobGas"]]
    base_fee = [int(x, 16) for x in fh["baseFeePerGas"]]
    save("rpc.json", {
        "rpc": RPC_URL.split("?")[0], "oldestBlock": int(fh["oldestBlock"], 16), "blocks": blocks,
        "baseFeePerBlobGas": blob_fee, "baseFeePerGas": base_fee, "blobGasUsedRatio": fh["blobGasUsedRatio"],
        "config": cfg.get("result"),
    })


def fetch_price():
    p = get("https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd")
    save("price.json", {"ethUsd": p["ethereum"]["usd"], "source": "CoinGecko"})


SOURCES = {"growthepie": fetch_growthepie, "blobscan": fetch_blobscan, "rpc": fetch_rpc, "price": fetch_price}

if __name__ == "__main__":
    for name in sys.argv[1:] or SOURCES:
        try:
            SOURCES[name]()
        except Exception as e:
            print(f"{name} failed: {e}", file=sys.stderr)
