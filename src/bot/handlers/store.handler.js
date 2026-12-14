import {Markup} from 'telegraf';
import {pool} from '../../database/pool.js';
import {isConfiguredSuperAdmin} from '../../modules/admin/admin-role.service.js';
import {getBotSettings} from '../../modules/bot-settings/bot-settings.service.js';
import {createStoreProduct,deleteStoreProduct,getStoreProduct,listStoreProducts,setStoreProductActive,updateStoreProduct} from '../../modules/store/store.service.js';

const CATEGORY_LABELS={new_phone:'گوشی نو',used_phone:'گوشی دست دوم',accessory:'جانبی'};
const CATEGORY_KEYS=new Set(Object.keys(CATEGORY_LABELS));
const DEFAULT_CAPTIONS={
  home:'به فروشگاه iStore خوش آمدید. دسته موردنظر را انتخاب کنید.',
  phone:'نوع گوشی موردنظر را انتخاب کنید.',
  accessories:'محصولات جانبی فروشگاه',
  installments:'شرایط خرید اقساطی'
};
const PHOTO_SETTINGS={
  home:{file:'storeHomePosterFileId',caption:'storeHomePosterCaption',fallback:DEFAULT_CAPTIONS.home},
  phone:{file:'storePhonePosterFileId',caption:'storePhonePosterCaption',fallback:DEFAULT_CAPTIONS.phone},
  accessories:{file:'storeAccessoriesPosterFileId',caption:'storeAccessoriesPosterCaption',fallback:DEFAULT_CAPTIONS.accessories},
  installments:{file:'storeInstallmentsPosterFileId',caption:'storeInstallmentsPosterCaption',fallback:DEFAULT_CAPTIONS.installments}
};
const adminOnly=ctx=>Boolean(ctx.from?.id&&isConfiguredSuperAdmin(ctx.from.id));
const denied=ctx=>ctx.answerCbQuery('فقط مدیر کل به مدیریت فروشگاه دسترسی دارد.',{show_alert:true});
function keyboard(rows){return Markup.inlineKeyboard(rows);}
function baseButtons(){return [[Markup.button.callback('بازگشت به فروشگاه','store:home')],[Markup.button.callback('بازگشت به منوی اصلی','user:home')]];}
async function renderPhoto(ctx,fileId,caption,markup,{initial=false}={}){
  if(!fileId)throw new Error('پوستر اصلی فروشگاه ثبت نشده است.');
  const replyMarkup=markup?.reply_markup??markup;
  const message=ctx.callbackQuery?.message;
  if(message?.photo?.length){
    try{return await ctx.editMessageMedia({type:'photo',media:fileId,caption:String(caption??'').slice(0,1024)},{reply_markup:replyMarkup});}
    catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;throw error;}
  }
  if(message&&!initial)throw new Error('پیام فروشگاه تصویری نیست؛ برای حفظ شناسه پیام، فروشگاه را دوباره از منوی اصلی باز کنید.');
  return ctx.replyWithPhoto(fileId,{caption:String(caption??'').slice(0,1024),reply_markup:replyMarkup});
}
function sectionCaption(settings,key){const s=PHOTO_SETTINGS[key];return settings[s.caption]??s.fallback;}
async function showStoreHome(ctx,{initial=false}={}){
  const settings=await getBotSettings();
  if(!settings.storeHomePosterFileId){
    if(ctx.callbackQuery)return ctx.answerCbQuery('فروشگاه هنوز آماده نشده است. پوستر اصلی باید توسط مدیریت ثبت شود.',{show_alert:true});
    return ctx.reply('فروشگاه در حال آماده‌سازی است.');
  }
  const rows=[
    [Markup.button.callback('📱 گوشی','store:phones'),Markup.button.callback('🎧 جانبی','store:category:accessory')],
    [Markup.button.callback('💳 شرایط اقساط','store:installments')],
    [Markup.button.callback('بازگشت به منوی اصلی','user:home')]
  ];
  return renderPhoto(ctx,settings.storeHomePosterFileId,sectionCaption(settings,'home'),keyboard(rows),{initial});
}
async function showPhoneTypes(ctx){
  const settings=await getBotSettings(),file=settings.storePhonePosterFileId||settings.storeHomePosterFileId;
  const caption=settings.storePhonePosterFileId?sectionCaption(settings,'phone'):sectionCaption(settings,'home');
  return renderPhoto(ctx,file,caption,keyboard([
    [Markup.button.callback('گوشی نو','store:category:new_phone')],
    [Markup.button.callback('گوشی دست دوم','store:category:used_phone')],
    [Markup.button.callback('بازگشت به فروشگاه','store:home')],
    [Markup.button.callback('بازگشت به منوی اصلی','user:home')]
  ]));
}
async function showEmptyCategory(ctx,category){
  const settings=await getBotSettings();
  const key=category==='accessory'?'accessories':category==='new_phone'||category==='used_phone'?'phone':'home';
  const file=settings[PHOTO_SETTINGS[key].file]||settings.storeHomePosterFileId;
  const caption=(settings[PHOTO_SETTINGS[key].caption]??PHOTO_SETTINGS[key].fallback)+'\n\nدر حال حاضر محصول فعالی در این دسته ثبت نشده است.';
  const rows=[];
  if(category==='new_phone'||category==='used_phone')rows.push([Markup.button.callback('بازگشت به انتخاب گوشی','store:phones')]);
  rows.push(...baseButtons());
  return renderPhoto(ctx,file,caption,keyboard(rows));
}
async function showProduct(ctx,category,index=0){
  if(!CATEGORY_KEYS.has(category))return ctx.answerCbQuery('دسته‌بندی معتبر نیست.',{show_alert:true});
  const products=await listStoreProducts(category,{executor:pool});
  if(!products.length)return showEmptyCategory(ctx,category);
  const current=Math.max(0,Math.min(products.length-1,Number(index)||0)),product=products[current];
  const rows=[[
    ...(current>0?[Markup.button.callback('قبلی','store:nav:'+category+':'+(current-1))]:[]),
    Markup.button.callback('فهرست','store:list:'+category+':0'),
    ...(current+1<products.length?[Markup.button.callback('بعدی','store:nav:'+category+':'+(current+1))]:[])
  ]];
  if(category==='new_phone'||category==='used_phone')rows.push([Markup.button.callback('بازگشت به انتخاب گوشی','store:phones')]);
  rows.push([Markup.button.callback('بازگشت به فروشگاه','store:home'),Markup.button.callback('بازگشت به منوی اصلی','user:home')]);
  const caption=product.title+'\n\n'+product.description;
  return renderPhoto(ctx,product.telegram_file_id,caption,keyboard(rows));
}
async function showProductList(ctx,category,page=0){
  if(!CATEGORY_KEYS.has(category))return ctx.answerCbQuery('دسته‌بندی معتبر نیست.',{show_alert:true});
  const products=await listStoreProducts(category,{executor:pool});
  if(!products.length)return showEmptyCategory(ctx,category);
  const pageSize=12,pages=Math.max(1,Math.ceil(products.length/pageSize)),current=Math.max(0,Math.min(pages-1,Number(page)||0));
  const visible=products.slice(current*pageSize,(current+1)*pageSize);
  const buttons=visible.map(p=>[Markup.button.callback(p.title.slice(0,60),'store:select:'+category+':'+p.id)]);
  const nav=[];if(current>0)nav.push(Markup.button.callback('صفحه قبل','store:list:'+category+':'+(current-1)));if(current+1<pages)nav.push(Markup.button.callback('صفحه بعد','store:list:'+category+':'+(current+1)));if(nav.length)buttons.push(nav);
  buttons.push([Markup.button.callback('بازگشت به محصولات','store:category:'+category)]);
  if(category==='new_phone'||category==='used_phone')buttons.push([Markup.button.callback('بازگشت به انتخاب گوشی','store:phones')]);
  buttons.push(...baseButtons());
  const settings=await getBotSettings(),key=category==='accessory'?'accessories':'phone';
  const file=settings[PHOTO_SETTINGS[key].file]||settings.storeHomePosterFileId;
  const caption='فهرست '+CATEGORY_LABELS[category]+'\nمحصول را برای مشاهده تصویر و توضیحات انتخاب کنید.\nصفحه '+(current+1)+' از '+pages;
  return renderPhoto(ctx,file,caption,keyboard(buttons));
}
async function showInstallments(ctx){
  const settings=await getBotSettings(),file=settings.storeInstallmentsPosterFileId||settings.storeHomePosterFileId;
  return renderPhoto(ctx,file,sectionCaption(settings,'installments'),keyboard(baseButtons()));
}
async function showAdminHome(ctx){
  const text='🛍 مدیریت فروشگاه\n\nدسته محصولات موردنظر را انتخاب کنید. پوسترها و کپشن‌های فروشگاه از بخش «مدیریت پوسترها» قابل تنظیم‌اند.',keyboard([
    [Markup.button.callback('📱 گوشی نو','admin:store:products:new_phone')],
    [Markup.button.callback('📱 گوشی دست دوم','admin:store:products:used_phone')],
    [Markup.button.callback('🎧 جانبی','admin:store:products:accessory')],
    [Markup.button.callback('🖼 تنظیم پوسترها و کپشن‌ها','admin:bot-settings:posters')],
    [Markup.button.callback('✏️ عنوان و نمایش دکمه فروشگاه','admin:bot-settings:menu-buttons')],
    [Markup.button.callback('👁 روشن/خاموش و چیدمان','admin:bot-settings:menu-display')],
    [Markup.button.callback('↩️ بازگشت به تنظیمات ربات','admin:bot-settings')]
  ]);
  if(ctx.callbackQuery)return ctx.editMessageText(text,keyboard([
    [Markup.button.callback('📱 گوشی نو','admin:store:products:new_phone')],
    [Markup.button.callback('📱 گوشی دست دوم','admin:store:products:used_phone')],
    [Markup.button.callback('🎧 جانبی','admin:store:products:accessory')],
    [Markup.button.callback('🖼 تنظیم پوسترها و کپشن‌ها','admin:bot-settings:posters')],
    [Markup.button.callback('✏️ عنوان و نمایش دکمه فروشگاه','admin:bot-settings:menu-buttons')],
    [Markup.button.callback('👁 روشن/خاموش و چیدمان','admin:bot-settings:menu-display')],
    [Markup.button.callback('↩️ بازگشت به تنظیمات ربات','admin:bot-settings')]
  ]));
  return ctx.reply(text,keyboard([
    [Markup.button.callback('📱 گوشی نو','admin:store:products:new_phone')],
    [Markup.button.callback('📱 گوشی دست دوم','admin:store:products:used_phone')],
    [Markup.button.callback('🎧 جانبی','admin:store:products:accessory')],
    [Markup.button.callback('🖼 تنظیم پوسترها و کپشن‌ها','admin:bot-settings:posters')],
    [Markup.button.callback('✏️ عنوان و نمایش دکمه فروشگاه','admin:bot-settings:menu-buttons')],
    [Markup.button.callback('👁 روشن/خاموش و چیدمان','admin:bot-settings:menu-display')],
    [Markup.button.callback('↩️ بازگشت به تنظیمات ربات','admin:bot-settings')]
  ]));
}
async function showAdminProducts(ctx,category){
  if(!CATEGORY_KEYS.has(category))return ctx.answerCbQuery('دسته‌بندی معتبر نیست.',{show_alert:true});
  const products=await listStoreProducts(category,{activeOnly:false,executor:pool});
  const rows=products.map(p=>[Markup.button.callback((Number(p.is_active)?'🟢 ':'⚫ ')+p.title+' | #'+p.id,'admin:store:product:'+p.id)]);
  rows.push([Markup.button.callback('➕ افزودن محصول','admin:store:add:'+category)]);
  rows.push([Markup.button.callback('↩️ بازگشت به مدیریت فروشگاه','admin:store:manage')]);
  return ctx.editMessageText('مدیریت محصولات «'+CATEGORY_LABELS[category]+'»\nتعداد: '+products.length+'\n\nمحصولات غیرفعال فقط برای مدیریت نمایش داده می‌شوند.',keyboard(rows));
}
async function showAdminProduct(ctx,id){
  const p=await getStoreProduct(id,{executor:pool});if(!p)return showAdminHome(ctx);
  return ctx.editMessageText('محصول #'+p.id+'\nدسته: '+CATEGORY_LABELS[p.category]+'\nعنوان: '+p.title+'\nوضعیت: '+(Number(p.is_active)?'فعال':'غیرفعال')+'\n\nتوضیحات:\n'+p.description,keyboard([
    [Markup.button.callback('✏️ ویرایش عنوان','admin:store:edit-title:'+p.id)],
    [Markup.button.callback('📝 ویرایش توضیحات','admin:store:edit-description:'+p.id)],
    [Markup.button.callback('🖼 جایگزینی عکس','admin:store:edit-photo:'+p.id)],
    [Markup.button.callback(Number(p.is_active)?'غیرفعال‌سازی':'فعال‌سازی','admin:store:toggle:'+p.id)],
    [Markup.button.callback('🗑 حذف محصول','admin:store:delete:'+p.id)],
    [Markup.button.callback('↩️ بازگشت به دسته','admin:store:products:'+p.category)]
  ]));
}
async function beginAdminSession(ctx,step,category,productId=null,payload={}){
  const updateId=Number(ctx.update?.update_id);if(!Number.isSafeInteger(updateId))throw new TypeError('شناسه درخواست معتبر نیست.');
  await pool.execute('INSERT INTO store_admin_sessions(telegram_user_id,step,category,product_id,payload,last_update_id) VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>last_update_id,VALUES(step),step),category=IF(VALUES(last_update_id)>last_update_id,VALUES(category),category),product_id=IF(VALUES(last_update_id)>last_update_id,VALUES(product_id),product_id),payload=IF(VALUES(last_update_id)>last_update_id,VALUES(payload),payload),last_update_id=GREATEST(last_update_id,VALUES(last_update_id)),updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at)',[String(ctx.from.id),step,category,productId,JSON.stringify(payload),updateId]);
}
async function updateAdminSession(ctx,session,step,payload){
  const updateId=Number(ctx.update?.update_id);if(!Number.isSafeInteger(updateId)||updateId<=Number(session.last_update_id))return false;
  const [result]=await pool.execute('UPDATE store_admin_sessions SET step=?,payload=?,last_update_id=?,updated_at=UTC_TIMESTAMP() WHERE telegram_user_id=? AND step=? AND last_update_id=?',[step,JSON.stringify(payload),updateId,String(ctx.from.id),session.step,session.last_update_id]);
  return result.affectedRows===1;
}
async function readAdminSession(ctx){
  const [[s]]=await pool.execute('SELECT step,category,product_id,payload,last_update_id,updated_at FROM store_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
  if(!s)return null;
  if(Date.now()-new Date(s.updated_at).getTime()>24*60*60*1000){await pool.execute('DELETE FROM store_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);return null;}
  return {...s,payload:typeof s.payload==='string'?JSON.parse(s.payload):s.payload};
}
async function showAdminInputPrompt(ctx,text){return ctx.reply(text,keyboard([[Markup.button.callback('✖️ لغو','admin:store:cancel')]]));}
export function registerStoreHandlers(bot){
  bot.action('user:store',async ctx=>{await ctx.answerCbQuery();return showStoreHome(ctx,{initial:true});});
  bot.action('store:home',async ctx=>{await ctx.answerCbQuery();return showStoreHome(ctx);});
  bot.action('store:phones',async ctx=>{await ctx.answerCbQuery();return showPhoneTypes(ctx);});
  bot.action('store:installments',async ctx=>{await ctx.answerCbQuery();return showInstallments(ctx);});
  bot.action(/^store:category:(new_phone|used_phone|accessory)$/,async ctx=>{await ctx.answerCbQuery();return showProduct(ctx,ctx.match[1],0);});
  bot.action(/^store:nav:(new_phone|used_phone|accessory):(\\d+)$/,async ctx=>{await ctx.answerCbQuery();return showProduct(ctx,ctx.match[1],Number(ctx.match[2]));});
  bot.action(/^store:list:(new_phone|used_phone|accessory):(\\d+)$/,async ctx=>{await ctx.answerCbQuery();return showProductList(ctx,ctx.match[1],Number(ctx.match[2]));});
  bot.action(/^store:select:(new_phone|used_phone|accessory):(\\d+)$/,async ctx=>{await ctx.answerCbQuery();const p=await getStoreProduct(Number(ctx.match[2]),{activeOnly:true,executor:pool});if(!p||p.category!==ctx.match[1])return showProductList(ctx,ctx.match[1],0);const all=await listStoreProducts(ctx.match[1],{executor:pool});return showProduct(ctx,ctx.match[1],all.findIndex(x=>Number(x.id)===Number(p.id)));});
  bot.action('admin:store:manage',async ctx=>{if(!adminOnly(ctx))return denied(ctx);await ctx.answerCbQuery();return showAdminHome(ctx);});
  bot.action(/^admin:store:products:(new_phone|used_phone|accessory)$/,async ctx=>{if(!adminOnly(ctx))return denied(ctx);await ctx.answerCbQuery();return showAdminProducts(ctx,ctx.match[1]);});
  bot.action(/^admin:store:add:(new_phone|used_phone|accessory)$/,async ctx=>{if(!adminOnly(ctx))return denied(ctx);await beginAdminSession(ctx,'create_title',ctx.match[1]);await ctx.answerCbQuery();return showAdminInputPrompt(ctx,'عنوان محصول را ارسال کنید (حداکثر ۱۵۰ نویسه).');});
  bot.action(/^admin:store:product:(\\d+)$/,async ctx=>{if(!adminOnly(ctx))return denied(ctx);await ctx.answerCbQuery();return showAdminProduct(ctx,Number(ctx.match[1]));});
  bot.action(/^admin:store:edit-title:(\\d+)$/,async ctx=>{if(!adminOnly(ctx))return denied(ctx);const p=await getStoreProduct(Number(ctx.match[1]),{executor:pool});if(!p)return ctx.answerCbQuery('محصول پیدا نشد.',{show_alert:true});await beginAdminSession(ctx,'edit_title',p.category,p.id);await ctx.answerCbQuery();return showAdminInputPrompt(ctx,'عنوان جدید محصول را ارسال کنید.');});
  bot.action(/^admin:store:edit-description:(\\d+)$/,async ctx=>{if(!adminOnly(ctx))return denied(ctx);const p=await getStoreProduct(Number(ctx.match[1]),{executor:pool});if(!p)return ctx.answerCbQuery('محصول پیدا نشد.',{show_alert:true});await beginAdminSession(ctx,'edit_description',p.category,p.id);await ctx.answerCbQuery();return showAdminInputPrompt(ctx,'توضیحات جدید محصول را ارسال کنید (حداکثر ۸۰۰ نویسه).');});
  bot.action(/^admin:store:edit-photo:(\\d+)$/,async ctx=>{if(!adminOnly(ctx))return denied(ctx);const p=await getStoreProduct(Number(ctx.match[1]),{executor:pool});if(!p)return ctx.answerCbQuery('محصول پیدا نشد.',{show_alert:true});await beginAdminSession(ctx,'edit_photo',p.category,p.id);await ctx.answerCbQuery();return showAdminInputPrompt(ctx,'عکس جدید محصول را ارسال کنید.');});
  bot.action(/^admin:store:toggle:(\\d+)$/,async ctx=>{if(!adminOnly(ctx))return denied(ctx);const p=await getStoreProduct(Number(ctx.match[1]),{executor:pool});if(!p)return ctx.answerCbQuery('محصول پیدا نشد.',{show_alert:true});await setStoreProductActive({id:p.id,active:!Number(p.is_active),adminTelegramId:ctx.from.id,executor:pool});await ctx.answerCbQuery('وضعیت محصول تغییر کرد.');return showAdminProduct(ctx,p.id);});
  bot.action(/^admin:store:delete:(\\d+)$/,async ctx=>{if(!adminOnly(ctx))return denied(ctx);const p=await getStoreProduct(Number(ctx.match[1]),{executor:pool});if(!p)return ctx.answerCbQuery('محصول پیدا نشد.',{show_alert:true});await ctx.answerCbQuery();return ctx.editMessageText('محصول «'+p.title+'» حذف شود؟',keyboard([[Markup.button.callback('تأیید حذف','admin:store:delete-confirm:'+p.id)],[Markup.button.callback('انصراف','admin:store:product:'+p.id)]]));});
  bot.action(/^admin:store:delete-confirm:(\\d+)$/,async ctx=>{if(!adminOnly(ctx))return denied(ctx);const p=await getStoreProduct(Number(ctx.match[1]),{executor:pool});if(!p)return ctx.answerCbQuery('محصول پیدا نشد.',{show_alert:true});await deleteStoreProduct({id:p.id,adminTelegramId:ctx.from.id,executor:pool});await ctx.answerCbQuery('محصول حذف شد.');return showAdminProducts(ctx,p.category);});
  bot.action('admin:store:cancel',async ctx=>{if(!adminOnly(ctx))return denied(ctx);const [result]=await pool.execute('DELETE FROM store_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);await ctx.answerCbQuery('مرحله لغو شد.');return result.affectedRows?showAdminHome(ctx):showAdminHome(ctx);});
  bot.on('photo',async(ctx,next)=>{
    if(!adminOnly(ctx))return next();
    const session=await readAdminSession(ctx);if(!session)return next();
    if(!['create_photo','edit_photo'].includes(session.step))return ctx.reply('در حال حاضر منتظر دریافت متن هستیم.');
    if(Number(ctx.update?.update_id)<=Number(session.last_update_id))return ctx.reply('این عکس قدیمی یا تکراری است؛ تصویر را دوباره ارسال کنید.');
    const fileId=ctx.message.photo.at(-1)?.file_id;if(!fileId)return ctx.reply('تصویر معتبر دریافت نشد.');
    try{
      if(session.step==='create_photo'){
        const product=await createStoreProduct({category:session.category,title:session.payload.title,description:session.payload.description,telegramFileId:fileId,adminTelegramId:ctx.from.id,executor:pool});
        await pool.execute('DELETE FROM store_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),session.last_update_id]);
        return ctx.reply('محصول «'+product.title+'» ثبت شد.',keyboard([[Markup.button.callback('مشاهده محصول','admin:store:product:'+product.id)],[Markup.button.callback('بازگشت به دسته','admin:store:products:'+product.category)]]));
      }
      await updateStoreProduct({id:session.product_id,field:'telegram_file_id',value:fileId,adminTelegramId:ctx.from.id,executor:pool});
      await pool.execute('DELETE FROM store_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),session.last_update_id]);
      return ctx.reply('تصویر محصول جایگزین شد.',keyboard([[Markup.button.callback('بازگشت به محصول','admin:store:product:'+session.product_id)]]));
    }catch(error){return ctx.reply(error.message||'ذخیره تصویر انجام نشد.');}
  });
  bot.on('text',async(ctx,next)=>{
    if(!adminOnly(ctx))return next();
    const session=await readAdminSession(ctx);if(!session)return next();
    const updateId=Number(ctx.update?.update_id);if(!Number.isSafeInteger(updateId)||updateId<=Number(session.last_update_id))return ctx.reply('این پیام قدیمی یا تکراری است؛ مرحله فعلی را ادامه دهید.');
    const raw=String(ctx.message.text||'').trim();if(/^\\/cancel(?:@\\w+)?$/i.test(raw)){await pool.execute('DELETE FROM store_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);return showAdminHome(ctx);}
    if(raw.startsWith('/'))return next();
    try{
      if(session.step==='create_title'){
        if(!raw||raw.length>150)return ctx.reply('عنوان باید بین ۱ تا ۱۵۰ نویسه باشد.');
        const ok=await updateAdminSession(ctx,session,'create_description',{title:raw});if(!ok)return ctx.reply('نشست تغییر کرده است؛ دوباره شروع کنید.');
        return ctx.reply('توضیحات محصول را ارسال کنید (حداکثر ۸۰۰ نویسه).');
      }
      if(session.step==='create_description'){
        if(!raw||raw.length>800)return ctx.reply('توضیحات باید بین ۱ تا ۸۰۰ نویسه باشد.');
        const ok=await updateAdminSession(ctx,session,'create_photo',{...session.payload,description:raw});if(!ok)return ctx.reply('نشست تغییر کرده است؛ دوباره شروع کنید.');
        return ctx.reply('اکنون عکس محصول را ارسال کنید.');
      }
      if(session.step==='edit_title'||session.step==='edit_description'){
        const field=session.step==='edit_title'?'title':'description',max=field==='title'?150:800;
        if(!raw||raw.length>max)return ctx.reply('متن واردشده باید بین ۱ تا '+max+' نویسه باشد.');
        await updateStoreProduct({id:session.product_id,field,value:raw,adminTelegramId:ctx.from.id,executor:pool});
        await pool.execute('DELETE FROM store_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),session.last_update_id]);
        return ctx.reply('اطلاعات محصول به‌روزرسانی شد.',keyboard([[Markup.button.callback('بازگشت به محصول','admin:store:product:'+session.product_id)]]));
      }
      if(session.step==='edit_photo')return ctx.reply('برای این مرحله عکس محصول را ارسال کنید.');
    }catch(error){return ctx.reply(error.message||'ذخیره تغییرات انجام نشد.');}
    return next();
  });
}
