import {Markup} from 'telegraf';
export const registrationKeyboard=(settings={})=>Markup.inlineKeyboard([[Markup.button.callback(settings.registrationButtonLabel||'ثبت‌نام','registration:start')]]);
export const privacyNoticeKeyboard=(url,expectedCursor=null,noticeVersion='')=>{const cursor=expectedCursor===null||expectedCursor===undefined?-1:(Number.isSafeInteger(Number(expectedCursor))?Number(expectedCursor):-1);const version=String(noticeVersion||'');if(!/^[A-Za-z0-9._-]{1,40}$/.test(version))throw new Error('Privacy notice version is invalid.');return Markup.inlineKeyboard([...(url?[[Markup.button.url('مطالعه اطلاعیه حریم خصوصی',url)]]:[]),[Markup.button.callback('خواندم و می‌پذیرم','pa:'+cursor+':'+version)],[Markup.button.callback('انصراف از ثبت‌نام','registration:cancel:'+cursor)]]);};
export const registrationStartKeyboard=(settings={})=>Markup.keyboard([[settings.registrationButtonLabel||'ثبت‌نام']]).resize().oneTime();
export const userMenuKeyboard=(settings={})=>Markup.inlineKeyboard([
 [Markup.button.callback(settings.campaignsButtonLabel||'🎁 کمپین‌ها','user:campaigns'),Markup.button.callback('🎟 کدهای من','user:codes')],
 [Markup.button.callback('📚 سوابق شرکت من','user:history'),Markup.button.callback('🧾 سفارش‌ها','user:orders')],
 [Markup.button.callback('👤 حساب کاربری','user:account'),Markup.button.callback('💬 پشتیبانی','user:support')]
]);
export const cancelKeyboard=lastUpdateId=>Markup.inlineKeyboard([[Markup.button.callback('انصراف از ثبت‌نام','registration:cancel:'+String(lastUpdateId===null||lastUpdateId===undefined?-1:(Number.isSafeInteger(Number(lastUpdateId))?Number(lastUpdateId):-1)))]]);
export const phoneShareKeyboard=()=>Markup.keyboard([
 [Markup.button.contactRequest('📱 اشتراک‌گذاری شماره موبایل')],
 ['❌ انصراف از ثبت‌نام']
]).resize().oneTime();
