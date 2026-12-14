import test from 'node:test';
import assert from 'node:assert/strict';
import {registrationKeyboard,userMenuKeyboard} from '../../src/bot/keyboards/user.keyboard.js';
import {screenWithPoster,screenWithoutPoster} from '../../src/bot/helpers/poster-screen.js';
import {showUserSection} from '../../src/bot/helpers/user-section-screen.js';

test('registration keyboard retains its existing callback',()=>{
  const b=registrationKeyboard().reply_markup.inline_keyboard[0][0];
  assert.equal(b.text,'ثبت‌نام');assert.equal(b.callback_data,'registration:start');
});
test('campaign menu label is configurable and featured above user menu actions',()=>{
  const defaults=userMenuKeyboard().reply_markup.inline_keyboard;
  assert.equal(defaults.length,5);
  assert.equal(defaults[0].length,1);
  assert.equal(defaults[0][0].text,'🎁 کمپین‌ها');
  assert.equal(defaults[0][0].callback_data,'user:campaigns');
  assert.deepEqual(defaults.slice(1).map(row=>row.length),[2,2,1,1]);
  const buttons=userMenuKeyboard('🎟 شرکت در قرعه‌کشی').reply_markup.inline_keyboard;
  assert.equal(buttons[0][0].text,'🎟 شرکت در قرعه‌کشی');
  assert.equal(buttons[0][0].callback_data,'user:campaigns');
  assert.deepEqual(buttons.slice(1).flat().map(button=>button.callback_data),[
    'user:codes','user:orders','user:history','user:account','user:discount-codes','user:support'
  ]);
});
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

test('user section entry uses its poster and default caption when no custom caption exists',async()=>{
  const calls=[];
  const ctx={async replyWithPhoto(fileId,options){calls.push({fileId,options});return 'photo';}};
  const keyboard={reply_markup:{inline_keyboard:[]}};
  const result=await showUserSection(ctx,'orders','متن پویای صفحه',keyboard,async()=>{throw new Error('text fallback should not run');},async()=>({ordersPosterFileId:'orders-file',ordersPosterCaption:null}));
  assert.equal(result,'photo');
  assert.equal(calls[0].fileId,'orders-file');
  assert.match(calls[0].options.caption,/سفارش‌های شما/);
  assert.equal(calls[0].options.reply_markup,keyboard.reply_markup);
});

test('user section entry uses a custom caption and falls back to text when poster is absent',async()=>{
  const calls=[];
  const ctx={async replyWithPhoto(fileId,options){calls.push('photo');}};
  const keyboard={reply_markup:{inline_keyboard:[]}};
  const custom=await showUserSection(ctx,'support','متن صفحه',keyboard,async()=>{throw new Error('text fallback should not run');},async()=>({supportPosterFileId:'support-file',supportPosterCaption:'کپشن اختصاصی'}));
  assert.equal(custom,undefined);
  assert.equal(calls[0],'photo');
  let fallback;
  const textResult=await showUserSection(ctx,'support','متن صفحه',keyboard,async(...args)=>{fallback=args;return 'text';},async()=>({supportPosterFileId:null,supportPosterCaption:null}));
  assert.equal(textResult,'text');
  assert.equal(fallback[1],'متن صفحه');
  assert.equal(fallback[2],keyboard);
});

test('entering a section without a poster removes the previous photo screen',async()=>{
  const calls=[];
  const ctx={callbackQuery:{message:{photo:[{}]}},async deleteMessage(){calls.push('delete');},async reply(text,keyboard){calls.push({text,keyboard});return 'text';}};
  const keyboard={reply_markup:{inline_keyboard:[]}};
  const result=await showUserSection(ctx,'history','متن سوابق',keyboard,async(...args)=>{throw new Error('screenReply should be delegated');},async()=>({historyPosterFileId:null,historyPosterCaption:null}));
  assert.equal(result,'text');
  assert.equal(calls[0],'delete');
  assert.equal(calls[1].text,'متن سوابق');
});


test('user menu visibility and layout settings preserve fixed callbacks and pair enabled buttons dynamically',()=>{
  const rows=userMenuKeyboard('کمپین‌ها',[],{}, {enabled:{campaigns:false,codes:true,orders:true,history:false,account:true,discounts:true,support:true},layout:{codes:'paired',orders:'paired',account:'full',discounts:'paired',support:'paired'}}).reply_markup.inline_keyboard;
  assert.deepEqual(rows.map(row=>row.length),[2,1,2]);
  assert.deepEqual(rows.flat().map(button=>button.callback_data),['user:codes','user:orders','user:account','user:discount-codes','user:support']);
});
