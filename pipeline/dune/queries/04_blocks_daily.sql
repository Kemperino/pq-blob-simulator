-- Save as data/raw/dune/network_daily.csv. Dune query 9315614.
SELECT date_trunc('day', time) AS day, COUNT(*) AS blocks, SUM(blob_gas_used) / 131072.0 AS blobs,
  COUNT_IF(blob_gas_used > 14 * 131072) AS blocks_over_target, COUNT_IF(blob_gas_used >= 21 * 131072) AS blocks_full,
  approx_percentile(base_fee_per_gas, 0.5) AS base_fee_p50, approx_percentile(excess_blob_gas, 0.5) AS excess_p50,
  approx_percentile(excess_blob_gas, 0.99) AS excess_p99, MAX(excess_blob_gas) AS excess_max
FROM ethereum.blocks WHERE time >= current_date - INTERVAL '183' DAY AND time < current_date GROUP BY 1 ORDER BY 1
