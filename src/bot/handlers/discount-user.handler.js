import {Markup} from 'telegraf';
import {
  decideDiscountRedemption,
  getParticipantDiscountCodeForSelection,
  selectDiscountCodeProductGroup
} from '../../modules/discounts/discount.service.js';
import {
  getParticipantDiscountCodeDetails,
  listParticipantDiscountCodesPage
} from '../../modules/discounts/discount-user-view.service.js';
import {
  discountCodeStatusLabel,
  discountRedemptionStatusLabel,
  discountRuleDescription
} from '../../modules/discounts/discount-user-view.js';
import {formatTehranDateTime} from '../../shared/datetime.js';
import {screenReply} from '../helpers/screen-reply.js';
import {showUserSection} from '../helpers/user-section-screen.js';

const PAGE_SIZE=5;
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

async function showDiscountCodePage(ctx,page=0,showPoster=true){
  const result=await listParticipantDiscountCodesPage({
    telegramUserId:ctx.from.id,
    page,
    pageSize:PAGE_SIZE
  });
  if(!result.total){const text='هنوز کد تخفیفی برای شما صادر نشده است.';const keyboard=Markup.inlineKeyboard([[Markup.button.callback('🏠 منوی اصلی','user:home')]]);return showPoster&&page===0?showUserSection(ctx,'discounts',text,keyboard,reply):reply(ctx,text,keyboard);}
  const lines=result.rows.map((row,index)=>{
    const selected=Number(row.selected_product_group_id||0);
    const selectedRule=selected?(row.rules||{})[String(selected)]:null;
    return (index+1)+') '+row.campaign_title+
      '\nکد: '+row.code+
      '\nوضعیت: '+discountCodeStatusLabel(row.status)+
      '\nگروه انتخاب‌شده: '+(selectedRule?.label||'انتخاب نشده')+
      '\nقوانین گروه‌ها: '+(Object.values(row.rules||{}).map(discountRuleDescription).join(' | ')||'ثبت نشده')+
      '\nتاریخ صدور: '+formatTehranDateTime(row.issued_at)+
      '\nاعتبار تا: '+formatTehranDateTime(row.expires_at);
  });
  const buttons=[];
  for(const row of result.rows){
    buttons.push([Markup.button.callback('جزئیات | '+row.code,'user:discount-code:detail:'+row.id+':'+result.page)]);
    if(row.status==='issued'){
      buttons.push([Markup.button.callback((row.selected_product_group_id?'🔄 تغییر گروه':'انتخاب گروه')+' | '+row.code,'discount:groups:'+row.id+':0')]);
    }
  }
  const navigation=[];
  if(result.page>0)navigation.push(Markup.button.callback('⬅️ قبلی','user:discount-codes:page:'+(result.page-1)));
  if((result.page+1)*PAGE_SIZE<result.total)navigation.push(Markup.button.callback('بعدی ➡️','user:discount-codes:page:'+(result.page+1)));
  if(navigation.length)buttons.push(navigation);
  buttons.push([Markup.button.callback('🏠 منوی اصلی','user:home')]);
  const text='🎫 تخفیف‌های شما\n\n'+lines.join('\n\n────────────\n\n')+
    '\n\nصفحه '+(result.page+1)+' از '+Math.max(1,Math.ceil(result.total/PAGE_SIZE))+
    ' • تعداد کل: '+result.total;const keyboard=Markup.inlineKeyboard(buttons);return page===0?showUserSection(ctx,'discounts',text,keyboard,reply):reply(ctx,text,keyboard);
}

async function showDiscountCodeDetails(ctx,codeId,page=0){
  const detail=await getParticipantDiscountCodeDetails({codeId,telegramUserId:ctx.from.id});
  if(!detail)throw new Error('کد تخفیف پیدا نشد یا متعلق به حساب شما نیست.');
  const selected=Number(detail.selected_product_group_id||0);
  const selectedRule=selected?(detail.rules||{})[String(selected)]:null;
  const allRules=Object.values(detail.rules||{}).map(rule=>'• '+discountRuleDescription(rule));
  const rules=allRules.slice(0,12);
  const lines=[
    '🎫 جزئیات کد تخفیف',
    '',
    'کد: '+detail.code,
    'کمپین: '+detail.campaign_title,
    'وضعیت: '+discountCodeStatusLabel(detail.status),
    'تاریخ صدور: '+formatTehranDateTime(detail.issued_at),
    'تاریخ انقضا: '+formatTehranDateTime(detail.expires_at),
    'گروه انتخاب‌شده: '+(selectedRule?.label||'انتخاب نشده'),
    '',
    'گروه‌های مجاز و میزان تخفیف:',
    ...(rules.length?rules:['• اطلاعات قانون تخفیف موجود نیست.']),
    ...(allRules.length>rules.length?['• '+(allRules.length-rules.length)+' گروه دیگر وجود دارد؛ همه گروه‌ها در بخش انتخاب گروه قابل مشاهده‌اند.']:[])
  ];
  if(detail.redeemed_at)lines.push('','تاریخ مصرف: '+formatTehranDateTime(detail.redeemed_at));
  if(detail.redemptions.length){
    lines.push('','سوابق استعلام و خرید:');
    for(const redemption of detail.redemptions){
      lines.push(
        '• '+discountRedemptionStatusLabel(redemption.status)+' — '+formatTehranDateTime(redemption.created_at),
        '  گروه: '+redemption.product_group,
        '  مبلغ خرید: '+Number(redemption.purchase_amount_rial).toLocaleString('fa-IR')+' ریال',
        '  تخفیف: '+Number(redemption.discount_amount_rial).toLocaleString('fa-IR')+' ریال',
        '  مبلغ نهایی: '+Number(redemption.final_amount_rial).toLocaleString('fa-IR')+' ریال'
      );
    }
    if(detail.redemptions.length===5)lines.push('','نمایش پنج سابقه اخیر استعلام.');
  }else{
    lines.push('','هنوز برای این کد استعلام خریدی ثبت نشده است.');
  }
  const buttons=[];
  if(detail.status==='issued'){
    buttons.push([Markup.button.callback(selectedRule?'🔄 تغییر گروه کالایی':'انتخاب گروه کالایی','discount:groups:'+detail.id+':0')]);
  }
  buttons.push([Markup.button.callback('⬅️ بازگشت به فهرست تخفیف‌ها','user:discount-codes:page:'+page)]);
  buttons.push([Markup.button.callback('🏠 منوی اصلی','user:home')]);
  return reply(ctx,lines.join('\n'),Markup.inlineKeyboard(buttons));
}

async function showGroupPicker(ctx,codeId,page=0){
  const code=await getParticipantDiscountCodeForSelection({codeId,telegramUserId:ctx.from.id});
  const groups=Object.entries(code.rules||{});
  if(!groups.length)throw new Error('گروه کالایی قابل انتخابی برای این کد وجود ندارد.');
  const pageCount=Math.max(1,Math.ceil(groups.length/20));
  const currentPage=Math.max(0,Math.min(pageCount-1,Number(page)||0));
  const selectedId=Number(code.selected_product_group_id||0);
  const visible=groups.slice(currentPage*20,(currentPage+1)*20);
  const buttons=visible.map(([id,rule])=>[
    Markup.button.callback(buttonText((Number(id)===selectedId?'✅ ':'▫️ ')+discountRuleDescription(rule)),'discount:choose-group:'+code.id+':'+id)
  ]);
  const navigation=[];
  if(currentPage>0)navigation.push(Markup.button.callback('⬅️ قبلی','discount:groups:'+code.id+':'+(currentPage-1)));
  if(currentPage<pageCount-1)navigation.push(Markup.button.callback('بعدی ➡️','discount:groups:'+code.id+':'+(currentPage+1)));
  if(navigation.length)buttons.push(navigation);
  buttons.push([Markup.button.callback('⬅️ جزئیات کد','user:discount-code:detail:'+code.id+':0')]);
  return reply(ctx,'انتخاب گروه کالایی کد تخفیف\n\nکمپین: '+code.campaign_title+
    '\nکد: '+code.code+
    '\nانتخاب فعلی: '+(selectedId?code.rules[String(selectedId)]?.label:'هنوز انتخاب نشده')+
    '\n\nفقط یک گروه را انتخاب کنید. تا زمانی که فروشنده فرایند خرید را شروع نکرده باشد، می‌توانید انتخاب را تغییر دهید. پس از شروع خرید، انتخاب قفل می‌شود.\nصفحه '+(currentPage+1)+' از '+pageCount,Markup.inlineKeyboard(buttons));
}

export function registerDiscountUserHandlers(bot){
  bot.action(/^discount:(confirm|reject):(\d+)$/,async ctx=>{
    const decision=ctx.match[1],redemptionId=Number(ctx.match[2]);
    try{
      const result=await decideDiscountRedemption({redemptionId,telegramUserId:ctx.from.id,decision});
      await ctx.answerCbQuery(result.status==='confirmed'?'خرید تأیید شد.':result.status==='rejected'?'اطلاعات رد شد.':'مهلت تأیید به پایان رسیده است.',{show_alert:true});
      const message=result.status==='confirmed'?'✅ خرید شما تأیید شد و کد تخفیف مصرف شد.':result.status==='rejected'?'❌ اطلاعات خرید رد شد. لطفاً جزئیات را با فروشنده بررسی کنید؛ کد تا پایان اعتبار قابل استفاده باقی می‌ماند.':'⌛ مهلت تأیید به پایان رسیده است. در صورت نیاز از فروشنده بخواهید استعلام را دوباره انجام دهد.';
      return reply(ctx,message,Markup.inlineKeyboard([[Markup.button.callback('🎫 تخفیف‌های من','user:discount-codes')],[Markup.button.callback('🏠 منوی اصلی','user:home')]]));
    }catch(error){return ctx.answerCbQuery(error.message||'ثبت تصمیم ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^discount:groups:(\d+):(\d+)$/,async ctx=>{
    try{const message=await showGroupPicker(ctx,Number(ctx.match[1]),Number(ctx.match[2]));await ctx.answerCbQuery();return message;}
    catch(error){return ctx.answerCbQuery(error.message||'نمایش گروه‌های تخفیف ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^discount:groups:(\d+)$/,async ctx=>{
    try{const message=await showGroupPicker(ctx,Number(ctx.match[1]),0);await ctx.answerCbQuery();return message;}
    catch(error){return ctx.answerCbQuery(error.message||'نمایش گروه‌های تخفیف ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^discount:choose-group:(\d+):(\d+)$/,async ctx=>{
    try{
      const result=await selectDiscountCodeProductGroup({codeId:Number(ctx.match[1]),groupId:Number(ctx.match[2]),telegramUserId:ctx.from.id});
      await ctx.answerCbQuery('گروه انتخاب شد.');
      return reply(ctx,'✅ انتخاب شما ثبت شد.\n\nکمپین: '+result.campaignTitle+
        '\nکد: '+result.code+
        '\nگروه انتخاب‌شده: '+result.label+
        '\n\nتا پیش از شروع خرید توسط فروشنده می‌توانید این انتخاب را تغییر دهید.',Markup.inlineKeyboard([
        [Markup.button.callback('🔄 تغییر گروه انتخاب‌شده','discount:groups:'+result.codeId+':0')],
        [Markup.button.callback('🎫 جزئیات کد تخفیف','user:discount-code:detail:'+result.codeId+':0')],
        [Markup.button.callback('🎫 تخفیف‌های من','user:discount-codes')],
        [Markup.button.callback('🏠 منوی اصلی','user:home')]
      ]));
    }catch(error){return ctx.answerCbQuery(error.message||'ثبت گروه انتخابی ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^user:discount-codes(?::page:(\d+))?$/,async ctx=>{
    await ctx.answerCbQuery();
    try{return await showDiscountCodePage(ctx,Number(ctx.match[1]||0),ctx.match[1]===undefined);}
    catch(error){return reply(ctx,error.message||'نمایش کدهای تخفیف ناموفق بود.',Markup.inlineKeyboard([[Markup.button.callback('🏠 منوی اصلی','user:home')]]));}
  });

  bot.action(/^user:discount-code:detail:(\d+):(\d+)$/,async ctx=>{
    await ctx.answerCbQuery();
    try{return await showDiscountCodeDetails(ctx,Number(ctx.match[1]),Number(ctx.match[2]));}
    catch(error){return reply(ctx,error.message||'نمایش جزئیات کد تخفیف ناموفق بود.',Markup.inlineKeyboard([[Markup.button.callback('🎫 تخفیف‌های من','user:discount-codes')],[Markup.button.callback('🏠 منوی اصلی','user:home')]]));}
  });
}
