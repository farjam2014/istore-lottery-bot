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
