import {randomBytes} from 'node:crypto';
import {pool} from '../../database/pool.js';
import {enqueueTelegramNotification} from '../notifications/outbox.service.js';
import {getCorrelationId} from '../../shared/request-context.js';
import {formatTehranDateTime,parseUtcDateTime} from '../../shared/datetime.js';

export const DISCOUNT_GROUPS=Object.freeze({
  phone:'گوشی موبایل',
  accessories:'لوازم جانبی'
});

const parseJson=value=>typeof value==='string'?JSON.parse(value):value;
const money=value=>Number(value||0).toLocaleString('fa-IR');
const sqlDate=value=>{
  const date=parseUtcDateTime(value);
  if(!Number.isFinite(date.getTime()))throw new Error('تاریخ انقضای تخفیف معتبر نیست.');
  const pad=n=>String(n).padStart(2,'0');
  return date.getUTCFullYear()+'-'+pad(date.getUTCMonth()+1)+'-'+pad(date.getUTCDate())+' '+pad(date.getUTCHours())+':'+pad(date.getUTCMinutes())+':'+pad(date.getUTCSeconds());
};

export function validateDiscountRules(rules){
  if(!rules||typeof rules!=='object'||Array.isArray(rules))throw new TypeError('قوانین تخفیف معتبر نیست.');
  const entries=Object.entries(rules);
  if(entries.length!==1)throw new Error('برای هر کد فقط یک گروه کالایی انتخاب کنید: گوشی یا لوازم جانبی.');
  const [key,rule]=entries[0];
  if(!Object.hasOwn(DISCOUNT_GROUPS,key)||!rule||typeof rule!=='object')throw new Error('گروه کالایی تخفیف معتبر نیست.');
  const mode=String(rule.mode||'');
  if(!['percent','fixed'].includes(mode))throw new Error('روش تخفیف باید درصدی یا مبلغ ثابت باشد.');
  const percentBasisPoints=Number(rule.percentBasisPoints||0);
  const fixedAmount=Number(rule.fixedAmount||0);
  if(mode==='percent'&&(!Number.isSafeInteger(percentBasisPoints)||percentBasisPoints<1||percentBasisPoints>10000))throw new Error('درصد تخفیف باید بیشتر از صفر و حداکثر ۱۰۰ درصد باشد.');
  if(mode==='fixed'&&(!Number.isSafeInteger(fixedAmount)||fixedAmount<1))throw new Error('مبلغ ثابت تخفیف باید عدد صحیح و مثبت باشد.');
  return {
    [key]:{
      label:DISCOUNT_GROUPS[key],
      mode,
      percentBasisPoints:mode==='fixed'?0:percentBasisPoints,
      fixedAmount:mode==='percent'?0:fixedAmount
    }
  };
}

export function calculateDiscount({purchaseAmountToman,rule}={}){
  const amount=Number(purchaseAmountToman);
  if(!Number.isSafeInteger(amount)||amount<1)throw new RangeError('مبلغ خرید باید عدد صحیح و بیشتر از صفر باشد.');
  if(!rule||!['percent','fixed'].includes(rule.mode))throw new TypeError('قانون تخفیف معتبر نیست.');
  const percentBasisPoints=Number(rule.percentBasisPoints||0);
  const fixedAmount=Number(rule.fixedAmount||0);
  if(rule.mode==='percent'&&(!Number.isSafeInteger(percentBasisPoints)||percentBasisPoints<1||percentBasisPoints>10000))throw new TypeError('درصد تخفیف معتبر نیست.');
  if(rule.mode==='fixed'&&(!Number.isSafeInteger(fixedAmount)||fixedAmount<1))throw new TypeError('مبلغ ثابت تخفیف معتبر نیست.');
  const discountAmount=rule.mode==='percent'
    ?Number((BigInt(amount)*BigInt(percentBasisPoints))/10000n)
    :fixedAmount;
  const boundedDiscount=Math.min(amount,discountAmount);
  return {
    purchaseAmountToman:amount,
    percentBasisPoints:rule.mode==='percent'?percentBasisPoints:0,
    fixedDiscountToman:rule.mode==='fixed'?fixedAmount:0,
    discountAmountToman:boundedDiscount,
    finalAmountToman:amount-boundedDiscount
  };
}

export async function previewEligibleDiscountRecipients(campaignId){
  const [[row]]=await pool.execute(
    "SELECT COUNT(*) AS total FROM campaign_entries e JOIN participants p ON p.id=e.participant_id AND p.status='active' JOIN participant_marketing_preferences mp ON mp.participant_id=p.id AND mp.marketing_opt_in=1 JOIN campaigns c ON c.id=e.campaign_id AND c.status IN ('drawn','archived') JOIN campaign_draws d ON d.campaign_id=c.id AND d.status='completed' WHERE e.campaign_id=? AND e.status='eligible' AND NOT EXISTS (SELECT 1 FROM draw_winners w WHERE w.campaign_id=e.campaign_id AND w.participant_id=e.participant_id)",
    [campaignId]
  );
  return Number(row?.total||0);
}

export async function createCampaignDiscountOffer({campaignId,createdBy,rules,expiresAt}={}){
  const normalizedRules=validateDiscountRules(rules);
  const expiry=sqlDate(expiresAt);
  const expiryDate=new Date(expiry.replace(' ','T')+'Z');
  if(expiryDate.getTime()<=Date.now())throw new Error('تاریخ انقضای تخفیف باید در آینده باشد.');
  if(!/^\d{5,20}$/.test(String(createdBy??'')))throw new TypeError('شناسه مدیر معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[campaign]]=await c.execute("SELECT id,status FROM campaigns WHERE id=? FOR UPDATE",[campaignId]);
    if(!campaign||!['drawn','archived'].includes(campaign.status))throw new Error('برای ایجاد تخفیف، قرعه‌کشی کمپین باید تکمیل شده باشد.');
    const [[draw]]=await c.execute("SELECT id FROM campaign_draws WHERE campaign_id=? AND status='completed' ORDER BY id DESC LIMIT 1 FOR UPDATE",[campaignId]);
    if(!draw)throw new Error('نتیجه نهایی قرعه‌کشی این کمپین پیدا نشد.');
    const [[existing]]=await c.execute('SELECT id FROM campaign_discount_offers WHERE campaign_id=? LIMIT 1 FOR UPDATE',[campaignId]);
    if(existing)throw new Error('برای این کمپین قبلاً طرح تخفیف ایجاد شده است.');
    const [offerInsert]=await c.execute(
      "INSERT INTO campaign_discount_offers(campaign_id,status,target_scope,rules_json,expires_at,created_by) VALUES(?,'issuing','non_winners',?,?,?)",
      [campaignId,JSON.stringify(normalizedRules),expiry,String(createdBy)]
    );
    const offerId=Number(offerInsert.insertId);
    await c.execute(
      "INSERT INTO campaign_discount_offer_recipients(offer_id,participant_id,chat_id,status) SELECT ?,p.id,p.telegram_user_id,'pending' FROM campaign_entries e JOIN participants p ON p.id=e.participant_id AND p.status='active' JOIN participant_marketing_preferences mp ON mp.participant_id=p.id AND mp.marketing_opt_in=1 WHERE e.campaign_id=? AND e.status='eligible' AND NOT EXISTS (SELECT 1 FROM draw_winners w WHERE w.campaign_id=e.campaign_id AND w.participant_id=e.participant_id)",
      [offerId,campaignId]
    );
    const [[counts]]=await c.execute('SELECT COUNT(*) AS total FROM campaign_discount_offer_recipients WHERE offer_id=?',[offerId]);
    if(Number(counts.total)===0)throw new Error('شرکت‌کننده غیر برنده‌ای که دریافت پیام تبلیغاتی را فعال کرده باشد پیدا نشد؛ هیچ کدی صادر نشد.');
    await c.execute(
      "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.offer_created','campaign_discount_offer',?,?)",
      [String(createdBy),getCorrelationId(),offerId,JSON.stringify({campaignId:Number(campaignId),targetScope:'non_winners',recipientCount:Number(counts.total),rules:normalizedRules,expiresAt:expiry})]
    );
    await c.commit();
    return {offerId,campaignId:Number(campaignId),recipientCount:Number(counts.total),status:'issuing',expiresAt:expiry,rules:normalizedRules};
  }catch(error){await c.rollback();if(error.code==='ER_DUP_ENTRY')throw new Error('برای این کمپین قبلاً طرح تخفیف ایجاد شده است.');throw error;}
  finally{c.release();}
}

function offerNotification({code,rules,expiresAt,campaignTitle}){
  const [key,rule]=Object.entries(rules)[0]||[];
  const method=rule?.mode==='percent'
    ?'درصدی ('+(Number(rule.percentBasisPoints)/100)+'٪)'
    :'مبلغ ثابت ('+money(rule?.fixedAmount)+' تومان)';
  return '🎁 پیشنهاد ویژه UStore\n\nکمپین: '+campaignTitle+
    '\nبرای همراهی شما در کمپین، یک کد تخفیف اختصاصی در نظر گرفته‌ایم.'+
    '\n\nکد شما: '+code+
    '\n\nگروه کالایی: '+(DISCOUNT_GROUPS[key]||rule?.label)+
    '\nروش تخفیف: '+method+
    '\nاعتبار تا: '+formatTehranDateTime(expiresAt)+
    '\n\nاین کد فقط یک‌بار و فقط برای گروه کالایی مشخص‌شده قابل استفاده است. هنگام خرید، کد را به فروشنده اعلام کنید.';
}

export async function processDiscountOfferIssuance({limit=25}={}){
  const bounded=Math.max(1,Math.min(100,Number(limit)||25));
  const c=await pool.getConnection();
  let issued=0,skipped=0,processed=0;
  try{
    await c.beginTransaction();
    const [rows]=await c.execute(
      "SELECT r.id,r.offer_id,r.participant_id,r.chat_id,o.campaign_id,o.rules_json,o.expires_at,c.title campaign_title,(o.expires_at<=UTC_TIMESTAMP()) AS offer_expired,p.status participant_status,COALESCE(mp.marketing_opt_in,0) marketing_opt_in FROM campaign_discount_offer_recipients r JOIN campaign_discount_offers o ON o.id=r.offer_id JOIN campaigns c ON c.id=o.campaign_id JOIN participants p ON p.id=r.participant_id LEFT JOIN participant_marketing_preferences mp ON mp.participant_id=p.id WHERE r.status='pending' AND o.status='issuing' ORDER BY r.id LIMIT ? FOR UPDATE SKIP LOCKED",
      [bounded]
    );
    for(const row of rows){
      processed++;
      if(Number(row.offer_expired)===1||row.participant_status!=='active'||Number(row.marketing_opt_in)!==1){
        const errorCode=Number(row.offer_expired)===1?'offer_expired':row.participant_status!=='active'?'participant_inactive':'marketing_opted_out';
        await c.execute("UPDATE campaign_discount_offer_recipients SET status='failed',error_code=? WHERE id=? AND status='pending'",[errorCode,row.id]);
        skipped++;
        continue;
      }
      const rules=parseJson(row.rules_json);
      const code='UST-'+randomBytes(8).toString('hex').toUpperCase();
      const [insert]=await c.execute(
        "INSERT INTO campaign_discount_codes(offer_id,campaign_id,participant_id,code,rules_snapshot,status,expires_at) VALUES(?,?,?,?,?,'issued',?)",
        [row.offer_id,row.campaign_id,row.participant_id,code,JSON.stringify(rules),row.expires_at]
      );
      await c.execute("UPDATE campaign_discount_offer_recipients SET status='issued',discount_code_id=?,issued_at=UTC_TIMESTAMP(),error_code=NULL WHERE id=? AND status='pending'",[insert.insertId,row.id]);
      await enqueueTelegramNotification({
        chatId:row.chat_id,
        text:offerNotification({code,rules,expiresAt:row.expires_at,campaignTitle:row.campaign_title}),
        options:{},
        marketingParticipantId:row.participant_id,
        executor:c
      });
      await c.execute(
        "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.code_issued','campaign_discount_code',?,?)",
        ['0',getCorrelationId(),insert.insertId,JSON.stringify({offerId:Number(row.offer_id),campaignId:Number(row.campaign_id),participantId:Number(row.participant_id)})]
      );
      issued++;
    }
    await c.execute(
      "UPDATE campaign_discount_offers o SET status='issued',issued_at=UTC_TIMESTAMP() WHERE o.status='issuing' AND NOT EXISTS (SELECT 1 FROM campaign_discount_offer_recipients r WHERE r.offer_id=o.id AND r.status='pending')"
    );
    await c.commit();
    return {processed,issued,skipped};
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}

export async function listDiscountCampaigns(){
  const [rows]=await pool.execute(
    "SELECT c.id,c.title,c.status,o.id offer_id,o.status offer_status,o.expires_at,(SELECT COUNT(*) FROM campaign_discount_offer_recipients r WHERE r.offer_id=o.id) recipient_count,(SELECT COUNT(*) FROM campaign_discount_codes d WHERE d.offer_id=o.id) issued_count FROM campaigns c LEFT JOIN campaign_discount_offers o ON o.campaign_id=c.id WHERE c.status IN ('drawn','archived') AND EXISTS (SELECT 1 FROM campaign_draws d WHERE d.campaign_id=c.id AND d.status='completed') ORDER BY c.id DESC LIMIT 30"
  );
  return rows;
}

export async function getDiscountCodeForRedemption(code){
  const normalized=String(code??'').trim().toUpperCase();
  if(!/^UST-[A-F0-9]{16}$/.test(normalized))throw new Error('ساختار کد تخفیف معتبر نیست.');
  const [[row]]=await pool.execute(
    "SELECT d.id,d.code,d.status,d.expires_at,(d.expires_at<=UTC_TIMESTAMP()) AS is_expired,d.rules_snapshot,p.telegram_user_id,p.full_name,c.title campaign_title FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id WHERE d.code=? LIMIT 1",
    [normalized]
  );
  if(!row)throw new Error('کد تخفیف پیدا نشد.');
  if(row.status!=='issued')throw new Error(row.status==='reserved'?'این کد در انتظار تأیید یک خرید دیگر است.':row.status==='redeemed'?'این کد قبلاً مصرف شده است.':'این کد دیگر قابل استفاده نیست.');
  if(Number(row.is_expired)===1)throw new Error('اعتبار این کد تخفیف به پایان رسیده است.');
  return {...row,rules:parseJson(row.rules_snapshot)};
}

export async function createDiscountRedemption({codeId,adminTelegramId,productGroup,customerType,purchaseAmountToman}={}){
  const amount=Number(purchaseAmountToman);
  if(!Number.isSafeInteger(amount)||amount<1||amount>9000000000000000)throw new RangeError('مبلغ خرید باید به تومان و به‌صورت عدد صحیح معتبر وارد شود.');
  if(!/^\d{5,20}$/.test(String(adminTelegramId??'')))throw new TypeError('شناسه مدیر معتبر نیست.');
  if(!['new','existing'].includes(customerType))throw new TypeError('نوع مشتری معتبر نیست.');
  if(!Object.hasOwn(DISCOUNT_GROUPS,productGroup))throw new TypeError('گروه کالایی معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[code]]=await c.execute(
      'SELECT d.id,d.code,d.status,d.expires_at,(d.expires_at<=UTC_TIMESTAMP()) AS is_expired,d.rules_snapshot,d.participant_id,p.telegram_user_id FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id WHERE d.id=? FOR UPDATE',
      [codeId]
    );
    if(!code||code.status!=='issued')throw new Error('کد تخفیف دیگر قابل استفاده نیست یا قبلاً رزرو شده است.');
    if(Number(code.is_expired)===1)throw new Error('اعتبار این کد تخفیف به پایان رسیده است.');
    const rules=parseJson(code.rules_snapshot),rule=rules[productGroup];
    if(!rule)throw new Error('این کد فقط برای '+Object.values(rules).map(x=>x.label).join('، ')+' معتبر است.');
    const calculation=calculateDiscount({purchaseAmountToman:amount,rule});
    const [insert]=await c.execute(
      "INSERT INTO campaign_discount_redemptions(discount_code_id,admin_telegram_id,customer_type,product_group,purchase_amount_toman,percent_basis_points,fixed_discount_toman,discount_amount_toman,final_amount_toman,status,confirmation_expires_at) VALUES(?,?,?,?,?,?,?,?,?,'pending_confirmation',LEAST(DATE_ADD(UTC_TIMESTAMP(),INTERVAL 10 MINUTE),(SELECT expires_at FROM campaign_discount_codes WHERE id=?)))",
      [code.id,String(adminTelegramId),customerType,productGroup,amount,calculation.percentBasisPoints,calculation.fixedDiscountToman,calculation.discountAmountToman,calculation.finalAmountToman,code.id]
    );
    const redemptionId=Number(insert.insertId);
    const [reserved]=await c.execute("UPDATE campaign_discount_codes SET status='reserved',reserved_until=LEAST(DATE_ADD(UTC_TIMESTAMP(),INTERVAL 10 MINUTE),expires_at) WHERE id=? AND status='issued' AND expires_at>UTC_TIMESTAMP()",[code.id]);
    if(Number(reserved.affectedRows)!==1)throw new Error('کد هم‌زمان توسط فرایند دیگری رزرو شده است.');
    const customerTypeLabel=customerType==='new'?'مشتری جدید':'مشتری قدیمی';
    const text='🧾 تأیید خرید با کد تخفیف UStore\n\nکد: '+code.code+
      '\nگروه کالا: '+DISCOUNT_GROUPS[productGroup]+
      '\nنوع مشتری ثبت‌شده: '+customerTypeLabel+
      '\nمبلغ خرید: '+money(amount)+' تومان'+
      '\nروش تخفیف: '+(rule.mode==='percent'?'درصدی ('+(calculation.percentBasisPoints/100)+'٪)':'مبلغ ثابت ('+money(calculation.fixedDiscountToman)+' تومان)')+
      '\nمبلغ تخفیف: '+money(calculation.discountAmountToman)+' تومان'+
      '\nمبلغ نهایی: '+money(calculation.finalAmountToman)+' تومان'+
      '\nمهلت تأیید حداکثر ۱۰ دقیقه و حداکثر تا پایان اعتبار کد است.'+
      '\n\nلطفاً اطلاعات خرید را بررسی و تأیید کنید. اگر اطلاعات نادرست است، آن را رد کنید تا فروشنده بررسی کند.';
    await enqueueTelegramNotification({
      chatId:code.telegram_user_id,
      text,
      options:{reply_markup:{inline_keyboard:[
        [{text:'✅ اطلاعات صحیح است',callback_data:'discount:confirm:'+redemptionId}],
        [{text:'❌ اطلاعات صحیح نیست',callback_data:'discount:reject:'+redemptionId}]
      ]}},
      executor:c
    });
    await c.execute(
      "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.redemption_started','campaign_discount_redemption',?,?)",
      [String(adminTelegramId),getCorrelationId(),redemptionId,JSON.stringify({discountCodeId:Number(code.id),productGroup,customerType,purchaseAmountToman:amount,discountAmountToman:calculation.discountAmountToman,finalAmountToman:calculation.finalAmountToman})]
    );
    await c.commit();
    return {redemptionId,code:code.code,customerTelegramId:String(code.telegram_user_id),...calculation,productGroup,customerType,status:'pending_confirmation'};
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}

export async function decideDiscountRedemption({redemptionId,telegramUserId,decision}={}){
  if(!['confirm','reject'].includes(decision))throw new TypeError('تصمیم مشتری معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[row]]=await c.execute(
      'SELECT r.id,r.status,r.discount_code_id,r.admin_telegram_id,r.customer_type,r.product_group,r.purchase_amount_toman,r.discount_amount_toman,r.final_amount_toman,r.confirmation_expires_at,(r.confirmation_expires_at<=UTC_TIMESTAMP()) AS confirmation_expired,d.code,d.campaign_id,d.participant_id,d.status code_status,d.expires_at,(d.expires_at<=UTC_TIMESTAMP()) AS code_expired,p.telegram_user_id,c.title campaign_title FROM campaign_discount_redemptions r JOIN campaign_discount_codes d ON d.id=r.discount_code_id JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id WHERE r.id=? FOR UPDATE',
      [redemptionId]
    );
    if(!row||String(row.telegram_user_id)!==String(telegramUserId))throw new Error('این تأییدیه متعلق به حساب شما نیست.');
    if(row.status!=='pending_confirmation')throw new Error(row.status==='confirmed'?'این خرید قبلاً تأیید شده است.':'این درخواست دیگر در انتظار تأیید نیست.');
    const notifyAdmin=async message=>enqueueTelegramNotification({chatId:row.admin_telegram_id,text:message,options:{},executor:c});
    if(Number(row.confirmation_expired)===1||Number(row.code_expired)===1){
      await c.execute("UPDATE campaign_discount_redemptions SET status='expired' WHERE id=? AND status='pending_confirmation'",[redemptionId]);
      const codeStatus=Number(row.code_expired)===1?'expired':'issued';
      await c.execute('UPDATE campaign_discount_codes SET status=?,reserved_until=NULL WHERE id=? AND status=\'reserved\'',[codeStatus,row.discount_code_id]);
      await notifyAdmin('⌛ مهلت تأیید خرید کد '+row.code+' برای کمپین «'+row.campaign_title+'» به پایان رسید. کد در صورت معتبر بودن دوباره قابل استفاده است.');
      await c.execute(
        'INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',
        ['0',getCorrelationId(),'discount.redemption_expired','campaign_discount_redemption',redemptionId,JSON.stringify({telegramUserId:String(telegramUserId)})]
      );
      await c.commit();
      return {status:'expired'};
    }
    if(row.code_status!=='reserved')throw new Error('وضعیت رزرو کد تخفیف معتبر نیست.');
    if(decision==='confirm'){
      await c.execute("UPDATE campaign_discount_redemptions SET status='confirmed',confirmed_at=UTC_TIMESTAMP() WHERE id=? AND status='pending_confirmation'",[redemptionId]);
      const [updated]=await c.execute("UPDATE campaign_discount_codes SET status='redeemed',redeemed_at=UTC_TIMESTAMP(),reserved_until=NULL WHERE id=? AND status='reserved'",[row.discount_code_id]);
      if(Number(updated.affectedRows)!==1)throw new Error('ثبت مصرف کد تخفیف ناموفق بود.');
      await notifyAdmin('✅ مشتری خرید را تأیید کرد.\nکمپین: '+row.campaign_title+'\nکد: '+row.code+'\nگروه: '+DISCOUNT_GROUPS[row.product_group]+'\nمبلغ خرید: '+money(row.purchase_amount_toman)+' تومان\nمبلغ تخفیف: '+money(row.discount_amount_toman)+' تومان\nمبلغ نهایی: '+money(row.final_amount_toman)+' تومان');
    }else{
      await c.execute("UPDATE campaign_discount_redemptions SET status='rejected' WHERE id=? AND status='pending_confirmation'",[redemptionId]);
      const codeStatus=Number(row.code_expired)===1?'expired':'issued';
      await c.execute('UPDATE campaign_discount_codes SET status=?,reserved_until=NULL WHERE id=? AND status=\'reserved\'',[codeStatus,row.discount_code_id]);
      await notifyAdmin('⚠️ مشتری اطلاعات خرید را رد کرد.\nکمپین: '+row.campaign_title+'\nکد: '+row.code+'\nگروه: '+DISCOUNT_GROUPS[row.product_group]+'\nمبلغ خرید اعلام‌شده: '+money(row.purchase_amount_toman)+' تومان\nکد تا پایان اعتبار آزاد شد؛ لطفاً با مشتری بررسی کنید.');
    }
    await c.execute(
      'INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',
      ['0',getCorrelationId(),'discount.redemption_'+decision,'campaign_discount_redemption',redemptionId,JSON.stringify({telegramUserId:String(telegramUserId),decision})]
    );
    await c.commit();
    return {status:decision==='confirm'?'confirmed':'rejected'};
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}

export async function expireDiscountRedemptions(){
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [expiredRows]=await c.execute(
      "SELECT r.id,r.admin_telegram_id,r.purchase_amount_toman,d.id discount_code_id,d.code,d.expires_at,(d.expires_at<=UTC_TIMESTAMP()) AS code_expired,c.title campaign_title FROM campaign_discount_redemptions r JOIN campaign_discount_codes d ON d.id=r.discount_code_id JOIN campaigns c ON c.id=d.campaign_id WHERE r.status='pending_confirmation' AND r.confirmation_expires_at<=UTC_TIMESTAMP() AND d.status='reserved' ORDER BY r.id LIMIT 500 FOR UPDATE SKIP LOCKED"
    );
    for(const row of expiredRows){
      const codeStatus=Number(row.code_expired)===1?'expired':'issued';
      await c.execute("UPDATE campaign_discount_redemptions SET status='expired' WHERE id=? AND status='pending_confirmation'",[row.id]);
      await c.execute("UPDATE campaign_discount_codes SET status=?,reserved_until=NULL WHERE id=? AND status='reserved'",[codeStatus,row.discount_code_id]);
      await enqueueTelegramNotification({
        chatId:row.admin_telegram_id,
        text:'⌛ مهلت تأیید خرید کد '+row.code+' برای کمپین «'+row.campaign_title+'» به پایان رسید. کد در صورت معتبر بودن دوباره قابل استفاده است.',
        options:{},
        executor:c
      });
    }
    const [codes]=await c.execute("UPDATE campaign_discount_codes SET status='expired',reserved_until=NULL WHERE status='issued' AND expires_at<=UTC_TIMESTAMP()");
    await c.commit();
    return {redemptions:expiredRows.length,codes:Number(codes.affectedRows||0)};
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}

export async function getDiscountReport(campaignId){
  const [[codes]]=await pool.execute(
    "SELECT COUNT(*) issued_total,SUM(status='redeemed') redeemed_count,SUM(status='issued') unused_count,SUM(status='reserved') reserved_count,SUM(status='expired') expired_count FROM campaign_discount_codes WHERE campaign_id=?",
    [campaignId]
  );
  const [[sales]]=await pool.execute(
    "SELECT COUNT(*) confirmed_sales,COALESCE(SUM(purchase_amount_toman),0) purchase_amount_toman,COALESCE(SUM(discount_amount_toman),0) discount_amount_toman,COALESCE(SUM(final_amount_toman),0) final_amount_toman,SUM(customer_type='new') new_customers,SUM(customer_type='existing') existing_customers FROM campaign_discount_redemptions r JOIN campaign_discount_codes d ON d.id=r.discount_code_id WHERE d.campaign_id=? AND r.status='confirmed'",
    [campaignId]
  );
  const [[offer]]=await pool.execute('SELECT id,status,expires_at FROM campaign_discount_offers WHERE campaign_id=?',[campaignId]);
  const [[recipients]]=await pool.execute(
    "SELECT COUNT(*) total,SUM(status='pending') pending,SUM(status='issued') issued,SUM(status='failed') failed FROM campaign_discount_offer_recipients WHERE offer_id=?",
    [offer?.id||0]
  );
  return {codes,sales,offer,recipients};
}

export async function listParticipantDiscountCodes(telegramUserId){
  const [rows]=await pool.execute(
    "SELECT d.code,IF(d.status='issued' AND d.expires_at<=UTC_TIMESTAMP(),'expired',d.status) AS status,d.expires_at,c.title campaign_title FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id WHERE p.telegram_user_id=? ORDER BY d.id DESC LIMIT 30",
    [String(telegramUserId)]
  );
  return rows;
}
