-- Keep correction requests reviewable only while pending. Resolved requests retain metadata, never raw old/new identity values.
UPDATE profile_change_requests
SET requested_profile=JSON_OBJECT('field',JSON_UNQUOTE(JSON_EXTRACT(requested_profile,'$.field')))
WHERE status IN ('approved','rejected')
  AND JSON_CONTAINS_PATH(requested_profile,'one','$.value');

-- The current value lives only in participants; previous_profile was a duplicate raw-value store.
ALTER TABLE profile_change_requests
  DROP COLUMN previous_profile;
