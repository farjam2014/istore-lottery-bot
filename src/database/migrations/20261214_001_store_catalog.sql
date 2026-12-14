CREATE TABLE IF NOT EXISTS store_products (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  category ENUM('new_phone','used_phone','accessory') NOT NULL,
  title VARCHAR(180) NOT NULL,
  description TEXT NOT NULL,
  telegram_file_id VARCHAR(255) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  display_order INT UNSIGNED NOT NULL DEFAULT 0,
  created_by BIGINT NOT NULL,
  updated_by BIGINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_store_products_category_active_order(category,is_active,display_order,id),
  KEY idx_store_products_category(category,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS store_admin_sessions (
  telegram_user_id BIGINT NOT NULL PRIMARY KEY,
  step ENUM('create_title','create_description','create_photo','edit_title','edit_description','edit_photo') NOT NULL,
  category ENUM('new_phone','used_phone','accessory') NOT NULL,
  product_id BIGINT UNSIGNED NULL,
  payload JSON NOT NULL,
  last_update_id BIGINT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_store_admin_session_updated(updated_at),
  KEY idx_store_admin_session_product(product_id),
  CONSTRAINT fk_store_admin_session_product FOREIGN KEY(product_id) REFERENCES store_products(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
