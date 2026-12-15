-- Save as data/raw/dune/chain_daily_tx.json.
-- Transactions per L2 per day for the last 30 full days, and how many of them a user signed. System transactions
-- (OP Stack deposits, Arbitrum internal and retryable transactions) carry no user signature, so a PQ migration
-- does not change them. Adjust the type list after checking 00_tx_types.sql.
SELECT
  blockchain,
  block_date AS day,
  COUNT(*) AS txs,
  COUNT_IF(type NOT IN ('DepositTransaction', 'Deposit', 'ArbitrumInternal', 'ArbitrumDeposit',
    'ArbitrumSubmitRetryable', 'ArbitrumRetry', 'ArbitrumUnsigned', 'ArbitrumContract')) AS user_signed_txs,
  COUNT(DISTINCT "from") AS senders
FROM evms.transactions
WHERE block_date >= current_date - INTERVAL '30' DAY
  AND block_date < current_date
  AND blockchain IN ('base', 'robinhood', 'arbitrum', 'optimism', 'worldchain', 'ink', 'unichain', 'soneium', 'scroll', 'linea', 'zksync')
GROUP BY 1, 2
ORDER BY 1, 2
