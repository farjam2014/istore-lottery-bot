import {Markup} from 'telegraf';
import {pool} from '../../database/pool.js';
import {isConfiguredSuperAdmin} from '../../modules/admin/admin-role.service.js';
import {formatTehranDateTime} from '../../shared/datetime.js';
import {searchDiscountCodes,getDiscountCodeAdminDetail} from '../../modules/discounts/discount-code-admin-search.service.js';
import {discountCodeAdminStatusLabel,discountRedemptionAdminStatusLabel,discountCodeSearchStatusLabel} from '../../modules/discounts/discount-code-search.js';

const allowed=ctx=>Boolean(ctx.from?.id&&isConfiguredSuperAdmin(ctx.from.id));
const denied=ctx=>ctx.answerCbQuery('برای این عملیات مجوز ندارید.',{show_alert:true});
const money=value=>Number(value||0).toLocaleString('fa-IR');
const date=value=>{
  if(!value)return '—';
  try{return formatTehranDateTime(value);}catch{return String(value);}
};
const eventLabels={
  'discount.code_issued':'صدور کد',
  'discount.product_group_selected':'انتخاب گروه کالا',
  'discount.redemption_started':'شروع بررسی خرید و رزرو کد',
  'discount.redemption_confirm':'تأیید خرید توسط مشتری',
  'discount.redemption_reject':'رد اطلاعات خرید توسط مشتری',
  'discount.redemption_expired':'انقضای درخواست تأیید خرید',
  'discount.code_expired':'انقضای کد تخفیف',
  'discount.offer_message_skipped':'پیام تبلیغاتی دوم ارسال نشد؛ قالب یا متن نهایی نامعتبر بود'
};

async function getSession(id){
  const [[row]]=await pool.execute(
    "SELECT step,query_text,page,status_filter,last_update_id,updated_at FROM discount_code_search_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",
    [String(id)]
  );
  if(!row)await pool.execute('DELETE FROM discount_code_search_sessions WHERE telegram_user_id=? AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(id)]);
  return row||null;
}

async function startSession(ctx){
  const [[wizard]]=await pool.execute("SELECT step FROM discount_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR) UNION ALL SELECT step FROM discount_offer_message_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR) LIMIT 1 UNION ALL SELECT step FROM discount_offer_message_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR) LIMIT 1",[String(ctx.from.id),String(ctx.from.id)]);
  if(wizard)return ctx.reply('یک فرایند مدیریت تخفیف یا تنظیم پیام برای شما باز است ('+wizard.step+'). ابتدا آن را کامل یا لغو کنید؛ سپس جست‌وجو را آغاز کنید. هیچ‌یک از نشست‌ها تغییر یا حذف نمی‌شود.');
  const updateId=Number(ctx.update?.update_id);
  if(!Number.isSafeInteger(updateId))throw new TypeError('شناسه به‌روزرسانی تلگرام معتبر نیست.');
  await pool.execute(
    "INSERT INTO discount_code_search_sessions(telegram_user_id,step,query_text,page,status_filter,last_update_id) VALUES(?,'query',NULL,0,'all',?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>last_update_id,'query',step),query_text=IF(VALUES(last_update_id)>last_update_id,NULL,query_text),page=IF(VALUES(last_update_id)>last_update_id,0,page),updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at),last_update_id=GREATEST(last_update_id,VALUES(last_update_id))",
    [String(ctx.from.id),updateId]
  );
  return ctx.reply('عبارت جست‌وجو را بفرستید. می‌توانید شماره موبایل، Telegram ID، نام کاربری تلگرام یا خود کد تخفیف را وارد کنید.\n\nبرای لغو، /cancel را بفرستید.');
}

async function advanceSession(ctx,session,fields={}){
  const updateId=Number(ctx.update?.update_id);
  if(!Number.isSafeInteger(updateId)||updateId<=Number(session.last_update_id))throw new Error('این دکمه قدیمی است؛ نتایج را دوباره باز کنید.');
  const step=fields.step||session.step;
  const queryText=Object.hasOwn(fields,'query_text')?fields.query_text:session.query_text;
  const page=Object.hasOwn(fields,'page')?fields.page:Number(session.page)||0;
  const [updated]=await pool.execute(
    'UPDATE discount_code_search_sessions SET step=?,query_text=?,page=?,status_filter=?,last_update_id=?,updated_at=UTC_TIMESTAMP() WHERE telegram_user_id=? AND last_update_id=? AND last_update_id<?',
    [step,queryText,page,fields.status_filter||session.status_filter||'all',updateId,String(ctx.from.id),Number(session.last_update_id),updateId]
  );
  if(Number(updated.affectedRows)!==1)throw new Error('نشست جست‌وجو تغییر کرده است؛ دوباره جست‌وجو کنید.');
  return {...session,step,query_text:queryText,page,last_update_id:updateId};
}

async function showResults(ctx,session){
  const result=await searchDiscountCodes({query:session.query_text,page:Number(session.page)||0,status:session.status_filter||'all'});
  const p=result.pagination;
  const lines=[
    '🔎 نتایج جست‌وجوی کد تخفیف',
    'عبارت: '+result.query,
    'تعداد کدهای پیدا‌شده: '+money(p.total),
    'فیلتر: '+(discountCodeSearchStatusLabel[session.status_filter||'all']||'همه وضعیت‌ها'),
    'صفحه '+(p.page+1)+' از '+p.pages,
    ''
  ];
  const buttons=[];
  for(const row of result.rows){
    lines.push('👤 '+row.full_name+' | '+row.phone);
    lines.push('Telegram: '+row.telegram_user_id+(row.telegram_username?' | @'+String(row.telegram_username).replace(/^@/,''):''));
    lines.push('کد: '+row.code+' | '+(discountCodeAdminStatusLabel[row.status]||row.status));
    lines.push('کمپین: '+row.campaign_title+' (#'+row.campaign_id+')');
    lines.push('آخرین درخواست خرید: '+(discountRedemptionAdminStatusLabel[row.latest_redemption_status]||'بدون درخواست')+' | تعداد تلاش: '+money(row.redemption_count));
    lines.push('اعتبار تا: '+date(row.expires_at));
    lines.push('');
    buttons.push([Markup.button.callback('📄 پرونده کد '+row.code,'admin:discount-search:detail:'+row.id+':'+session.last_update_id)]);
  }
  if(!result.rows.length)lines.push('کدی با این مشخصات پیدا نشد.');
  const navigation=[];
  if(p.page>0)navigation.push(Markup.button.callback('⬅️ قبلی','admin:discount-search:page:'+(p.page-1)+':'+session.last_update_id));
  if(p.page<p.pages-1)navigation.push(Markup.button.callback('بعدی ➡️','admin:discount-search:page:'+(p.page+1)+':'+session.last_update_id));
  if(navigation.length)buttons.push(navigation);
  const filters=['all','unused','redeemed','expired','pending'];
  buttons.push(filters.map(filter=>Markup.button.callback((filter===(session.status_filter||'all')?'✓ ':'')+discountCodeSearchStatusLabel[filter],'admin:discount-search:filter:'+filter+':'+p.page+':'+session.last_update_id)).slice(0,2));
  buttons.push(filters.slice(2).map(filter=>Markup.button.callback((filter===(session.status_filter||'all')?'✓ ':'')+discountCodeSearchStatusLabel[filter],'admin:discount-search:filter:'+filter+':'+p.page+':'+session.last_update_id)));
  buttons.push([Markup.button.callback('🔎 جست‌وجوی جدید','admin:discount-search:new:'+session.last_update_id)]);
  buttons.push([Markup.button.callback('✖️ پایان جست‌وجو','admin:discount-search:cancel:'+session.last_update_id)]);
  buttons.push([Markup.button.callback('↩️ بازگشت به مدیریت تخفیف‌ها','admin:discounts')]);
  const message=lines.join('\n');
  const keyboard=Markup.inlineKeyboard(buttons);
  if(ctx.callbackQuery?.message){
    try{return await ctx.editMessageText(message,keyboard);}
    catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;return ctx.reply(message,keyboard);}
  }
  return ctx.reply(message,keyboard);
}

async function showDetail(ctx,session,codeId){
  const detail=await getDiscountCodeAdminDetail(codeId);
  if(!detail)return ctx.reply('کد تخفیف موردنظر پیدا نشد.');
  const c=detail.code;
  const lines=[
    '📄 پرونده کد تخفیف',
    'کد: '+c.code,
    'وضعیت: '+(discountCodeAdminStatusLabel[c.status]||c.status),
    'کمپین: '+c.campaign_title+' (#'+c.campaign_id+')',
    'صدور: '+date(c.issued_at),
    'انقضا: '+date(c.expires_at),
    'مصرف قطعی: '+date(c.redeemed_at),
    '',
    '👤 اطلاعات صاحب کد',
    'نام: '+c.full_name,
    'موبایل: '+c.phone,
    'Telegram ID: '+c.telegram_user_id,
    'Username: '+(c.telegram_username?'@'+String(c.telegram_username).replace(/^@/,''):'ثبت نشده'),
    'گروه انتخاب‌شده: '+(c.selected_product_group||'انتخاب نشده'),
    'قوانین تخفیف: '+Object.values(c.rules||{}).map(rule=>rule.mode==='percent'?String(rule.label)+' — '+(Number(rule.percentBasisPoints)/100)+'٪':String(rule.label)+' — '+money(rule.fixedAmount)+' ریال').join(' | '),
    '',
    '🧾 سوابق درخواست خرید'
  ];
  if(detail.redemptions.length)lines.push('نمایش حداکثر ۱۰ درخواست خرید اخیر:');
  if(!detail.redemptions.length)lines.push('هنوز درخواست خریدی برای این کد ثبت نشده است.');
  for(const r of detail.redemptions){
    lines.push('#'+r.id+' | '+(discountRedemptionAdminStatusLabel[r.status]||r.status));
    lines.push('مدیر ثبت‌کننده: '+r.admin_telegram_id+' | نوع مشتری: '+(r.customer_type==='new'?'جدید':'قدیمی'));
    lines.push('گروه: '+r.product_group+' | خرید: '+money(r.purchase_amount_rial)+' ریال');
    lines.push('تخفیف: '+money(r.discount_amount_rial)+' ریال | مبلغ نهایی: '+money(r.final_amount_rial)+' ریال');
    lines.push('ثبت: '+date(r.created_at)+' | مهلت تأیید: '+date(r.confirmation_expires_at)+' | تأیید: '+date(r.confirmed_at));
    if(r.status==='rejected')lines.push('علت رد: در فرایند فعلی از مشتری دریافت یا ذخیره نمی‌شود.');
  }
  lines.push('','🕘 رویدادهای ثبت‌شده در سابقه مدیریتی');
  if(!detail.events.length)lines.push('رویداد ممیزی مرتبطی ثبت نشده است.');
  for(const event of detail.events.slice(0,12)){
    const eventActor=event.details?.telegramUserId||event.admin_telegram_id;
    lines.push(date(event.created_at)+' — '+(eventLabels[event.action]||event.action)+' | عامل: '+eventActor);
  }
  const keyboard=Markup.inlineKeyboard([
    [Markup.button.callback('⬅️ بازگشت به نتایج','admin:discount-search:back:'+session.page+':'+session.last_update_id)],
    [Markup.button.callback('🔎 جست‌وجوی جدید','admin:discount-search:new:'+session.last_update_id)],
    [Markup.button.callback('✖️ پایان جست‌وجو','admin:discount-search:cancel:'+session.last_update_id)],
    [Markup.button.callback('↩️ مدیریت تخفیف‌ها','admin:discounts')]
  ]);
  const message=lines.join('\n');
  try{return await ctx.editMessageText(message,keyboard);}
  catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;return ctx.reply(message,keyboard);}
}

export function registerDiscountCodeSearchHandlers(bot){
  bot.action('admin:discount-search',async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    await ctx.answerCbQuery();
    return startSession(ctx);
  });


  bot.action(/^admin:discount-search:filter:(all|unused|redeemed|expired|pending):(\d+):(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='results'||Number(session.last_update_id)!==Number(ctx.match[3]))return ctx.answerCbQuery('این دکمه قدیمی است.',{show_alert:true});
    try{
      const saved=await advanceSession(ctx,session,{page:Number(ctx.match[2]),status_filter:ctx.match[1]});
      await ctx.answerCbQuery();
      return showResults(ctx,saved);
    }catch(error){return ctx.answerCbQuery(error.message||'اعمال فیلتر ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^admin:discount-search:(page|back):(\d+):(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='results'||Number(session.last_update_id)!==Number(ctx.match[3]))return ctx.answerCbQuery('این دکمه قدیمی است.',{show_alert:true});
    try{
      const saved=await advanceSession(ctx,session,{page:Number(ctx.match[2])});
      await ctx.answerCbQuery();
      return showResults(ctx,saved);
    }catch(error){return ctx.answerCbQuery(error.message||'بارگذاری نتایج ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^admin:discount-search:detail:(\d+):(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='results'||Number(session.last_update_id)!==Number(ctx.match[2]))return ctx.answerCbQuery('این دکمه قدیمی است.',{show_alert:true});
    try{
      const saved=await advanceSession(ctx,session);
      await ctx.answerCbQuery();
      return showDetail(ctx,saved,Number(ctx.match[1]));
    }catch(error){return ctx.answerCbQuery(error.message||'نمایش پرونده ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^admin:discount-search:new:(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||Number(session.last_update_id)!==Number(ctx.match[1]))return ctx.answerCbQuery('این دکمه قدیمی است.',{show_alert:true});
    try{
      const saved=await advanceSession(ctx,session,{step:'query',query_text:null,page:0,status_filter:'all'});
      await ctx.answerCbQuery();
      return ctx.reply('عبارت جست‌وجوی جدید را بفرستید: شماره موبایل، Telegram ID، username یا کد تخفیف.');
    }catch(error){return ctx.answerCbQuery(error.message||'شروع جست‌وجوی جدید ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^admin:discount-search:cancel:(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    const [deleted]=await pool.execute('DELETE FROM discount_code_search_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),Number(ctx.match[1])]);
    if(!deleted.affectedRows)return ctx.answerCbQuery('این دکمه قدیمی است.',{show_alert:true});
    await ctx.answerCbQuery('جست‌وجو لغو شد.');
    return ctx.reply('جست‌وجوی کد تخفیف لغو شد.');
  });

  bot.on('text',async(ctx,next)=>{
    if(!allowed(ctx))return next();
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='query')return next();
    const [[wizard]]=await pool.execute("SELECT step FROM discount_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR) UNION ALL SELECT step FROM discount_offer_message_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR) LIMIT 1 UNION ALL SELECT step FROM discount_offer_message_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR) LIMIT 1",[String(ctx.from.id),String(ctx.from.id)]);
    // This handler is registered before both admin flows. Pass text to whichever
    // wizard owns the active session; never consume it as a search query.
    if(wizard)return next();
    const updateId=Number(ctx.update?.update_id);
    if(!Number.isSafeInteger(updateId)||updateId<=Number(session.last_update_id))return ctx.reply('این پیام قدیمی یا تکراری است؛ عبارت جست‌وجو را دوباره بفرستید.');
    const raw=String(ctx.message.text??'').trim();
    if(/^\/cancel(?:@\w+)?$/i.test(raw)){
      await pool.execute('DELETE FROM discount_code_search_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),Number(session.last_update_id)]);
      return ctx.reply('جست‌وجو لغو شد.');
    }
    if(raw.startsWith('/'))return next();
    try{
      const result=await searchDiscountCodes({query:raw,page:0,status:'all'});
      const [updated]=await pool.execute(
        "UPDATE discount_code_search_sessions SET step='results',query_text=?,page=0,status_filter='all',last_update_id=?,updated_at=UTC_TIMESTAMP() WHERE telegram_user_id=? AND last_update_id=? AND last_update_id<?",
        [result.query,updateId,String(ctx.from.id),Number(session.last_update_id),updateId]
      );
      if(Number(updated.affectedRows)!==1)return ctx.reply('نشست جست‌وجو تغییر کرده است؛ دوباره از پنل تخفیف‌ها شروع کنید.');
      return showResults(ctx,{...session,step:'results',query_text:result.query,page:0,status_filter:'all',last_update_id:updateId});
    }catch(error){return ctx.reply(error.message||'جست‌وجوی کد تخفیف ناموفق بود.');}
  });
}
