import {randomBytes} from 'node:crypto';
import {pool} from '../../database/pool.js';
import {enqueueTelegramNotification} from '../notifications/outbox.service.js';
import {getCorrelationId} from '../../shared/request-context.js';
import {formatTehranDateTime,parseUtcDateTime} from '../../shared/datetime.js';
import {getDiscountOfferMessageTemplate,getDiscountCodeNotificationTemplate,renderDiscountOfferMessage,renderDiscountCodeNotification} from './discount-offer-message.service.js';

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
  if(entries.length<1)throw new Error('حداقل یک گروه کالایی برای تخفیف انتخاب کنید.');
  const normalized={};
  for(const [key,rule] of entries){
    const groupId=Number(key);
    if(!Number.isSafeInteger(groupId)||groupId<1||!rule||typeof rule!=='object'||Array.isArray(rule))throw new Error('گروه کالایی تخفیف معتبر نیست.');
    const mode=String(rule.mode||'');
    if(!['percent','fixed'].includes(mode))throw new Error('روش تخفیف باید درصدی یا مبلغ ثابت باشد.');
    const percentBasisPoints=Number(rule.percentBasisPoints||0);
    const fixedAmount=Number(rule.fixedAmount||0);
    if(mode==='percent'&&(!Number.isSafeInteger(percentBasisPoints)||percentBasisPoints<1||percentBasisPoints>10000))throw new Error('درصد تخفیف باید بیشتر از صفر و حداکثر ۱۰۰ درصد باشد.');
    if(mode==='fixed'&&(!Number.isSafeInteger(fixedAmount)||fixedAmount<1))throw new Error('مبلغ ثابت تخفیف باید عدد صحیح و مثبت باشد.');
    normalized[String(groupId)]={groupId,label:String(rule.label||''),mode,percentBasisPoints:mode==='fixed'?0:percentBasisPoints,fixedAmount:mode==='percent'?0:fixedAmount};
  }
  return normalized;
}

export async function listDiscountProductGroups({includeInactive=true}={}){
  const where=includeInactive?'':"WHERE status='active'";
  const [rows]=await pool.execute('SELECT id,name,status,created_at,updated_at FROM discount_product_groups '+where+' ORDER BY status,name,id');
  return rows;
}

function validateDiscountAdminId(value){
  if(!/^\d{5,20}$/.test(String(value??'')))throw new TypeError('شناسه مدیر معتبر نیست.');
}

function normalizeDiscountGroupName(value){
  const name=String(value??'').trim().replace(/\s+/g,' ');
  if(!name||name.length>80)throw new TypeError('نام گروه باید بین ۱ تا ۸۰ نویسه باشد.');
  return name;
}

export async function createDiscountProductGroup({name,createdBy}={}){
  const normalized=normalizeDiscountGroupName(name);
  validateDiscountAdminId(createdBy);
  const groupKey='custom-'+randomBytes(10).toString('hex');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [result]=await c.execute(
      "INSERT INTO discount_product_groups(group_key,name,status,created_by) VALUES(?,?,'active',?)",
      [groupKey,normalized,String(createdBy)]
    );
    await c.execute(
      "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.product_group_created','discount_product_group',?,?)",
      [String(createdBy),getCorrelationId(),Number(result.insertId),JSON.stringify({name:normalized})]
    );
    await c.commit();
    return {id:Number(result.insertId),name:normalized,status:'active'};
  }catch(error){
    await c.rollback();
    if(error.code==='ER_DUP_ENTRY')throw new Error('گروهی با این نام از قبل وجود دارد.');
    throw error;
  }finally{c.release();}
}

export async function renameDiscountProductGroup({groupId,name,updatedBy}={}){
  const id=Number(groupId),normalized=normalizeDiscountGroupName(name);
  validateDiscountAdminId(updatedBy);
  if(!Number.isSafeInteger(id)||id<1)throw new TypeError('شناسه گروه معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[current]]=await c.execute('SELECT id,name FROM discount_product_groups WHERE id=? FOR UPDATE',[id]);
    if(!current)throw new Error('گروه کالایی پیدا نشد.');
    await c.execute('UPDATE discount_product_groups SET name=? WHERE id=?',[normalized,id]);
    await c.execute(
      "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.product_group_renamed','discount_product_group',?,?)",
      [String(updatedBy),getCorrelationId(),id,JSON.stringify({previousName:current.name,newName:normalized})]
    );
    await c.commit();
    return {id,name:normalized};
  }catch(error){
    await c.rollback();
    if(error.code==='ER_DUP_ENTRY')throw new Error('گروه دیگری با این نام وجود دارد.');
    throw error;
  }finally{c.release();}
}

export async function setDiscountProductGroupStatus({groupId,status,updatedBy}={}){
  const id=Number(groupId);
  if(!Number.isSafeInteger(id)||id<1||!['active','inactive'].includes(status))throw new TypeError('وضعیت گروه کالایی معتبر نیست.');
  validateDiscountAdminId(updatedBy);
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[current]]=await c.execute('SELECT id,name,status FROM discount_product_groups WHERE id=? FOR UPDATE',[id]);
    if(!current)throw new Error('گروه کالایی پیدا نشد.');
    if(current.status===status){await c.commit();return current;}
    await c.execute('UPDATE discount_product_groups SET status=? WHERE id=?',[status,id]);
    await c.execute(
      "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.product_group_status_changed','discount_product_group',?,?)",
      [String(updatedBy),getCorrelationId(),id,JSON.stringify({name:current.name,previousStatus:current.status,status})]
    );
    await c.commit();
    return {id,name:current.name,status};
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}

export async function getParticipantDiscountCodeForSelection({codeId,telegramUserId}={}){
  const id=Number(codeId);
  if(!Number.isSafeInteger(id)||id<1)throw new TypeError('شناسه کد تخفیف معتبر نیست.');
  const [[row]]=await pool.execute(
    "SELECT d.id,d.code,d.status,d.expires_at,d.selected_product_group_id,d.rules_snapshot,c.title campaign_title,(d.expires_at<=UTC_TIMESTAMP()) AS is_expired FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id WHERE d.id=? AND p.telegram_user_id=? LIMIT 1",
    [id,String(telegramUserId)]
  );
  if(!row)throw new Error('کد تخفیف متعلق به حساب شما نیست.');
  if(row.status!=='issued'||Number(row.is_expired)===1)throw new Error('این کد دیگر امکان انتخاب یا تغییر گروه کالا را ندارد.');
  return {...row,rules:parseJson(row.rules_snapshot)};
}

export async function selectDiscountCodeProductGroup({codeId,groupId,telegramUserId}={}){
  const id=Number(codeId),productGroupId=Number(groupId);
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(productGroupId)||productGroupId<1)throw new TypeError('شناسه کد یا گروه کالایی معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[row]]=await c.execute(
      "SELECT d.id,d.code,d.status,d.expires_at,d.rules_snapshot,d.campaign_id,d.selected_product_group_id,c.title campaign_title,(d.expires_at<=UTC_TIMESTAMP()) AS is_expired FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id WHERE d.id=? AND p.telegram_user_id=? FOR UPDATE",
      [id,String(telegramUserId)]
    );
    if(!row)throw new Error('کد تخفیف متعلق به حساب شما نیست.');
    if(row.status!=='issued'||Number(row.is_expired)===1)throw new Error('این کد دیگر امکان انتخاب یا تغییر گروه کالا را ندارد؛ ممکن است فرایند خرید شروع شده باشد.');
    const rules=parseJson(row.rules_snapshot),rule=rules[String(productGroupId)];
    if(!rule)throw new Error('این گروه در پیشنهاد تخفیف کمپین شما وجود ندارد.');
    const [[group]]=await c.execute('SELECT id FROM discount_product_groups WHERE id=?',[productGroupId]);
    if(!group)throw new Error('گروه کالایی انتخاب‌شده دیگر معتبر نیست.');
    await c.execute("UPDATE campaign_discount_codes SET selected_product_group_id=? WHERE id=? AND status='issued'",[productGroupId,id]);
    await c.execute(
      "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.product_group_selected','campaign_discount_code',?,?)",
      ['0',getCorrelationId(),id,JSON.stringify({campaignId:Number(row.campaign_id),telegramUserId:String(telegramUserId),productGroupId,label:rule.label})]
    );
    await c.commit();
    return {codeId:id,code:row.code,campaignTitle:row.campaign_title,groupId:productGroupId,label:rule.label};
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}

export function calculateDiscount({purchaseAmountRial,rule}={}){
  const amount=Number(purchaseAmountRial);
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
    purchaseAmountRial:amount,
    percentBasisPoints:rule.mode==='percent'?percentBasisPoints:0,
    fixedDiscountRial:rule.mode==='fixed'?fixedAmount:0,
    discountAmountRial:boundedDiscount,
    finalAmountRial:amount-boundedDiscount
  };
}

export async function previewEligibleDiscountRecipients(campaignId){
  const [[row]]=await pool.execute(
    "SELECT COUNT(*) AS total FROM campaign_entries e JOIN participants p ON p.id=e.participant_id AND p.status='active' JOIN campaigns c ON c.id=e.campaign_id AND c.status IN ('drawn','archived') JOIN campaign_draws d ON d.campaign_id=c.id AND d.status='completed' WHERE e.campaign_id=? AND e.status='eligible' AND NOT EXISTS (SELECT 1 FROM draw_winners w WHERE w.campaign_id=e.campaign_id AND w.participant_id=e.participant_id)",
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
    const groupIds=Object.keys(normalizedRules).map(Number);
    const placeholders=groupIds.map(()=>'?').join(',');
    const [groups]=await c.execute(
      "SELECT id,name FROM discount_product_groups WHERE status='active' AND id IN ("+placeholders+") ORDER BY id FOR UPDATE",
      groupIds
    );
    if(groups.length!==groupIds.length)throw new Error('یک یا چند گروه انتخاب‌شده وجود ندارد یا غیرفعال شده است؛ گروه‌ها را دوباره انتخاب کنید.');
    const groupById=new Map(groups.map(group=>[Number(group.id),group]));
    const rulesSnapshot=Object.fromEntries(Object.entries(normalizedRules).map(([key,rule])=>{
      const group=groupById.get(Number(key));
      return [key,{...rule,groupId:Number(group.id),label:group.name}];
    }));
    const [offerInsert]=await c.execute(
      "INSERT INTO campaign_discount_offers(campaign_id,status,target_scope,rules_json,message_template_snapshot,code_notification_template_snapshot,expires_at,created_by) VALUES(?,'issuing','non_winners',?,?,?,?,?)",
      [campaignId,JSON.stringify(rulesSnapshot),JSON.stringify(await getDiscountOfferMessageTemplate({campaignId:Number(campaignId),executor:c})),JSON.stringify(await getDiscountCodeNotificationTemplate({campaignId:Number(campaignId),executor:c})),expiry,String(createdBy)]
    );
    const offerId=Number(offerInsert.insertId);
    await c.execute(
      "INSERT INTO campaign_discount_offer_recipients(offer_id,participant_id,chat_id,status) SELECT ?,p.id,p.telegram_user_id,'pending' FROM campaign_entries e JOIN participants p ON p.id=e.participant_id AND p.status='active' WHERE e.campaign_id=? AND e.status='eligible' AND NOT EXISTS (SELECT 1 FROM draw_winners w WHERE w.campaign_id=e.campaign_id AND w.participant_id=e.participant_id)",
      [offerId,campaignId]
    );
    const [[counts]]=await c.execute('SELECT COUNT(*) AS total FROM campaign_discount_offer_recipients WHERE offer_id=?',[offerId]);
    if(Number(counts.total)===0)throw new Error('شرکت‌کننده فعال و غیر برنده‌ای در این کمپین پیدا نشد؛ هیچ کدی صادر نشد.');
    await c.execute(
      "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.offer_created','campaign_discount_offer',?,?)",
      [String(createdBy),getCorrelationId(),offerId,JSON.stringify({campaignId:Number(campaignId),targetScope:'non_winners',recipientCount:Number(counts.total),rules:rulesSnapshot,expiresAt:expiry})]
    );
    await c.commit();
    return {offerId,campaignId:Number(campaignId),recipientCount:Number(counts.total),status:'issuing',expiresAt:expiry,rules:rulesSnapshot};
  }catch(error){await c.rollback();if(error.code==='ER_DUP_ENTRY')throw new Error('برای این کمپین قبلاً طرح تخفیف ایجاد شده است.');throw error;}
  finally{c.release();}
}

function offerNotification({code,codeId,rules,expiresAt,campaignTitle}){
  const groups=Object.values(rules).map(rule=>{
    const method=rule.mode==='percent'
      ?'درصدی ('+(Number(rule.percentBasisPoints)/100)+'٪)'
      :'مبلغ ثابت ('+money(rule.fixedAmount)+' ریال)';
    return '• '+rule.label+' — '+method;
  });
  return {
    text:'🎁 پیشنهاد ویژه UStore\n\nکمپین: '+campaignTitle+
      '\nبرای همراهی شما در کمپین، یک کد تخفیف اختصاصی در نظر گرفته‌ایم.'+
      '\n\nکد شما: '+code+
      '\n\nگروه‌های مشمول تخفیف:\n'+groups.join('\n')+
      '\n\nاعتبار تا: '+formatTehranDateTime(expiresAt)+
      '\n\nبرای استفاده، خودتان یکی از گروه‌های بالا را از دکمه زیر انتخاب کنید. تا پیش از شروع خرید می‌توانید انتخاب را تغییر دهید؛ پس از شروع خرید، گروه قفل می‌شود. هر کد فقط یک‌بار در همین کمپین قابل مصرف است.',
    options:{reply_markup:{inline_keyboard:[[{text:'انتخاب گروه کالایی',callback_data:'discount:groups:'+codeId}]]}}
  };
}


export async function processDiscountOfferIssuance({limit=25}={}){
  const bounded=Math.max(1,Math.min(100,Number(limit)||25));
  const c=await pool.getConnection();
  let issued=0,skipped=0,processed=0;
  try{
    await c.beginTransaction();
    const [rows]=await c.execute(
      "SELECT r.id,r.offer_id,r.participant_id,r.chat_id,o.campaign_id,o.rules_json,o.message_template_snapshot,o.code_notification_template_snapshot,o.expires_at,c.title campaign_title,p.full_name,(o.expires_at<=UTC_TIMESTAMP()) AS offer_expired,p.status participant_status FROM campaign_discount_offer_recipients r JOIN campaign_discount_offers o ON o.id=r.offer_id JOIN campaigns c ON c.id=o.campaign_id JOIN participants p ON p.id=r.participant_id WHERE r.status='pending' AND o.status='issuing' ORDER BY r.id LIMIT ? FOR UPDATE SKIP LOCKED",
      [bounded]
    );
    for(const row of rows){
      processed++;
      if(Number(row.offer_expired)===1||row.participant_status!=='active'){
        const errorCode=Number(row.offer_expired)===1?'offer_expired':'participant_inactive';
        await c.execute("UPDATE campaign_discount_offer_recipients SET status='failed',error_code=? WHERE id=? AND status='pending'",[errorCode,row.id]);
        skipped++;
        continue;
      }
      const rules=parseJson(row.rules_json);
      const code='UST-'+randomBytes(8).toString('hex').toUpperCase();
      const hasCustomPrimary=Boolean(row.code_notification_template_snapshot);
      let primaryText;
      let primaryPhoto=null;
      try{
        if(hasCustomPrimary){
          const template=parseJson(row.code_notification_template_snapshot);
          const groups=Object.values(rules).map(rule=>{
            const method=rule.mode==='percent'
              ?'درصدی ('+(Number(rule.percentBasisPoints)/100)+'٪)'
              :'مبلغ ثابت ('+money(rule.fixedAmount)+' ریال)';
            return '• '+rule.label+' — '+method;
          }).join('\\n');
          primaryText=renderDiscountCodeNotification({
            messageText:template.message_text||template.messageText,
            campaignTitle:row.campaign_title,
            code,
            groups,
            expiresAt:formatTehranDateTime(row.expires_at)
          });
          primaryPhoto=template.poster_file_id||template.posterFileId||null;
        }else{
          primaryText=offerNotification({code,codeId:0,rules,expiresAt:row.expires_at,campaignTitle:row.campaign_title}).text;
        }
      }catch(error){
        // The primary message contains the actual discount code. If it cannot be
        // rendered safely, do not create an undeliverable code for this recipient.
        await c.execute("UPDATE campaign_discount_offer_recipients SET status='failed',error_code='message_template_invalid' WHERE id=? AND status='pending'",[row.id]);
        await c.execute(
          "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.offer_recipient_failed','campaign_discount_offer_recipient',?,?)",
          ['0',getCorrelationId(),Number(row.id),JSON.stringify({offerId:Number(row.offer_id),campaignId:Number(row.campaign_id),reason:'primary_message_template_invalid'})]
        );
        skipped++;
        continue;
      }

      // Offers created before migration 002 have no snapshot and retain their original one-message behavior.
      let specialMessage=null;
      let specialPosterFileId=null;
      let specialMessageSkipped=false;
      if(row.message_template_snapshot){
        try{
          const messageTemplate=parseJson(row.message_template_snapshot);
          specialMessage=renderDiscountOfferMessage({messageText:messageTemplate.message_text||messageTemplate.messageText,name:row.full_name,campaignTitle:row.campaign_title});
          specialPosterFileId=messageTemplate.poster_file_id||messageTemplate.posterFileId||null;
        }catch(error){
          // The second message is promotional, not required to deliver the code.
          // Skip only this message and continue issuing the valid primary code.
          specialMessageSkipped=true;
          specialMessage=null;
          specialPosterFileId=null;
        }
      }
      const [insert]=await c.execute(
        "INSERT INTO campaign_discount_codes(offer_id,campaign_id,participant_id,code,rules_snapshot,status,expires_at) VALUES(?,?,?,?,?,'issued',?)",
        [row.offer_id,row.campaign_id,row.participant_id,code,JSON.stringify(rules),row.expires_at]
      );
      await c.execute("UPDATE campaign_discount_offer_recipients SET status='issued',discount_code_id=?,issued_at=UTC_TIMESTAMP(),error_code=NULL WHERE id=? AND status='pending'",[insert.insertId,row.id]);
      const notificationOptions={reply_markup:{inline_keyboard:[[{text:'انتخاب گروه کالایی',callback_data:'discount:groups:'+Number(insert.insertId)}]]}};
      if(primaryPhoto){
        await enqueueTelegramNotification({chatId:row.chat_id,photo:primaryPhoto,caption:primaryText,options:notificationOptions,executor:c});
      }else{
        await enqueueTelegramNotification({chatId:row.chat_id,text:primaryText,options:notificationOptions,executor:c});
      }
      if(specialMessageSkipped){
        await c.execute(
          "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.offer_message_skipped','campaign_discount_offer_recipient',?,?)",
          ['0',getCorrelationId(),Number(row.id),JSON.stringify({offerId:Number(row.offer_id),campaignId:Number(row.campaign_id),messageKind:'special_offer',reason:'message_template_invalid'})]
        );
      }
      if(specialMessage!==null){
        if(specialPosterFileId)await enqueueTelegramNotification({chatId:row.chat_id,photo:specialPosterFileId,caption:specialMessage,executor:c});
        else await enqueueTelegramNotification({chatId:row.chat_id,text:specialMessage,executor:c});
      }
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
    "SELECT d.id,d.code,d.status,d.expires_at,d.selected_product_group_id,(d.expires_at<=UTC_TIMESTAMP()) AS is_expired,d.rules_snapshot,p.telegram_user_id,p.full_name,c.title campaign_title FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id WHERE d.code=? LIMIT 1",
    [normalized]
  );
  if(!row)throw new Error('کد تخفیف پیدا نشد.');
  if(row.status!=='issued')throw new Error(row.status==='reserved'?'این کد در انتظار تأیید یک خرید دیگر است.':row.status==='redeemed'?'این کد قبلاً مصرف شده است.':'این کد دیگر قابل استفاده نیست.');
  if(Number(row.is_expired)===1)throw new Error('اعتبار این کد تخفیف به پایان رسیده است.');
  const rules=parseJson(row.rules_snapshot);
  const selectedRule=row.selected_product_group_id?rules[String(row.selected_product_group_id)]:null;
  return {...row,rules,selectedProductGroup:selectedRule?.label||null};
}

export async function createDiscountRedemption({codeId,adminTelegramId,customerType,purchaseAmountRial,expectedProductGroupId}={}){
  const amount=Number(purchaseAmountRial);
  if(!Number.isSafeInteger(amount)||amount<1||amount>9000000000000000)throw new RangeError('مبلغ خرید باید به ریال و به‌صورت عدد صحیح معتبر وارد شود.');
  if(!/^\d{5,20}$/.test(String(adminTelegramId??'')))throw new TypeError('شناسه مدیر معتبر نیست.');
  if(!['new','existing'].includes(customerType))throw new TypeError('نوع مشتری معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[code]]=await c.execute(
      'SELECT d.id,d.code,d.status,d.expires_at,(d.expires_at<=UTC_TIMESTAMP()) AS is_expired,d.rules_snapshot,d.selected_product_group_id,d.participant_id,p.telegram_user_id FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id WHERE d.id=? FOR UPDATE',
      [codeId]
    );
    if(!code||code.status!=='issued')throw new Error('کد تخفیف دیگر قابل استفاده نیست یا قبلاً رزرو شده است.');
    if(Number(code.is_expired)===1)throw new Error('اعتبار این کد تخفیف به پایان رسیده است.');
    const rules=parseJson(code.rules_snapshot);
    const productGroupId=Number(code.selected_product_group_id||0);
    if(!Number.isSafeInteger(Number(expectedProductGroupId))||Number(expectedProductGroupId)<1||productGroupId!==Number(expectedProductGroupId))throw new Error('مشتری پس از استعلام، گروه کالایی دیگری را انتخاب کرده است. کد را دوباره استعلام کنید تا اطلاعات خرید با انتخاب فعلی تطبیق داشته باشد.');
    const rule=rules[String(productGroupId)];
    if(!productGroupId||!rule)throw new Error('مشتری هنوز گروه کالایی این کد را انتخاب نکرده است. از او بخواهید از پیام کد تخفیف یا بخش «کدهای تخفیف من» گروه را انتخاب کند.');
    const productGroup=String(rule.label||'');
    const calculation=calculateDiscount({purchaseAmountRial:amount,rule});
    const [insert]=await c.execute(
      "INSERT INTO campaign_discount_redemptions(discount_code_id,admin_telegram_id,customer_type,product_group_id,product_group,purchase_amount_rial,percent_basis_points,fixed_discount_rial,discount_amount_rial,final_amount_rial,status,confirmation_expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,'pending_confirmation',LEAST(DATE_ADD(UTC_TIMESTAMP(),INTERVAL 10 MINUTE),(SELECT expires_at FROM campaign_discount_codes WHERE id=?)))",
      [code.id,String(adminTelegramId),customerType,productGroupId,productGroup,amount,calculation.percentBasisPoints,calculation.fixedDiscountRial,calculation.discountAmountRial,calculation.finalAmountRial,code.id]
    );
    const redemptionId=Number(insert.insertId);
    const [reserved]=await c.execute("UPDATE campaign_discount_codes SET status='reserved',reserved_until=LEAST(DATE_ADD(UTC_TIMESTAMP(),INTERVAL 10 MINUTE),expires_at) WHERE id=? AND status='issued' AND expires_at>UTC_TIMESTAMP()",[code.id]);
    if(Number(reserved.affectedRows)!==1)throw new Error('کد هم‌زمان توسط فرایند دیگری رزرو شده است.');
    const customerTypeLabel=customerType==='new'?'مشتری جدید':'مشتری قدیمی';
    const text='🧾 تأیید خرید با کد تخفیف UStore\n\nکد: '+code.code+
      '\nگروه کالا: '+productGroup+
      '\nنوع مشتری ثبت‌شده: '+customerTypeLabel+
      '\nمبلغ خرید: '+money(amount)+' ریال'+
      '\nروش تخفیف: '+(rule.mode==='percent'?'درصدی ('+(calculation.percentBasisPoints/100)+'٪)':'مبلغ ثابت ('+money(calculation.fixedDiscountRial)+' ریال)')+
      '\nمبلغ تخفیف: '+money(calculation.discountAmountRial)+' ریال'+
      '\nمبلغ نهایی: '+money(calculation.finalAmountRial)+' ریال'+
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
      [String(adminTelegramId),getCorrelationId(),redemptionId,JSON.stringify({discountCodeId:Number(code.id),productGroupId,productGroup,customerType,purchaseAmountRial:amount,discountAmountRial:calculation.discountAmountRial,finalAmountRial:calculation.finalAmountRial})]
    );
    await c.commit();
    return {redemptionId,code:code.code,customerTelegramId:String(code.telegram_user_id),...calculation,productGroupId,productGroup,customerType,status:'pending_confirmation'};
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}

export async function decideDiscountRedemption({redemptionId,telegramUserId,decision}={}){
  if(!['confirm','reject'].includes(decision))throw new TypeError('تصمیم مشتری معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[row]]=await c.execute(
      'SELECT r.id,r.status,r.discount_code_id,r.admin_telegram_id,r.customer_type,r.product_group,r.purchase_amount_rial,r.discount_amount_rial,r.final_amount_rial,r.confirmation_expires_at,(r.confirmation_expires_at<=UTC_TIMESTAMP()) AS confirmation_expired,d.code,d.campaign_id,d.participant_id,d.status code_status,d.expires_at,(d.expires_at<=UTC_TIMESTAMP()) AS code_expired,p.telegram_user_id,c.title campaign_title FROM campaign_discount_redemptions r JOIN campaign_discount_codes d ON d.id=r.discount_code_id JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id WHERE r.id=? FOR UPDATE',
      [redemptionId]
    );
    if(!row||String(row.telegram_user_id)!==String(telegramUserId))throw new Error('این تأییدیه متعلق به حساب شما نیست.');
    if(row.status!=='pending_confirmation')throw new Error(row.status==='confirmed'?'این خرید قبلاً تأیید شده است.':'این درخواست دیگر در انتظار تأیید نیست.');
    const notifyAdmin=async message=>enqueueTelegramNotification({chatId:row.admin_telegram_id,text:message,options:{},executor:c});
    if(Number(row.confirmation_expired)===1||Number(row.code_expired)===1){
      await c.execute("UPDATE campaign_discount_redemptions SET status='expired' WHERE id=? AND status='pending_confirmation'",[redemptionId]);
      const codeStatus=Number(row.code_expired)===1?'expired':'issued';
      await c.execute('UPDATE campaign_discount_codes SET status=?,reserved_until=NULL WHERE id=? AND status=\'reserved\'',[codeStatus,row.discount_code_id]);
      if(codeStatus==='expired')await c.execute(
        "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.code_expired','campaign_discount_code',?,?)",
        ['0',getCorrelationId(),Number(row.discount_code_id),JSON.stringify({source:'redemption_confirmation_timeout',redemptionId:Number(redemptionId)})]
      );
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
      await notifyAdmin('✅ مشتری خرید را تأیید کرد.\nکمپین: '+row.campaign_title+'\nکد: '+row.code+'\nگروه: '+row.product_group+'\nمبلغ خرید: '+money(row.purchase_amount_rial)+' ریال\nمبلغ تخفیف: '+money(row.discount_amount_rial)+' ریال\nمبلغ نهایی: '+money(row.final_amount_rial)+' ریال');
    }else{
      await c.execute("UPDATE campaign_discount_redemptions SET status='rejected' WHERE id=? AND status='pending_confirmation'",[redemptionId]);
      const codeStatus=Number(row.code_expired)===1?'expired':'issued';
      await c.execute('UPDATE campaign_discount_codes SET status=?,reserved_until=NULL WHERE id=? AND status=\'reserved\'',[codeStatus,row.discount_code_id]);
      await notifyAdmin('⚠️ مشتری اطلاعات خرید را رد کرد.\nکمپین: '+row.campaign_title+'\nکد: '+row.code+'\nگروه: '+row.product_group+'\nمبلغ خرید اعلام‌شده: '+money(row.purchase_amount_rial)+' ریال\nکد تا پایان اعتبار آزاد شد؛ لطفاً با مشتری بررسی کنید.');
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
      "SELECT r.id,r.admin_telegram_id,r.purchase_amount_rial,d.id discount_code_id,d.code,d.expires_at,(d.expires_at<=UTC_TIMESTAMP()) AS code_expired,c.title campaign_title FROM campaign_discount_redemptions r JOIN campaign_discount_codes d ON d.id=r.discount_code_id JOIN campaigns c ON c.id=d.campaign_id WHERE r.status='pending_confirmation' AND r.confirmation_expires_at<=UTC_TIMESTAMP() AND d.status='reserved' ORDER BY r.id LIMIT 500 FOR UPDATE SKIP LOCKED"
    );
    for(const row of expiredRows){
      const codeStatus=Number(row.code_expired)===1?'expired':'issued';
      await c.execute("UPDATE campaign_discount_redemptions SET status='expired' WHERE id=? AND status='pending_confirmation'",[row.id]);
      await c.execute("UPDATE campaign_discount_codes SET status=?,reserved_until=NULL WHERE id=? AND status='reserved'",[codeStatus,row.discount_code_id]);
      if(codeStatus==='expired')await c.execute(
        "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.code_expired','campaign_discount_code',?,?)",
        ['0',getCorrelationId(),Number(row.discount_code_id),JSON.stringify({source:'redemption_timeout',redemptionId:Number(row.id)})]
      );
      await enqueueTelegramNotification({
        chatId:row.admin_telegram_id,
        text:'⌛ مهلت تأیید خرید کد '+row.code+' برای کمپین «'+row.campaign_title+'» به پایان رسید. کد در صورت معتبر بودن دوباره قابل استفاده است.',
        options:{},
        executor:c
      });
    }
    const [expiredCodes]=await c.execute(
      "SELECT id FROM campaign_discount_codes WHERE status='issued' AND expires_at<=UTC_TIMESTAMP() ORDER BY id LIMIT 1000 FOR UPDATE SKIP LOCKED"
    );
    for(const expiredCode of expiredCodes){
      const [updated]=await c.execute("UPDATE campaign_discount_codes SET status='expired',reserved_until=NULL WHERE id=? AND status='issued' AND expires_at<=UTC_TIMESTAMP()",[expiredCode.id]);
      if(Number(updated.affectedRows)===1)await c.execute(
        "INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.code_expired','campaign_discount_code',?,?)",
        ['0',getCorrelationId(),Number(expiredCode.id),JSON.stringify({source:'scheduled_expiry'})]
      );
    }
    await c.commit();
    return {redemptions:expiredRows.length,codes:expiredCodes.length};
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}

export async function getDiscountReport(campaignId){
  const [[codes]]=await pool.execute(
    "SELECT COUNT(*) issued_total,SUM(status='redeemed') redeemed_count,SUM(status='issued') unused_count,SUM(status='reserved') reserved_count,SUM(status='expired') expired_count FROM campaign_discount_codes WHERE campaign_id=?",
    [campaignId]
  );
  const [[sales]]=await pool.execute(
    "SELECT COUNT(*) confirmed_sales,COALESCE(SUM(purchase_amount_rial),0) purchase_amount_rial,COALESCE(SUM(discount_amount_rial),0) discount_amount_rial,COALESCE(SUM(final_amount_rial),0) final_amount_rial,SUM(customer_type='new') new_customers,SUM(customer_type='existing') existing_customers FROM campaign_discount_redemptions r JOIN campaign_discount_codes d ON d.id=r.discount_code_id WHERE d.campaign_id=? AND r.status='confirmed'",
    [campaignId]
  );
  const [groupSales]=await pool.execute(
    "SELECT r.product_group_id,r.product_group,COUNT(*) confirmed_sales,COALESCE(SUM(r.purchase_amount_rial),0) purchase_amount_rial,COALESCE(SUM(r.discount_amount_rial),0) discount_amount_rial,COALESCE(SUM(r.final_amount_rial),0) final_amount_rial FROM campaign_discount_redemptions r JOIN campaign_discount_codes d ON d.id=r.discount_code_id WHERE d.campaign_id=? AND r.status='confirmed' GROUP BY r.product_group_id,r.product_group ORDER BY confirmed_sales DESC,r.product_group",
    [campaignId]
  );
  const [[offer]]=await pool.execute('SELECT id,status,expires_at FROM campaign_discount_offers WHERE campaign_id=?',[campaignId]);
  const [[recipients]]=await pool.execute(
    "SELECT COUNT(*) total,SUM(status='pending') pending,SUM(status='issued') issued,SUM(status='failed') failed FROM campaign_discount_offer_recipients WHERE offer_id=?",
    [offer?.id||0]
  );
  return {codes,sales,groupSales,offer,recipients};
}

export async function listParticipantDiscountCodes(telegramUserId){
  const [rows]=await pool.execute(
    "SELECT d.id,d.code,d.campaign_id,d.selected_product_group_id,d.rules_snapshot,IF(d.status='issued' AND d.expires_at<=UTC_TIMESTAMP(),'expired',d.status) AS status,d.expires_at,c.title campaign_title FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id WHERE p.telegram_user_id=? ORDER BY d.id DESC LIMIT 30",
    [String(telegramUserId)]
  );
  return rows.map(row=>({...row,rules:parseJson(row.rules_snapshot)}));
}
