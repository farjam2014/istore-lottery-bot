-- READ-ONLY production migration preflight.
-- Run against the intended database with a read-only MySQL account.
-- Uses read-only SELECTs (including conditionally prepared SELECTs); no DDL/DML or data changes.

SELECT 'database' AS check_name, DATABASE() AS database_name, @@hostname AS mysql_host, VERSION() AS mysql_version;

-- Exact row counts. These replace InnoDB estimated_rows from TABLES.
SELECT 'campaigns' AS table_name, COUNT(*) AS exact_rows FROM campaigns
UNION ALL SELECT 'campaign_entries', COUNT(*) FROM campaign_entries
UNION ALL SELECT 'participants', COUNT(*) FROM participants
UNION ALL SELECT 'campaign_codes', COUNT(*) FROM campaign_codes
UNION ALL SELECT 'campaign_draws', COUNT(*) FROM campaign_draws
UNION ALL SELECT 'draw_candidates', COUNT(*) FROM draw_candidates
UNION ALL SELECT 'draw_winners', COUNT(*) FROM draw_winners
UNION ALL SELECT 'payment_orders', COUNT(*) FROM payment_orders
UNION ALL SELECT 'payment_receipts', COUNT(*) FROM payment_receipts
UNION ALL SELECT 'payment_events', COUNT(*) FROM payment_events
UNION ALL SELECT 'processed_updates', COUNT(*) FROM processed_updates
UNION ALL SELECT 'telegram_notification_outbox', COUNT(*) FROM telegram_notification_outbox
ORDER BY table_name;

-- Telegram inbox table presence. This query is safe before migration 002.
SELECT 'telegram_update_inbox' AS table_name, COUNT(*) AS table_exists
FROM information_schema.TABLES
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='telegram_update_inbox';

-- Migration 002 introduces the durable Telegram inbox. Report its pending state explicitly on legacy schemas.
SET @preflight_inbox_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='telegram_update_inbox'
);
SET @preflight_sql := IF(
  @preflight_inbox_exists,
  'SELECT ''telegram_update_inbox'' AS table_name, ''PRESENT'' AS check_status',
  'SELECT ''telegram_update_inbox'' AS table_name, ''PENDING_MIGRATION_002'' AS check_status'
);
PREPARE preflight_inbox_stmt FROM @preflight_sql;
EXECUTE preflight_inbox_stmt;
DEALLOCATE PREPARE preflight_inbox_stmt;

-- Admin idempotency table presence.
SELECT 'admin_action_idempotency' AS table_name, COUNT(*) AS table_exists
FROM information_schema.TABLES
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_action_idempotency';

-- Rate-limit table presence (created by a later migration).
SELECT 'telegram_rate_limits' AS table_name, COUNT(*) AS table_exists
FROM information_schema.TABLES
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='telegram_rate_limits';

-- Exact campaign code ownership mismatches. Migration 001 adds a composite
-- FK from (campaign_entry_id,campaign_id) to campaign_entries(id,campaign_id).
SELECT COUNT(*) AS campaign_code_entry_campaign_mismatches
FROM campaign_codes cc
JOIN campaign_entries ce ON ce.id=cc.campaign_entry_id
WHERE cc.campaign_id<>ce.campaign_id;

-- Campaigns over the supported sequence limit must be resolved before migration 001.
SELECT campaign_id, COUNT(*) AS existing_code_count
FROM campaign_codes
GROUP BY campaign_id
HAVING COUNT(*) > 999999;

-- Draw mismatch checks require migration 003's relational snapshot columns.
-- Use prepared SELECTs so this script also runs before that migration.
SET @has_candidate_campaign_id := (
  SELECT COUNT(*)=1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='draw_candidates' AND COLUMN_NAME='campaign_id'
);
SET @preflight_sql := IF(
  @has_candidate_campaign_id,
  'SELECT COUNT(*) AS candidate_draw_code_campaign_mismatches FROM draw_candidates dc JOIN campaign_draws d ON d.id=dc.draw_id JOIN campaign_codes cc ON cc.id=dc.campaign_code_id WHERE d.campaign_id<>cc.campaign_id',
  'SELECT ''PENDING_MIGRATION_003'' AS check_status, NULL AS candidate_draw_code_campaign_mismatches'
);
PREPARE preflight_stmt FROM @preflight_sql;
EXECUTE preflight_stmt;
DEALLOCATE PREPARE preflight_stmt;

SET @has_winner_campaign_id := (
  SELECT COUNT(*)=1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='draw_winners' AND COLUMN_NAME='campaign_id'
);
SET @preflight_sql := IF(
  @has_winner_campaign_id,
  'SELECT COUNT(*) AS winner_draw_code_campaign_mismatches FROM draw_winners dw JOIN campaign_draws d ON d.id=dw.draw_id JOIN campaign_codes cc ON cc.id=dw.campaign_code_id WHERE d.campaign_id<>cc.campaign_id',
  'SELECT ''PENDING_MIGRATION_003'' AS check_status, NULL AS winner_draw_code_campaign_mismatches'
);
PREPARE preflight_stmt FROM @preflight_sql;
EXECUTE preflight_stmt;
DEALLOCATE PREPARE preflight_stmt;

-- Legacy draw evidence blocks migration 006. migrate.js independently enforces
-- empty draw tables before its deterministic no-op backfill statements.
SELECT 'draw_rows_blocking_migration_006' AS check_name,
       (SELECT COUNT(*) FROM draw_candidates) AS candidate_rows,
       (SELECT COUNT(*) FROM draw_winners) AS winner_rows;

-- Prepared draws are inventoried by aggregate count only; no draw identifiers or hashes are emitted.
SELECT status, COUNT(*) AS draw_count
FROM campaign_draws
GROUP BY status
ORDER BY status;

SELECT COUNT(*) AS prepared_draw_count
FROM campaign_draws
WHERE status='prepared';

-- General-manager role migration readiness. This remains safe before the admin-role tables exist.
SELECT role_tables.table_name,
       actual.COLUMN_TYPE AS role_column_type,
       CASE
         WHEN actual.COLUMN_TYPE IS NULL THEN 'PENDING_MIGRATION_003_GENERAL_MANAGER'
         WHEN actual.COLUMN_TYPE LIKE '%general_manager%' THEN 'READY'
         ELSE 'PENDING_MIGRATION_003_GENERAL_MANAGER'
       END AS check_status
FROM (
  SELECT 'admin_users' AS table_name
  UNION ALL SELECT 'admin_role_sessions'
) role_tables
LEFT JOIN information_schema.COLUMNS actual
  ON actual.TABLE_SCHEMA=DATABASE()
 AND actual.TABLE_NAME=role_tables.table_name
 AND actual.COLUMN_NAME='role'
ORDER BY role_tables.table_name;

SET @preflight_admin_users_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_users'
);
SET @preflight_sql := IF(
  @preflight_admin_users_exists,
  'SELECT ''admin_users_legacy_super_admin_rows'' AS metric, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM admin_users WHERE role=''super_admin''',
  'SELECT ''admin_users_legacy_super_admin_rows'' AS metric, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_admin_role_stmt FROM @preflight_sql;
EXECUTE preflight_admin_role_stmt;
DEALLOCATE PREPARE preflight_admin_role_stmt;

SET @preflight_admin_role_sessions_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_role_sessions'
);
SET @preflight_sql := IF(
  @preflight_admin_role_sessions_exists,
  'SELECT ''admin_role_sessions_legacy_super_admin_rows'' AS metric, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM admin_role_sessions WHERE role=''super_admin''',
  'SELECT ''admin_role_sessions_legacy_super_admin_rows'' AS metric, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_admin_role_stmt FROM @preflight_sql;
EXECUTE preflight_admin_role_stmt;
DEALLOCATE PREPARE preflight_admin_role_stmt;

-- Migration history and presence of all 48 release migrations.
SELECT version, checksum, applied_at
FROM schema_migrations
ORDER BY version;

SELECT expected.version,
       CASE WHEN actual.version IS NULL THEN 'MISSING' ELSE 'APPLIED' END AS migration_status,
       actual.checksum AS recorded_checksum,
       actual.applied_at
FROM (
  SELECT '20261114_001_payment_expiry_reference.sql' AS version
  UNION ALL SELECT '20261114_002_campaign_details.sql'
  UNION ALL SELECT '20261114_003_support_tickets.sql'
  UNION ALL SELECT '20261114_004_admin_roles.sql'
  UNION ALL SELECT '20261114_005_payment_admin_sessions.sql'
  UNION ALL SELECT '20261114_006_admin_search_and_rate_limits.sql'
  UNION ALL SELECT '20261114_007_profile_change_sessions.sql'
  UNION ALL SELECT '20261114_008_outbox_uncertain_delivery.sql'
  UNION ALL SELECT '20261115-payment-bank-cards.sql'
  UNION ALL SELECT '20261115_009_correlation_and_delivery_history.sql'
  UNION ALL SELECT '20261117_001_campaign_code_sequence.sql'
  UNION ALL SELECT '20261117_002_admin_campaign_code_search.sql'
  UNION ALL SELECT '20261117_003_verifiable_campaign_draws.sql'
  UNION ALL SELECT '20261117_004_draw_commitment_publication.sql'
  UNION ALL SELECT '20261117_005_draw_seed_keyring.sql'
  UNION ALL SELECT '20261117_006_draw_relational_integrity.sql'
  UNION ALL SELECT '20261118_001_participant_search_state.sql'
  UNION ALL SELECT '20261118_002_paid_code_quantity.sql'
  UNION ALL SELECT '20261119_001_campaign_edit_wizard_step.sql'
  UNION ALL SELECT '20261119_002_telegram_update_inbox.sql'
  UNION ALL SELECT '20261124_001_admin_action_idempotency.sql'
  UNION ALL SELECT '20261124_002_privacy_consent.sql'
  UNION ALL SELECT '20261124_003_registration_session_replay.sql'
  UNION ALL SELECT '20261124_004_admin_wizard_replay.sql'
  UNION ALL SELECT '20261125_001_support_reply_replay.sql'
  UNION ALL SELECT '20261125_002_admin_search_replay.sql'
  UNION ALL SELECT '20261125_003_participant_session_replay.sql'
  UNION ALL SELECT '20261125_004_admin_audit_append_only.sql'
  UNION ALL SELECT '20261130_001_bot_settings.sql'
  UNION ALL SELECT '20261202_001_payment_card_posters.sql'
  UNION ALL SELECT '20261203_001_admin_engagement_tools.sql'
  UNION ALL SELECT '20261203_002_custom_button_admin_sessions.sql'
  UNION ALL SELECT '20261203_003_broadcast_admin_sessions.sql'
  UNION ALL SELECT '20261204_001_custom_button_placement.sql'
  UNION ALL SELECT '20261204_002_custom_button_placement_session_step.sql'
  UNION ALL SELECT '20261207_001_campaign_marketing_discounts.sql'
  UNION ALL SELECT '20261208_001_remove_privacy_consent.sql'
  UNION ALL SELECT '20261208_002_campaign_profile_requirements.sql'
  UNION ALL SELECT '20261209_001_configurable_discount_product_groups.sql'
  UNION ALL SELECT '20261209_002_profile_change_request_value_retention.sql'
  UNION ALL SELECT '20261210_001_discount_amounts_use_rials.sql'
  UNION ALL SELECT '20261211_001_discount_code_admin_search.sql'
  UNION ALL SELECT '20261211_002_discount_offer_message_templates.sql'
  UNION ALL SELECT '20261213_001_campaign_code_generation_mode.sql'
  UNION ALL SELECT '20261214_001_store_catalog.sql'
  UNION ALL SELECT '20261214_002_dynamic_store_categories.sql'
  UNION ALL SELECT '20261214_003_admin_store_roles.sql'
  UNION ALL SELECT '20261214_004_restore_legacy_super_admin_enum.sql'
) expected
LEFT JOIN schema_migrations actual ON actual.version=expected.version
ORDER BY expected.version;

-- Privacy and replay/audit records: aggregate counts only; never select personal payloads.
-- Telegram Update JSON can contain personal data, so only the row count is emitted.
SET @preflight_session_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='telegram_update_inbox'
);
SET @preflight_sql := IF(
  @preflight_session_table_exists,
  'SELECT ''telegram_update_inbox'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM telegram_update_inbox',
  'SELECT ''telegram_update_inbox'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- Count legacy inbox error values without exposing their contents. Older releases
-- may have persisted raw exception text; current releases use fixed labels only.
SET @preflight_inbox_error_column_exists := (
  SELECT COUNT(*)=1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='telegram_update_inbox' AND COLUMN_NAME='last_error'
);
SET @preflight_sql := IF(
  @preflight_inbox_error_column_exists,
  'SELECT ''telegram_update_inbox_legacy_error_rows'' AS metric, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM telegram_update_inbox WHERE last_error IS NOT NULL AND last_error NOT IN (''invalid_payload'',''payload_update_id_mismatch'',''handler_failed'')',
  'SELECT ''telegram_update_inbox_legacy_error_rows'' AS metric, NULL AS exact_rows, ''PENDING_OR_MISSING_COLUMN'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

SET @preflight_session_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_action_idempotency'
);
SET @preflight_sql := IF(
  @preflight_session_table_exists,
  'SELECT ''admin_action_idempotency'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM admin_action_idempotency',
  'SELECT ''admin_action_idempotency'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- Outbox inventory is aggregate-only: never select chat IDs, payload text, file IDs,
-- or callback data. Payload byte counts support a retention decision without disclosure.
SET @preflight_outbox_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='telegram_notification_outbox'
);
SET @preflight_sql := IF(
  @preflight_outbox_table_exists,
  'SELECT status, COUNT(*) AS exact_rows, COALESCE(SUM(OCTET_LENGTH(payload)),0) AS payload_bytes, ''PRESENT'' AS check_status FROM telegram_notification_outbox GROUP BY status ORDER BY status',
  'SELECT ''PENDING_OR_MISSING_TABLE'' AS check_status, NULL AS status, NULL AS exact_rows, NULL AS payload_bytes'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

SET @preflight_outbox_error_column_exists := (
  SELECT COUNT(*)=1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='telegram_notification_outbox' AND COLUMN_NAME='last_error'
);
SET @preflight_sql := IF(
  @preflight_outbox_error_column_exists,
  'SELECT ''telegram_notification_outbox_legacy_error_rows'' AS metric, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM telegram_notification_outbox WHERE last_error IS NOT NULL AND last_error NOT IN (''invalid_payload'',''telegram_http_429'',''telegram_http_408_timeout'',''telegram_http_4xx'',''telegram_http_5xx'',''network_or_unknown'',''manually_requeued'',''legacy_error_redacted'',''Delivery outcome unknown after worker lease expired'')',
  'SELECT ''telegram_notification_outbox_legacy_error_rows'' AS metric, NULL AS exact_rows, ''PENDING_OR_MISSING_COLUMN'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- Record the participant-table row count before migration 20261208_001 removes
-- the two obsolete consent columns. No consent values are selected or displayed.
SET @preflight_participants_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='participants'
);
SET @preflight_sql := IF(
  @preflight_participants_table_exists,
  'SELECT COUNT(*) AS participant_rows_before_consent_schema_removal FROM participants',
  'SELECT ''PENDING_OR_MISSING_TABLE'' AS check_status, NULL AS participant_rows_before_consent_schema_removal'
);
PREPARE preflight_privacy_stmt FROM @preflight_sql;
EXECUTE preflight_privacy_stmt;
DEALLOCATE PREPARE preflight_privacy_stmt;

-- Exact impact inventory for legacy session rows affected by replay migrations.
-- Missing tables are reported as pending prerequisite migrations, never silently treated as zero.

-- registration sessions cleared by 20261124_003.
SET @preflight_session_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='telegram_user_sessions'
);
SET @preflight_sql := IF(
  @preflight_session_table_exists,
  'SELECT ''telegram_user_sessions'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM telegram_user_sessions',
  'SELECT ''telegram_user_sessions'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- admin wizard sessions cleared by 20261124_004.
SET @preflight_session_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_wizards'
);
SET @preflight_sql := IF(
  @preflight_session_table_exists,
  'SELECT ''admin_wizards'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM admin_wizards',
  'SELECT ''admin_wizards'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- payment-card wizard sessions cleared by 20261124_004.
SET @preflight_session_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='payment_card_admin_sessions'
);
SET @preflight_sql := IF(
  @preflight_session_table_exists,
  'SELECT ''payment_card_admin_sessions'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM payment_card_admin_sessions',
  'SELECT ''payment_card_admin_sessions'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- admin-role wizard sessions cleared by 20261124_004.
SET @preflight_session_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_role_sessions'
);
SET @preflight_sql := IF(
  @preflight_session_table_exists,
  'SELECT ''admin_role_sessions'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM admin_role_sessions',
  'SELECT ''admin_role_sessions'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- support sessions cleared by 20261125_001 and 20261125_003.
SET @preflight_session_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='support_sessions'
);
SET @preflight_sql := IF(
  @preflight_session_table_exists,
  'SELECT ''support_sessions'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM support_sessions',
  'SELECT ''support_sessions'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- profile-change sessions cleared by 20261125_003.
SET @preflight_session_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='profile_change_sessions'
);
SET @preflight_sql := IF(
  @preflight_session_table_exists,
  'SELECT ''profile_change_sessions'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM profile_change_sessions',
  'SELECT ''profile_change_sessions'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;


-- New temporary participant profile-completion sessions are retained for 24 hours.
SET @preflight_session_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='participant_profile_requirement_sessions'
);
SET @preflight_sql := IF(
  @preflight_session_table_exists,
  'SELECT ''participant_profile_requirement_sessions'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM participant_profile_requirement_sessions',
  'SELECT ''participant_profile_requirement_sessions'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- Order-scoped code-issuance exception audit records.
SET @preflight_exception_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='payment_order_code_exceptions'
);
SET @preflight_sql := IF(
  @preflight_exception_table_exists,
  'SELECT ''payment_order_code_exceptions'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM payment_order_code_exceptions',
  'SELECT ''payment_order_code_exceptions'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_exception_stmt FROM @preflight_sql;
EXECUTE preflight_exception_stmt;
DEALLOCATE PREPARE preflight_exception_stmt;

-- admin_search_sessions are retained by 20261125_002 but existing rows receive a NULL cursor;
-- candidate replay guards reject these legacy in-progress searches, so users must start a new search.
SET @preflight_session_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_search_sessions'
);
SET @preflight_sql := IF(
  @preflight_session_table_exists,
  'SELECT ''admin_search_sessions'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM admin_search_sessions',
  'SELECT ''admin_search_sessions'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- payment_admin_sessions are retained by 20261125_002 but existing rows receive a NULL cursor;
-- candidate replay guards reject these legacy in-progress order searches, so users must start a new search.
SET @preflight_session_table_exists := (
  SELECT COUNT(*)=1 FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='payment_admin_sessions'
);
SET @preflight_sql := IF(
  @preflight_session_table_exists,
  'SELECT ''payment_admin_sessions'' AS table_name, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM payment_admin_sessions',
  'SELECT ''payment_admin_sessions'' AS table_name, NULL AS exact_rows, ''PENDING_OR_MISSING_TABLE'' AS check_status'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- Support-session step breakdown identifies the admin_reply subset removed by migration 20261125_001.
SET @preflight_sql := IF(
  (SELECT COUNT(*)=1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='support_sessions'),
  'SELECT step, COUNT(*) AS exact_rows, ''PRESENT'' AS check_status FROM support_sessions GROUP BY step ORDER BY step',
  'SELECT ''support_sessions'' AS table_name, ''PENDING_OR_MISSING_TABLE'' AS check_status, NULL AS step, NULL AS exact_rows'
);
PREPARE preflight_session_stmt FROM @preflight_sql;
EXECUTE preflight_session_stmt;
DEALLOCATE PREPARE preflight_session_stmt;

-- Campaign broadcast and discount tables are introduced by migrations 20261207_001 and 20261209_001.
-- Report their presence without querying tables that may not exist on a legacy baseline.
SELECT expected.table_name,
       CASE WHEN actual.TABLE_NAME IS NULL THEN 'PENDING_OR_MISSING_TABLE' ELSE 'PRESENT' END AS check_status
FROM (
  SELECT 'campaign_broadcast_targets' AS table_name
  UNION ALL SELECT 'campaign_broadcast_admin_sessions'
  UNION ALL SELECT 'campaign_discount_offers'
  UNION ALL SELECT 'campaign_discount_codes'
  UNION ALL SELECT 'campaign_discount_offer_recipients'
  UNION ALL SELECT 'campaign_discount_redemptions'
  UNION ALL SELECT 'discount_admin_sessions'
  UNION ALL SELECT 'discount_code_search_sessions'
  UNION ALL SELECT 'discount_product_groups'
  UNION ALL SELECT 'discount_offer_message_templates'
  UNION ALL SELECT 'discount_offer_message_admin_sessions'
  UNION ALL SELECT 'discount_code_notification_templates'
) expected
LEFT JOIN information_schema.TABLES actual
  ON actual.TABLE_SCHEMA=DATABASE() AND actual.TABLE_NAME=expected.table_name
ORDER BY expected.table_name;

-- Current schema capabilities required by the new application.
SELECT table_name, column_name, column_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema=DATABASE()
  AND (
    (table_name='campaign_codes' AND column_name IN ('sequence_number','random_prefix','random_suffix','format_version','status','payment_order_id'))
    OR (table_name='campaign_codes' AND column_name='payment_order_id')
    OR (table_name='campaign_draws' AND column_name IN ('winner_count','seed_ciphertext','seed_nonce','seed_tag','seed_key_id','revealed_seed','candidate_snapshot_hash','commitment_publication_reference','commitment_published_at','commitment_published_by'))
    OR (table_name='draw_candidates' AND column_name IN ('campaign_id','participant_id','code_snapshot'))
    OR (table_name='draw_winners' AND column_name IN ('campaign_id','participant_id','candidate_id','code_snapshot'))
    OR (table_name='campaign_code_counters' AND column_name='campaign_id')
    OR (table_name='admin_search_sessions' AND column_name IN ('campaign_id','step','query_text'))
    OR (table_name='payment_orders' AND column_name IN ('requested_code_count','card_poster_file_id','code_issuance_status'))
    OR (table_name='payment_orders' AND column_name='code_issuance_status')
    OR (table_name='payment_bank_cards' AND column_name='poster_file_id')
    OR (table_name='admin_wizards' AND column_name='step')
    OR (table_name='admin_wizards' AND column_name='last_update_id')
    OR (table_name='payment_card_admin_sessions' AND column_name='last_update_id')
    OR (table_name='support_sessions' AND column_name='last_update_id')
    OR (table_name='profile_change_sessions' AND column_name='last_update_id')
    OR (table_name='admin_search_sessions' AND column_name='last_update_id')
    OR (table_name='payment_admin_sessions' AND column_name='last_update_id')
    OR (table_name='admin_role_sessions' AND column_name='last_update_id')
    OR (table_name='telegram_user_sessions' AND column_name='last_update_id')
    OR (table_name='admin_action_idempotency' AND column_name IN ('idempotency_key','action_type','actor_telegram_id','entity_id','created_at'))
    OR (table_name='telegram_update_inbox' AND column_name IN ('update_id','payload','status','attempts','available_at','locked_at','lease_token','completed_at','last_error'))
    OR (table_name='campaign_broadcast_targets' AND column_name IN ('job_id','campaign_id','audience_scope','message_kind','scheduled_at'))
    OR (table_name='campaign_broadcast_admin_sessions' AND column_name IN ('telegram_user_id','step','campaign_id','audience_scope','message_kind','mode','scheduled_at','last_update_id'))
    OR (table_name='campaign_discount_offers' AND column_name IN ('campaign_id','status','target_scope','rules_json','message_template_snapshot','code_notification_template_snapshot','expires_at'))
    OR (table_name='discount_offer_message_templates' AND column_name IN ('scope_key','campaign_id','message_text','poster_file_id','updated_by'))
    OR (table_name='discount_offer_message_admin_sessions' AND column_name IN ('telegram_user_id','step','campaign_id','payload','last_update_id','updated_at'))
    OR (table_name='discount_code_notification_templates' AND column_name IN ('scope_key','campaign_id','message_text','poster_file_id','updated_by'))
    OR (table_name='campaign_discount_codes' AND column_name IN ('offer_id','participant_id','code','rules_snapshot','selected_product_group_id','status','expires_at','reserved_until'))
    OR (table_name='campaign_discount_offer_recipients' AND column_name IN ('offer_id','participant_id','chat_id','status','discount_code_id'))
    OR (table_name='campaign_discount_redemptions' AND column_name IN ('discount_code_id','customer_type','product_group_id','product_group','purchase_amount_rial','fixed_discount_rial','discount_amount_rial','final_amount_rial','status','confirmation_expires_at'))
    OR (table_name='discount_admin_sessions' AND column_name IN ('telegram_user_id','step','campaign_id','discount_code_id','payload','last_update_id'))
    OR (table_name='discount_product_groups' AND column_name IN ('id','group_key','name','status','created_by'))
    OR (table_name='participants' AND column_name IN ('date_of_birth','national_id'))
    OR (table_name='campaigns' AND column_name IN ('require_date_of_birth','require_national_id','code_generation_mode'))
    OR (table_name='campaign_entries' AND column_name='required_profile_fields')
    OR (table_name='profile_change_requests' AND column_name IN ('requested_profile','status','reviewed_by','reviewed_at'))
    OR (table_name='participant_profile_requirement_sessions' AND column_name IN ('step','last_update_id','updated_at'))
    OR (table_name='payment_order_code_exceptions' AND column_name IN ('order_id','campaign_id','admin_telegram_id','reason','created_at'))
  )
ORDER BY table_name, ordinal_position;

-- Existing foreign-key definitions relevant to the migration.
SELECT table_name, constraint_name, column_name, referenced_table_name,
       referenced_column_name, ordinal_position
FROM information_schema.key_column_usage
WHERE table_schema=DATABASE()
  AND table_name IN ('campaign_entries','campaign_codes','campaign_draws','draw_candidates','draw_winners','payment_order_code_exceptions')
  AND referenced_table_name IS NOT NULL
ORDER BY table_name, constraint_name, ordinal_position;

-- Storefront release gate: inventory all required catalog/session tables without
-- querying application tables that may not exist on a legacy database.
SELECT expected.table_name,
       CASE WHEN actual.TABLE_NAME IS NULL THEN 'PENDING_OR_MISSING_TABLE' ELSE 'PRESENT' END AS check_status
FROM (
  SELECT 'store_products' AS table_name
  UNION ALL SELECT 'store_categories'
  UNION ALL SELECT 'store_product_categories'
  UNION ALL SELECT 'store_admin_sessions'
  UNION ALL SELECT 'bot_menu_button_admin_sessions'
  UNION ALL SELECT 'broadcast_admin_sessions'
  UNION ALL SELECT 'campaign_broadcast_admin_sessions'
  UNION ALL SELECT 'discount_admin_sessions'
  UNION ALL SELECT 'discount_code_search_sessions'
  UNION ALL SELECT 'discount_offer_message_admin_sessions'
) expected
LEFT JOIN information_schema.TABLES actual
  ON actual.TABLE_SCHEMA=DATABASE() AND actual.TABLE_NAME=expected.table_name
ORDER BY expected.table_name;

-- Storefront column inventory. Missing columns are reported explicitly and are
-- never referenced directly, so this query is safe before either storefront migration.
SELECT expected.table_name, expected.column_name,
       CASE WHEN actual.COLUMN_NAME IS NULL THEN 'PENDING_OR_MISSING_COLUMN' ELSE 'PRESENT' END AS check_status,
       actual.COLUMN_TYPE AS actual_column_type,
       actual.IS_NULLABLE AS actual_nullable
FROM (
  SELECT 'store_products' AS table_name, 'category' AS column_name
  UNION ALL SELECT 'store_products','title'
  UNION ALL SELECT 'store_products','description'
  UNION ALL SELECT 'store_products','telegram_file_id'
  UNION ALL SELECT 'store_products','is_active'
  UNION ALL SELECT 'store_products','display_order'
  UNION ALL SELECT 'store_categories','parent_id'
  UNION ALL SELECT 'store_categories','title'
  UNION ALL SELECT 'store_categories','description'
  UNION ALL SELECT 'store_categories','poster_file_id'
  UNION ALL SELECT 'store_categories','poster_caption'
  UNION ALL SELECT 'store_categories','is_active'
  UNION ALL SELECT 'store_categories','display_order'
  UNION ALL SELECT 'store_categories','created_by'
  UNION ALL SELECT 'store_categories','updated_by'
  UNION ALL SELECT 'store_product_categories','product_id'
  UNION ALL SELECT 'store_product_categories','category_id'
  UNION ALL SELECT 'store_product_categories','display_order'
  UNION ALL SELECT 'store_admin_sessions','telegram_user_id'
  UNION ALL SELECT 'store_admin_sessions','step'
  UNION ALL SELECT 'store_admin_sessions','category'
  UNION ALL SELECT 'store_admin_sessions','category_id'
  UNION ALL SELECT 'store_admin_sessions','product_id'
  UNION ALL SELECT 'store_admin_sessions','payload'
  UNION ALL SELECT 'store_admin_sessions','last_update_id'
  UNION ALL SELECT 'store_admin_sessions','updated_at'
  UNION ALL SELECT 'bot_menu_button_admin_sessions','telegram_user_id'
  UNION ALL SELECT 'bot_menu_button_admin_sessions','step'
  UNION ALL SELECT 'bot_menu_button_admin_sessions','last_update_id'
  UNION ALL SELECT 'broadcast_admin_sessions','telegram_user_id'
  UNION ALL SELECT 'broadcast_admin_sessions','step'
  UNION ALL SELECT 'broadcast_admin_sessions','last_update_id'
  UNION ALL SELECT 'campaign_broadcast_admin_sessions','telegram_user_id'
  UNION ALL SELECT 'campaign_broadcast_admin_sessions','step'
  UNION ALL SELECT 'campaign_broadcast_admin_sessions','last_update_id'
  UNION ALL SELECT 'discount_admin_sessions','telegram_user_id'
  UNION ALL SELECT 'discount_admin_sessions','step'
  UNION ALL SELECT 'discount_admin_sessions','last_update_id'
  UNION ALL SELECT 'discount_code_search_sessions','telegram_user_id'
  UNION ALL SELECT 'discount_code_search_sessions','step'
  UNION ALL SELECT 'discount_code_search_sessions','last_update_id'
  UNION ALL SELECT 'discount_offer_message_admin_sessions','telegram_user_id'
  UNION ALL SELECT 'discount_offer_message_admin_sessions','step'
  UNION ALL SELECT 'discount_offer_message_admin_sessions','last_update_id'
) expected
LEFT JOIN information_schema.COLUMNS actual
  ON actual.TABLE_SCHEMA=DATABASE()
 AND actual.TABLE_NAME=expected.table_name
 AND actual.COLUMN_NAME=expected.column_name
ORDER BY expected.table_name, expected.column_name;

-- Required nullable transitions and role/session enum capabilities.
SELECT expected.capability,
       actual.COLUMN_TYPE AS actual_column_type,
       actual.IS_NULLABLE AS actual_nullable,
       CASE
         WHEN actual.COLUMN_NAME IS NULL THEN 'PENDING_OR_MISSING_COLUMN'
         WHEN expected.expected_nullable IS NOT NULL
              AND actual.IS_NULLABLE<>expected.expected_nullable THEN 'SCHEMA_MISMATCH'
         WHEN expected.required_enum_value IS NOT NULL
              AND actual.COLUMN_TYPE NOT LIKE CONCAT('%',expected.required_enum_value,'%') THEN 'SCHEMA_MISMATCH'
         ELSE 'READY'
       END AS check_status
FROM (
  SELECT 'store_products.category_nullable' AS capability, 'store_products' AS table_name, 'category' AS column_name, 'YES' AS expected_nullable, NULL AS required_enum_value
  UNION ALL SELECT 'store_admin_sessions.category_nullable','store_admin_sessions','category','YES',NULL
  UNION ALL SELECT 'store_admin_sessions.category_id_nullable','store_admin_sessions','category_id','YES',NULL
  UNION ALL SELECT 'admin_users.general_manager_role','admin_users','role',NULL,'general_manager'
  UNION ALL SELECT 'admin_users.store_manager_role','admin_users','role',NULL,'store_manager'
  UNION ALL SELECT 'admin_users.legacy_super_admin_role','admin_users','role',NULL,'super_admin'
  UNION ALL SELECT 'admin_role_sessions.general_manager_role','admin_role_sessions','role',NULL,'general_manager'
  UNION ALL SELECT 'admin_role_sessions.store_manager_role','admin_role_sessions','role',NULL,'store_manager'
  UNION ALL SELECT 'admin_role_sessions.legacy_super_admin_role','admin_role_sessions','role',NULL,'super_admin'
  UNION ALL SELECT 'store_admin_sessions.poster_steps','store_admin_sessions','step',NULL,'store_home_poster_photo'
  UNION ALL SELECT 'store_admin_sessions.installment_steps','store_admin_sessions','step',NULL,'store_installments_poster_caption'
) expected
LEFT JOIN information_schema.COLUMNS actual
  ON actual.TABLE_SCHEMA=DATABASE()
 AND actual.TABLE_NAME=expected.table_name
 AND actual.COLUMN_NAME=expected.column_name
ORDER BY expected.capability;

-- Required storefront foreign-key relationships, reported without assuming the
-- referenced tables or constraints exist on a pre-migration database.
SELECT expected.table_name, expected.constraint_name,
       CASE WHEN actual.CONSTRAINT_NAME IS NULL THEN 'PENDING_OR_MISSING_FOREIGN_KEY' ELSE 'PRESENT' END AS check_status,
       actual.COLUMN_NAME, actual.REFERENCED_TABLE_NAME, actual.REFERENCED_COLUMN_NAME
FROM (
  SELECT 'store_categories' AS table_name, 'fk_store_category_parent' AS constraint_name
  UNION ALL SELECT 'store_product_categories','fk_store_product_category_product'
  UNION ALL SELECT 'store_product_categories','fk_store_product_category_category'
  UNION ALL SELECT 'store_admin_sessions','fk_store_admin_session_product'
  UNION ALL SELECT 'store_admin_sessions','fk_store_admin_session_category'
) expected
LEFT JOIN information_schema.KEY_COLUMN_USAGE actual
  ON actual.TABLE_SCHEMA=DATABASE()
 AND actual.TABLE_NAME=expected.table_name
 AND actual.CONSTRAINT_NAME=expected.constraint_name
 AND actual.REFERENCED_TABLE_NAME IS NOT NULL
ORDER BY expected.table_name, expected.constraint_name;
