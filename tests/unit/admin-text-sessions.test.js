import test from 'node:test';
import assert from 'node:assert/strict';
import {clearAdminTextSessions} from '../../src/modules/admin/admin-text-sessions.js';

function executor(){const calls=[];return {calls,async execute(sql,params){calls.push({sql,params});return [{affectedRows:1},[]];}};}

test('starting an admin wizard clears competing text sessions but preserves its own state',async()=>{
  const db=executor();
  await clearAdminTextSessions({telegramUserId:'12345',keep:'admin_wizards',executor:db});
  assert.equal(db.calls.length,13);
  assert.ok(db.calls.every(call=>call.params[0]==='12345'));
  assert.ok(db.calls.some(call=>call.sql.includes('payment_card_admin_sessions')));
  assert.ok(db.calls.some(call=>call.sql.includes('payment_admin_sessions')));
  assert.ok(db.calls.some(call=>call.sql.includes('admin_search_sessions')));
  assert.ok(db.calls.some(call=>call.sql.includes('admin_role_sessions')));
  assert.ok(db.calls.some(call=>call.sql.includes('bot_settings_admin_sessions')));
  assert.ok(db.calls.some(call=>call.sql.includes('support_sessions')));
  assert.ok(db.calls.some(call=>call.sql.includes('store_admin_sessions')));
  for(const table of ['bot_menu_button_admin_sessions','broadcast_admin_sessions','campaign_broadcast_admin_sessions','discount_admin_sessions','discount_code_search_sessions','discount_offer_message_admin_sessions']){
    assert.ok(db.calls.some(call=>call.sql.includes(table)),`missing invalidation for ${table}`);
  }
  assert.ok(db.calls.every(call=>!call.sql.includes('DELETE FROM admin_wizards')));
});

test('starting support reply clears all other admin text sessions',async()=>{
  const db=executor();
  await clearAdminTextSessions({telegramUserId:'67890',keep:'support_sessions',executor:db});
  assert.equal(db.calls.length,13);
  assert.ok(db.calls.every(call=>!call.sql.includes('DELETE FROM support_sessions')));
  assert.ok(db.calls.some(call=>call.sql.includes('store_admin_sessions')));
  assert.ok(db.calls.some(call=>call.sql.includes('bot_settings_admin_sessions')));
  assert.ok(db.calls.every(call=>call.params[0]==='67890'));
});

test('unknown session types and empty Telegram IDs are rejected',async()=>{
  const db=executor();
  await assert.rejects(clearAdminTextSessions({telegramUserId:'12345',keep:'unknown',executor:db}),/Unknown admin text session type/);
  await assert.rejects(clearAdminTextSessions({telegramUserId:'',keep:'admin_wizards',executor:db}),/Telegram user ID is required/);
  assert.equal(db.calls.length,0);
});

test('pool-backed session clearing commits all deletions atomically',async()=>{
  const calls=[];
  const connection={
    async beginTransaction(){calls.push('begin');},
    async execute(sql,params){calls.push({sql,params});return [{affectedRows:1},[]];},
    async commit(){calls.push('commit');},
    async rollback(){calls.push('rollback');},
    release(){calls.push('release');}
  };
  const database={async getConnection(){calls.push('acquire');return connection;}};
  await clearAdminTextSessions({telegramUserId:'12345',keep:'admin_wizards',executor:database});
  assert.equal(calls[0],'acquire');
  assert.equal(calls[1],'begin');
  assert.equal(calls.filter(x=>typeof x==='object').length,13);
  assert.equal(calls.at(-2),'commit');
  assert.equal(calls.at(-1),'release');
});

test('pool-backed session clearing rolls back if one deletion fails',async()=>{
  const calls=[];
  const connection={
    async beginTransaction(){calls.push('begin');},
    async execute(sql){calls.push(sql);if(calls.filter(x=>typeof x==='string'&&x.startsWith('DELETE')).length===3)throw new Error('database unavailable');return [{affectedRows:1},[]];},
    async commit(){calls.push('commit');},
    async rollback(){calls.push('rollback');},
    release(){calls.push('release');}
  };
  const database={async getConnection(){return connection;}};
  await assert.rejects(clearAdminTextSessions({telegramUserId:'12345',keep:'admin_wizards',executor:database}),/database unavailable/);
  assert.ok(calls.includes('rollback'));
  assert.ok(calls.includes('release'));
  assert.ok(!calls.includes('commit'));
});
