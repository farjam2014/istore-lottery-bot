import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('discount admin registers a separate search and tracking screen without reusing redemption sessions',async()=>{
  const source=await readFile(new URL('../../src/bot/handlers/discount-code-search.handler.js',import.meta.url),'utf8');
  assert.ok(source.includes("bot.action('admin:discount-search'"));
  assert.match(source,/admin:discount-search:detail:/);
  assert.match(source,/discount_code_search_sessions/);
  assert.match(source,/step!=='query'/);
  assert.match(source,/discount-search:filter/);
  assert.match(source,/status_filter/);
  assert.match(source,/شماره موبایل، Telegram ID، نام کاربری تلگرام یا خود کد تخفیف/);
});

test('discount search detail reads audit history and redemption attempts without adding unsupported approval states',async()=>{
  const source=await readFile(new URL('../../src/modules/discounts/discount-code-admin-search.service.js',import.meta.url),'utf8');
  assert.match(source,/campaign_discount_redemptions/);
  assert.match(source,/admin_audit_log/);
  const handler=await readFile(new URL('../../src/bot/handlers/discount-code-search.handler.js',import.meta.url),'utf8');
  assert.match(handler,/علت رد: در فرایند فعلی از مشتری دریافت یا ذخیره نمی‌شود/);
  assert.match(source,/campaign_discount_codes/);
  assert.doesNotMatch(source,/pending_admin_approval/);
});

test('discount management home exposes search separately from code redemption',async()=>{
  const source=await readFile(new URL('../../src/bot/handlers/discount-admin.handler.js',import.meta.url),'utf8');
  assert.match(source,/جست‌وجو و پیگیری کد تخفیف کاربران/);
  assert.match(source,/admin:discount-search/);
  assert.match(source,/استعلام و اعمال کد تخفیف/);
});


test('discount search filter callbacks are registered and apply the selected status to the stored search',async()=>{
  const source=await readFile(new URL('../../src/bot/handlers/discount-code-search.handler.js',import.meta.url),'utf8');
  assert.match(source,/bot\.action\(\/\^admin:discount-search:filter:\(all\|unused\|redeemed\|expired\|pending\)/);
  assert.match(source,/status_filter:ctx\.match\[1\]/);
  assert.match(source,/return showResults\(ctx,saved\)/);
});

test('discount search input is isolated from an active discount wizard without deleting either session',async()=>{
  const source=await readFile(new URL('../../src/bot/handlers/discount-code-search.handler.js',import.meta.url),'utf8');
  assert.match(source,/SELECT step FROM discount_admin_sessions/);
  const textHandler=source.slice(source.indexOf("bot.on('text'"));
  assert.match(textHandler,/if\(wizard\)return next\(\)/,'Search must defer text when a discount wizard owns the active session.');
  const register=await readFile(new URL('../../src/bot/register.js',import.meta.url),'utf8');
  assert.ok(register.indexOf('registerDiscountCodeSearchHandlers(bot)')<register.indexOf('registerDiscountAdminHandlers(bot)'));
});

test('Iranian mobile normalization accepts 0098 international dialing prefix',async()=>{
  const {buildDiscountCodeSearch}=await import('../../src/modules/discounts/discount-code-search.js');
  const result=buildDiscountCodeSearch('00989123456789');
  assert.ok(result.params.includes('%+989123456789%'));
});


test('active discount wizard receives text instead of the earlier search handler consuming it',async()=>{
  const handler=await readFile(new URL('../../src/bot/handlers/discount-code-search.handler.js',import.meta.url),'utf8');
  const textHandler=handler.slice(handler.indexOf("bot.on('text'"));
  const wizardGuard=textHandler.match(/const \[\[wizard\]\]=await pool\.execute\("SELECT step FROM discount_admin_sessions[\s\S]*?if\(wizard\)return ([^;]+);/);
  assert.ok(wizardGuard,'Search text handler must check for an active discount wizard.');
  assert.equal(wizardGuard[1],'next()','Search handler must pass the text update to the wizard handler.');
  const register=await readFile(new URL('../../src/bot/register.js',import.meta.url),'utf8');
  assert.ok(register.indexOf('registerDiscountCodeSearchHandlers(bot)')<register.indexOf('registerDiscountAdminHandlers(bot)'),'Regression depends on search being registered before the wizard.');
});


test('search passes text to either active admin wizard instead of consuming it',async()=>{
  const handler=await readFile(new URL('../../src/bot/handlers/discount-code-search.handler.js',import.meta.url),'utf8');
  assert.match(handler,/UNION ALL SELECT step FROM discount_offer_message_admin_sessions/);
  const textHandler=handler.slice(handler.indexOf("bot.on('text'"));
  assert.match(textHandler,/if\(wizard\)return next\(\)/);
  const register=await readFile(new URL('../../src/bot/register.js',import.meta.url),'utf8');
  assert.ok(register.indexOf('registerDiscountCodeSearchHandlers(bot)')<register.indexOf('registerDiscountAdminHandlers(bot)'));
});


test('search start is mutually exclusive with both discount and message-template editor sessions',async()=>{
  const handler=await readFile(new URL('../../src/bot/handlers/discount-code-search.handler.js',import.meta.url),'utf8');
  const start=handler.slice(handler.indexOf('async function startSession'),handler.indexOf('async function advanceSession'));
  assert.ok(start.includes('SELECT step FROM discount_admin_sessions'));
  assert.ok(start.includes('UNION ALL SELECT step FROM discount_offer_message_admin_sessions'));
  assert.ok(start.indexOf('if(wizard)')<start.indexOf('INSERT INTO discount_code_search_sessions'),'Do not create or reset a search session when another admin wizard is active.');
  assert.ok(!start.includes('DELETE FROM discount_code_search_sessions'),'Do not delete or overwrite a pre-existing search session when another wizard is active.');
  const textHandler=handler.slice(handler.indexOf("bot.on('text'"));
  assert.ok(textHandler.includes('UNION ALL SELECT step FROM discount_offer_message_admin_sessions'));
  assert.ok(textHandler.includes('if(wizard)return next()'));
});

test('discount search handler is registered before discount admin wizard routing',async()=>{
  const register=await readFile(new URL('../../src/bot/register.js',import.meta.url),'utf8');
  assert.ok(register.indexOf('registerDiscountCodeSearchHandlers(bot)')<register.indexOf('registerDiscountAdminHandlers(bot)'));
  const handler=await readFile(new URL('../../src/bot/handlers/discount-code-search.handler.js',import.meta.url),'utf8');
  const textHandler=handler.slice(handler.indexOf("bot.on('text'"));
  assert.ok(textHandler.includes('if(wizard)return next()'));
});

test('search and message-template session tables are introduced in ordered additive migrations',async()=>{
  const searchMigration=await readFile(new URL('../../src/database/migrations/20261211_001_discount_code_admin_search.sql',import.meta.url),'utf8');
  const templateMigration=await readFile(new URL('../../src/database/migrations/20261211_002_discount_offer_message_templates.sql',import.meta.url),'utf8');
  assert.ok(searchMigration.includes('CREATE TABLE IF NOT EXISTS discount_code_search_sessions'));
  assert.ok(templateMigration.includes('CREATE TABLE IF NOT EXISTS discount_offer_message_admin_sessions'));
  assert.ok('20261211_001_discount_code_admin_search.sql'<'20261211_002_discount_offer_message_templates.sql');
  assert.ok(templateMigration.includes('ALTER TABLE campaign_discount_offers ADD COLUMN message_template_snapshot JSON NULL'));
  assert.ok(templateMigration.includes('ALTER TABLE campaign_discount_offers ADD COLUMN code_notification_template_snapshot JSON NULL'));
});

test('discount search session guards bind exactly one parameter per SQL placeholder',async()=>{
  const source=await readFile(new URL('../../src/bot/handlers/discount-code-search.handler.js',import.meta.url),'utf8');
  const calls=[...source.matchAll(/pool\.execute\("([^"]*SELECT step FROM discount_admin_sessions[^"]*)",\s*\[([^\]]*)\]\)/g)];
  assert.equal(calls.length,2,'Both search-start and search-text guards must be covered.');
  for(const [,sql,params] of calls){
    assert.equal((sql.match(/\?/g)||[]).length,(params.match(/String\(ctx\.from\.id\)/g)||[]).length,'Prepared statement placeholder count must match bound Telegram ID values.');
  }
});


test('combined PR97 search guards check both admin session tables with matching SQL bindings',async()=>{
  const source=await readFile(new URL('../../src/bot/handlers/discount-code-search.handler.js',import.meta.url),'utf8');
  const calls=[...source.matchAll(/pool\.execute\("([^"]*SELECT step FROM discount_admin_sessions[^"]*)",\s*\[([^\]]*)\]\)/g)];
  assert.equal(calls.length,2,'Search start and text routing must both guard active admin sessions.');
  for(const [,sql,params] of calls){
    assert.equal((sql.match(/UNION ALL/g)||[]).length,1,'The template-editor session table must be checked exactly once.');
    assert.equal((sql.match(/\?/g)||[]).length,2,'The combined session query must bind both Telegram ID placeholders.');
    assert.equal((params.match(/String\(ctx\.from\.id\)/g)||[]).length,2,'Both session-table predicates must bind the current Telegram ID.');
  }
});
