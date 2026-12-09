# Privacy, Personal Data, and Retention

## Release status

**Release blocker:** this document is an engineering inventory and recorded business-owner retention decision, not legal advice or a substitute for a reviewed public privacy notice. The business owner must approve the purposes, retention exceptions, and contact channel, and qualified local counsel must validate the indefinite core-record policy and applicable rights/obligations before live participant data is collected.


## Business-owner retention decision — 2026-11-29

The business owner has instructed that participant profiles, campaigns (including closed campaigns), entries, issued raffle codes (including used and expired codes), draw evidence, payment and receipt records, support history, discount offers/codes/redemptions, and audit records be retained permanently. Campaign closure and code expiry change state only; they do not delete records. Any legally required exception requires documented authorization and legal review.

This decision does not extend retention to short-lived operational state. Existing TTL behavior for temporary registration/admin/payment/support sessions, admin search sessions, processed-update cursors, rate-limit buckets, and Telegram inbox rows remains unchanged. In particular, inbox payload TTLs remain: completed rows older than 3 days, pending/failed rows older than 30 days, and stale processing rows older than 30 days. The separate retention cleanup worker remains disabled by default unless explicitly enabled. Do not change these operational TTLs as part of the indefinite core-record policy.

The Outbox remains an operational delivery queue with its current behavior: payloads are retained after delivery/failure/uncertain status because no automatic Outbox payload purge exists. This is an implementation fact, not a determination that every notification payload is a permanent business record. Review its contents and access as personal/financial data.

This is the recorded business-owner preference, not legal approval. Qualified local counsel must validate the indefinite retention of each applicable record category, the public notice and lawful basis, any statutory financial-record requirements, data-subject rights and exceptions, and disclosures to processors/hosting providers before live collection. Do not describe indefinite retention as legally compliant until that review is complete.

## Data inventory

The application may process:
- Telegram identifiers, usernames, display names, and message/update metadata.
- Raw Telegram Update JSON stored in `telegram_update_inbox` for durable update processing and replay; depending on update type this can include message text, callback data, contact name and phone number, photo file identifiers/captions, and other message metadata. Persisted payloads are stored in a MySQL JSON column and are not application-level encrypted by this code.
- Participant full name, phone number, self-declared Instagram handle, date of birth, and Iranian national ID. Date of birth and national ID are stored in dedicated `participants` columns; national ID is stored as plain text per the product decision.
- Campaign participation, entry status, generated codes, and draw eligibility evidence.
- Payment order references, amounts, bank-card snapshots, Telegram receipt file identifiers, receipt notes, and review decisions.
- Support ticket subjects, messages, assignments, status, and timestamps.
- Admin identifiers, role changes, security/audit events, and export activity.
- Admin action idempotency records in `admin_action_idempotency`, including the acting Telegram ID, action type, entity reference, and creation timestamp, used to prevent duplicate administrative actions.
- Admin participant-search terms in `admin_search_sessions.query_text`; these may contain a name, phone number, Telegram ID, or Instagram handle and must be treated as personal data.
- In-progress payment-card administration sessions in `payment_card_admin_sessions.payload` and payment-settings wizard state; these may temporarily contain bank name, card number, cardholder name, and payment instructions.
- Operational metadata such as update IDs, correlation IDs, retry state, and delivery errors.
- In-progress registration session payloads, which can temporarily contain a name, verified phone number, and self-declared Instagram handle before a participant profile is created.

Telegram user IDs, phone numbers, Instagram handles, receipt references, and support content must be treated as personal or potentially identifying data. Access must be limited by role and business purpose.

The forward migration `20261208_001_remove_privacy_consent.sql` removes the obsolete `privacy_consent_version` and `privacy_consent_at` participant columns and their index. The historical migration `20261124_002_privacy_consent.sql` remains unchanged in migration history; the forward migration changes only these schema objects and does not delete participant rows.

## Purpose limitation

Use the data only to:
1. register and administer campaign participation;
2. verify eligibility and prevent duplicate or fraudulent registrations;
3. reconcile payments and review receipts;
4. issue and verify campaign codes and draw evidence;
5. provide customer support;
6. secure, troubleshoot, and audit the service.

Do not describe Instagram follow status or Instagram account ownership as verified unless a separate, documented verification integration actually performs that check.

## Retention controls currently present in code

**Important implementation limit:** the optional retention cleanup worker is disabled by default (`RETENTION_CLEANUP_ENABLED=false`). This does not disable the separate `updateInboxWorker` inbox TTL cleanup described below. The optional worker does not delete raw `telegram_update_inbox` payloads; it only redacts legacy error labels and handles other operational tables when explicitly enabled.

| Data | Existing behavior |
|---|---|
| telegram_update_inbox raw payload | Stores the full Telegram Update JSON needed for durable replay regardless of registration state. Depending on update type, payloads may contain Telegram identifiers, names, usernames, message text, contacts, callback data, and receipt file identifiers. Inbox payload retention is handled separately from the optional retention cleanup worker. `updateInboxWorker` deletes `completed` rows older than 3 days, `pending`/`failed` rows older than 30 days, and `processing` rows whose lease and creation time are both older than 30 days. `updateGuard` also deletes completed rows older than 3 days during its periodic cleanup (every 500 updates). The optional retention cleanup worker does not delete inbox payloads; it only redacts legacy non-allowlisted `last_error` values in bounded batches and is disabled by default. These TTLs are implemented behavior, not yet business/legal approval. The payload may duplicate phone numbers, message text, names, callback data, and receipt file identifiers. New worker versions store only fixed `invalid_payload` / `payload_update_id_mismatch` and `handler_failed` labels in `last_error`; the retention worker now replaces legacy non-allowlisted inbox and Outbox `last_error` values with `legacy_error_redacted` in bounded batches, without deleting the underlying payload or evidence. |
| processed_updates | Records older than 3 days are deleted by the 15-minute retention worker. |
| telegram_rate_limits | Buckets older than 1 day are deleted by the 15-minute retention worker. |
| In-progress registration and pending receipt-upload sessions (`telegram_user_sessions`) | Session payloads may contain name, phone, Instagram handle, and payment-order reference. Sessions expire after 24 hours of inactivity and rows are physically deleted in bounded batches by the retention worker. The replay-cursor migration clears pre-cursor sessions, including pending receipt-upload prompts; submitted receipt records and payment orders are not deleted. The operational TTL still requires business/legal approval. |
| Admin participant-search terms (`admin_search_sessions.query_text`) | Search sessions expire after 24 hours and the retention worker physically deletes expired rows in bounded batches every 15 minutes. Query text can contain names, phone numbers, Telegram IDs, or Instagram handles. The 24-hour operational default still requires business/legal approval. |
| Payment-card administration sessions and payment-settings wizard state | Temporary card and payment-setting values are held in `payment_card_admin_sessions.payload` or `admin_wizards.payload`; expired rows are deleted in bounded batches every 15 minutes after 24 hours. The operational TTL and treatment of bank/card data still require business/legal approval. |
| Participant support/profile-change/profile-completion sessions | Text-session records, including `participant_profile_requirement_sessions`, expire 24 hours after they are started or explicitly restarted; invalid-message retries do not extend this window. Pre-cursor sessions are cleared during the replay migration and expired rows are physically deleted by the 15-minute retention worker. |
| Participants, campaign entries, issued codes, and draw evidence | Business-owner decision: retain indefinitely by default; no automatic TTL deletion is implemented for these core records. Any exception requires a documented, authorized process and legal review. |
| Participant date of birth and national ID | Stored in `participants.date_of_birth` and `participants.national_id`; national ID is plain text. Both fields are included in participant and campaign-code CSV exports for users with `participant.export`; export actions are audited. The raw national ID is otherwise masked in participant-facing screens and excluded from routine logs, notifications, callback data, and audit JSON. |
| Profile correction requests | While pending, `requested_profile` contains the proposed value for super-admin review; the previous value is read from the current `participants` row and is not duplicated in the request. On approval or rejection, raw requested values are replaced with field metadata only. The current national ID remains only in `participants.national_id`; resolved request rows retain request/reviewer/status/timestamp metadata, not raw old/new values. |

| Payment orders, payment events, receipts, and related financial evidence | Business-owner decision: retain indefinitely by default; no automatic TTL deletion is implemented. Applicable statutory retention and access/correction/deletion exceptions require legal validation. |
| Support messages and tickets | Business-owner decision: retain indefinitely by default; no automatic TTL deletion is implemented. Access remains role-restricted and legal validation is pending. |
| Admin audit log (`admin_audit_log`) | Business-owner decision: retain indefinitely by default. Migration `20261125_004_admin_audit_append_only.sql` installs database triggers that reject UPDATE and DELETE; there is no retention/archival worker. Any legally required exception needs an explicitly reviewed archive-and-purge design; do not bypass the triggers ad hoc. |
| Payment event history (`payment_events`) | Business-owner decision: retain indefinitely by default. No cleanup or archival path is implemented. |
| Admin role history (`admin_role_events`) | Business-owner decision: retain indefinitely by default. No cleanup or archival path is implemented. |
| Admin action idempotency records (`admin_action_idempotency`) | Business-owner decision: retain indefinitely by default to preserve replay protection and the administrative record. No cleanup path is implemented. |
| Outbox payloads and delivery errors (`telegram_notification_outbox`) | The worker stores the full Telegram payload (text, photo file reference, caption, and options) for pending, sending, sent, failed, and uncertain rows. No automatic Outbox payload purge is implemented. New worker versions store only fixed error classifications (`invalid_payload`, `telegram_http_429`, `telegram_http_408_timeout`, `telegram_http_4xx`, `telegram_http_5xx`, `network_or_unknown`) in `last_error`; the retention worker replaces older non-allowlisted values with `legacy_error_redacted` in bounded batches while preserving the Outbox payload. Manual retry is super-admin-only, per-notification, state-checked, and audited. Retrying an `uncertain` row can deliver a duplicate message because Telegram send methods do not provide an end-to-end idempotency key. No automatic Outbox payload purge is implemented. Outbox rows can contain personal/financial information, but are delivery-queue records rather than canonical business evidence; their access and retention need a separate documented review before launch. |

The correction-request cleanup migration affects the live application database only. It does not rewrite pre-existing database backups, filesystem snapshots, binary logs, CSV exports, or other copies created before the migration; those copies remain subject to their separate retention and authorized-purge procedures.

The short operational retention windows above are not a substitute for a complete personal-data retention policy.

Outbox producers currently include:

- New payment-receipt alerts to finance/admin recipients: the chat ID, Telegram receipt photo file ID, receipt/order IDs, payment reference, campaign title, amount, requested code count, participant full name and phone, participant-supplied receipt note, and inline approval/rejection callback data.
- Payment decision notifications to participants: order reference plus issued campaign codes on approval, or the operator-provided rejection reason on rejection.
- Support notifications: free-form administrator reply text and ticket reference; profile-change notifications use a generic status message.
- Order-expiry notifications: a generic expiry message tied to the participant's Telegram chat ID.

This inventory is based on current source producers; future producers must be reviewed before adding payload fields. In particular, payment-receipt payloads are not merely delivery metadata: they contain personal data and payment evidence references.


## Outbox delivery and duplicate-send controls

- `pending` rows are claimed transactionally with `FOR UPDATE SKIP LOCKED` and a per-attempt lease token; only the worker holding the matching token may finalize the row.
- HTTP 429 responses are automatically retried with Telegram `retry_after` (or bounded backoff) and stop after the configured maximum attempts. HTTP 408 timeouts become `uncertain`, because a timeout does not prove Telegram rejected the message. Other definite HTTP 4xx errors become `failed`.
- HTTP 408 timeouts, network errors, server errors, and expired `sending` leases become `uncertain`; they are not automatically resent because Telegram may already have accepted the message.
- Manual retry is restricted to a super-admin, one notification at a time, validates the expected prior state under a row lock, and writes an append-only admin audit event. The interface warns that retrying an `uncertain` notification may send a duplicate. This is an explicit operator override, not exactly-once delivery.
- The outbox worker does not generate campaign codes. A manual retry resends the stored payload; if that payload contains an already-issued code, the same code may be delivered again, but the retry path itself does not issue a new code.
- Outbox payloads remain stored after delivery/failure/uncertain status. No automated Outbox TTL is implemented. Treat these rows as personal/financial data; separately review whether queue payloads should be minimized or purged after delivery while preserving canonical payment/audit evidence. Do not treat queue payloads as the sole record of a payment, receipt, or support decision.

## Registration notice behavior

The Telegram registration flow does not display a mandatory privacy-notice acknowledgement step. Selecting registration proceeds directly to the name, verified-phone, and Instagram-handle steps. The public privacy notice and applicable legal review remain separate launch requirements; an in-chat acceptance callback is not a prerequisite for creating a participant profile.

## Required decisions before production launch

The business owner and qualified local counsel must approve:

- The public privacy notice, legal basis/consent language, and a privacy contact channel.
- Legal validation of the business-owner decision to retain participant profiles, campaign participation, issued codes, draw evidence, financial/payment records, support history, and important admin/security records indefinitely by default, including statutory obligations and data-subject-rights exceptions.
- Confirmation that the existing short operational TTLs remain appropriate: 24-hour temporary sessions/searches, 3-day completed inbox rows, 30-day pending/failed/stale inbox rows, 3-day processed-update cursors, and 1-day rate-limit buckets.
- Separate review of Outbox payload contents/access and export handling; do not confuse operational queue payloads with canonical business records.
- The process for access, correction, deletion, and objection requests, including exceptions where financial, fraud-prevention, or draw-integrity evidence must be retained.
- Whether data is transferred to, or processed by, hosting, Telegram, backup, monitoring, and other service providers, and the disclosures required.
- Who may approve a deletion/anonymization request and how the action is audited.

Do not delete payment, draw, or audit evidence automatically until the applicable retention and dispute requirements have been approved. Where deletion is approved, prefer a documented anonymization process that preserves only the minimum non-identifying integrity evidence required.

## Engineering safeguards required

- Keep personal data out of logs. The logger redaction list includes common Telegram, phone, Instagram, and actor identifiers plus SQL statements, SQL error messages, and bound parameters; unit tests cover nested and top-level keys.
- Treat `telegram_update_inbox.payload` and its backups as personal data. Restrict database/backup access, apply the same approved retention and deletion policy, and do not copy raw payloads into diagnostics or exports.
- Receipt uploads consume the pending upload session in the same database transaction that stores the receipt, changes the order to review, records the payment event, and queues administrator notifications. Transient database failures are allowed to escape the handler so the durable Inbox can retry; validation/state errors remain terminal. Inbox replay is at-least-once, not exactly-once, so every other high-impact handler must be protected by transaction-level state checks or a stable idempotency key before production.
- Keep participant export and payment export behind explicit permissions. Export actions must be audited.
- Support agents must not receive global participant-profile access by default.
- Do not place full receipt contents, phone numbers, or participant profiles in operational logs.
- Keep backups encrypted, access-controlled, and subject to the same retention schedule.
- Restrict access to generated CSV files and delete temporary copies after authorized delivery.
- Review privacy access logs and export events periodically.

## Launch checklist

- [ ] Legal/business owner approves this policy and the retention schedule.
- [ ] Public privacy notice is published and made available through an appropriate non-blocking information channel.
- [ ] Access/correction/deletion request workflow is documented and tested.
- [ ] The business-owner indefinite-retention policy for core records is documented and legally validated; operational TTLs remain as documented; Outbox payload access/retention and backup handling are separately reviewed.
- [ ] Log redaction tests cover nested Telegram IDs and other identifiers.
- [ ] Export permissions and export audit tests pass.
- [ ] Backup access and deletion behavior are documented.
