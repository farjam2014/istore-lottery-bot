import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const cases=[
  ['custom-button','../../src/bot/handlers/custom-button-admin.handler.js'],
  ['broadcast','../../src/bot/handlers/broadcast-admin.handler.js'],
  ['campaign broadcast','../../src/bot/handlers/campaign-broadcast.handler.js'],
  ['discount offer','../../src/bot/handlers/discount-admin.handler.js'],
  ['discount code search','../../src/bot/handlers/discount-code-search.handler.js'],
  ['storefront','../../src/modules/store/store-session.service.js']
];

test('replay-safe admin session upserts refresh updated_at before advancing last_update_id',()=>{
  for(const [name,path] of cases){
    const source=readFileSync(new URL(path,import.meta.url),'utf8');
    const refresh=source.indexOf('updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at)');
    const cursor=source.indexOf('last_update_id=GREATEST(last_update_id,VALUES(last_update_id))');
    assert.ok(refresh>=0, name+' session must refresh activity on a newer update');
    assert.ok(cursor>=0, name+' session must advance its replay cursor');
    assert.ok(refresh<cursor, name+' session must evaluate activity against the previous replay cursor');
  }
});
