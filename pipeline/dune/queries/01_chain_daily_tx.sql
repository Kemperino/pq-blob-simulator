-- Save as data/raw/dune/tx_daily.csv (one row per day, one column per chain). Dune query 9315612.
-- Signed L2 transactions per day: every transaction except OP Stack deposits (126), Arbitrum deposit, internal and
-- retryable transactions (100-106) and ZKsync priority transactions, which carry no user signature.
SELECT block_date AS day,
  SUM(IF(blockchain = 'base' AND CAST(type AS varchar) NOT IN ('126','100','101','102','104','105','106','Priority'), 1, 0)) AS "base"
  -- ...repeated for robinhood, arbitrum, optimism, worldchain, ink, unichain, soneium, scroll, linea, zksync
FROM evms.transactions
WHERE block_date >= current_date - INTERVAL '183' DAY AND block_date < current_date
  AND blockchain IN ('base','robinhood','arbitrum','optimism','worldchain','ink','unichain','soneium','scroll','linea','zksync')
GROUP BY 1 ORDER BY 1
