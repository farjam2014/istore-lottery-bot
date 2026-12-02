import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {paymentInstructionKeyboard,paymentInstructionText,sendPaymentInstructions} from '../../src/bot/handlers/payment.handler.js';

const order={
  id:42,
  payment_reference:'ISTPAY-ABC123',
  amount:1250000,
  requested_code_count:2,
  bank_name:'بانک نمونه',
  card_number:'6037991234567890',
  card_holder:'نام صاحب کارت',
  payment_instructions:'توضیح پرداخت',
  card_poster_file_id:'telegram-card-poster'
};


test('invalid Telegram poster file id falls back to text payment instructions',async()=>{
  let textCall=null;
  const ctx={
    async replyWithPhoto(){
      const error=new Error('Telegram rejected poster');
      error.response={error_code:400,description:'Bad Request: wrong file identifier/HTTP URL specified'};
      throw error;
    },
    async reply(...args){textCall=args;return 'text-sent';}
  };
  const result=await sendPaymentInstructions(ctx,order,'کمپین آزمایشی',987);
  assert.equal(result,'text-sent');
  assert.ok(textCall);
  assert.match(textCall[0],/شماره کارت/);
  assert.equal(textCall[1].parse_mode,'HTML');
  assert.equal(textCall[1].reply_markup.inline_keyboard[1][0].callback_data,'payment:cancel:42:987');
});

test('transient poster delivery failure does not trigger a duplicate text message',async()=>{
  let textCalls=0;
  const ctx={
    async replyWithPhoto(){throw new Error('network timeout');},
    async reply(){textCalls++;return 'text-sent';}
  };
  await assert.rejects(sendPaymentInstructions(ctx,order,'کمپین آزمایشی',987),/network timeout/);
  assert.equal(textCalls,0);
});

test('payment instructions render exact amount and card number as HTML monospace code',()=>{
  const text=paymentInstructionText(order,'کمپین آزمایشی');
  assert.match(text,/مبلغ دقیق: <code>۱٬۲۵۰٬۰۰۰<\/code> ریال/);
  assert.match(text,/شماره کارت: <code>6037991234567890<\/code>/);
  assert.match(text,/قیمت هر کد: <code>۶۲۵٬۰۰۰<\/code> ریال/);
});

test('payment instructions escape dynamic HTML values',()=>{
  const text=paymentInstructionText({...order,bank_name:'<bank>',card_holder:'A&B'},'<campaign>');
  assert.match(text,/&lt;campaign&gt;/);
  assert.match(text,/&lt;bank&gt;/);
  assert.match(text,/A&amp;B/);
});

test('payment keyboard has two copy-text buttons side by side and cancel below',()=>{
  const keyboard=paymentInstructionKeyboard(order,987).reply_markup.inline_keyboard;
  assert.equal(keyboard.length,2);
  assert.equal(keyboard[0].length,2);
  assert.deepEqual(keyboard[0][0].copy_text,{text:'1250000'});
  assert.deepEqual(keyboard[0][1].copy_text,{text:'6037991234567890'});
  assert.equal(keyboard[0][0].text,'💷 کپی مبلغ');
  assert.equal(keyboard[0][1].text,'💳 کپی شماره کارت');
  assert.equal(keyboard[1].length,1);
  assert.equal(keyboard[1][0].callback_data,'payment:cancel:42:987');
});

test('initial payment and receipt retry use the same poster-aware instruction sender',()=>{
  const source=readFileSync(new URL('../../src/bot/handlers/payment.handler.js',import.meta.url),'utf8');
  assert.match(source,/sendPaymentInstructions\(ctx,o,r\.campaignTitle,updateId\)/);
  assert.match(source,/sendPaymentInstructions\(ctx,o,o\.campaign_title,updateId\)/);
  assert.match(source,/if\(order\.card_poster_file_id\)\s*\{\s*const caption=paymentPhotoCaption[\s\S]*?try\s*\{\s*return await ctx\.replyWithPhoto/);
  assert.match(source,/return ctx\.reply\(paymentInstructionText\(order,campaignTitle\),\{parse_mode:'HTML',reply_markup:keyboard\.reply_markup\}\)/);
});
