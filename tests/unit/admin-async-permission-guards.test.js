import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const sourcePath=fileURLToPath(new URL('../../src/bot/handlers/admin.handler.js',import.meta.url));
const source=readFileSync(sourcePath,'utf8');

test('admin home evaluates both asynchronous alternative permissions',()=>{
  assert.ok(source.includes("if(data==='admin:home')return (await hasPermission(id,'dashboard.read'))||(await hasPermission(id,'campaign.read'))||(await hasPermission(id,'store.manage'));"));
});

test('campaign-code text sessions require both permissions after awaiting them',()=>{
  assert.ok(source.includes("if(searchSession?.step==='campaign_code')return (await hasPermission(id,'campaign.read'))&&(await hasPermission(id,'participant.read'));"));
});

test('campaign-code search denies callers missing either permission',()=>{
  assert.ok(source.includes("if(!(await hasPermission(ctx.from.id,'campaign.read'))||!(await hasPermission(ctx.from.id,'participant.read')))return deny(ctx);"));
});

test('campaign-code export denies callers missing either permission',()=>{
  assert.ok(source.includes("if(!(await hasPermission(ctx.from.id,'campaign.read'))||!(await hasPermission(ctx.from.id,'participant.export')))return deny(ctx);"));
});

test('admin handler contains no negated un-awaited permission promise',()=>{
  assert.doesNotMatch(source,/!\s*hasPermission\s*\(/);
});

test('campaign managers can search campaign codes but not contact identifiers',()=>{
  const start=source.indexOf('const [rows]=contactLookup');
  const marker=':await pool.execute("';
  const queryStart=source.indexOf(marker,start);
  const queryEnd=source.indexOf('"',queryStart+marker.length);
  assert.ok(start>=0&&queryStart>start&&queryEnd>queryStart,'expected a separate non-super-admin SQL query');
  const fallbackSql=source.slice(queryStart+marker.length,queryEnd);
  assert.ok(fallbackSql.includes('p.full_name'));
  assert.ok(!fallbackSql.includes('phone')&&!fallbackSql.includes('telegram_user_id')&&!fallbackSql.includes('instagram_handle'));
});

test('campaign-code search exposes contact details only in the configured super-admin branch',()=>{
  assert.match(source,/const message=contactLookup\s*\?rows\.map\(x=>x\.code.*x\.phone.*x\.telegram_user_id/);
  assert.match(source,/:rows\.map\(x=>x\.code.*x\.code_status.*x\.entry_status/);
});

test('store manager can open only the store admin home and use active store wizard sessions',()=>{
  assert.ok(source.includes("if(data==='admin:home')return (await hasPermission(id,'dashboard.read'))||(await hasPermission(id,'campaign.read'))||(await hasPermission(id,'store.manage'));"));
  assert.ok(source.includes("if(ctx.message?.text?.startsWith('/admin'))return (await hasPermission(id,'dashboard.read'))||(await hasPermission(id,'store.manage'));"));
  assert.ok(source.includes("SELECT step FROM store_admin_sessions WHERE telegram_user_id=?"));
  assert.ok(source.includes("store_manager:['store.manage']"));
});
test('manager and role administration is restricted to environment-configured system owners',()=>{
  const start=source.indexOf("bot.command('cancel'");
  const end=source.indexOf("bot.action('admin:system'",start);
  const roleHandlers=source.slice(start,end);
  assert.ok(roleHandlers.length>0);
  assert.ok(roleHandlers.includes('isConfiguredSystemOwner(ctx.from.id)'));
  assert.doesNotMatch(roleHandlers,/hasPermission\(ctx\.from\.id,'\*'\)/);
  assert.match(roleHandlers,/مدیر کل/);
});
test('general manager gets full operational menu but never the manager-and-roles button',()=>{
  assert.ok(source.includes("role==='general_manager'"));
  assert.ok(source.includes("if(role==='system_owner')buttons.push(Markup.button.callback('🛡 مدیران و نقش‌ها','admin:roles'))"));
  assert.ok(source.includes("if(role==='system_owner'||role==='general_manager')buttons.push(Markup.button.callback('⚙️ تنظیمات ربات'"));
});

const userHandlerPath=fileURLToPath(new URL('../../src/bot/handlers/user.handler.js',import.meta.url));
const userHandler=readFileSync(userHandlerPath,'utf8');

test('new general managers receive support and profile-request notifications',()=>{
  assert.ok(userHandler.includes("role IN ('super_admin','general_manager','support_agent')"));
  assert.ok(userHandler.includes("role IN ('super_admin','general_manager')"));
});

test('store-session routing runs before the general-manager wildcard shortcut',()=>{
  const sessionGuard=source.indexOf('// Resolve active storefront sessions before the wildcard manager shortcut.');
  const wildcardShortcut=source.indexOf("if(await hasPermission(id,'*'))return true;");
  assert.ok(sessionGuard>=0&&wildcardShortcut>sessionGuard);
  assert.ok(source.includes("if(staleWizard)return false;"));
});

test('legacy super_admin is displayed as general manager in the admin list',()=>{
  assert.match(source,/super_admin:'مدیر کل',general_manager:'مدیر کل'/);
});
