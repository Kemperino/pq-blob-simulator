-- Save as data/raw/dune/blocks_daily.json.
-- All blobs per day on Ethereum for the last 30 full days: the baseline demand every scenario adds to.
SELECT
  date_trunc('day', time) AS day,
  SUM(blob_gas_used) / 131072 AS blobs,
  AVG(blob_gas_used) / 131072 AS blobs_per_block,
  approx_percentile(base_fee_per_gas, 0.5) AS median_base_fee_wei
FROM ethereum.blocks
WHERE time >= current_date - INTERVAL '30' DAY
  AND time < current_date
GROUP BY 1
ORDER BY 1
