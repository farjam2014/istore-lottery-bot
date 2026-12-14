import {Markup} from 'telegraf';
export const registrationKeyboard=()=>Markup.inlineKeyboard([[Markup.button.callback('ثبت‌نام','registration:start')]]);
export const registrationStartKeyboard=()=>Markup.keyboard([['ثبت‌نام']]).resize().oneTime();
export const userMenuKeyboard=(campaignsButtonText='🎁 کمپین‌ها',customButtons=[],buttonTexts={},menuOptions={})=>{
  const afterLottery=customButtons.filter(button=>(button.placement||'after_lottery')==='after_lottery');
  const bottom=customButtons.filter(button=>button.placement==='bottom');
  const enabled=menuOptions.enabled||{};
  const layout=menuOptions.layout||{};
  const items=[
    {slot:'campaigns',text:campaignsButtonText,callback:'user:campaigns'},
    ...afterLottery.map(button=>({slot:null,text:button.title,callback:'user:custom:'+button.id,layout:'full'})),
    {slot:'store',text:buttonTexts.store||'🛍 فروشگاه',callback:'user:store',layout:'full'},
    {slot:'codes',text:buttonTexts.codes||'🎟 کدهای من',callback:'user:codes'},
    {slot:'orders',text:buttonTexts.orders||'🧾 سفارش‌ها',callback:'user:orders'},
    {slot:'history',text:buttonTexts.history||'📚 سوابق شرکت من',callback:'user:history'},
    {slot:'account',text:buttonTexts.account||'👤 حساب کاربری',callback:'user:account'},
    {slot:'discounts',text:buttonTexts.discounts||'🎫 تخفیف‌های من',callback:'user:discount-codes'},
    {slot:'support',text:buttonTexts.support||'💬 پشتیبانی',callback:'user:support'},
    ...bottom.map(button=>({slot:null,text:button.title,callback:'user:custom:'+button.id,layout:'full'}))
  ];
  const rows=[];
  let paired=[];
  const flushPair=()=>{if(paired.length){rows.push(paired);paired=[];}};
  for(const item of items){
    if(item.slot&&enabled[item.slot]===false)continue;
    if(item.slot==='store'&&enabled.store!==true)continue;
    const mode=item.layout||layout[item.slot]||((item.slot==='campaigns'||item.slot==='discounts'||item.slot==='support')?'full':'paired');
    const button=Markup.button.callback(item.text,item.callback);
    if(mode==='full'){flushPair();rows.push([button]);continue;}
    paired.push(button);
    if(paired.length===2)flushPair();
  }
  flushPair();
  return Markup.inlineKeyboard(rows);
};
export const cancelKeyboard=lastUpdateId=>Markup.inlineKeyboard([[Markup.button.callback('انصراف از ثبت‌نام','registration:cancel:'+String(lastUpdateId===null||lastUpdateId===undefined?-1:(Number.isSafeInteger(Number(lastUpdateId))?Number(lastUpdateId):-1)))]]);
export const phoneShareKeyboard=()=>Markup.keyboard([
 [Markup.button.contactRequest('📱 اشتراک‌گذاری شماره موبایل')],
 ['❌ انصراف از ثبت‌نام']
]).resize().oneTime();
