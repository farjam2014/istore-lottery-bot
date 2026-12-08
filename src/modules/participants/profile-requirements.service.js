import {pool} from '../../database/pool.js';
import {issueCampaignCodes,normalizeRequestedCodeCount} from '../codes/code-issuance.service.js';
import {enqueueTelegramNotification} from '../notifications/outbox.service.js';
import {parseJalaliDateTime} from '../../shared/datetime.js';
import {encryptNationalId,hashNationalId} from './national-id-crypto.js';

const FIELD_COLUMNS=Object.freeze({date_of_birth:'date_of_birth',national_id:'national_id'});
const FIELD_LABELS=Object.freeze({date_of_birth:'تاریخ تولد',national_id:'کد ملی'});

export function normalizeNationalId(value){
  const normalized=String(value??'').replace(/[۰-۹٠-٩]/g,d=>String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(d)%10)).replace(/[\s-]/g,'');
  if(!/^\d{10}$/.test(normalized)||/^([0-9])\1{9}$/.test(normalized))throw new Error('کد ملی باید ۱۰ رقم معتبر باشد.');
  const digits=normalized.split('').map(Number);
  const sum=digits.slice(0,9).reduce((total,digit,index)=>total+digit*(10-index),0);
  const remainder=sum%11;
  const check=remainder<2?remainder:11-remainder;
  if(check!==digits[9])throw new Error('کد ملی معتبر نیست؛ رقم کنترل آن صحیح نیست.');
  return normalized;
}

export function normalizeDateOfBirth(value){
  const normalized=String(value??'').trim().replace(/[۰-۹٠-٩]/g,d=>String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(d)%10));
  if(/^\d{4}-\d{2}-\d{2}$/.test(normalized)){
    const [year,month,day]=normalized.split('-').map(Number);
    const date=new Date(Date.UTC(year,month-1,day));
    if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)throw new Error('تاریخ تولد معتبر نیست.');
    if(normalized>new Date().toISOString().slice(0,10))throw new Error('تاریخ تولد نمی‌تواند در آینده باشد.');
    return normalized;
  }
  const raw=normalized.replace(/-/g,'/');
  if(!/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(raw))throw new Error('تاریخ تولد را به‌شکل ۱۳۷۵/۰۵/۲۱ وارد کنید.');
  const utc=parseJalaliDateTime(raw+' 12:00');
  const date=utc.slice(0,10);
  if(date>new Date().toISOString().slice(0,10))throw new Error('تاریخ تولد نمی‌تواند در آینده باشد.');
  return date;
}

export function requiredProfileFields(value){
  if(!value)return {date_of_birth:false,national_id:false};
  const parsed=typeof value==='string'?JSON.parse(value):value;
  return {date_of_birth:Boolean(parsed?.date_of_birth),national_id:Boolean(parsed?.national_id)};
}

export function missingRequiredProfileFields(profile,requirements){
  const required=requiredProfileFields(requirements);
  return Object.keys(required).filter(field=>required[field]&&!profile?.[FIELD_COLUMNS[field]]);
}

export function profileFieldLabel(field){return FIELD_LABELS[field]||'اطلاعات';}

async function issueOnePendingEntry({entryId,orderId,telegramUserId,database}){
  const connection=await database.getConnection();
  try{
    await connection.beginTransaction();
    const [[reference]]=await connection.execute('SELECT campaign_id FROM campaign_entries WHERE id=?',[entryId]);
    if(!reference){await connection.commit();return {issued:false};}
    const [[campaign]]=await connection.execute("SELECT id,codes_per_entry,status,(SELECT COUNT(*) FROM campaign_draws d WHERE d.campaign_id=campaigns.id AND d.status IN ('prepared','completed')) AS locked_draw_count FROM campaigns WHERE id=? FOR UPDATE",[reference.campaign_id]);
    if(!campaign){await connection.commit();return {issued:false};}
    if(Number(campaign.locked_draw_count)>0||campaign.status==='drawn'){await connection.commit();return {issued:false,blockedByDraw:true};}
    const [[participant]]=await connection.execute('SELECT id,(date_of_birth IS NOT NULL) AS date_of_birth,(national_id IS NOT NULL) AS national_id,status FROM participants WHERE telegram_user_id=? FOR UPDATE',[String(telegramUserId)]);
    if(!participant||participant.status!=='active'){await connection.commit();return {issued:false};}
    const [[entry]]=await connection.execute('SELECT id,participant_id,campaign_id,status,required_profile_fields FROM campaign_entries WHERE id=? FOR UPDATE',[entryId]);
    if(!entry||Number(entry.participant_id)!==Number(participant.id)){await connection.commit();return {issued:false};}
    if(orderId&&!['pending_profile','eligible'].includes(entry.status)){await connection.commit();return {issued:false};}
    if(!orderId&&entry.status!=='pending_profile'){await connection.commit();return {issued:false};}
    const missing=missingRequiredProfileFields(participant,entry.required_profile_fields);
    if(missing.length){await connection.commit();return {issued:false,missing};}
    if(orderId){
      const [[order]]=await connection.execute('SELECT id,status,code_issuance_status,requested_code_count FROM payment_orders WHERE id=? AND campaign_entry_id=? FOR UPDATE',[orderId,entryId]);
      if(!order||order.status!=='approved'||order.code_issuance_status!=='pending_profile'){await connection.commit();return {issued:false};}
      const target=normalizeRequestedCodeCount(order.requested_code_count);
      const [[count]]=await connection.execute('SELECT COUNT(*) AS total FROM campaign_codes WHERE payment_order_id=?',[orderId]);
      let codes=[];
      if(Number(count.total)===0)codes=await issueCampaignCodes(connection,entryId,entry.campaign_id,target,orderId);
      else{
        if(Number(count.total)!==target)throw new Error('تعداد کدهای سفارش در وضعیت ناقص است؛ صدور خودکار متوقف شد تا از کد تکراری جلوگیری شود.');
        const [rows]=await connection.execute('SELECT code FROM campaign_codes WHERE payment_order_id=? ORDER BY id',[orderId]);
        codes=rows.map(row=>row.code);
      }
      await connection.execute("UPDATE campaign_entries SET status='eligible' WHERE id=? AND status='pending_profile'",[entryId]);
      await connection.execute("UPDATE payment_orders SET code_issuance_status='issued' WHERE id=? AND status='approved' AND code_issuance_status='pending_profile'",[orderId]);
      await connection.execute('INSERT INTO payment_events(order_id,actor_telegram_id,event_type,details) VALUES(?,?,?,?)',[orderId,String(telegramUserId),'codes_issued_after_profile_completion',JSON.stringify({codeCount:codes.length})]);
      await enqueueTelegramNotification({chatId:telegramUserId,text:'اطلاعات موردنیاز تکمیل شد. کدهای سفارش پرداخت‌شده شما:\n'+codes.join('\n'),executor:connection});
      await connection.commit();
      return {issued:true,orderId,codes};
    }
    if(entry.status!=='pending_profile'){await connection.commit();return {issued:false};}
    const target=normalizeRequestedCodeCount(campaign.codes_per_entry);
    const [[count]]=await connection.execute('SELECT COUNT(*) AS total FROM campaign_codes WHERE campaign_entry_id=?',[entryId]);
    let codes=[];
    if(Number(count.total)===0)codes=await issueCampaignCodes(connection,entryId,entry.campaign_id,target);
    else{
      if(Number(count.total)!==target)throw new Error('تعداد کدهای ورودی رایگان در وضعیت ناقص است؛ صدور خودکار متوقف شد.');
      const [rows]=await connection.execute("SELECT code FROM campaign_codes WHERE campaign_entry_id=? AND status='active' ORDER BY id",[entryId]);
      codes=rows.map(row=>row.code);
    }
    await connection.execute("UPDATE campaign_entries SET status='eligible' WHERE id=? AND status='pending_profile'",[entryId]);
    await enqueueTelegramNotification({chatId:telegramUserId,text:'اطلاعات موردنیاز کمپین تکمیل شد. کدهای شما:\n'+codes.join('\n'),executor:connection});
    await connection.commit();
    return {issued:true,entryId,codes};
  }catch(error){await connection.rollback();throw error;}
  finally{connection.release();}
}

export async function issuePendingCodesForParticipant(telegramUserId,{database=pool}={}){
  const [rows]=await database.execute(
    "SELECT e.id entry_id,po.id order_id FROM campaign_entries e JOIN participants p ON p.id=e.participant_id LEFT JOIN payment_orders po ON po.campaign_entry_id=e.id AND po.status='approved' AND po.code_issuance_status='pending_profile' WHERE p.telegram_user_id=? AND (e.status='pending_profile' OR po.id IS NOT NULL) ORDER BY e.campaign_id,e.id,po.id",
    [String(telegramUserId)]
  );
  const results=[];
  for(const row of rows)results.push(await issueOnePendingEntry({entryId:Number(row.entry_id),orderId:row.order_id?Number(row.order_id):null,telegramUserId:String(telegramUserId),database}));
  return results;
}

export async function completeFirstProfileField({telegramUserId,field,value,expectedUpdateId,updateId,database=pool}={}){
  if(!Object.hasOwn(FIELD_COLUMNS,field))throw new TypeError('Profile field is not supported.');
  const expected=Number(expectedUpdateId),incoming=Number(updateId),userId=String(telegramUserId);
  if(!Number.isSafeInteger(expected)||!Number.isSafeInteger(incoming)||incoming<=expected)throw new TypeError('A newer Telegram update is required.');
  const normalized=field==='date_of_birth'?normalizeDateOfBirth(value):normalizeNationalId(value);
  const connection=await database.getConnection();
  try{
    await connection.beginTransaction();
    const [[participant]]=await connection.execute('SELECT id,(date_of_birth IS NOT NULL) AS has_date_of_birth,(national_id IS NOT NULL) AS has_national_id,status FROM participants WHERE telegram_user_id=? FOR UPDATE',[userId]);
    if(!participant)throw new Error('پروفایل کاربری پیدا نشد.');
    if(participant.status!=='active')throw new Error('حساب کاربری فعال نیست و امکان ثبت اطلاعات وجود ندارد.');
    const [[session]]=await connection.execute('SELECT step,last_update_id,updated_at FROM participant_profile_requirement_sessions WHERE telegram_user_id=? FOR UPDATE',[userId]);
    if(!session||session.step!==field||Number(session.last_update_id)!==expected||incoming<=Number(session.last_update_id)||!session.updated_at||Date.now()-new Date(session.updated_at).getTime()>24*60*60*1000)throw new Error('نشست ثبت اطلاعات تغییر کرده یا منقضی شده است؛ دوباره از حساب کاربری شروع کنید.');
    if(participant['has_'+field])throw new Error('این اطلاعات قبلاً ثبت شده است؛ برای اصلاح آن باید درخواست بررسی مدیر ثبت کنید.');
    if(field==='national_id'){
      const [updated]=await connection.execute('UPDATE participants SET national_id=?,national_id_hash=? WHERE id=? AND national_id IS NULL',[encryptNationalId(normalized),hashNationalId(normalized),participant.id]);
      if(!updated.affectedRows)throw new Error('این اطلاعات قبلاً ثبت شده است؛ برای اصلاح آن باید درخواست بررسی مدیر ثبت کنید.');
    }else{
      const [updated]=await connection.execute('UPDATE participants SET date_of_birth=? WHERE id=? AND date_of_birth IS NULL',[normalized,participant.id]);
      if(!updated.affectedRows)throw new Error('این اطلاعات قبلاً ثبت شده است؛ برای اصلاح آن باید درخواست بررسی مدیر ثبت کنید.');
    }
    const [removed]=await connection.execute('DELETE FROM participant_profile_requirement_sessions WHERE telegram_user_id=? AND step=? AND last_update_id=?',[userId,field,expected]);
    if(!removed.affectedRows)throw new Error('نشست ثبت اطلاعات هم‌زمان تغییر کرد؛ دوباره تلاش کنید.');
    await connection.commit();
  }catch(error){await connection.rollback();if(field==='national_id'&&error?.code==='ER_DUP_ENTRY')throw new Error('این کد ملی قبلاً در حساب دیگری ثبت شده است. برای بررسی با پشتیبانی تماس بگیرید.');throw error;}
  finally{connection.release();}
  const issuance=await issuePendingCodesForParticipant(userId,{database});
  return {field,issuance};
}
