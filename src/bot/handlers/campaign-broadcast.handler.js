import {Markup} from 'telegraf';
import {pool} from '../../database/pool.js';
import {isConfiguredSuperAdmin} from '../../modules/admin/admin-role.service.js';
import {CAMPAIGN_AUDIENCE_LABELS,createCampaignBroadcastDraft,previewCampaignAudience} from '../../modules/broadcast/campaign-broadcast.service.js';
import {parseJalaliDateTime,formatTehranDateTime} from '../../shared/datetime.js';

const allowed=ctx=>Boolean(ctx.from?.id&&isConfiguredSuperAdmin(ctx.from.id));
const denied=ctx=>ctx.answerCbQuery('فقط مدیر کل به ارسال هدفمند کمپین دسترسی دارد.',{show_alert:true});
async function respond(ctx,text,keyboard){
  const message=ctx.callbackQuery?.message;
  if(message){try{if(message.text!==undefined)return await ctx.editMessageText(text,keyboard);if(message.caption!==undefined)return await ctx.editMessageCaption(text,keyboard);}catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;return ctx.reply(text,keyboard);}}
  return ctx.reply(text,keyboard);
}
async function saveSession(ctx,step,fields={}){
  const updateId=Number(ctx.update?.update_id);
  if(!Number.isSafeInteger(updateId))throw new TypeError('شناسه به‌روزرسانی تلگرام معتبر نیست.');
  const current=await getSession(ctx.from.id);
  if(current&&updateId<=Number(current.last_update_id))throw new Error('این درخواست قدیمی یا تکراری است؛ فرایند را دوباره آغاز کنید.');
  const values={
    campaignId:Object.hasOwn(fields,'campaignId')?fields.campaignId:(current?.campaign_id??null),
    audienceScope:Object.hasOwn(fields,'audienceScope')?fields.audienceScope:(current?.audience_scope??null),
    mode:Object.hasOwn(fields,'mode')?fields.mode:(current?.mode??null),
    scheduledAt:Object.hasOwn(fields,'scheduledAt')?fields.scheduledAt:(current?.scheduled_at??null)
  };
  await pool.execute(
    'INSERT INTO campaign_broadcast_admin_sessions(telegram_user_id,step,campaign_id,audience_scope,mode,scheduled_at,last_update_id) VALUES(?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>last_update_id,VALUES(step),step),campaign_id=IF(VALUES(last_update_id)>last_update_id,VALUES(campaign_id),campaign_id),audience_scope=IF(VALUES(last_update_id)>last_update_id,VALUES(audience_scope),audience_scope),mode=IF(VALUES(last_update_id)>last_update_id,VALUES(mode),mode),scheduled_at=IF(VALUES(last_update_id)>last_update_id,VALUES(scheduled_at),scheduled_at),updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at),last_update_id=GREATEST(last_update_id,VALUES(last_update_id))',
    [String(ctx.from.id),step,values.campaignId,values.audienceScope,values.mode,values.scheduledAt,updateId]
  );
  return {...values,step,last_update_id:updateId};
}
async function getSession(id){
  const [[row]]=await pool.execute('SELECT step,campaign_id,audience_scope,mode,scheduled_at,last_update_id,updated_at FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(id)]);
  if(!row){await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=? AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(id)]);return null;}
  return row;
}
async function showCampaigns(ctx){
  const [rows]=await pool.execute(
    "SELECT c.id,c.title,c.status,COUNT(e.id) participant_count FROM campaigns c JOIN campaign_entries e ON e.campaign_id=c.id AND e.status IN ('eligible','pending_payment') WHERE c.status IN ('open','paused','closed','drawn','archived') GROUP BY c.id,c.title,c.status ORDER BY c.id DESC LIMIT 20"
  );
  const buttons=rows.map(row=>[Markup.button.callback('#'+row.id+' | '+String(row.title).slice(0,34)+' | '+row.status+' | '+Number(row.participant_count),'admin:campaign-broadcast:campaign:'+row.id)]);
  buttons.push([Markup.button.callback('↩️ بازگشت به مرکز پیام','admin:message-center')]);
  return respond(ctx,'📣 ارسال هدفمند کمپین\n\nکمپین فعال یا پایان‌یافته را انتخاب کنید. فهرست شرکت‌کنندگان کمپین‌های گذشته نیز در دسترس است.',Markup.inlineKeyboard(buttons));
}
async function showAudiences(ctx,campaignId){
  const buttons=[];
  for(const [scope,label] of Object.entries(CAMPAIGN_AUDIENCE_LABELS)){
    let count=0;
    try{count=(await previewCampaignAudience({campaignId,audienceScope:scope})).count;}catch{}
    buttons.push([Markup.button.callback(label+' ('+count.toLocaleString('fa-IR')+')','admin:campaign-broadcast:audience:'+campaignId+':'+scope)]);
  }
  buttons.push([Markup.button.callback('↩️ انتخاب کمپین دیگر','admin:message-center:targeted')]);
  return respond(ctx,'🎯 انتخاب گروه مخاطبان\n\nفقط کاربرانی در فهرست قرار می‌گیرند که دریافت پیام‌های تبلیغاتی را فعال کرده باشند. تعداد کنار هر گروه، برآورد فعلی است و فهرست نهایی هنگام تأیید ارسال دوباره بررسی می‌شود.',Markup.inlineKeyboard(buttons));
}
async function showModes(ctx){
  return respond(ctx,'نوع ارسال را انتخاب کنید:',Markup.inlineKeyboard([
    [Markup.button.callback('📨 فوروارد با مبدأ','admin:campaign-broadcast:mode:forward'),Markup.button.callback('📄 کپی بدون مبدأ','admin:campaign-broadcast:mode:copy')],
    [Markup.button.callback('↩️ بازگشت','admin:message-center:targeted')]
  ]));
}
async function showScheduleChoice(ctx){
  return respond(ctx,'زمان ارسال را انتخاب کنید:',Markup.inlineKeyboard([
    [Markup.button.callback('⚡ ارسال فوری','admin:campaign-broadcast:send-now')],
    [Markup.button.callback('🗓 زمان‌بندی ارسال','admin:campaign-broadcast:schedule')],
    [Markup.button.callback('✖️ لغو','admin:campaign-broadcast:cancel')]
  ]));
}
async function startSourceCapture(ctx,scheduledAt){
  const session=await getSession(ctx.from.id);
  if(!session||!session.campaign_id||!session.audience_scope||!session.mode)throw new Error('اطلاعات انتخاب مخاطب کامل نیست؛ فرایند را از مرکز پیام دوباره شروع کنید.');
  await saveSession(ctx,'source',{scheduledAt});
  return respond(ctx,'پیامی را که می‌خواهید برای مخاطبان این کمپین ارسال شود، همین‌جا بفرستید.\n\n'+
    'گروه: '+CAMPAIGN_AUDIENCE_LABELS[session.audience_scope]+'\n'+
    'زمان: '+(scheduledAt?formatTehranDateTime(scheduledAt):'فوری')+'\n\n'+
    'تا پیش از تأیید پیش‌نویس هیچ پیامی ارسال نمی‌شود.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:campaign-broadcast:cancel')]]));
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
    try{await saveSession(ctx,'audience',{campaignId:Number(ctx.match[1]),audienceScope:null,mode:null,scheduledAt:null});}
    catch(error){return ctx.answerCbQuery(error.message,{show_alert:true});}
    await ctx.answerCbQuery();
    return showAudiences(ctx,Number(ctx.match[1]));
  });
  bot.action(/^admin:campaign-broadcast:audience:(\d+):(all_participants|winners|non_winners|codes_issued|payment_approved|payment_pending|discount_issued|discount_unused)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    const campaignId=Number(ctx.match[1]),scope=ctx.match[2];
    try{
      const preview=await previewCampaignAudience({campaignId,audienceScope:scope});
      if(preview.count<1)return ctx.answerCbQuery('در این گروه مخاطب واجد شرایط و دارای رضایت تبلیغاتی وجود ندارد.',{show_alert:true});
      await saveSession(ctx,'mode',{campaignId,audienceScope:scope,mode:null,scheduledAt:null});
    }catch(error){return ctx.answerCbQuery(error.message||'انتخاب مخاطب ناموفق بود.',{show_alert:true});}
    await ctx.answerCbQuery();
    return showModes(ctx);
  });
  bot.action(/^admin:campaign-broadcast:mode:(forward|copy)$/,async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    try{await saveSession(ctx,'schedule',{mode:ctx.match[1]});}
    catch(error){return ctx.answerCbQuery(error.message,{show_alert:true});}
    await ctx.answerCbQuery();
    return showScheduleChoice(ctx);
  });
  bot.action('admin:campaign-broadcast:send-now',async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    try{await startSourceCapture(ctx,null);await ctx.answerCbQuery();}
    catch(error){return ctx.answerCbQuery(error.message||'شروع ارسال ناموفق بود.',{show_alert:true});}
  });
  bot.action('admin:campaign-broadcast:schedule',async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    try{await saveSession(ctx,'schedule_input');await ctx.answerCbQuery();return respond(ctx,'تاریخ و ساعت تهران را به‌شکل زیر وارد کنید:\n۱۴۰۵/۰۹/۲۰ ۱۸:۳۰\n\nزمان باید در آینده و حداکثر تا ۹۰ روز بعد باشد.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:campaign-broadcast:cancel')]]));}
    catch(error){return ctx.answerCbQuery(error.message||'شروع زمان‌بندی ناموفق بود.',{show_alert:true});}
  });
  bot.action('admin:campaign-broadcast:cancel',async ctx=>{
    if(!allowed(ctx))return denied(ctx);
    await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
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
        await saveSession(ctx,'source',{scheduledAt});
        return respond(ctx,'زمان ارسال ثبت شد: '+formatTehranDateTime(scheduledAt)+'\nحالا پیام منبع را ارسال کنید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:campaign-broadcast:cancel')]]));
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
        scheduledAt:session.scheduled_at
      });
      const [deleted]=await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),session.last_update_id]);
      if(!deleted.affectedRows)return respond(ctx,'نشست دریافت پیام تغییر کرده است؛ پیش‌نویس ساخته نشد.');
      return ctx.reply('پیش‌نویس ارسال هدفمند #'+result.jobId+' آماده شد.\nکمپین: '+result.campaignTitle+'\nمخاطبان: '+CAMPAIGN_AUDIENCE_LABELS[result.audienceScope]+'\nتعداد برآوردشده: '+result.totalRecipients+'\nزمان ارسال: '+(result.scheduledAt?formatTehranDateTime(result.scheduledAt):'فوری')+'\n\nبرای بررسی فهرست و تأیید نهایی اقدام کنید.',Markup.inlineKeyboard([[Markup.button.callback('👁 بررسی و تأیید','admin:message-center:job:'+result.jobId)],[Markup.button.callback('↩️ مرکز پیام','admin:message-center')]]));
    }catch(error){return ctx.reply(error.message||'ثبت پیش‌نویس ارسال هدفمند ناموفق بود.');}
  });
}
