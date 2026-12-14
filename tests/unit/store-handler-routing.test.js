import test from 'node:test';
import assert from 'node:assert/strict';
import {Telegraf,Telegram} from 'telegraf';
import {pool} from '../../src/database/pool.js';
import {privateChatOnly} from '../../src/bot/middleware/private-chat.js';
import {registerStoreHandlers} from '../../src/bot/handlers/store.handler.js';

const BOT_INFO={id:999999,is_bot:true,first_name:'Store test bot',username:'store_test_bot'};
const originalCallApi=Telegram.prototype.callApi;

test.afterEach(()=>{Telegram.prototype.callApi=originalCallApi;});

function testBot(){
  const bot=new Telegraf('123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghi');
  const apiCalls=[];
  bot.botInfo=BOT_INFO;
  Telegram.prototype.callApi=async function(method,payload){apiCalls.push({method,payload});return {message_id:900,chat:{id:payload.chat_id,type:'private'}};};
  bot.catch(error=>{throw error;});
  bot.use(privateChatOnly);
  registerStoreHandlers(bot);
  return {bot,apiCalls};
}

function callbackUpdate(userId,data,{chatType='private',updateId=1001}={}){
  return {
    update_id:updateId,
    callback_query:{
      id:'callback-'+userId+'-'+updateId,
      from:{id:userId,is_bot:false,first_name:'Handler test'},
      chat_instance:'chat-instance-'+userId,
      message:{
        message_id:77,
        date:1700000000,
        chat:{id:userId,type:chatType},
        text:'menu'
      },
      data
    }
  };
}

function textUpdate(userId,text,{chatType='private',updateId=1001}={}){
  return {update_id:updateId,message:{message_id:88,date:1700000000,chat:{id:userId,type:chatType},from:{id:userId,is_bot:false,first_name:'Handler test'},text}};
}

function photoUpdate(userId,fileId,{chatType='private',updateId=1001}={}){
  return {update_id:updateId,message:{message_id:89,date:1700000000,chat:{id:userId,type:chatType},from:{id:userId,is_bot:false,first_name:'Handler test'},photo:[{file_id:fileId,file_unique_id:'unique-'+fileId,width:640,height:480}]}};
}

async function withFakePool({execute,getConnection},work){
  const originals={execute:pool.execute,getConnection:pool.getConnection};
  pool.execute=execute;
  if(getConnection)pool.getConnection=getConnection;
  try{return await work();}
  finally{pool.execute=originals.execute;pool.getConnection=originals.getConnection;}
}

function fakeConnection(dbCalls){
  return {
    async beginTransaction(){dbCalls.push({kind:'begin'});},
    async commit(){dbCalls.push({kind:'commit'});},
    async rollback(){dbCalls.push({kind:'rollback'});},
    release(){dbCalls.push({kind:'release'});},
    async execute(sql,params=[]){
      dbCalls.push({kind:'execute',sql,params});
      if(sql.startsWith('DELETE FROM store_admin_sessions'))return [{affectedRows:1},[]];
      if(sql.startsWith('INSERT INTO bot_settings'))return [{affectedRows:1},[]];
      if(sql.startsWith('INSERT INTO admin_audit_log'))return [{affectedRows:1},[]];
      throw new Error('Unexpected transaction SQL: '+sql);
    }
  };
}

function sessionDb({step,lastUpdateId=1000}){
  const dbCalls=[];
  const connection=fakeConnection(dbCalls);
  return {
    dbCalls,
    execute:async(sql,params=[])=>{
      dbCalls.push({kind:'execute',sql,params});
      if(sql.startsWith('SELECT role,is_active,display_name FROM admin_users WHERE telegram_user_id=?')){
        return [[{role:'store_manager',is_active:1,display_name:'Store manager'}],[]];
      }
      if(sql.startsWith('SELECT step,category_id,product_id,payload,last_update_id,updated_at')){
        return [[{step,category_id:null,product_id:null,payload:{},last_update_id:lastUpdateId,updated_at:'2026-12-14 12:00:00',expired:0}],[]];
      }
      throw new Error('Unexpected SQL in session update test: '+sql);
    },
    getConnection:async()=>connection
  };
}

test('Telegraf handleUpdate routes storefront management callback for a store_manager in private chat',async()=>{
  const {bot,apiCalls}=testBot();
  await withFakePool({execute:async(sql,params=[])=>{
    if(sql.startsWith('SELECT role,is_active,display_name FROM admin_users WHERE telegram_user_id=?')){
      assert.deepEqual(params,['12345001']);
      return [[{role:'store_manager',is_active:1,display_name:'Store manager'}],[]];
    }
    if(sql.startsWith('SELECT id,parent_id,title,description,poster_file_id,poster_caption,is_active,display_order FROM store_categories'))return [[],[]];
    if(sql.startsWith('SELECT setting_key,setting_value FROM bot_settings WHERE setting_key IN ('))return [[],[]];
    throw new Error('Unexpected SQL in storefront admin test: '+sql);
  }},async()=>{
    await bot.handleUpdate(callbackUpdate(12345001,'admin:store:manage'));
    const answer=apiCalls.find(call=>call.method==='answerCallbackQuery');
    const edit=apiCalls.find(call=>call.method==='editMessageText');
    assert.ok(answer,'Telegraf should acknowledge the callback update.');
    assert.ok(edit,'Telegraf should route the callback to the registered store handler.');
    assert.match(edit.payload.text,/مدیریت فروشگاه/);
    const callbackData=edit.payload.reply_markup.inline_keyboard.flat().map(button=>button.callback_data);
    assert.ok(callbackData.includes('admin:store:create-category:root'));
    assert.ok(callbackData.includes('admin:store:installments-toggle'));
    assert.ok(callbackData.includes('admin:store:posters'));
  });
});

test('Telegraf handleUpdate denies finance_manager storefront callback before state-changing Telegram calls',async()=>{
  const {bot,apiCalls}=testBot();
  await withFakePool({execute:async(sql,params=[])=>{
    if(sql.startsWith('SELECT role,is_active,display_name FROM admin_users WHERE telegram_user_id=?')){
      assert.deepEqual(params,['12345002']);
      return [[{role:'finance_manager',is_active:1,display_name:'Finance manager'}],[]];
    }
    throw new Error('Unexpected SQL after denied storefront authorization: '+sql);
  }},async()=>{
    await bot.handleUpdate(callbackUpdate(12345002,'admin:store:manage'));
    const answer=apiCalls.find(call=>call.method==='answerCallbackQuery');
    assert.ok(answer);
    assert.match(answer.payload.text,/مدیر فروشگاه یا مدیر کل/);
    assert.equal(answer.payload.show_alert,true);
    assert.equal(apiCalls.some(call=>call.method==='editMessageText'),false);
    assert.equal(apiCalls.some(call=>call.method==='sendMessage'),false);
  });
});

test('Telegraf handleUpdate fails closed for public storefront callback when menu and poster are absent',async()=>{
  const {bot,apiCalls}=testBot();
  await withFakePool({execute:async(sql)=>{
    if(sql.startsWith('SELECT setting_key,setting_value FROM bot_settings WHERE setting_key IN ('))return [[],[]];
    throw new Error('Unexpected SQL in disabled storefront test: '+sql);
  }},async()=>{
    await bot.handleUpdate(callbackUpdate(12345003,'user:store'));
    const answer=apiCalls.find(call=>call.method==='answerCallbackQuery');
    assert.ok(answer);
    assert.match(answer.payload.text,/فروشگاه در حال حاضر غیرفعال است/);
    assert.equal(answer.payload.extra.show_alert,true);
    assert.equal(apiCalls.some(call=>call.method==='editMessageText'),false);
    assert.equal(apiCalls.some(call=>call.method==='sendMessage'),false);
  });
});

test('Telegraf handleUpdate processes a private text message through the registered store session handler',async()=>{
  const {bot,apiCalls}=testBot();
  const db=sessionDb({step:'store_home_poster_caption'});
  await withFakePool(db,async()=>{
    await bot.handleUpdate(textUpdate(12345004,'کپشن جدید فروشگاه',{updateId:1001}));
    const send=apiCalls.find(call=>call.method==='sendMessage');
    assert.ok(send,'Private text update should reach the store text handler and send confirmation.');
    assert.match(send.payload.text,/کپشن پوستر اصلی فروشگاه ذخیره شد/);
    assert.ok(db.dbCalls.some(call=>call.sql?.startsWith('INSERT INTO bot_settings')&&call.params[0]==='store_home_poster_caption'&&call.params[1]==='کپشن جدید فروشگاه'));
    assert.ok(db.dbCalls.some(call=>call.sql?.startsWith('DELETE FROM store_admin_sessions')));
    assert.ok(db.dbCalls.some(call=>call.kind==='commit'));
  });
});

test('Telegraf handleUpdate processes a private photo update through the registered store session handler',async()=>{
  const {bot,apiCalls}=testBot();
  const db=sessionDb({step:'store_home_poster_photo'});
  await withFakePool(db,async()=>{
    await bot.handleUpdate(photoUpdate(12345005,'telegram-file-123',{updateId:1001}));
    const send=apiCalls.find(call=>call.method==='sendMessage');
    assert.ok(send,'Private photo update should reach the store photo handler and send confirmation.');
    assert.match(send.payload.text,/تصویر پوستر اصلی فروشگاه ذخیره شد/);
    assert.ok(db.dbCalls.some(call=>call.sql?.startsWith('INSERT INTO bot_settings')&&call.params[0]==='store_home_poster_file_id'&&call.params[1]==='telegram-file-123'));
    assert.ok(db.dbCalls.some(call=>call.sql?.startsWith('DELETE FROM store_admin_sessions')));
    assert.ok(db.dbCalls.some(call=>call.kind==='commit'));
  });
});

test('privateChatOnly rejects group updates before the registered store session handler',async()=>{
  const {bot,apiCalls}=testBot();
  const db=sessionDb({step:'store_home_poster_caption'});
  await withFakePool(db,async()=>{
    await bot.handleUpdate(textUpdate(12345006,'این متن نباید پردازش شود',{chatType:'group',updateId:1001}));
    const send=apiCalls.find(call=>call.method==='sendMessage');
    assert.ok(send);
    assert.match(send.payload.text,/فقط در گفت‌وگوی خصوصی/);
    assert.equal(db.dbCalls.some(call=>call.sql?.startsWith('SELECT step,category_id,product_id,payload,last_update_id')),false);
    assert.equal(db.dbCalls.some(call=>call.sql?.startsWith('INSERT INTO bot_settings')),false);
  });
});
