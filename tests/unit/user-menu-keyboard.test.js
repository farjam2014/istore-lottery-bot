import test from 'node:test';
import assert from 'node:assert/strict';
import {userMenuKeyboard} from '../../src/bot/keyboards/user.keyboard.js';

test('custom menu buttons appear in the selected group in their configured order',()=>{
  const markup=userMenuKeyboard('🎁 کمپین‌ها',[
    {id:11,title:'اول زیر کمپین',placement:'after_lottery'},
    {id:21,title:'اول پایین',placement:'bottom'},
    {id:12,title:'دوم زیر کمپین',placement:'after_lottery'},
    {id:22,title:'دوم پایین',placement:'bottom'}
  ]).reply_markup.inline_keyboard;
  const labels=markup.map(row=>row.map(button=>button.text));
  assert.deepEqual(labels.slice(0,3),[['🎁 کمپین‌ها'],['اول زیر کمپین'],['دوم زیر کمپین']]);
  assert.deepEqual(labels.slice(-3),[['💬 پشتیبانی'],['اول پایین'],['دوم پایین']]);
});

test('existing custom buttons without placement remain under the campaigns button',()=>{
  const markup=userMenuKeyboard('🎁 کمپین‌ها',[{id:1,title:'کلید قبلی'}]).reply_markup.inline_keyboard;
  assert.deepEqual(markup[1].map(button=>button.text),['کلید قبلی']);
});
