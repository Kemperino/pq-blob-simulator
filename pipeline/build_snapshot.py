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


def dune_csv(name):
    """A wide Dune result saved as data/raw/dune/<name>.csv: one row per day, a `day` column, numbers elsewhere."""
    path = os.path.join(RAW, "dune", f"{name}.csv")
    if not os.path.exists(path):
        return None
    lines = [l for l in open(path).read().splitlines() if l and not l.startswith("#")]
    cols = lines[0].split(",")
    return [{c: (v if c == "day" else float(v)) for c, v in zip(cols, l.split(","))} for l in lines[1:]]


# The page's default data window: averages over the last WINDOW_DAYS days of Dune history. 10 days (from 6 December)
# leave out the unlabeled OP Stack chain that posted 7,000 to 23,000 blobs a day until 4 December and then stopped.
WINDOW_DAYS = 10


def batch_measurement(key):
    """Transaction-weighted summary of data/raw/blobs/<key>.json (pipeline/blobs/analyze.mjs), or None."""
    d = load(os.path.join("blobs", f"{key}.json"))
    if not d or not d["batches"]:
        return None
    bs = d["batches"]
    txs = sum(b["txs"] for b in bs)
    # The 1% point is left out: batches that already fill their channel spill into a second channel at ~1% PQ, and
    # that channel's start-up cost lands on only ~50 PQ transactions. From 10% the measured cost is per signature.
    shares = sorted(float(s) for s in bs[0]["inline"] if float(s) >= 0.05)
    inline = []
    for s in shares:
        k = next(k for k in bs[0]["inline"] if float(k) == s)
        pq = sum(b["inline"][k]["pqTxs"] for b in bs)
        # x: the PQ share the batches actually reached (whole accounts adopt, so it can overshoot the target).
        inline.append([pq / txs,
                       sum(b["inline"][k]["addedPerPqTx"] * b["inline"][k]["pqTxs"] for b in bs) / pq,
                       sum(b["inline"][k]["addedPerPqTxAutomated"] * b["inline"][k]["pqTxs"] for b in bs) / pq])
    return {
        "batches": len(bs), "txs": txs, "fetchedAt": d["fetchedAt"],
        "txsPerBlob": txs / sum(b["blobs"] for b in bs),
        "bytesPerTx": sum(b["compressor"]["recompressedBytes"] for b in bs) / txs,
        "ecdsaSigBytesPerTx": sum(b["ecdsaSigBytesPerTx"] * b["txs"] for b in bs) / txs,
        "repeatShare": sum(b["repeatShare"] * b["txs"] for b in bs) / txs,
        "topSenderShare": max(b["topSenderShare"] for b in bs),
        "userOpsPerTx": sum(b["userOps"] for b in bs) / txs,
        "authorizationsPerTx": sum(b["authorizations"] for b in bs) / txs,
        "compressorFit": [b["compressor"]["oneShotBytes"] / b["postedBytes"] for b in bs],
        "rebuiltOverPosted": [b["compressor"].get("rebuiltOverPosted") for b in bs],
        "spanDays": d.get("spanDays"), "firstBatch": min((b.get("time") or "") for b in bs) or None, "lastBatch": max((b.get("time") or "") for b in bs) or None,
        "compressor": f"brotli q{bs[0]['compressor']['quality']}",
        "inline": inline,
        "aggDeltaPerTx": sum(b["aggregatedDeltaPerTx"] * b["txs"] for b in bs) / txs,
    }


def write_block_file(path, n):
    """site/data/blocks.bin.gz: the first n blocks of data/raw/blocks.bin (the full hours) as one byte of blobs
    per block, then a uint16 per block of the base fee on a log scale from 1e6 to 1e12 wei, then a byte per block
    of gas used / gas limit x 250 from data/raw/gasused.bin (decodeBlocks in site/model.js)."""
    import gzip, math, struct
    raw = open(path, "rb").read()
    lo, hi = math.log(1e6), math.log(1e12)
    blobs = bytes(raw[i * 17] for i in range(n))
    enc = struct.pack(f"<{n}H", *(round((math.log(max(struct.unpack_from("<d", raw, i * 17 + 9)[0], 1e6)) - lo) / (hi - lo) * 65535) for i in range(n)))
    out = os.path.join(ROOT, "site", "data", "blocks.bin.gz")
    gas = open(os.path.join(RAW, "gasused.bin"), "rb").read()[:n]
    assert len(gas) == n, "data/raw/gasused.bin does not cover the blocks: run pipeline/blobs/gasused.mjs"
    open(out, "wb").write(gzip.compress(blobs + enc + gas, 9, mtime=0))


def main():
    chains = json.load(open(os.path.join(ROOT, "pipeline", "chains.json")))["chains"]
    gp, bs, rpc, price = load("growthepie.json"), load("blobscan.json"), load("rpc.json"), load("price.json")
    txcounts = load("txcounts.json")
    dune_tx = dune_csv("tx_daily")
    dune_blobs = dune_csv("blobs_daily")
    dune_net = dune_csv("network_daily")
    # Chains Dune does not index (X Layer): daily counts sampled from their own RPC (pipeline/blobs/txhistory.mjs),
    # merged in as one more column.
    for c in chains:
        path = os.path.join(RAW, f"{c['key']}_tx_daily.csv")
        if dune_tx and os.path.exists(path):
            lines = [l.split(",") for l in open(path).read().splitlines() if l and not l.startswith(("#", "day"))]
            extra = {l[0]: float(l[1]) for l in lines}
            for r in dune_tx:
                r[c["key"]] = extra.get(r["day"], 0.0)

    sources = []
    if gp:
        sources.append({"name": "growthepie", "what": "L2 transactions and active addresses per day", "window": gp["window"], "fetchedAt": gp["fetchedAt"]})
    if bs:
        sources.append({"name": "Blobscan", "what": "Blobs per rollup", "window": f"last {bs['spanHours'] / 24:.1f} days", "fetchedAt": bs["fetchedAt"]})
    if rpc:
        sources.append({"name": "Ethereum RPC", "what": "Blob fee, base fee, blob schedule", "window": f"last {rpc['blocks']} blocks", "fetchedAt": rpc["fetchedAt"], "endpoint": rpc["rpc"]})
    measured = [c["key"] for c in chains if load(os.path.join("blobs", f"{c['key']}.json"))]
    if measured:
        sources.append({"name": "Decoded batches", "what": f"real blob batches of {len(measured)} chains, rebuilt with leanSPHINCS proof frames and recompressed"})
    l1 = load("l1_blobs.json")
    if l1:
        sources.append({"name": "Ethereum blocks", "what": "blobs per batch inbox, to check Blobscan's labels", "window": f"{l1['blocks']} blocks", "fetchedAt": l1["fetchedAt"]})
    if txcounts:
        sources.append({"name": "L2 RPCs", "what": f"signed transactions per day on {len(txcounts)} chains, from blocks sampled over 24 h"})
    if price:
        sources.append({"name": "CoinGecko", "what": "ETH price", "fetchedAt": price["fetchedAt"]})
    for name, what, rows in [("Dune: transactions", "signed L2 transactions per chain per day (evms.transactions, without deposit and system types)", dune_tx),
                             ("Dune: blobs", "blobs per batch inbox per day (ethereum.transactions)", dune_blobs),
                             ("Dune: blocks", "blobs, base fee and excess blob gas per day (ethereum.blocks)", dune_net)]:
        if rows:
            sources.append({"name": name, "what": what, "window": f"{rows[0]['day']} to {rows[-1]['day']}, defaults use the last {WINDOW_DAYS} days"})

    def recent_avg(rows):
        """Per-column average over the last WINDOW_DAYS days. A column that is zero on every day of the history
        means Dune has no data for that chain, so it is left out (treated as missing, not as zero)."""
        if not rows:
            return {}
        tail = rows[-WINDOW_DAYS:]
        return {c: sum(r[c] for r in tail) / len(tail) for c in tail[0] if c != "day" and any(r[c] for r in rows)}

    dune_txs = recent_avg(dune_tx)
    dune_blob_counts = recent_avg(dune_blobs)

    out_chains = []
    for c in chains:
        row = {k: c[k] for k in ("key", "name", "stack", "usableBytesPerBlob")}
        row["batchFormat"] = c.get("batchFormat")
        row["stateDiffs"] = bool(c.get("stateDiffs"))
        # Whether the batcher switches to calldata when blobs cost more, from calldata batches posted since blobs
        # launched (Dune query 9328968, data/raw/dune/calldata_batches.csv).
        row["calldataSwitch"] = bool(c.get("calldataSwitch"))
        row["calldataEvidence"] = c.get("calldataEvidence")
        src = {}
        if c["key"] in dune_blob_counts:
            row["blobsPerDay"], src["blobs"] = dune_blob_counts[c["key"]], f"Dune, {WINDOW_DAYS} d"
            if bs and c["blobscan"] in bs["rollups"]:
                g_bs = bs["rollups"][c["blobscan"]]
                row["batchInbox"] = max(g_bs["to"].items(), key=lambda kv: kv[1])[0]
                row["batchIntervalSec"] = bs["spanHours"] * 3600 / g_bs["txs"]
        elif bs and c["blobscan"] in bs["rollups"]:
            row["blobsPerDay"] = bs["rollups"][c["blobscan"]]["blobs"] * 24 / bs["spanHours"]
            src["blobs"] = f"Blobscan, {bs['spanHours'] / 24:.0f} d"
            daily = bs["rollups"][c["blobscan"]].get("daily", {})
            full_days = sorted(daily)[1:-1]  # the first and last day of the window are partial
            if full_days:
                row["blobsPerDayRange"] = [min(daily[d] for d in full_days), max(daily[d] for d in full_days)]
        else:
            row["blobsPerDay"], src["blobs"] = 0, "none"
        g = (gp or {}).get("chains", {}).get(c["growthepie"] or "", {})
        if True:
            row["txPerDay"] = g.get("txcount")
            src["tx"] = "growthepie, 7 d" if row["txPerDay"] else "none"
            row["userSignedShare"] = 1.0
            src["userSigned"] = "assumed"
        row["activeAddressesPerDay"] = g.get("daa")
        # Transactions that carry a user signature, counted on the chain's own RPC (txcount.mjs). The decoded batches
        # give the bytes per signature; their transactions per blob vary too much from batch to batch to count with.
        m = batch_measurement(c["key"])
        if m:
            row["measured"] = m
            row["blobDerivedTxPerDay"] = row["blobsPerDay"] * m["txsPerBlob"]
        tc = (txcounts or {}).get(c["key"])
        if c["dune"] and c["dune"] in dune_txs:
            row["signedTxPerDay"] = dune_txs[c["dune"]]
            src["signedTx"] = f"{c.get('txSource', 'Dune')}, {WINDOW_DAYS} d"
            if tc:
                row["rpcSignedTxPerDay"] = tc["signedPerDay"]
            if row["blobsPerDay"]:
                row["blobBytesPerSignedTx"] = row["blobsPerDay"] * c["usableBytesPerBlob"] / row["signedTxPerDay"]
        elif tc:
            row["signedTxPerDay"] = tc["signedPerDay"]
            row["signedTxPerDayStdErr"] = tc["signedPerDayStdErr"]
            src["signedTx"] = f"chain RPC, {tc['samples']} blocks over 24 h"
            if row["blobsPerDay"]:
                row["blobBytesPerSignedTx"] = row["blobsPerDay"] * c["usableBytesPerBlob"] / tc["signedPerDay"]
        elif m:
            row["signedTxPerDay"] = row["blobDerivedTxPerDay"]
            src["signedTx"] = f"{src['blobs']} x decoded batches ({m['batches']})"
        else:
            row["signedTxPerDay"] = (row["txPerDay"] or 0) * row["userSignedShare"]
            src["signedTx"] = f"{src['tx']} (no batch decoded)"
        if bs and c["blobscan"] in bs["rollups"]:
            g_bs = bs["rollups"][c["blobscan"]]
            row["batchInbox"] = max(g_bs["to"].items(), key=lambda kv: kv[1])[0]
            row["batchIntervalSec"] = bs["spanHours"] * 3600 / g_bs["txs"]
            row["fullness"] = bs["fullnessAllTime"].get(c["blobscan"])
        row["sources"] = src
        out_chains.append(row)

    known = {c["blobscan"] for c in chains}
    other_blobs = sum(g["blobs"] for k, g in (bs or {}).get("rollups", {}).items() if k not in known)
    other_blobs_day = other_blobs * 24 / bs["spanHours"] if bs else None
    total_blobs_day = bs["totalBlobs"] * 24 / bs["spanHours"] if bs else None
    if dune_net:
        tail = dune_net[-WINDOW_DAYS:]
        total_blobs_day = sum(r["blobs"] for r in tail) / len(tail)
    if dune_blobs:
        tail = dune_blobs[-WINDOW_DAYS:]
        inboxes = [k for k in tail[0] if k not in ("day", "total")]
        other_blobs_day = sum(r["total"] - sum(r[k] for k in inboxes) for r in tail) / len(tail)

    sched = ((rpc or {}).get("config") or {}).get("current", {}).get("blobSchedule", {})
    net = {
        "blobBaseFeeWei": rpc["baseFeePerBlobGas"][-1] if rpc else 1,
        "baseFeeWei": rpc["baseFeePerGas"][-1] if rpc else 0,
        # Median of the window: the latest block alone is noisy.
        "blobBaseFeeMedianWei": sorted(rpc["baseFeePerBlobGas"])[len(rpc["baseFeePerBlobGas"]) // 2] if rpc else 1,
        "baseFeeMedianWei": sorted(rpc["baseFeePerGas"])[len(rpc["baseFeePerGas"]) // 2] if rpc else 0,
        "blobsPerBlockRpc": (sum(rpc["blobGasUsedRatio"]) / len(rpc["blobGasUsedRatio"]) * sched.get("max", 21)) if rpc else None,
        "baselineBlobsPerBlock": total_blobs_day / 7200 if total_blobs_day else None,
        "otherBlobsPerDay": other_blobs_day,
        "schedule": sched,
        "ethUsd": price["ethUsd"] if price else 1500,
        "blobFeeHistory": rpc["baseFeePerBlobGas"][::8] if rpc else [],
    }
    # Daily history for the page's history chart: per-chain blobs and signed transactions, and the network.
    history = None
    if dune_net and dune_blobs and dune_tx:
        by_day = {r["day"]: r for r in dune_tx}
        blobs_by_day = {r["day"]: r for r in dune_blobs}
        days = [r["day"] for r in dune_net if r["day"] in by_day and r["day"] in blobs_by_day]
        net_by_day = {r["day"]: r for r in dune_net}
        history = {
            "days": days,
            "blobs": [net_by_day[d]["blobs"] for d in days],
            "blocks": [net_by_day[d]["blocks"] for d in days],
            "blocksOverTarget": [net_by_day[d]["blocks_over_target"] for d in days],
            "baseFeeP50": [net_by_day[d]["base_fee_p50"] for d in days],
            "excessP50": [net_by_day[d]["excess_p50"] for d in days],
            "excessP99": [net_by_day[d]["excess_p99"] for d in days],
            "chains": {c["key"]: {"blobs": [blobs_by_day[d].get(c["key"], 0) for d in days],
                                  "signedTx": [by_day[d].get(c["dune"], 0) for d in days] if c["dune"] in dune_txs else None}
                       for c in chains if c["key"] in blobs_by_day[days[0]] or c["dune"] in by_day[days[0]]},
        }
    # Hourly blocks, blobs, mean blob fee and median base fee for the in-page replay (pipeline/blobs/feehistory.mjs).
    hourly = load("hourly.json")
    blocks_path = os.path.join(RAW, "blocks.bin")
    if history and hourly and os.path.exists(blocks_path):
        rows = hourly["hourly"]
        write_block_file(blocks_path, sum(r[1] for r in rows))
        import struct
        first_fee = struct.unpack_from("<d", open(blocks_path, "rb").read(17), 1)[0]
        history["hourly"] = {"start": rows[0][0], "firstFee": first_fee, "blockCount": sum(r[1] for r in rows), "blocks": [r[1] for r in rows], "blobs": [r[2] for r in rows],
                             "fee": [r[3] for r in rows], "baseFee": [r[5] for r in rows]}
        sources.append({"name": "Ethereum blocks (Alchemy)", "what": f"blob fee, base fee and blobs of all {hourly['blocks']:,} blocks, aggregated per hour",
                        "window": f"{len(rows)} hours", "fetchedAt": hourly["fetchedAt"]})
    # Average measured costs, weighted by signed transactions, for chains without decoded batches (Scroll, Linea).
    measured_rows = [r for r in out_chains if r.get("measured") and r.get("signedTxPerDay")]
    fallback = None
    if measured_rows:
        w = sum(r["signedTxPerDay"] for r in measured_rows)
        pts = len(measured_rows[0]["measured"]["inline"])
        fallback = {
            "inline": [[sum(r["measured"]["inline"][i][j] * r["signedTxPerDay"] for r in measured_rows) / w for j in range(3)] for i in range(pts)],
            "aggDeltaPerTx": sum(r["measured"]["aggDeltaPerTx"] * r["signedTxPerDay"] for r in measured_rows) / w,
        }
    snap = {"generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"), "dune": dune_tx is not None,
            "windowDays": WINDOW_DAYS, "fallback": fallback, "sources": sources, "network": net, "chains": out_chains, "history": history}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(snap, open(OUT, "w"), indent=1)
    print(f"wrote site/data/snapshot.json: {len(out_chains)} chains, {net['baselineBlobsPerBlock']:.2f} blobs/block baseline")


if __name__ == "__main__":
    main()
