import test from 'node:test';
import assert from 'node:assert/strict';
import {createStoreProduct,listStoreProducts,updateStoreProduct} from '../../src/modules/store/store.service.js';
import {renderStorePhoto} from '../../src/bot/helpers/store-screen.js';
import {readFileSync} from 'node:fs';

test('store product list is category-scoped, active-only by default, and ordered',async()=>{
  let call;
  const db={async execute(sql,params){call={sql,params};return [[{id:1,category:'new_phone'}],[]];}};
  const rows=await listStoreProducts('new_phone',{executor:db});
  assert.equal(rows.length,1);
  assert.match(call.sql,/category=\? AND is_active=1 ORDER BY display_order,id/);
  assert.deepEqual(call.params,['new_phone']);
});
test('store product creation validates caption-safe fields and records audit metadata',async()=>{
  const calls=[];
  const product={id:7,category:'accessory',title:'شارژر',description:'توضیحات',telegram_file_id:'tg-file',is_active:1,display_order:1};
  const db={async execute(sql,params){calls.push({sql,params});if(sql.startsWith('SELECT COALESCE'))return [[{next_order:1}],[]];if(sql.startsWith('INSERT INTO store_products'))return [{insertId:7},[]];if(sql.startsWith('SELECT id,category'))return [[product],[]];return [{affectedRows:1},[]];}};
  const result=await createStoreProduct({category:'accessory',title:' شارژر ',description:' توضیحات ',telegramFileId:'tg-file',adminTelegramId:'12345',executor:db});
  assert.equal(result.id,7);
  assert.equal(calls.filter(x=>x.sql.startsWith('INSERT INTO admin_audit_log')).length,1);
  await assert.rejects(createStoreProduct({category:'accessory',title:'x'.repeat(151),description:'d',telegramFileId:'f',adminTelegramId:'12345',executor:db}),/عنوان محصول/);
  await assert.rejects(createStoreProduct({category:'accessory',title:'x',description:'d'.repeat(801),telegramFileId:'f',adminTelegramId:'12345',executor:db}),/توضیحات محصول/);
});
test('store product updates reject unsupported fields and excessive captions',async()=>{
  const db={async execute(sql){if(sql.startsWith('SELECT id,category'))return [[{id:2,category:'new_phone',title:'گوشی',description:'متن',telegram_file_id:'file',is_active:1}],[]];return [{affectedRows:1},[]];}};
  await assert.rejects(updateStoreProduct({id:2,field:'price',value:'10',adminTelegramId:'12345',executor:db}),/فیلد ویرایش/);
  await assert.rejects(updateStoreProduct({id:2,field:'description',value:'x'.repeat(801),adminTelegramId:'12345',executor:db}),/توضیحات محصول/);
});
test('store navigation edits the existing photo message and never sends a replacement photo',async()=>{
  const calls=[];
  const ctx={callbackQuery:{message:{message_id:991,photo:[{}]}},async editMessageMedia(media,options){calls.push({method:'editMessageMedia',messageId:this.callbackQuery.message.message_id,media,options});return 'edited';},async replyWithPhoto(){calls.push({method:'replyWithPhoto'});}};
  const result=await renderStorePhoto(ctx,'product-file','iPhone\n\nDetails',{reply_markup:{inline_keyboard:[]}});
  assert.equal(result,'edited');
  assert.equal(calls.length,1);
  assert.equal(calls[0].method,'editMessageMedia');
  assert.equal(calls[0].messageId,991);
  assert.equal(calls[0].media.media,'product-file');
});
test('first store entry from a text menu sends the configured poster once',async()=>{
  const calls=[];
  const ctx={callbackQuery:{message:{message_id:42,text:'menu'}},async replyWithPhoto(fileId,options){calls.push({fileId,options});return 'sent';}};
  const result=await renderStorePhoto(ctx,'store-poster','Store',{reply_markup:{inline_keyboard:[]}},{initial:true});
  assert.equal(result,'sent');
  assert.equal(calls.length,1);
  assert.equal(calls[0].fileId,'store-poster');
});
test('store flow refuses to replace a non-photo callback message after entry',async()=>{
  const ctx={callbackQuery:{message:{message_id:43,text:'unexpected'}},async replyWithPhoto(){assert.fail('must not send a second message');}};
  await assert.rejects(renderStorePhoto(ctx,'poster','caption',{reply_markup:{inline_keyboard:[]}}),/پیام فروشگاه تصویری نیست/);
});

test('store routes, administrator access checks, and catalog migration are registered',()=>{
  const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
  const registration=readFileSync(new URL('../../src/bot/register.js',import.meta.url),'utf8');
  const admin=readFileSync(new URL('../../src/bot/handlers/admin.handler.js',import.meta.url),'utf8');
  const migration=readFileSync(new URL('../../src/database/migrations/20261214_001_store_catalog.sql',import.meta.url),'utf8');
  assert.match(registration,/registerStoreHandlers\(bot\)/);
  assert.match(handler,/bot\.action\('user:store'/);
  assert.match(handler,/store:category:\(new_phone\|used_phone\|accessory\)/);
  assert.match(handler,/bot\.action\('admin:store:manage'/);
  assert.match(handler,/if\(!adminOnly\(ctx\)\)return denied\(ctx\)/);
  assert.match(admin,/admin:store:manage/);
  assert.match(admin,/storeHomePosterFileId/);
  assert.match(migration,/CREATE TABLE IF NOT EXISTS store_products/);
  assert.match(migration,/CREATE TABLE IF NOT EXISTS store_admin_sessions/);
  assert.match(migration,/ON DELETE CASCADE/);
});

test('store product changes roll back when the corresponding audit insert fails',async()=>{
  const state={began:false,committed:false,rolledBack:false,released:false};
  const product={id:3,category:'used_phone',title:'گوشی',description:'توضیحات',telegram_file_id:'file',is_active:1,display_order:1};
  const connection={
    async beginTransaction(){state.began=true;},
    async commit(){state.committed=true;},
    async rollback(){state.rolledBack=true;},
    release(){state.released=true;},
    async execute(sql){
      if(sql.startsWith('SELECT id,category'))return [[product],[]];
      if(sql.startsWith('INSERT INTO admin_audit_log'))throw new Error('audit insert failed');
      return [{affectedRows:1},[]];
    }
  };
  const db={async getConnection(){return connection;}};
  await assert.rejects(updateStoreProduct({id:3,field:'title',value:'عنوان جدید',adminTelegramId:'12345',executor:db}),/audit insert failed/);
  assert.deepEqual(state,{began:true,committed:false,rolledBack:true,released:true});
});
