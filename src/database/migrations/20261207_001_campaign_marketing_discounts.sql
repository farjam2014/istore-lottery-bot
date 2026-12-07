CREATE TABLE IF NOT EXISTS participant_marketing_preferences (
  participant_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  marketing_opt_in TINYINT(1) NOT NULL DEFAULT 0,
  opted_in_at DATETIME NULL,
  opted_out_at DATETIME NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_marketing_preference_participant FOREIGN KEY(participant_id) REFERENCES participants(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaign_broadcast_targets (
  job_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  campaign_id BIGINT UNSIGNED NOT NULL,
  audience_scope ENUM('all_participants','winners','non_winners') NOT NULL,
  message_kind ENUM('marketing','draw_result') NOT NULL DEFAULT 'marketing',
  scheduled_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_campaign_broadcast_target_schedule(scheduled_at,campaign_id,audience_scope),
  CONSTRAINT fk_campaign_broadcast_target_job FOREIGN KEY(job_id) REFERENCES broadcast_jobs(id) ON DELETE CASCADE,
  CONSTRAINT fk_campaign_broadcast_target_campaign FOREIGN KEY(campaign_id) REFERENCES campaigns(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaign_broadcast_admin_sessions (
  telegram_user_id BIGINT NOT NULL PRIMARY KEY,
  step ENUM('audience','mode','schedule','schedule_input','source') NOT NULL,
  campaign_id BIGINT UNSIGNED NULL,
  audience_scope ENUM('all_participants','winners','non_winners') NULL,
  message_kind ENUM('marketing','draw_result') NOT NULL DEFAULT 'marketing',
  mode ENUM('forward','copy') NULL,
  scheduled_at DATETIME NULL,
  last_update_id BIGINT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_campaign_broadcast_admin_session_updated(updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaign_discount_offers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campaign_id BIGINT UNSIGNED NOT NULL,
  status ENUM('issuing','issued') NOT NULL DEFAULT 'issuing',
  target_scope ENUM('non_winners') NOT NULL DEFAULT 'non_winners',
  rules_json JSON NOT NULL,
  expires_at DATETIME NOT NULL,
  created_by BIGINT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  issued_at DATETIME NULL,
  UNIQUE KEY uq_campaign_discount_offer_campaign(campaign_id),
  KEY idx_campaign_discount_offer_status(status,created_at),
  CONSTRAINT fk_campaign_discount_offer_campaign FOREIGN KEY(campaign_id) REFERENCES campaigns(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaign_discount_codes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  offer_id BIGINT UNSIGNED NOT NULL,
  campaign_id BIGINT UNSIGNED NOT NULL,
  participant_id BIGINT UNSIGNED NOT NULL,
  code VARCHAR(32) NOT NULL,
  rules_snapshot JSON NOT NULL,
  status ENUM('issued','reserved','redeemed','expired') NOT NULL DEFAULT 'issued',
  expires_at DATETIME NOT NULL,
  reserved_until DATETIME NULL,
  issued_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  redeemed_at DATETIME NULL,
  UNIQUE KEY uq_campaign_discount_code(code),
  UNIQUE KEY uq_campaign_discount_offer_participant(offer_id,participant_id),
  KEY idx_campaign_discount_code_status(campaign_id,status,expires_at),
  KEY idx_campaign_discount_code_expiry(status,expires_at),
  CONSTRAINT fk_campaign_discount_code_offer FOREIGN KEY(offer_id) REFERENCES campaign_discount_offers(id),
  CONSTRAINT fk_campaign_discount_code_campaign FOREIGN KEY(campaign_id) REFERENCES campaigns(id),
  CONSTRAINT fk_campaign_discount_code_participant FOREIGN KEY(participant_id) REFERENCES participants(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaign_discount_offer_recipients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  offer_id BIGINT UNSIGNED NOT NULL,
  participant_id BIGINT UNSIGNED NOT NULL,
  chat_id BIGINT NOT NULL,
  status ENUM('pending','issued','failed') NOT NULL DEFAULT 'pending',
  discount_code_id BIGINT UNSIGNED NULL,
  error_code VARCHAR(80) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  issued_at DATETIME NULL,
  UNIQUE KEY uq_discount_offer_recipient(offer_id,participant_id),
  KEY idx_discount_offer_recipient_status(offer_id,status,id),
  CONSTRAINT fk_discount_offer_recipient_offer FOREIGN KEY(offer_id) REFERENCES campaign_discount_offers(id) ON DELETE CASCADE,
  CONSTRAINT fk_discount_offer_recipient_participant FOREIGN KEY(participant_id) REFERENCES participants(id),
  CONSTRAINT fk_discount_offer_recipient_code FOREIGN KEY(discount_code_id) REFERENCES campaign_discount_codes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaign_discount_redemptions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  discount_code_id BIGINT UNSIGNED NOT NULL,
  admin_telegram_id BIGINT NOT NULL,
  customer_type ENUM('new','existing') NOT NULL,
  product_group ENUM('phone','accessories') NOT NULL,
  purchase_amount_toman BIGINT UNSIGNED NOT NULL,
  percent_basis_points INT UNSIGNED NOT NULL DEFAULT 0,
  fixed_discount_toman BIGINT UNSIGNED NOT NULL DEFAULT 0,
  discount_amount_toman BIGINT UNSIGNED NOT NULL,
  final_amount_toman BIGINT UNSIGNED NOT NULL,
  status ENUM('pending_confirmation','confirmed','rejected','expired') NOT NULL DEFAULT 'pending_confirmation',
  confirmation_expires_at DATETIME NOT NULL,
  confirmed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_discount_redemption_code_status(discount_code_id,status,created_at),
  KEY idx_discount_redemption_status(status,confirmation_expires_at),
  CONSTRAINT fk_discount_redemption_code FOREIGN KEY(discount_code_id) REFERENCES campaign_discount_codes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS discount_admin_sessions (
  telegram_user_id BIGINT NOT NULL PRIMARY KEY,
  step ENUM('offer_group','offer_mode','offer_values','offer_expiry','offer_confirm','redeem_code','redeem_group','redeem_customer_type','redeem_amount') NOT NULL,
  campaign_id BIGINT UNSIGNED NULL,
  discount_code_id BIGINT UNSIGNED NULL,
  payload JSON NOT NULL,
  last_update_id BIGINT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_discount_admin_session_updated(updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE telegram_notification_outbox
  ADD COLUMN marketing_participant_id BIGINT UNSIGNED NULL,
  ADD KEY idx_outbox_marketing_participant(status,marketing_participant_id,available_at);
