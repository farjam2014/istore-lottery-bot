import {Markup} from 'telegraf';
import {completeRegistration,getSession,acceptPrivacyConsentSession,advanceSession,clearSession,clearSessionIfNewer,findProfile,updatePrivacyConsent,normalizeFullName,normalizePhone} from '../../modules/participants/participant.service.js';
import {promptFor} from './start.handler.js';
import {userMenuKeyboard,cancelKeyboard,registrationKeyboard,registrationStartKeyboard,phoneShareKeyboard,privacyNoticeKeyboard} from '../keyboards/user.keyboard.js';
import {config} from '../../config/env.js';
import {hasPermission} from '../../modules/admin/admin-role.service.js';
import {getBotSettings} from '../../modules/bot-settings/bot-settings.service.js';

async function isAdminAccount(ctx){
  return hasPermission(ctx.from?.id,'dashboard.read');
}

export function isOlderRegistrationReplay(ctx,session){
  const updateId=Number(ctx?.update?.update_id);
  const lastUpdateId=session?.lastUpdateId;
  return !Number.isSafeInteger(updateId)||!Number.isSafeInteger(lastUpdateId)||updateId<lastUpdateId;
}

export function isRegistrationSessionCancellable(session){
  return ['awaiting_name','awaiting_phone','awaiting_instagram'].includes(session?.step);
}

export function registrationSessionCursorMatches(session,expectedCursor){
  const expected=Number(expectedCursor);
  if(!Number.isSafeInteger(expected))return false;
  const current=Number.isSafeInteger(session?.lastUpdateId)?session.lastUpdateId:-1;
  return current===expected;
}

export function buildPrivacyAcceptedSession(existing,version,acceptedAt=new Date(),updateId){
  const step=existing?.step||'awaiting_name';
  const sameVersion=existing?.payload?.privacyConsentVersion===version;
  const priorAcceptedAt=existing?.payload?.privacyConsentAt;
  const acceptedDate=sameVersion&&priorAcceptedAt?new Date(priorAcceptedAt):new Date(acceptedAt);
  if(!Number.isFinite(acceptedDate.getTime()))throw new TypeError('Privacy consent timestamp must be valid.');
  const cursor=Number(updateId);
  if(!Number.isSafeInteger(cursor))throw new TypeError('Privacy consent update ID must be a safe integer.');
  return {step,payload:{...(existing?.payload||{}),privacyConsentVersion:version,privacyConsentAt:acceptedDate.toISOString()},lastUpdateId:cursor};
}

export function registerRegistrationHandlers(bot){
  bot.action('registration:start',async(ctx,next)=>{
    if(await isAdminAccount(ctx))return next();
    const profile=await findProfile(ctx.from.id);
    if(profile){await ctx.answerCbQuery('حساب شما قبلاً ثبت شده است.');const settings=await getBotSettings();return ctx.reply('حساب شما قبلاً ثبت شده است.',userMenuKeyboard(settings));}
    const s=await getSession(ctx.from.id);
    if(!config.PRIVACY_NOTICE_URL||!config.PRIVACY_NOTICE_VERSION){
      await ctx.answerCbQuery('ثبت‌نام موقتاً در دسترس نیست؛ اطلاعیه حریم خصوصی پیکربندی نشده است.',{show_alert:true});
      return ctx.reply('ثبت‌نام تا زمان انتشار و پیکربندی اطلاعیه حریم خصوصی در دسترس نیست.');
    }
    if(!s||!Number.isSafeInteger(s.lastUpdateId)||s.payload?.privacyConsentVersion!==config.PRIVACY_NOTICE_VERSION){
      await ctx.answerCbQuery();
      return ctx.reply('پیش از جمع‌آوری اطلاعات شخصی، لطفاً اطلاعیه حریم خصوصی را مطالعه و تأیید کنید.',privacyNoticeKeyboard(config.PRIVACY_NOTICE_URL,s?.lastUpdateId??-1,config.PRIVACY_NOTICE_VERSION));
    }
    await ctx.answerCbQuery();
    if(s.step==='awaiting_phone'){
      return ctx.reply('برای تأیید مالکیت شماره، از دکمه «اشتراک‌گذاری شماره موبایل» استفاده کنید. شماره‌ای که دستی تایپ شود پذیرفته نیست.',phoneShareKeyboard());
    }
    return ctx.reply(promptFor(s.step),cancelKeyboard(s.lastUpdateId));
  });
  bot.action(/^pa:(-1|[0-9]{1,16}):([A-Za-z0-9._-]{1,40})$/,async(ctx,next)=>{
    if(await isAdminAccount(ctx))return next();
    const expectedCursor=Number(ctx.match[1]);
    const callbackVersion=ctx.match[2];
    const existingSession=await getSession(ctx.from.id);
    if(!registrationSessionCursorMatches(existingSession,expectedCursor))return ctx.answerCbQuery('این دکمه مربوط به مرحله قبلی ثبت‌نام است. لطفاً ثبت‌نام را دوباره باز کنید.',{show_alert:true});
    const version=config.PRIVACY_NOTICE_VERSION;
    if(!version||!config.PRIVACY_NOTICE_URL)return ctx.answerCbQuery('اطلاعیه حریم خصوصی هنوز پیکربندی نشده است.',{show_alert:true});
    if(callbackVersion!==version)return ctx.answerCbQuery('نسخه اطلاعیه تغییر کرده است؛ لطفاً نسخه جدید را مطالعه و تأیید کنید.',{show_alert:true});
    const profile=await findProfile(ctx.from.id);
    if(profile){
      await updatePrivacyConsent(ctx.from.id,version);
      await ctx.answerCbQuery('تأیید شما ثبت شد.');
      const settings=await getBotSettings();return ctx.reply('تأیید اطلاعیه حریم خصوصی ثبت شد. می‌توانید از ربات استفاده کنید.',userMenuKeyboard(settings));
    }
    const accepted=await acceptPrivacyConsentSession({telegramUserId:ctx.from.id,expectedLastUpdateId:expectedCursor,updateId:ctx.update.update_id,version,acceptedAt:new Date()});
    const step=accepted.step;
    await ctx.answerCbQuery('تأیید شما ثبت شد.');
    if(step==='awaiting_phone')return ctx.reply(promptFor(step),phoneShareKeyboard());
    if(step==='awaiting_instagram')return ctx.reply(promptFor(step),Markup.removeKeyboard());
    return ctx.reply(promptFor(step),cancelKeyboard(accepted.lastUpdateId));
  });
  bot.action(/^registration:cancel:(-1|[0-9]{1,16})$/,async(ctx,next)=>{
    if(await isAdminAccount(ctx))return next();
    const expectedCursor=Number(ctx.match[1]);
    const current=await getSession(ctx.from.id);
    if(!registrationSessionCursorMatches(current,expectedCursor))return ctx.answerCbQuery('این دکمه مربوط به مرحله قبلی ثبت‌نام است.',{show_alert:true});
    if(current){const removed=await clearSession(ctx.from.id,expectedCursor);if(!removed)return ctx.answerCbQuery('مرحله ثبت‌نام تغییر کرده است.',{show_alert:true});}
    await ctx.answerCbQuery('ثبت‌نام متوقف شد.');
    const settings=await getBotSettings();await ctx.reply('هر زمان خواستید می‌توانید ثبت‌نام را شروع کنید.',registrationKeyboard(settings));
  });
  bot.command('cancel',async(ctx,next)=>{
    if(await isAdminAccount(ctx))return next();
    const session=await getSession(ctx.from.id);
    if(!isRegistrationSessionCancellable(session))return next();
    if(isOlderRegistrationReplay(ctx,session))return ctx.reply('درخواست لغو قدیمی است؛ مرحله فعلی ثبت‌نام را دوباره باز کنید.');
    const removed=await clearSessionIfNewer(ctx.from.id,ctx.update.update_id);
    if(!removed)return ctx.reply('درخواست لغو قدیمی است یا ثبت‌نام فعالی وجود ندارد.');
    const settings=await getBotSettings();await ctx.reply('فرآیند ثبت‌نام لغو شد. برای شروع مجدد، دکمه «'+settings.registrationButtonLabel+'» را بزنید.',registrationStartKeyboard(settings));
  });
  bot.on('contact',async(ctx,next)=>{
    if(await isAdminAccount(ctx))return next();
    const s=await getSession(ctx.from.id);
    if(!s||s.step!=='awaiting_phone')return next();
    if(s.payload?.privacyConsentVersion!==config.PRIVACY_NOTICE_VERSION)return ctx.reply('ابتدا اطلاعیه حریم خصوصی را مطالعه و تأیید کنید.',privacyNoticeKeyboard(config.PRIVACY_NOTICE_URL,s?.lastUpdateId??-1,config.PRIVACY_NOTICE_VERSION));
    if(isOlderRegistrationReplay(ctx,s))return ctx.reply('این پیام قبلاً پردازش شده است. لطفاً مرحله فعلی ثبت‌نام را ادامه دهید.',Markup.removeKeyboard());
    if(s.lastUpdateId===Number(ctx.update.update_id))return ctx.reply('شماره موبایل ثبت شد. حالا آیدی اینستاگرام را بدون @ ارسال کنید.',Markup.removeKeyboard());
    const contact=ctx.message.contact;
    if(!contact.user_id||String(contact.user_id)!==String(ctx.from.id)){
      return ctx.reply('این شماره به‌عنوان مخاطب حساب تلگرام شما تأیید نشد. لطفاً فقط دکمه اشتراک‌گذاری شماره خودتان را بزنید.',phoneShareKeyboard());
    }
    try{
      const phone=normalizePhone(contact.phone_number);
      const data={...(s.payload||{}),phone};
      await advanceSession(ctx.from.id,s.step,'awaiting_instagram',data,s.lastUpdateId,ctx.update.update_id);
      await ctx.reply('شماره موبایل دریافت و مالکیت آن با حساب تلگرام شما تطبیق داده شد. حالا آیدی اینستاگرام را بدون @ ارسال کنید.',Markup.removeKeyboard());
    }catch(error){
      return ctx.reply(error.message||'شماره موبایل معتبر نیست. دوباره اشتراک‌گذاری کنید.',phoneShareKeyboard());
    }
  });
  bot.on('text',async(ctx,next)=>{
    if(await isAdminAccount(ctx))return next();
    const s=await getSession(ctx.from.id);
    const value=ctx.message.text.trim();
    if(!s&&value==='ثبت‌نام')return ctx.reply('پیش از ادامه، لطفاً اطلاعیه حریم خصوصی را مطالعه و تأیید کنید.',privacyNoticeKeyboard(config.PRIVACY_NOTICE_URL,s?.lastUpdateId??-1,config.PRIVACY_NOTICE_VERSION));
    if(!s)return next();
    if(s.payload?.privacyConsentVersion!==config.PRIVACY_NOTICE_VERSION)return ctx.reply('ابتدا اطلاعیه حریم خصوصی را مطالعه و تأیید کنید.',privacyNoticeKeyboard(config.PRIVACY_NOTICE_URL,s?.lastUpdateId??-1,config.PRIVACY_NOTICE_VERSION));
    if(isOlderRegistrationReplay(ctx,s))return ctx.reply('این پیام قبلاً پردازش شده است. لطفاً مرحله فعلی ثبت‌نام را ادامه دهید.',Markup.removeKeyboard());
    if(s.lastUpdateId===Number(ctx.update.update_id)){
      if(s.step==='awaiting_phone')return ctx.reply('برای تأیید مالکیت، شماره موبایل خودتان را با دکمه زیر به اشتراک بگذارید.',phoneShareKeyboard());
      if(s.step==='awaiting_instagram')return ctx.reply('حالا آیدی اینستاگرام را بدون @ ارسال کنید.',Markup.removeKeyboard());
      return ctx.reply(promptFor(s.step),cancelKeyboard(s.lastUpdateId));
    }
    const data=s.payload||{};
    if(s.step==='awaiting_phone'&&value==='❌ انصراف از ثبت‌نام'){
      const removed=await clearSessionIfNewer(ctx.from.id,ctx.update.update_id);
      if(!removed)return ctx.reply('این درخواست قدیمی است؛ مرحله فعلی ثبت‌نام تغییر کرده است.');
      const settings=await getBotSettings();return ctx.reply('ثبت‌نام لغو شد. برای شروع مجدد، دکمه «'+settings.registrationButtonLabel+'» را بزنید.',registrationStartKeyboard(settings));
    }
    try{
      if(s.step==='awaiting_name'){
        normalizeFullName(value);data.fullName=value;
        await advanceSession(ctx.from.id,s.step,'awaiting_phone',data,s.lastUpdateId,ctx.update.update_id);
        return ctx.reply('برای تأیید مالکیت، شماره موبایل خودتان را با دکمه زیر به اشتراک بگذارید. واردکردن دستی شماره پذیرفته نیست.',phoneShareKeyboard());
      }
      if(s.step==='awaiting_phone'){
        return ctx.reply('شماره را تایپ نکنید؛ لطفاً دکمه «اشتراک‌گذاری شماره موبایل» را بزنید یا «انصراف از ثبت‌نام» را انتخاب کنید.',phoneShareKeyboard());
      }
      if(s.step==='awaiting_instagram'){
        data.instagramHandle=value;
        await completeRegistration(ctx,data,s.lastUpdateId);
        const settings=await getBotSettings();return ctx.reply('ثبت‌نام شما با موفقیت تکمیل شد. شماره موبایل تأییدشده و اطلاعات حساب ذخیره شدند.',userMenuKeyboard(settings));
      }
    }catch(error){return ctx.reply(error.message||'خطا در ثبت اطلاعات. دوباره تلاش کنید.');}
    return next();
  });
}
