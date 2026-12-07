import {Markup} from 'telegraf';
import {decideDiscountRedemption,listParticipantDiscountCodes} from '../../modules/discounts/discount.service.js';
import {formatTehranDateTime} from '../../shared/datetime.js';

const statusLabel={issued:'قابل استفاده',reserved:'در انتظار تأیید خرید',redeemed:'مصرف‌شده',expired:'منقضی‌شده',revoked:'باطل‌شده'};
async function reply(ctx,text,keyboard){
  const message=ctx.callbackQuery?.message;
  if(message){try{if(message.text!==undefined)return await ctx.editMessageText(text,keyboard);if(message.caption!==undefined)return await ctx.editMessageCaption(text,keyboard);}catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;}}
  return ctx.reply(text,keyboard);
}
export function registerDiscountUserHandlers(bot){
  bot.action(/^discount:(confirm|reject):(\d+)$/,async ctx=>{
    const decision=ctx.match[1],redemptionId=Number(ctx.match[2]);
    try{
      const result=await decideDiscountRedemption({redemptionId,telegramUserId:ctx.from.id,decision});
      await ctx.answerCbQuery(result.status==='confirmed'?'خرید تأیید شد.':result.status==='rejected'?'اطلاعات رد شد.':'مهلت تأیید به پایان رسیده است.',{show_alert:true});
      const message=result.status==='confirmed'?'✅ خرید شما تأیید شد و کد تخفیف مصرف شد.':result.status==='rejected'?'❌ اطلاعات خرید رد شد. لطفاً جزئیات را با فروشنده بررسی کنید؛ کد تا پایان اعتبار قابل استفاده باقی می‌ماند.':'⌛ مهلت تأیید به پایان رسیده است. در صورت نیاز از فروشنده بخواهید استعلام را دوباره انجام دهد.';
      return reply(ctx,message,Markup.inlineKeyboard([[Markup.button.callback('🎫 کدهای تخفیف من','user:discount-codes')],[Markup.button.callback('🏠 منوی اصلی','user:home')]]));
    }catch(error){return ctx.answerCbQuery(error.message||'ثبت تصمیم ناموفق بود.',{show_alert:true});}
  });
  bot.action('user:discount-codes',async ctx=>{
    await ctx.answerCbQuery();
    const rows=await listParticipantDiscountCodes(ctx.from.id);
    if(!rows.length)return reply(ctx,'هنوز کد تخفیفی برای شما صادر نشده است.',Markup.inlineKeyboard([[Markup.button.callback('🏠 منوی اصلی','user:home')]]));
    const lines=rows.map(row=>'کد: '+row.code+'\nکمپین: '+row.campaign_title+'\nوضعیت: '+(statusLabel[row.status]||row.status)+'\nاعتبار: '+formatTehranDateTime(row.expires_at));
    return reply(ctx,'🎫 کدهای تخفیف شما\n\n'+lines.join('\n\n'),Markup.inlineKeyboard([[Markup.button.callback('🏠 منوی اصلی','user:home')]]));
  });
}
