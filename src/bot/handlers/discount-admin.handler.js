import {Markup} from 'telegraf';
import {toCsv} from '../../shared/csv.js';
import {pool} from '../../database/pool.js';
import {hasPermission} from '../../modules/admin/admin-role.service.js';
import {
  createCampaignDiscountOffer,
  createDiscountProductGroup,
  createDiscountRedemption,
  getDiscountCodeForRedemption,
  getDiscountReport,
  listDiscountCampaigns,
  listDiscountProductGroups,
  previewEligibleDiscountRecipients,
  renameDiscountProductGroup,
  setDiscountProductGroupStatus
} from '../../modules/discounts/discount.service.js';
import {formatTehranDateTime,parseJalaliDateTime} from '../../shared/datetime.js';
import {getDiscountOfferMessageTemplate,getDiscountCodeNotificationTemplate,renderDiscountOfferMessage,renderDiscountCodeNotification,saveDiscountOfferMessageTemplate,saveDiscountCodeNotificationTemplate} from '../../modules/discounts/discount-offer-message.service.js';

const canManage=async ctx=>Boolean(ctx.from?.id&&await hasPermission(ctx.from.id,'*'));
const canRedeem=async ctx=>Boolean(ctx.from?.id&&await hasPermission(ctx.from.id,'*'));
const denied=ctx=>ctx.answerCbQuery('برای این عملیات مجوز ندارید.',{show_alert:true});
const digits=value=>String(value??'').replace(/[۰-۹٠-٩]/g,d=>({'۰':'0','۱':'1','۲':'2','۳':'3','۴':'4','۵':'5','۶':'6','۷':'7','۸':'8','۹':'9','٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9'}[d]));
const money=value=>Number(value||0).toLocaleString('fa-IR');
const buttonText=value=>{const text=String(value??'');return text.length>64?text.slice(0,63)+'…':text;};
const GROUP_PAGE_SIZE=20;

async function respond(ctx,text,keyboard){
  const message=ctx.callbackQuery?.message;
  if(message){
    try{
      if(message.text!==undefined)return await ctx.editMessageText(text,keyboard);
      if(message.caption!==undefined)return await ctx.editMessageCaption(text,keyboard);
    }catch(error){
      if(/message is not modified/i.test(String(error?.message||'')))return;
      return ctx.reply(text,keyboard);
    }
  }
  return ctx.reply(text,keyboard);
}

const parsePayload=value=>typeof value==='string'?JSON.parse(value):value||{};

async function getSession(id){
  const [[row]]=await pool.execute(
    'SELECT step,campaign_id,discount_code_id,payload,last_update_id,updated_at FROM discount_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',
    [String(id)]
  );
  if(!row){
    await pool.execute('DELETE FROM discount_admin_sessions WHERE telegram_user_id=? AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(id)]);
    return null;
  }
  return {...row,payload:parsePayload(row.payload)};
}

async function saveSession(ctx,step,fields={}){
  const updateId=Number(ctx.update?.update_id);
  if(!Number.isSafeInteger(updateId))throw new TypeError('شناسه به‌روزرسانی تلگرام معتبر نیست.');
  const current=await getSession(ctx.from.id);
  if(current&&updateId<=Number(current.last_update_id))throw new Error('این پیام یا دکمه قدیمی است؛ فرایند را دوباره آغاز کنید.');
  if(!current){
    const [[searchSession]]=await pool.execute("SELECT step FROM discount_code_search_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id)]);
    const [[templateSession]]=await pool.execute("SELECT step FROM discount_offer_message_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id)]);
    if(searchSession)throw new Error('ابتدا جست‌وجوی کد تخفیف را پایان دهید؛ سپس فرایند مدیریت را آغاز کنید.');
    if(templateSession)throw new Error('ابتدا تنظیم پیام و پوستر را کامل یا لغو کنید؛ سپس فرایند مدیریت را آغاز کنید.');
  }
  const value=(key,fallback)=>Object.hasOwn(fields,key)?fields[key]:(current?.[key]??fallback);
  const campaignId=value('campaign_id',null);
  const codeId=value('discount_code_id',null);
  const payload=Object.hasOwn(fields,'payload')?fields.payload:(current?.payload||{});
  await pool.execute(
    'INSERT INTO discount_admin_sessions(telegram_user_id,step,campaign_id,discount_code_id,payload,last_update_id) VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>last_update_id,VALUES(step),step),campaign_id=IF(VALUES(last_update_id)>last_update_id,VALUES(campaign_id),campaign_id),discount_code_id=IF(VALUES(last_update_id)>last_update_id,VALUES(discount_code_id),discount_code_id),payload=IF(VALUES(last_update_id)>last_update_id,VALUES(payload),payload),updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at),last_update_id=GREATEST(last_update_id,VALUES(last_update_id))',
    [String(ctx.from.id),step,campaignId,codeId,JSON.stringify(payload),updateId]
  );
  return {step,campaign_id:campaignId,discount_code_id:codeId,payload,last_update_id:updateId};
}

async function clearSession(id,expectedUpdateId){
  const [result]=await pool.execute('DELETE FROM discount_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(id),Number(expectedUpdateId)]);
  return Number(result.affectedRows)===1;
}

async function getMessageTemplateSession(id){
  const [[row]]=await pool.execute('SELECT step,campaign_id,payload,last_update_id,updated_at FROM discount_offer_message_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(id)]);
  if(!row){
    await pool.execute('DELETE FROM discount_offer_message_admin_sessions WHERE telegram_user_id=? AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(id)]);
    return null;
  }
  return {...row,payload:parsePayload(row.payload)};
}
async function saveMessageTemplateSession(ctx,step,fields={}){
  const updateId=Number(ctx.update?.update_id);
  if(!Number.isSafeInteger(updateId))throw new TypeError('شناسه به‌روزرسانی تلگرام معتبر نیست.');
  const current=await getMessageTemplateSession(ctx.from.id);
  if(current&&updateId<=Number(current.last_update_id))throw new Error('این پیام یا دکمه قدیمی است؛ فرایند تنظیم پیام را دوباره آغاز کنید.');
  if(!current){
    const [[searchSession]]=await pool.execute("SELECT step FROM discount_code_search_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id)]);
    const [[discountSession]]=await pool.execute("SELECT step FROM discount_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id)]);
    if(searchSession)throw new Error('ابتدا جست‌وجوی کد تخفیف را پایان دهید؛ سپس تنظیم پیام را آغاز کنید.');
    if(discountSession)throw new Error('ابتدا فرایند مدیریت تخفیف را کامل یا لغو کنید؛ سپس تنظیم پیام را آغاز کنید.');
  }
  const campaignId=Object.hasOwn(fields,'campaign_id')?fields.campaign_id:(current?.campaign_id??null);
  const payload=Object.hasOwn(fields,'payload')?fields.payload:(current?.payload||{});
  await pool.execute('INSERT INTO discount_offer_message_admin_sessions(telegram_user_id,step,campaign_id,payload,last_update_id) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>last_update_id,VALUES(step),step),campaign_id=IF(VALUES(last_update_id)>last_update_id,VALUES(campaign_id),campaign_id),payload=IF(VALUES(last_update_id)>last_update_id,VALUES(payload),payload),updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at),last_update_id=GREATEST(last_update_id,VALUES(last_update_id))',[String(ctx.from.id),step,campaignId,JSON.stringify(payload),updateId]);
  return {step,campaign_id:campaignId,payload,last_update_id:updateId};
}
async function clearMessageTemplateSession(id,expectedUpdateId){
  const [result]=await pool.execute('DELETE FROM discount_offer_message_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(id),Number(expectedUpdateId)]);
  return Number(result.affectedRows)===1;
}

const ruleDescription=rule=>rule.mode==='percent'
  ?'درصدی ('+(Number(rule.percentBasisPoints)/100)+'٪)'
  :'مبلغ ثابت ('+money(rule.fixedAmount)+' ریال)';

async function showDiscountHome(ctx){
  const campaigns=await listDiscountCampaigns();
  const buttons=[];
  if(await canManage(ctx))buttons.push([Markup.button.callback('🗂 مدیریت گروه‌های کالایی','admin:discount:groups')]);
  if(await canManage(ctx))buttons.push([Markup.button.callback('✉️ تنظیم پیام اصلی کد تخفیف و پوستر','admin:discount:code-notification-template')]);
  if(await canManage(ctx))buttons.push([Markup.button.callback('✨ تنظیم پیام تبلیغاتی iStore و پوستر','admin:discount:message-template')]);
  for(const campaign of campaigns){
    const label='#'+campaign.id+' '+String(campaign.title).slice(0,30);
    if(campaign.offer_id)buttons.push([Markup.button.callback('📊 گزارش تخفیف | '+label,'admin:discount:report:'+campaign.id)]);
    else if(await canManage(ctx))buttons.push([Markup.button.callback('➕ ایجاد تخفیف | '+label,'admin:discount:offer:'+campaign.id)]);
  }
  if(await canRedeem(ctx))buttons.unshift([Markup.button.callback('🔎 استعلام و اعمال کد تخفیف','admin:discount:redeem')]);
  if(await canRedeem(ctx))buttons.unshift([Markup.button.callback('🔍 جست‌وجو و پیگیری کد تخفیف کاربران','admin:discount-search')]);
  buttons.push([Markup.button.callback('↩️ بازگشت به پنل مدیریت','admin:home')]);
  return respond(ctx,'🎫 مدیریت تخفیف‌های کمپین\n\nپس از تکمیل قرعه‌کشی می‌توانید برای غیر برندگان واجد شرایط، یک کد تخفیف اختصاصی صادر کنید. گروه‌های کالا و نرخ هر گروه را خودتان تعریف می‌کنید.',Markup.inlineKeyboard(buttons));
}

async function showDiscountOfferMessagePreview(ctx,session){
 const keyboard=Markup.inlineKeyboard([[Markup.button.callback('✅ ذخیره قالب پیام','admin:discount:message-template:save:'+session.last_update_id)],[Markup.button.callback('✏️ ویرایش متن','admin:discount:message-template:edit:'+session.last_update_id)],[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+session.last_update_id)]]);
 let text;
 try{text=renderDiscountOfferMessage({messageText:session.payload.messageText,name:'دوست iStore',campaignTitle:session.campaign_id?'کمپین نمونه #'+session.campaign_id:'کمپین نمونه'});}
 catch(error){return respond(ctx,'پیش‌نمایش پیام تبلیغاتی ممکن نیست: '+(error.message||'متن نهایی بیش از حد مجاز است.')+'\nمتن را کوتاه کنید یا ویرایش کنید.',keyboard);}
 if(session.payload.posterFileId)return ctx.replyWithPhoto(session.payload.posterFileId,{caption:text,reply_markup:keyboard.reply_markup});
 return respond(ctx,'پیش‌نمایش پیام تبلیغاتی iStore\n\n'+text,keyboard);
}
async function showDiscountCodeNotificationPreview(ctx,session){
 const keyboard=Markup.inlineKeyboard([[Markup.button.callback('✅ ذخیره قالب پیام','admin:discount:message-template:save:'+session.last_update_id)],[Markup.button.callback('✏️ ویرایش متن','admin:discount:message-template:edit:'+session.last_update_id)],[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+session.last_update_id)]]);
 let text;
 try{text=renderDiscountCodeNotification({messageText:session.payload.messageText,campaignTitle:'PROJECT 13',code:'UST-0123456789ABCDEF',groups:'• گوشی — درصدی (۲٪)\n• لوازم جانبی — مبلغ ثابت (۵۰۰٬۰۰۰ ریال)',expiresAt:'۱۴۰۵/۱۲/۳۰ ۲۳:۵۹'});}
 catch(error){return respond(ctx,'پیش‌نمایش پیام اصلی ممکن نیست: '+(error.message||'متن نهایی بیش از حد مجاز است.')+'\nمتن را کوتاه کنید یا ویرایش کنید.',keyboard);}
 if(session.payload.posterFileId)return ctx.replyWithPhoto(session.payload.posterFileId,{caption:text,reply_markup:keyboard.reply_markup});
 return respond(ctx,'پیش‌نمایش پیام اصلی کد تخفیف\n\n'+text,keyboard);
}
async function showMessageTemplatePreview(ctx,session){
 return session.payload.templateType==='code_notification'?showDiscountCodeNotificationPreview(ctx,session):showDiscountOfferMessagePreview(ctx,session);
}
async function startDiscountOfferMessageTemplateEdit(ctx,campaignId=null){
 const current=await getDiscountOfferMessageTemplate({campaignId});
 return saveMessageTemplateSession(ctx,'message_template_text',{campaign_id:campaignId,payload:{templateType:'special_offer',scopeKey:campaignId===null?'default':'campaign:'+campaignId,messageText:current.message_text,posterFileId:current.poster_file_id||null,previousPosterFileId:current.poster_file_id||null}});
}
async function startDiscountCodeNotificationTemplateEdit(ctx,campaignId=null){
 const current=await getDiscountCodeNotificationTemplate({campaignId});
 return saveMessageTemplateSession(ctx,'code_notification_text',{campaign_id:campaignId,payload:{templateType:'code_notification',scopeKey:campaignId===null?'default':'campaign:'+campaignId,messageText:current.message_text,posterFileId:current.poster_file_id||null,previousPosterFileId:current.poster_file_id||null}});
}
async function showGroupManager(ctx,session){
  const groups=await listDiscountProductGroups({includeInactive:true});
  const pageCount=Math.max(1,Math.ceil(groups.length/GROUP_PAGE_SIZE));
  const page=Math.max(0,Math.min(pageCount-1,Number(session.payload.page)||0));
  const visible=groups.slice(page*GROUP_PAGE_SIZE,(page+1)*GROUP_PAGE_SIZE);
  const buttons=[];
  buttons.push([Markup.button.callback('➕ افزودن گروه کالایی','admin:discount:group-add:'+session.last_update_id)]);
  for(const group of visible){
    const nextStatus=group.status==='active'?'inactive':'active';
    const statusLabel=group.status==='active'?'🟢 فعال — غیرفعال‌سازی':'⚪ غیرفعال — فعال‌سازی';
    buttons.push([Markup.button.callback(buttonText(statusLabel+' | '+group.name),'admin:discount:group-status:'+group.id+':'+nextStatus+':'+session.last_update_id)]);
    buttons.push([Markup.button.callback(buttonText('✏️ تغییر نام | '+group.name),'admin:discount:group-rename:'+group.id+':'+session.last_update_id)]);
  }
  const navigation=[];
  if(page>0)navigation.push(Markup.button.callback('⬅️ قبلی','admin:discount:groups-page:'+(page-1)+':'+session.last_update_id));
  if(page<pageCount-1)navigation.push(Markup.button.callback('بعدی ➡️','admin:discount:groups-page:'+(page+1)+':'+session.last_update_id));
  if(navigation.length)buttons.push(navigation);
  buttons.push([Markup.button.callback('↩️ بازگشت به تخفیف‌ها','admin:discounts')]);
  const active=groups.filter(group=>group.status==='active').length;
  return respond(ctx,'🗂 گروه‌های کالایی تخفیف\n\nگروه فعال: '+money(active)+'\nگروه غیرفعال: '+money(groups.length-active)+'\n\nمی‌توانید هر تعداد گروه با نام دلخواه بسازید، نام آن‌ها را تغییر دهید یا گروه را از انتخاب‌های جدید خارج کنید. غیرفعال‌کردن گروه فقط روی طرح‌های جدید اثر دارد؛ کدهای قبلی طبق snapshot خودشان معتبر می‌مانند.\nصفحه '+(page+1)+' از '+pageCount,Markup.inlineKeyboard(buttons));
}

async function showOfferGroup(ctx,session){
  const groups=await listDiscountProductGroups({includeInactive:false});
  const pageCount=Math.max(1,Math.ceil(groups.length/GROUP_PAGE_SIZE));
  const page=Math.max(0,Math.min(pageCount-1,Number(session.payload.groupPage)||0));
  const visible=groups.slice(page*GROUP_PAGE_SIZE,(page+1)*GROUP_PAGE_SIZE);
  const selected=new Set((session.payload.selectedGroupIds||[]).map(Number));
  const buttons=visible.map(group=>[
    Markup.button.callback(buttonText((selected.has(Number(group.id))?'✅ ':'▫️ ')+group.name),'admin:discount:offer-group:'+group.id+':'+session.last_update_id)
  ]);
  const navigation=[];
  if(page>0)navigation.push(Markup.button.callback('⬅️ قبلی','admin:discount:offer-groups-page:'+(page-1)+':'+session.last_update_id));
  if(page<pageCount-1)navigation.push(Markup.button.callback('بعدی ➡️','admin:discount:offer-groups-page:'+(page+1)+':'+session.last_update_id));
  if(navigation.length)buttons.push(navigation);
  buttons.push([Markup.button.callback('✅ ثبت گروه‌های انتخاب‌شده','admin:discount:offer-groups-done:'+session.last_update_id)]);
  buttons.push([Markup.button.callback('✖️ لغو','admin:discount:cancel:'+session.last_update_id)]);
  return respond(ctx,'گروه‌های مشمول این تخفیف را انتخاب کنید. می‌توانید چند گروه را هم‌زمان انتخاب کنید؛ برای هر گروه در مرحله بعد نرخ جداگانه تعیین می‌شود.\n\nانتخاب‌شده: '+money(selected.size)+'\nصفحه '+(page+1)+' از '+pageCount,Markup.inlineKeyboard(buttons));
}

async function showRuleMode(ctx,session){
  const groupId=Number(session.payload.currentGroupId);
  const groups=await listDiscountProductGroups({includeInactive:false});
  const group=groups.find(item=>Number(item.id)===groupId);
  if(!group)throw new Error('گروه انتخاب‌شده حذف یا غیرفعال شده است؛ انتخاب گروه‌ها را دوباره انجام دهید.');
  return respond(ctx,'روش تخفیف برای گروه «'+group.name+'» را انتخاب کنید:',Markup.inlineKeyboard([
    [Markup.button.callback('فقط درصدی','admin:discount:offer-mode:percent:'+session.last_update_id)],
    [Markup.button.callback('فقط مبلغ ثابت','admin:discount:offer-mode:fixed:'+session.last_update_id)],
    [Markup.button.callback('✖️ لغو','admin:discount:cancel:'+session.last_update_id)]
  ]));
}

async function showOfferConfirmation(ctx,session){
  const rules=Object.values(session.payload.rules||{});
  const summary=rules.map(rule=>'• '+rule.label+': '+ruleDescription(rule)).join('\n');
  return respond(ctx,'پیش‌نمایش طرح تخفیف\n\nکمپین: #'+session.campaign_id+
    '\nمخاطبان: تمام غیر برندگان واجد شرایط'+
    '\n\nگروه‌ها و تخفیف‌ها:\n'+summary+
    '\n\nاعتبار تا: '+formatTehranDateTime(session.payload.expiresAt)+
    '\n\nبرای هر مخاطب واجد شرایط یک کد اختصاصی صادر می‌شود. مشتری خودش فقط یکی از گروه‌های همین پیشنهاد را انتخاب می‌کند. تا قبل از شروع خرید می‌تواند انتخابش را تغییر دهد؛ پس از شروع خرید گروه قفل می‌شود. هر کد در هر کمپین فقط یک بار قابل مصرف است.',
    Markup.inlineKeyboard([
      [Markup.button.callback('✅ تأیید و صدور کدها','admin:discount:offer-confirm:'+session.last_update_id)],
      [Markup.button.callback('✖️ لغو','admin:discount:cancel:'+session.last_update_id)]
    ]));
}

async function showRedemptionGroupConfirmation(ctx,session){
  return respond(ctx,'مشتری گروه «'+session.payload.productGroup+'» را برای کد تخفیف انتخاب کرده است.\n\nقبل از ادامه، بررسی کنید کالای واقعی خرید نیز در همین گروه قرار دارد. ربات به صندوق فروش (POS) یا فهرست محصولات متصل نیست؛ تطبیق گروه کالا با محصول خریداری‌شده بر عهده فروشنده است.',Markup.inlineKeyboard([
    [Markup.button.callback('✅ کالا متعلق به همین گروه است','admin:discount:redeem-group-confirm:'+session.last_update_id)],
    [Markup.button.callback('↩️ مشتری باید گروه را اصلاح کند','admin:discount:redeem-group-mismatch:'+session.last_update_id)],
    [Markup.button.callback('✖️ لغو','admin:discount:cancel:'+session.last_update_id)]
  ]));
}

async function showCustomerType(ctx,session){
  return respond(ctx,'گروه کالایی انتخاب‌شده و بررسی‌شده: '+session.payload.productGroup+'\n\nمشتری از نظر سابقه خرید فروشگاه کدام گروه است؟',Markup.inlineKeyboard([
    [Markup.button.callback('🆕 مشتری جدید','admin:discount:customer-type:new:'+session.last_update_id)],
    [Markup.button.callback('👤 مشتری قدیمی','admin:discount:customer-type:existing:'+session.last_update_id)],
    [Markup.button.callback('✖️ لغو','admin:discount:cancel:'+session.last_update_id)]
  ]));
}

async function showReport(ctx,campaignId){
  const report=await getDiscountReport(campaignId);
  if(!report.offer)return respond(ctx,'برای این کمپین طرح تخفیفی ثبت نشده است.',Markup.inlineKeyboard([[Markup.button.callback('↩️ بازگشت','admin:discounts')]]));
  const n=value=>money(Number(value||0));
  const codes=report.codes||{},sales=report.sales||{},recipients=report.recipients||{};
  const groups=(report.groupSales||[]).map(row=>'• '+row.product_group+': '+n(row.confirmed_sales)+' خرید، '+n(row.discount_amount_rial)+' ریال تخفیف').join('\n');
  const text='📊 گزارش تخفیف کمپین #'+campaignId+
    '\nوضعیت صدور: '+report.offer.status+
    '\nاعتبار تا: '+formatTehranDateTime(report.offer.expires_at)+
    '\n\nمخاطبان در صف صدور: '+n(recipients.pending)+
    '\nکدهای صادرشده و ارسال‌شده به صف اعلان: '+n(recipients.issued)+
    '\nخطا در صدور: '+n(recipients.failed)+
    '\n\nکدهای مصرف‌شده: '+n(codes.redeemed_count)+
    '\nاستفاده‌نشده: '+n(codes.unused_count)+
    '\nدر انتظار تأیید خرید: '+n(codes.reserved_count)+
    '\nمنقضی: '+n(codes.expired_count)+
    '\n\nخریدهای تأییدشده: '+n(sales.confirmed_sales)+
    '\nمشتری جدید: '+n(sales.new_customers)+
    '\nمشتری قدیمی: '+n(sales.existing_customers)+
    '\nمبلغ خرید ثبت‌شده: '+n(sales.purchase_amount_rial)+' ریال'+
    '\nمجموع تخفیف: '+n(sales.discount_amount_rial)+' ریال'+
    '\nمبلغ نهایی ثبت‌شده: '+n(sales.final_amount_rial)+' ریال'+
    '\n\nعملکرد به تفکیک گروه:\n'+(groups||'هنوز خرید تأییدشده‌ای ثبت نشده است.');
  return respond(ctx,text,Markup.inlineKeyboard([[Markup.button.callback('📥 دریافت CSV کدهای تخصیص‌یافته','admin:discount:report:export:'+campaignId)],[Markup.button.callback('↩️ بازگشت به تخفیف‌ها','admin:discounts')]]));
}

export function registerDiscountAdminHandlers(bot){
  bot.action('admin:discounts',async ctx=>{
    if(!(await canManage(ctx))&&!(await canRedeem(ctx)))return denied(ctx);
    await ctx.answerCbQuery();
    return showDiscountHome(ctx);
  });

  bot.action('admin:discount:code-notification-template',async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    await ctx.answerCbQuery();
    return respond(ctx,'تنظیمات پیام اصلی کد تخفیف را انتخاب کنید. این پیام شامل کد، گروه‌های تخفیف و دکمه انتخاب گروه است؛ پوستر اختیاری است.',Markup.inlineKeyboard([[Markup.button.callback('🌐 قالب عمومی پیام اصلی','admin:discount:code-notification-template:default')],[Markup.button.callback('🎯 تنظیم برای یک کمپین','admin:discount:code-notification-template:campaigns')],[Markup.button.callback('↩️ بازگشت','admin:discounts')]]));
  });
  bot.action('admin:discount:code-notification-template:default',async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    try{const s=await startDiscountCodeNotificationTemplateEdit(ctx,null);await ctx.answerCbQuery();return respond(ctx,'متن پیام اصلی کد تخفیف را ارسال کنید. متن کاملاً قابل ویرایش است. متغیرها:\n{{campaign}} نام کمپین، {{code}} کد تخفیف (الزامی)، {{groups}} گروه‌ها و میزان تخفیف، {{expires_at}} تاریخ اعتبار. متغیرهای {{code}}، {{groups}} و {{expires_at}} الزامی هستند و نباید حذف شوند؛ {{campaign}} اختیاری است.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+s.last_update_id)]]));}
    catch(error){return ctx.answerCbQuery(error.message||'بارگذاری قالب پیام ناموفق بود.',{show_alert:true});}
  });
  bot.action('admin:discount:code-notification-template:campaigns',async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const campaigns=(await listDiscountCampaigns()).filter(c=>!c.offer_id);const buttons=campaigns.map(c=>[Markup.button.callback('#'+c.id+' '+String(c.title).slice(0,35),'admin:discount:code-notification-template:campaign:'+c.id)]);
    buttons.push([Markup.button.callback('↩️ بازگشت','admin:discount:code-notification-template')]);await ctx.answerCbQuery();
    return respond(ctx,campaigns.length?'کمپینی را برای قالب اختصاصی پیام اصلی انتخاب کنید. قالب اختصاصی فقط پیش از ایجاد طرح تخفیف قابل تغییر است.':'کمپین واجد شرایطی بدون طرح تخفیف وجود ندارد. قالب عمومی برای کمپین‌های آینده قابل ویرایش است.',Markup.inlineKeyboard(buttons));
  });
  bot.action(/^admin:discount:code-notification-template:campaign:(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    try{const campaign=(await listDiscountCampaigns()).find(item=>Number(item.id)===Number(ctx.match[1])&&!item.offer_id);if(!campaign)throw new Error('طرح تخفیف این کمپین قبلاً ایجاد شده یا کمپین واجد شرایط نیست؛ قالب پیام آن قابل تغییر نیست.');const s=await startDiscountCodeNotificationTemplateEdit(ctx,Number(ctx.match[1]));await ctx.answerCbQuery();return respond(ctx,'متن پیام اصلی کمپین #'+ctx.match[1]+' را ارسال کنید. متغیرها: {{campaign}}، {{code}}، {{groups}} و {{expires_at}} (هر سه الزامی)؛ {{campaign}} اختیاری است. هیچ‌یک از سه متغیر الزامی را حذف نکنید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+s.last_update_id)]]));}
    catch(error){return ctx.answerCbQuery(error.message||'بارگذاری قالب کمپین ناموفق بود.',{show_alert:true});}
  });

  bot.action('admin:discount:message-template',async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    await ctx.answerCbQuery();
    return respond(ctx,'قالب پیام تبلیغاتی iStore را انتخاب کنید. قالب اختصاصی هر کمپین بر قالب عمومی اولویت دارد.',Markup.inlineKeyboard([[Markup.button.callback('🌐 قالب عمومی iStore','admin:discount:message-template:default')],[Markup.button.callback('🎯 تنظیم برای یک کمپین','admin:discount:message-template:campaigns')],[Markup.button.callback('↩️ بازگشت','admin:discounts')]]));
  });
  bot.action('admin:discount:message-template:default',async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    try{const s=await startDiscountOfferMessageTemplateEdit(ctx,null);await ctx.answerCbQuery();return respond(ctx,'متن قالب عمومی را ارسال کنید.\n\nمتن فعلی: '+String(s.payload.messageText).slice(0,600)+'\n\nمتغیرها: {{name}} و {{campaign}}',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+s.last_update_id)]]));}
    catch(error){return ctx.answerCbQuery(error.message||'بارگذاری قالب ناموفق بود.',{show_alert:true});}
  });
  bot.action('admin:discount:message-template:campaigns',async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const campaigns=(await listDiscountCampaigns()).filter(c=>!c.offer_id);const buttons=campaigns.map(c=>[Markup.button.callback('#'+c.id+' '+String(c.title).slice(0,35),'admin:discount:message-template:campaign:'+c.id)]);
    buttons.push([Markup.button.callback('↩️ بازگشت','admin:discount:message-template')]);await ctx.answerCbQuery();
    return respond(ctx,campaigns.length?'کمپینی را برای قالب اختصاصی انتخاب کنید. قالب باید پیش از ایجاد طرح تخفیف ذخیره شود؛ پس از ایجاد طرح، متن و پوستر برای آن پیشنهاد ثابت می‌شوند.':'کمپین واجد شرایطی بدون طرح تخفیف برای تنظیم قالب اختصاصی وجود ندارد. قالب عمومی برای کمپین‌های آینده قابل ویرایش است.',Markup.inlineKeyboard(buttons));
  });
  bot.action(/^admin:discount:message-template:campaign:(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    try{const campaign=(await listDiscountCampaigns()).find(item=>Number(item.id)===Number(ctx.match[1])&&!item.offer_id);if(!campaign)throw new Error('طرح تخفیف این کمپین قبلاً ایجاد شده یا کمپین واجد شرایط نیست؛ قالب آن قابل تغییر نیست.');const s=await startDiscountOfferMessageTemplateEdit(ctx,Number(ctx.match[1]));await ctx.answerCbQuery();return respond(ctx,'متن قالب اختصاصی کمپین #'+ctx.match[1]+' را ارسال کنید.\n\nمتن فعلی/ارث‌رسیده: '+String(s.payload.messageText).slice(0,600)+'\n\nمتغیرها: {{name}} و {{campaign}}',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+s.last_update_id)]]));}
    catch(error){return ctx.answerCbQuery(error.message||'بارگذاری قالب کمپین ناموفق بود.',{show_alert:true});}
  });
  bot.action(/^admin:discount:message-template:save:(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);const s=await getMessageTemplateSession(ctx.from.id);
    if(!s||!['message_template_confirm','code_notification_confirm'].includes(s.step)||Number(s.last_update_id)!==Number(ctx.match[1]))return ctx.answerCbQuery('این پیش‌نمایش قدیمی است.',{show_alert:true});
    try{
      const args={campaignId:s.campaign_id===null?null:Number(s.campaign_id),messageText:s.payload.messageText,posterFileId:s.payload.posterFileId||null,updatedBy:ctx.from.id};
      if(s.payload.templateType==='code_notification')await saveDiscountCodeNotificationTemplate(args);else await saveDiscountOfferMessageTemplate(args);
      await clearMessageTemplateSession(ctx.from.id,s.last_update_id);await ctx.answerCbQuery('قالب ذخیره شد.');return showDiscountHome(ctx);
    }catch(error){return ctx.answerCbQuery(error.message||'ذخیره قالب ناموفق بود.',{show_alert:true});}
  });
  bot.action(/^admin:discount:message-template:edit:(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);const s=await getMessageTemplateSession(ctx.from.id);
    if(!s||!['message_template_confirm','code_notification_confirm'].includes(s.step)||Number(s.last_update_id)!==Number(ctx.match[1]))return ctx.answerCbQuery('این پیش‌نمایش قدیمی است.',{show_alert:true});
    const nextStep=s.payload.templateType==='code_notification'?'code_notification_text':'message_template_text';
    const saved=await saveMessageTemplateSession(ctx,nextStep,{payload:{...s.payload}});await ctx.answerCbQuery();
    return respond(ctx,'متن جدید پیام را ارسال کنید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+saved.last_update_id)]]));
  });
  bot.action('admin:discount:groups',async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    try{
      const session=await saveSession(ctx,'group_manage',{campaign_id:null,discount_code_id:null,payload:{}});
      await ctx.answerCbQuery();
      return showGroupManager(ctx,session);
    }catch(error){return ctx.answerCbQuery(error.message||'شروع مدیریت گروه‌ها ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^admin:discount:group-add:(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='group_manage'||Number(session.last_update_id)!==Number(ctx.match[1]))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    const saved=await saveSession(ctx,'group_name',{payload:{page:Number(session.payload.page)||0}});
    await ctx.answerCbQuery();
    return respond(ctx,'نام گروه کالایی جدید را ارسال کنید. حداکثر ۸۰ نویسه.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+saved.last_update_id)]]));
  });

  bot.action(/^admin:discount:groups-page:(\d+):(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='group_manage'||Number(session.last_update_id)!==Number(ctx.match[2]))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    const saved=await saveSession(ctx,'group_manage',{payload:{page:Number(ctx.match[1])}});
    await ctx.answerCbQuery();
    return showGroupManager(ctx,saved);
  });

  bot.action(/^admin:discount:group-rename:(\d+):(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='group_manage'||Number(session.last_update_id)!==Number(ctx.match[2]))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    const saved=await saveSession(ctx,'group_rename',{payload:{groupId:Number(ctx.match[1]),page:Number(session.payload.page)||0}});
    await ctx.answerCbQuery();
    return respond(ctx,'نام جدید گروه را ارسال کنید. نام گروه در کدهای تخفیف صادرشده قبلی تغییر نمی‌کند.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+saved.last_update_id)]]));
  });

  bot.action(/^admin:discount:group-status:(\d+):(active|inactive):(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='group_manage'||Number(session.last_update_id)!==Number(ctx.match[3]))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    try{
      await setDiscountProductGroupStatus({groupId:Number(ctx.match[1]),status:ctx.match[2],updatedBy:ctx.from.id});
      const saved=await saveSession(ctx,'group_manage',{payload:{page:Number(session.payload.page)||0}});
      await ctx.answerCbQuery('وضعیت گروه به‌روزرسانی شد.');
      return showGroupManager(ctx,saved);
    }catch(error){return ctx.answerCbQuery(error.message||'تغییر وضعیت گروه ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^admin:discount:offer:(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const campaignId=Number(ctx.match[1]);
    try{
      const count=await previewEligibleDiscountRecipients(campaignId);
      if(count<1)return ctx.answerCbQuery('شرکت‌کننده غیر برنده واجد شرایط وجود ندارد.',{show_alert:true});
      const groups=await listDiscountProductGroups({includeInactive:false});
      if(!groups.length)return ctx.answerCbQuery('ابتدا حداقل یک گروه کالایی فعال ایجاد کنید.',{show_alert:true});
      const session=await saveSession(ctx,'offer_group',{campaign_id:campaignId,discount_code_id:null,payload:{selectedGroupIds:[],rules:{},groupPage:0}});
      await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
      await pool.execute('DELETE FROM broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
      await ctx.answerCbQuery();
      return showOfferGroup(ctx,session);
    }catch(error){return ctx.answerCbQuery(error.message||'شروع طرح تخفیف ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^admin:discount:offer-group:(\d+):(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='offer_group'||Number(session.last_update_id)!==Number(ctx.match[2]))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    const groups=await listDiscountProductGroups({includeInactive:false});
    const group=groups.find(item=>Number(item.id)===Number(ctx.match[1]));
    if(!group)return ctx.answerCbQuery('این گروه دیگر فعال نیست.',{show_alert:true});
    const selected=new Set((session.payload.selectedGroupIds||[]).map(Number));
    if(selected.has(Number(group.id)))selected.delete(Number(group.id));
    else selected.add(Number(group.id));
    const saved=await saveSession(ctx,'offer_group',{payload:{...session.payload,selectedGroupIds:[...selected],groupPage:Number(session.payload.groupPage)||0}});
    await ctx.answerCbQuery();
    return showOfferGroup(ctx,saved);
  });

  bot.action(/^admin:discount:offer-groups-page:(\d+):(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='offer_group'||Number(session.last_update_id)!==Number(ctx.match[2]))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    const saved=await saveSession(ctx,'offer_group',{payload:{...session.payload,groupPage:Number(ctx.match[1])}});
    await ctx.answerCbQuery();
    return showOfferGroup(ctx,saved);
  });

  bot.action(/^admin:discount:offer-groups-done:(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='offer_group'||Number(session.last_update_id)!==Number(ctx.match[1]))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    const selected=(session.payload.selectedGroupIds||[]).map(Number);
    if(!selected.length)return ctx.answerCbQuery('حداقل یک گروه کالایی انتخاب کنید.',{show_alert:true});
    const groups=await listDiscountProductGroups({includeInactive:false});
    const chosen=selected.map(id=>groups.find(group=>Number(group.id)===id)).filter(Boolean);
    if(chosen.length!==selected.length)return ctx.answerCbQuery('یکی از گروه‌ها غیرفعال شده است؛ دوباره انتخاب کنید.',{show_alert:true});
    const saved=await saveSession(ctx,'offer_mode',{payload:{...session.payload,groupIndex:0,currentGroupId:Number(chosen[0].id),currentGroupLabel:chosen[0].name,rules:{}}});
    await ctx.answerCbQuery();
    return showRuleMode(ctx,saved);
  });

  bot.action(/^admin:discount:offer-mode:(percent|fixed):(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='offer_mode'||Number(session.last_update_id)!==Number(ctx.match[2])||!session.payload.currentGroupId)return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    const saved=await saveSession(ctx,'offer_values',{payload:{...session.payload,mode:ctx.match[1]}});
    await ctx.answerCbQuery();
    const prompt=ctx.match[1]==='percent'
      ?'درصد تخفیف برای گروه «'+session.payload.currentGroupLabel+'» را وارد کنید؛ مثال: ۲ یا ۲٫۵'
      :'مبلغ ثابت تخفیف برای گروه «'+session.payload.currentGroupLabel+'» را به ریال وارد کنید؛ مثال: ۲۰۰۰۰۰۰۰';
    return respond(ctx,prompt,Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+saved.last_update_id)]]));
  });

  bot.action(/^admin:discount:offer-confirm:(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='offer_confirm'||Number(session.last_update_id)!==Number(ctx.match[1]))return ctx.answerCbQuery('این دکمه مربوط به پیش‌نمایش قبلی است.',{show_alert:true});
    try{
      const result=await createCampaignDiscountOffer({campaignId:session.campaign_id,createdBy:ctx.from.id,rules:session.payload.rules,expiresAt:session.payload.expiresAt});
      await clearSession(ctx.from.id,session.last_update_id);
      await ctx.answerCbQuery('طرح تخفیف ایجاد شد.');
      return respond(ctx,'طرح تخفیف کمپین #'+result.campaignId+' ثبت شد.\nتعداد مخاطبان در صف صدور: '+money(result.recipientCount)+'\nکدها به‌صورت دسته‌ای صادر و از طریق صف اعلان ارسال می‌شوند.',Markup.inlineKeyboard([[Markup.button.callback('📊 گزارش تخفیف','admin:discount:report:'+result.campaignId)],[Markup.button.callback('↩️ مدیریت تخفیف‌ها','admin:discounts')]]));
    }catch(error){return ctx.answerCbQuery(error.message||'ایجاد طرح تخفیف ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^admin:discount:report:export:(\d+)$/,async ctx=>{
    if(!(await canManage(ctx)))return denied(ctx);
    const campaignId=Number(ctx.match[1]);
    const [[campaign]]=await pool.execute('SELECT id,title FROM campaigns WHERE id=?',[campaignId]);
    if(!campaign)return ctx.answerCbQuery('کمپین پیدا نشد.',{show_alert:true});
    const [rows]=await pool.execute(
      "SELECT d.id AS discount_code_id,d.code,d.status,rr.issued_at,d.expires_at,d.redeemed_at,p.id AS participant_id,p.telegram_user_id,p.full_name,p.phone,p.instagram_handle,d.selected_product_group_id,g.name AS selected_product_group,r.status AS redemption_status,r.purchase_amount_rial AS purchase_amount_rial,r.discount_amount_rial AS discount_amount_rial,r.final_amount_rial AS final_amount_rial,r.confirmed_at FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id LEFT JOIN discount_product_groups g ON g.id=d.selected_product_group_id LEFT JOIN campaign_discount_redemptions r ON r.id=(SELECT MAX(r2.id) FROM campaign_discount_redemptions r2 WHERE r2.discount_code_id=d.id) LEFT JOIN campaign_discount_offer_recipients rr ON rr.discount_code_id=d.id WHERE d.campaign_id=? ORDER BY d.id",
      [campaignId]
    );
    const columns=['discount_code_id','code','status','participant_id','telegram_user_id','full_name','phone','instagram_handle','selected_product_group_id','selected_product_group','redemption_status','purchase_amount_rial','discount_amount_rial','final_amount_rial','issued_at','expires_at','redeemed_at','confirmed_at'];
    const csv=toCsv(rows.map(row=>({...row,issued_at:formatTehranDateTime(row.issued_at),expires_at:formatTehranDateTime(row.expires_at),redeemed_at:formatTehranDateTime(row.redeemed_at),confirmed_at:formatTehranDateTime(row.confirmed_at)})),columns);
    await pool.execute(
      "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,UUID(),'discount.codes_exported','campaign',?,?)",
      [String(ctx.from.id),campaignId,JSON.stringify({count:rows.length})]
    );
    await ctx.answerCbQuery('فایل CSV آماده شد.');
    return ctx.replyWithDocument({source:Buffer.from(csv,'utf8'),filename:'campaign-'+campaignId+'-discount-codes.csv'},{caption:'کدهای تخفیف کمپین «'+campaign.title+'»: '+rows.length+' رکورد.'});
  });

  bot.action(/^admin:discount:report:(\d+)$/,async ctx=>{
    if(!(await canManage(ctx))&&!(await canRedeem(ctx)))return denied(ctx);
    await ctx.answerCbQuery();
    return showReport(ctx,Number(ctx.match[1]));
  });

  bot.action('admin:discount:redeem',async ctx=>{
    if(!(await canRedeem(ctx)))return denied(ctx);
    try{
      const saved=await saveSession(ctx,'redeem_code',{campaign_id:null,discount_code_id:null,payload:{}});
      await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
      await pool.execute('DELETE FROM broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
      await ctx.answerCbQuery();
      return respond(ctx,'کد تخفیف مشتری را وارد کنید:',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+saved.last_update_id)]]));
    }catch(error){return ctx.answerCbQuery(error.message||'شروع بررسی کد تخفیف ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^admin:discount:redeem-group-confirm:(\d+)$/,async ctx=>{
    if(!(await canRedeem(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='redeem_group'||Number(session.last_update_id)!==Number(ctx.match[1]))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    const saved=await saveSession(ctx,'redeem_customer_type',{payload:session.payload});
    await ctx.answerCbQuery('تطبیق گروه کالا تأیید شد.');
    return showCustomerType(ctx,saved);
  });

  bot.action(/^admin:discount:redeem-group-mismatch:(\d+)$/,async ctx=>{
    if(!(await canRedeem(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='redeem_group'||Number(session.last_update_id)!==Number(ctx.match[1]))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    const saved=await saveSession(ctx,'redeem_code',{campaign_id:null,discount_code_id:null,payload:{}});
    await ctx.answerCbQuery('تطبیق گروه تأیید نشد.');
    return respond(ctx,'گروه انتخاب‌شده با کالای خرید مطابقت ندارد. از مشتری بخواهید گروه درست را در ربات انتخاب کند؛ سپس کد را دوباره استعلام کنید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+saved.last_update_id)]]));
  });

  bot.action(/^admin:discount:customer-type:(new|existing):(\d+)$/,async ctx=>{
    if(!(await canRedeem(ctx)))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='redeem_customer_type'||Number(session.last_update_id)!==Number(ctx.match[2]))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    const saved=await saveSession(ctx,'redeem_amount',{payload:{...session.payload,customerType:ctx.match[1]}});
    await ctx.answerCbQuery();
    return respond(ctx,'مبلغ خرید را به ریال و به‌صورت عدد وارد کنید.\nمثال: ۵۰۰۰۰۰۰۰',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+saved.last_update_id)]]));
  });

  bot.action(/^admin:discount:cancel:(\d+)$/,async ctx=>{
    if(!(await canManage(ctx))&&!(await canRedeem(ctx)))return denied(ctx);
    const templateSession=await getMessageTemplateSession(ctx.from.id);
    if(templateSession&&Number(templateSession.last_update_id)===Number(ctx.match[1])){
      await clearMessageTemplateSession(ctx.from.id,templateSession.last_update_id);
      await ctx.answerCbQuery('تنظیم پیام لغو شد.');
      return showDiscountHome(ctx);
    }
    const [deleted]=await pool.execute('DELETE FROM discount_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),Number(ctx.match[1])]);
    if(!deleted.affectedRows)return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است و نشست فعال را تغییر نمی‌دهد.',{show_alert:true});
    await ctx.answerCbQuery('فرایند لغو شد.');
    return showDiscountHome(ctx);
  });

  bot.on('photo',async(ctx,next)=>{
    if(!(await canManage(ctx)))return next();const s=await getMessageTemplateSession(ctx.from.id);
    if(!s||!['message_template_photo','code_notification_photo'].includes(s.step))return next();
    const updateId=Number(ctx.update?.update_id);
    if(!Number.isSafeInteger(updateId)||updateId<=Number(s.last_update_id))return respond(ctx,'این تصویر قدیمی یا تکراری است؛ پوستر را دوباره ارسال کنید.');
    const confirmStep=s.step==='code_notification_photo'?'code_notification_confirm':'message_template_confirm';
    const saved=await saveMessageTemplateSession(ctx,confirmStep,{payload:{...s.payload,posterFileId:ctx.message.photo.at(-1).file_id}});
    return showMessageTemplatePreview(ctx,saved);
  });
  bot.on('text',async(ctx,next)=>{
    if(!(await canManage(ctx))&&!(await canRedeem(ctx)))return next();
    const raw=ctx.message.text.trim();
    const templateSession=await canManage(ctx)?await getMessageTemplateSession(ctx.from.id):null;
    if(templateSession&&['message_template_text','message_template_photo','code_notification_text','code_notification_photo'].includes(templateSession.step)){
      const updateId=Number(ctx.update?.update_id);
      if(!Number.isSafeInteger(updateId)||updateId<=Number(templateSession.last_update_id))return respond(ctx,'این پیام قدیمی یا تکراری است؛ مرحله تنظیم پیام را دوباره باز کنید.');
      if(/^\/cancel(?:@\w+)?$/i.test(raw)){await clearMessageTemplateSession(ctx.from.id,templateSession.last_update_id);return showDiscountHome(ctx);}
      if(['message_template_text','code_notification_text'].includes(templateSession.step)){
        if(raw.length<1||raw.length>1024)return respond(ctx,'متن پیام باید بین ۱ تا ۱۰۲۴ نویسه باشد.');
        if(templateSession.step==='code_notification_text'){for(const token of ['{{code}}','{{groups}}','{{expires_at}}'])if(!raw.includes(token))return respond(ctx,'برای نمایش کامل اطلاعات، متغیر '+token+' را در متن نگه دارید.');}
        const photoStep=templateSession.step==='code_notification_text'?'code_notification_photo':'message_template_photo';
        const saved=await saveMessageTemplateSession(ctx,photoStep,{payload:{...templateSession.payload,messageText:raw,posterFileId:null}});
        return respond(ctx,'متن دریافت شد. اکنون پوستر را به‌صورت عکس ارسال کنید. برای حذف/نداشتن پوستر «-» و برای حفظ پوستر قبلی /keep را بفرستید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+saved.last_update_id)]]));
      }
      const confirmStep=templateSession.step==='code_notification_photo'?'code_notification_confirm':'message_template_confirm';
      if(raw==='-'){const saved=await saveMessageTemplateSession(ctx,confirmStep,{payload:{...templateSession.payload,posterFileId:null}});return showMessageTemplatePreview(ctx,saved);}
      if(raw.toLowerCase()==='/keep'){const saved=await saveMessageTemplateSession(ctx,confirmStep,{payload:{...templateSession.payload,posterFileId:templateSession.payload.previousPosterFileId||null}});return showMessageTemplatePreview(ctx,saved);}
      if(raw.startsWith('/'))return next();
      return respond(ctx,'یک عکس پوستر، «-» برای حذف پوستر، یا /keep برای حفظ پوستر قبلی ارسال کنید.');
    }
    const session=await getSession(ctx.from.id);
    if(!session||!['group_name','group_rename','offer_values','offer_expiry','redeem_code','redeem_amount'].includes(session.step))return next();
    const updateId=Number(ctx.update?.update_id);
    if(!Number.isSafeInteger(updateId)||updateId<=Number(session.last_update_id))return respond(ctx,'این پیام قدیمی یا تکراری است؛ مرحله فعلی را دوباره باز کنید.');
    if(/^\/cancel(?:@\w+)?$/i.test(raw)){await clearSession(ctx.from.id,session.last_update_id);return showDiscountHome(ctx);}
    if(raw.startsWith('/'))return next();
    try{
      if(session.step==='group_name'){
        if(!(await canManage(ctx)))return respond(ctx,'برای تعریف گروه کالایی مجوز ندارید.');
        await createDiscountProductGroup({name:raw,createdBy:ctx.from.id});
        const saved=await saveSession(ctx,'group_manage',{payload:{page:Number(session.payload.page)||0}});
        return showGroupManager(ctx,saved);
      }
      if(session.step==='group_rename'){
        if(!(await canManage(ctx)))return respond(ctx,'برای تغییر نام گروه مجوز ندارید.');
        await renameDiscountProductGroup({groupId:session.payload.groupId,name:raw,updatedBy:ctx.from.id});
        const saved=await saveSession(ctx,'group_manage',{payload:{page:Number(session.payload.page)||0}});
        return showGroupManager(ctx,saved);
      }
      if(session.step==='offer_values'){
        if(!(await canManage(ctx)))return respond(ctx,'برای تعریف تخفیف مجوز ندارید.');
        const mode=session.payload.mode;
        let rule;
        if(mode==='percent'){
          const percent=Number(digits(raw).replace(/[٫]/g,'.').replace(/\s/g,''));
          if(!Number.isFinite(percent)||percent<=0||percent>100)throw new Error('درصد باید بیشتر از صفر و حداکثر ۱۰۰ باشد.');
          rule={groupId:Number(session.payload.currentGroupId),label:session.payload.currentGroupLabel,mode,percentBasisPoints:Math.round(percent*100),fixedAmount:0};
        }else if(mode==='fixed'){
          const amount=Number(digits(raw).replace(/[,٬\s]/g,''));
          if(!Number.isSafeInteger(amount)||amount<1)throw new Error('مبلغ ثابت باید عدد صحیح و مثبت به ریال باشد.');
          rule={groupId:Number(session.payload.currentGroupId),label:session.payload.currentGroupLabel,mode,percentBasisPoints:0,fixedAmount:amount};
        }else throw new Error('روش تخفیف معتبر نیست.');
        const rules={...session.payload.rules,[String(rule.groupId)]:rule};
        const selected=(session.payload.selectedGroupIds||[]).map(Number);
        const nextIndex=Number(session.payload.groupIndex||0)+1;
        if(nextIndex<selected.length){
          const groups=await listDiscountProductGroups({includeInactive:false});
          const nextGroup=groups.find(group=>Number(group.id)===selected[nextIndex]);
          if(!nextGroup)throw new Error('گروه بعدی غیرفعال شده است؛ طرح تخفیف را از ابتدا بسازید.');
          const saved=await saveSession(ctx,'offer_mode',{payload:{...session.payload,rules,groupIndex:nextIndex,currentGroupId:Number(nextGroup.id),currentGroupLabel:nextGroup.name}});
          return showRuleMode(ctx,saved);
        }
        const saved=await saveSession(ctx,'offer_expiry',{payload:{...session.payload,rules}});
        return respond(ctx,'تاریخ و ساعت پایان اعتبار کدها را به وقت تهران وارد کنید؛ مثال:\n۱۴۰۵/۰۹/۲۵ ۲۳:۵۹',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+saved.last_update_id)]]));
      }
      if(session.step==='offer_expiry'){
        if(!(await canManage(ctx)))return respond(ctx,'برای تعریف تخفیف مجوز ندارید.');
        const expiresAt=parseJalaliDateTime(raw);
        if(Date.parse(expiresAt.replace(' ','T')+'Z')<=Date.now())throw new Error('تاریخ انقضا باید در آینده باشد.');
        const saved=await saveSession(ctx,'offer_confirm',{payload:{...session.payload,expiresAt}});
        return showOfferConfirmation(ctx,saved);
      }
      if(session.step==='redeem_code'){
        if(!(await canRedeem(ctx)))return respond(ctx,'برای استعلام کد تخفیف مجوز ندارید.');
        const code=await getDiscountCodeForRedemption(raw);
        if(!code.selected_product_group_id||!code.selectedProductGroup)throw new Error('مشتری هنوز گروه کالایی را انتخاب نکرده است. از او بخواهید در پیام کد تخفیف یا بخش «کدهای تخفیف من» گروه را انتخاب کند.');
        const saved=await saveSession(ctx,'redeem_group',{discount_code_id:Number(code.id),payload:{code:code.code,campaignTitle:code.campaign_title,productGroup:code.selectedProductGroup,productGroupId:Number(code.selected_product_group_id)}});
        return showRedemptionGroupConfirmation(ctx,saved);
      }
      if(session.step==='redeem_amount'){
        if(!(await canRedeem(ctx)))return respond(ctx,'برای اعمال کد تخفیف مجوز ندارید.');
        const amount=Number(digits(raw).replace(/[,٬\s]/g,''));
        let result;
        try{
          result=await createDiscountRedemption({
            codeId:Number(session.discount_code_id),
            adminTelegramId:ctx.from.id,
            customerType:session.payload.customerType,
            purchaseAmountRial:amount,
            expectedProductGroupId:Number(session.payload.productGroupId)
          });
        }catch(error){
          if(String(error?.message||'').includes('پس از استعلام، گروه کالایی دیگری را انتخاب کرده است')){
            const retry=await saveSession(ctx,'redeem_code',{campaign_id:null,discount_code_id:null,payload:{}});
            return respond(ctx,'مشتری گروه تخفیف را بعد از استعلام تغییر داده است. کد را دوباره وارد کنید تا گروه انتخاب‌شده جدید خوانده شود و محاسبه با همان انجام شود.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel:'+retry.last_update_id)]]));
          }
          throw error;
        }
        await clearSession(ctx.from.id,session.last_update_id);
        return respond(ctx,'درخواست تأیید خرید برای مشتری ارسال شد.\nشناسه معامله: #'+result.redemptionId+
          '\nکد: '+result.code+
          '\nگروه کالا: '+result.productGroup+
          '\nمبلغ خرید: '+money(result.purchaseAmountRial)+' ریال'+
          '\nمبلغ تخفیف: '+money(result.discountAmountRial)+' ریال'+
          '\nمبلغ نهایی: '+money(result.finalAmountRial)+' ریال'+
          '\n\nکد تا تأیید مشتری رزرو است و هنوز مصرف قطعی نشده است.',Markup.inlineKeyboard([[Markup.button.callback('🎫 مدیریت تخفیف‌ها','admin:discounts')]]));
      }
    }catch(error){return respond(ctx,error.message||'عملیات تخفیف ناموفق بود.');}
    return next();
  });
}
