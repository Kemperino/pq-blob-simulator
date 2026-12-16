-- Save as data/raw/dune/blobs_daily.csv. Dune query 9315613.
-- Blobs per day by batch inbox (pipeline/chains.json lists the inboxes Blobscan labelled), plus all blobs.
SELECT block_date AS day,
  SUM(IF("to" = 0xff00000000000000000000000000000000008453, cardinality(blob_versioned_hashes), 0)) AS "base",
  -- ...one column per inbox: robinhood, arbitrum, optimism, worldchain, ink, unichain, xlayer, scroll, linea, starknet
  SUM(cardinality(blob_versioned_hashes)) AS total
FROM ethereum.transactions
WHERE block_date >= current_date - INTERVAL '183' DAY AND block_date < current_date AND type = '3'
GROUP BY 1 ORDER BY 1
