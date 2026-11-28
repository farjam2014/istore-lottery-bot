# Production staged deployment runbook

This procedure is for the existing release-directory production host. **No active release path is assumed by this runbook.** The path, process working directory, and deployed commit must be discovered read-only from the live host immediately before the maintenance window. Do not copy a path from an earlier audit or assume a release-directory name is still active.

It is a **manual, approval-gated deployment plan**. It has not been executed. Use the exact reviewed and merged release commit SHA, never a floating branch.

## Safety rules

- Do not run the installer against the current host.
- Do not print, upload, or paste `.env`, Telegram bot token, MySQL password, or draw encryption keys.
- Never run two long-polling processes with the same bot token.
- The business owner has explicitly authorized permanent loss of all existing application database contents, including participants, campaigns, payments, receipts, issued codes, draw evidence, and historical draw keys. Do not spend release time restoring or preserving this legacy data.
- Before migrations, stop the service and recreate only the exact verified application database as an empty schema; never use a wildcard, guessed database name, or an unverified host. Recreate/review the least-privilege runtime, migration, and backup grants before proceeding.
- Keep the existing versioned migration runner and all fail-closed guards intact. A clean empty database is the approved path through migration 006; do not bypass its checks.
- If a migration fails, stop and inspect; do not blindly rerun or manually drop objects.
- Keep the old release directory intact until acceptance is complete.
- A code rollback after migrations is not automatically safe. Verify schema compatibility first.

## 1. Record the current target (read-only)

```bash
sudo systemctl show ustore-telegram-bot.service \
  -p ActiveState -p SubState -p User -p ExecStart -p WorkingDirectory

ACTIVE="$(sudo systemctl show ustore-telegram-bot.service -p WorkingDirectory --value)"
printf 'Active release path: %s\n' "$ACTIVE"
sudo test -f "$ACTIVE/.env"
sudo stat -c '%U %a %n' "$ACTIVE/.env"
```

Record the active path, unit file, service state, and exact database migration history. Do not display environment values.

## 2. Approved clean-database reset and future backup readiness

**Explicit business-owner authorization:** all existing application data may be permanently discarded. This includes participant profiles, campaigns, entries, issued codes, payment/order/receipt history, support history, admin/audit records, prepared draws, encrypted draw seeds, and historical draw-key material. No historical restore or draw-key recovery rehearsal is required for this release.

This authorization applies only to the existing application database and its application data. It does not authorize deleting other databases, MySQL system schemas, host files, the active code release, or unrelated services.

Before the maintenance window, identify and record (without printing secrets) the exact active release, systemd unit, database name, runtime account, migration account, and backup account from the protected configuration. Confirm that the database name matches the expected production application database and that all account identities are scoped to that exact schema. If any identity is ambiguous, stop.

During the approved maintenance window:

1. Stop `ustore-telegram-bot.service` and verify it is inactive. Confirm no other process is connected as the bot runtime account.
2. Re-read `MYSQL_DATABASE` from the active release's protected `.env`; validate it against `^[A-Za-z0-9_]{1,64}$` and compare it with the recorded expected production database name. Do not print the environment file.
3. As the MySQL administrative identity, drop and recreate **only that exact application database** with `utf8mb4` and `utf8mb4_unicode_ci`. This is intentionally destructive and is authorized by the business owner. Never interpolate an unchecked identifier and never use `DROP DATABASE` against any other schema.
4. Reapply and verify the exact least-privilege grants on the recreated schema: runtime account receives only `SELECT, INSERT, UPDATE, DELETE`; migration account receives only the nine schema-scoped privileges required by the runner (`SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, TRIGGER`); backup account receives only `SELECT, SHOW VIEW, TRIGGER`. No application account receives global privileges or privileges on another schema. Use the protected account files and the actual account host identities discovered from the host; do not assume that grants survived database recreation.
5. Verify the new schema is empty and that the three identities authenticate successfully. Confirm the migration credential file remains root-owned mode 600 inside a root-owned mode-700 directory and is not readable by the service account.
6. Run the versioned migration runner from the exact staged release. It creates the base schema and applies the ordered migrations to the empty database. Migration 006's legacy-draw guard must remain enabled and should observe empty candidate/winner tables. If it does not, stop and inspect; do not bypass it.
7. Run the post-migration integrity SQL and verify expected schema, constraints, trigger definitions, and zero unexpected draw rows. Only after these checks should the service be configured to use the staged release.
8. Before enabling registrations or accepting payments, configure and verify automated encrypted backups for the **new live data**. The historical backup/restore is waived, but protecting newly collected participant, payment, and campaign records is not. Verify the scheduled job, successful run, encryption, access controls, and alerting.

Do not attempt to restore the discarded historical data. Do not manually edit migration files or mark migrations applied without executing them. Preserve the migration checksums and normal migration history.

## 3. Stage the exact release


Set `TARGET_SHA` to the exact merged release commit and `TARGET_RELEASE` to a new directory under `/opt/ustore-releases`. Do not reuse or overwrite the active release.

- Clone/fetch the repository at `TARGET_SHA`.
- Copy the protected runtime `.env` from the active release into the new release; it must contain only the restricted runtime `MYSQL_USER`/`MYSQL_PASSWORD`.
- Keep migration credentials outside the release and outside the service environment in `/etc/ustore-telegram-bot/ustore-telegram-bot-migration.env`, owned by `root:root`, parent directory mode `700`, file mode `600`. Never copy this file into the release or expose its values to the systemd service.
- Set owner to `ustorebot:ustorebot` and mode `600` on the runtime `.env`.
- Install locked production dependencies with `npm ci --omit=dev`.
- Run the non-production test suite and JavaScript syntax checks from the staged directory. Do not set `RUN_MYSQL_TESTS=1` against the production database.
- Record the target SHA and the staged file inventory.

## 4. Read-only production preflight

From the staged candidate release (or a clean checkout of the exact Candidate commit), run `sudo bash scripts/production-host-preflight.sh` and retain its output in the private deployment audit. The script resolves `dotenv` from the active release, so the audit checkout does not need dependency installation. It reports service identity/path, confirms that `RETENTION_CLEANUP_ENABLED` is absent or `false` until written business/legal approval is recorded, runtime and migration database-grant summaries (including granted roles, alternate host identities, proxy grants, column-level grants, and routine-object grants), plus TCP authentication checks using the protected runtime and migration credentials without printing or passing passwords in command-line arguments, self-hosted runner service/unit-file/registration-metadata and no-sudo/helper ownership state, an active, enabled daily database-backup timer with a successful run no older than 26 hours, directly verifiable dump and encryption commands, and a matching encrypted backup artifact whose timestamp is within five minutes of that run (cron references are informational only), draw-key backup metadata, encrypted database-backup artifacts, and network/firewall metadata. It also requires a valid HTTPS PRIVACY_NOTICE_URL and PRIVACY_NOTICE_VERSION in the active runtime environment and checks that the URL is reachable over HTTPS without allowing an HTTP redirect; this gate runs before any service stop. It does not print environment values or secret material and does not change host state. A non-zero exit is a release blocker; remediate the reported host controls and re-run it. Separately verify in GitHub repository Settings → Actions → Runners that no self-hosted runner remains registered; host-side inspection cannot prove the remote registration list is empty.

Then run `scripts/production-migration-preflight.sql` from the staged release against the exact production database using a read-only account. Retain the output.

Stop release preparation if it reports any of the following:

- code/entry campaign ownership mismatches;
- sequence overflow;
- existing draw candidates or winners that block migration 006;
- prepared draw rows requiring historical review. This baseline phase reports draw IDs/status/commitment only; ciphertext, nonce, tag, and keyring metadata are checked in the post-migration phase below;
- unexpected migration history or missing required schema;
- migration checksum disagreement;
- any replay-session cleanup result marked `PENDING_OR_MISSING_TABLE`;
- any non-zero cleanup or retained-but-cursorless session count unless the affected flows, customer impact, and support handling have been explicitly reviewed and approved by the business owner.

The preflight reports exact row counts for six session tables whose rows are intentionally cleared (registration, admin wizard, payment-card, admin-role, support, and profile-change), plus `admin_search_sessions` and `payment_admin_sessions`, whose legacy rows are retained but receive NULL cursors and are rejected by replay guards. It also reports a support-session step breakdown for the `admin_reply` subset. Preserve this output with the release evidence. These counts are an impact inventory, not automatic authorization to delete the rows. It additionally emits aggregate-only counts for raw Telegram inbox records and admin idempotency records, plus participant privacy-consent version/timestamp states; it never selects raw inbox payloads or participant identifiers.

Reconcile the exact target database and key inventory before any write.

**Migration execution boundary:** Never execute any file under `src/database/migrations/` directly with the MySQL client, Workbench, or an ad-hoc SQL session. Those files are ordered inputs to `src/database/migrate.js`; direct execution bypasses the runner's migration-history, checksum, and data precondition guards. This is especially important for `20261117_006_draw_relational_integrity.sql`: the runner must verify that both legacy draw tables are empty before the first migration DDL. If the preflight finds any draw candidate or winner, stop. Do not delete those rows, hand-edit the migration, or run its backfill manually; preserve the evidence and prepare a separately reviewed reconciliation plan.

## 5. Approved maintenance window

Before applying the replay-cursor migrations, announce a short maintenance window. Pre-cursor in-progress registration, pending receipt-upload, participant support/profile, and admin text-wizard sessions are intentionally cleared because they cannot be safely associated with a Telegram Update ID. Existing admin participant-search and payment-order-search sessions are not deleted, but their new replay cursors are NULL. Text-message continuations for those legacy searches are rejected as stale; existing participant-result pagination callbacks may continue to use the retained query state until the normal 24-hour cleanup. Existing participant profiles, submitted payment receipts, payment orders, and issued raffle codes are not deleted by these session-cleanup statements. Users with an interrupted receipt-upload flow may need to resend the receipt after service recovery.

Only after separate approval:

1. Announce maintenance and prevent new registration/payment writes.
2. Stop the active service and confirm it is stopped. Do not start the staged release yet.
3. **Re-run the complete read-only preflight after the service is stopped**, against the exact target database. Preserve this final output, compare migration history/schema/business row counts with the earlier preflight, and re-check all eight session-impact counts. Stop if anything changed unexpectedly, any table is reported as pending/missing, or a non-zero cleanup/cursorless-session count lacks explicit business-owner approval. This stopped-service inventory is the final data-impact baseline for the migration window.
4. Verify the root-only migration credential file and its exact target database. Run the migration command as root from the staged release. The shell must export both the runtime database identity (read from the active release `.env`) and the separately protected migration credentials to the migration process, without printing either file or enabling shell tracing. Use this exact pattern:

   ```bash
   set -Eeuo pipefail
   set +x
   MYSQL_TRUST_RESTORE_VALUE=""
   restore_mysql_trust_setting() {
     [[ -n "$MYSQL_TRUST_RESTORE_VALUE" ]] || return 0
     mysql --protocol=socket -e "SET GLOBAL log_bin_trust_function_creators=$MYSQL_TRUST_RESTORE_VALUE" || return 1
     RESTORED_TRUST="$(mysql --protocol=socket -NBe 'SELECT @@GLOBAL.log_bin_trust_function_creators' 2>/dev/null)" || return 1
     [[ "$RESTORED_TRUST" == "$MYSQL_TRUST_RESTORE_VALUE" ]] || return 1
     printf 'mysql_trigger_creator_trust_restored=%s\n' "$RESTORED_TRUST"
     MYSQL_TRUST_RESTORE_VALUE=""
   }
   cleanup_migration_environment() {
     local exit_status=$?
     trap - EXIT
     if ! restore_mysql_trust_setting; then
       echo "CRITICAL: MySQL trigger-creator trust could not be restored; keep the service stopped and restore the original value manually." >&2
       exit_status=1
     fi
     unset MYSQL_DATABASE MYSQL_MIGRATION_USER MYSQL_MIGRATION_PASSWORD MIGRATION_TARGET_DATABASE
     exit "$exit_status"
   }
   trap cleanup_migration_environment EXIT
   trap 'exit 129' HUP
   trap 'exit 130' INT
   trap 'exit 143' TERM
   ACTIVE="$(systemctl show ustore-telegram-bot.service -p WorkingDirectory --value)"
   SERVICE_USER="$(systemctl show ustore-telegram-bot.service -p User --value)"
   test -n "$ACTIVE" && test -n "$SERVICE_USER"
   test -f "$ACTIVE/.env" && test ! -L "$ACTIVE/.env"
   test "$(stat -c '%U' "$ACTIVE/.env")" = "$SERVICE_USER"
   test "$(stat -c '%a' "$ACTIVE/.env")" = 600
   MYSQL_DATABASE="$(node --input-type=module -e "import dotenv from 'dotenv'; import {readFileSync} from 'node:fs'; const parsed=dotenv.parse(readFileSync(process.argv[1])); process.stdout.write(parsed.MYSQL_DATABASE ?? '');" "$ACTIVE/.env")"
   [[ "$MYSQL_DATABASE" =~ ^[A-Za-z0-9_]{1,64}$ ]]
   export MYSQL_DATABASE
   MIGRATION_ENV_DIR="/etc/ustore-telegram-bot"
   MIGRATION_ENV="$MIGRATION_ENV_DIR/ustore-telegram-bot-migration.env"
   test -d "$MIGRATION_ENV_DIR" && test ! -L "$MIGRATION_ENV_DIR"
   test "$(stat -c '%U:%G:%a' "$MIGRATION_ENV_DIR")" = root:root:700
   test -f "$MIGRATION_ENV" && test ! -L "$MIGRATION_ENV"
   test "$(stat -c '%U:%G:%a' "$MIGRATION_ENV")" = root:root:600
   set -a
   . "$MIGRATION_ENV"
   set +a
   [[ "$MYSQL_MIGRATION_USER" =~ ^[A-Za-z0-9_]{1,32}$ ]]
   [[ "$MIGRATION_TARGET_DATABASE" =~ ^[A-Za-z0-9_]{1,64}$ ]]
   test "$MYSQL_DATABASE" = "$MIGRATION_TARGET_DATABASE"
   MIGRATION_SCHEMA_PRIVILEGES="$(mysql --protocol=socket -NBe "SELECT COUNT(DISTINCT PRIVILEGE_TYPE) FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE=CONCAT(QUOTE('$MYSQL_MIGRATION_USER'),'@',QUOTE('127.0.0.1')) AND TABLE_SCHEMA='$MYSQL_DATABASE' AND PRIVILEGE_TYPE IN ('SELECT','INSERT','UPDATE','DELETE','CREATE','ALTER','INDEX','REFERENCES','TRIGGER')")"
   MYSQL_BINLOG_ENABLED="$(mysql --protocol=socket -NBe 'SELECT @@GLOBAL.log_bin')"
   MYSQL_TRUSTED_CREATORS="$(mysql --protocol=socket -NBe 'SELECT @@GLOBAL.log_bin_trust_function_creators')"
   if [[ "$MYSQL_BINLOG_ENABLED" != 0 && "$MYSQL_BINLOG_ENABLED" != 1 ]]; then
     echo "Could not reliably inspect MySQL binary logging; stop." >&2
     exit 1
   fi
   printf 'mysql_trigger_creator_trust_original=%s\n' "$MYSQL_TRUSTED_CREATORS"
   MIGRATION_SCHEMA_PRIVILEGE_ROWS="$(mysql --protocol=socket -NBe "SELECT COUNT(*) FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE=CONCAT(QUOTE('$MYSQL_MIGRATION_USER'),'@',QUOTE('127.0.0.1')) AND TABLE_SCHEMA='$MYSQL_DATABASE'")"
   MIGRATION_GLOBAL_PRIVILEGES="$(mysql --protocol=socket -NBe "SELECT COUNT(*) FROM information_schema.USER_PRIVILEGES WHERE GRANTEE=CONCAT(QUOTE('$MYSQL_MIGRATION_USER'),'@',QUOTE('127.0.0.1')) AND PRIVILEGE_TYPE<>'USAGE'")"
   MIGRATION_OTHER_SCHEMA_PRIVILEGES="$(mysql --protocol=socket -NBe "SELECT COUNT(*) FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE=CONCAT(QUOTE('$MYSQL_MIGRATION_USER'),'@',QUOTE('127.0.0.1')) AND TABLE_SCHEMA<>'$MYSQL_DATABASE'")"
   MIGRATION_TABLE_PRIVILEGES="$(mysql --protocol=socket -NBe "SELECT COUNT(*) FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE=CONCAT(QUOTE('$MYSQL_MIGRATION_USER'),'@',QUOTE('127.0.0.1'))")"
   test "$MIGRATION_SCHEMA_PRIVILEGES" = 9
   test "$MIGRATION_SCHEMA_PRIVILEGE_ROWS" = 9
   test "$MIGRATION_GLOBAL_PRIVILEGES" = 0
   test "$MIGRATION_OTHER_SCHEMA_PRIVILEGES" = 0
   test "$MIGRATION_TABLE_PRIVILEGES" = 0
   if [[ "$MYSQL_BINLOG_ENABLED" == 1 ]]; then
     if [[ "$MYSQL_TRUSTED_CREATORS" == 0 ]]; then
       MYSQL_TRUST_RESTORE_VALUE="$MYSQL_TRUSTED_CREATORS"
       mysql --protocol=socket -e 'SET GLOBAL log_bin_trust_function_creators=1'
       MYSQL_TRUSTED_CREATORS="$(mysql --protocol=socket -NBe 'SELECT @@GLOBAL.log_bin_trust_function_creators')"
       printf 'mysql_trigger_creator_trust_temporary=%s\n' "$MYSQL_TRUSTED_CREATORS"
     fi
     test "$MYSQL_TRUSTED_CREATORS" = 1
   fi
   ALLOW_DATABASE_MIGRATIONS=1 ALLOW_PRODUCTION_MIGRATIONS=1 npm run db:migrate
   AUDIT_TRIGGER_COUNT="$(mysql --protocol=socket --database="$MYSQL_DATABASE" -NBe "SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND TRIGGER_NAME IN ('trg_admin_audit_log_no_update','trg_admin_audit_log_no_delete') AND EVENT_OBJECT_TABLE='admin_audit_log' AND ACTION_TIMING='BEFORE' AND ((TRIGGER_NAME='trg_admin_audit_log_no_update' AND EVENT_MANIPULATION='UPDATE') OR (TRIGGER_NAME='trg_admin_audit_log_no_delete' AND EVENT_MANIPULATION='DELETE')) AND UPPER(REGEXP_REPLACE(TRIM(ACTION_STATEMENT), '[[:space:]]+', ' '))=CONCAT('SIGNAL SQLSTATE ',CHAR(39),'45000',CHAR(39),' SET MESSAGE_TEXT = ',CHAR(39),'ADMIN_AUDIT_LOG IS APPEND-ONLY',CHAR(39))")"
   test "$AUDIT_TRIGGER_COUNT" = 2
   restore_mysql_trust_setting
   ```

   If the process is forcibly killed (for example, SIGKILL or power loss) before the EXIT trap runs, keep the service stopped, inspect `@@GLOBAL.log_bin_trust_function_creators`, and restore the recorded original value manually before continuing.

   Run this only as root, from the staged release, after the separately approved maintenance and backup gates. The protected file must set `MYSQL_MIGRATION_USER`, `MYSQL_MIGRATION_PASSWORD`, and `MIGRATION_TARGET_DATABASE`; the migration guard compares the latter to `MYSQL_DATABASE` loaded from the runtime `.env`. Never run the command with `set -x`.
5. If a migration fails, keep the service stopped and follow the failure/restore decision tree. Never automatically restore a backup after new writes have occurred.
6. After all migrations complete successfully, run `scripts/post-migration-integrity-check.sql` against the same target database using a dedicated SELECT-only MySQL account, not the migration account. Retain all four result sets. Stop if any prepared draw reports MISSING, MISSING_OR_INVALID, or UNSUPPORTED metadata; compare every returned key ID with the protected keyring inventory and the independent decrypt/restore rehearsal. Any counter-drift or duplicate-sequence row is also a release blocker.
7. Inspect `SHOW GRANTS` for the runtime `MYSQL_USER` from the protected runtime environment. It must have only `SELECT`, `INSERT`, `UPDATE`, and `DELETE` on the target application schema, with no global privileges, DDL privileges, or grants on other schemas. If it has broader grants, use the MySQL administrative account to revoke all grants and re-grant only those four DML privileges on the target schema; then re-run `SHOW GRANTS`. Keep the DDL-capable migration account separate and unreadable by the service user.
8. Capture migration and post-migration outputs and verify `schema_migrations` checksums and expected schema before enabling application traffic.

## 6. Point systemd at the staged release

Back up the existing unit file and create a systemd drop-in that sets the staged release's:

- `WorkingDirectory`
- `ExecStart` (clear the previous ExecStart first)
- `ProtectSystem=strict` and an empty `ReadWritePaths` list (clear any inherited writable-path exceptions; the bot must not write to its release or host filesystem)

The bot has no persistent local-file write requirement; keep the release filesystem read-only inside the service namespace. `PrivateTmp=true` remains available for ephemeral temporary files. Do not grant the service write access to the release directory. Then run `systemctl daemon-reload`, start the service, and confirm:

- `ActiveState=active`, `SubState=running`, nonzero `MainPID`;
- journal contains `Telegram bot launched with long polling`;
- no restart loop, fatal startup error, migration error, or Telegram polling conflict.

Do not start the old and new releases simultaneously.

## 7. Smoke test and acceptance

Run read-only/low-impact checks first:

- `/start` and participant menu;
- super-admin `/admin` access and system-health view;
- campaign list/details;
- outbox and Telegram inbox status/retry visibility;
- service logs and MySQL connectivity.

Do not create a real payment, issue production codes, close a campaign, prepare/complete a draw, or export personal data as a smoke test without explicit test-data and production-write approval.

Complete fresh-server acceptance and verify that a backup of the newly initialized database can be restored into an isolated schema. Protect the active draw-encryption key for new draws in the encrypted key vault; no historical pre-reset draw-key recovery is required. Production launch is blocked until every P0/P1 finding is closed and the evidence is recorded.

## 8. Rollback

- Before migrations: restore the previous unit path and start the old release.
- After migrations but before traffic: do not assume old code is compatible. Prefer a forward fix. The pre-reset database is intentionally discarded and must not be restored. If the new empty schema must be rebuilt, repeat the approved clean-reset and versioned-migration procedure.
- After the new version accepts writes: never restore the discarded pre-release database. Preserve all post-launch writes and prefer a forward fix. A restore may use only a verified backup of the new live database plus the matching protected active draw-key material. Code rollback requires a compatibility review of the migrated schema and code-issued sequence counters.

This runbook does not authorize deployment, migration, service restart, or production writes.




### Backup and restore database identities

The scheduled database dump must use a dedicated account, distinct from runtime and migration identities, with only schema-scoped `SELECT`, `SHOW VIEW`, and `TRIGGER` on the application database. Store `MYSQL_BACKUP_USER`, `MYSQL_BACKUP_PASSWORD`, and `BACKUP_TARGET_DATABASE` in `/etc/ustore-telegram-bot/ustore-telegram-bot-backup.env`; the parent directory must be `root:root` mode `700`, and the file must be `root:root` mode `600`, with neither path a symlink. The backup service must load that exact file as a systemd `EnvironmentFile`, and the password must never appear in command-line arguments. Do not use the MySQL root account for scheduled dumps.

A restore uses a separate, temporary identity with full privileges only on the isolated, empty restore schema. MySQL 8.0 requires `SET_USER_ID` (or deprecated `SUPER`) to recreate stored objects that carry a different `DEFINER`; grant only `SET_USER_ID` globally to the temporary restore identity for the restore window, never to runtime, backup, or migration users. Verify restored audit triggers execute correctly, preserve their intended definer account, and have only the minimum required DML on the restored schema. Revoke `SET_USER_ID` and drop the temporary restore identity immediately after the rehearsal. Never grant `SUPER` for this purpose.

## Post-release firewall hardening

UFW installation and activation are intentionally deferred until after the initial release to avoid an SSH lockout during cutover; this is not a pre-release host-preflight gate. In a separate approved post-release maintenance window, inspect the provider firewall and all listening services, identify the effective SSH port and any intentionally public nginx listeners, add the required allow rules before enabling UFW, and verify access from a second SSH session. Only then apply the intended default-deny inbound policy. Do not assume an SSH-only policy is correct until every required public listener has been reviewed. Keep the existing SSH session open until the second session is confirmed. Provider-level firewall status remains a separate check.

## Retention cleanup approval gate

The application retention worker is **disabled by default**. Do not set `RETENTION_CLEANUP_ENABLED=true` until the business owner and legal counsel have approved the purpose, lawful basis, retention periods, deletion/redaction scope, and handling of Telegram update, inbox, outbox, session, and audit records in writing. Keep the variable absent or set to `false` before that approval. Enabling it starts cleanup immediately at application startup and then every 15 minutes; it performs bounded DELETE and UPDATE batches. A successful deployment or passing CI is not retention-policy approval. Record the approval and exact approved policy before enabling the worker.
