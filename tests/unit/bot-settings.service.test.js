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
