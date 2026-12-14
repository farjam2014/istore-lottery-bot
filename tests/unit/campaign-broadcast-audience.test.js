import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');

test('campaign broadcasts target active eligible entries only, never unpaid pending-payment entries',()=>{
  const sources=[
    read('../../src/modules/broadcast/campaign-broadcast.service.js'),
    read('../../src/modules/broadcast/broadcast.service.js'),
    read('../../src/bot/handlers/campaign-broadcast.handler.js')
  ];
  for(const source of sources){
    assert.match(source,/e\.status='eligible'/);
    assert.doesNotMatch(source,/e\.status IN \('eligible','pending_payment'\)/);
  }
});

test('discount offer copy does not imply a marketing opt-in gate that is not implemented',()=>{
  const source=read('../../src/modules/discounts/discount.service.js');
  assert.doesNotMatch(source,/دریافت پیام تبلیغاتی را فعال کرده باشد/);
  assert.match(source,/شرکت‌کننده فعال و غیر برنده‌ای در این کمپین پیدا نشد/);
});

test('campaign managers with campaign.write can use targeted messaging without generic broadcast access',()=>{
  const campaignHandler=read('../../src/bot/handlers/campaign-broadcast.handler.js');
  const adminHandler=read('../../src/bot/handlers/admin.handler.js');
  const genericBroadcast=read('../../src/bot/handlers/broadcast-admin.handler.js');
  assert.match(campaignHandler,/await hasPermission\(ctx\.from\.id,'campaign\.write'\)/);
  assert.doesNotMatch(campaignHandler,/if\(!allowed\(ctx\)\)/);
  assert.doesNotMatch(campaignHandler,/isConfiguredSuperAdmin/);
  assert.match(adminHandler,/allow\('campaign\.write'\).*admin:message-center:targeted/);
  assert.doesNotMatch(genericBroadcast,/isConfiguredSuperAdmin/);
  assert.ok(genericBroadcast.includes("hasPermission(ctx.from.id,'*')"));
  assert.match(genericBroadcast,/async function canAccessJob/);
  assert.match(genericBroadcast,/hasPermission\(ctx\.from\.id,'campaign\.write'\)/);
  assert.match(genericBroadcast,/String\(job\.created_by\)===String\(ctx\.from\.id\)/);
  assert.match(genericBroadcast,/canAccessJob\(ctx,id\)/);
  assert.doesNotMatch(genericBroadcast,/دارای رضایت/);
  const broadcastService=read('../../src/modules/broadcast/broadcast.service.js');
  assert.match(broadcastService,/فقط سازنده دارای مجوز یا سوپرادمین/);
  assert.match(broadcastService,/ارسال همگانی فقط توسط مدیر کل/);
  assert.match(broadcastService,/مدیریت ارسال همگانی فقط در اختیار مدیر کل/);
  assert.match(genericBroadcast,/marketing:'بازاریابی کمپین'/);
});
