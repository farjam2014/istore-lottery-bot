import {Markup} from 'telegraf';
import {hasPermission} from '../../modules/admin/admin-role.service.js';
import {buildCampaignParticipantsPdf} from '../../modules/campaigns/campaign-participant-pdf.service.js';

export function registerCampaignParticipantPdfHandlers(bot){
  bot.action(/^admin:campaign:participants:pdf:(\d+)$/,async ctx=>{
    const campaignId=Number(ctx.match[1]);
    if(!await hasPermission(ctx.from?.id,'participant.export'))return ctx.answerCbQuery('برای دریافت خروجی PDF مجوز لازم را ندارید.',{show_alert:true});
    await ctx.answerCbQuery('در حال آماده‌سازی PDF...');
    try{
      const result=await buildCampaignParticipantsPdf({campaignId});
      const safeName='campaign-'+campaignId+'-participants.pdf';
      return ctx.replyWithDocument(
        {source:result.buffer,filename:safeName},
        {caption:'📄 اسامی و کدهای دوره: '+result.campaignTitle+'\nتعداد ردیف‌ها: '+result.rowCount.toLocaleString('fa-IR')}
      );
    }catch(error){
      const message=error instanceof RangeError?error.message:'ساخت فایل PDF انجام نشد. لطفاً دوباره تلاش کنید.';
      return ctx.reply(message,Markup.inlineKeyboard([[Markup.button.callback('↩️ بازگشت به کمپین','admin:campaign:detail:'+campaignId)]]));
    }
  });
}
