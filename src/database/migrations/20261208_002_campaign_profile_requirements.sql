ALTER TABLE participants
  ADD COLUMN date_of_birth DATE NULL AFTER instagram_handle,
  ADD COLUMN national_id VARBINARY(64) NULL AFTER date_of_birth,
  ADD COLUMN national_id_hash CHAR(64) NULL AFTER national_id,
  ADD UNIQUE KEY uq_participant_national_id_hash(national_id_hash);

ALTER TABLE campaigns
  ADD COLUMN require_date_of_birth TINYINT(1) NOT NULL DEFAULT 0 AFTER codes_per_entry,
  ADD COLUMN require_national_id TINYINT(1) NOT NULL DEFAULT 0 AFTER require_date_of_birth;

ALTER TABLE campaign_entries
  ADD COLUMN required_profile_fields JSON NULL AFTER profile_snapshot,
  MODIFY COLUMN status ENUM('pending_payment','pending_profile','eligible','cancelled','disqualified') NOT NULL;

ALTER TABLE payment_orders
  ADD COLUMN code_issuance_status ENUM('not_applicable','pending_profile','issued','exception_issued') NOT NULL DEFAULT 'not_applicable' AFTER status;

UPDATE payment_orders o
SET o.code_issuance_status='issued'
WHERE o.status='approved'
  AND EXISTS (SELECT 1 FROM campaign_codes cc WHERE cc.campaign_entry_id=o.campaign_entry_id);

ALTER TABLE campaign_codes
  ADD COLUMN payment_order_id BIGINT UNSIGNED NULL AFTER campaign_entry_id,
  ADD KEY idx_campaign_code_payment_order(payment_order_id),
  ADD CONSTRAINT fk_campaign_code_payment_order FOREIGN KEY(payment_order_id) REFERENCES payment_orders(id);

CREATE TABLE IF NOT EXISTS payment_order_code_exceptions (
  order_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  campaign_id BIGINT UNSIGNED NOT NULL,
  admin_telegram_id BIGINT NOT NULL,
  reason VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_payment_code_exception_campaign(campaign_id,created_at),
  CONSTRAINT fk_payment_code_exception_order FOREIGN KEY(order_id) REFERENCES payment_orders(id),
  CONSTRAINT fk_payment_code_exception_campaign FOREIGN KEY(campaign_id) REFERENCES campaigns(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS participant_profile_requirement_sessions (
  telegram_user_id BIGINT NOT NULL PRIMARY KEY,
  step ENUM('date_of_birth','national_id') NOT NULL,
  last_update_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_profile_requirement_session_updated(updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE profile_change_sessions
  MODIFY COLUMN step ENUM('full_name','phone','instagram_handle','date_of_birth','national_id') NOT NULL;

ALTER TABLE profile_change_requests
  ADD COLUMN previous_profile JSON NULL AFTER requested_profile;
