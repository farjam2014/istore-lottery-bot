import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEnvironment } from '../../src/config/env-schema.js';

const validEnvironment = {
  BOT_TOKEN:'x'.repeat(40),
  BOT_ADMIN_IDS:'123456789',
  MYSQL_HOST: '127.0.0.1',
  MYSQL_DATABASE: 'istore_lottery',
  MYSQL_USER: 'ustorebot',
  MYSQL_PASSWORD: 'test-password',
  DRAW_SEED_ENCRYPTION_KEY: 'b'.repeat(64),
  PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY: 'a'.repeat(64),
  PRIVACY_NOTICE_URL: 'https://ustore.ir/privacy-notice',
  PRIVACY_NOTICE_VERSION: 'v1'
};

test('environment schema preserves production defaults under Zod 4', () => {
  const result = parseEnvironment({ ...validEnvironment });
  assert.equal(result.success, true);
  assert.equal(result.data.NODE_ENV, 'production');
  assert.equal(result.data.MYSQL_PORT, 3306);
  assert.equal(result.data.MYSQL_POOL_SIZE, 10);
  assert.equal(result.data.LOG_LEVEL, 'info');
  assert.equal(result.data.BOT_ADMIN_IDS, '123456789');
});

test('retention cleanup is disabled by default and requires explicit true opt-in',()=>{
  const disabled=parseEnvironment({...validEnvironment});
  assert.equal(disabled.success,true);
  assert.equal(disabled.data.RETENTION_CLEANUP_ENABLED,false);
  const enabled=parseEnvironment({...validEnvironment,RETENTION_CLEANUP_ENABLED:'true'});
  assert.equal(enabled.success,true);
  assert.equal(enabled.data.RETENTION_CLEANUP_ENABLED,true);
  const invalid=parseEnvironment({...validEnvironment,RETENTION_CLEANUP_ENABLED:'yes'});
  assert.equal(invalid.success,false);
});

test('environment schema coerces a valid MySQL port and pool size', () => {
  const result = parseEnvironment({
    ...validEnvironment,
    MYSQL_PORT: '3307',
    MYSQL_POOL_SIZE: '15'
  });
  assert.equal(result.success, true);
  assert.equal(result.data.MYSQL_PORT, 3307);
  assert.equal(result.data.MYSQL_POOL_SIZE, 15);
});

test('environment schema rejects invalid numeric settings', () => {
  const result = parseEnvironment({
    ...validEnvironment,
    MYSQL_PORT: 'not-a-port',
    MYSQL_POOL_SIZE: '51'
  });
  assert.equal(result.success, false);
  assert.ok(result.error.flatten().fieldErrors.MYSQL_PORT);
  assert.ok(result.error.flatten().fieldErrors.MYSQL_POOL_SIZE);
});

test('environment schema rejects invalid database identifiers and missing token', () => {
  const result = parseEnvironment({
    ...validEnvironment,
    BOT_TOKEN: 'short',
    MYSQL_DATABASE: 'invalid-name'
  });
  assert.equal(result.success, false);
  assert.ok(result.error.flatten().fieldErrors.BOT_TOKEN);
  assert.ok(result.error.flatten().fieldErrors.MYSQL_DATABASE);
});

test('production requires a dedicated participant key distinct from draw-seed keys',()=>{
  assert.equal(parseEnvironment({...validEnvironment,PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY:undefined}).success,false);
  assert.equal(parseEnvironment({...validEnvironment,PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY:'short'}).success,false);
  assert.equal(parseEnvironment({...validEnvironment,DRAW_SEED_ENCRYPTION_KEY:validEnvironment.PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY}).success,false);
  assert.equal(parseEnvironment({...validEnvironment,DRAW_SEED_ENCRYPTION_KEYS:JSON.stringify({active:validEnvironment.PARTICIPANT_NATIONAL_ID_ENCRYPTION_KEY})}).success,false);
});

test('production requires at least one valid admin ID and a non-empty MySQL password',()=>{
  const missingAdmin=parseEnvironment({...validEnvironment,BOT_ADMIN_IDS:''});
  assert.equal(missingAdmin.success,false);
  assert.ok(missingAdmin.error.flatten().fieldErrors.BOT_ADMIN_IDS);
  const invalidAdmin=parseEnvironment({...validEnvironment,BOT_ADMIN_IDS:'not-a-telegram-id'});
  assert.equal(invalidAdmin.success,false);
  assert.ok(invalidAdmin.error.flatten().fieldErrors.BOT_ADMIN_IDS);
  const missingPassword=parseEnvironment({...validEnvironment,MYSQL_PASSWORD:''});
  assert.equal(missingPassword.success,false);
  assert.ok(missingPassword.error.flatten().fieldErrors.MYSQL_PASSWORD);
});


test('runtime environment accepts absent migration-only credentials',()=>{
  const result=parseEnvironment({...validEnvironment});
  assert.equal(result.success,true);
  assert.equal(result.data.MYSQL_MIGRATION_USER,undefined);
  assert.equal(result.data.MYSQL_MIGRATION_PASSWORD,undefined);
});

test('migration-only credentials are parsed when supplied to an approved migration process',()=>{
  const result=parseEnvironment({...validEnvironment,MYSQL_MIGRATION_USER:'ustore_migrate_abcdef123456',MYSQL_MIGRATION_PASSWORD:'m'.repeat(64)});
  assert.equal(result.success,true);
  assert.equal(result.data.MYSQL_MIGRATION_USER,'ustore_migrate_abcdef123456');
});
