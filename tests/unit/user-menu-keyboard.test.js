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

test('store button remains hidden by default and appears only when enabled',()=>{
  const defaults=userMenuKeyboard().reply_markup.inline_keyboard.flat();
  assert.equal(defaults.some(button=>button.callback_data==='user:store'),false);
  const enabled=userMenuKeyboard('🎁 کمپین‌ها',[],{store:'🛍 فروشگاه'},{enabled:{store:true},layout:{store:'full'}}).reply_markup.inline_keyboard.flat();
  const store=enabled.find(button=>button.callback_data==='user:store');
  assert.equal(store.text,'🛍 فروشگاه');
});

test('store button honors full-width and paired layout settings',()=>{
  const options={enabled:{store:true}};
  const paired=userMenuKeyboard('🎁 کمپین‌ها',[],{store:'🛍 فروشگاه'},{...options,layout:{store:'paired'}}).reply_markup.inline_keyboard;
  assert.deepEqual(paired[1].map(button=>button.callback_data),['user:store','user:codes']);
  const full=userMenuKeyboard('🎁 کمپین‌ها',[],{store:'🛍 فروشگاه'},{...options,layout:{store:'full'}}).reply_markup.inline_keyboard;
  assert.deepEqual(full[1].map(button=>button.callback_data),['user:store']);
});
