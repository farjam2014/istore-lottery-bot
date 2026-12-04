import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const migration=readFileSync(new URL('../../src/database/migrations/20261204_002_custom_button_placement_session_step.sql',import.meta.url),'utf8');
const handler=readFileSync(new URL('../../src/bot/handlers/custom-button-admin.handler.js',import.meta.url),'utf8');
const sessionMigration=readFileSync(new URL('../../src/database/migrations/20261203_002_custom_button_admin_sessions.sql',import.meta.url),'utf8');

test('custom-button placement session migration extends the existing step enum without dropping prior states',()=>{
  assert.match(migration,/ALTER TABLE bot_menu_button_admin_sessions/);
  assert.match(migration,/MODIFY COLUMN step ENUM\([\s\S]*'create_title'[\s\S]*'create_response'[\s\S]*'create_placement'[\s\S]*'edit_title'[\s\S]*'edit_response'[\s\S]*\) NOT NULL/);
  for(const step of ['create_title','create_response','edit_title','edit_response']){
    assert.ok(sessionMigration.includes("'"+step+"'"),'the migration must preserve '+step);
    assert.ok(migration.includes("'"+step+"'"),'the enum alteration must preserve '+step);
  }
});

test('custom-button creation persists the placement step before presenting placement callbacks',()=>{
  const transition=handler.indexOf("SET step='create_placement'");
  const prompt=handler.indexOf('جایگاه نمایش کلید را انتخاب کنید.');
  const callbackGuard=handler.indexOf("session.step!=='create_placement'");
  assert.ok(transition>=0,'create-response handling must persist create_placement');
  assert.ok(prompt>transition,'placement prompt must follow the session transition');
  assert.ok(callbackGuard>=0,'placement callbacks must require the persisted placement state');
  assert.ok(migration.includes("'create_placement'"),'database enum must accept the handler transition');
});
