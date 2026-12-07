import {Markup} from 'telegraf';
import {pool} from '../../database/pool.js';

async function reply(ctx,text,keyboard){
  const message=ctx.callbackQuery?.message;
  if(message){try{if(message.text!==undefined)return await ctx.editMessageText(text,keyboard);if(message.caption!==undefined)return await ctx.editMessageCaption(text,keyboard);}catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;}}
  return ctx.reply(text,keyboard);
}
async function preference(telegramUserId){
  const [[row]]=await pool.execute(
    'SELECT mp.marketing_opt_in FROM participants p LEFT JOIN participant_marketing_preferences mp ON mp.participant_id=p.id WHERE p.telegram_user_id=? AND p.status=\'active\'',
    [String(telegramUserId)]
  );
  if(!row)throw new Error('ابتدا باید حساب کاربری خود را ثبت کنید.');
  return Number(row.marketing_opt_in||0)===1;
}
async function setPreference(telegramUserId,enabled){
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[participant]]=await c.execute('SELECT id FROM participants WHERE telegram_user_id=? AND status=\'active\' FOR UPDATE',[String(telegramUserId)]);
    if(!participant)throw new Error('حساب کاربری فعال پیدا نشد.');
    const now=new Date();
    await c.execute(
      'INSERT INTO participant_marketing_preferences(participant_id,marketing_opt_in,opted_in_at,opted_out_at) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE marketing_opt_in=VALUES(marketing_opt_in),opted_in_at=IF(VALUES(marketing_opt_in)=1,VALUES(opted_in_at),opted_in_at),opted_out_at=IF(VALUES(marketing_opt_in)=0,VALUES(opted_out_at),NULL),updated_at=UTC_TIMESTAMP()',
      [participant.id,enabled?1:0,enabled?now:null,enabled?null:now]
    );
    await c.commit();
    return enabled;
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}
async function show(ctx){
  const enabled=await preference(ctx.from.id);
  const status=enabled?'فعال است':'غیرفعال است';
  const keyboard=Markup.inlineKeyboard([
    [Markup.button.callback(enabled?'🔕 غیرفعال‌کردن پیام تبلیغاتی':'🔔 فعال‌کردن پیام تبلیغاتی',enabled?'user:marketing:off':'user:marketing:on')],
    [Markup.button.callback('🏠 منوی اصلی','user:home')]
  ]);
  return reply(ctx,'تنظیمات پیام‌های تبلیغاتی UStore\n\nوضعیت دریافت پیشنهادها و اطلاعیه‌های بازاریابی: '+status+'\n\nبا فعال‌سازی، دریافت پیام‌های بازاریابی کمپین‌ها و پیشنهادهای تخفیف را می‌پذیرید. هر زمان بخواهید می‌توانید از همین بخش رضایت را لغو کنید. پیام‌های ضروری ثبت‌نام، پرداخت، پشتیبانی و اطلاع‌رسانی نتیجه قرعه‌کشی مستقل هستند.',keyboard);
}
export function registerMarketingPreferenceHandlers(bot){
  bot.action('user:marketing',async ctx=>{await ctx.answerCbQuery();try{return await show(ctx);}catch(error){return reply(ctx,error.message||'نمایش تنظیمات ناموفق بود.',Markup.inlineKeyboard([[Markup.button.callback('🏠 منوی اصلی','user:home')]]));}});
  bot.action('user:marketing:on',async ctx=>{try{await setPreference(ctx.from.id,true);await ctx.answerCbQuery('دریافت پیام‌های تبلیغاتی فعال شد.');return show(ctx);}catch(error){return ctx.answerCbQuery(error.message||'تغییر تنظیمات ناموفق بود.',{show_alert:true});}});
  bot.action('user:marketing:off',async ctx=>{try{await setPreference(ctx.from.id,false);await ctx.answerCbQuery('دریافت پیام‌های تبلیغاتی غیرفعال شد.');return show(ctx);}catch(error){return ctx.answerCbQuery(error.message||'تغییر تنظیمات ناموفق بود.',{show_alert:true});}});
}
