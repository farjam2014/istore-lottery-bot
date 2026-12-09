# Campaign profile requirements: date of birth and national ID

## Product decision and boundaries

This feature adds two optional participant profile fields: date of birth and Iranian national ID. Both are stored in dedicated participant columns. The national ID is stored as plain text; no application-level encryption, encryption key, or reuse of the draw-seed key is introduced for this field.

The existing initial registration flow must remain unchanged. The two new fields are collected only after the user has completed the existing registration, either from **Account** or at the final participation/code-issuance step when the selected campaign requires them.

No participant-facing privacy-consent screen, acceptance checkbox, consent gate, consent version, or consent timestamp is part of this feature. This does not waive applicable privacy, security, transparency, or statutory obligations.

## Per-campaign configuration

Each campaign has two independent administrator-controlled flags:

- Require date of birth
- Require national ID

Both default to false. An administrator can enable or disable either requirement independently for each campaign.

The flags must not be shown in the public campaign list, public campaign detail, or before payment approval. A campaign's requirements are snapshotted onto each campaign entry when the participant starts joining. Later edits to campaign settings affect new entries only; they must not silently change the rules for existing entries or paid orders.

## Participant experience

### Free campaigns

Joining remains the final step. If all fields required by that campaign-entry snapshot already exist, issue the raffle codes immediately. Otherwise create/retain a pending-profile entry, do not issue any code, and ask only for the missing fields with buttons to enter them or return to the main menu.

### Paid campaigns

The existing order and receipt flow remains unchanged through receipt submission and review. When an administrator approves a receipt:

1. The payment order is marked approved and stays approved.
2. The bot checks the requirement snapshot for that exact campaign entry against the participant's current profile.
3. If all required fields exist, issue the order's codes immediately.
4. If one or more required fields are missing, do not issue codes yet. Keep the approved order in a distinct pending-profile code-issuance state and tell the participant which information is missing. Provide an inline action to enter it and a main-menu action.

A paid order blocked on profile data must never return to receipt review, become rejected, or be treated as unpaid. Its paid capacity reservation remains held while code issuance is pending.

If the participant leaves the message and later fills the missing information through Account, the bot must automatically issue codes for every now-satisfied pending order and pending free entry. The participant must not have to reopen the campaign or order.

The Account screen shows whether date of birth and national ID are present. A field that has never been supplied can be entered directly. Once set, it cannot be edited directly; a correction request must go through super-admin review. While pending, the requested value is retained for review and the old value is read from the current `participants` row; it is not copied into the request. Once approved or rejected, raw old/new values are cleared from the request, leaving only request metadata (field, status, requester/participant reference, reviewer, and timestamps). The approved current value remains only in `participants`.

### Administrator exception

The administrator may authorize code issuance for one paid order even when its required profile fields are still missing. This is an **order-and-campaign-scoped exception only**. It must not change the participant profile, the campaign settings, or any future campaign requirement. A later campaign can independently require the same fields.

The exception action records the administrator ID, order ID, campaign ID, timestamp, and optional reason in durable audit history. It issues only the codes belonging to that order.

## Data and state model

The implementation should use:

- `participants.date_of_birth` — nullable SQL DATE
- `participants.national_id` — nullable CHAR(10) or VARCHAR(10), plain text
- `campaigns.require_date_of_birth` and `campaigns.require_national_id` — independent boolean flags
- Per-entry snapshots of both requirement flags, so campaign edits do not rewrite existing entry rules
- A distinct `pending_profile` entry state for free entries waiting for required data
- An order-level code-issuance state separate from `payment_orders.status`, so payment approval remains final while code issuance is pending
- A link from each paid issued code to its payment order, so one order can be retried idempotently without issuing duplicate codes
- Order-scoped exception metadata and append-only administrator audit events
- A durable correction-request record for already-populated profile fields; raw requested values exist only while the request is pending, and resolved requests retain metadata only

Missing fields are evaluated from the entry's requirement snapshot, not from current campaign settings. Legacy entries default to no new requirements.

## Capacity, idempotency, and concurrency invariants

- A paid order approved but awaiting profile data continues to reserve its requested code quantity. It must be included in campaign and participant capacity calculations.
- A free entry awaiting profile data also reserves its intended code quantity.
- Payment approval, profile completion, and administrator exception must serialize safely using database row locks and one transaction for state transition plus code insertion.
- Repeated Telegram updates, repeated button presses, worker retries, and concurrent user/admin actions must issue no more than the exact requested number of codes for a given order.
- Code rows, order issuance state, entry eligibility, and audit records must commit atomically. A rollback must leave no partial code issuance.
- A participant becomes draw-eligible only for codes actually issued. Pending-profile entries must not enter draw candidate snapshots.
- An approved paid order must not be expired or have its reservation released merely because profile data is missing.
- If the required fields are completed before an administrator exception wins the lock, normal issuance should win and the exception action should report that issuance has already completed. If the exception wins first, the later profile-completion path must observe the terminal order state and do nothing for that order.

## Privacy and operational handling

The national ID is intentionally not encrypted, per the product owner's explicit decision. Therefore:

- Do not put national-ID values in application logs, error messages, Telegram notifications, callback data, analytics, or administrator audit JSON.
- Include `date_of_birth` and the full raw `national_id` in participant CSV and campaign-code CSV exports, as explicitly requested by the product owner. Keep the existing `participant.export` permission check and append-only export audit event on both paths.
- Outside authorized CSV exports and the super-admin correction-review screen for pending requests, use masked presentation. Do not put the value in application logs, notifications, callback data, analytics, or audit JSON.
- For profile corrections, read the previous value from `participants` during review rather than duplicating it in the request. Keep the requested value only while status is `pending`; after either approval or rejection, replace the request payload with field metadata only. The current value remains in `participants` after approval; rejection leaves it unchanged.
- Keep database credentials, backups, and access controls appropriately restricted.
- Never store a permanent exemption on the participant for an order-scoped administrator exception.

Date of birth and national ID are durable profile/business records under the project's current retention decision. Do not add them to temporary-session TTL cleanup. Legal/privacy review remains separate from the product UX decision.

## Acceptance tests

At minimum, tests must cover:

1. Both campaign flags default off and can be toggled independently.
2. Public campaign list/detail do not reveal requirement flags.
3. Existing registration steps and callbacks remain unchanged.
4. Free entry issues immediately when requirements are already met; otherwise it creates a pending-profile entry and issues no code.
5. Paid receipt approval remains approved when profile data is missing, while code issuance is pending.
6. Completing the last missing field from either the inline prompt or Account issues the paid order's codes automatically.
7. Completing profile data also resolves eligible pending free entries without revisiting the campaign.
8. Multiple required fields are requested only when missing; already-present fields are not requested again.
9. An order-only administrator exception issues codes and does not exempt the participant from another campaign.
10. A campaign setting change does not alter existing entry snapshots.
11. Concurrent profile completion, repeated updates, and administrator exception produce exactly one code set.
12. Capacity remains reserved while paid code issuance is pending.
13. Pending-profile entries are excluded from draw eligibility until codes are issued.
14. National ID values do not appear in logs, notifications, or audit details.
15. Correction requests require super-admin approval; old value is read from `participants`, new value is retained only while pending, and both raw values are cleared from the request after approval/rejection while metadata remains.
