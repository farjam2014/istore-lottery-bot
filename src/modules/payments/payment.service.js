import {randomBytes} from 'node:crypto';
import {pool} from '../../database/pool.js';
import {enqueueTelegramNotification} from '../notifications/outbox.service.js';
import {getCorrelationId} from '../../shared/request-context.js';
import {getDefaultPaymentCard,createPaymentCard,updatePaymentCard} from './bank-card.service.js';
import {normalizeAdminIds} from './admin-recipients.js';
import {issueCampaignCodes,normalizeRequestedCodeCount,assertCampaignCodeCapacity} from '../codes/code-issuance.service.js';
import {assertCampaignChannelMembership} from '../campaigns/campaign-membership.service.js';
import {missingRequiredProfileFields,profileFieldLabel} from '../participants/profile-requirements.service.js';
export async function getPaymentSettings(){return getDefaultPaymentCard();}
export async function updatePaymentSettings({bankName,cardNumber,cardHolder,instructions,adminId}){const current=await getDefaultPaymentCard();if(current)return updatePaymentCard(current.id,{bankName,cardNumber,cardHolder,instructions},adminId);return createPaymentCard({bankName,cardNumber,cardHolder,instructions},adminId);}
const makePaymentReference=()=> 'ISTPAY-'+randomBytes(8).toString('hex').toUpperCase();
async function getCampaignCodeCapacityUsage(connection,campaignId){
  const [[issued]]=await connection.execute("SELECT COUNT(*) AS total FROM campaign_codes WHERE campaign_id=?",[campaignId]);
  const [[reserved]]=await connection.execute("SELECT COALESCE(SUM(o.requested_code_count),0) AS total FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id WHERE e.campaign_id=? AND (o.status='under_review' OR (o.status IN ('awaiting_receipt','rejected') AND o.expires_at>UTC_TIMESTAMP()) OR (o.status='approved' AND o.code_issuance_status='pending_profile'))",[campaignId]);
  return Number(issued.total)+Number(reserved.total);
}

export async function getUserCampaignCodeAllowance({telegramUserId,campaignId}){
  const [[campaign]] = await pool.execute("SELECT codes_per_entry FROM campaigns WHERE id=?",[campaignId]);
  const [[participant]] = await pool.execute("SELECT id FROM participants WHERE telegram_user_id=? AND status='active'",[String(telegramUserId)]);
  if(!campaign||!participant)return {max:0,issued:0,reserved:0,remaining:0};
  const max=normalizeRequestedCodeCount(campaign.codes_per_entry);
  const [[entry]] = await pool.execute("SELECT id FROM campaign_entries WHERE campaign_id=? AND participant_id=?",[campaignId,participant.id]);
  if(!entry)return {max,issued:0,reserved:0,remaining:max};
  const [[issued]] = await pool.execute("SELECT COUNT(*) total FROM campaign_codes WHERE campaign_entry_id=?",[entry.id]);
  const [[reserved]] = await pool.execute("SELECT COALESCE(SUM(requested_code_count),0) total FROM payment_orders WHERE campaign_entry_id=? AND (status='under_review' OR (status IN ('awaiting_receipt','rejected') AND expires_at>UTC_TIMESTAMP()) OR (status='approved' AND code_issuance_status='pending_profile'))",[entry.id]);
  const i=Number(issued.total),r=Number(reserved.total);return {max,issued:i,reserved:r,remaining:Math.max(0,max-i-r)};
}
export async function createOrGetOrder({telegramUserId,campaignId,requestedCodeCount=1}){
  const requested=normalizeRequestedCodeCount(requestedCodeCount);
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[ca]]=await c.execute("SELECT id,title,status,participation_type,entry_price,capacity,codes_per_entry,code_generation_mode,require_date_of_birth,require_national_id,starts_at,ends_at,(starts_at IS NOT NULL AND starts_at>UTC_TIMESTAMP()) AS not_started,(ends_at IS NOT NULL AND ends_at<=UTC_TIMESTAMP()) AS already_ended FROM campaigns WHERE id=? FOR UPDATE",[campaignId]);
    if(!ca||ca.status!=='open'||ca.participation_type!=='paid'||Number(ca.entry_price)<1)throw Error('کمپین پولی در حال حاضر قابل سفارش نیست.');
    const maxCount=normalizeRequestedCodeCount(ca.codes_per_entry);
    if(requested>maxCount)throw Error('تعداد کد درخواستی از سقف مجاز این کمپین بیشتر است.');
    const [[p]]=await c.execute("SELECT * FROM participants WHERE telegram_user_id=? AND status='active' FOR UPDATE",[String(telegramUserId)]);
    if(!p)throw Error('حساب کاربری فعال پیدا نشد.');
    if(Number(ca.not_started)===1)throw Error('زمان شروع کمپین هنوز نرسیده است.');
    if(Number(ca.already_ended)===1)throw Error('مهلت کمپین تمام شده است.');
    const s=await getDefaultPaymentCard(c,{lock:true});
    if(!s)throw Error('اطلاعات واریز هنوز توسط مدیریت ثبت نشده است.');
    const [[e]]=await c.execute('SELECT id,status,required_profile_fields FROM campaign_entries WHERE campaign_id=? AND participant_id=? FOR UPDATE',[campaignId,p.id]);
    let eid=e?.id;
    if(!e){
      const snapshot={telegram_user_id:String(p.telegram_user_id),telegram_username:p.telegram_username,full_name:p.full_name,phone:p.phone,instagram_handle:p.instagram_handle};
      const requirements={date_of_birth:Boolean(ca.require_date_of_birth),national_id:Boolean(ca.require_national_id)};
      const [ins]=await c.execute("INSERT INTO campaign_entries(campaign_id,participant_id,profile_snapshot,required_profile_fields,status) VALUES(?,?,?,?,'pending_payment')",[campaignId,p.id,JSON.stringify(snapshot),JSON.stringify(requirements)]);
      eid=ins.insertId;
    }else if(e.status==='cancelled'){
      await c.execute("UPDATE campaign_entries SET status='pending_payment' WHERE id=?",[eid]);
    }else if(!['pending_payment','eligible','pending_profile'].includes(e.status))throw Error('وضعیت شرکت‌کننده اجازه سفارش نمی‌دهد.');
    let [[o]]=await c.execute("SELECT id,payment_reference,amount,currency,status,code_issuance_status,requested_code_count,expires_at,(expires_at IS NOT NULL AND expires_at<=UTC_TIMESTAMP()) AS is_expired,bank_name,card_number,card_holder,payment_instructions,card_poster_file_id FROM payment_orders WHERE campaign_entry_id=? ORDER BY id DESC LIMIT 1 FOR UPDATE",[eid]);
    if(o&&Number(o.is_expired)===1&&['awaiting_receipt','rejected'].includes(o.status)){
      await c.execute("UPDATE payment_orders SET status='expired' WHERE id=?",[o.id]);
      await c.execute("UPDATE campaign_entries SET status='cancelled' WHERE id=? AND status='pending_payment'",[eid]);
      o=null;
    }
    if(o?.status==='approved'&&['pending_profile','not_applicable'].includes(o.code_issuance_status)){await c.commit();return {paid:true,codePending:o.code_issuance_status==='pending_profile',order:o,campaignTitle:ca.title};}
    if(o?.status==='under_review')throw Error('رسید سفارش قبلی در حال بررسی است؛ تا تعیین نتیجه امکان تغییر تعداد کد وجود ندارد.');
    if(o&&['awaiting_receipt','rejected'].includes(o.status)&&Number(o.requested_code_count)===requested){
      await c.commit();
      return {paid:false,order:o,campaignTitle:ca.title};
    }
    if(o&&['awaiting_receipt','rejected'].includes(o.status)){
      await c.execute("UPDATE payment_orders SET status='cancelled' WHERE id=?",[o.id]);
      o=null;
    }
    if(o&&['cancelled','expired','approved'].includes(o.status))o=null;
    await c.execute("UPDATE campaign_entries SET status='pending_payment' WHERE id=? AND status='cancelled'",[eid]);
    const [[personIssued]]=await c.execute("SELECT COUNT(*) total FROM campaign_codes WHERE campaign_entry_id=?",[eid]);
    const [[personReserved]]=await c.execute("SELECT COALESCE(SUM(requested_code_count),0) total FROM payment_orders WHERE campaign_entry_id=? AND (status='under_review' OR (status IN ('awaiting_receipt','rejected') AND expires_at>UTC_TIMESTAMP()) OR (status='approved' AND code_issuance_status='pending_profile'))",[eid]);
    const remaining=maxCount-Number(personIssued.total)-Number(personReserved.total);
    if(requested>remaining)throw Error('تعداد کد درخواستی از سقف باقی‌مانده شما بیشتر است. کدهای صادرشده و سفارش‌های فعال در سقف مجاز محاسبه می‌شوند.');
    const used=await getCampaignCodeCapacityUsage(c,campaignId);
    assertCampaignCodeCapacity(ca.code_generation_mode,used+requested);
    if(ca.capacity!==null&&used+requested>Number(ca.capacity))throw Error('ظرفیت باقی‌مانده کمپین برای این تعداد کد کافی نیست. ظرفیت بر اساس تعداد کد محاسبه می‌شود.');
    const reference=makePaymentReference();
    const totalAmount=Number(ca.entry_price)*requested;
    if(!Number.isSafeInteger(totalAmount))throw Error('مبلغ سفارش از محدوده مجاز خارج است.');
    const [ins]=await c.execute("INSERT INTO payment_orders(campaign_entry_id,payment_reference,amount,requested_code_count,currency,status,expires_at,bank_name,card_number,card_holder,payment_instructions,card_poster_file_id) VALUES(?,?,?,?,'IRR','awaiting_receipt',DATE_ADD(UTC_TIMESTAMP(),INTERVAL 24 HOUR),?,?,?,?,?)",[eid,reference,totalAmount,requested,s.bank_name,s.card_number,s.card_holder,s.instructions,s.poster_file_id]);
    o={id:ins.insertId,payment_reference:reference,amount:totalAmount,requested_code_count:requested,currency:'IRR',status:'awaiting_receipt',bank_name:s.bank_name,card_number:s.card_number,card_holder:s.card_holder,payment_instructions:s.instructions,card_poster_file_id:s.poster_file_id};
    await c.commit();
    return {paid:false,order:o,campaignTitle:ca.title};
  }catch(e){await c.rollback();throw e;}finally{c.release();}
}const RETRYABLE_RECEIPT_DB_ERROR_CODES=new Set([
  'ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT','ER_CON_COUNT_ERROR','ER_QUERY_TIMEOUT',
  'PROTOCOL_CONNECTION_LOST','PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR','PROTOCOL_SEQUENCE_TIMEOUT',
  'ECONNRESET','ECONNREFUSED','ECONNABORTED','ETIMEDOUT','EPIPE','POOL_ENQUEUELIMIT'
]);
export function isRetryablePaymentReceiptError(error){
  return RETRYABLE_RECEIPT_DB_ERROR_CODES.has(String(error?.code||''));
}
export async function submitReceipt({telegramUserId,orderId,fileId,fileUniqueId,note='',adminIds=[],sessionCursor=null,database=pool}){
  const c=await database.getConnection();
  try{
    await c.beginTransaction();
    let expectedSessionUpdateId=null;
    if(sessionCursor){
      const expected=Number(sessionCursor.expectedLastUpdateId),incoming=Number(sessionCursor.updateId);
      if(!Number.isSafeInteger(expected)||!Number.isSafeInteger(incoming)||incoming<=expected){
        const error=new Error('نشست ارسال رسید منقضی شده یا تغییر کرده است.');error.code='PAYMENT_RECEIPT_SESSION_STALE';throw error;
      }
      const [[session]]=await c.execute("SELECT step,payload,last_update_id FROM telegram_user_sessions WHERE telegram_user_id=? FOR UPDATE",[String(telegramUserId)]);
      const payload=session?(typeof session.payload==='string'?JSON.parse(session.payload):session.payload):null;
      if(!session||session.step!=='awaiting_payment_receipt'||Number(session.last_update_id)!==expected||String(payload?.orderId)!==String(orderId)){
        const error=new Error('نشست ارسال رسید منقضی شده یا تغییر کرده است.');error.code='PAYMENT_RECEIPT_SESSION_STALE';throw error;
      }
      expectedSessionUpdateId=expected;
    }const [[campaignReference]]=await c.execute('SELECT e.campaign_id FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id WHERE o.id=?',[orderId]);if(!campaignReference)throw Error('سفارش معتبر پیدا نشد.');const [[campaignLock]]=await c.execute('SELECT id FROM campaigns WHERE id=? FOR UPDATE',[campaignReference.campaign_id]);if(!campaignLock)throw Error('کمپین سفارش پیدا نشد.');const [[o]]=await c.execute('SELECT o.id,o.status,o.expires_at,(o.expires_at IS NOT NULL AND o.expires_at<=UTC_TIMESTAMP()) AS is_expired,o.payment_reference,o.amount,o.requested_code_count,c.title campaign_title,p.telegram_user_id,p.full_name,p.phone FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id JOIN campaigns c ON c.id=e.campaign_id JOIN participants p ON p.id=e.participant_id WHERE o.id=? FOR UPDATE',[orderId]);if(!o||String(o.telegram_user_id)!==String(telegramUserId))throw Error('سفارش معتبر پیدا نشد.');const [d]=await c.execute('SELECT id FROM payment_receipts WHERE telegram_file_unique_id=?',[String(fileUniqueId)]);if(d.length)throw Error('این تصویر رسید قبلاً ارسال شده است.');if(!['awaiting_receipt','rejected'].includes(o.status))throw Error('این سفارش در وضعیت ارسال رسید نیست.');if(Number(o.is_expired)===1)throw Error('مهلت سفارش تمام شده است؛ با پشتیبانی تماس بگیرید.');const [r]=await c.execute("INSERT INTO payment_receipts(order_id,telegram_file_id,telegram_file_unique_id,note,status) VALUES(?,?,?,?,'submitted')",[orderId,fileId,String(fileUniqueId),String(note).slice(0,500)]);await c.execute("UPDATE payment_orders SET status='under_review' WHERE id=?",[orderId]);await c.execute('INSERT INTO payment_events(order_id,actor_telegram_id,correlation_id,event_type,details) VALUES(?,?,?,?,?)',[orderId,String(telegramUserId),getCorrelationId(),'receipt_submitted',JSON.stringify({receiptId:r.insertId})]);const [financeAdmins]=await c.execute("SELECT telegram_user_id FROM admin_users WHERE is_active=1 AND role IN ('super_admin','finance_manager')");const recipients=new Set([...normalizeAdminIds(adminIds),...financeAdmins.map(x=>String(x.telegram_user_id))]);const caption='رسید #'+r.insertId+' | سفارش #'+orderId+'\nشناسه پرداخت: '+o.payment_reference+'\nکمپین: '+o.campaign_title+'\nمبلغ: '+Number(o.amount||0).toLocaleString('fa-IR')+' ریال\nتعداد کد: '+Number(o.requested_code_count||1)+'\nکاربر: '+(o.full_name||'—')+'\nموبایل: '+(o.phone||'—')+'\nیادداشت: '+(String(note||'').trim()||'—');for(const chatId of recipients)await enqueueTelegramNotification({chatId,text:'رسید جدید برای سفارش #'+orderId+' دریافت شد.',photo:fileId,caption,options:{reply_markup:{inline_keyboard:[[{text:'تأیید پرداخت',callback_data:'payment:approve:'+r.insertId}],[{text:'رد رسید',callback_data:'payment:reject:'+r.insertId}]]}},executor:c});if(expectedSessionUpdateId!==null){const [consumed]=await c.execute("DELETE FROM telegram_user_sessions WHERE telegram_user_id=? AND step='awaiting_payment_receipt' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.orderId'))=? AND last_update_id=?",[String(telegramUserId),String(orderId),expectedSessionUpdateId]);if(!consumed.affectedRows){const error=new Error('نشست ارسال رسید در حین ثبت تغییر کرده است.');error.code='PAYMENT_RECEIPT_SESSION_STALE';throw error;}}await c.commit();return {receiptId:r.insertId,adminNotificationsQueued:recipients.size};}catch(e){try{await c.rollback();}catch{}if(e.code==='ER_DUP_ENTRY')throw Error('این رسید قبلاً ثبت شده است.');throw e;}finally{c.release();}}
export async function listPendingReceipts(){const [r]=await pool.execute("SELECT pr.id receipt_id,pr.order_id,pr.telegram_file_id,pr.note,o.payment_reference,o.amount,o.requested_code_count,c.title campaign_title,p.telegram_user_id,p.full_name,p.phone FROM payment_receipts pr JOIN payment_orders o ON o.id=pr.order_id JOIN campaign_entries e ON e.id=o.campaign_entry_id JOIN campaigns c ON c.id=e.campaign_id JOIN participants p ON p.id=e.participant_id WHERE pr.status='submitted' AND o.status='under_review' ORDER BY pr.created_at LIMIT 30");return r;}
export async function reviewReceipt({adminId,receiptId,decision,reason='',telegram}){
  if(!['approve','reject'].includes(decision))throw Error('تصمیم نامعتبر است.');
  if(decision==='reject'&&!String(reason).trim())throw Error('دلیل رد رسید الزامی است.');
  let newlyIssuedCodes=[],missingFields=[];
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[receiptReference]]=await c.execute('SELECT e.campaign_id FROM payment_receipts pr JOIN payment_orders o ON o.id=pr.order_id JOIN campaign_entries e ON e.id=o.campaign_entry_id WHERE pr.id=?',[receiptId]);
    if(!receiptReference)throw Error('این رسید پیدا نشد.');
    const [[campaignLock]]=await c.execute('SELECT id,status FROM campaigns WHERE id=? FOR UPDATE',[receiptReference.campaign_id]);
    if(!campaignLock)throw Error('کمپین رسید پیدا نشد.');
    const [[r]]=await c.execute(
      "SELECT pr.id receipt_id,pr.order_id,pr.status receipt_status,o.status order_status,o.campaign_entry_id,e.campaign_id,e.status entry_status,e.required_profile_fields,o.requested_code_count,p.telegram_user_id,(p.date_of_birth IS NOT NULL) AS date_of_birth,(p.national_id IS NOT NULL) AS national_id,ca.status AS campaign_status,(SELECT COUNT(*) FROM campaign_draws cd WHERE cd.campaign_id=ca.id AND cd.status IN ('prepared','completed')) AS locked_draw_count FROM payment_receipts pr JOIN payment_orders o ON o.id=pr.order_id JOIN campaign_entries e ON e.id=o.campaign_entry_id JOIN participants p ON p.id=e.participant_id JOIN campaigns ca ON ca.id=e.campaign_id WHERE pr.id=? FOR UPDATE",
      [receiptId]
    );
    if(!r||r.receipt_status!=='submitted'||r.order_status!=='under_review')throw Error('این رسید قبلاً بررسی شده یا در صف بررسی نیست.');
    let notificationText='';
    let notificationOptions={};
    if(decision==='approve'){
      if(Number(r.locked_draw_count)>0||r.campaign_status==='drawn')throw Error('پس از آماده‌سازی یا تکمیل قرعه‌کشی، تأیید پرداخت و صدور کد جدید برای این کمپین مجاز نیست.');
      if(!['pending_payment','eligible','pending_profile'].includes(r.entry_status))throw Error('وضعیت ورودی با تأیید پرداخت سازگار نیست.');
      await assertCampaignChannelMembership({telegram,telegramUserId:r.telegram_user_id,executor:c});
      await c.execute("UPDATE payment_receipts SET status='approved',reviewed_by=?,reviewed_at=UTC_TIMESTAMP() WHERE id=?",[String(adminId),receiptId]);
      await c.execute("UPDATE payment_receipts SET status='rejected',reviewed_by=?,reviewed_at=UTC_TIMESTAMP(),review_note='رسید دیگری برای این سفارش تأیید شد' WHERE order_id=? AND id<>? AND status='submitted'",[String(adminId),r.order_id,receiptId]);
      await c.execute("UPDATE payment_orders SET status='approved',code_issuance_status='pending_profile',approved_by=?,approved_at=UTC_TIMESTAMP(),rejection_reason=NULL WHERE id=?",[String(adminId),r.order_id]);
      missingFields=missingRequiredProfileFields({date_of_birth:r.date_of_birth,national_id:r.national_id},r.required_profile_fields);
      const target=normalizeRequestedCodeCount(r.requested_code_count);
      if(missingFields.length){
        await c.execute("UPDATE campaign_entries SET status=IF(status='eligible','eligible','pending_profile') WHERE id=?",[r.campaign_entry_id]);
        notificationText='پرداخت سفارش #'+r.order_id+' تأیید شد. برای صدور کد قرعه‌کشی، ثبت اطلاعات زیر لازم است:\n'+missingFields.map(profileFieldLabel).join('، ')+'\nاز دکمه زیر اطلاعات را ثبت کنید؛ یا بعداً از بخش «حساب کاربری» تکمیل کنید.';
        const rows=missingFields.map(field=>[{text:'ثبت '+profileFieldLabel(field),callback_data:'profile:complete:'+field}]);
        rows.push([{text:'🏠 منوی اصلی',callback_data:'user:home'}]);
        notificationOptions={reply_markup:{inline_keyboard:rows}};
      }else{
        await c.execute("UPDATE campaign_entries SET status='eligible' WHERE id=?",[r.campaign_entry_id]);
        newlyIssuedCodes=await issueCampaignCodes(c,r.campaign_entry_id,r.campaign_id,target,r.order_id);
        await c.execute("UPDATE payment_orders SET code_issuance_status='issued' WHERE id=?",[r.order_id]);
        notificationText='پرداخت سفارش #'+r.order_id+' تأیید شد.\nکدهای همین سفارش:\n'+newlyIssuedCodes.join('\n');
      }
    }else{
      await c.execute("UPDATE payment_receipts SET status='rejected',reviewed_by=?,reviewed_at=UTC_TIMESTAMP(),review_note=? WHERE id=?",[String(adminId),String(reason).trim().slice(0,500),receiptId]);
      await c.execute("UPDATE payment_orders SET status='rejected',rejection_reason=?,expires_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 24 HOUR) WHERE id=?",[String(reason).trim().slice(0,500),r.order_id]);
      notificationText='رسید پرداخت سفارش #'+r.order_id+' رد شد.\nدلیل: '+String(reason).trim().slice(0,500)+'\nدر صورت امکان، رسید صحیح را دوباره ارسال کنید.';
    }
    await c.execute('INSERT INTO payment_events(order_id,actor_telegram_id,event_type,details) VALUES(?,?,?,?)',[
      r.order_id,String(adminId),decision==='approve'?'payment_approved':'payment_rejected',
      JSON.stringify({receiptId})
    ]);
    await c.execute('INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',[
      String(adminId),getCorrelationId(),decision==='approve'?'payment.approved':'payment.rejected','payment_order',r.order_id,JSON.stringify({receiptId})
    ]);
    const [[owner]]=await c.execute('SELECT p.telegram_user_id FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id JOIN participants p ON p.id=e.participant_id WHERE o.id=?',[r.order_id]);
    await enqueueTelegramNotification({chatId:owner.telegram_user_id,text:notificationText,options:notificationOptions,executor:c});
    await c.commit();
    return {orderId:r.order_id,entryId:r.campaign_entry_id,telegramUserId:String(owner.telegram_user_id),pendingProfile:decision==='approve'&&missingFields.length>0,missingFields,codes:newlyIssuedCodes};
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}
export async function expirePendingOrders({limit=100}={}){
  const boundedLimit=Math.max(1,Math.min(500,Number(limit)||100));
  const [candidates]=await pool.execute("SELECT o.id,e.campaign_id FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id WHERE o.status IN ('awaiting_receipt','rejected') AND o.expires_at<=UTC_TIMESTAMP() ORDER BY o.expires_at LIMIT ?",[boundedLimit]);
  let expiredCount=0;
  for(const candidate of candidates){
    const c=await pool.getConnection();
    try{
      await c.beginTransaction();
      await c.execute('SELECT id FROM campaigns WHERE id=? FOR UPDATE',[candidate.campaign_id]);
      const [[order]]=await c.execute("SELECT id,campaign_entry_id,status,expires_at,(expires_at IS NOT NULL AND expires_at<=UTC_TIMESTAMP()) AS is_expired FROM payment_orders WHERE id=? FOR UPDATE",[candidate.id]);
      if(!order||!['awaiting_receipt','rejected'].includes(order.status)||Number(order.is_expired)!==1){
        await c.commit();
        continue;
      }
      await c.execute("UPDATE payment_orders SET status='expired' WHERE id=? AND status IN ('awaiting_receipt','rejected')",[order.id]);
      await c.execute("UPDATE campaign_entries SET status='cancelled' WHERE id=? AND status='pending_payment'",[order.campaign_entry_id]);
      await c.execute("INSERT INTO payment_events(order_id,actor_telegram_id,event_type,details) VALUES(?,0,'order_expired',JSON_OBJECT('reason','24h timeout'))",[order.id]);
      const [[owner]]=await c.execute('SELECT p.telegram_user_id FROM campaign_entries e JOIN participants p ON p.id=e.participant_id WHERE e.id=?',[order.campaign_entry_id]);
      if(owner)await c.execute("INSERT INTO telegram_notification_outbox(chat_id,payload,status) VALUES(?,?,'pending')",[String(owner.telegram_user_id),JSON.stringify({text:'مهلت ۲۴ ساعته سفارش شما به پایان رسید و ظرفیت رزروشده آزاد شد. در صورت بازبودن کمپین می‌توانید دوباره اقدام کنید.'})]);
      await c.commit();
      expiredCount++;
    }catch(error){
      await c.rollback();
      throw error;
    }finally{
      c.release();
    }
  }
  return expiredCount;
}export async function listUserOrders(uid,limit=8,offset=0){const safeLimit=Math.max(1,Math.min(20,Number(limit)||8)),safeOffset=Math.max(0,Number(offset)||0);const [r]=await pool.execute("SELECT o.id,o.payment_reference,o.amount,o.requested_code_count,o.currency,o.status,o.created_at,o.expires_at,o.rejection_reason,c.title campaign_title FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id JOIN campaigns c ON c.id=e.campaign_id JOIN participants p ON p.id=e.participant_id WHERE p.telegram_user_id=? ORDER BY o.id DESC LIMIT ? OFFSET ?",[String(uid),safeLimit,safeOffset]);return r;}
export async function countUserOrders(uid){const [[r]]=await pool.execute('SELECT COUNT(*) total FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id JOIN participants p ON p.id=e.participant_id WHERE p.telegram_user_id=?',[String(uid)]);return Number(r.total||0);}
export async function getUserOrder(id,uid){const [r]=await pool.execute('SELECT o.id,o.payment_reference,o.amount,o.requested_code_count,o.status,o.expires_at,(o.expires_at IS NOT NULL AND o.expires_at<=UTC_TIMESTAMP()) AS is_expired,o.bank_name,o.card_number,o.card_holder,o.payment_instructions,o.card_poster_file_id,c.title campaign_title FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id JOIN campaigns c ON c.id=e.campaign_id JOIN participants p ON p.id=e.participant_id WHERE o.id=? AND p.telegram_user_id=?',[id,String(uid)]);return r[0]??null;}

export async function recordPaymentCardDelivery({telegramUserId,orderId}){
  const [[order]]=await pool.execute(
    'SELECT o.id,o.bank_name,o.card_number,o.card_holder,p.telegram_user_id FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id JOIN participants p ON p.id=e.participant_id WHERE o.id=?',
    [orderId]
  );
  if(!order||String(order.telegram_user_id)!==String(telegramUserId))throw new Error('سفارش معتبر برای ثبت تاریخچه اطلاعات کارت پیدا نشد.');
  await pool.execute(
    'INSERT INTO payment_events(order_id,actor_telegram_id,correlation_id,event_type,details) VALUES(?,?,?,?,?)',
    [orderId,String(telegramUserId),getCorrelationId(),'bank_details_presented',JSON.stringify({
      bankName:order.bank_name,
      cardLast4:String(order.card_number||'').slice(-4)
    })]
  );
}
