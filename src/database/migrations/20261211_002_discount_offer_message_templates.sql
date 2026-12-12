CREATE TABLE IF NOT EXISTS discount_offer_message_templates (
  scope_key VARCHAR(64) NOT NULL PRIMARY KEY,
  campaign_id BIGINT UNSIGNED NULL,
  message_text VARCHAR(1024) NOT NULL,
  poster_file_id VARCHAR(512) NULL,
  updated_by BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_discount_offer_message_template_campaign(campaign_id),
  CONSTRAINT fk_discount_offer_message_template_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @discount_offer_snapshot_column_exists := (
  SELECT COUNT(*)=1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaign_discount_offers' AND COLUMN_NAME='message_template_snapshot'
);
SET @discount_offer_snapshot_ddl := IF(
  @discount_offer_snapshot_column_exists,
  'SELECT 1',
  'ALTER TABLE campaign_discount_offers ADD COLUMN message_template_snapshot JSON NULL AFTER rules_json'
);
PREPARE discount_offer_snapshot_stmt FROM @discount_offer_snapshot_ddl;
EXECUTE discount_offer_snapshot_stmt;
DEALLOCATE PREPARE discount_offer_snapshot_stmt;

SET @discount_code_notification_snapshot_column_exists := (
  SELECT COUNT(*)=1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaign_discount_offers' AND COLUMN_NAME='code_notification_template_snapshot'
);
SET @discount_code_notification_snapshot_ddl := IF(
  @discount_code_notification_snapshot_column_exists,
  'SELECT 1',
  'ALTER TABLE campaign_discount_offers ADD COLUMN code_notification_template_snapshot JSON NULL AFTER message_template_snapshot'
);
PREPARE discount_code_notification_snapshot_stmt FROM @discount_code_notification_snapshot_ddl;
EXECUTE discount_code_notification_snapshot_stmt;
DEALLOCATE PREPARE discount_code_notification_snapshot_stmt;

CREATE TABLE IF NOT EXISTS discount_offer_message_admin_sessions (
  telegram_user_id BIGINT NOT NULL PRIMARY KEY,
  step ENUM('message_template_text','message_template_photo','message_template_confirm','code_notification_text','code_notification_photo','code_notification_confirm') NOT NULL,
  campaign_id BIGINT UNSIGNED NULL,
  payload JSON NOT NULL,
  last_update_id BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_discount_offer_message_admin_session_updated(updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE discount_offer_message_admin_sessions
  MODIFY COLUMN step ENUM('message_template_text','message_template_photo','message_template_confirm','code_notification_text','code_notification_photo','code_notification_confirm') NOT NULL;

CREATE TABLE IF NOT EXISTS discount_code_notification_templates (
  scope_key VARCHAR(64) NOT NULL PRIMARY KEY,
  campaign_id BIGINT UNSIGNED NULL,
  message_text VARCHAR(1024) NOT NULL,
  poster_file_id VARCHAR(512) NULL,
  updated_by BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_discount_code_notification_template_campaign(campaign_id),
  CONSTRAINT fk_discount_code_notification_template_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO discount_offer_message_templates(scope_key,campaign_id,message_text,poster_file_id,updated_by)
VALUES('default',NULL,'✨ پیشنهاد ویژه iStore\n\n{{name}} عزیز، به پاس همراهی شما در کمپین «{{campaign}}»، یک پیشنهاد ویژه از iStore برایتان در نظر گرفته‌ایم.\n\nبرای اطلاع از جزئیات و استفاده از پیشنهاد، با فروشگاه iStore در ارتباط باشید.',NULL,'0')
ON DUPLICATE KEY UPDATE scope_key=VALUES(scope_key);

INSERT INTO discount_code_notification_templates(scope_key,campaign_id,message_text,poster_file_id,updated_by)
VALUES('default',NULL,'🎁 پیشنهاد ویژه iStore\n\nکمپین: {{campaign}}\n\nبرای همراهی شما در کمپین، یک کد تخفیف اختصاصی در نظر گرفته‌ایم.\n\nکد تخفیف شما:\n{{code}}\n\nگروه‌های کالایی مشمول تخفیف:\n{{groups}}\n\nاعتبار تا: {{expires_at}}\n\nبرای استفاده، یکی از گروه‌های بالا را از دکمه زیر انتخاب کنید. تا پیش از شروع خرید می‌توانید انتخاب را تغییر دهید؛ پس از شروع خرید، گروه قفل می‌شود. هر کد فقط یک‌بار در همین کمپین قابل مصرف است.',NULL,'0')
ON DUPLICATE KEY UPDATE scope_key=VALUES(scope_key);
