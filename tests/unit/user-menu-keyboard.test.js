import test from 'node:test';
import assert from 'node:assert/strict';
import {userMenuKeyboard} from '../../src/bot/keyboards/user.keyboard.js';

test('custom menu buttons are grouped in their configured positions',()=>{
  const keyboard=userMenuKeyboard('🎁 کمپین‌ها',[
    {id:1,title:'دکمه اول',placement:'after_lottery'},
    {id:2,title:'دکمه پایین اول',placement:'bottom'},
    {id:3,title:'دکمه دوم',placement:'after_lottery'},
    {id:4,title:'دکمه پایین دوم',placement:'bottom'}
  ]).reply_markup.inline_keyboard;
  const labels=keyboard.map(row=>row.map(button=>button.text));
  assert.deepEqual(labels[0],['🎁 کمپین‌ها']);
  assert.deepEqual(labels[1],['دکمه اول']);
  assert.deepEqual(labels[2],['دکمه دوم']);
  assert.deepEqual(labels[labels.length-3],['💬 پشتیبانی']);
  assert.deepEqual(labels.at(-2),['دکمه پایین اول']);
  assert.deepEqual(labels.at(-1),['دکمه پایین دوم']);
});
