#!/usr/bin/env python3
"""Merge data/raw/ into site/data/snapshot.json, the one file the page reads.

Dune results in data/raw/dune/ (see pipeline/dune/README.md) take precedence over the public sources for the
fields they cover. Every chain field records the source it came from.
"""

import json
import os
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
OUT = os.path.join(ROOT, "site", "data", "snapshot.json")


def load(name):
    path = os.path.join(RAW, name)
    return json.load(open(path)) if os.path.exists(path) else None


def dune_rows(name):
    """Rows of a saved Dune result: either a bare list or Dune's {"result": {"rows": [...]}} shape."""
    d = load(os.path.join("dune", name))
    if d is None:
        return None
    if isinstance(d, dict):
        d = d.get("rows") or d.get("result", {}).get("rows") or []
    return d


def main():
    chains = json.load(open(os.path.join(ROOT, "pipeline", "chains.json")))["chains"]
    gp, bs, rpc, price = load("growthepie.json"), load("blobscan.json"), load("rpc.json"), load("price.json")
    dune_tx = dune_rows("chain_daily_tx.json")
    dune_blobs = dune_rows("blob_submitters_daily.json")
    dune_repeat = dune_rows("repeat_senders.json")
    dune_blocks = dune_rows("blocks_daily.json")

    sources = []
    if gp:
        sources.append({"name": "growthepie", "what": "L2 transactions and active addresses per day", "window": gp["window"], "fetchedAt": gp["fetchedAt"]})
    if bs:
        sources.append({"name": "Blobscan", "what": "Blobs per rollup", "window": f"last {bs['spanHours']:.0f} h", "fetchedAt": bs["fetchedAt"]})
    if rpc:
        sources.append({"name": "Ethereum RPC", "what": "Blob fee, base fee, blob schedule", "window": f"last {rpc['blocks']} blocks", "fetchedAt": rpc["fetchedAt"], "endpoint": rpc["rpc"]})
    if price:
        sources.append({"name": "CoinGecko", "what": "ETH price", "fetchedAt": price["fetchedAt"]})
    for name, rows in [("Dune: transactions", dune_tx), ("Dune: blobs", dune_blobs), ("Dune: repeat senders", dune_repeat), ("Dune: blocks", dune_blocks)]:
        if rows is not None:
            sources.append({"name": name, "what": "overrides public data", "rows": len(rows)})

    def avg_by_chain(rows, field, key="blockchain"):
        acc = {}
        for r in rows or []:
            acc.setdefault(r[key], []).append(float(r[field]))
        return {k: sum(v) / len(v) for k, v in acc.items()}

    dune_txs = avg_by_chain(dune_tx, "user_signed_txs")
    dune_all_txs = avg_by_chain(dune_tx, "txs")
    dune_blob_counts = avg_by_chain(dune_blobs, "blobs", key="chain")
    dune_repeats = {r["blockchain"]: float(r["repeat_share"]) for r in dune_repeat or []}

    out_chains = []
    for c in chains:
        row = {k: c[k] for k in ("key", "name", "stack", "usableBytesPerBlob")}
        row["stateDiffs"] = bool(c.get("stateDiffs"))
        src = {}
        if c["key"] in dune_blob_counts:
            row["blobsPerDay"], src["blobs"] = dune_blob_counts[c["key"]], "Dune"
        elif bs and c["blobscan"] in bs["rollups"]:
            row["blobsPerDay"] = bs["rollups"][c["blobscan"]]["blobs"] * 24 / bs["spanHours"]
            src["blobs"] = "Blobscan, 24 h"
        else:
            row["blobsPerDay"], src["blobs"] = 0, "none"
        g = (gp or {}).get("chains", {}).get(c["growthepie"] or "", {})
        if c["dune"] and c["dune"] in dune_all_txs:
            row["txPerDay"], src["tx"] = dune_all_txs[c["dune"]], "Dune"
            row["userSignedShare"] = dune_txs[c["dune"]] / dune_all_txs[c["dune"]]
            src["userSigned"] = "Dune"
        else:
            row["txPerDay"] = g.get("txcount")
            src["tx"] = "growthepie, 7 d" if row["txPerDay"] else "none"
            row["userSignedShare"] = 1.0
            src["userSigned"] = "assumed"
        row["activeAddressesPerDay"] = g.get("daa")
        if c["dune"] in dune_repeats:
            row["repeatShare"], src["repeat"] = dune_repeats[c["dune"]], "Dune"
        if bs and c["blobscan"] in bs["rollups"]:
            g_bs = bs["rollups"][c["blobscan"]]
            row["batchInbox"] = max(g_bs["to"].items(), key=lambda kv: kv[1])[0]
            row["batchIntervalSec"] = bs["spanHours"] * 3600 / g_bs["txs"]
            row["fullness"] = bs["fullnessAllTime"].get(c["blobscan"])
        row["sources"] = src
        out_chains.append(row)

    known = {c["blobscan"] for c in chains}
    other_blobs = sum(g["blobs"] for k, g in (bs or {}).get("rollups", {}).items() if k not in known)
    total_blobs_day = bs["totalBlobs"] * 24 / bs["spanHours"] if bs else None
    if dune_blocks:
        total_blobs_day = sum(float(r["blobs"]) for r in dune_blocks) / len(dune_blocks)

    sched = ((rpc or {}).get("config") or {}).get("current", {}).get("blobSchedule", {})
    net = {
        "blobBaseFeeWei": rpc["baseFeePerBlobGas"][-1] if rpc else 1,
        "baseFeeWei": rpc["baseFeePerGas"][-1] if rpc else 0,
        # Median of the window: the latest block alone is noisy.
        "blobBaseFeeMedianWei": sorted(rpc["baseFeePerBlobGas"])[len(rpc["baseFeePerBlobGas"]) // 2] if rpc else 1,
        "baseFeeMedianWei": sorted(rpc["baseFeePerGas"])[len(rpc["baseFeePerGas"]) // 2] if rpc else 0,
        "blobsPerBlockRpc": (sum(rpc["blobGasUsedRatio"]) / len(rpc["blobGasUsedRatio"]) * sched.get("max", 21)) if rpc else None,
        "baselineBlobsPerBlock": total_blobs_day / 7200 if total_blobs_day else None,
        "otherBlobsPerDay": other_blobs * 24 / bs["spanHours"] if bs else None,
        "schedule": sched,
        "ethUsd": price["ethUsd"] if price else 1500,
        "blobFeeHistory": rpc["baseFeePerBlobGas"][::8] if rpc else [],
    }
    snap = {"generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), "dune": dune_tx is not None,
            "sources": sources, "network": net, "chains": out_chains}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(snap, open(OUT, "w"), indent=1)
    print(f"wrote site/data/snapshot.json: {len(out_chains)} chains, {net['baselineBlobsPerBlock']:.2f} blobs/block baseline")


if __name__ == "__main__":
    main()
