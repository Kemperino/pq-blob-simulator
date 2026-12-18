-- Save as data/raw/dune/calldata_batches.csv. Dune query 9328968.
-- Blob and calldata batches per month to each measured chain's batch inbox since blobs launched (13 Mar 2024).
-- A calldata batch is a successful non-blob transaction to the inbox with more than 1,000 bytes of data.
SELECT CASE WHEN "to" = 0xff00000000000000000000000000000000008453 THEN 'base'
  -- ...one WHEN per inbox, as in 02_blob_submitters_daily.sql: robinhood, arbitrum, optimism, worldchain, ink, unichain, xlayer
  END AS chain, date_trunc('month', block_date) AS month,
  SUM(IF(type = '3', 1, 0)) AS blob_txs, SUM(IF(type <> '3' AND length(data) > 1000, 1, 0)) AS calldata_batches,
  SUM(IF(type <> '3' AND length(data) > 1000, length(data), 0)) AS calldata_bytes
FROM ethereum.transactions
WHERE block_date >= DATE '2024-03-13' AND success AND "to" IN (0xff00000000000000000000000000000000008453 /* , ... */)
GROUP BY 1, 2 HAVING SUM(IF(type <> '3' AND length(data) > 1000, 1, 0)) > 0 ORDER BY 1, 2
