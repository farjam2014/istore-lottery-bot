import test from 'node:test';
import assert from 'node:assert/strict';
import {registrationKeyboard,userMenuKeyboard} from '../../src/bot/keyboards/user.keyboard.js';

test('registration button label changes without changing its callback',()=>{
  const b=registrationKeyboard({registrationButtonLabel:'عضویت'}).reply_markup.inline_keyboard[0][0];
  assert.equal(b.text,'عضویت');assert.equal(b.callback_data,'registration:start');
});
test('campaign button label changes without changing its callback or other menu buttons',()=>{
  const buttons=userMenuKeyboard({campaignsButtonLabel:'فهرست کمپین‌ها'}).reply_markup.inline_keyboard.flat();
  assert.equal(buttons[0].text,'فهرست کمپین‌ها');assert.equal(buttons[0].callback_data,'user:campaigns');
  assert.equal(buttons[1].text,'🎟 کدهای من');assert.equal(buttons[1].callback_data,'user:codes');
});
