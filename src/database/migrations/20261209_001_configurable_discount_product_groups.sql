CREATE TABLE IF NOT EXISTS discount_product_groups (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  group_key VARCHAR(64) NOT NULL,
  name VARCHAR(80) NOT NULL,
  status ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_by BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_discount_product_group_key(group_key),
  UNIQUE KEY uq_discount_product_group_name(name),
  KEY idx_discount_product_group_status(status,name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO discount_product_groups(id,group_key,name,status,created_by)
VALUES
  (1,'phone','گوشی موبایل','active',0),
  (2,'accessories','لوازم جانبی','active',0)
ON DUPLICATE KEY UPDATE
  group_key=VALUES(group_key),
  name=VALUES(name);

UPDATE campaign_discount_offers
SET rules_json=JSON_MERGE_PATCH(
  CASE WHEN JSON_CONTAINS_PATH(rules_json,'one','$.phone')
    THEN JSON_OBJECT('1',JSON_SET(JSON_EXTRACT(rules_json,'$.phone'),'$.groupId',1,'$.label','گوشی موبایل'))
    ELSE JSON_OBJECT() END,
  CASE WHEN JSON_CONTAINS_PATH(rules_json,'one','$.accessories')
    THEN JSON_OBJECT('2',JSON_SET(JSON_EXTRACT(rules_json,'$.accessories'),'$.groupId',2,'$.label','لوازم جانبی'))
    ELSE JSON_OBJECT() END
)
WHERE JSON_CONTAINS_PATH(rules_json,'one','$.phone','$.accessories');

UPDATE campaign_discount_codes
SET rules_snapshot=JSON_MERGE_PATCH(
  CASE WHEN JSON_CONTAINS_PATH(rules_snapshot,'one','$.phone')
    THEN JSON_OBJECT('1',JSON_SET(JSON_EXTRACT(rules_snapshot,'$.phone'),'$.groupId',1,'$.label','گوشی موبایل'))
    ELSE JSON_OBJECT() END,
  CASE WHEN JSON_CONTAINS_PATH(rules_snapshot,'one','$.accessories')
    THEN JSON_OBJECT('2',JSON_SET(JSON_EXTRACT(rules_snapshot,'$.accessories'),'$.groupId',2,'$.label','لوازم جانبی'))
    ELSE JSON_OBJECT() END
)
WHERE JSON_CONTAINS_PATH(rules_snapshot,'one','$.phone','$.accessories');

ALTER TABLE campaign_discount_codes
  ADD COLUMN selected_product_group_id BIGINT UNSIGNED NULL AFTER rules_snapshot,
  ADD KEY idx_discount_code_selected_group(selected_product_group_id);

UPDATE campaign_discount_codes
SET selected_product_group_id=COALESCE(selected_product_group_id,CASE
  WHEN JSON_CONTAINS_PATH(rules_snapshot,'one','$."1"') THEN 1
  WHEN JSON_CONTAINS_PATH(rules_snapshot,'one','$."2"') THEN 2
  ELSE NULL
END)
WHERE selected_product_group_id IS NULL
  AND status IN ('issued','reserved','redeemed');

ALTER TABLE campaign_discount_redemptions
  MODIFY COLUMN product_group VARCHAR(100) NOT NULL,
  ADD COLUMN product_group_id BIGINT UNSIGNED NULL AFTER product_group;

UPDATE campaign_discount_redemptions
SET product_group_id=COALESCE(product_group_id,CASE product_group
  WHEN 'phone' THEN 1
  WHEN 'accessories' THEN 2
  ELSE NULL
END),
product_group=CASE product_group
  WHEN 'phone' THEN 'گوشی موبایل'
  WHEN 'accessories' THEN 'لوازم جانبی'
  ELSE product_group
END
WHERE product_group IN ('phone','accessories') OR product_group_id IS NULL;

ALTER TABLE campaign_discount_redemptions
  MODIFY COLUMN product_group_id BIGINT UNSIGNED NOT NULL,
  ADD KEY idx_discount_redemption_product_group(product_group_id,status);

ALTER TABLE campaign_discount_codes
  ADD CONSTRAINT fk_discount_code_selected_product_group
    FOREIGN KEY(selected_product_group_id) REFERENCES discount_product_groups(id);

ALTER TABLE campaign_discount_redemptions
  ADD CONSTRAINT fk_discount_redemption_product_group
    FOREIGN KEY(product_group_id) REFERENCES discount_product_groups(id);

ALTER TABLE discount_admin_sessions
  MODIFY COLUMN step ENUM(
    'offer_group','offer_mode','offer_values','offer_expiry','offer_confirm',
    'redeem_code','redeem_group','redeem_customer_type','redeem_amount',
    'group_manage','group_name','group_rename'
  ) NOT NULL;
