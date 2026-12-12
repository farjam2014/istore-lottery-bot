CREATE TABLE IF NOT EXISTS discount_code_search_sessions (
  telegram_user_id BIGINT NOT NULL PRIMARY KEY,
  step ENUM('query','results') NOT NULL DEFAULT 'query',
  query_text VARCHAR(100) NULL,
  page INT UNSIGNED NOT NULL DEFAULT 0,
  status_filter ENUM('all','unused','redeemed','expired','pending') NOT NULL DEFAULT 'all',
  last_update_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_discount_code_search_session_updated(updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
