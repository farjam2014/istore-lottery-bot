import {Markup} from 'telegraf';
import {
  decideDiscountRedemption,
  getParticipantDiscountCodeForSelection,
  listParticipantDiscountCodes,
  selectDiscountCodeProductGroup
} from '../../modules/discounts/discount.service.js';
import {formatTehranDateTime} from '../../shared/datetime.js';

const statusLabel={issued:'قابل استفاده',reserved:'در انتظار تأیید خرید',redeemed:'مصرف‌شده',expired:'منقضی‌شده'};
const PAGE_SIZE=20;
const buttonText=value=>{const text=String(value??'');return text.length>64?text.slice(0,63)+'…':text;};

async function reply(ctx,text,keyboard){
  const message=ctx.callbackQuery?.message;
  if(message){
    try{
      if(message.text!==undefined)return await ctx.editMessageText(text,keyboard);
      if(message.caption!==undefined)return await ctx.editMessageCaption(text,keyboard);
    }catch(error){
      if(/message is not modified/i.test(String(error?.message||'')))return;
    }
  }
  return ctx.reply(text,keyboard);
}

const methodLabel=rule=>rule.mode==='percent'
  ?(Number(rule.percentBasisPoints)/100)+'٪ تخفیف'
  :Number(rule.fixedAmount||0).toLocaleString('fa-IR')+' تومان تخفیف';

async function showGroupPicker(ctx,codeId,page=0){
  const code=await getParticipantDiscountCodeForSelection({codeId,telegramUserId:ctx.from.id});
  const groups=Object.entries(code.rules||{});
  if(!groups.length)throw new Error('گروه کالایی قابل انتخابی برای این کد وجود ندارد.');
  const pageCount=Math.max(1,Math.ceil(groups.length/PAGE_SIZE));
  const currentPage=Math.max(0,Math.min(pageCount-1,Number(page)||0));
  const selectedId=Number(code.selected_product_group_id||0);
  const start=currentPage*PAGE_SIZE;
  const visible=groups.slice(start,start+PAGE_SIZE);
  const buttons=visible.map(([id,rule])=>[
    Markup.button.callback(buttonText((Number(id)===selectedId?'✅ ':'▫️ ')+rule.label+' — '+methodLabel(rule)),'discount:choose-group:'+code.id+':'+id)
  ]);
  const navigation=[];
  if(currentPage>0)navigation.push(Markup.button.callback('⬅️ قبلی','discount:groups:'+code.id+':'+(currentPage-1)));
  if(currentPage<pageCount-1)navigation.push(Markup.button.callback('بعدی ➡️','discount:groups:'+code.id+':'+(currentPage+1)));
  if(navigation.length)buttons.push(navigation);
  buttons.push([Markup.button.callback('🏠 کدهای تخفیف من','user:discount-codes')]);
  const current=selectedId?code.rules[String(selectedId)]?.label:'هنوز انتخاب نشده';
  return reply(ctx,'انتخاب گروه کالایی کد تخفیف\n\nکمپین: '+code.campaign_title+
    '\nکد: '+code.code+
    '\nانتخاب فعلی: '+current+
    '\n\nفقط یک گروه را انتخاب کنید. تا زمانی که فروشنده فرایند خرید را شروع نکرده باشد، می‌توانید انتخاب را تغییر دهید. پس از شروع خرید، انتخاب قفل می‌شود.\nصفحه '+(currentPage+1)+' از '+pageCount,Markup.inlineKeyboard(buttons));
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

  bot.action(/^discount:groups:(\d+):(\d+)$/,async ctx=>{
    try{
      const message=await showGroupPicker(ctx,Number(ctx.match[1]),Number(ctx.match[2]));
      await ctx.answerCbQuery();
      return message;
    }catch(error){return ctx.answerCbQuery(error.message||'نمایش گروه‌های تخفیف ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^discount:groups:(\d+)$/,async ctx=>{
    try{
      const message=await showGroupPicker(ctx,Number(ctx.match[1]),0);
      await ctx.answerCbQuery();
      return message;
    }catch(error){return ctx.answerCbQuery(error.message||'نمایش گروه‌های تخفیف ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^discount:choose-group:(\d+):(\d+)$/,async ctx=>{
    try{
      const result=await selectDiscountCodeProductGroup({
        codeId:Number(ctx.match[1]),
        groupId:Number(ctx.match[2]),
        telegramUserId:ctx.from.id
      });
      await ctx.answerCbQuery('گروه انتخاب شد.');
      return reply(ctx,'✅ انتخاب شما ثبت شد.\n\nکمپین: '+result.campaignTitle+
        '\nکد: '+result.code+
        '\nگروه انتخاب‌شده: '+result.label+
        '\n\nتا پیش از شروع خرید توسط فروشنده می‌توانید این انتخاب را تغییر دهید.',Markup.inlineKeyboard([
        [Markup.button.callback('🔄 تغییر گروه انتخاب‌شده','discount:groups:'+result.codeId+':0')],
        [Markup.button.callback('🎫 کدهای تخفیف من','user:discount-codes')],
        [Markup.button.callback('🏠 منوی اصلی','user:home')]
      ]));
    }catch(error){return ctx.answerCbQuery(error.message||'ثبت گروه انتخابی ناموفق بود.',{show_alert:true});}
  });

  bot.action('user:discount-codes',async ctx=>{
    await ctx.answerCbQuery();
    const rows=await listParticipantDiscountCodes(ctx.from.id);
    if(!rows.length)return reply(ctx,'هنوز کد تخفیفی برای شما صادر نشده است.',Markup.inlineKeyboard([[Markup.button.callback('🏠 منوی اصلی','user:home')]]));
    const lines=rows.map(row=>{
      const selected=Number(row.selected_product_group_id||0);
      const selectedRule=selected?(row.rules||{})[String(selected)]:null;
      return 'کد: '+row.code+
        '\nکمپین: '+row.campaign_title+
        '\nوضعیت: '+(statusLabel[row.status]||row.status)+
        '\nگروه انتخاب‌شده: '+(selectedRule?.label||'انتخاب نشده')+
        '\nاعتبار: '+formatTehranDateTime(row.expires_at);
    });
    const buttons=rows.filter(row=>row.status==='issued').map(row=>[
      Markup.button.callback((row.selected_product_group_id?'🔄 تغییر گروه':'انتخاب گروه')+' | '+row.code,'discount:groups:'+row.id+':0')
    ]);
    buttons.push([Markup.button.callback('🏠 منوی اصلی','user:home')]);
    return reply(ctx,'🎫 کدهای تخفیف شما\n\n'+lines.join('\n\n'),Markup.inlineKeyboard(buttons));
  });
}
