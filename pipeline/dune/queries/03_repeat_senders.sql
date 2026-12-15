-- Save as data/raw/dune/repeat_senders.json.
-- Share of user-signed transactions whose sender already sent a transaction in the same batch. Signatures of one
-- key share parts of their hypertree, so a repeated signer's signature compresses by about 22% (measured on the
-- lean-sphincs test vectors). The batch is approximated by the average time between the chain's blob
-- transactions on 15 Dec 2026 (Blobscan); a channel that spans several blob transactions is longer, so this share
-- is a lower bound.
WITH win (blockchain, window_s) AS (
  VALUES ('base', 28), ('robinhood', 52), ('arbitrum', 134), ('optimism', 115), ('worldchain', 569),
         ('ink', 229), ('unichain', 491), ('scroll', 5087), ('linea', 10809)
),
t AS (
  SELECT tx.blockchain, tx."from", floor(to_unixtime(tx.block_time) / w.window_s) AS batch
  FROM evms.transactions tx
  JOIN win w ON tx.blockchain = w.blockchain
  WHERE tx.block_date = current_date - INTERVAL '1' DAY
    AND tx.type NOT IN ('DepositTransaction', 'Deposit', 'ArbitrumInternal', 'ArbitrumDeposit',
      'ArbitrumSubmitRetryable', 'ArbitrumRetry', 'ArbitrumUnsigned', 'ArbitrumContract')
),
g AS (
  SELECT blockchain, batch, "from", COUNT(*) AS n FROM t GROUP BY 1, 2, 3
)
SELECT blockchain, 1 - CAST(COUNT(*) AS double) / SUM(n) AS repeat_share, SUM(n) AS txs
FROM g
GROUP BY 1
