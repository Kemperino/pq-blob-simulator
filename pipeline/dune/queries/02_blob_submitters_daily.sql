-- Save as data/raw/dune/blob_submitters_daily.json.
-- Blobs per chain per day for the last 30 full days, by the batch inbox each chain's blob transactions go to.
-- The inbox addresses are the ones Blobscan labelled on 15 Dec 2026 (pipeline/chains.json lists the chains).
WITH inbox (chain, address) AS (
  VALUES
    ('base', 0xff00000000000000000000000000000000008453),
    ('robinhood', 0xbd0d173eeb87d57a09521c24388a12789f33ba96),
    ('arbitrum', 0x1c479675ad559dc151f6ec7ed3fbf8cee79582b6),
    ('optimism', 0xff00000000000000000000000000000000000010),
    ('worldchain', 0xff00000000000000000000000000000000000480),
    ('ink', 0x005969bf0ecbf6edb6c47e5e94693b1c3651be97),
    ('unichain', 0xff00000000000000000000000000000000000130),
    ('xlayer', 0x002bde9b0c0857aee2cffdea6b8723eaf5989449),
    ('scroll', 0xa13baf47339d63b743e7da8741db5456dac1e556),
    ('linea', 0xd19d4b5d358258f05d7b411e21a1460d11b0876f),
    ('starknet', 0xc662c410c0ecf747543f5ba90660f6abebd9c8c4)
)
SELECT
  i.chain,
  t.block_date AS day,
  SUM(cardinality(t.blob_versioned_hashes)) AS blobs,
  COUNT(*) AS blob_txs
FROM ethereum.transactions t
JOIN inbox i ON t."to" = i.address
WHERE t.block_date >= current_date - INTERVAL '30' DAY
  AND t.block_date < current_date
  AND cardinality(t.blob_versioned_hashes) > 0
GROUP BY 1, 2
ORDER BY 1, 2
