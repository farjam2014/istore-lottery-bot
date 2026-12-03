# Admin Tools and User Engagement — Implementation Plan

Base: `ux/production-base-ed490` at `4fc166b67207fae814fe582e9073970603a518ee`.

This change set is isolated from production. It must not alter production runtime, database contents, credentials, or deployment state.

## Scope

### 1. Mandatory campaign-channel membership
- Add super-admin-controlled enable/disable and channel configuration in Robot Settings.
- Keep the numeric/channel identifier used by Telegram API separate from the join URL shown to users.
- Check membership with Telegram `getChatMember` before a participant enters the free-campaign registration flow and re-check at the final server-side registration boundary before entry/code issuance.
- Treat Telegram API errors, missing bot permissions, and inaccessible channel as an operational error; never interpret them as proof that the user is not a member.
- Show join and re-check buttons when the user is not a member. Preserve existing registration/update replay protections.

### 2. Configurable user menu buttons
- Super-admin CRUD for button title, response text, enabled state, and display order.
- Use stable opaque callback identifiers, not button labels, in callback data.
- Render responses by editing the existing message where Telegram permits it, with a main-menu return action.
- Handle text and media-caption messages separately; escape/validate parse-mode content and Telegram length limits.

### 3. Admin message center
- Separate broadcast jobs and per-recipient delivery state from the ordinary notification outbox domain.
- Forward mode must use Telegram forwarding semantics and preserve source attribution.
- Broadcast/copy mode must send the content without source attribution.
- Include audience selection, preview and explicit confirmation, progress, history, failure reporting, and safe retry semantics.
- Respect Telegram send limits and blocked/deactivated recipients. Do not retry ambiguous outcomes blindly; use an explicit uncertain state where delivery cannot be proven.
- Reuse transport/rate-limit primitives only where safe; do not let bulk jobs starve operational notifications.

### 4. Campaign participant PDF
- Add an admin-only action under each campaign.
- Generate a PDF with exactly three columns: sequential campaign code, phone with the middle three digits masked, and full name.
- Sort by campaign code, paginate, repeat table headers, include campaign title and page numbering, and support Persian RTL text/font shaping.
- Enforce authorization in the handler/service, not only by hiding the button.
- Keep every existing CSV export and its schema/format/behavior unchanged. PDF is an additional independent export.

## Engineering constraints
- Add forward-only migrations; do not edit or rewrite applied migrations.
- Preserve campaign-code allocation invariants, transaction boundaries, idempotency and update replay guards.
- Add focused unit/integration coverage for authorization, membership API failure modes, duplicate updates, message editing, broadcast recipient state transitions, PDF masking/RTL/pagination, and CSV regression.
- Do not run migrations or modify production as part of this PR.
- Do not create a production database backup or reset/clean production data.
- Run relevant tests and CI on the feature branch. Full integration/backup-restore validation remains a separate release-readiness step after feature completion.
- Do not expose tokens, passwords, or environment files in logs, diffs, or PR discussion.

## Decisions confirmed
- Forwarding preserves original source attribution.
- Broadcast/copy sends without source attribution.
- Campaign participant PDF is accessible to administrators only.
- Existing CSV exports must remain as-is.


## Implementation progress (draft)
- Implemented: fail-closed mandatory channel membership checks for free registration and paid receipt approval, plus super-admin channel configuration and bot-admin-access validation.
- Implemented: persistent custom user-menu button CRUD, ordering, activation state, and same-message responses.
- Implemented: durable broadcast/forward drafts, explicit confirmation, recipient snapshots, pause/resume/cancel, status reporting, and conservative uncertain-delivery handling. Forward mode preserves attribution; copy mode does not.
- Implemented: admin-only Persian RTL participant PDF export, sequential-code-only display, middle-three phone masking, pagination, and audit logging. Existing CSV exports remain separate and unchanged.
- Latest-head CI passed on `6e4029a591ce912378f108f24e5af6dd08130b81`, including `npm ci`, `npm audit --audit-level=high`, the full `npm test` suite with isolated MySQL integration fixtures, JavaScript syntax checks, and shell syntax checks.
- Remaining before merge: real Telegram staging validation (channel membership permissions, forward/copy semantics, controlled broadcast, pause/resume/cancel, and blocked-recipient handling), plus final operational review. Keep this PR Draft until those checks pass.

The PDF generator uses the Cairo font under SIL OFL 1.1; the font license is included at `licenses/Cairo-OFL.txt`.
