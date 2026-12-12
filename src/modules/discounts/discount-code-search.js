const persianDigits='۰۱۲۳۴۵۶۷۸۹';
const arabicDigits='٠١٢٣٤٥٦٧٨٩';

export function normalizeDiscountSearchDigits(value){
  return String(value??'').replace(/[۰-۹٠-٩]/g,d=>{
    const index=persianDigits.indexOf(d);
    return String(index>=0?index:arabicDigits.indexOf(d));
  });
}

function escapeLike(value){
  return String(value).replace(/!/g,'!!').replace(/%/g,'!%').replace(/_/g,'!_');
}

export function buildDiscountCodeSearch(query){
  const normalized=normalizeDiscountSearchDigits(query).trim().slice(0,100);
  if(!normalized)throw new TypeError('عبارت جست‌وجو خالی است.');
  const username=normalized.replace(/^@/,'');
  const compactPhone=normalized.replace(/[^\d+]/g,'');
  const digits=compactPhone.replace(/\D/g,'');
  const phoneCandidates=new Set();
  if(digits.length>=7){
    phoneCandidates.add(compactPhone);
    if(digits.startsWith('0098')&&digits.length>=13)phoneCandidates.add('+98'+digits.slice(4));
    else if(digits.startsWith('98')&&digits.length>=11)phoneCandidates.add('+'+digits);
    else if(digits.startsWith('09'))phoneCandidates.add('+98'+digits.slice(1));
    else if(digits.startsWith('989'))phoneCandidates.add('+'+digits);
    else if(compactPhone.startsWith('+989'))phoneCandidates.add('+'+digits);
  }
  const phoneLikes=[...phoneCandidates].map(value=>'%'+escapeLike(value)+'%');
  const predicates=[
    'd.code LIKE ? ESCAPE \'!\'',
    'p.telegram_username LIKE ? ESCAPE \'!\'',
    'p.full_name LIKE ? ESCAPE \'!\'',
    ...phoneLikes.map(()=>'p.phone LIKE ? ESCAPE \'!\'')
  ];
  const params=[
    '%'+escapeLike(normalized.toUpperCase())+'%',
    '%'+escapeLike(username||normalized)+'%',
    '%'+escapeLike(normalized)+'%',
    ...phoneLikes
  ];
  if(/^\d{5,20}$/.test(digits)){
    predicates.push('CAST(p.telegram_user_id AS CHAR)=?');
    params.push(digits);
  }
  return {query:normalized,where:'WHERE ('+predicates.join(' OR ')+')',params};
}

export function paginateDiscountCodeResults(page,total,limit=5){
  const safeLimit=Number.isSafeInteger(limit)&&limit>0?limit:5;
  const totalCount=Number.isFinite(Number(total))?Math.max(0,Math.trunc(Number(total))):0;
  const pages=Math.max(1,Math.ceil(totalCount/safeLimit));
  const requested=Number(page);
  const safePage=Number.isSafeInteger(requested)&&requested>=0?requested:0;
  const current=Math.min(safePage,pages-1);
  return {page:current,pages,offset:current*safeLimit,total:totalCount,limit:safeLimit};
}

export const discountCodeAdminStatusLabel=Object.freeze({
  issued:'صادرشده و استفاده‌نشده',
  reserved:'رزروشده؛ در انتظار تأیید مشتری',
  redeemed:'مصرف‌شده',
  expired:'منقضی‌شده'
});

export const discountRedemptionAdminStatusLabel=Object.freeze({
  pending_confirmation:'در انتظار تأیید مشتری',
  confirmed:'تأییدشده و مصرف قطعی',
  rejected:'ردشده توسط مشتری',
  expired:'منقضی‌شده'
});

export function discountCodeAdminStatus(row){
  if(row?.status==='issued'&&Number(row?.is_expired)===1)return 'expired';
  if(row?.status==='reserved'&&Number(row?.is_reserved_expired)===1)return 'expired';
  return String(row?.status??'unknown');
}

export const discountCodeSearchStatusPredicate=Object.freeze({
  all:'1=1',
  unused:"d.status='issued' AND d.expires_at>UTC_TIMESTAMP()",
  redeemed:"d.status='redeemed'",
  expired:"d.status='expired' OR (d.status='issued' AND d.expires_at<=UTC_TIMESTAMP()) OR (d.status='reserved' AND d.reserved_until<=UTC_TIMESTAMP())",
  pending:"d.status='reserved' AND d.reserved_until>UTC_TIMESTAMP()"
});
export const discountCodeSearchStatusLabel=Object.freeze({
  all:'همه وضعیت‌ها',
  unused:'استفاده‌نشده',
  redeemed:'مصرف‌شده',
  expired:'منقضی',
  pending:'در انتظار تأیید مشتری'
});
