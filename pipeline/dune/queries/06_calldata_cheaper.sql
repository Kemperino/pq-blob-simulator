-- Save as data/raw/dune/calldata_cheaper.csv. Dune query 9329038.
-- For each chain's blob and calldata batches from 14 Mar 2024 to 31 May 2025 (the months with calldata batches),
-- the share posted while calldata was cheaper than blobs per byte: blob fee x 131,072 / 130,044 against the base
-- fee x 16 (before Pectra, block 22,431,084) or x 40 (EIP-7623). The blob fee is exp(excess / update fraction):
-- 3,338,477 under Cancun, 5,007,716 under Pectra.
WITH x AS (
SELECT CASE WHEN t."to" = 0x1c479675ad559dc151f6ec7ed3fbf8cee79582b6 THEN 'arbitrum'
  WHEN t."to" = 0xff00000000000000000000000000000000000010 THEN 'optimism'
  WHEN t."to" = 0xff00000000000000000000000000000000000480 THEN 'worldchain'
  WHEN t."to" = 0xff00000000000000000000000000000000000130 THEN 'unichain'
  WHEN t."to" = 0xff00000000000000000000000000000000008453 THEN 'base' END AS chain, t.type = '3' AS is_blob,
  exp(CAST(b.excess_blob_gas AS double) / IF(b.number < 22431084, 3338477, 5007716)) * 131072 / 130044 AS blob_fee_per_byte,
  CAST(b.base_fee_per_gas AS double) * IF(b.number < 22431084, 16, 40) AS calldata_fee_per_byte
FROM ethereum.transactions t JOIN ethereum.blocks b ON b.number = t.block_number AND b.date = t.block_date
WHERE t.block_date >= DATE '2024-03-14' AND t.block_date < DATE '2025-06-01' AND t.success
  AND t."to" IN (0x1c479675ad559dc151f6ec7ed3fbf8cee79582b6, 0xff00000000000000000000000000000000000010,
    0xff00000000000000000000000000000000000480, 0xff00000000000000000000000000000000000130, 0xff00000000000000000000000000000000008453)
  AND (t.type = '3' OR length(t.data) > 1000))
SELECT chain, is_blob, count(*) AS txs, avg(IF(blob_fee_per_byte > calldata_fee_per_byte, 1.0, 0.0)) AS share_calldata_cheaper,
  approx_percentile(blob_fee_per_byte / calldata_fee_per_byte, 0.5) AS median_ratio
FROM x GROUP BY 1, 2 ORDER BY 1, 2
