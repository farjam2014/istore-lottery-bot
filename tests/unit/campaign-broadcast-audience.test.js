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
