-- Remove the obsolete participant consent metadata columns and index.
-- The historical migration remains in migration history; this forward migration removes
-- only these three schema objects and does not touch participant rows or other tables.
ALTER TABLE participants
  DROP INDEX idx_participant_privacy_consent,
  DROP COLUMN privacy_consent_version,
  DROP COLUMN privacy_consent_at;
