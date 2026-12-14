import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const migrationPath=fileURLToPath(new URL('../../src/database/migrations/20261214_003_admin_store_roles.sql',import.meta.url));
const migration=readFileSync(migrationPath,'utf8');

test('admin role migration converts database super admins to general managers',()=>{
  assert.match(migration,/ALTER TABLE admin_users MODIFY role ENUM\('super_admin','general_manager','store_manager','campaign_manager','finance_manager','support_agent'\) NOT NULL/);
  assert.match(migration,/UPDATE admin_users SET role='general_manager' WHERE role='super_admin'/);
  const convertAt=migration.indexOf("UPDATE admin_users SET role='general_manager'");
  const invalidateAt=migration.indexOf('DELETE FROM admin_role_sessions');
  const finalEnumAt=migration.lastIndexOf("ALTER TABLE admin_users MODIFY role ENUM('general_manager'");
  assert.ok(convertAt>=0&&invalidateAt>convertAt&&finalEnumAt>invalidateAt,'legacy roles must be converted and pending role sessions invalidated before the legacy enum value is removed');
  assert.doesNotMatch(migration.slice(finalEnumAt,migration.indexOf(';',finalEnumAt)),/super_admin/);
});

test('admin role migration is replay-safe across the enum transition',()=>{
  assert.equal((migration.match(/ALTER TABLE admin_users MODIFY role ENUM/g)||[]).length,2);
  assert.equal((migration.match(/ALTER TABLE admin_role_sessions MODIFY role ENUM/g)||[]).length,2);
  assert.match(migration,/DELETE FROM admin_role_sessions;/);
});
