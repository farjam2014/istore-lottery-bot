-- POST-MIGRATION integrity checks for the UStore release.
-- Run only after the versioned migration runner has completed and the baseline
-- production-migration-preflight.sql has reported the expected migration state.
-- Use a read-only MySQL account. This file contains SELECT statements only.

-- Prepared draw encryption metadata. Never select or print encryption key material.
SELECT id, campaign_id, status, algorithm, seed_key_id, seed_hash,
       CASE WHEN seed_key_id IS NULL OR LENGTH(TRIM(seed_key_id))=0
            THEN 'MISSING' ELSE 'PRESENT' END AS key_id_status,
       CASE WHEN seed_ciphertext IS NULL OR LENGTH(TRIM(seed_ciphertext))=0
            THEN 'MISSING' ELSE 'PRESENT' END AS ciphertext_status,
       CASE WHEN seed_nonce IS NULL OR LENGTH(seed_nonce)<>24
            THEN 'MISSING_OR_INVALID' ELSE 'PRESENT' END AS nonce_status,
       CASE WHEN seed_tag IS NULL OR LENGTH(seed_tag)<>32
            THEN 'MISSING_OR_INVALID' ELSE 'PRESENT' END AS tag_status,
       CASE WHEN algorithm IS NULL OR algorithm<>'HMAC-SHA256 candidate-commitment-rank-v2'
            THEN 'UNSUPPORTED' ELSE 'SUPPORTED' END AS algorithm_status
FROM campaign_draws
WHERE status='prepared'
ORDER BY id;

-- Key IDs are identifiers, not key material. Compare with the protected keyring inventory.
SELECT seed_key_id, COUNT(*) AS prepared_draw_count
FROM campaign_draws
WHERE status='prepared'
GROUP BY seed_key_id
ORDER BY seed_key_id;

-- Counter drift can make future code issuance fail on the unique sequence constraint.
SELECT c.id AS campaign_id,
       COALESCE(counter.last_sequence,0) AS counter_last_sequence,
       COALESCE(MAX(cc.sequence_number),0) AS max_existing_sequence,
       SUM(CASE WHEN cc.id IS NOT NULL AND cc.sequence_number IS NULL THEN 1 ELSE 0 END) AS missing_sequence_count
FROM campaigns c
LEFT JOIN campaign_code_counters counter ON counter.campaign_id=c.id
LEFT JOIN campaign_codes cc ON cc.campaign_id=c.id
GROUP BY c.id,counter.last_sequence
HAVING COALESCE(counter.last_sequence,0)<COALESCE(MAX(cc.sequence_number),0)
    OR (counter.last_sequence IS NULL AND COUNT(cc.id)>0)
    OR SUM(CASE WHEN cc.id IS NOT NULL AND cc.sequence_number IS NULL THEN 1 ELSE 0 END)>0
ORDER BY c.id;

-- Sequential-only campaigns must use the exact five-digit format and never store random fragments.
SELECT c.id AS campaign_id,cc.id AS code_id,cc.code,cc.sequence_number,cc.format_version,
       cc.random_prefix,cc.random_suffix
FROM campaigns c
JOIN campaign_codes cc ON cc.campaign_id=c.id
WHERE c.code_generation_mode='sequential'
  AND (cc.format_version<>3
       OR cc.sequence_number IS NULL
       OR cc.sequence_number NOT BETWEEN 10001 AND 99999
       OR cc.random_prefix IS NOT NULL
       OR cc.random_suffix IS NOT NULL
       OR cc.code IS NULL
       OR cc.code<>CONCAT('P',c.id,'-',cc.sequence_number))
ORDER BY c.id,cc.sequence_number;

-- A sequential-only counter must never fall below its reserved pre-first-code value.
SELECT c.id AS campaign_id,c.code_generation_mode,counter.last_sequence
FROM campaigns c
JOIN campaign_code_counters counter ON counter.campaign_id=c.id
WHERE c.code_generation_mode='sequential' AND counter.last_sequence<10000
ORDER BY c.id;

-- The admin campaign wizard must persist the new strategy-selection step.
SELECT COLUMN_TYPE
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_wizards' AND COLUMN_NAME='step'
  AND COLUMN_TYPE LIKE '%code_generation_mode%';

-- Duplicate sequence values should be impossible after migration 001.
SELECT campaign_id, sequence_number, COUNT(*) AS duplicate_count
FROM campaign_codes
WHERE sequence_number IS NOT NULL
GROUP BY campaign_id,sequence_number
HAVING COUNT(*)>1
ORDER BY campaign_id,sequence_number;


-- Migration 20261208_001 must remove both legacy participant consent columns and their index.
SELECT
  CASE WHEN SUM(CASE WHEN COLUMN_NAME IN ('privacy_consent_version','privacy_consent_at') THEN 1 ELSE 0 END)=0
       THEN 'PASS' ELSE 'FAIL' END AS legacy_consent_columns_absent,
  (SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='participants'
     AND INDEX_NAME='idx_participant_privacy_consent') AS legacy_consent_index_remaining
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='participants';

-- Resolved profile correction requests must not retain raw old/new identity values.
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='profile_change_requests'
     AND COLUMN_NAME='previous_profile') AS previous_profile_columns_remaining,
  (SELECT COUNT(*) FROM profile_change_requests
   WHERE status IN ('approved','rejected')
     AND JSON_CONTAINS_PATH(requested_profile,'one','$.value')) AS resolved_requests_with_raw_values;

-- Configurable discount groups must exist, and campaign-scoped issuance/use must remain singular.
SELECT id,group_key,status,created_at,updated_at
FROM discount_product_groups
ORDER BY id;

SELECT campaign_id,participant_id,COUNT(*) AS issued_code_count
FROM campaign_discount_codes
GROUP BY campaign_id,participant_id
HAVING COUNT(*)>1;

SELECT d.campaign_id,d.participant_id,
       SUM(r.status='confirmed') AS confirmed_use_count
FROM campaign_discount_codes d
JOIN campaign_discount_redemptions r ON r.discount_code_id=d.id
GROUP BY d.campaign_id,d.participant_id
HAVING SUM(r.status='confirmed')>1;
