import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const migrationPath=fileURLToPath(new URL('../../src/database/migrations/20261214_003_admin_store_roles.sql',import.meta.url));
const migration=readFileSync(migrationPath,'utf8');

test('admin role migration preserves legacy super_admin values for safe application rollback',()=>{
  assert.ok(migration.includes("ALTER TABLE admin_users MODIFY role ENUM('super_admin','general_manager','store_manager','campaign_manager','finance_manager','support_agent') NOT NULL"));
  assert.doesNotMatch(migration,/UPDATE admin_users SET role='general_manager' WHERE role='super_admin'/);
  assert.match(migration,/Keep legacy super_admin values intact/);
  assert.match(migration,/ALTER TABLE admin_users MODIFY role ENUM\\('super_admin','general_manager','store_manager','campaign_manager','finance_manager','support_agent'\\) NOT NULL/);
  assert.equal((migration.match(/ALTER TABLE admin_users MODIFY role ENUM/g)||[]).length,1);
});

test('admin role migration is replay-safe across the enum transition',()=>{
  assert.equal((migration.match(/ALTER TABLE admin_users MODIFY role ENUM/g)||[]).length,1);
  assert.equal((migration.match(/ALTER TABLE admin_role_sessions MODIFY role ENUM/g)||[]).length,1);
  assert.match(migration,/DELETE FROM admin_role_sessions;/);
});
