import {Markup} from 'telegraf';
import {pool} from '../../database/pool.js';
import {isConfiguredSuperAdmin} from '../../modules/admin/admin-role.service.js';
import {createBroadcastDraft,confirmBroadcastJob,getBroadcastJob,listBroadcastJobs,setBroadcastJobState} from '../../modules/broadcast/broadcast.service.js';
import {formatTehranDateTime} from '../../shared/datetime.js';

const allowed=ctx=>Boolean(ctx.from?.id&&isConfiguredSuperAdmin(ctx.from.id));
const denied=ctx=>ctx.answerCbQuery('فقط مدیر کل به مرکز پیام دسترسی دارد.',{show_alert:true});
async function respond(ctx,text,keyboard){
  const message=ctx.callbackQuery?.message;
  if(message){try{if(message.text!==undefined)return await ctx.editMessageText(text,keyboard);if(message.caption!==undefined)return await ctx.editMessageCaption(text,keyboard);}catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;return ctx.reply(text,keyboard);}}
  return ctx.reply(text,keyboard);
}
const stateLabel={draft:'پیش‌نویس',queued:'در صف',running:'در حال ارسال',paused:'متوقف‌شده',completed:'تکمیل‌شده',cancelled:'لغوشده',failed:'ناموفق'};
const modeLabel={forward:'فوروارد با مبدأ',copy:'پیام همگانی بدون مبدأ'};
async function showCenter(ctx){
  const jobs=await listBroadcastJobs({limit:10});
  const rows=jobs.map(job=>[Markup.button.callback('#'+job.id+' | '+modeLabel[job.mode]+' | '+(stateLabel[job.status]||job.status)+' | '+job.sent_count+'/'+job.total_recipients,'admin:message-center:job:'+job.id)]);
  rows.unshift([Markup.button.callback('🎯 ارسال هدفمند به شرکت‌کنندگان کمپین','admin:message-center:targeted')]);
  rows.unshift([Markup.button.callback('🎫 مدیریت کدهای تخفیف','admin:discounts')]);
  rows.unshift([Markup.button.callback('🎯 ارسال هدفمند به شرکت‌کنندگان کمپین','admin:message-center:targeted')]);
  rows.unshift([Markup.button.callback('🎫 مدیریت کدهای تخفیف','admin:discounts')]);
  rows.unshift([Markup.button.callback('➕ فوروارد همگانی با حفظ مبدأ','admin:message-center:new:forward')]);
  rows.unshift([Markup.button.callback('➕ پیام همگانی بدون مبدأ','admin:message-center:new:copy')]);
  rows.push([Markup.button.callback('↩️ بازگشت به پنل مدیریت','admin:home')]);
  return respond(ctx,'📣 مرکز پیام مدیریت\n\nفوروارد، مشخصات پیام منبع را حفظ می‌کند. پیام همگانی، محتوا را بدون نمایش منبع کپی می‌کند. مخاطبان فعلی: کاربران ثبت‌نام‌شده و فعال ربات.\n\nارسال هدفمند کمپین، مخاطبان کمپین‌های فعال و پایان‌یافته را بر اساس گروه انتخاب می‌کند و فقط به کاربران دارای رضایت تبلیغاتی می‌رسد.',Markup.inlineKeyboard(rows));
}
async function showJob(ctx,id){
  const job=await getBroadcastJob(id);
  if(!job)return showCenter(ctx);
  const audienceLabels={all_participants:'تمام شرکت‌کنندگان',winners:'برندگان',non_winners:'غیر برندگان',codes_issued:'دریافت‌کنندگان کد قرعه‌کشی',payment_approved:'پرداخت تأییدشده',payment_pending:'پرداخت در انتظار',discount_issued:'دارندگان کد تخفیف',discount_unused:'کد تخفیف استفاده‌نشده'};
  const campaignDetails=job.campaign_id?'\nکمپین: '+job.campaign_title+' (#'+job.campaign_id+')\nمخاطبان: '+(audienceLabels[job.audience_scope]||job.audience_scope)+'\nزمان اجرا: '+(job.scheduled_at?formatTehranDateTime(job.scheduled_at):'فوری'):'';
  const audienceLabels={all_participants:'تمام شرکت‌کنندگان',winners:'برندگان',non_winners:'غیر برندگان',codes_issued:'دریافت‌کنندگان کد قرعه‌کشی',payment_approved:'پرداخت تأییدشده',payment_pending:'پرداخت در انتظار',discount_issued:'دارندگان کد تخفیف',discount_unused:'کد تخفیف استفاده‌نشده'};
  const campaignDetails=job.campaign_id?'\\nکمپین: '+job.campaign_title+' (#'+job.campaign_id+')\\nمخاطبان: '+(audienceLabels[job.audience_scope]||job.audience_scope)+'\\nزمان اجرا: '+(job.scheduled_at?formatTehranDateTime(job.scheduled_at):'فوری'):'';
  const text='📣 ارسال #'+job.id+'\\nنوع: '+modeLabel[job.mode]+'\\nوضعیت: '+(stateLabel[job.status]||job.status)+campaignDetails+'\\nکل مخاطبان: '+job.total_recipients+'\\nموفق: '+job.sent_count+'\\nناموفق: '+job.failed_count+'\\nنامشخص: '+job.uncertain_count+'\\nایجاد: '+new Date(job.created_at).toLocaleString('fa-IR');
  const rows=[];
  if(job.status==='draft')rows.push([Markup.button.callback('✅ تأیید و شروع ارسال','admin:message-center:confirm:'+job.id)]);
  if(['queued','running'].includes(job.status))rows.push([Markup.button.callback('⏸ توقف موقت','admin:message-center:pause:'+job.id)]);
  if(job.status==='paused')rows.push([Markup.button.callback('▶️ ادامه ارسال','admin:message-center:resume:'+job.id)]);
  if(['queued','running','paused','draft'].includes(job.status))rows.push([Markup.button.callback('🛑 لغو ارسال','admin:message-center:cancel:'+job.id)]);
  rows.push([Markup.button.callback('↩️ بازگشت به مرکز پیام','admin:message-center')]);
  return respond(ctx,text,Markup.inlineKeyboard(rows));
}
async function beginCapture(ctx,mode){
  if(!allowed(ctx))return denied(ctx);
  const updateId=Number(ctx.update?.update_id);
  if(!Number.isSafeInteger(updateId))throw new TypeError('شناسه به‌روزرسانی تلگرام معتبر نیست.');
  await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
  await pool.execute('DELETE FROM discount_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
  await pool.execute('INSERT INTO broadcast_admin_sessions(telegram_user_id,mode,last_update_id) VALUES(?,?,?) ON DUPLICATE KEY UPDATE mode=IF(VALUES(last_update_id)>last_update_id,VALUES(mode),mode),last_update_id=GREATEST(last_update_id,VALUES(last_update_id)),updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at)',[String(ctx.from.id),mode,updateId]);
  await ctx.answerCbQuery();
  return respond(ctx,mode==='forward'?'پیامی را که می‌خواهید با حفظ مشخصات منبع برای کاربران فوروارد شود، همین‌جا ارسال کنید.':'پیامی را که می‌خواهید بدون نمایش مشخصات منبع برای کاربران ارسال شود، همین‌جا بفرستید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:message-center:cancel-capture')]]));
}
export function registerBroadcastAdminHandlers(bot){
  bot.action('admin:message-center',async ctx=>{if(!allowed(ctx))return denied(ctx);await ctx.answerCbQuery();return showCenter(ctx);});
  bot.action('admin:message-center:new:forward',ctx=>beginCapture(ctx,'forward'));
  bot.action('admin:message-center:new:copy',ctx=>beginCapture(ctx,'copy'));
  bot.action('admin:message-center:cancel-capture',async ctx=>{if(!allowed(ctx))return denied(ctx);await pool.execute('DELETE FROM broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);await ctx.answerCbQuery('لغو شد.');return showCenter(ctx);});
  bot.action(/^admin:message-center:job:(\d+)$/,async ctx=>{if(!allowed(ctx))return denied(ctx);await ctx.answerCbQuery();return showJob(ctx,Number(ctx.match[1]));});
  bot.action(/^admin:message-center:confirm:(\d+)$/,async ctx=>{if(!allowed(ctx))return denied(ctx);try{const result=await confirmBroadcastJob({jobId:Number(ctx.match[1]),adminTelegramId:ctx.from.id});await ctx.answerCbQuery('ارسال در صف قرار گرفت.');return showJob(ctx,result.jobId);}catch(error){return ctx.answerCbQuery(error.message||'تأیید ارسال ناموفق بود.',{show_alert:true});}});
  bot.action(/^admin:message-center:(pause|resume|cancel):(\d+)$/,async ctx=>{if(!allowed(ctx))return denied(ctx);try{await setBroadcastJobState({jobId:Number(ctx.match[2]),action:ctx.match[1],adminTelegramId:ctx.from.id});await ctx.answerCbQuery('وضعیت ارسال به‌روزرسانی شد.');return showJob(ctx,Number(ctx.match[2]));}catch(error){return ctx.answerCbQuery(error.message||'تغییر وضعیت ناموفق بود.',{show_alert:true});}});
  bot.on('message',async(ctx,next)=>{
    if(!allowed(ctx))return next();
    const [[session]]=await pool.execute('SELECT mode,last_update_id,updated_at FROM broadcast_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(ctx.from.id)]);
    if(!session)return next();
    const updateId=Number(ctx.update?.update_id);
    if(!Number.isSafeInteger(updateId)||updateId<=Number(session.last_update_id))return respond(ctx,'این پیام قدیمی یا تکراری است. لطفاً پیام منبع را دوباره ارسال کنید.');
    if(ctx.message.text&&/^\/cancel(?:@\w+)?$/i.test(ctx.message.text.trim())){await pool.execute('DELETE FROM broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);return showCenter(ctx);}
    if(ctx.message.text?.startsWith('/'))return next();
    try{
      const jobId=await createBroadcastDraft({adminTelegramId:ctx.from.id,mode:session.mode,sourceChatId:ctx.chat.id,sourceMessageId:ctx.message.message_id});
      const [deleted]=await pool.execute('DELETE FROM broadcast_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),session.last_update_id]);
      if(!deleted.affectedRows)return respond(ctx,'نشست دریافت پیام تغییر کرده است؛ ارسال پیش‌نویس ساخته نشد.');
      const label=modeLabel[session.mode];
      return ctx.reply('پیش‌نویس ارسال #'+jobId+' آماده شد.\nنوع: '+label+'\nمخاطبان: کاربران ثبت‌نام‌شده و فعال\n\nبرای شروع، ارسال را تأیید کنید. تا پیش از تأیید هیچ پیامی ارسال نمی‌شود.',Markup.inlineKeyboard([[Markup.button.callback('👁 بررسی و تأیید','admin:message-center:job:'+jobId)],[Markup.button.callback('↩️ مرکز پیام','admin:message-center')]]));
    }catch(error){return ctx.reply(error.message||'ثبت پیش‌نویس ارسال ناموفق بود.');}
  });
}
