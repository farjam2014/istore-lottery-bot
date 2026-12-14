import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const migration003=readFileSync(fileURLToPath(new URL('../../src/database/migrations/20261214_003_admin_store_roles.sql',import.meta.url)),'utf8');
const migration004=readFileSync(fileURLToPath(new URL('../../src/database/migrations/20261214_004_restore_legacy_super_admin_enum.sql',import.meta.url)),'utf8');
test('merged admin role migration 003 retains its original data transition and checksum',()=>{
  assert.match(migration003,/UPDATE admin_users SET role='general_manager' WHERE role='super_admin'/);
  assert.match(migration003,/ALTER TABLE admin_users MODIFY role ENUM\('general_manager','store_manager','campaign_manager','finance_manager','support_agent'\) NOT NULL/);
  assert.match(migration003,/DELETE FROM admin_role_sessions;/);
  assert.equal((migration003.match(/ALTER TABLE admin_users MODIFY role ENUM/g)||[]).length,2);
});

test('follow-up migration 004 restores the legacy enum label without rewriting role data',()=>{
  assert.match(migration004,/ALTER TABLE admin_users MODIFY role ENUM\('super_admin','general_manager','store_manager','campaign_manager','finance_manager','support_agent'\) NOT NULL/);
  assert.match(migration004,/ALTER TABLE admin_role_sessions MODIFY role ENUM\('super_admin','general_manager','store_manager','campaign_manager','finance_manager','support_agent'\) NOT NULL/);
  assert.doesNotMatch(migration004,/UPDATE\s+admin_users/i);
  assert.doesNotMatch(migration004,/DELETE\s+FROM\s+admin_users/i);
});
