import test from 'node:test';
import assert from 'node:assert/strict';
import {BOT_SETTING_KEYS,getBotSettings,setBotSetting,validateBotSetting} from '../../src/modules/bot-settings/bot-settings.service.js';

test('bot poster settings default to no configured images or captions',async()=>{
  const settings=await getBotSettings({async execute(){return [[],[]];}});
  assert.equal(settings.startPosterFileId,null);
  assert.equal(settings.startPosterCaption,null);
  assert.equal(settings.homeMenuPosterFileId,null);
  assert.equal(settings.homeMenuPosterCaption,null);
  assert.equal(settings.campaignsListPosterFileId,null);
  assert.equal(settings.campaignsListPosterCaption,null);
  assert.equal(settings.campaignsMenuButtonText,'🎁 کمپین‌ها');
});
test('stored poster values override only their matching defaults',async()=>{
  const db={async execute(){return [[
    {setting_key:BOT_SETTING_KEYS.startPosterFileId,setting_value:'file-id'},
    {setting_key:BOT_SETTING_KEYS.campaignsListPosterCaption,setting_value:'کپشن فهرست'}
  ],[]];}};
  const s=await getBotSettings(db);
  assert.equal(s.startPosterFileId,'file-id');
  assert.equal(s.campaignsListPosterCaption,'کپشن فهرست');
  assert.equal(s.homeMenuPosterFileId,null);
});
test('campaign menu button text is trimmed and limited to 64 characters',()=>{
  assert.equal(validateBotSetting(BOT_SETTING_KEYS.campaignsMenuButtonText,'  شرکت در قرعه‌کشی  '),'شرکت در قرعه‌کشی');
  assert.equal([...validateBotSetting(BOT_SETTING_KEYS.campaignsMenuButtonText,'🎁'.repeat(64))].length,64);
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.campaignsMenuButtonText,'   '),/۱ تا ۶۴/);
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.campaignsMenuButtonText,'x'.repeat(65)),/۱ تا ۶۴/);
});
test('clearing campaigns menu button label restores the default',async()=>{
  const settings=await getBotSettings({async execute(){return [[{setting_key:BOT_SETTING_KEYS.campaignsMenuButtonText,setting_value:null}],[]];}});
  assert.equal(settings.campaignsMenuButtonText,'🎁 کمپین‌ها');
});
test('poster captions enforce Telegram 1024-character limit',()=>{
  assert.equal(validateBotSetting(BOT_SETTING_KEYS.startPosterCaption,'x'.repeat(1024)).length,1024);
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.startPosterCaption,'x'.repeat(1025)),/۱۰۲۴/);
});
test('poster file IDs must be non-empty and bounded',()=>{
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.startPosterFileId,''),/شناسه تصویر/);
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.homeMenuPosterFileId,'x'.repeat(256)),/شناسه تصویر/);
});
test('unknown keys are rejected before database writes',async()=>{
  let calls=0;const db={async execute(){calls++;return [{affectedRows:1},[]];}};
  await assert.rejects(setBotSetting({key:'other',value:'x',adminTelegramId:'12345',executor:db}),/معتبر نیست/);
  assert.equal(calls,0);
});
test('updates persist the value and append an audit event',async()=>{
  const calls=[],db={async execute(sql,params){calls.push({sql,params});return [{affectedRows:1},[]];}};
  await setBotSetting({key:BOT_SETTING_KEYS.homeMenuPosterCaption,value:'متن زیر تصویر',adminTelegramId:'12345',executor:db});
  assert.equal(calls.length,2);assert.match(calls[0].sql,/INSERT INTO bot_settings/);assert.match(calls[1].sql,/INSERT INTO admin_audit_log/);
  assert.equal(JSON.parse(calls[1].params[4]).settingKey,BOT_SETTING_KEYS.homeMenuPosterCaption);
});

test('new user-section poster and menu-label settings have independent defaults',async()=>{
  const settings=await getBotSettings({async execute(){return [[],[]];}});
  assert.deepEqual([
    settings.ordersPosterFileId,settings.ordersPosterCaption,settings.codesPosterFileId,settings.codesPosterCaption,
    settings.accountPosterFileId,settings.accountPosterCaption,settings.historyPosterFileId,settings.historyPosterCaption,
    settings.discountsPosterFileId,settings.discountsPosterCaption,settings.supportPosterFileId,settings.supportPosterCaption
  ],Array(12).fill(null));
  assert.deepEqual([
    settings.ordersMenuButtonText,settings.codesMenuButtonText,settings.accountMenuButtonText,
    settings.historyMenuButtonText,settings.discountsMenuButtonText,settings.supportMenuButtonText
  ],['🧾 سفارش‌ها','🎟 کدهای من','👤 حساب کاربری','📚 سوابق شرکت من','🎫 تخفیف‌های من','💬 پشتیبانی']);
});

test('all user-section poster IDs, captions, and menu labels pass the same validation limits',()=>{
  const photoKeys=[BOT_SETTING_KEYS.ordersPosterFileId,BOT_SETTING_KEYS.codesPosterFileId,BOT_SETTING_KEYS.accountPosterFileId,BOT_SETTING_KEYS.historyPosterFileId,BOT_SETTING_KEYS.discountsPosterFileId,BOT_SETTING_KEYS.supportPosterFileId];
  const captionKeys=[BOT_SETTING_KEYS.ordersPosterCaption,BOT_SETTING_KEYS.codesPosterCaption,BOT_SETTING_KEYS.accountPosterCaption,BOT_SETTING_KEYS.historyPosterCaption,BOT_SETTING_KEYS.discountsPosterCaption,BOT_SETTING_KEYS.supportPosterCaption];
  const buttonKeys=[BOT_SETTING_KEYS.ordersMenuButtonText,BOT_SETTING_KEYS.codesMenuButtonText,BOT_SETTING_KEYS.accountMenuButtonText,BOT_SETTING_KEYS.historyMenuButtonText,BOT_SETTING_KEYS.discountsMenuButtonText,BOT_SETTING_KEYS.supportMenuButtonText];
  for(const key of photoKeys)assert.equal(validateBotSetting(key,'telegram-file-id'),'telegram-file-id');
  for(const key of captionKeys)assert.equal(validateBotSetting(key,'کپشن'),'کپشن');
  for(const key of buttonKeys)assert.equal(validateBotSetting(key,'  عنوان جدید  '),'عنوان جدید');
  for(const key of buttonKeys)assert.throws(()=>validateBotSetting(key,' '.repeat(3)),/۱ تا ۶۴/);
});


test('built-in menu visibility and layout settings default independently and validate strictly',async()=>{
  const settings=await getBotSettings({async execute(){return [[],[]];}});
  assert.deepEqual([
    settings.campaignsMenuEnabled,settings.ordersMenuEnabled,settings.codesMenuEnabled,
    settings.accountMenuEnabled,settings.historyMenuEnabled,settings.discountsMenuEnabled,settings.supportMenuEnabled
  ],Array(7).fill(true));
  assert.deepEqual([
    settings.campaignsMenuLayout,settings.ordersMenuLayout,settings.codesMenuLayout,
    settings.accountMenuLayout,settings.historyMenuLayout,settings.discountsMenuLayout,settings.supportMenuLayout
  ],['full','paired','paired','paired','paired','full','full']);
  for(const key of [BOT_SETTING_KEYS.campaignsMenuEnabled,BOT_SETTING_KEYS.ordersMenuEnabled,BOT_SETTING_KEYS.codesMenuEnabled,BOT_SETTING_KEYS.accountMenuEnabled,BOT_SETTING_KEYS.historyMenuEnabled,BOT_SETTING_KEYS.discountsMenuEnabled,BOT_SETTING_KEYS.supportMenuEnabled]){
    assert.equal(validateBotSetting(key,'0'),'0');assert.equal(validateBotSetting(key,'1'),'1');
    assert.throws(()=>validateBotSetting(key,'yes'),/وضعیت نمایش/);
  }
  for(const key of [BOT_SETTING_KEYS.campaignsMenuLayout,BOT_SETTING_KEYS.ordersMenuLayout,BOT_SETTING_KEYS.codesMenuLayout,BOT_SETTING_KEYS.accountMenuLayout,BOT_SETTING_KEYS.historyMenuLayout,BOT_SETTING_KEYS.discountsMenuLayout,BOT_SETTING_KEYS.supportMenuLayout]){
    assert.equal(validateBotSetting(key,'full'),'full');assert.equal(validateBotSetting(key,'paired'),'paired');
    assert.throws(()=>validateBotSetting(key,'wide'),/چیدمان دکمه/);
  }
});

test('store menu defaults hidden until its required base poster is configured',async()=>{
  const settings=await getBotSettings({async execute(){return [[],[]];}});
  assert.equal(settings.storeMenuButtonText,'🛍 فروشگاه');
  assert.equal(settings.storeMenuEnabled,false);
  assert.equal(settings.storeMenuLayout,'full');
  assert.equal(settings.storeHomePosterFileId,null);
  assert.equal(settings.storePhonePosterFileId,null);
  assert.equal(settings.storeAccessoriesPosterFileId,null);
  assert.equal(settings.storeInstallmentsPosterFileId,null);
});
test('store menu labels, visibility, layout, posters, and captions use shared validation',()=>{
  assert.equal(validateBotSetting(BOT_SETTING_KEYS.storeMenuButtonText,' فروشگاه ویژه '),'فروشگاه ویژه');
  assert.equal(validateBotSetting(BOT_SETTING_KEYS.storeMenuEnabled,'1'),'1');
  assert.equal(validateBotSetting(BOT_SETTING_KEYS.storeMenuLayout,'full'),'full');
  assert.equal(validateBotSetting(BOT_SETTING_KEYS.storeHomePosterFileId,'store-file'),'store-file');
  assert.equal(validateBotSetting(BOT_SETTING_KEYS.storeInstallmentsPosterCaption,'شرایط اقساط'),'شرایط اقساط');
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.storeMenuEnabled,'yes'),/وضعیت نمایش/);
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.storeMenuLayout,'wide'),/چیدمان دکمه/);
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.storeAccessoriesPosterCaption,'x'.repeat(1025)),/۱۰۲۴/);
});

test('installment visibility is enabled by default and can be switched independently',async()=>{
 const s=await getBotSettings({async execute(){return [[],[]];}});
 assert.equal(s.storeInstallmentsEnabled,true);
 assert.equal(validateBotSetting(BOT_SETTING_KEYS.storeInstallmentsEnabled,'0'),'0');
 assert.equal(validateBotSetting(BOT_SETTING_KEYS.storeInstallmentsEnabled,'1'),'1');
 assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.storeInstallmentsEnabled,'yes'),/وضعیت نمایش/);
});
