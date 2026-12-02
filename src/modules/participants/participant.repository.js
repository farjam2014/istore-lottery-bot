import {pool} from '../../database/pool.js';
export async function findByTelegramId(id){const [r]=await pool.execute('SELECT id,telegram_user_id,telegram_username,full_name,phone,instagram_handle,status,privacy_consent_version,privacy_consent_at,created_at FROM participants WHERE telegram_user_id=? LIMIT 1',[String(id)]);return r[0]??null;}
export async function saveSession(id,step,payload,lastUpdateId){if(!Number.isSafeInteger(Number(lastUpdateId)))throw new TypeError('Telegram update ID is required to create a registration session.');const cursor=Number(lastUpdateId);await pool.execute('INSERT INTO telegram_user_sessions(telegram_user_id,step,payload,last_update_id) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),VALUES(step),step),payload=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),VALUES(payload),payload),updated_at=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),CURRENT_TIMESTAMP,updated_at),last_update_id=GREATEST(COALESCE(last_update_id,-1),VALUES(last_update_id))',[String(id),step,JSON.stringify(payload),cursor]);}

export async function acceptPrivacyConsentSession({telegramUserId,expectedLastUpdateId,updateId,version,acceptedAt=new Date()}={}){
  const id=String(telegramUserId??'').trim(),expected=Number(expectedLastUpdateId),cursor=Number(updateId),consentVersion=String(version??'');
  if(!/^\d+$/.test(id))throw new TypeError('Telegram user ID must be numeric.');
  if(!Number.isSafeInteger(expected)||expected< -1||!Number.isSafeInteger(cursor)||cursor<=expected)throw new TypeError('Privacy consent update cursor is invalid or stale.');
  if(!/^[A-Za-z0-9._-]{1,40}$/.test(consentVersion))throw new Error('تأیید اطلاعیه حریم خصوصی الزامی است.');
  const accepted=new Date(acceptedAt);
  if(!Number.isFinite(accepted.getTime()))throw new TypeError('Privacy consent timestamp must be valid.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[current]]=await c.execute('SELECT step,payload,last_update_id FROM telegram_user_sessions WHERE telegram_user_id=? FOR UPDATE',[id]);
    if(!current){
      if(expected!==-1)throw new Error('مرحله ثبت‌نام تغییر کرده یا این پیام قدیمی/تکراری است؛ لطفاً ثبت‌نام را دوباره باز کنید.');
      const payload={privacyConsentVersion:consentVersion,privacyConsentAt:accepted.toISOString()};
      await c.execute("INSERT INTO telegram_user_sessions(telegram_user_id,step,payload,last_update_id) VALUES(?,'awaiting_name',?,?)",[id,JSON.stringify(payload),cursor]);
      await c.commit();
      return {step:'awaiting_name',payload,lastUpdateId:cursor};
    }
    const currentCursor=current.last_update_id===null?-1:Number(current.last_update_id);
    if(currentCursor!==expected)throw new Error('مرحله ثبت‌نام تغییر کرده یا این پیام قدیمی/تکراری است؛ لطفاً ثبت‌نام را دوباره باز کنید.');
    if(!['awaiting_name','awaiting_phone','awaiting_instagram'].includes(current.step))throw new Error('این نشست در حال حاضر مرحله ثبت‌نام نیست.');
    const previous=typeof current.payload==='string'?JSON.parse(current.payload):current.payload||{};
    const sameVersion=previous.privacyConsentVersion===consentVersion;
    const priorAcceptedAt=previous.privacyConsentAt;
    const consentDate=sameVersion&&priorAcceptedAt?new Date(priorAcceptedAt):accepted;
    if(!Number.isFinite(consentDate.getTime()))throw new TypeError('Stored privacy consent timestamp is invalid.');
    const payload={...previous,privacyConsentVersion:consentVersion,privacyConsentAt:consentDate.toISOString()};
    const [updated]=await c.execute('UPDATE telegram_user_sessions SET payload=?,last_update_id=?,updated_at=CURRENT_TIMESTAMP WHERE telegram_user_id=? AND last_update_id <=> ?',[JSON.stringify(payload),cursor,id,current.last_update_id]);
    if(Number(updated?.affectedRows)!==1)throw new Error('مرحله ثبت‌نام هم‌زمان تغییر کرد؛ لطفاً ثبت‌نام را دوباره باز کنید.');
    await c.commit();
    return {step:current.step,payload,lastUpdateId:cursor};
  }catch(error){
    await c.rollback();
    if(error.code==='ER_DUP_ENTRY')throw new Error('نشست ثبت‌نام هم‌زمان تغییر کرد؛ لطفاً ثبت‌نام را دوباره باز کنید.');
    throw error;
  }finally{c.release();}
}

export async function advanceSession(id,expectedStep,step,payload,expectedLastUpdateId,updateId){const expected=Number(expectedLastUpdateId),cursor=Number(updateId);if(!Number.isSafeInteger(expected)||!Number.isSafeInteger(cursor)||cursor<=expected)throw new TypeError('Registration update cursor must be newer than the expected session cursor.');const [result]=await pool.execute('UPDATE telegram_user_sessions SET step=?,payload=?,last_update_id=?,updated_at=CURRENT_TIMESTAMP WHERE telegram_user_id=? AND step=? AND last_update_id=? AND last_update_id<?',[step,JSON.stringify(payload),cursor,String(id),expectedStep,expected,cursor]);if(!result.affectedRows)throw new Error('مرحله ثبت‌نام تغییر کرده یا این پیام قدیمی/تکراری است؛ لطفاً مرحله فعلی را دوباره باز کنید.');}
export async function getSession(id){const [r]=await pool.execute('SELECT step,payload,last_update_id FROM telegram_user_sessions WHERE telegram_user_id=?',[String(id)]);if(!r[0])return null;return {step:r[0].step,payload:typeof r[0].payload==='string'?JSON.parse(r[0].payload):r[0].payload,lastUpdateId:r[0].last_update_id===null?null:Number(r[0].last_update_id)};}
export async function clearSession(id,expectedLastUpdateId){
  if(expectedLastUpdateId===undefined){await pool.execute('DELETE FROM telegram_user_sessions WHERE telegram_user_id=?',[String(id)]);return true;}
  if(!Number.isSafeInteger(Number(expectedLastUpdateId)))return false;
  const [result]=await pool.execute('DELETE FROM telegram_user_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(id),Number(expectedLastUpdateId)]);
  return Number(result?.affectedRows)===1;
}
export async function clearSessionIfNewer(id,updateId){
  if(!Number.isSafeInteger(Number(updateId)))return false;
  const [result]=await pool.execute('DELETE FROM telegram_user_sessions WHERE telegram_user_id=? AND last_update_id IS NOT NULL AND last_update_id<?',[String(id),Number(updateId)]);
  return Number(result?.affectedRows)===1;
}
export async function updatePrivacyConsent(telegramUserId,version){await pool.execute('UPDATE participants SET privacy_consent_at=IF(privacy_consent_version<=>?,privacy_consent_at,UTC_TIMESTAMP()),privacy_consent_version=? WHERE telegram_user_id=?',[String(version),String(version),String(telegramUserId)]);}export async function createProfile({telegramUserId,username,fullName,phone,instagramHandle,privacyConsentVersion,privacyConsentAt}){
  let consentVersion=null,acceptedAt=null;
  if(privacyConsentVersion!==undefined&&privacyConsentVersion!==null){
    consentVersion=String(privacyConsentVersion);
    if(!/^[A-Za-z0-9._-]{1,40}$/.test(consentVersion))throw new Error('نسخه تأیید اطلاعیه حریم خصوصی معتبر نیست.');
    acceptedAt=privacyConsentAt instanceof Date?privacyConsentAt:new Date(privacyConsentAt);
    if(!Number.isFinite(acceptedAt.getTime()))throw new Error('زمان تأیید اطلاعیه حریم خصوصی معتبر نیست.');
  }
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    if(consentVersion){
      await c.execute('INSERT INTO participants(telegram_user_id,telegram_username,full_name,phone,instagram_handle,privacy_consent_version,privacy_consent_at) VALUES(?,?,?,?,?,?,?)',[String(telegramUserId),username||null,fullName,phone,instagramHandle,consentVersion,acceptedAt]);
    }else{
      await c.execute('INSERT INTO participants(telegram_user_id,telegram_username,full_name,phone,instagram_handle) VALUES(?,?,?,?,?)',[String(telegramUserId),username||null,fullName,phone,instagramHandle]);
    }
    await c.execute('DELETE FROM telegram_user_sessions WHERE telegram_user_id=?',[String(telegramUserId)]);
    const [rows]=await c.execute('SELECT id,telegram_user_id,telegram_username,full_name,phone,instagram_handle,status,privacy_consent_version,privacy_consent_at,created_at FROM participants WHERE telegram_user_id=?',[String(telegramUserId)]);
    await c.commit();return rows[0];
  }catch(error){
    await c.rollback();
    if(error.code==='ER_DUP_ENTRY'){
      const [rows]=await pool.execute('SELECT id,telegram_user_id,telegram_username,full_name,phone,instagram_handle,status,privacy_consent_version,privacy_consent_at,created_at FROM participants WHERE telegram_user_id=?',[String(telegramUserId)]);
      if(rows[0]){
        if(consentVersion){
          await updatePrivacyConsent(String(telegramUserId),consentVersion,acceptedAt);
          const [updated]=await pool.execute('SELECT id,telegram_user_id,telegram_username,full_name,phone,instagram_handle,status,privacy_consent_version,privacy_consent_at,created_at FROM participants WHERE telegram_user_id=?',[String(telegramUserId)]);
          return updated[0];
        }
        return rows[0];
      }
      throw new Error('اطلاعات ثبت‌نام با یک حساب دیگر تداخل دارد؛ با پشتیبانی تماس بگیرید.');
    }
    throw error;
  }finally{c.release();}
}


export async function completeProfileFromSession({telegramUserId,username,fullName,phone,instagramHandle,expectedLastUpdateId,updateId}){
  const expected=Number(expectedLastUpdateId),incoming=Number(updateId),userId=String(telegramUserId);
  if(!Number.isSafeInteger(expected)||!Number.isSafeInteger(incoming)||incoming<=expected)throw new TypeError('A newer Telegram update and the expected registration cursor are required.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[session]]=await c.execute('SELECT step,payload,last_update_id FROM telegram_user_sessions WHERE telegram_user_id=? FOR UPDATE',[userId]);
    if(!session){
      const [existing]=await c.execute('SELECT id,telegram_user_id,telegram_username,full_name,phone,instagram_handle,status,privacy_consent_version,privacy_consent_at,created_at FROM participants WHERE telegram_user_id=?',[userId]);
      if(existing[0]){await c.commit();return existing[0];}
      throw new Error('مرحله ثبت‌نام تغییر کرده یا این پیام قدیمی/تکراری است؛ لطفاً ثبت‌نام را دوباره باز کنید.');
    }
    const cursor=session.last_update_id===null?null:Number(session.last_update_id);
    if(session.step!=='awaiting_instagram'||cursor!==expected||incoming<=cursor)throw new Error('مرحله ثبت‌نام تغییر کرده یا این پیام قدیمی/تکراری است؛ لطفاً مرحله فعلی را دوباره باز کنید.');
    const payload=typeof session.payload==='string'?JSON.parse(session.payload):session.payload||{};
    const consentVersion=payload.privacyConsentVersion===undefined||payload.privacyConsentVersion===null?null:String(payload.privacyConsentVersion);
    let acceptedAt=null;
    if(consentVersion!==null){
      if(!/^[A-Za-z0-9._-]{1,40}$/.test(consentVersion))throw new Error('نسخه تأیید اطلاعیه حریم خصوصی معتبر نیست.');
      acceptedAt=new Date(payload.privacyConsentAt);
      if(!Number.isFinite(acceptedAt.getTime()))throw new Error('زمان تأیید اطلاعیه حریم خصوصی معتبر نیست.');
      await c.execute('INSERT INTO participants(telegram_user_id,telegram_username,full_name,phone,instagram_handle,privacy_consent_version,privacy_consent_at) VALUES(?,?,?,?,?,?,?)',[userId,username||null,fullName,phone,instagramHandle,consentVersion,acceptedAt]);
    }else{
      await c.execute('INSERT INTO participants(telegram_user_id,telegram_username,full_name,phone,instagram_handle) VALUES(?,?,?,?,?)',[userId,username||null,fullName,phone,instagramHandle]);
    }
    const [removed]=await c.execute('DELETE FROM telegram_user_sessions WHERE telegram_user_id=? AND last_update_id=?',[userId,expected]);
    if(Number(removed?.affectedRows)!==1)throw new Error('نشست ثبت‌نام هم‌زمان تغییر کرد؛ لطفاً ثبت‌نام را دوباره باز کنید.');
    const [rows]=await c.execute('SELECT id,telegram_user_id,telegram_username,full_name,phone,instagram_handle,status,privacy_consent_version,privacy_consent_at,created_at FROM participants WHERE telegram_user_id=?',[userId]);
    await c.commit();
    return rows[0];
  }catch(error){
    await c.rollback();
    if(error.code==='ER_DUP_ENTRY'){
      const [existing]=await pool.execute('SELECT id,telegram_user_id,telegram_username,full_name,phone,instagram_handle,status,privacy_consent_version,privacy_consent_at,created_at FROM participants WHERE telegram_user_id=?',[userId]);
      if(existing[0])return existing[0];
      throw new Error('اطلاعات ثبت‌نام با یک حساب دیگر تداخل دارد؛ با پشتیبانی تماس بگیرید.');
    }
    throw error;
  }finally{c.release();}
}
