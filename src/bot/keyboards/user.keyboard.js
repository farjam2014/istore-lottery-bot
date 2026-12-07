import {Markup} from 'telegraf';
export const registrationKeyboard=()=>Markup.inlineKeyboard([[Markup.button.callback('ثبت‌نام','registration:start')]]);
export const registrationStartKeyboard=()=>Markup.keyboard([['ثبت‌نام']]).resize().oneTime();
export const userMenuKeyboard=(campaignsButtonText='🎁 کمپین‌ها',customButtons=[])=>{
  const afterLottery=customButtons.filter(button=>(button.placement||'after_lottery')==='after_lottery');
  const bottom=customButtons.filter(button=>button.placement==='bottom');
  const rows=[
    [Markup.button.callback(campaignsButtonText,'user:campaigns')],
    ...afterLottery.map(button=>[Markup.button.callback(button.title,'user:custom:'+button.id)]),
    [Markup.button.callback('🎟 کدهای من','user:codes'),Markup.button.callback('🧾 سفارش‌ها','user:orders')],
    [Markup.button.callback('📚 سوابق شرکت من','user:history'),Markup.button.callback('👤 حساب کاربری','user:account')],
    [Markup.button.callback('🎫 تخفیف‌های من','user:discount-codes'),Markup.button.callback('🔔 پیام‌های تبلیغاتی','user:marketing')],
    [Markup.button.callback('💬 پشتیبانی','user:support')],
    ...bottom.map(button=>[Markup.button.callback(button.title,'user:custom:'+button.id)])
  ];
  return Markup.inlineKeyboard(rows);
};
export const cancelKeyboard=lastUpdateId=>Markup.inlineKeyboard([[Markup.button.callback('انصراف از ثبت‌نام','registration:cancel:'+String(lastUpdateId===null||lastUpdateId===undefined?-1:(Number.isSafeInteger(Number(lastUpdateId))?Number(lastUpdateId):-1)))]]);
export const phoneShareKeyboard=()=>Markup.keyboard([
 [Markup.button.contactRequest('📱 اشتراک‌گذاری شماره موبایل')],
 ['❌ انصراف از ثبت‌نام']
]).resize().oneTime();
