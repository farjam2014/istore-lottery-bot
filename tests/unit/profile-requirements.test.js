import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  normalizeNationalId,
  normalizeDateOfBirth,
  requiredProfileFields,
  missingRequiredProfileFields,
  profileFieldLabel
} from '../../src/modules/participants/profile-requirements.service.js';

test('Iranian national ID accepts Persian digits and verifies the check digit',()=>{
  assert.equal(normalizeNationalId('۱۲۳۴۵۶۷۸۹۱'),'1234567891');
  assert.equal(normalizeNationalId('١٢٣٤٥٦٧٨٩١'),'1234567891');
  assert.throws(()=>normalizeNationalId('1234567890'),/رقم کنترل/);
  assert.throws(()=>normalizeNationalId('1111111111'),/۱۰ رقم معتبر/);
  assert.throws(()=>normalizeNationalId('123456789'),/۱۰ رقم معتبر/);
});

test('date of birth accepts valid Jalali input and canonical Gregorian dates',()=>{
  assert.match(normalizeDateOfBirth('۱۳۷۵/۰۵/۲۱'),/^\d{4}-\d{2}-\d{2}$/);
  assert.equal(normalizeDateOfBirth('2000-02-29'),'2000-02-29');
  assert.throws(()=>normalizeDateOfBirth('2001-02-29'),/تاریخ تولد معتبر نیست/);
  assert.throws(()=>normalizeDateOfBirth('1406/01/01'),/آینده/);
  assert.throws(()=>normalizeDateOfBirth('۱۳۷۵/۱۲/۳۱'),/روز واردشده/);
});

test('entry snapshots independently request only missing required profile fields',()=>{
  const requirements=requiredProfileFields({date_of_birth:true,national_id:true});
  assert.deepEqual(requirements,{date_of_birth:true,national_id:true});
  assert.deepEqual(missingRequiredProfileFields({date_of_birth:'2000-01-01',national_id:null},requirements),['national_id']);
  assert.deepEqual(missingRequiredProfileFields({date_of_birth:null,national_id:'1234567891'},requirements),['date_of_birth']);
  assert.deepEqual(missingRequiredProfileFields({date_of_birth:null,national_id:null},null),[]);
  assert.equal(profileFieldLabel('date_of_birth'),'تاریخ تولد');
  assert.equal(profileFieldLabel('national_id'),'کد ملی');
});

test('profile requirements are additive and do not alter initial registration or expose national ID in notifications',()=>{
  const registration=readFileSync(new URL('../../src/bot/handlers/registration.handler.js',import.meta.url),'utf8');
  const participantRepository=readFileSync(new URL('../../src/modules/participants/participant.repository.js',import.meta.url),'utf8');
  const profileHandler=readFileSync(new URL('../../src/bot/handlers/profile-requirements.handler.js',import.meta.url),'utf8');
  const profileService=readFileSync(new URL('../../src/modules/participants/profile-requirements.service.js',import.meta.url),'utf8');
  const userHandler=readFileSync(new URL('../../src/bot/handlers/user.handler.js',import.meta.url),'utf8');
  const adminHandler=readFileSync(new URL('../../src/bot/handlers/admin.handler.js',import.meta.url),'utf8');
  const paymentService=readFileSync(new URL('../../src/modules/payments/payment.service.js',import.meta.url),'utf8');
  const codeService=readFileSync(new URL('../../src/modules/codes/code-issuance.service.js',import.meta.url),'utf8');
  const drawService=readFileSync(new URL('../../src/modules/draw/draw.service.js',import.meta.url),'utf8');
  const entryService=readFileSync(new URL('../../src/modules/entries/entry.service.js',import.meta.url),'utf8');
  const campaignRepository=readFileSync(new URL('../../src/modules/campaigns/campaign.repository.js',import.meta.url),'utf8');
  const migration=readFileSync(new URL('../../src/database/migrations/20261208_002_campaign_profile_requirements.sql',import.meta.url),'utf8');
  const profileRetentionMigration=readFileSync(new URL('../../src/database/migrations/20261209_002_profile_change_request_value_retention.sql',import.meta.url),'utf8');
  const migrationRunner=readFileSync(new URL('../../src/database/migrate.js',import.meta.url),'utf8');
  const legacyConsentMigration=readFileSync(new URL('../../src/database/migrations/20261208_001_remove_privacy_consent.sql',import.meta.url),'utf8');
  assert.match(registration,/awaiting_instagram/);
  assert.doesNotMatch(registration,/date_of_birth|national_id/);
  assert.match(participantRepository,/INSERT INTO participants\(telegram_user_id,telegram_username,full_name,phone,instagram_handle\)/);
  assert.match(profileHandler,/profile:complete:\(date_of_birth\|national_id\)/);
  assert.match(profileHandler,/updated_at>=DATE_SUB\(UTC_TIMESTAMP\(\),INTERVAL 24 HOUR\)/);
  assert.match(userHandler,/issuePendingCodesForParticipant\(ctx.from.id\)/);
  assert.match(userHandler,/safeRequestedValue/);
  const supportStart=userHandler.indexOf("if(session.step==='new_message')");
  const supportEnd=userHandler.indexOf('async function showUserHistory',supportStart);
  assert.ok(supportStart>=0&&supportEnd>supportStart);
  assert.doesNotMatch(userHandler.slice(supportStart,supportEnd),/national_id|date_of_birth/,'Support flows must not load profile identity fields.');
  assert.match(profileHandler,/DELETE FROM support_sessions WHERE telegram_user_id=\? AND updated_at<DATE_SUB/);
  assert.match(profileHandler,/DELETE FROM profile_change_sessions WHERE telegram_user_id=\? AND created_at<DATE_SUB/);
  assert.doesNotMatch(profileHandler,/p\\.date_of_birth,p\\.national_id/);

  assert.match(profileHandler,/payment\.code_issuance_exception/);
  assert.match(paymentService,/code_issuance_status='pending_profile'/);
  assert.match(paymentService,/status='approved',code_issuance_status='pending_profile'/);
  assert.match(codeService,/campaign_entry_id,payment_order_id,campaign_id/);
  assert.match(drawService,/status IN \('pending_payment','pending_profile'\)/);
  assert.match(entryService,/status='pending_profile'/);
  assert.match(entryService,/required_profile_fields/);
  assert.match(profileService,/entry.status!=='pending_profile'/);
  assert.doesNotMatch(campaignRepository,/require_date_of_birth|require_national_id/,'Public campaign data must not expose profile requirements.');
  assert.match(migration,/ADD COLUMN national_id CHAR\(10\) NULL/);
  assert.match(migration,/UNIQUE KEY uq_participant_national_id/);
  assert.match(migration,/ADD COLUMN previous_profile JSON NULL/);
  assert.match(userHandler,/INSERT INTO profile_change_requests\(participant_id,requested_profile,status\)/);
  assert.doesNotMatch(userHandler,/INSERT INTO profile_change_requests\([^\n]*previous_profile/);
  assert.match(adminHandler,/requested_profile=JSON_OBJECT\('field',\?\)/);
  assert.ok(adminHandler.includes('r[request.field]'),'The review screen must read the old value from the current participant row.');
  assert.doesNotMatch(adminHandler,/r\.previous_profile/);
  assert.match(profileRetentionMigration,/status IN \('approved','rejected'\)/);
  assert.match(profileRetentionMigration,/JSON_CONTAINS_PATH\(requested_profile,'one','\$\.value'\)/);
  assert.match(profileRetentionMigration,/DROP COLUMN previous_profile/);
  assert.ok(migrationRunner.includes("if(file==='20261208_002_campaign_profile_requirements.sql')"));
  assert.ok(migrationRunner.includes("if(file==='20261209_002_profile_change_request_value_retention.sql')"));
  assert.ok(migrationRunner.includes('SELECT COUNT(*) AS total FROM schema_migrations WHERE version=?'));
  assert.match(adminHandler,/JSON\.stringify\(\{participant_id:r\.participant_id,field:column\}\)/);
  assert.ok(legacyConsentMigration.includes('ALTER TABLE participants'));
  assert.ok(legacyConsentMigration.includes('DROP INDEX idx_participant_privacy_consent'));
  assert.ok(legacyConsentMigration.includes('DROP COLUMN privacy_consent_version'));
  assert.ok(legacyConsentMigration.includes('DROP COLUMN privacy_consent_at'));
  assert.doesNotMatch(legacyConsentMigration,/DROP TABLE|DELETE FROM/i,'The migration may remove only the obsolete consent schema objects, not participant data.');
  assert.doesNotMatch(profileHandler,/national_id[^\n]{0,80}JSON\.stringify/);
});

test('resolved profile correction requests clear raw values while pending requests remain reviewable',()=>{
  const user=readFileSync(new URL('../../src/bot/handlers/user.handler.js',import.meta.url),'utf8');
  const admin=readFileSync(new URL('../../src/bot/handlers/admin.handler.js',import.meta.url),'utf8');
  const cleanup=readFileSync(new URL('../../src/database/migrations/20261209_002_profile_change_request_value_retention.sql',import.meta.url),'utf8');
  assert.match(user,/INSERT INTO profile_change_requests\(participant_id,requested_profile,status\)/);
  assert.match(admin,/requested_profile=JSON_OBJECT\('field',\?\),status=/);
  assert.ok(admin.includes('r[request.field]'));
  assert.doesNotMatch(admin,/r\.previous_profile/);
  assert.match(cleanup,/UPDATE profile_change_requests[\s\S]*?WHERE status IN \('approved','rejected'\)/);
  assert.match(cleanup,/DROP COLUMN previous_profile/);
});

test('paid approval and administrator exceptions are order-scoped and auditable',()=>{
  const profileService=readFileSync(new URL('../../src/modules/participants/profile-requirements.service.js',import.meta.url),'utf8');
  const profileHandler=readFileSync(new URL('../../src/bot/handlers/profile-requirements.handler.js',import.meta.url),'utf8');
  assert.match(profileService,/po\.status='approved' AND po\.code_issuance_status='pending_profile'/);
  assert.match(profileService,/FOR UPDATE/);
  assert.match(profileHandler,/payment_order_code_exceptions/);
  assert.match(profileHandler,/profile-exception:confirm/);
  assert.match(profileHandler,/admin:campaign:profile-pending/);
  assert.match(profileHandler,/exceptionApplied:usedException/);
  assert.match(profileHandler,/payment\.code_issuance_exception/);
  assert.match(profileHandler,/admin_telegram_id/);
  assert.match(profileHandler,/campaignId/);
  assert.match(profileHandler,/codeCount/);
  assert.match(profileHandler,/reason:null/);
});

test('participant and campaign-code CSV exports include DOB and raw national ID behind export permission and audit',()=>{
  const admin=readFileSync(new URL('../../src/bot/handlers/admin.handler.js',import.meta.url),'utf8');
  const participantExport=admin.slice(admin.indexOf("bot.action('admin:participants:export'"));
  const campaignExport=admin.slice(admin.indexOf("bot.action(/^admin:campaign:codes:export"));
  for(const source of [participantExport,campaignExport]){
    assert.match(source,/date_of_birth/);
    assert.match(source,/national_id/);
    assert.match(source,/participant\.export/);
    assert.match(source,/audit\(/);
  }
});
