export function discountRuleDescription(rule){
  if(!rule||typeof rule!=='object')return 'قانون تخفیف نامشخص';
  const label=String(rule.label||'گروه بدون نام');
  if(rule.mode==='percent'){
    const value=Number(rule.percentBasisPoints);
    return label+' — '+(Number.isFinite(value)?(value/100).toLocaleString('fa-IR'):'—')+'٪ تخفیف';
  }
  if(rule.mode==='fixed'){
    const value=Number(rule.fixedAmount);
    return label+' — '+(Number.isFinite(value)?value.toLocaleString('fa-IR'):'—')+' تومان تخفیف';
  }
  return label+' — قانون نامشخص';
}

export function discountCodeStatusLabel(status){
  return ({issued:'قابل استفاده',reserved:'رزروشده؛ در انتظار تأیید خرید',redeemed:'استفاده‌شده',expired:'منقضی‌شده'})[status]||'وضعیت نامشخص';
}

export function discountRedemptionStatusLabel(status){
  return ({pending_confirmation:'در انتظار تأیید شما',confirmed:'خرید تأیید و کد مصرف شد',rejected:'اطلاعات خرید رد شده',expired:'مهلت استعلام پایان یافته'})[status]||'وضعیت نامشخص';
}
