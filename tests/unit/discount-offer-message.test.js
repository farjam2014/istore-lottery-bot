import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  DEFAULT_DISCOUNT_OFFER_MESSAGE,
  DEFAULT_DISCOUNT_CODE_NOTIFICATION_MESSAGE,
  validateDiscountOfferMessage,
  renderDiscountOfferMessage,
  renderDiscountCodeNotification
} from '../../src/modules/discounts/discount-offer-message.service.js';

test('default special-offer copy uses the exact iStore brand spelling and supported placeholders',()=>{
  assert.match(DEFAULT_DISCOUNT_OFFER_MESSAGE,/iStore/);
  assert.doesNotMatch(DEFAULT_DISCOUNT_OFFER_MESSAGE,/UStore|IStore|istore/);
  assert.match(DEFAULT_DISCOUNT_OFFER_MESSAGE,/\{\{name\}\}/);
  assert.match(DEFAULT_DISCOUNT_OFFER_MESSAGE,/\{\{campaign\}\}/);
});

test('default primary discount-code notification uses iStore and supports its delivery placeholders',()=>{
  assert.match(DEFAULT_DISCOUNT_CODE_NOTIFICATION_MESSAGE,/iStore/);
  assert.doesNotMatch(DEFAULT_DISCOUNT_CODE_NOTIFICATION_MESSAGE,/UStore/);
  for(const token of ['{{campaign}}','{{code}}','{{groups}}','{{expires_at}}'])assert.ok(DEFAULT_DISCOUNT_CODE_NOTIFICATION_MESSAGE.includes(token));
});

test('primary discount-code notification renders editable copy and required values',()=>{
  const text=renderDiscountCodeNotification({messageText:'{{campaign}} | {{code}} | {{groups}} | {{expires_at}}',campaignTitle:'PROJECT 13',code:'UST-0123456789ABCDEF',groups:'گوشی — ۲٪',expiresAt:'۱۴۰۵/۱۲/۳۰'});
  assert.equal(text,'PROJECT 13 | UST-0123456789ABCDEF | گوشی — ۲٪ | ۱۴۰۵/۱۲/۳۰');
  assert.throws(()=>renderDiscountCodeNotification({messageText:'پیام بدون کد'}),/متغیر \{\{code\}\}/);
  assert.throws(()=>renderDiscountCodeNotification({messageText:'{{code}} {{expires_at}}'}),/متغیر .*groups/);
  assert.throws(()=>renderDiscountCodeNotification({messageText:'{{code}} {{groups}}'}),/متغیر .*expires_at/);
});

test('special-offer message renders only the intended user and campaign placeholders',()=>{
  const text=renderDiscountOfferMessage({messageText:'سلام {{name}}؛ کمپین {{campaign}}',name:'مریم',campaignTitle:'PROJECT 13'});
  assert.equal(text,'سلام مریم؛ کمپین PROJECT 13');
});

test('special-offer message uses safe fallback labels for missing names',()=>{
  assert.equal(renderDiscountOfferMessage({messageText:'{{name}} / {{campaign}}'}),'همراه iStore / کمپین iStore');
});

test('special-offer template enforces Telegram caption-safe text and photo identifier limits',()=>{
  assert.throws(()=>validateDiscountOfferMessage({messageText:'  '}),/خالی/);
  assert.throws(()=>validateDiscountOfferMessage({messageText:'x'.repeat(1025)}),/۱۰۲۴/);
  assert.throws(()=>validateDiscountOfferMessage({messageText:'ok',posterFileId:'p'.repeat(513)}),/پوستر/);
  assert.deepEqual(validateDiscountOfferMessage({messageText:' متن ',posterFileId:' file-id '}),{messageText:'متن',posterFileId:'file-id'});
});

test('discount issuance snapshots the chosen template and queues the special message after the original code notification',()=>{
  const source=readFileSync(new URL('../../src/modules/discounts/discount.service.js',import.meta.url),'utf8');
  assert.match(source,/message_template_snapshot/);
  assert.match(source,/JSON\.stringify\(await getDiscountOfferMessageTemplate/);
  assert.match(source,/JSON\.stringify\(await getDiscountCodeNotificationTemplate/);
  assert.match(source,/code_notification_template_snapshot/);
  const primary=source.indexOf('text:primaryText');
  const special=source.indexOf('if(specialMessage!==null)');
  assert.ok(primary>=0&&special>primary,'The primary code message must be queued before the separate iStore message.');
  assert.match(source,/photo:primaryPhoto,caption:primaryText/);
  assert.match(source,/photo:specialPosterFileId,caption:specialMessage/);
  assert.match(source,/text:specialMessage/);
  assert.match(source,/if\(row\.message_template_snapshot\)/);
  assert.match(source,/Offers created before migration 002 have no snapshot/);
  assert.match(source,/پیشنهاد ویژه UStore/);
});

test('admin template editor supports global and campaign scopes, preview, poster upload, and explicit save',()=>{
  const source=readFileSync(new URL('../../src/bot/handlers/discount-admin.handler.js',import.meta.url),'utf8');
  for(const fragment of ['admin:discount:message-template:default','admin:discount:message-template:campaigns','admin:discount:message-template:campaign:','admin:discount:code-notification-template:default','admin:discount:code-notification-template:campaigns','admin:discount:code-notification-template:campaign:','admin:discount:message-template:save:','ctx.replyWithPhoto','{{name}}','{{campaign}}','{{code}}','{{groups}}','{{expires_at}}','برای نمایش کامل اطلاعات، متغیر ']){
    assert.ok(source.includes(fragment),'Missing special-offer editor behavior: '+fragment);
  }
  assert.match(source,/پیش‌نمایش پیام تبلیغاتی ممکن نیست/);
  assert.match(source,/پیش‌نمایش پیام اصلی ممکن نیست/);
  assert.match(source,/admin:discount:cancel:/,'An invalid preview must still offer a recoverable cancel action.');
});

test('special-offer editor uses a dedicated session table and leaves the existing discount wizard untouched',()=>{
  const migration=readFileSync(new URL('../../src/database/migrations/20261211_002_discount_offer_message_templates.sql',import.meta.url),'utf8');
  assert.match(migration,/CREATE TABLE IF NOT EXISTS discount_offer_message_admin_sessions/);
  assert.match(migration,/CREATE TABLE IF NOT EXISTS discount_code_notification_templates/);
  assert.match(migration,/code_notification_template_snapshot/);
  assert.doesNotMatch(migration,/ALTER TABLE discount_admin_sessions/);
  const handler=readFileSync(new URL('../../src/bot/handlers/discount-admin.handler.js',import.meta.url),'utf8');
  assert.match(handler,/getMessageTemplateSession/);
  assert.match(handler,/saveMessageTemplateSession/);
});

test('expanded special-offer messages reject overflow instead of silently truncating the content',()=>{
  assert.throws(()=>renderDiscountOfferMessage({messageText:'{{name}}'.repeat(100),name:'نام بسیار طولانی',campaignTitle:'کمپین'}),/بیش از ۱۰۲۴ واحد UTF-16/);
  assert.throws(()=>renderDiscountOfferMessage({messageText:'{{name}}',name:'😀'.repeat(2000),campaignTitle:'کمپین'}),/بیش از ۱۰۲۴ واحد UTF-16/);
  const exact=renderDiscountOfferMessage({messageText:'x'.repeat(1024),name:'مریم',campaignTitle:'کمپین'});
  assert.equal(exact.length,1024);
  const exactEmoji=renderDiscountOfferMessage({messageText:'{{name}}',name:'😀'.repeat(512),campaignTitle:'کمپین'});
  assert.equal(exactEmoji.length,1024,'The limit is measured in UTF-16 units, including both units of each emoji.');
  assert.throws(()=>renderDiscountOfferMessage({messageText:'{{name}}',name:'😀'.repeat(513),campaignTitle:'کمپین'}),/بیش از ۱۰۲۴ واحد UTF-16/);
});

test('campaign-specific templates are locked after a discount offer snapshots them',()=>{
  const source=readFileSync(new URL('../../src/modules/discounts/discount-offer-message.service.js',import.meta.url),'utf8');
  assert.match(source,/LEFT JOIN campaign_discount_offers/);
  assert.match(source,/متن و پوستر آن هنگام ایجاد طرح ثابت شده‌اند/);
});


// Regression: expanded content must be rejected rather than cutting off the customer's code.
test('primary code notification never truncates the actual discount code',()=>{
  const code='UST-0123456789ABCDEF';
  const template='{{code}} | {{groups}} | {{expires_at}}';
  assert.equal(renderDiscountCodeNotification({messageText:template,code,groups:'گوشی',expiresAt:'۱۴۰۵/۱۲/۳۰'}),code+' | گوشی | ۱۴۰۵/۱۲/۳۰');
  assert.throws(()=>renderDiscountCodeNotification({messageText:'x'.repeat(970)+'{{code}} {{groups}} {{expires_at}}',code,groups:'گوشی'.repeat(30),expiresAt:'۱۴۰۵/۱۲/۳۰'}),/بیش از ۱۰۲۴/);
});


test('discount issuance validates expanded messages before inserting a code and isolates invalid recipients',()=>{
  const source=readFileSync(new URL('../../src/modules/discounts/discount.service.js',import.meta.url),'utf8');
  const start=source.indexOf('export async function processDiscountOfferIssuance');
  const end=source.indexOf('export async function listDiscountCampaigns',start);
  const issuance=source.slice(start,end);
  const preflight=issuance.indexOf('try{');
  const insert=issuance.indexOf('INSERT INTO campaign_discount_codes');
  assert.ok(preflight>=0&&insert>preflight,'Actual template expansion must be validated before code insertion.');
  const failure=issuance.slice(preflight,insert);
  assert.match(failure,/status='failed',error_code='message_template_invalid'/);
  assert.match(failure,/discount\.offer_recipient_failed/);
  assert.match(failure,/skipped\+\+;\s*continue;/);
  assert.match(issuance,/if\(specialMessage!==null\)/);
  const optionalMessage=issuance.slice(issuance.indexOf('if(row.message_template_snapshot)'),insert);
  assert.match(optionalMessage,/specialMessageSkipped=true/);
  assert.doesNotMatch(optionalMessage,/continue;/,'A failed optional promotional message must not prevent the primary code from being issued.');
  assert.match(issuance,/discount\.offer_message_skipped','campaign_discount_code'/);
  const search=readFileSync(new URL('../../src/bot/handlers/discount-code-search.handler.js',import.meta.url),'utf8');
  assert.match(search,/discount\.offer_message_skipped.*پیام تبلیغاتی دوم ارسال نشد/);
});

test('discount and template editor sessions exclude active search and each other',()=>{
  const admin=readFileSync(new URL('../../src/bot/handlers/discount-admin.handler.js',import.meta.url),'utf8');
  assert.match(admin,/if\(!current\)[\s\S]*discount_code_search_sessions/);
  assert.match(admin,/discount_offer_message_admin_sessions/);
  assert.match(admin,/discount_admin_sessions/);
  const offerStart=admin.indexOf("bot.action(/^admin:discount:offer:");
  const offerEnd=admin.indexOf("bot.action(/^admin:discount:offer-group:",offerStart);
  const offerAction=admin.slice(offerStart,offerEnd);
  assert.ok(offerAction.indexOf("saveSession(ctx,'offer_group'")<offerAction.indexOf("DELETE FROM campaign_broadcast_admin_sessions"),'Do not clear an existing broadcast session before the discount session guard succeeds.');
  const redeemStart=admin.indexOf("bot.action('admin:discount:redeem'");
  const redeemEnd=admin.indexOf("\n\n  bot.action(",redeemStart+1);
  const redeemAction=admin.slice(redeemStart,redeemEnd<0?admin.length:redeemEnd);
  assert.ok(redeemAction.indexOf("saveSession(ctx,'redeem_code'")<redeemAction.indexOf("DELETE FROM campaign_broadcast_admin_sessions"));
  assert.match(admin,/شروع مدیریت گروه‌ها ناموفق بود/);
});

test('admin guidance names all required primary-message placeholders',()=>{
  const source=readFileSync(new URL('../../src/bot/handlers/discount-admin.handler.js',import.meta.url),'utf8');
  assert.match(source,/\{\{code\}\}، \{\{groups\}\} و \{\{expires_at\}\} الزامی هستند/);
  assert.match(source,/\{\{campaign\}\} اختیاری است/);
});
