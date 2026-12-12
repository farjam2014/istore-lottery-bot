import {pool} from '../../database/pool.js';
import {getCorrelationId} from '../../shared/request-context.js';
export const DEFAULT_DISCOUNT_OFFER_MESSAGE='✨ پیشنهاد ویژه iStore\n\n{{name}} عزیز، به پاس همراهی شما در کمپین «{{campaign}}»، یک پیشنهاد ویژه از iStore برایتان در نظر گرفته‌ایم.\n\nبرای اطلاع از جزئیات و استفاده از پیشنهاد، با فروشگاه iStore در ارتباط باشید.';
export const DEFAULT_DISCOUNT_CODE_NOTIFICATION_MESSAGE='🎁 پیشنهاد ویژه iStore\n\nکمپین: {{campaign}}\n\nبرای همراهی شما در کمپین، یک کد تخفیف اختصاصی در نظر گرفته‌ایم.\n\nکد تخفیف شما:\n{{code}}\n\nگروه‌های کالایی مشمول تخفیف:\n{{groups}}\n\nاعتبار تا: {{expires_at}}\n\nبرای استفاده، یکی از گروه‌های بالا را از دکمه زیر انتخاب کنید. تا پیش از شروع خرید می‌توانید انتخاب را تغییر دهید؛ پس از شروع خرید، گروه قفل می‌شود. هر کد فقط یک‌بار در همین کمپین قابل مصرف است.';
export function validateDiscountOfferMessage({messageText,posterFileId=null}={}){
 const text=String(messageText??'').trim();
 if(!text)throw new TypeError('متن پیام ویژه نمی‌تواند خالی باشد.');
 if(text.length>1024)throw new RangeError('متن پیام ویژه حداکثر ۱۰۲۴ نویسه است تا همراه پوستر نیز در تلگرام ارسال شود.');
 const photo=posterFileId===null||posterFileId===undefined||String(posterFileId).trim()===''?null:String(posterFileId).trim();
 if(photo&&photo.length>512)throw new RangeError('شناسه پوستر معتبر نیست.');
 return {messageText:text,posterFileId:photo};
}
export function renderDiscountOfferMessage({messageText,name,campaignTitle}={}){
 const normalized=validateDiscountOfferMessage({messageText});
 const rendered=normalized.messageText
  .replaceAll('{{name}}',String(name??'').trim()||'همراه iStore')
  .replaceAll('{{campaign}}',String(campaignTitle??'').trim()||'کمپین iStore');
 if(rendered.length>1024)throw new RangeError('متن نهایی پیام تبلیغاتی پس از جایگزینی متغیرها بیش از ۱۰۲۴ واحد UTF-16 است؛ متن قالب یا مقادیر ورودی را کوتاه کنید.');
 return rendered;
}
export async function getDiscountOfferMessageTemplate({campaignId=null,executor=pool}={}){
 if(campaignId!==null&&campaignId!==undefined){
  const id=Number(campaignId);
  if(!Number.isSafeInteger(id)||id<1)throw new TypeError('شناسه کمپین برای قالب پیام معتبر نیست.');
  const [[specific]]=await executor.execute("SELECT scope_key,campaign_id,message_text,poster_file_id FROM discount_offer_message_templates WHERE scope_key=? LIMIT 1",['campaign:'+id]);
  if(specific)return specific;
 }
 const [[fallback]]=await executor.execute("SELECT scope_key,campaign_id,message_text,poster_file_id FROM discount_offer_message_templates WHERE scope_key='default' LIMIT 1");
 return fallback||{scope_key:'default',campaign_id:null,message_text:DEFAULT_DISCOUNT_OFFER_MESSAGE,poster_file_id:null};
}
export async function saveDiscountOfferMessageTemplate({campaignId=null,messageText,posterFileId=null,updatedBy}={}){
 if(!/^\d{5,20}$/.test(String(updatedBy??'')))throw new TypeError('شناسه مدیر معتبر نیست.');
 const normalized=validateDiscountOfferMessage({messageText,posterFileId});
 const id=campaignId===null||campaignId===undefined?null:Number(campaignId);
 if(id!==null&&(!Number.isSafeInteger(id)||id<1))throw new TypeError('شناسه کمپین معتبر نیست.');
 const scopeKey=id===null?'default':'campaign:'+id;
 const c=await pool.getConnection();
 try{
  await c.beginTransaction();
  if(id!==null){const [[campaign]]=await c.execute('SELECT c.id,o.id offer_id FROM campaigns c LEFT JOIN campaign_discount_offers o ON o.campaign_id=c.id WHERE c.id=? FOR UPDATE',[id]);if(!campaign)throw new Error('کمپین انتخاب‌شده پیدا نشد.');if(campaign.offer_id)throw new Error('طرح تخفیف این کمپین قبلاً ایجاد شده است؛ متن و پوستر آن هنگام ایجاد طرح ثابت شده‌اند و قابل تغییر نیستند.');}
  const [[previous]]=await c.execute('SELECT message_text,poster_file_id FROM discount_offer_message_templates WHERE scope_key=? FOR UPDATE',[scopeKey]);
  await c.execute('INSERT INTO discount_offer_message_templates(scope_key,campaign_id,message_text,poster_file_id,updated_by) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE campaign_id=VALUES(campaign_id),message_text=VALUES(message_text),poster_file_id=VALUES(poster_file_id),updated_by=VALUES(updated_by),updated_at=UTC_TIMESTAMP()',[scopeKey,id,normalized.messageText,normalized.posterFileId,String(updatedBy)]);
  await c.execute("INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.offer_message_template_updated','discount_offer_message_template',?,?)",[String(updatedBy),getCorrelationId(),id,JSON.stringify({scopeKey,posterAttached:Boolean(normalized.posterFileId),previousPosterAttached:Boolean(previous?.poster_file_id),messageLength:normalized.messageText.length})]);
  await c.commit();return {scopeKey,campaignId:id,...normalized};
 }catch(error){await c.rollback();throw error;}finally{c.release();}
}


export function validateDiscountCodeNotificationMessage({messageText,posterFileId=null}={}){
 const normalized=validateDiscountOfferMessage({messageText,posterFileId});
 for(const token of ['{{code}}','{{groups}}','{{expires_at}}'])if(!normalized.messageText.includes(token))throw new TypeError('متن پیام اصلی باید متغیر '+token+' را داشته باشد تا کد، گروه‌های مشمول و اعتبار تخفیف به مشتری نمایش داده شوند.');
 return normalized;
}

export function renderDiscountCodeNotification({messageText,campaignTitle,code,groups,expiresAt}={}){
 const normalized=validateDiscountCodeNotificationMessage({messageText});
 const rendered=normalized.messageText
  .replaceAll('{{campaign}}',String(campaignTitle??'').trim()||'کمپین')
  .replaceAll('{{code}}',String(code??'').trim())
  .replaceAll('{{groups}}',String(groups??'').trim())
  .replaceAll('{{expires_at}}',String(expiresAt??'').trim());
 if(!String(code??'').trim())throw new TypeError('کد تخفیف برای ساخت پیام اصلی خالی است.');
 if(rendered.length>1024)throw new RangeError('متن نهایی پیام کد تخفیف پس از جایگزینی متغیرها بیش از ۱۰۲۴ واحد UTF-16 است؛ متن قالب را کوتاه کنید.');
 if(!rendered.includes(String(code).trim()))throw new Error('کد تخفیف در متن نهایی کامل حفظ نشده است.');
 return rendered;
}

export async function getDiscountCodeNotificationTemplate({campaignId=null,executor=pool}={}){
 if(campaignId!==null&&campaignId!==undefined){
  const id=Number(campaignId);
  if(!Number.isSafeInteger(id)||id<1)throw new TypeError('شناسه کمپین برای قالب پیام معتبر نیست.');
  const [[specific]]=await executor.execute("SELECT scope_key,campaign_id,message_text,poster_file_id FROM discount_code_notification_templates WHERE scope_key=? LIMIT 1",['campaign:'+id]);
  if(specific)return specific;
 }
 const [[fallback]]=await executor.execute("SELECT scope_key,campaign_id,message_text,poster_file_id FROM discount_code_notification_templates WHERE scope_key='default' LIMIT 1");
 return fallback||{scope_key:'default',campaign_id:null,message_text:DEFAULT_DISCOUNT_CODE_NOTIFICATION_MESSAGE,poster_file_id:null};
}

export async function saveDiscountCodeNotificationTemplate({campaignId=null,messageText,posterFileId=null,updatedBy}={}){
 if(!/^\d{5,20}$/.test(String(updatedBy??'')))throw new TypeError('شناسه مدیر معتبر نیست.');
 const normalized=validateDiscountCodeNotificationMessage({messageText,posterFileId});
 const id=campaignId===null||campaignId===undefined?null:Number(campaignId);
 if(id!==null&&(!Number.isSafeInteger(id)||id<1))throw new TypeError('شناسه کمپین معتبر نیست.');
 const scopeKey=id===null?'default':'campaign:'+id;
 const c=await pool.getConnection();
 try{
  await c.beginTransaction();
  if(id!==null){const [[campaign]]=await c.execute('SELECT c.id,o.id offer_id FROM campaigns c LEFT JOIN campaign_discount_offers o ON o.campaign_id=c.id WHERE c.id=? FOR UPDATE',[id]);if(!campaign)throw new Error('کمپین انتخاب‌شده پیدا نشد.');if(campaign.offer_id)throw new Error('طرح تخفیف این کمپین قبلاً ایجاد شده است؛ پیام اصلی و پوستر آن هنگام ایجاد طرح ثابت شده‌اند و قابل تغییر نیستند.');}
  const [[previous]]=await c.execute('SELECT message_text,poster_file_id FROM discount_code_notification_templates WHERE scope_key=? FOR UPDATE',[scopeKey]);
  await c.execute('INSERT INTO discount_code_notification_templates(scope_key,campaign_id,message_text,poster_file_id,updated_by) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE campaign_id=VALUES(campaign_id),message_text=VALUES(message_text),poster_file_id=VALUES(poster_file_id),updated_by=VALUES(updated_by),updated_at=UTC_TIMESTAMP()',[scopeKey,id,normalized.messageText,normalized.posterFileId,String(updatedBy)]);
  await c.execute("INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,'discount.code_notification_template_updated','discount_code_notification_template',?,?)",[String(updatedBy),getCorrelationId(),id,JSON.stringify({scopeKey,posterAttached:Boolean(normalized.posterFileId),previousPosterAttached:Boolean(previous?.poster_file_id),messageLength:normalized.messageText.length})]);
  await c.commit();return {scopeKey,campaignId:id,...normalized};
 }catch(error){await c.rollback();throw error;}finally{c.release();}
}
