CREATE TABLE IF NOT EXISTS store_categories (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,parent_id BIGINT UNSIGNED NULL,title VARCHAR(80) NOT NULL,description VARCHAR(1000) NULL,poster_file_id VARCHAR(255) NULL,poster_caption VARCHAR(1024) NULL,is_active TINYINT(1) NOT NULL DEFAULT 1,display_order INT UNSIGNED NOT NULL DEFAULT 0,created_by BIGINT NOT NULL,updated_by BIGINT NULL,created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,KEY idx_store_categories_parent_active_order(parent_id,is_active,display_order,id),CONSTRAINT fk_store_category_parent FOREIGN KEY(parent_id) REFERENCES store_categories(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT INTO store_categories(parent_id,title,created_by)
SELECT NULL,CASE x.category WHEN 'new_phone' THEN 'گوشی نو' WHEN 'used_phone' THEN 'گوشی دست دوم' ELSE 'جانبی' END,0
FROM (SELECT category FROM store_products UNION SELECT category FROM store_admin_sessions) x
WHERE NOT EXISTS (SELECT 1 FROM store_categories c WHERE c.parent_id IS NULL AND c.title=CASE x.category WHEN 'new_phone' THEN 'گوشی نو' WHEN 'used_phone' THEN 'گوشی دست دوم' ELSE 'جانبی' END);
CREATE TABLE IF NOT EXISTS store_product_categories (
 product_id BIGINT UNSIGNED NOT NULL,category_id BIGINT UNSIGNED NOT NULL,display_order INT UNSIGNED NOT NULL DEFAULT 0,PRIMARY KEY(product_id,category_id),KEY idx_store_product_categories_category(category_id,display_order,product_id),CONSTRAINT fk_store_product_category_product FOREIGN KEY(product_id) REFERENCES store_products(id) ON DELETE CASCADE,CONSTRAINT fk_store_product_category_category FOREIGN KEY(category_id) REFERENCES store_categories(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT IGNORE INTO store_product_categories(product_id,category_id,display_order)
SELECT p.id,c.id,p.display_order FROM store_products p JOIN store_categories c ON c.parent_id IS NULL AND c.title=CASE p.category WHEN 'new_phone' THEN 'گوشی نو' WHEN 'used_phone' THEN 'گوشی دست دوم' ELSE 'جانبی' END;
ALTER TABLE store_admin_sessions MODIFY step ENUM('create_title','create_description','create_photo','edit_title','edit_description','edit_photo','category_create_title','category_edit_title','category_edit_description','category_edit_photo','category_edit_caption') NOT NULL,ADD COLUMN category_id BIGINT UNSIGNED NULL AFTER category;
UPDATE store_admin_sessions s JOIN store_categories c ON c.parent_id IS NULL AND c.title=CASE s.category WHEN 'new_phone' THEN 'گوشی نو' WHEN 'used_phone' THEN 'گوشی دست دوم' ELSE 'جانبی' END SET s.category_id=c.id;
ALTER TABLE store_admin_sessions DROP COLUMN category,ADD KEY idx_store_admin_session_category(category_id),ADD CONSTRAINT fk_store_admin_session_category FOREIGN KEY(category_id) REFERENCES store_categories(id) ON DELETE SET NULL;
ALTER TABLE store_products DROP INDEX idx_store_products_category_active_order,DROP INDEX idx_store_products_category,DROP COLUMN category;
