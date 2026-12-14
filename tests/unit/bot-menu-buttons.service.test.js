import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeActorId} from '../../src/modules/bot-menu-buttons/bot-menu-buttons.service.js';

test('custom menu actor IDs accept numeric Telegram IDs from 5 through 20 digits',()=>{
  assert.equal(normalizeActorId('12345'),'12345');
  assert.equal(normalizeActorId('12345678901234567890'),'12345678901234567890');
});

test('custom menu actor IDs reject non-digits and values outside the supported length',()=>{
  for(const value of ['1234','123456789012345678901','12abc45','12 345','-12345','',null,undefined]){
    assert.throws(()=>normalizeActorId(value),{name:'TypeError',message:'شناسه مدیر معتبر نیست.'});
  }
});

import {userMenuKeyboard} from '../../src/bot/keyboards/user.keyboard.js';

test('all built-in user menu labels are configurable without changing callback identities',()=>{
  const labels={orders:'سفارش‌های من',codes:'کدهای اختصاصی',account:'پروفایل من',history:'تاریخچه حضور',discounts:'کدهای تخفیف',support:'ارتباط با ما'};
  const rows=userMenuKeyboard('کمپین‌ها',[],labels).reply_markup.inline_keyboard;
  const buttons=rows.flat();
  const byCallback=Object.fromEntries(buttons.map(button=>[button.callback_data,button.text]));
  assert.equal(byCallback['user:campaigns'],'کمپین‌ها');
  assert.equal(byCallback['user:orders'],labels.orders);
  assert.equal(byCallback['user:codes'],labels.codes);
  assert.equal(byCallback['user:account'],labels.account);
  assert.equal(byCallback['user:history'],labels.history);
  assert.equal(byCallback['user:discount-codes'],labels.discounts);
  assert.equal(byCallback['user:support'],labels.support);
});
