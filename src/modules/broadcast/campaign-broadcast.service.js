import {pool} from '../../database/pool.js';
import {getCorrelationId} from '../../shared/request-context.js';
import {parseUtcDateTime} from '../../shared/datetime.js';

export const CAMPAIGN_AUDIENCE_LABELS=Object.freeze({
  all_participants:'تمام شرکت‌کنندگان واجد شرایط',
  winners:'فقط برندگان',
  non_winners:'فقط غیر برندگان',
  codes_issued:'دریافت‌کنندگان کد قرعه‌کشی',
  payment_approved:'دارندگان پرداخت تأییدشده',
  payment_pending:'سفارش‌های نیازمند تکمیل پرداخت',
  discount_issued:'دارندگان کد تخفیف',
  discount_unused:'کدهای تخفیف استفاده‌نشده'
});

const SCOPE_PREDICATES={
  all_participants:'1=1',
  winners:'EXISTS (SELECT 1 FROM draw_winners w WHERE w.campaign_id=e.campaign_id AND w.participant_id=e.participant_id)',
  non_winners:'NOT EXISTS (SELECT 1 FROM draw_winners w WHERE w.campaign_id=e.campaign_id AND w.participant_id=e.participant_id)',
  codes_issued:"EXISTS (SELECT 1 FROM campaign_codes cc WHERE cc.campaign_entry_id=e.id AND cc.status='active')",
  payment_approved:"EXISTS (SELECT 1 FROM payment_orders po WHERE po.campaign_entry_id=e.id AND po.status='approved')",
  payment_pending:"EXISTS (SELECT 1 FROM payment_orders po WHERE po.campaign_entry_id=e.id AND po.status IN ('awaiting_receipt','under_review','rejected'))",
  discount_issued:"EXISTS (SELECT 1 FROM campaign_discount_codes dc WHERE dc.campaign_id=e.campaign_id AND dc.participant_id=e.participant_id)",
  discount_unused:"EXISTS (SELECT 1 FROM campaign_discount_codes dc WHERE dc.campaign_id=e.campaign_id AND dc.participant_id=e.participant_id AND dc.status='issued')"
};

function actor(value){
  const id=String(value??'');
  if(!/^\d{5,20}$/.test(id))throw new TypeError('شناسه مدیر معتبر نیست.');
  return id;
}
function validSource(sourceChatId,sourceMessageId){
  const chat=String(sourceChatId??''),message=Number(sourceMessageId);
  if(!/^-?\d{1,20}$/.test(chat)||!Number.isSafeInteger(message)||message<1)throw new TypeError('پیام منبع معتبر نیست.');
  return {chat,message};
}
function normalizeScheduledAt(value){
  if(value===null||value===undefined||value==='')return null;
  const date=parseUtcDateTime(value);
  const timestamp=date.getTime();
  if(timestamp<=Date.now())throw new Error('زمان ارسال باید در آینده باشد.');
  if(timestamp>Date.now()+90*86400000)throw new Error('زمان‌بندی حداکثر تا ۹۰ روز آینده مجاز است.');
  const pad=n=>String(n).padStart(2,'0');
  return date.getUTCFullYear()+'-'+pad(date.getUTCMonth()+1)+'-'+pad(date.getUTCDate())+' '+pad(date.getUTCHours())+':'+pad(date.getUTCMinutes())+':'+pad(date.getUTCSeconds());
}

export async function previewCampaignAudience({campaignId,audienceScope}={}){
  const predicate=SCOPE_PREDICATES[audienceScope];
  if(!predicate)throw new TypeError('گروه مخاطبان معتبر نیست.');
  const [[campaign]]=await pool.execute('SELECT id,title,status FROM campaigns WHERE id=?',[campaignId]);
  if(!campaign||!['open','paused','closed','drawn','archived'].includes(campaign.status))throw new Error('کمپین برای انتخاب مخاطب در دسترس نیست.');
  if(['winners','non_winners'].includes(audienceScope)){
    const [[draw]]=await pool.execute("SELECT id FROM campaign_draws WHERE campaign_id=? AND status='completed' ORDER BY id DESC LIMIT 1",[campaignId]);
    if(!draw)throw new Error('برای تفکیک برندگان و غیر برندگان، قرعه‌کشی کمپین باید تکمیل شده باشد.');
  }
  const [[row]]=await pool.execute(
    "SELECT COUNT(DISTINCT p.id) AS total FROM campaign_entries e JOIN participants p ON p.id=e.participant_id AND p.status='active' JOIN participant_marketing_preferences mp ON mp.participant_id=p.id AND mp.marketing_opt_in=1 WHERE e.campaign_id=? AND e.status IN ('eligible','pending_payment') AND "+predicate,
    [campaignId]
  );
  return {campaignId:Number(campaign.id),campaignTitle:campaign.title,campaignStatus:campaign.status,audienceScope,count:Number(row?.total||0),marketingConsentRequired:true};
}

export async function createCampaignBroadcastDraft({adminTelegramId,mode,sourceChatId,sourceMessageId,campaignId,audienceScope,scheduledAt=null}={}){
  const adminId=actor(adminTelegramId);
  if(!['forward','copy'].includes(mode))throw new TypeError('نوع ارسال معتبر نیست.');
  const {chat,message}=validSource(sourceChatId,sourceMessageId);
  const schedule=normalizeScheduledAt(scheduledAt);
  const preview=await previewCampaignAudience({campaignId,audienceScope});
  if(preview.count<1)throw new Error('در این گروه، مخاطب فعالی که دریافت پیام تبلیغاتی را فعال کرده باشد وجود ندارد.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[campaign]]=await c.execute('SELECT id,status FROM campaigns WHERE id=? FOR UPDATE',[campaignId]);
    if(!campaign||!['open','paused','closed','drawn','archived'].includes(campaign.status))throw new Error('وضعیت کمپین تغییر کرده است؛ مخاطبان را دوباره انتخاب کنید.');
    if(['winners','non_winners'].includes(audienceScope)){
      const [[draw]]=await c.execute("SELECT id FROM campaign_draws WHERE campaign_id=? AND status='completed' ORDER BY id DESC LIMIT 1 FOR UPDATE",[campaignId]);
      if(!draw)throw new Error('قرعه‌کشی کمپین برای این گروه مخاطبان تکمیل نشده است.');
    }
    const [insert]=await c.execute(
      "INSERT INTO broadcast_jobs(created_by,mode,source_chat_id,source_message_id,status,target_scope,total_recipients) VALUES(?,?,?,?,'draft','registered',?)",
      [adminId,mode,chat,message,preview.count]
    );
    const jobId=Number(insert.insertId);
    await c.execute(
      'INSERT INTO campaign_broadcast_targets(job_id,campaign_id,audience_scope,scheduled_at) VALUES(?,?,?,?)',
      [jobId,campaignId,audienceScope,schedule]
    );
    await c.execute(
      'INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',
      [adminId,getCorrelationId(),'broadcast.campaign_draft_created','broadcast_job',jobId,JSON.stringify({campaignId:Number(campaignId),audienceScope,estimatedRecipients:preview.count,scheduledAt:schedule,mode})]
    );
    await c.commit();
    return {jobId,campaignId:Number(campaignId),totalRecipients:preview.count,...preview,scheduledAt:schedule,mode};
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}
