import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import mysql from 'mysql2/promise';

const enabled=process.env.RUN_MYSQL_TESTS==='1'&&Boolean(process.env.MYSQL_TEST_ADMIN_USER);
const splitSql=source=>source.split(/;\s*(?:\n|$)/).map(statement=>statement.trim()).filter(Boolean);
const expectedMigrationVersions=["20261114_001_payment_expiry_reference.sql","20261114_002_campaign_details.sql","20261114_003_support_tickets.sql","20261114_004_admin_roles.sql","20261114_005_payment_admin_sessions.sql","20261114_006_admin_search_and_rate_limits.sql","20261114_007_profile_change_sessions.sql","20261114_008_outbox_uncertain_delivery.sql","20261115-payment-bank-cards.sql","20261115_009_correlation_and_delivery_history.sql","20261117_001_campaign_code_sequence.sql","20261117_002_admin_campaign_code_search.sql","20261117_003_verifiable_campaign_draws.sql","20261117_004_draw_commitment_publication.sql","20261117_005_draw_seed_keyring.sql","20261117_006_draw_relational_integrity.sql","20261118_001_participant_search_state.sql","20261118_002_paid_code_quantity.sql","20261119_001_campaign_edit_wizard_step.sql","20261119_002_telegram_update_inbox.sql","20261124_001_admin_action_idempotency.sql","20261124_002_privacy_consent.sql","20261124_003_registration_session_replay.sql","20261124_004_admin_wizard_replay.sql","20261125_001_support_reply_replay.sql","20261125_002_admin_search_replay.sql","20261125_003_participant_session_replay.sql","20261125_004_admin_audit_append_only.sql","20261130_001_bot_settings.sql","20261202_001_payment_card_posters.sql","20261203_001_admin_engagement_tools.sql","20261203_002_custom_button_admin_sessions.sql","20261203_003_broadcast_admin_sessions.sql","20261204_001_custom_button_placement.sql","20261204_002_custom_button_placement_session_step.sql","20261207_001_campaign_marketing_discounts.sql","20261208_001_remove_privacy_consent.sql","20261208_002_campaign_profile_requirements.sql","20261209_001_configurable_discount_product_groups.sql","20261209_002_profile_change_request_value_retention.sql","20261210_001_discount_amounts_use_rials.sql","20261211_001_discount_code_admin_search.sql","20261211_002_discount_offer_message_templates.sql","20261213_001_campaign_code_generation_mode.sql","20261214_001_store_catalog.sql","20261214_002_dynamic_store_categories.sql","20261214_003_admin_store_roles.sql","20261214_004_restore_legacy_super_admin_enum.sql"];
const quoteIdentifier=value=>String.fromCharCode(96)+String(value).replaceAll(String.fromCharCode(96),String.fromCharCode(96)+String.fromCharCode(96))+String.fromCharCode(96);
async function clearFixtureSchema(connection,database){
  const [objects]=await connection.execute('SELECT TABLE_NAME,TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA=?',[database]);
  await connection.query('SET FOREIGN_KEY_CHECKS=0');
  try{
    for(const object of objects)await connection.query('DROP '+(object.TABLE_TYPE==='VIEW'?'VIEW':'TABLE')+' IF EXISTS '+quoteIdentifier(database)+'.'+quoteIdentifier(object.TABLE_NAME));
  }finally{await connection.query('SET FOREIGN_KEY_CHECKS=1');}
}

test('read-only production preflight executes against the legacy base schema with all release migrations pending',{skip:!enabled},async()=>{
  const host=process.env.MYSQL_HOST||'127.0.0.1';
  const port=Number(process.env.MYSQL_PORT||3306);
  const adminUser=process.env.MYSQL_TEST_ADMIN_USER;
  const adminPassword=process.env.MYSQL_TEST_ADMIN_PASSWORD||'';
  const readOnlyUser=process.env.MYSQL_TEST_READONLY_USER;
  const readOnlyPassword=process.env.MYSQL_TEST_READONLY_PASSWORD||'';
  const databaseName=process.env.MYSQL_PREFLIGHT_DATABASE||'';
  assert.ok(adminUser&&readOnlyUser&&readOnlyPassword,'Dedicated fixture-admin and read-only accounts are required.');
  assert.match(databaseName,/^ustore_preflight_[A-Za-z0-9_]+_ci$/,'A pre-provisioned preflight fixture schema is required.');
  assert.notEqual(databaseName,process.env.MYSQL_DATABASE,'Preflight schema must differ from the application test schema.');
  const admin=await mysql.createConnection({host,port,user:adminUser,password:adminPassword});
  let baseConnection=null,readOnlyConnection=null,fixtureStarted=false;
  try{
    const [[existing]]=await admin.execute('SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA=?',[databaseName]);
    assert.equal(Number(existing.total),0,'Preflight fixture schema must be empty before the test.');
    fixtureStarted=true;
    baseConnection=await mysql.createConnection({host,port,user:adminUser,password:adminPassword,database:databaseName});
    const baseSchema=readFileSync(new URL('../../src/database/schema.sql',import.meta.url),'utf8');
    for(const statement of splitSql(baseSchema))await baseConnection.query(statement);
    await baseConnection.query(`CREATE TABLE schema_migrations (
      version VARCHAR(120) PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    readOnlyConnection=await mysql.createConnection({host,port,user:readOnlyUser,password:readOnlyPassword,database:databaseName});
    await assert.rejects(
      readOnlyConnection.query("INSERT INTO campaigns(slug,title,status,participation_type) VALUES('preflight-write-denied','Preflight write denied','draft','free')"),
      error=>error.code==='ER_TABLEACCESS_DENIED_ERROR'
    );
    const preflight=readFileSync(new URL('../../scripts/production-migration-preflight.sql',import.meta.url),'utf8');
    const expectedListMatch=preflight.match(/FROM \(\s*([\s\S]*?)\s*\) expected/);
    assert.ok(expectedListMatch,'Preflight must contain the explicit expected migration list.');
    const listedMigrationVersions=[...expectedListMatch[1].matchAll(/SELECT '([^']+\.sql)'/g)].map(match=>match[1]);
    assert.deepEqual(listedMigrationVersions,expectedMigrationVersions,'Preflight migration list must exactly match all 48 source migrations in order.');
    assert.match(preflight,/SELECT COUNT\(\*\) AS prepared_draw_count\s+FROM campaign_draws\s+WHERE status='prepared'/i,'Prepared draw inventory must expose aggregate counts only.');
    assert.doesNotMatch(preflight,/SELECT id, campaign_id, status, algorithm, seed_hash, created_at\s+FROM campaign_draws/i,'Preflight must not emit prepared draw identifiers or hashes.');
    const resultSets=[];
    for(const statement of splitSql(preflight)){
      const [result]=await readOnlyConnection.query(statement);
      if(Array.isArray(result))resultSets.push(...result);
    }
    const pendingDrawChecks=resultSets.filter(row=>row?.check_status==='PENDING_MIGRATION_003');
    assert.equal(pendingDrawChecks.length,2,'Both draw relational checks must report pending instead of querying migration-only columns.');
    const pendingOutboxErrorChecks=resultSets.filter(row=>row?.metric==='telegram_notification_outbox_legacy_error_rows'&&row?.check_status==='PENDING_OR_MISSING_COLUMN');
    assert.equal(pendingOutboxErrorChecks.length,1,'Legacy baseline must report the Outbox error column as pending without querying it.');
    const historyRows=resultSets.filter(row=>row?.migration_status==='MISSING');
    assert.equal(historyRows.length,48,'Preflight must report all 48 release migrations as pending on a legacy baseline.');
  }finally{
    if(readOnlyConnection)await readOnlyConnection.end();
    if(baseConnection)await baseConnection.end();
    if(fixtureStarted)await clearFixtureSchema(admin,databaseName);
    await admin.end();
  }
});

test('post-migration integrity SQL executes after all versioned migrations are applied',{skip:!enabled},async()=>{
  const {pool}=await import('../../src/database/pool.js');
  const {migrate}=await import('../../src/database/migrate.js');
  try{
    await migrate();
    await migrate();
    const [[history]]=await pool.execute('SELECT COUNT(*) AS total FROM schema_migrations');
    const [[adminUsersRole]]=await pool.execute("SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_users' AND COLUMN_NAME='role'");
    const [[adminRoleSessionsRole]]=await pool.execute("SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_role_sessions' AND COLUMN_NAME='role'");
    assert.ok(adminUsersRole.COLUMN_TYPE.includes("'general_manager'"));
    assert.ok(adminUsersRole.COLUMN_TYPE.includes("'super_admin'"),'Legacy super_admin values must remain in the enum for application rollback.');
    assert.ok(adminRoleSessionsRole.COLUMN_TYPE.includes("'general_manager'"));
    assert.ok(adminRoleSessionsRole.COLUMN_TYPE.includes("'super_admin'"),'Legacy super_admin role-session values must remain in the enum for application rollback.');
    const [[pendingRoleSessions]]=await pool.execute('SELECT COUNT(*) AS total FROM admin_role_sessions');
    assert.equal(Number(pendingRoleSessions.total),0,'The role migration must invalidate all pending manager-assignment sessions.');
    assert.ok(Number(history.total) >=48,'Expected all 48 release migrations to be recorded before post-migration checks.');
    const [[legacyEnumMigration]]=await pool.execute("SELECT COUNT(*) AS total FROM schema_migrations WHERE version='20261214_004_restore_legacy_super_admin_enum.sql'");
    assert.equal(Number(legacyEnumMigration.total),1,'The legacy super_admin enum follow-up migration must be recorded.');
    const [featureTables]=await pool.execute(
      "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('campaign_broadcast_targets','campaign_broadcast_admin_sessions','campaign_discount_offers','campaign_discount_codes','campaign_discount_offer_recipients','campaign_discount_redemptions','discount_admin_sessions','discount_code_search_sessions','discount_offer_message_templates','discount_offer_message_admin_sessions','discount_code_notification_templates','discount_product_groups','payment_order_code_exceptions','participant_profile_requirement_sessions') ORDER BY TABLE_NAME"
    );
    assert.deepEqual(featureTables.map(row=>row.TABLE_NAME).sort(),[
      'campaign_broadcast_admin_sessions','campaign_broadcast_targets','campaign_discount_codes','campaign_discount_offer_recipients','campaign_discount_offers','campaign_discount_redemptions','discount_admin_sessions','discount_code_search_sessions','discount_offer_message_templates','discount_offer_message_admin_sessions','discount_code_notification_templates','discount_product_groups','payment_order_code_exceptions','participant_profile_requirement_sessions'    ].sort(),'The additive campaign messaging, discount, and configurable product-group migrations must create all fourteen feature tables.');
    const [[dobColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='participants' AND COLUMN_NAME='date_of_birth'");
    const [[nationalIdColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='participants' AND COLUMN_NAME='national_id'");
    const [[previousProfileColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='profile_change_requests' AND COLUMN_NAME='previous_profile'");
    const [[requestedProfileColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='profile_change_requests' AND COLUMN_NAME='requested_profile'");
    assert.equal(Number(previousProfileColumn.total),0,'Resolved correction values must not have a duplicate previous_profile column.');
    assert.equal(Number(requestedProfileColumn.total),1,'Pending correction requests must retain their requested_profile payload for review.');
    const [[profileSnapshotColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaign_entries' AND COLUMN_NAME='required_profile_fields'");
    const [[codeIssuanceColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='payment_orders' AND COLUMN_NAME='code_issuance_status'");
    const [[codeGenerationModeColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaigns' AND COLUMN_NAME='code_generation_mode'");
    const [[adminWizardStep]]=await pool.execute("SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='admin_wizards' AND COLUMN_NAME='step'");
    assert.equal(Number(dobColumn.total),1);
    assert.equal(Number(nationalIdColumn.total),1);
    assert.equal(Number(profileSnapshotColumn.total),1);
    assert.equal(Number(codeIssuanceColumn.total),1);
    assert.equal(Number(codeGenerationModeColumn.total),1,'Campaigns must persist the code-generation strategy.');
    assert.ok(adminWizardStep.COLUMN_TYPE.includes("'code_generation_mode'"),'Admin wizard must accept the code-generation strategy step.');
    const [[templateSnapshotColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaign_discount_offers' AND COLUMN_NAME='message_template_snapshot'");
    const [[codeNotificationSnapshotColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaign_discount_offers' AND COLUMN_NAME='code_notification_template_snapshot'");
    const [[defaultOfferTemplate]]=await pool.execute("SELECT COUNT(*) AS total FROM discount_offer_message_templates WHERE scope_key='default' AND message_text LIKE '%iStore%'");
    const [[defaultCodeNotificationTemplate]]=await pool.execute("SELECT COUNT(*) AS total FROM discount_code_notification_templates WHERE scope_key='default' AND message_text LIKE '%iStore%'");
    assert.equal(Number(templateSnapshotColumn.total),1,'Discount offers must snapshot the selected special-offer template.');
    assert.equal(Number(codeNotificationSnapshotColumn.total),1,'Discount offers must snapshot the selected primary code notification template.');
    assert.equal(Number(defaultOfferTemplate.total),1,'A default iStore special-offer template must be seeded.');
    assert.equal(Number(defaultCodeNotificationTemplate.total),1,'A default iStore primary discount-code template must be seeded.');
    const [[broadcastKindColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaign_broadcast_targets' AND COLUMN_NAME='message_kind'");
    const [[broadcastSessionKindColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaign_broadcast_admin_sessions' AND COLUMN_NAME='message_kind'");
    const [[discountGroupCount]]=await pool.execute("SELECT COUNT(*) AS total FROM discount_product_groups WHERE id IN (1,2) AND group_key IN ('phone','accessories')");
    const [[selectedGroupColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaign_discount_codes' AND COLUMN_NAME='selected_product_group_id'");
    const [[redemptionGroupColumn]]=await pool.execute("SELECT COUNT(*) AS total FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='campaign_discount_redemptions' AND COLUMN_NAME='product_group_id'");
    const [[groupStep]]=await pool.execute("SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='discount_admin_sessions' AND COLUMN_NAME='step'");
    assert.equal(Number(discountGroupCount.total),2,'The configurable group catalog must seed the two legacy groups.');
    assert.equal(Number(selectedGroupColumn.total),1,'Discount codes must store one customer-selected group.');
    assert.equal(Number(redemptionGroupColumn.total),1,'Redemptions must retain the selected group ID.');
    for(const step of ['group_manage','group_name','group_rename'])assert.ok(groupStep.COLUMN_TYPE.includes("'"+step+"'"),'Missing discount_admin_sessions.step value: '+step);
    const integrity=readFileSync(new URL('../../scripts/post-migration-integrity-check.sql',import.meta.url),'utf8');
    const statements=splitSql(integrity);
    assert.equal(statements.length,12);
    for(const statement of statements){
      const executable=statement.replace(/^\s*--.*$/gm,'').trim();
      assert.match(executable,/^SELECT\b/i,'Post-migration integrity statements must remain SELECT-only.');
      const [rows]=await pool.execute(statement);
      assert.ok(Array.isArray(rows));
    }
  }finally{
    const {closeMigrationPool}=await import('../../src/database/migration-pool.js');
    await closeMigrationPool();
    await pool.end();
  }
});
