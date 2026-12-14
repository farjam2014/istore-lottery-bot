import test from 'node:test';
import assert from 'node:assert/strict';
import {createStoreCategory,createStoreProduct,deleteStoreCategory,listStoreCategories,listStoreProducts,setStoreProductCategories,updateStoreProduct,moveStoreCategory} from '../../src/modules/store/store.service.js';
import {renderStorePhoto} from '../../src/bot/helpers/store-screen.js';
import {readFileSync} from 'node:fs';
import {userMenuKeyboard} from '../../src/bot/keyboards/user.keyboard.js';

test('store category listing is dynamic, parent-scoped, active-only by default, and ordered',async()=>{
 let call;const db={async execute(sql,params){call={sql,params};return [[{id:4,parent_id:2,title:'گوشی نو'}],[]];}};
 const rows=await listStoreCategories({parentId:2,executor:db});
 assert.equal(rows[0].id,4);assert.match(call.sql,/parent_id=\? AND is_active=1 ORDER BY display_order,id/);assert.deepEqual(call.params,[2]);
});
test('store categories are not seeded by service defaults and may be created at arbitrary depth',async()=>{
 const calls=[];const row={id:8,parent_id:4,title:'آیفون'};
 const db={async execute(sql,params){calls.push(sql);if(sql.startsWith('SELECT id,parent_id'))return [[row],[]];if(sql.startsWith('INSERT INTO store_categories'))return [{insertId:8},[]];return [{affectedRows:1},[]];}};
 const created=await createStoreCategory({parentId:4,title:' آیفون ',adminTelegramId:'12345',executor:db});
 assert.equal(created.title,'آیفون');assert.ok(calls.some(x=>x.startsWith('INSERT INTO admin_audit_log')));
 await assert.rejects(createStoreCategory({title:'x'.repeat(65),adminTelegramId:'12345',executor:db}),/عنوان دسته/);
});
test('product listing joins the many-to-many category relation',async()=>{
 let call;const db={async execute(sql,params){call={sql,params};return [[{id:1,title:'iPhone'}],[]];}};
 const rows=await listStoreProducts(7,{executor:db});
 assert.equal(rows.length,1);assert.match(call.sql,/JOIN store_product_categories pc/);assert.match(call.sql,/pc.category_id=\?/);assert.deepEqual(call.params,[7]);
});
test('products can be assigned to several categories without cloning the product',async()=>{
 const calls=[];const product={id:9,title:'iPhone',description:'Details',telegram_file_id:'file',is_active:1,display_order:1};
 const db={async execute(sql,params){calls.push({sql,params});if(sql.startsWith('SELECT id,title'))return [[product],[]];if(sql.startsWith('SELECT c.id,c.title'))return [[{id:1,title:'گوشی'},{id:2,title:'پیشنهاد ویژه'}],[]];if(sql.startsWith('SELECT id,parent_id'))return [[{id:Number(params[0]),title:'category'}],[]];return [{affectedRows:1},[]];}};
 const result=await setStoreProductCategories({id:9,categoryIds:[1,2,2],adminTelegramId:'12345',executor:db});
 assert.equal(result.id,9);assert.equal(calls.filter(x=>x.sql.startsWith('INSERT INTO store_product_categories')).length,2);
 assert.ok(calls.some(x=>x.sql.startsWith('INSERT INTO admin_audit_log')));
});
test('category deletion is blocked while it has children or product assignments',async()=>{
 const db={async execute(sql){if(sql.startsWith('SELECT id,parent_id'))return [[{id:5,title:'Phones'}],[]];if(sql.includes('COUNT(*) total FROM store_categories'))return [[{total:1}],[]];return [[{total:0}],[]];}};
 await assert.rejects(deleteStoreCategory({id:5,adminTelegramId:'12345',executor:db}),/دارای زیردسته، محصول یا نشست مدیریتی فعال است/);
});
test('product updates reject unsupported fields and excessive captions',async()=>{
 const db={async execute(sql){if(sql.startsWith('SELECT id,title'))return [[{id:2,title:'گوشی',description:'متن',telegram_file_id:'file',is_active:1}],[]];if(sql.startsWith('SELECT c.id,c.title'))return [[],[]];return [{affectedRows:1},[]];}};
 await assert.rejects(updateStoreProduct({id:2,field:'price',value:'10',adminTelegramId:'12345',executor:db}),/فیلد ویرایش/);
 await assert.rejects(updateStoreProduct({id:2,field:'description',value:'x'.repeat(801),adminTelegramId:'12345',executor:db}),/توضیحات محصول/);
});
test('store navigation edits the existing photo message and never sends a replacement photo',async()=>{
 const calls=[];const ctx={callbackQuery:{message:{message_id:991,photo:[{}]}},async editMessageMedia(media,options){calls.push({method:'editMessageMedia',messageId:this.callbackQuery.message.message_id,media,options});return 'edited';},async replyWithPhoto(){calls.push({method:'replyWithPhoto'});}};
 const result=await renderStorePhoto(ctx,'product-file','iPhone\n\nDetails',{reply_markup:{inline_keyboard:[]}});
 assert.equal(result,'edited');assert.equal(calls.length,1);assert.equal(calls[0].method,'editMessageMedia');assert.equal(calls[0].messageId,991);assert.equal(calls[0].media.media,'product-file');
});
test('first store entry from a text menu sends the configured poster once',async()=>{
 const calls=[];const ctx={callbackQuery:{message:{message_id:42,text:'menu'}},async replyWithPhoto(fileId,options){calls.push({fileId,options});return 'sent';}};
 const result=await renderStorePhoto(ctx,'store-poster','Store',{reply_markup:{inline_keyboard:[]}},{initial:true});
 assert.equal(result,'sent');assert.equal(calls.length,1);assert.equal(calls[0].fileId,'store-poster');
});
test('store flow refuses to replace a non-photo callback message after entry',async()=>{
 const ctx={callbackQuery:{message:{message_id:43,text:'unexpected'}},async replyWithPhoto(){assert.fail('must not send a second message');}};
 await assert.rejects(renderStorePhoto(ctx,'poster','caption',{reply_markup:{inline_keyboard:[]}}),/پیام فروشگاه تصویری نیست/);
});
test('store routes are dynamic, admin-only, and include the installment switch',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 const registration=readFileSync(new URL('../../src/bot/register.js',import.meta.url),'utf8');
 const migration=readFileSync(new URL('../../src/database/migrations/20261214_002_dynamic_store_categories.sql',import.meta.url),'utf8');
 const rolesMigration=readFileSync(new URL('../../src/database/migrations/20261214_003_admin_store_roles.sql',import.meta.url),'utf8');
 assert.match(registration,/registerStoreHandlers\(bot\)/);
 assert.match(handler,/bot\.action\('user:store'/);
 assert.match(handler,/store:category:/);
 assert.doesNotMatch(handler,/new_phone|used_phone|accessory/);
 assert.match(handler,/admin:store:installments-toggle/);
 assert.ok(handler.includes('if(!(await adminOnly(ctx)))return denied(ctx)'));
 assert.match(migration,/CREATE TABLE IF NOT EXISTS store_categories/);
 assert.match(migration,/CREATE TABLE IF NOT EXISTS store_product_categories/);
 assert.match(migration,/ON DELETE RESTRICT/);
 assert.match(migration,/information_schema\.COLUMNS/);
});
test('store category poster and caption are stored per category with global fallback fields',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 assert.match(handler,/category\.poster_file_id/);assert.match(handler,/category\.poster_caption/);assert.match(handler,/storeHomePosterFileId/);
});

test('store admin role is permission-scoped and checks every store route asynchronously',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 const rolesMigration=readFileSync(new URL('../../src/database/migrations/20261214_003_admin_store_roles.sql',import.meta.url),'utf8');
 const permissions=readFileSync(new URL('../../src/modules/admin/permissions.js',import.meta.url),'utf8');
 assert.ok(handler.includes("await hasPermission(ctx.from.id,'store.manage')"));
 assert.ok(handler.includes("admin:store:posters"));
 assert.ok(handler.includes("store_home_poster_photo"));
 assert.ok(handler.includes("store_installments_poster_caption"));
 assert.doesNotMatch(handler,/isConfiguredSuperAdmin/);
 assert.ok(handler.includes('if(!(await adminOnly(ctx)))return denied(ctx)'));
 assert.ok(permissions.includes("store_manager:Object.freeze(['store.manage'])"));
 assert.ok(rolesMigration.includes("'store_manager'"));
 assert.ok(rolesMigration.includes("'store_home_poster_photo'"));
});

test('store manager role is limited to the store section and super admin retains full access',()=>{
 const admin=readFileSync(new URL('../../src/bot/handlers/admin.handler.js',import.meta.url),'utf8');
 const permissions=readFileSync(new URL('../../src/modules/admin/permissions.js',import.meta.url),'utf8');
 assert.ok(admin.includes("store_manager:['store.manage']"));
 assert.ok(admin.includes("await hasPermission(ctx.from.id,'*')"));
 assert.ok(!admin.includes('isConfiguredSuperAdmin(ctx.from.id)'));
 assert.ok(permissions.includes("system_owner:Object.freeze(['*'])"));
 assert.ok(permissions.includes("general_manager:Object.freeze(['*'])"));
});

test('store home respects an intentionally cleared poster caption',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 assert.match(handler,/storeHomePosterCaption\?\?['"]به فروشگاه خوش آمدید\./);
 assert.doesNotMatch(handler,/storeHomePosterCaption\s*\|\|/);
});

test('returning to the text-only main menu removes the storefront photo message',()=>{
 const menu=readFileSync(new URL('../../src/bot/helpers/user-menu.js',import.meta.url),'utf8');
 assert.match(menu,/return screenWithoutPoster\(ctx,text,keyboard/);
 assert.doesNotMatch(menu,/editMessageCaption\(text,keyboard\)/);
});

test('user storefront routes reject inactive categories and inactive ancestors',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 assert.match(handler,/async function isCategoryAvailable\(category\)/);
 assert.match(handler,/while\(current\)[\s\S]*?if\(!Number\(current\.is_active\)\)return false/);
 assert.match(handler,/if\(!c\|\|!\(await isCategoryAvailable\(c\)\)\)/);
 assert.match(handler,/async function showProduct\([\s\S]*?isCategoryAvailable\(c\)/);
});

test('store admin poster screens do not display escaped newline markers',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 assert.equal(handler.includes('\\\\n'),false);
});


test('category movement swaps sibling positions deterministically and preserves parent scope',async()=>{
 const calls=[];const siblings=[{id:11,display_order:1},{id:12,display_order:2},{id:13,display_order:3}];
 const db={async execute(sql,params){calls.push({sql,params});if(sql.startsWith('SELECT id,parent_id'))return [[{id:12,parent_id:7,title:'B',is_active:1,display_order:0}],[]];if(sql.startsWith('SELECT id,display_order FROM store_categories'))return [siblings,[]];if(sql.startsWith('SELECT id,parent_id,title'))return [[{id:12,parent_id:7,title:'B',display_order:2}],[]];return [{affectedRows:1},[]];}};
 await moveStoreCategory({id:12,direction:1,adminTelegramId:'12345',executor:db});
 const updates=calls.filter(x=>x.sql.startsWith('UPDATE store_categories SET display_order'));
 assert.equal(updates.length,3);assert.deepEqual(updates.map(x=>x.params[2]),[11,13,12]);assert.ok(calls.some(x=>x.sql.includes('parent_id <=> ?')&&x.sql.includes('ORDER BY id FOR UPDATE')));
});

test('session authorization fixes invalidate incompatible workflows and guard stale wizard collisions',()=>{
 const admin=readFileSync(new URL('../../src/bot/handlers/admin.handler.js',import.meta.url),'utf8');
 const access=readFileSync(new URL('../../src/modules/admin/admin-access.service.js',import.meta.url),'utf8');
 const sessions=readFileSync(new URL('../../src/modules/admin/admin-text-sessions.js',import.meta.url),'utf8');
 const store=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 assert.match(admin,/if\(staleWizard\)return false/);assert.match(access,/clearAdminTextSessions\(\{telegramUserId:targetId,executor:c\}\)/);
 assert.match(sessions,/\['store_admin_sessions'/);assert.match(store,/clearAdminTextSessions\(\{telegramUserId:ctx\.from\.id,keep:'store_admin_sessions'\}\)/);
});


test('store session upsert refreshes activity before advancing its replay cursor',()=>{
 const service=readFileSync(new URL('../../src/modules/store/store-session.service.js',import.meta.url),'utf8');
 assert.match(service,/updated_at=IF\(VALUES\(last_update_id\)>last_update_id,UTC_TIMESTAMP\(\),updated_at\),step=/);
 assert.ok(service.indexOf('updated_at=IF')<service.indexOf('last_update_id=GREATEST'));
});

test('category reorder locks sibling rows in stable primary-key order',()=>{
 const service=readFileSync(new URL('../../src/modules/store/store.service.js',import.meta.url),'utf8');
 assert.ok(service.includes('SELECT id,display_order FROM store_categories WHERE parent_id <=> ? ORDER BY id FOR UPDATE'));
 assert.match(service,/sort\(\(a,b\)=>Number\(a\.display_order\)-Number\(b\.display_order\)\|\|Number\(a\.id\)-Number\(b\.id\)\)/);
});

test('store menu keeps after-lottery custom buttons directly after campaigns',()=>{
 const keyboard=userMenuKeyboard('کمپین‌ها',[{id:7,title:'دکمه سفارشی',placement:'after_lottery'}],{}, {enabled:{store:true}});
 const labels=keyboard.reply_markup.inline_keyboard.flat().map(button=>button.text);
 assert.equal(labels[0],'کمپین‌ها');
 assert.equal(labels[1],'دکمه سفارشی');
 assert.equal(labels[2],'🛍 فروشگاه');
});

test('storefront callbacks are blocked when the store menu is disabled',async()=>{
 const {storefrontIsEnabled}=await import('../../src/bot/handlers/store.handler.js');
 assert.equal(storefrontIsEnabled({storeMenuEnabled:true,storeHomePosterFileId:'file'}),true);
 assert.equal(storefrontIsEnabled({storeMenuEnabled:true}),false);
 assert.equal(storefrontIsEnabled({storeMenuEnabled:false,storeHomePosterFileId:'file'}),false);
 assert.equal(storefrontIsEnabled({}),false);
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 assert.match(handler,/bot\.action\(\/\^store:/);
 assert.match(handler,/bot\.action\('user:store',[\s\S]*?requireStorefrontEnabled/);
});

test('store requires its configured poster and never borrows the main-menu photo',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 assert.match(handler,/const s=await getBotSettings\(\),photo=s\.storeHomePosterFileId/);
 assert.doesNotMatch(handler,/storeHomePosterFileId\|\|ctx\.callbackQuery/);
});

test('expired store sessions are deleted only if the same session cursor is still expired',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 assert.match(handler,/updated_at<DATE_SUB\(UTC_TIMESTAMP\(\),INTERVAL 24 HOUR\)/);
 assert.match(handler,/DELETE FROM store_admin_sessions WHERE telegram_user_id=\? AND last_update_id=\? AND updated_at<DATE_SUB/);
});

test('store poster removal disables visibility atomically in both admin entry points',()=>{
 const store=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 const admin=readFileSync(new URL('../../src/bot/handlers/admin.handler.js',import.meta.url),'utf8');
 assert.match(store,/saveSettings\(ctx,\[\[slot\.fileKey,null\],\.\.\.\(key==='storeHome'\?/);
 assert.match(admin,/saveBotSettingsFromAdmin\(ctx,\[\[s\.fileKey,null\],\.\.\.\(ctx\.match\[1\]==='storeHome'\?/);
});

test('main menu hides storefront unless both visibility and the required poster are configured',()=>{
 const menu=readFileSync(new URL('../../src/bot/helpers/user-menu.js',import.meta.url),'utf8');
 assert.match(menu,/store:settings\.storeMenuEnabled&&Boolean\(settings\.storeHomePosterFileId\)/);
});

test('store catalog writes and session consumption share one transaction',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 assert.match(handler,/async function consumeStoreSession[\s\S]*?beginTransaction\(\)[\s\S]*?DELETE FROM store_admin_sessions WHERE telegram_user_id=\? AND last_update_id=\?[\s\S]*?commit\(\)/);
 assert.match(handler,/createStoreProduct\(\{[\s\S]*?executor\}\)/);
 assert.match(handler,/createStoreCategory\(\{[\s\S]*?executor\}\)/);
});

test('store wizard prompts for the expected message type and cancellation uses a session cursor',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 assert.match(handler,/منتظر دریافت متن هستیم/);
 assert.match(handler,/منتظر دریافت تصویر هستیم/);
 assert.match(handler,/DELETE FROM store_admin_sessions WHERE telegram_user_id=\? AND last_update_id=\?/);
 assert.match(handler,/async function advanceStoreSession[\s\S]*?WHERE telegram_user_id=\? AND last_update_id=\?/);
});

test('installment visibility toggle persists the inverse state using the correct enabled encoding',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/store.handler.js',import.meta.url),'utf8');
 assert.match(handler,/const s=await getBotSettings\(\),next=!s\.storeInstallmentsEnabled;await saveSetting\(ctx,BOT_SETTING_KEYS\.storeInstallmentsEnabled,next\?'1':'0'\);await ctx\.answerCbQuery\(next\?'شرایط اقساط فعال شد\.':'شرایط اقساط غیرفعال شد\.'\)/);
});
