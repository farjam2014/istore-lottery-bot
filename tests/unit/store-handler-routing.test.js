import test from 'node:test';
import assert from 'node:assert/strict';
import {Telegraf} from 'telegraf';
import {pool} from '../../src/database/pool.js';
import {registerStoreHandlers} from '../../src/bot/handlers/store.handler.js';

function testBot(){
  const bot=new Telegraf('123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghi');
  const apiCalls=[];
  bot.telegram={
    async getMe(){return {id:999999,is_bot:true,first_name:'Test Bot',username:'test_store_handler_bot'};},
    async answerCbQuery(id,text,extra){apiCalls.push({method:'answerCallbackQuery',payload:{id,text,...extra}});return true;},
    async editMessageText(chatId,messageId,inlineMessageId,text,extra){apiCalls.push({method:'editMessageText',payload:{chatId,messageId,inlineMessageId,text,...extra}});return true;},
    async sendMessage(chatId,text,extra){apiCalls.push({method:'sendMessage',payload:{chatId,text,...extra}});return true;}
  };
  registerStoreHandlers(bot);
  return {bot,apiCalls};
}

function callbackUpdate(userId,data){
  return {
    update_id:1001,
    callback_query:{
      id:'callback-'+userId,
      from:{id:userId,is_bot:false,first_name:'Handler test'},
      chat_instance:'chat-instance-'+userId,
      message:{
        message_id:77,
        date:1700000000,
        chat:{id:userId,type:'private'},
        text:'menu'
      },
      data
    }
  };
}

async function withFakePoolExecute(execute,work){
  const hadOwn=Object.hasOwn(pool,'execute');
  const original=pool.execute;
  pool.execute=execute;
  try{return await work();}
  finally{
    if(hadOwn)pool.execute=original;
    else delete pool.execute;
  }
}

test('Telegraf handleUpdate routes the storefront admin callback for a store_manager',async()=>{
  const {bot,apiCalls}=testBot();
  await withFakePoolExecute(async(sql,params)=>{
    if(sql.startsWith('SELECT role,is_active,display_name FROM admin_users WHERE telegram_user_id=?')){
      assert.deepEqual(params,['12345001']);
      return [[{role:'store_manager',is_active:1,display_name:'Store manager'}],[]];
    }
    if(sql.startsWith('SELECT id,parent_id,title,description,poster_file_id,poster_caption,is_active,display_order FROM store_categories')){
      return [[],[]];
    }
    if(sql.startsWith('SELECT setting_key,setting_value FROM bot_settings WHERE setting_key IN (')){
      return [[],[]];
    }
    throw new Error('Unexpected SQL in storefront handler test: '+sql);
  },async()=>{
    await bot.handleUpdate(callbackUpdate(12345001,'admin:store:manage'));
    const answer=apiCalls.find(call=>call.method==='answerCallbackQuery');
    const edit=apiCalls.find(call=>call.method==='editMessageText');
    assert.ok(answer,'Telegraf should acknowledge the callback.');
    assert.ok(edit,'The registered handler should render the store admin menu.');
    assert.match(edit.payload.text,/مدیریت فروشگاه/);
    const callbackData=edit.payload.reply_markup.inline_keyboard.flat().map(button=>button.callback_data);
    assert.ok(callbackData.includes('admin:store:create-category:root'));
    assert.ok(callbackData.includes('admin:store:installments-toggle'));
    assert.ok(callbackData.includes('admin:store:posters'));
  });
});

test('Telegraf handleUpdate denies a finance_manager before rendering or changing storefront state',async()=>{
  const {bot,apiCalls}=testBot();
  await withFakePoolExecute(async(sql,params)=>{
    if(sql.startsWith('SELECT role,is_active,display_name FROM admin_users WHERE telegram_user_id=?')){
      assert.deepEqual(params,['12345002']);
      return [[{role:'finance_manager',is_active:1,display_name:'Finance manager'}],[]];
    }
    throw new Error('Unexpected SQL after denied storefront authorization: '+sql);
  },async()=>{
    await bot.handleUpdate(callbackUpdate(12345002,'admin:store:manage'));
    const answer=apiCalls.find(call=>call.method==='answerCallbackQuery');
    assert.ok(answer,'The denied callback must be acknowledged.');
    assert.match(answer.payload.text,/مدیر فروشگاه یا مدیر کل/);
    assert.equal(answer.payload.show_alert,true);
    assert.equal(apiCalls.some(call=>call.method==='editMessageText'),false);
    assert.equal(apiCalls.some(call=>call.method==='sendMessage'),false);
  });
});

test('Telegraf handleUpdate fails closed for a public storefront callback when menu and poster are absent',async()=>{
  const {bot,apiCalls}=testBot();
  await withFakePoolExecute(async(sql)=>{
    if(sql.startsWith('SELECT setting_key,setting_value FROM bot_settings WHERE setting_key IN ('))return [[],[]];
    throw new Error('Unexpected SQL in disabled storefront test: '+sql);
  },async()=>{
    await bot.handleUpdate(callbackUpdate(12345003,'user:store'));
    const answer=apiCalls.find(call=>call.method==='answerCallbackQuery');
    assert.ok(answer,'The disabled storefront callback must be acknowledged.');
    assert.match(answer.payload.text,/فروشگاه در حال حاضر غیرفعال است/);
    assert.equal(answer.payload.show_alert,true);
    assert.equal(apiCalls.some(call=>call.method==='editMessageText'),false);
    assert.equal(apiCalls.some(call=>call.method==='sendMessage'),false);
  });
});
