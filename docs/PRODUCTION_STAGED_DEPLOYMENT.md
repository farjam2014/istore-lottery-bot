# Production staged deployment runbook

This procedure is for the existing release-directory production host. **No active release path is assumed by this runbook.** The path, process working directory, and deployed commit must be discovered read-only from the live host immediately before the maintenance window. Do not copy a path from an earlier audit or assume a release-directory name is still active.

It is a **manual, approval-gated deployment plan**. It has not been executed. Use the exact reviewed and merged release commit SHA, never a floating branch.

## Safety rules

- Do not run the installer against the current host.
- Do not print, upload, or paste `.env`, Telegram bot token, MySQL password, or draw encryption keys.
- Never run two long-polling processes with the same bot token.
- No destructive database reset is currently authorized. Preserve existing participant, campaign, payment, receipt, code, draw-evidence, and historical draw-key data. A prior discussion is not standing authorization; any destructive reset requires fresh, explicit approval naming the exact database and affected record categories.
- Before migrations, stop the service and perform a read-only inventory, encrypted backup, restore verification, and migration compatibility review against the existing database. Do not drop, recreate, or empty it without fresh explicit approval.
- Keep the existing versioned migration runner and all fail-closed guards intact. Apply migrations to the existing database only after the preflight and backup/restore gates pass; do not bypass migration 006.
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

## 2. Database preservation and backup requirements

No destructive reset or backup waiver is authorized by this runbook. Preserve all existing participant, campaign, payment, receipt, code, support, audit, prepared-draw, and historical draw-key records.

Before the maintenance window, identify the exact active release, systemd unit, database name, runtime account, migration account, and backup account from protected configuration. Do not print secret values. Confirm the target database identity unambiguously, take an encrypted pre-deployment backup, restore it into an isolated schema, verify historical draw-key recovery, and run the read-only migration preflight. Reconcile all reported migration, campaign/code, prepared-draw, historical-key, replay-session, and cursorless-session findings before migration.

During the approved non-destructive maintenance window:

1. Stop the service and verify no other bot process is using the same token.
2. Re-read and validate the exact database identity and least-privilege grants from protected configuration.
3. Do not drop, recreate, empty, or bulk-delete the database. Verify the read-only preflight and encrypted backup/restore evidence.
4. Run only the versioned migration runner against the existing schema. Migration 006 must validate existing candidate/winner rows; stop if it detects incompatible data.
5. Verify post-migration schema, constraints, triggers, and business-row integrity.
6. Before accepting registrations or payments, verify automated encrypted backups and restore capability for the migrated live database. Preserve historical draw keys and configure protected key management for new draws.

Do not attempt to mark migrations applied manually, edit migration history, bypass migration guards, or discard historical data as a deployment shortcut.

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

From the staged candidate release (or a clean checkout of the exact Candidate commit), run `sudo bash scripts/production-host-preflight.sh` and retain its output in the private deployment audit. The script resolves `dotenv` from the active release, so the audit checkout does not need dependency installation. It reports service identity/path, confirms that `RETENTION_CLEANUP_ENABLED` is absent or `false` until written business/legal approval is recorded, runtime and migration database-grant summaries (including granted roles, alternate host identities, proxy grants, column-level grants, and routine-object grants), plus TCP authentication checks using the protected runtime and migration credentials without printing or passing passwords in command-line arguments, self-hosted runner service/unit-file/registration-metadata and no-sudo/helper ownership state, an active, enabled daily database-backup timer with a successful run no older than 26 hours, directly verifiable dump and encryption commands, and a matching encrypted backup artifact whose timestamp is within five minutes of that run (cron references are informational only), draw-key backup metadata, encrypted database-backup artifacts, and network/firewall metadata. It does not print environment values or secret material and does not change host state. A non-zero exit is a release blocker; remediate the reported host controls and re-run it. Separately verify in GitHub repository Settings → Actions → Runners that no self-hosted runner remains registered; host-side inspection cannot prove the remote registration list is empty.

Then run `scripts/production-migration-preflight.sql` from the staged release against the exact production database using a read-only account. Retain the output.

- No destructive database reset is currently authorized. Preserve existing participant, campaign, payment, receipt, code, draw-evidence, and historical draw-key data. A prior discussion is not standing authorization; any destructive reset requires fresh, explicit approval naming the exact database and affected record categories.

The SQL preflight reports aggregate row counts for replay-cleanup tables, inbox records, admin idempotency records, and the participants table before the obsolete consent columns are removed; it does not select raw inbox payloads, consent values, or participant identifiers. Treat unexpected counts and schema mismatches as release blockers until reconciled. The post-migration integrity check verifies that both obsolete consent columns and their index are absent. The release gate includes exact host/database identity, least-privilege grants, encrypted backup and restore evidence, and compatibility of the versioned migrations with existing data.

If the host, database identity, account scope, or migration credential target cannot be verified unambiguously, stop before any destructive command.

**Migration execution boundary:** Never execute any file under `src/database/migrations/` directly with the MySQL client, Workbench, or an ad-hoc SQL session. Those files are ordered inputs to `src/database/migrate.js`; direct execution bypasses the runner's migration-history, checksum, and data precondition guards. No reset is approved. Migration 006 must pass its legacy draw safety checks against the existing candidate/winner tables; stop if it detects incompatible data. If it does not, stop and inspect the target; never bypass the guard, hand-edit the migration, or run its backfill manually.

## 5. Approved maintenance window

Preserve all existing participant profiles, campaigns, payments, receipts, codes, support history, audit rows, prepared draws, and historical draw keys. Apply only reviewed, compatible migrations; do not clear operational or business data as a deployment shortcut.

Proceed only inside the approved maintenance window, after the exact target identity, backup/restore evidence, and non-destructive migration plan are recorded:

1. Announce maintenance and prevent new registration/payment writes.
2. Stop the active service and confirm it is stopped. Do not start the staged release yet.
3. **Re-run the read-only host and target-identity checks after the service is stopped.** Confirm the exact database name and account identities again. Legacy business-row and session counts are release evidence; reconcile unexpected or incompatible rows before proceeding. Stop if the service is not stopped, the target identity changed, or any unrelated schema could be affected.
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

Complete acceptance and verify pre-deployment and post-migration backups can be restored into an isolated schema. Preserve every historical draw-encryption key required by prepared draws, and configure protected key management for new draws. Production launch is blocked until every P0/P1 finding is closed and the evidence is recorded.

## 8. Rollback

- Before migrations: restore the previous unit path and start the old release.
- After migrations but before traffic: do not assume old code is compatible. Prefer a forward fix. Do not assume the existing database may be discarded or restored over. If a migration fails, stop and follow the documented recovery/rollback procedure using verified backups and matching keys; obtain fresh approval before any destructive recovery.
- After the new version accepts writes: never restore the discarded pre-release database. Preserve all post-launch writes and prefer a forward fix. A restore may use only a verified backup of the new live database plus the matching protected active draw-key material. Code rollback requires a compatibility review of the migrated schema and code-issued sequence counters.

This runbook does not authorize deployment, migration, service restart, or production writes.




### Backup and restore database identities

The scheduled database dump must use a dedicated account, distinct from runtime and migration identities, with only schema-scoped `SELECT`, `SHOW VIEW`, and `TRIGGER` on the application database. Store `MYSQL_BACKUP_USER`, `MYSQL_BACKUP_PASSWORD`, and `BACKUP_TARGET_DATABASE` in `/etc/ustore-telegram-bot/ustore-telegram-bot-backup.env`; the parent directory must be `root:root` mode `700`, and the file must be `root:root` mode `600`, with neither path a symlink. The backup service must load that exact file as a systemd `EnvironmentFile`, and the password must never appear in command-line arguments. Do not use the MySQL root account for scheduled dumps.

A restore uses a separate, temporary identity with full privileges only on the isolated, empty restore schema. MySQL 8.0 requires `SET_USER_ID` (or deprecated `SUPER`) to recreate stored objects that carry a different `DEFINER`; grant only `SET_USER_ID` globally to the temporary restore identity for the restore window, never to runtime, backup, or migration users. Verify restored audit triggers execute correctly, preserve their intended definer account, and have only the minimum required DML on the restored schema. Revoke `SET_USER_ID` and drop the temporary restore identity immediately after the rehearsal. Never grant `SUPER` for this purpose.

## Post-release firewall hardening

UFW installation and activation are intentionally deferred until after the initial release to avoid an SSH lockout during cutover; this is not a pre-release host-preflight gate. In a separate approved post-release maintenance window, inspect the provider firewall and all listening services, identify the effective SSH port and any intentionally public nginx listeners, add the required allow rules before enabling UFW, and verify access from a second SSH session. Only then apply the intended default-deny inbound policy. Do not assume an SSH-only policy is correct until every required public listener has been reviewed. Keep the existing SSH session open until the second session is confirmed. Provider-level firewall status remains a separate check.

## Retention cleanup approval gate

The application retention worker is **disabled by default**. Do not set `RETENTION_CLEANUP_ENABLED=true` until the business owner and legal counsel have approved the purpose, lawful basis, retention periods, deletion/redaction scope, and handling of Telegram update, inbox, outbox, session, and audit records in writing. Keep the variable absent or set to `false` before that approval. Enabling it starts cleanup immediately at application startup and then every 15 minutes; it performs bounded DELETE and UPDATE batches. A successful deployment or passing CI is not retention-policy approval. Record the approval and exact approved policy before enabling the worker.
