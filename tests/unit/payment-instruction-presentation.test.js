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


test('invalid Telegram poster file id keeps the original photo and edits its caption',async()=>{
  let mediaCall=null,captionCall=null,replyCalls=0;
  const ctx={
    callbackQuery:{message:{message_id:123,photo:[{file_id:'campaign-banner'}]}},
    async editMessageMedia(...args){
      mediaCall=args;
      const error=new Error('Telegram rejected poster');
      error.response={error_code:400,description:'Bad Request: wrong file identifier/HTTP URL specified'};
      throw error;
    },
    async editMessageCaption(...args){captionCall=args;return 'caption-edited';},
    async reply(){replyCalls++;return 'text-sent';},
    async replyWithPhoto(){replyCalls++;return 'photo-sent';}
  };
  const result=await sendPaymentInstructions(ctx,order,'کمپین آزمایشی',987);
  assert.equal(result,'caption-edited');
  assert.equal(mediaCall[0].media,'telegram-card-poster');
  assert.match(captionCall[0],/شماره کارت/);
  assert.equal(captionCall[1].parse_mode,'HTML');
  assert.equal(captionCall[1].reply_markup.inline_keyboard[1][0].callback_data,'payment:cancel:42:987');
  assert.equal(replyCalls,0);
});

test('transient poster edit failure does not send a duplicate message',async()=>{
  let captionCalls=0,replyCalls=0;
  const ctx={
    callbackQuery:{message:{message_id:123,photo:[{file_id:'campaign-banner'}]}},
    async editMessageMedia(){throw new Error('network timeout');},
    async editMessageCaption(){captionCalls++;},
    async reply(){replyCalls++;},
    async replyWithPhoto(){replyCalls++;}
  };
  await assert.rejects(sendPaymentInstructions(ctx,order,'کمپین آزمایشی',987),/network timeout/);
  assert.equal(captionCalls,0);
  assert.equal(replyCalls,0);
});

test('payment poster and caption replace the campaign photo in the same message',async()=>{
  let mediaCall=null,replyCalls=0;
  const ctx={
    callbackQuery:{message:{message_id:123,photo:[{file_id:'campaign-banner'}]}},
    async editMessageMedia(...args){mediaCall=args;return 'edited';},
    async reply(){replyCalls++;},
    async replyWithPhoto(){replyCalls++;}
  };
  const result=await sendPaymentInstructions(ctx,order,'کمپین آزمایشی',987);
  assert.equal(result,'edited');
  assert.equal(mediaCall[0].type,'photo');
  assert.equal(mediaCall[0].media,'telegram-card-poster');
  assert.match(mediaCall[0].caption,/مبلغ دقیق: <code>۱٬۲۵۰٬۰۰۰<\/code> ریال/);
  assert.equal(mediaCall[1].reply_markup.inline_keyboard[1][0].callback_data,'payment:cancel:42:987');
  assert.equal(replyCalls,0);
});

test('a text campaign message is edited in place when Telegram cannot convert it to a photo',async()=>{
  let textCall=null,replyCalls=0;
  const ctx={
    callbackQuery:{message:{message_id:124,text:'جزئیات کمپین'}},
    async editMessageText(...args){textCall=args;return 'text-edited';},
    async reply(){replyCalls++;},
    async replyWithPhoto(){replyCalls++;}
  };
  const result=await sendPaymentInstructions(ctx,order,'کمپین آزمایشی',987);
  assert.equal(result,'text-edited');
  assert.match(textCall[0],/شماره کارت/);
  assert.equal(textCall[1].parse_mode,'HTML');
  assert.equal(replyCalls,0);
});

test('photo campaign without a payment poster keeps the original image and edits its caption',async()=>{
  let captionCall=null,replyCalls=0;
  const ctx={
    callbackQuery:{message:{message_id:125,photo:[{file_id:'campaign-banner'}]}},
    async editMessageCaption(...args){captionCall=args;return 'caption-edited';},
    async reply(){replyCalls++;}
  };
  const result=await sendPaymentInstructions(ctx,{...order,card_poster_file_id:null},'کمپین آزمایشی',987);
  assert.equal(result,'caption-edited');
  assert.match(captionCall[0],/شماره کارت/);
  assert.equal(replyCalls,0);
});

test('only the exact total amount and card number use HTML monospace code',()=>{
  const text=paymentInstructionText(order,'کمپین آزمایشی');
  assert.match(text,/مبلغ دقیق: <code>۱٬۲۵۰٬۰۰۰<\/code> ریال/);
  assert.match(text,/شماره کارت: <code>6037991234567890<\/code>/);
  assert.match(text,/قیمت هر کد: ۶۲۵٬۰۰۰ ریال/);
  assert.doesNotMatch(text,/قیمت هر کد: <code>/);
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
  assert.match(source,/ctx\.editMessageMedia\(/);
  assert.match(source,/ctx\.editMessageCaption\(/);
  assert.match(source,/ctx\.editMessageText\(/);
  assert.match(source,/ctx\.replyWithPhoto\(/);
});
