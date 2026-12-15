-- Run first. Lists the transaction type values per chain, to check the system-transaction filter used by
-- 01_chain_daily_tx.sql and 03_repeat_senders.sql (deposits on OP Stack, internal and retryable on Arbitrum).
SELECT blockchain, type, COUNT(*) AS txs
FROM evms.transactions
WHERE block_date = current_date - INTERVAL '1' DAY
  AND blockchain IN ('base', 'robinhood', 'arbitrum', 'optimism', 'worldchain', 'ink', 'unichain', 'soneium', 'scroll', 'linea', 'zksync')
GROUP BY 1, 2
ORDER BY 1, 3 DESC
