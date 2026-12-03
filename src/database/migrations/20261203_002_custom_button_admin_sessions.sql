CREATE TABLE IF NOT EXISTS bot_menu_button_admin_sessions (
  telegram_user_id BIGINT NOT NULL PRIMARY KEY,
  step ENUM('create_title','create_response','edit_title','edit_response') NOT NULL,
  button_id BIGINT UNSIGNED NULL,
  payload JSON NOT NULL,
  last_update_id BIGINT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_bot_menu_button_session_updated(updated_at),
  CONSTRAINT fk_bot_menu_button_session_button FOREIGN KEY(button_id) REFERENCES bot_menu_buttons(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
