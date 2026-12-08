import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../../scripts/production-host-preflight.sh',import.meta.url),'utf8');

test('production host preflight rejects role grants and alternate host identities for both DB accounts',()=>{
  assert.match(source,/mysql\.role_edges WHERE TO_USER='\$APP_USER' AND TO_HOST='127\.0\.0\.1'/);
  assert.match(source,/mysql\.role_edges WHERE TO_USER='\$MIG_USER' AND TO_HOST='127\.0\.0\.1'/);
  assert.match(source,/mysql\.user WHERE User='\$APP_USER' AND Host<>'127\.0\.0\.1'/);
  assert.match(source,/mysql\.user WHERE User='\$MIG_USER' AND Host<>'127\.0\.0\.1'/);
  assert.match(source,/mysql\.proxies_priv WHERE User='\$APP_USER'/);
  assert.match(source,/mysql\.proxies_priv WHERE User='\$MIG_USER'/);
  assert.match(source,/runtime_granted_roles=%s expected=0/);
  assert.match(source,/runtime_alternate_host_accounts=%s expected=0/);
  assert.match(source,/migration_granted_roles=%s expected=0/);
  assert.match(source,/migration_alternate_host_accounts=%s expected=0/);
});

test('self-hosted runner account must have no sudo command grants, not merely no NOPASSWD grant',()=>{
  assert.match(source,/sudo -l -U ghrunner/);
  assert.ok(source.includes(String.raw`grep -Eq '^[[:space:]]*\([^)]*\)[[:space:]]'`));
  assert.match(source,/ghrunner has sudo command grants/);
  assert.match(source,/Could not reliably inspect ghrunner sudo policy/);
  assert.doesNotMatch(source,/grep -q NOPASSWD/);
});

test('any remaining privileged helper must be root-owned and not writable or setuid/setgid by non-root users',()=>{
  assert.match(source,/stat -c '%U:%G' \/usr\/local\/sbin\/istore-admin/);
  assert.match(source,/== "root:root"/);
  assert.match(source,/find \/usr\/local\/sbin\/istore-admin -maxdepth 0 -perm \/6022/);
});


test('runner sudo inspection treats the expected no-sudo response as safe and fails closed on unknown errors',()=>{
  assert.ok(source.includes('GHrunner_SUDO_STATUS=0'));
  assert.ok(source.includes('sudo -l -U ghrunner 2>&1'));
  assert.ok(source.includes('not allowed to run sudo|may not run sudo|not in the sudoers file'));
  assert.ok(source.includes('ghrunner_sudo=none_detected'));
  assert.ok(source.includes('Could not reliably inspect ghrunner sudo policy.'));
});

test('production host preflight requires an independent participant national-ID key without printing it',()=>{
  assert.ok(source.includes('PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY'));
  assert.ok(source.includes('participant_national_id_key=valid_independent'));
  assert.ok(source.includes('Participant national-ID key must be a valid independent 32-byte hex key'));
  assert.ok(source.includes('drawKeys.includes(key)'));
});

test('production host preflight blocks explicitly enabled retention cleanup until written approval',()=>{
  assert.ok(source.includes('RETENTION_CLEANUP_ENABLED="$(read_dotenv_value "$ACTIVE" "$ACTIVE/.env" RETENTION_CLEANUP_ENABLED)"'));
  assert.ok(source.includes('""|false) info "retention_cleanup=disabled"'));
  assert.ok(source.includes('true) fail "RETENTION_CLEANUP_ENABLED=true but no written business/legal retention approval is recorded."'));
  assert.ok(source.includes('RETENTION_CLEANUP_ENABLED must be absent or exactly false'));
});

test('production host preflight requires a dedicated service identity and effective systemd sandbox controls',()=>{
  for(const value of [
    'SERVICE_USER="$(systemctl show "$SERVICE" -p User --value',
    'SERVICE_GROUP="$(systemctl show "$SERVICE" -p Group --value',
    '[[ "$SERVICE_USER" == "ustorebot" ]] || fail',
    '[[ "$SERVICE_GROUP" == "ustorebot" ]] || fail',
    '[[ "$NO_NEW_PRIVILEGES" == "yes" ]] || fail',
    '[[ "$PRIVATE_TMP" == "yes" ]] || fail',
    '[[ "$PROTECT_SYSTEM" == "strict" ]] || fail',
    '[[ -z "$READ_WRITE_PATHS" ]] && info "systemd_read_write_paths=none" || fail',
    '[[ "$PROTECT_HOME" == "yes" ]] || fail',
    'systemd service must not have any writable filesystem exceptions; use PrivateTmp for ephemeral files.',
    'systemd ExecStart must target the active release entry point.',
    'Live process working directory differs from the active release path.',
    'Live process is not running as ustorebot.',
    'ustorebot:ustorebot:600'
  ]) assert.ok(source.includes(value), 'missing host hardening assertion: '+value);
});


test('backup preflight verifies effective systemd properties and the active unit credential directive',()=>{
  for(const value of [
    'BACKUP_TIMER=ustore-production-backup.timer',
    'BACKUP_SERVICE=ustore-production-backup.service',
    'systemctl is-active "$BACKUP_TIMER"',
    'systemctl is-enabled "$BACKUP_TIMER"',
    'systemctl show "$BACKUP_SERVICE" -p Result --value',
    'systemctl show "$BACKUP_SERVICE" -p ExecMainStatus --value',
    'systemctl show "$BACKUP_SERVICE" -p FragmentPath --value',
    'systemctl show "$BACKUP_SERVICE" -p DropInPaths --value',
    'systemctl show "$BACKUP_SERVICE" -p ProtectSystem --value',
    'systemctl show "$BACKUP_SERVICE" -p ProtectHome --value',
    'systemctl show "$BACKUP_SERVICE" -p NoNewPrivileges --value',
    'systemctl show "$BACKUP_SERVICE" -p PrivateTmp --value',
    'systemctl show "$BACKUP_SERVICE" -p ReadWritePaths --value',
    `journalctl -u "$BACKUP_SERVICE" --since '26 hours ago'`,
    "grep -E '^BACKUP SUCCESS: '",
    'BACKUP SUCCESS: ',
    'BACKUP_UNIT_CREDENTIAL_DIRECTIVE',
    'in_service && /^[[:space:]]*#/ { next }',
    'DropInPaths',
    'ProtectSystem=strict',
    'ProtectHome=yes',
    'NoNewPrivileges=yes',
    'PrivateTmp=yes',
    '[[ "$BACKUP_READ_WRITE_PATHS" == /opt/ustore-backups ]] ',
    'LoadCredentialEncrypted=backup-passphrase:/etc/credstore.encrypted/ustore-backup-passphrase.cred'
  ]) assert.ok(source.includes(value), 'missing effective systemd backup gate: '+value);
});

test('backup artifact scan accepts directly encrypted SQL dumps as well as compressed encrypted dumps',()=>{
  for(const extension of ["*.sql.gpg","*.sql.age","*.sql.enc","*.sql.gz.gpg","*.sql.gz.age","*.sql.gz.enc"]) assert.ok(source.includes("-iname '"+extension+"'"));
});
test('backup artifact must be fresh relative to the journal-confirmed successful encrypted backup run',()=>{
  assert.ok(source.includes('LATEST_VERIFIED_BACKUP_RUN_EPOCH=0'));
  assert.ok(source.includes('date -d "$BACKUP_SUCCESS_TIME" +%s'));
  assert.ok(source.includes('LATEST_ENCRYPTED_DB_BACKUP_EPOCH=0'));
  assert.ok(source.includes("stat -c '%Y' \"$artifact\""));
  assert.ok(source.includes('BACKUP_ARTIFACT_RUN_DELTA=$((LATEST_ENCRYPTED_DB_BACKUP_EPOCH-LATEST_VERIFIED_BACKUP_RUN_EPOCH))'));
  assert.ok(source.includes('BACKUP_ARTIFACT_RUN_DELTA" -lt -300 || "$BACKUP_ARTIFACT_RUN_DELTA" -gt 300'));
  assert.ok(source.includes('timestamp does not match the latest verified successful backup timer run within five minutes'));
});
test('backup preflight verifies protected MySQL option file and encrypted systemd credential',()=>{
  for(const value of [
    'BACKUP_CNF_DIR=/etc/ustore-telegram-bot',
    'BACKUP_CNF=$BACKUP_CNF_DIR/backup.cnf',
    'BACKUP_CREDENTIAL=/etc/credstore.encrypted/ustore-backup-passphrase.cred',
    'LoadCredentialEncrypted=backup-passphrase:',
    'root:root:700',
    'root:root:600',
    'mysql --defaults-extra-file="$BACKUP_CNF" --protocol=TCP --database="$DB"',
    'SELECT CURRENT_USER(), DATABASE()',
    "PRIVILEGE_TYPE IN ('SELECT','SHOW VIEW','TRIGGER')",
    'backup_schema_privilege_rows=%s expected=3',
    'backup_global_privileges=%s expected=0',
    'backup_other_schema_grants=%s expected=0',
    'backup_granted_roles=%s expected=0',
    'backup_alternate_host_accounts=%s expected=0',
    'backup_proxy_grants=%s expected=0',
    'backup_column_grants=%s expected=0',
    'backup_routine_object_grants=%s expected=0',
    'backup_grant_option_rows=%s expected=0'
  ]) assert.ok(source.includes(value), 'missing protected backup identity gate: '+value);
  assert.ok(source.includes('BACKUP_USER" != "$APP_USER"'));
  assert.ok(source.includes('BACKUP_USER" != "$MIG_USER"'));
  assert.ok(source.includes('BACKUP_DB" == "$DB"'));
  assert.ok(source.includes('Backup account is not proven least-privilege'));
});
test('database preflight authenticates runtime and migration credentials without putting passwords in argv or output',()=>{
  assert.ok(source.includes('verify_mysql_identity(){'));
  assert.ok(source.includes("const mysql=require('mysql2/promise');"));
  assert.ok(source.includes("connection=await mysql.createConnection({host,port,user,password,database,connectTimeout:5000});"));
  assert.ok(source.includes("SELECT CURRENT_USER() AS account, DATABASE() AS schema_name"));
  assert.ok(source.includes("identity.account!==user+'@'+host"));
  assert.ok(source.includes("label+'_authentication=verified\\n'"));
  assert.ok(source.includes("label+'_authentication=verified\\n'"));
  assert.ok(source.includes('verify_mysql_identity "$ACTIVE" "$ACTIVE/.env" "$ACTIVE/.env" MYSQL_USER MYSQL_PASSWORD MYSQL_DATABASE runtime'));
  assert.ok(source.includes('verify_mysql_identity "$ACTIVE" "$ACTIVE/.env" "$MIGRATION_ENV" MYSQL_MIGRATION_USER MYSQL_MIGRATION_PASSWORD MIGRATION_TARGET_DATABASE migration'));
  assert.ok(source.includes('unset APP_PASS'));
  assert.ok(source.indexOf('"$MIG_PASS" != "$APP_PASS"') < source.indexOf('unset APP_PASS'),'runtime password comparison must happen before clearing the runtime password');
  assert.doesNotMatch(source,/MYSQL_PASSWORD=[^\\s]+/);
  assert.doesNotMatch(source,/MYSQL_MIGRATION_PASSWORD=[^\\s]+/);
});


test('database privilege preflight rejects object-level column, routine and event grants for both identities',()=>{
  for(const table of ['COLUMN_PRIVILEGES']){
    assert.ok(source.includes('information_schema.'+table));
  }
  for(const field of ['R11','R12','M10','M11']) assert.ok(source.includes(field+'="$(mysql_q'));
  assert.ok(source.includes('runtime_column_grants=%s expected=0'));
  assert.ok(source.includes('runtime_routine_object_grants=%s expected=0'));
  assert.ok(source.includes('migration_column_grants=%s expected=0'));
  assert.ok(source.includes('migration_routine_object_grants=%s expected=0'));
  assert.ok(source.includes("mysql.procs_priv WHERE User='$APP_USER' AND Host='127.0.0.1'"));
  assert.ok(source.includes("mysql.procs_priv WHERE User='$MIG_USER' AND Host='127.0.0.1'"));
  assert.doesNotMatch(source,/ROUTINE_PRIVILEGES|EVENT_PRIVILEGES/);
});


test('backup artifact scan includes historical root-level SQL dumps and unencrypted full-backup archives',()=>{
  assert.ok(source.includes('BACKUP_SCAN_DIRS=(/root /var/backups /opt/ustore-backups /opt/ustore-release-backup-*)'));
  assert.ok(source.includes("-iname '*.sql'"));
  assert.ok(source.includes("-iname '*.sql.gz'"));
  assert.ok(source.includes("-iname '*.sql.zst'"));
  assert.ok(source.includes("-iname '*.dump.gz'"));
  assert.ok(source.includes("-path '*/ustore-*backup*/*'"));
  assert.ok(source.includes("-path '*/var/backups/*'"));
  assert.ok(source.includes("-path '*/ustore-backups/*'"));
  assert.ok(source.includes("-iname '*before-reset*.sql'"));
  assert.ok(source.includes("-iname '*backup*.tar.gz'"));
  assert.ok(source.includes("-iname '*backup*.tar.gz.gpg'"));
  assert.ok(source.includes('Unencrypted database or full-backup archives were detected'));
});


test('backup service verifies encryption in its root-owned script rather than assuming ExecStart exposes commands',()=>{
  for(const value of [
    'BACKUP_SCRIPT=/usr/local/sbin/ustore-production-backup.sh',
    'BACKUP_SERVICE_EXEC',
    'mysqldump',
    '--triggers',
    '--cipher-algo AES256',
    '--decrypt',
    'gzip -t',
    'BACKUP SUCCESS',
    'CREDENTIALS_DIRECTORY',
    'Backup script must be root:root mode 700',
    'backup service does not execute the reviewed root-owned backup script'
  ]) assert.ok(source.includes(value), 'missing backup script integrity check: '+value);
  assert.ok(source.includes('encryption'));
});

test('production host preflight detects manually launched GitHub runner processes and searches common runner install roots',()=>{
  assert.ok(source.includes('for command in systemctl stat node mysql ss free df awk grep find wc sort date hostname readlink id sudo crontab curl pgrep tr sed journalctl; do'));
  assert.ok(source.includes("pgrep -f '[R]unner.Listener'"));
  assert.ok(source.includes("pgrep -f '[R]unner.Worker'"));
  assert.ok(source.includes('runner_process_ids='));
  assert.ok(source.includes('runner_processes=none_detected'));
  assert.ok(source.includes('find /home /opt /root /srv /var/lib /usr/local -maxdepth 6 -type f'));
});

test('root-only plaintext draw-key backups are non-blocking only when live draw and encrypted-seed counts are both zero',()=>{
  assert.ok(source.includes('SELECT (SELECT COUNT(*) FROM'));
  assert.ok(source.includes('campaign_draws), (SELECT COALESCE(SUM(seed_ciphertext IS NOT NULL AND seed_ciphertext<>'));
  assert.ok(source.includes('draw_candidates'));
  assert.ok(source.includes('draw_winners'));
  assert.ok(source.includes('plaintext_draw_key_backups=retained_root_only_no_draw_records; cleanup_deferred'));
  assert.ok(source.includes('root:root:600'));
  assert.ok(source.includes('Plaintext draw-key backups remain while draw records exist or their usage could not be verified.'));
});

test('production host preflight reports temporary trigger-creator trust without blocking the read-only inventory',()=>{
  assert.ok(source.includes("BINLOG_ENABLED=\"$(mysql_q 'SELECT @@GLOBAL.log_bin'"));
  assert.ok(source.includes("BINLOG_TRUSTED_CREATORS=\"$(mysql_q 'SELECT @@GLOBAL.log_bin_trust_function_creators'"));
  assert.ok(source.includes('mysql_trigger_creator_trust=OFF; the approved migration runbook must enable it temporarily'));
  assert.ok(source.includes('Could not reliably inspect MySQL trigger-creator trust setting.'));
  assert.doesNotMatch(source,/fail "MySQL binary logging is enabled but log_bin_trust_function_creators is OFF/);
});


test('backup preflight rejects a successful but stale database backup run',()=>{
  assert.ok(source.includes('MAX_BACKUP_AGE_SECONDS=$((26*60*60))'));
  assert.ok(source.includes('BACKUP_RUN_AGE_SECONDS=$((CURRENT_EPOCH-LATEST_VERIFIED_BACKUP_RUN_EPOCH))'));
  assert.ok(source.includes('BACKUP_RUN_AGE_SECONDS" -gt "$MAX_BACKUP_AGE_SECONDS"'));
  assert.ok(source.includes('Latest successful encrypted database backup is older than the 26-hour recovery-point limit.'));
});


test('production host preflight rejects schema-level GRANT OPTION for runtime and migration identities',()=>{
  assert.ok(source.includes("AND IS_GRANTABLE='YES'"));
  assert.ok(source.includes('runtime_grant_option_rows=%s expected=0'));
  assert.ok(source.includes('migration_grant_option_rows=%s expected=0'));
  assert.ok(source.includes('"$R13" != 0'));
  assert.ok(source.includes('"$M12" != 0'));
});


test('production host preflight prints backup age and artifact delta as separate output lines',()=>{
  assert.ok(source.includes(String.raw`latest_verified_backup_age_seconds=%s maximum=%s\n`));
  assert.ok(source.includes(String.raw`encrypted_backup_artifact_run_delta_seconds=%s allowed_range=-300..300\n`));
});


test('UFW is informational in the pre-release host audit and explicitly deferred until post-release',()=>{
  assert.ok(source.includes('ufw=inactive; activation_deferred_until_post_release'));
  assert.ok(source.includes('ufw=not_installed; activation_deferred_until_post_release'));
  assert.ok(source.includes('UFW activation is intentionally deferred until a separate post-release SSH-safe maintenance window.'));
  assert.doesNotMatch(source,/fail "UFW must be active/);
  assert.doesNotMatch(source,/UFW is not installed; a host firewall is required/);
  assert.equal((source.match(/section "RESULT"/g)||[]).length,1);
});
