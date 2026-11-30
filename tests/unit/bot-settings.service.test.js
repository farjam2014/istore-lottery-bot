import test from 'node:test';
import assert from 'node:assert/strict';
import {BOT_SETTING_KEYS,getBotSettings,setBotSetting,validateBotSetting} from '../../src/modules/bot-settings/bot-settings.service.js';

test('bot settings default to current button labels and no posters',async()=>{
  const settings=await getBotSettings({async execute(){return [[],[]];}});
  assert.equal(settings.registrationButtonLabel,'ثبت‌نام');
  assert.equal(settings.campaignsButtonLabel,'🎁 کمپین‌ها');
  assert.equal(settings.startPosterFileId,null);
  assert.equal(settings.campaignsListPosterCaption,null);
});
test('stored values override only their matching defaults',async()=>{
  const db={async execute(){return [[{setting_key:BOT_SETTING_KEYS.startPosterFileId,setting_value:'file-id'},{setting_key:BOT_SETTING_KEYS.campaignsButtonLabel,setting_value:'فهرست کمپین‌ها'}],[]];}};
  const s=await getBotSettings(db);
  assert.equal(s.startPosterFileId,'file-id');
  assert.equal(s.campaignsButtonLabel,'فهرست کمپین‌ها');
  assert.equal(s.registrationButtonLabel,'ثبت‌نام');
});
test('poster captions enforce Telegram 1024-character limit',()=>{
  assert.equal(validateBotSetting(BOT_SETTING_KEYS.startPosterCaption,'x'.repeat(1024)).length,1024);
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.startPosterCaption,'x'.repeat(1025)),/۱۰۲۴/);
});
test('button labels must be non-empty and at most 64 characters',()=>{
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.registrationButtonLabel,''),/نام دکمه/);
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.campaignsButtonLabel,'x'.repeat(65)),/نام دکمه/);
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
