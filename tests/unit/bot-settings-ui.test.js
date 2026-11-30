import test from 'node:test';
import assert from 'node:assert/strict';
import {registrationKeyboard,registrationStartKeyboard,userMenuKeyboard} from '../../src/bot/keyboards/user.keyboard.js';

test('registration button label changes without changing its callback',()=>{
  const b=registrationKeyboard({registrationButtonLabel:'عضویت'}).reply_markup.inline_keyboard[0][0];
  assert.equal(b.text,'عضویت');assert.equal(b.callback_data,'registration:start');
});
test('campaign button label changes without changing its callback or other menu buttons',()=>{
  const buttons=userMenuKeyboard({campaignsButtonLabel:'فهرست کمپین‌ها'}).reply_markup.inline_keyboard.flat();
  assert.equal(buttons[0].text,'فهرست کمپین‌ها');assert.equal(buttons[0].callback_data,'user:campaigns');
  assert.equal(buttons[1].text,'🎟 کدهای من');assert.equal(buttons[1].callback_data,'user:codes');
});

import {screenWithPoster,screenWithoutPoster} from '../../src/bot/helpers/poster-screen.js';

test('campaign pagination edits an existing poster message instead of sending duplicate photos',async()=>{
  const calls=[];
  const ctx={callbackQuery:{message:{photo:[{}]}},async editMessageMedia(media,extra){calls.push({media,extra});return 'edited';},async replyWithPhoto(){calls.push('reply');}};
  const result=await screenWithPoster(ctx,'file-1','کپشن', {reply_markup:{inline_keyboard:[]}});
  assert.equal(result,'edited');assert.equal(calls.length,1);assert.equal(calls[0].media.media,'file-1');
});

test('switching from a text screen to a poster removes the old screen before sending the photo',async()=>{
  const calls=[];
  const ctx={callbackQuery:{message:{text:'old'}},async deleteMessage(){calls.push('delete');},async replyWithPhoto(){calls.push('photo');return 'sent';}};
  const result=await screenWithPoster(ctx,'file-2','caption',{reply_markup:{inline_keyboard:[]}});
  assert.equal(result,'sent');assert.deepEqual(calls,['delete','photo']);
});

test('removing a poster replaces the photo screen with text',async()=>{
  const calls=[];
  const ctx={callbackQuery:{message:{photo:[{}]}},async deleteMessage(){calls.push('delete');},async reply(text){calls.push(text);return 'sent';}};
  const result=await screenWithoutPoster(ctx,'plain text',{reply_markup:{inline_keyboard:[]}},async()=>{throw new Error('wrong path');});
  assert.equal(result,'sent');assert.deepEqual(calls,['delete','plain text']);
});

test('registration reply keyboard uses the configured registration label too',()=>{
  const keyboard=registrationStartKeyboard({registrationButtonLabel:'شروع عضویت'});
  assert.equal(keyboard.reply_markup.keyboard[0][0],'شروع عضویت');
});
