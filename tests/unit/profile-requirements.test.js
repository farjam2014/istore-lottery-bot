import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {encryptNationalId,decryptNationalId,hashNationalId,loadNationalIdEncryptionKey} from '../../src/modules/participants/national-id-crypto.js';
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

test('national ID ciphertext is authenticated, randomized, and uniquely searchable without plaintext storage',()=>{
  const key=Buffer.from('c'.repeat(64),'hex');
  const first=encryptNationalId('1234567891',key),second=encryptNationalId('1234567891',key);
  assert.ok(Buffer.isBuffer(first));
  assert.equal(first.length,39);
  assert.notDeepEqual(first,second);
  assert.notEqual(first.toString('utf8'),'1234567891');
  assert.equal(decryptNationalId(first,key),'1234567891');
  assert.equal(hashNationalId('1234567891',key),hashNationalId('1234567891',key));
  assert.notEqual(hashNationalId('1234567891',key),hashNationalId('1234567892',key));
  assert.throws(()=>decryptNationalId(first,Buffer.from('d'.repeat(64),'hex')),/could not be decrypted/);
  assert.throws(()=>loadNationalIdEncryptionKey({PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY:'e'.repeat(64),DRAW_SEED_ENCRYPTION_KEY:'e'.repeat(64)}),/must be independent/);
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
  const legacyConsentMigration=readFileSync(new URL('../../src/database/migrations/20261208_001_remove_privacy_consent.sql',import.meta.url),'utf8');
  assert.match(registration,/awaiting_instagram/);
  assert.doesNotMatch(registration,/date_of_birth|national_id/);
  assert.match(participantRepository,/INSERT INTO participants\(telegram_user_id,telegram_username,full_name,phone,instagram_handle\)/);
  assert.match(profileHandler,/profile:complete:\(date_of_birth\|national_id\)/);
  assert.match(profileHandler,/updated_at>=DATE_SUB\(UTC_TIMESTAMP\(\),INTERVAL 24 HOUR\)/);
  assert.match(userHandler,/issuePendingCodesForParticipant\(ctx.from.id\)/);
  assert.match(userHandler,/safeRequestedValue/);
  assert.match(userHandler,/encryptNationalId\(value\)\.toString\('base64'\)/);
  assert.doesNotMatch(userHandler,/String\(p\.national_id\)\.slice/);
  assert.match(profileService,/encryptNationalId\(normalized\)/);
  assert.match(profileService,/hashNationalId\(normalized\)/);
  assert.match(adminHandler,/decryptNationalId\(request\.value\)/);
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
  assert.match(migration,/ADD COLUMN national_id VARBINARY\(64\) NULL/);
  assert.match(migration,/ADD COLUMN national_id_hash CHAR\(64\) NULL/);
  assert.match(migration,/UNIQUE KEY uq_participant_national_id_hash/);
  assert.match(migration,/ADD COLUMN previous_profile JSON NULL/);
  assert.match(legacyConsentMigration,/SELECT 1/);
  assert.doesNotMatch(legacyConsentMigration,/DROP COLUMN|DROP INDEX|ALTER TABLE/i,'Removing the in-bot consent flow must not delete historical participant metadata.');
  assert.doesNotMatch(profileHandler,/national_id[^\n]{0,80}JSON\.stringify/);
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
