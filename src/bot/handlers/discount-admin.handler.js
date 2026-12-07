import {Markup} from 'telegraf';
import {pool} from '../../database/pool.js';
import {isConfiguredSuperAdmin} from '../../modules/admin/admin-role.service.js';
import {DISCOUNT_GROUPS,createCampaignDiscountOffer,createDiscountRedemption,getDiscountCodeForRedemption,getDiscountReport,listDiscountCampaigns,previewEligibleDiscountRecipients} from '../../modules/discounts/discount.service.js';
import {formatTehranDateTime,parseJalaliDateTime} from '../../shared/datetime.js';

const canManage=ctx=>Boolean(ctx.from?.id&&isConfiguredSuperAdmin(ctx.from.id));
const canRedeem=ctx=>Boolean(ctx.from?.id&&isConfiguredSuperAdmin(ctx.from.id));
const denied=ctx=>ctx.answerCbQuery('برای این عملیات مجوز ندارید.',{show_alert:true});
const digits=value=>String(value??'').replace(/[۰-۹٠-٩]/g,d=>({'۰':'0','۱':'1','۲':'2','۳':'3','۴':'4','۵':'5','۶':'6','۷':'7','۸':'8','۹':'9','٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9'}[d]));
const money=value=>Number(value||0).toLocaleString('fa-IR');
async function respond(ctx,text,keyboard){
  const message=ctx.callbackQuery?.message;
  if(message){try{if(message.text!==undefined)return await ctx.editMessageText(text,keyboard);if(message.caption!==undefined)return await ctx.editMessageCaption(text,keyboard);}catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;return ctx.reply(text,keyboard);}}
  return ctx.reply(text,keyboard);
}
const parsePayload=value=>typeof value==='string'?JSON.parse(value):value||{};
async function getSession(id){
  const [[row]]=await pool.execute('SELECT step,campaign_id,discount_code_id,payload,last_update_id,updated_at FROM discount_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(id)]);
  if(!row){await pool.execute('DELETE FROM discount_admin_sessions WHERE telegram_user_id=? AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(id)]);return null;}
  return {...row,payload:parsePayload(row.payload)};
}
async function saveSession(ctx,step,fields={}){
  const updateId=Number(ctx.update?.update_id);
  if(!Number.isSafeInteger(updateId))throw new TypeError('شناسه به‌روزرسانی تلگرام معتبر نیست.');
  const current=await getSession(ctx.from.id);
  if(current&&updateId<=Number(current.last_update_id))throw new Error('این پیام قدیمی یا تکراری است؛ مرحله فعلی را دوباره باز کنید.');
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
function ruleDescription(key,rule){
  const values=[];
  if(rule.mode!=='fixed')values.push((Number(rule.percentBasisPoints)/100)+'٪');
  if(rule.mode!=='percent')values.push(money(rule.fixedAmount)+' تومان');
  const mode=rule.mode==='both'?'ترکیبی':rule.mode==='fixed'?'مبلغ ثابت':'درصدی';
  return DISCOUNT_GROUPS[key]+': '+mode+' ('+values.join(' + ')+')';
}
async function showDiscountHome(ctx){
  const campaigns=await listDiscountCampaigns();
  const manage=canManage(ctx),redeem=canRedeem(ctx);
  const buttons=[];
  for(const campaign of campaigns){
    const label='#'+campaign.id+' '+String(campaign.title).slice(0,30);
    if(campaign.offer_id){
      buttons.push([Markup.button.callback('📊 گزارش تخفیف | '+label,'admin:discount:report:'+campaign.id)]);
    }else if(manage){
      buttons.push([Markup.button.callback('➕ ایجاد تخفیف | '+label,'admin:discount:offer:'+campaign.id)]);
    }
  }
  if(redeem)buttons.unshift([Markup.button.callback('🔎 استعلام و اعمال کد تخفیف','admin:discount:redeem')]);
  buttons.push([Markup.button.callback('↩️ بازگشت به پنل مدیریت','admin:home')]);
  const text='🎫 مدیریت تخفیف‌های کمپین\n\nطرح تخفیف فقط پس از تکمیل قرعه‌کشی ایجاد می‌شود. کدها برای غیر برندگان واجد شرایطی صادر می‌شوند که دریافت پیام تبلیغاتی را فعال کرده باشند.';
  return respond(ctx,text,Markup.inlineKeyboard(buttons));
}
async function showOfferGroups(ctx,campaignId,payload){
  const buttons=[];
  for(const [key,label] of Object.entries(DISCOUNT_GROUPS)){
    if(!payload.rules?.[key])buttons.push([Markup.button.callback(label,'admin:discount:offer-group:'+key)]);
  }
  buttons.push([Markup.button.callback('✖️ لغو','admin:discount:cancel')]);
  return respond(ctx,'گروه کالایی موردنظر را برای تعریف تخفیف انتخاب کنید:',Markup.inlineKeyboard(buttons));
}
async function showOfferMore(ctx){
  return respond(ctx,'قانون تخفیف این گروه ثبت شد. می‌توانید گروه دیگری اضافه کنید یا اعتبار کدها را تعیین کنید.',Markup.inlineKeyboard([
    [Markup.button.callback('➕ افزودن گروه کالایی دیگر','admin:discount:offer-more:add')],
    [Markup.button.callback('🗓 تعیین تاریخ انقضا','admin:discount:offer-more:expiry')],
    [Markup.button.callback('✖️ لغو','admin:discount:cancel')]
  ]));
}
async function showOfferConfirmation(ctx,session){
  const lines=Object.entries(session.payload.rules||{}).map(([key,rule])=>ruleDescription(key,rule));
  const expiresAt=session.payload.expiresAt;
  return respond(ctx,'پیش‌نمایش طرح تخفیف\n\nکمپین: #'+session.campaign_id+'\nمخاطبان: غیر برندگان دارای رضایت تبلیغاتی\n\n'+lines.join('\n')+'\n\nاعتبار تا: '+formatTehranDateTime(expiresAt)+'\n\nبا تأیید، کد اختصاصی برای هر مخاطب واجد شرایط در صف صدور و ارسال قرار می‌گیرد. قوانین هر کد پس از صدور ثابت می‌ماند.',Markup.inlineKeyboard([
    [Markup.button.callback('✅ تأیید و صدور کدها','admin:discount:offer-confirm')],
    [Markup.button.callback('✖️ لغو','admin:discount:cancel')]
  ]));
}
async function showRedemptionGroups(ctx,session){
  const rules=session.payload.rules||{};
  const buttons=Object.keys(rules).map(key=>[Markup.button.callback(DISCOUNT_GROUPS[key],'admin:discount:redeem-group:'+key)]);
  buttons.push([Markup.button.callback('✖️ لغو','admin:discount:cancel')]);
  return respond(ctx,'کد معتبر است.\nکمپین: '+session.payload.campaignTitle+'\nکد: '+session.payload.code+'\n\nفقط یکی از گروه‌های کالایی مشمول را برای این خرید انتخاب کنید:',Markup.inlineKeyboard(buttons));
}
async function showCustomerType(ctx){
  return respond(ctx,'مشتری از نظر سابقه خرید فروشگاه کدام گروه است؟',Markup.inlineKeyboard([
    [Markup.button.callback('🆕 مشتری جدید','admin:discount:customer-type:new')],
    [Markup.button.callback('👤 مشتری قدیمی','admin:discount:customer-type:existing')],
    [Markup.button.callback('✖️ لغو','admin:discount:cancel')]
  ]));
}
async function showReport(ctx,campaignId){
  const report=await getDiscountReport(campaignId);
  if(!report.offer)return respond(ctx,'برای این کمپین طرح تخفیفی ثبت نشده است.',Markup.inlineKeyboard([[Markup.button.callback('↩️ بازگشت','admin:discounts')]]));
  const n=value=>money(Number(value||0));
  const codes=report.codes||{},sales=report.sales||{};
  const text='📊 گزارش تخفیف کمپین #'+campaignId+
    '\nوضعیت صدور: '+report.offer.status+
    '\nاعتبار تا: '+formatTehranDateTime(report.offer.expires_at)+
    '\n\nکدهای صادرشده: '+n(codes.issued_total)+
    '\nمصرف‌شده: '+n(codes.redeemed_count)+
    '\nاستفاده‌نشده: '+n(codes.unused_count)+
    '\nدر انتظار تأیید: '+n(codes.reserved_count)+
    '\nمنقضی: '+n(codes.expired_count)+
    '\n\nخریدهای تأییدشده: '+n(sales.confirmed_sales)+
    '\nمشتری جدید: '+n(sales.new_customers)+
    '\nمشتری قدیمی: '+n(sales.existing_customers)+
    '\nمبلغ خرید ثبت‌شده: '+n(sales.purchase_amount_toman)+' تومان'+
    '\nمجموع تخفیف: '+n(sales.discount_amount_toman)+' تومان'+
    '\nمبلغ نهایی ثبت‌شده: '+n(sales.final_amount_toman)+' تومان';
  return respond(ctx,text,Markup.inlineKeyboard([[Markup.button.callback('↩️ بازگشت به تخفیف‌ها','admin:discounts')]]));
}

export function registerDiscountAdminHandlers(bot){
  bot.action('admin:discounts',async ctx=>{
    if(!canManage(ctx)&&!canRedeem(ctx))return denied(ctx);
    await ctx.answerCbQuery();
    return showDiscountHome(ctx);
  });
  bot.action(/^admin:discount:offer:(\d+)$/,async ctx=>{
    if(!canManage(ctx))return denied(ctx);
    const campaignId=Number(ctx.match[1]);
    try{
      await pool.execute('DELETE FROM campaign_broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
      await pool.execute('DELETE FROM broadcast_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
      const count=await previewEligibleDiscountRecipients(campaignId);
      if(count<1)return ctx.answerCbQuery('شرکت‌کننده غیر برنده دارای رضایت تبلیغاتی وجود ندارد.',{show_alert:true});
      await saveSession(ctx,'offer_group',{campaign_id:campaignId,discount_code_id:null,payload:{rules:{}}});
      await ctx.answerCbQuery();
      return showOfferGroups(ctx,campaignId,{rules:{}});
    }catch(error){return ctx.answerCbQuery(error.message||'شروع طرح تخفیف ناموفق بود.',{show_alert:true});}
  });
  bot.action(/^admin:discount:offer-group:(phone|accessories|other)$/,async ctx=>{
    if(!await canManage(ctx))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='offer_group')return ctx.answerCbQuery('نشست تعریف تخفیف منقضی شده است.',{show_alert:true});
    const group=ctx.match[1];
    if(session.payload.rules?.[group])return ctx.answerCbQuery('این گروه قبلاً تعریف شده است.',{show_alert:true});
    await saveSession(ctx,'offer_mode',{payload:{...session.payload,currentGroup:group}});
    await ctx.answerCbQuery();
    return respond(ctx,'روش تخفیف برای '+DISCOUNT_GROUPS[group]+' را انتخاب کنید:',Markup.inlineKeyboard([
      [Markup.button.callback('فقط درصدی','admin:discount:offer-mode:percent')],
      [Markup.button.callback('فقط مبلغ ثابت','admin:discount:offer-mode:fixed')],
      [Markup.button.callback('درصدی + مبلغ ثابت','admin:discount:offer-mode:both')],
      [Markup.button.callback('✖️ لغو','admin:discount:cancel')]
    ]));
  });
  bot.action(/^admin:discount:offer-mode:(percent|fixed|both)$/,async ctx=>{
    if(!await canManage(ctx))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='offer_mode'||!session.payload.currentGroup)return ctx.answerCbQuery('نشست تعریف تخفیف معتبر نیست.',{show_alert:true});
    const mode=ctx.match[1];
    await saveSession(ctx,'offer_values',{payload:{...session.payload,mode}});
    await ctx.answerCbQuery();
    const prompt=mode==='percent'?'درصد تخفیف را وارد کنید؛ مثال: ۲ یا ۲٫۵':mode==='fixed'?'مبلغ ثابت تخفیف را به تومان وارد کنید؛ مثال: ۲۰۰۰۰۰۰':'درصد و مبلغ ثابت را به تومان با کاما جدا کنید؛ مثال: ۲,۲۰۰۰۰۰۰';
    return respond(ctx,prompt,Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel')]]));
  });
  bot.action('admin:discount:offer-more:add',async ctx=>{
    if(!await canManage(ctx))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='offer_more')return ctx.answerCbQuery('نشست تعریف تخفیف معتبر نیست.',{show_alert:true});
    await saveSession(ctx,'offer_group');
    await ctx.answerCbQuery();
    return showOfferGroups(ctx,session.campaign_id,session.payload);
  });
  bot.action('admin:discount:offer-more:expiry',async ctx=>{
    if(!await canManage(ctx))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='offer_more'||!Object.keys(session.payload.rules||{}).length)return ctx.answerCbQuery('ابتدا حداقل یک گروه تخفیف تعریف کنید.',{show_alert:true});
    await saveSession(ctx,'offer_expiry');
    await ctx.answerCbQuery();
    return respond(ctx,'تاریخ و ساعت پایان اعتبار را به وقت تهران وارد کنید؛ مثال:\n۱۴۰۵/۰۹/۲۵ ۲۳:۵۹',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel')]]));
  });
  bot.action('admin:discount:offer-confirm',async ctx=>{
    if(!await canManage(ctx))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='offer_confirm')return ctx.answerCbQuery('پیش‌نمایش تخفیف منقضی شده است.',{show_alert:true});
    try{
      const result=await createCampaignDiscountOffer({campaignId:session.campaign_id,createdBy:ctx.from.id,rules:session.payload.rules,expiresAt:session.payload.expiresAt});
      await clearSession(ctx.from.id,session.last_update_id);
      await ctx.answerCbQuery('طرح تخفیف ایجاد شد.');
      return respond(ctx,'طرح تخفیف کمپین #'+result.campaignId+' ثبت شد.\nتعداد مخاطبان در صف صدور: '+money(result.recipientCount)+'\nکدها به‌صورت دسته‌ای صادر و از طریق صف اعلان ارسال می‌شوند. پس از پایان فرایند، گزارش در همین بخش قابل مشاهده است.',Markup.inlineKeyboard([[Markup.button.callback('📊 گزارش تخفیف','admin:discount:report:'+result.campaignId)],[Markup.button.callback('↩️ مدیریت تخفیف‌ها','admin:discounts')]]));
    }catch(error){return ctx.answerCbQuery(error.message||'ایجاد طرح تخفیف ناموفق بود.',{show_alert:true});}
  });
  bot.action(/^admin:discount:report:(\d+)$/,async ctx=>{
    if(!canManage(ctx)&&!canRedeem(ctx))return denied(ctx);
    await ctx.answerCbQuery();
    return showReport(ctx,Number(ctx.match[1]));
  });
  bot.action('admin:discount:redeem',async ctx=>{
    if(!canRedeem(ctx))return denied(ctx);
    await saveSession(ctx,'redeem_code',{campaign_id:null,discount_code_id:null,payload:{}});
    await ctx.answerCbQuery();
    return respond(ctx,'کد تخفیف مشتری را وارد کنید:',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel')]]));
  });
  bot.action(/^admin:discount:redeem-group:(phone|accessories|other)$/,async ctx=>{
    if(!await canRedeem(ctx))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='redeem_group'||!session.payload.rules?.[ctx.match[1]])return ctx.answerCbQuery('این گروه در کد تخفیف وجود ندارد.',{show_alert:true});
    await saveSession(ctx,'redeem_customer_type',{payload:{...session.payload,productGroup:ctx.match[1]}});
    await ctx.answerCbQuery();
    return showCustomerType(ctx);
  });
  bot.action(/^admin:discount:customer-type:(new|existing)$/,async ctx=>{
    if(!await canRedeem(ctx))return denied(ctx);
    const session=await getSession(ctx.from.id);
    if(!session||session.step!=='redeem_customer_type')return ctx.answerCbQuery('مرحله ثبت خرید معتبر نیست.',{show_alert:true});
    await saveSession(ctx,'redeem_amount',{payload:{...session.payload,customerType:ctx.match[1]}});
    await ctx.answerCbQuery();
    return respond(ctx,'مبلغ خرید را به تومان و به‌صورت عدد وارد کنید.\nمثال: ۵۰۰۰۰۰۰۰',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:discount:cancel')]]));
  });
  bot.action('admin:discount:cancel',async ctx=>{
    if(!await canManage(ctx)&&!await canRedeem(ctx))return denied(ctx);
    await pool.execute('DELETE FROM discount_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
    await ctx.answerCbQuery('فرایند لغو شد.');
    return showDiscountHome(ctx);
  });
  bot.on('text',async(ctx,next)=>{
    if(!await canManage(ctx)&&!await canRedeem(ctx))return next();
    const session=await getSession(ctx.from.id);
    if(!session||!['offer_values','offer_expiry','redeem_code','redeem_amount'].includes(session.step))return next();
    const updateId=Number(ctx.update?.update_id);
    if(!Number.isSafeInteger(updateId)||updateId<=Number(session.last_update_id))return respond(ctx,'این پیام قدیمی یا تکراری است؛ مرحله فعلی را دوباره باز کنید.');
    const raw=ctx.message.text.trim();
    if(/^\/cancel(?:@\w+)?$/i.test(raw)){await clearSession(ctx.from.id,session.last_update_id);return showDiscountHome(ctx);}
    if(raw.startsWith('/'))return next();
    try{
      if(session.step==='offer_values'){
        if(!await canManage(ctx))return respond(ctx,'برای تعریف تخفیف مجوز ندارید.');
        const mode=session.payload.mode,parts=digits(raw).replace(/[٫]/g,'.').split(/[،,]/).map(x=>x.trim());
        let rule;
        if(mode==='percent'){
          const percent=Number(parts[0]);
          if(!Number.isFinite(percent)||percent<=0||percent>100)throw new Error('درصد باید بیشتر از صفر و حداکثر ۱۰۰ باشد.');
          rule={mode,percentBasisPoints:Math.round(percent*100),fixedAmount:0};
        }else if(mode==='fixed'){
          const amount=Number(parts[0]);
          if(!Number.isSafeInteger(amount)||amount<1)throw new Error('مبلغ ثابت باید عدد صحیح و مثبت به تومان باشد.');
          rule={mode,percentBasisPoints:0,fixedAmount:amount};
        }else{
          if(parts.length!==2)throw new Error('برای تخفیف ترکیبی، درصد و مبلغ ثابت را با یک کاما جدا کنید.');
          const percent=Number(parts[0]),amount=Number(parts[1]);
          if(!Number.isFinite(percent)||percent<=0||percent>100||!Number.isSafeInteger(amount)||amount<1)throw new Error('درصد یا مبلغ ثابت معتبر نیست.');
          rule={mode,percentBasisPoints:Math.round(percent*100),fixedAmount:amount};
        }
        const rules={...(session.payload.rules||{}),[session.payload.currentGroup]:rule};
        await saveSession(ctx,'offer_more',{payload:{rules}});
        return showOfferMore(ctx);
      }
      if(session.step==='offer_expiry'){
        if(!await canManage(ctx))return respond(ctx,'برای تعریف تخفیف مجوز ندارید.');
        const expiresAt=parseJalaliDateTime(raw);
        if(Date.parse(expiresAt.replace(' ','T')+'Z')<=Date.now())throw new Error('تاریخ انقضا باید در آینده باشد.');
        const payload={...session.payload,expiresAt};
        await saveSession(ctx,'offer_confirm',{payload});
        const next=await getSession(ctx.from.id);
        return showOfferConfirmation(ctx,next);
      }
      if(session.step==='redeem_code'){
        if(!await canRedeem(ctx))return respond(ctx,'برای استعلام کد تخفیف مجوز ندارید.');
        const code=await getDiscountCodeForRedemption(raw);
        const saved=await saveSession(ctx,'redeem_group',{discount_code_id:Number(code.id),payload:{code:code.code,rules:code.rules,campaignTitle:code.campaign_title}});
        return showRedemptionGroups(ctx,saved);
      }
      if(session.step==='redeem_amount'){
        if(!await canRedeem(ctx))return respond(ctx,'برای اعمال کد تخفیف مجوز ندارید.');
        const amount=Number(digits(raw).replace(/[,٬\s]/g,''));
        const result=await createDiscountRedemption({
          codeId:Number(session.discount_code_id),
          adminTelegramId:ctx.from.id,
          productGroup:session.payload.productGroup,
          customerType:session.payload.customerType,
          purchaseAmountToman:amount
        });
        await clearSession(ctx.from.id,session.last_update_id);
        return respond(ctx,'درخواست تأیید خرید برای مشتری ارسال شد.\nشناسه معامله: #'+result.redemptionId+'\nکد: '+result.code+'\nمبلغ خرید: '+money(result.purchaseAmountToman)+' تومان\nمبلغ تخفیف: '+money(result.discountAmountToman)+' تومان\nمبلغ نهایی: '+money(result.finalAmountToman)+' تومان\n\nکد تا تأیید مشتری رزرو است و هنوز مصرف قطعی نشده است.',Markup.inlineKeyboard([[Markup.button.callback('🎫 مدیریت تخفیف‌ها','admin:discounts')]]));
      }
    }catch(error){return respond(ctx,error.message||'عملیات تخفیف ناموفق بود.');}
    return next();
  });
}
