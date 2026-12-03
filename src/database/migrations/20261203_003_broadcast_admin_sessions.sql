CREATE TABLE IF NOT EXISTS broadcast_admin_sessions (
  telegram_user_id BIGINT NOT NULL PRIMARY KEY,
  mode ENUM('forward','copy') NOT NULL,
  last_update_id BIGINT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_broadcast_admin_session_updated(updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
