import {Markup} from 'telegraf';
import {pool} from '../../database/pool.js';
import {isConfiguredSuperAdmin} from '../../modules/admin/admin-role.service.js';
import {CAMPAIGN_AUDIENCE_LABELS,createCampaignBroadcastDraft,previewCampaignAudience,getCampaignBroadcastReport} from '../../modules/broadcast/campaign-broadcast.service.js';
import {getDiscountReport} from '../../modules/discounts/discount.service.js';
import {parseJalaliDateTime,formatTehranDateTime} from '../../shared/datetime.js';

const allowed=ctx=>Boolean(ctx.from?.id&&isConfiguredSuperAdmin(ctx.from.id));
const denied=ctx=>ctx.answerCbQuery('فقط مدیر کل به ارسال هدفمند کمپین دسترسی دارد.',{show_alert:true});
const money=value=>Number(value||0).toLocaleString('fa-IR');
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
async function getSession(id){
  const [[row]]=await pool.execute(
    'SELECT step,campaign_id,audience_scope,message_kind,mode,scheduled_at,last_update_id,updated_at FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',
    [String(id)]
  );
  if(!row){
    await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=? AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(id)]);
    return null;
  }
  return row;
}
async function saveSession(ctx,step,fields={}){
  const updateId=Number(ctx.update?.update_id);
  if(!Number.isSafeInteger(updateId))throw new TypeError('شناسه به‌روزرسانی تلگرام معتبر نیست.');
  const current=await getSession(ctx.from.id);
  if(current&&updateId<=Number(current.last_update_id))throw new Error('این درخواست قدیمی یا تکراری است؛ فرایند را دوباره آغاز کنید.');
  const value=(key,field,fallback)=>Object.hasOwn(fields,field)?fields[field]:(current?.[key]??fallback);
  const campaignId=value('campaign_id','campaignId',null);
  const audienceScope=value('audience_scope','audienceScope',null);
  const messageKind=value('message_kind','messageKind','marketing');
  const mode=value('mode','mode',null);
  const scheduledAt=value('scheduled_at','scheduledAt',null);
  await pool.execute(
    'INSERT INTO campaign_broadcast_admin_sessions(telegram_user_id,step,campaign_id,audience_scope,message_kind,mode,scheduled_at,last_update_id) VALUES(?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>last_update_id,VALUES(step),step),campaign_id=IF(VALUES(last_update_id)>last_update_id,VALUES(campaign_id),campaign_id),audience_scope=IF(VALUES(last_update_id)>last_update_id,VALUES(audience_scope),audience_scope),message_kind=IF(VALUES(last_update_id)>last_update_id,VALUES(message_kind),message_kind),mode=IF(VALUES(last_update_id)>last_update_id,VALUES(mode),mode),scheduled_at=IF(VALUES(last_update_id)>last_update_id,VALUES(scheduled_at),scheduled_at),updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at),last_update_id=GREATEST(last_update_id,VALUES(last_update_id))',
    [String(ctx.from.id),step,campaignId,audienceScope,messageKind,mode,scheduledAt,updateId]
  );
  return {step,campaign_id:campaignId,audience_scope:audienceScope,message_kind:messageKind,mode,scheduled_at:scheduledAt,last_update_id:updateId};
}
async function showCampaigns(ctx){
  const [rows]=await pool.execute(
    "SELECT c.id,c.title,c.status,COUNT(e.id) participant_count FROM campaigns c JOIN campaign_entries e ON e.campaign_id=c.id AND e.status IN ('eligible','pending_payment') WHERE c.status IN ('open','paused','closed','drawn','archived') GROUP BY c.id,c.title,c.status ORDER BY c.id DESC LIMIT 20"
  );
  const buttons=[];
  for(const row of rows){
    const actions=[
      Markup.button.callback('#'+row.id+' | '+String(row.title).slice(0,25)+' | '+row.status+' | '+Number(row.participant_count),'admin:campaign-broadcast:campaign:'+row.id),
      Markup.button.callback('📊 گزارش','admin:campaign-broadcast:report:'+row.id)
    ];
    if(['drawn','archived'].includes(row.status))actions.push(Markup.button.callback('📨 اطلاع‌رسانی نتیجه','admin:campaign-broadcast:result:'+row.id));
    buttons.push(actions);
  }
  buttons.push([Markup.button.callback('↩️ بازگشت به مرکز پیام','admin:message-center')]);
  return respond(ctx,'📣 پیام‌رسانی کمپین\n\nکمپین موردنظر را برای ارسال پیام انتخاب کنید یا گزارش عملکرد بازاریابی آن را ببینید.',Markup.inlineKeyboard(buttons));
}
async function showAudiences(ctx,session){
  const scopes=session.message_kind==='draw_result'
    ?['winners','non_winners']
    :['all_participants','winners','non_winners'];
  const buttons=[];
  for(const scope of scopes){
    let count=0;
    try{
      count=(await previewCampaignAudience({campaignId:session.campaign_id,audienceScope:scope,messageKind:session.message_kind})).count;
    }catch{}
    buttons.push([Markup.button.callback(CAMPAIGN_AUDIENCE_LABELS[scope]+' ('+count.toLocaleString('fa-IR')+')','cb:a:'+session.campaign_id+':'+scope+':'+session.last_update_id)]);
  }
  buttons.push([Markup.button.callback('↩️ انتخاب کمپین دیگر','admin:message-center:targeted')]);
  const notice=session.message_kind==='draw_result'
    ?'این پیام، اطلاع‌رسانی نتیجه قرعه‌کشی است و پس از تأیید نهایی مدیر ارسال می‌شود؛ رضایت بازاریابی برای آن لازم نیست.'
    :'این پیام بازاریابی است و فقط به کاربران فعال دارای رضایت دریافت پیام تبلیغاتی ارسال می‌شود.';
  return respond(ctx,'🎯 انتخاب گروه مخاطبان\n\n'+notice+'\n\nتعداد کنار هر گروه، برآورد فعلی است و فهرست نهایی هنگام تأیید ارسال دوباره بررسی می‌شود.',Markup.inlineKeyboard(buttons));
}
async function showModes(ctx,session){
  return respond(ctx,'نوع ارسال را انتخاب کنید:',Markup.inlineKeyboard([
    [Markup.button.callback('📨 فوروارد با مبدأ','admin:campaign-broadcast:mode:forward:'+session.last_update_id),Markup.button.callback('📄 کپی بدون مبدأ','admin:campaign-broadcast:mode:copy:'+session.last_update_id)],
    [Markup.button.callback('↩️ بازگشت به گروه مخاطبان','admin:message-center:targeted')]
  ]));
}
async function showScheduleChoice(ctx,session){
  return respond(ctx,'زمان ارسال را انتخاب کنید:',Markup.inlineKeyboard([
    [Markup.button.callback('⚡ ارسال فوری','admin:campaign-broadcast:send-now:'+session.last_update_id)],
    [Markup.button.callback('🗓 زمان‌بندی ارسال','admin:campaign-broadcast:schedule:'+session.last_update_id)],
    [Markup.button.callback('✖️ لغو','admin:campaign-broadcast:cancel:'+session.last_update_id)]
  ]));
}
async function startSourceCapture(ctx,scheduledAt){
  const current=await getSession(ctx.from.id);
  if(!current||current.step!=='schedule'||!current.campaign_id||!current.audience_scope||!current.mode)throw new Error('اطلاعات انتخاب مخاطب کامل نیست؛ فرایند را از مرکز پیام دوباره شروع کنید.');
  const saved=await saveSession(ctx,'source',{scheduledAt});
  return respond(ctx,'پیامی را که می‌خواهید برای مخاطبان این کمپین ارسال شود، همین‌جا بفرستید.\n\nگروه: '+CAMPAIGN_AUDIENCE_LABELS[current.audience_scope]+'\nنوع پیام: '+(current.message_kind==='draw_result'?'اطلاع‌رسانی نتیجه':'بازاریابی')+'\nزمان: '+(scheduledAt?formatTehranDateTime(scheduledAt):'فوری')+'\n\nتا پیش از تأیید پیش‌نویس هیچ پیامی ارسال نمی‌شود.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:campaign-broadcast:cancel:'+saved.last_update_id)]]));
}
async function showCampaignReport(ctx,campaignId){
  const [broadcast,discount]=await Promise.all([
    getCampaignBroadcastReport(campaignId),
    getDiscountReport(campaignId)
  ]);
  const messages=broadcast.messages||{},codes=discount.codes||{},recipients=discount.recipients||{},sales=discount.sales||{};
  const text='📊 گزارش بازاریابی کمپین «'+broadcast.campaign.title+'» (#'+campaignId+')'+
    '\n\nپیام‌های بازاریابی: '+money(messages.marketing_jobs)+
    '\nتعداد کارهای اطلاع‌رسانی نتیجه: '+money(messages.result_jobs)+
    '\nارسال موفق پیام‌های بازاریابی: '+money(messages.marketing_sent)+
    '\nارسال موفق اطلاع‌رسانی نتیجه: '+money(messages.result_sent)+
    '\nکل ارسال‌های تأییدشده: '+money(messages.jobs)+
    '\nمخاطبان ثبت‌شده در ارسال‌ها: '+money(messages.recipients)+
    '\nارسال موفق کل: '+money(messages.sent)+
    '\nناموفق: '+money(messages.failed)+
    '\nنامشخص: '+money(messages.uncertain)+
    '\n\nکد تخفیف در صف صدور: '+money(recipients.pending)+
    '\nکدهای صادرشده (اعلان در صف): '+money(recipients.issued)+
    '\nخطا در صدور: '+money(recipients.failed)+
    '\nکدهای مصرف‌شده: '+money(codes.redeemed_count)+
    '\nخریدهای تأییدشده: '+money(sales.confirmed_sales)+
    '\nمبلغ خرید ثبت‌شده: '+money(sales.purchase_amount_toman)+' تومان'+
    '\nمجموع تخفیف: '+money(sales.discount_amount_toman)+' تومان'+
    '\nمبلغ نهایی ثبت‌شده: '+money(sales.final_amount_toman)+' تومان'+
    '\n\nاین گزارش بر پایه ارسال‌ها و خریدهای ثبت‌شده دستی است؛ معادل حسابداری یا اثبات وصول وجه نیست.';
  return respond(ctx,text,Markup.inlineKeyboard([[Markup.button.callback('↩️ بازگشت','admin:message-center:targeted')]]));
}

export function registerCampaignBroadcastHandlers(bot){
  bot.action('admin:message-center:targeted',async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
    await pool.execute('DELETE FROM broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
    await pool.execute('DELETE FROM discount_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
    await ctx.answerCbQuery();
    return showCampaigns(ctx);
  });
  bot.action(/^admin:campaign-broadcast:campaign:(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    try{
      const session=await saveSession(ctx,'audience',{campaignId:Number(ctx.match[1]),audienceScope:null,messageKind:'marketing',mode:null,scheduledAt:null});
      await ctx.answerCbQuery();
      return showAudiences(ctx,session);
    }catch(error){return ctx.answerCbQuery(error.message||'انتخاب کمپین ناموفق بود.',{show_alert:true});}
  });
  bot.action(/^admin:campaign-broadcast:result:(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    try{
      const session=await saveSession(ctx,'audience',{campaignId:Number(ctx.match[1]),audienceScope:null,messageKind:'draw_result',mode:null,scheduledAt:null});
      await ctx.answerCbQuery();
      return showAudiences(ctx,session);
    }catch(error){return ctx.answerCbQuery(error.message||'شروع اطلاع‌رسانی نتیجه ناموفق بود.',{show_alert:true});}
  });
  bot.action(/^admin:campaign-broadcast:report:(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    await ctx.answerCbQuery();
    try{return await showCampaignReport(ctx,Number(ctx.match[1]));}
    catch(error){return respond(ctx,error.message||'نمایش گزارش ناموفق بود.',Markup.inlineKeyboard([[Markup.button.callback('↩️ بازگشت','admin:message-center:targeted')]]));}
  });
  bot.action(/^cb:a:(\d+):(all_participants|winners|non_winners):(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    const campaignId=Number(ctx.match[1]),scope=ctx.match[2],expected=Number(ctx.match[3]);
    const current=await getSession(ctx.from.id);
    if(!current||current.step!=='audience'||Number(current.last_update_id)!==expected||Number(current.campaign_id)!==campaignId)return ctx.answerCbQuery('این دکمه مربوط به مرحله قبلی است.',{show_alert:true});
    try{
      const preview=await previewCampaignAudience({campaignId,audienceScope:scope,messageKind:current.message_kind});
      if(preview.count<1)return ctx.answerCbQuery('در این گروه مخاطب واجد شرایط وجود ندارد.',{show_alert:true});
      const saved=await saveSession(ctx,'mode',{campaignId,audienceScope:scope});
      await ctx.answerCbQuery();
      return showModes(ctx,saved);
    }catch(error){return ctx.answerCbQuery(error.message||'انتخاب مخاطب ناموفق بود.',{show_alert:true});}
  });
  bot.action(/^admin:campaign-broadcast:mode:(forward|copy):(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    const current=await getSession(ctx.from.id);
    if(!current||current.step!=='mode'||Number(current.last_update_id)!==Number(ctx.match[2]))return ctx.answerCbQuery('این دکمه مربوط به مرحله قبلی است.',{show_alert:true});
    try{
      const saved=await saveSession(ctx,'schedule',{mode:ctx.match[1]});
      await ctx.answerCbQuery();
      return showScheduleChoice(ctx,saved);
    }catch(error){return ctx.answerCbQuery(error.message||'انتخاب روش ارسال ناموفق بود.',{show_alert:true});}
  });
  bot.action(/^admin:campaign-broadcast:send-now:(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    const current=await getSession(ctx.from.id);
    if(!current||current.step!=='schedule'||Number(current.last_update_id)!==Number(ctx.match[1]))return ctx.answerCbQuery('این دکمه مربوط به مرحله قبلی است.',{show_alert:true});
    try{await startSourceCapture(ctx,null);await ctx.answerCbQuery();}
    catch(error){return ctx.answerCbQuery(error.message||'شروع ارسال ناموفق بود.',{show_alert:true});}
  });
  bot.action(/^admin:campaign-broadcast:schedule:(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    const current=await getSession(ctx.from.id);
    if(!current||current.step!=='schedule'||Number(current.last_update_id)!==Number(ctx.match[1]))return ctx.answerCbQuery('این دکمه مربوط به مرحله قبلی است.',{show_alert:true});
    try{
      const saved=await saveSession(ctx,'schedule_input');
      await ctx.answerCbQuery();
      return respond(ctx,'تاریخ و ساعت تهران را به‌شکل زیر وارد کنید:\n۱۴۰۵/۰۹/۲۰ ۱۸:۳۰\n\nزمان باید در آینده و حداکثر تا ۹۰ روز بعد باشد.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:campaign-broadcast:cancel:'+saved.last_update_id)]]));
    }catch(error){return ctx.answerCbQuery(error.message||'شروع زمان‌بندی ناموفق بود.',{show_alert:true});}
  });
  bot.action(/^admin:campaign-broadcast:cancel:(\d+)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    const [deleted]=await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),Number(ctx.match[1])]);
    if(!deleted.affectedRows)return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    await ctx.answerCbQuery('فرایند لغو شد.');
    return showCampaigns(ctx);
  });
  bot.on('message',async(ctx,next)=>{
    if(!allowed(ctx))return next();
    const session=await getSession(ctx.from.id);
    if(!session||!['schedule_input','source'].includes(session.step))return next();
    const updateId=Number(ctx.update?.update_id);
    if(!Number.isSafeInteger(updateId)||updateId<=Number(session.last_update_id))return respond(ctx,'این پیام قدیمی یا تکراری است؛ مرحله فعلی را دوباره باز کنید.');
    if(ctx.message.text&&/^\/cancel(?:@\w+)?$/i.test(ctx.message.text.trim())){
      await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),session.last_update_id]);
      return showCampaigns(ctx);
    }
    if(session.step==='schedule_input'){
      if(!ctx.message.text)return respond(ctx,'برای زمان‌بندی، تاریخ و ساعت را به‌صورت متن ارسال کنید.');
      try{
        const scheduledAt=parseJalaliDateTime(ctx.message.text.trim());
        const timestamp=Date.parse(scheduledAt.replace(' ','T')+'Z');
        if(!Number.isFinite(timestamp)||timestamp<=Date.now()||timestamp>Date.now()+90*86400000)throw new Error('زمان باید در آینده و حداکثر تا ۹۰ روز بعد باشد.');
        const saved=await saveSession(ctx,'source',{scheduledAt});
        return respond(ctx,'زمان ارسال ثبت شد: '+formatTehranDateTime(scheduledAt)+'\nحالا پیام منبع را ارسال کنید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:campaign-broadcast:cancel:'+saved.last_update_id)]]));
      }catch(error){return respond(ctx,error.message||'زمان واردشده معتبر نیست.');}
    }
    if(ctx.message.text?.startsWith('/'))return next();
    try{
      const result=await createCampaignBroadcastDraft({
        adminTelegramId:ctx.from.id,
        mode:session.mode,
        sourceChatId:ctx.chat.id,
        sourceMessageId:ctx.message.message_id,
        campaignId:Number(session.campaign_id),
        audienceScope:session.audience_scope,
        scheduledAt:session.scheduled_at,
        messageKind:session.message_kind
      });
      const [deleted]=await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),session.last_update_id]);
      if(!deleted.affectedRows)return respond(ctx,'نشست دریافت پیام تغییر کرده است؛ پیش‌نویس ساخته نشد.');
      return ctx.reply('پیش‌نویس ارسال هدفمند #'+result.jobId+' آماده شد.\nکمپین: '+result.campaignTitle+'\nمخاطبان: '+CAMPAIGN_AUDIENCE_LABELS[result.audienceScope]+'\nنوع پیام: '+(result.messageKind==='draw_result'?'اطلاع‌رسانی نتیجه':'بازاریابی')+'\nتعداد برآوردشده: '+result.totalRecipients+'\nزمان ارسال: '+(result.scheduledAt?formatTehranDateTime(result.scheduledAt):'فوری')+'\n\nتا زمان تأیید مدیر هیچ پیامی ارسال نمی‌شود.',Markup.inlineKeyboard([[Markup.button.callback('👁 بررسی و تأیید','admin:message-center:job:'+result.jobId)],[Markup.button.callback('↩️ مرکز پیام','admin:message-center')]]));
    }catch(error){return ctx.reply(error.message||'ثبت پیش‌نویس ارسال هدفمند ناموفق بود.');}
  });
}
