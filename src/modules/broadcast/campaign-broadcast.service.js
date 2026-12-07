import {pool} from '../../database/pool.js';
import {getCorrelationId} from '../../shared/request-context.js';
import {parseUtcDateTime} from '../../shared/datetime.js';

export const CAMPAIGN_AUDIENCE_LABELS=Object.freeze({
  all_participants:'تمام شرکت‌کنندگان واجد شرایط',
  winners:'فقط برندگان',
  non_winners:'فقط غیر برندگان'
});

const SCOPE_PREDICATES={
  all_participants:'1=1',
  winners:'EXISTS (SELECT 1 FROM draw_winners w WHERE w.campaign_id=e.campaign_id AND w.participant_id=e.participant_id)',
  non_winners:'NOT EXISTS (SELECT 1 FROM draw_winners w WHERE w.campaign_id=e.campaign_id AND w.participant_id=e.participant_id)'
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
function messageKindValue(value){
  const kind=String(value||'marketing');
  if(!['marketing','draw_result'].includes(kind))throw new TypeError('نوع پیام کمپین معتبر نیست.');
  return kind;
}

export async function previewCampaignAudience({campaignId,audienceScope,messageKind='marketing'}={}){
  const predicate=SCOPE_PREDICATES[audienceScope];
  const kind=messageKindValue(messageKind);
  if(!predicate)throw new TypeError('گروه مخاطبان معتبر نیست.');
  if(kind==='draw_result'&&!['winners','non_winners'].includes(audienceScope))throw new Error('اطلاع‌رسانی نتیجه فقط برای برندگان یا غیر برندگان مجاز است.');
  const [[campaign]]=await pool.execute('SELECT id,title,status FROM campaigns WHERE id=?',[campaignId]);
  if(!campaign||!['open','paused','closed','drawn','archived'].includes(campaign.status))throw new Error('کمپین برای انتخاب مخاطب در دسترس نیست.');
  if(['winners','non_winners'].includes(audienceScope)){
    const [[draw]]=await pool.execute("SELECT id FROM campaign_draws WHERE campaign_id=? AND status='completed' ORDER BY id DESC LIMIT 1",[campaignId]);
    if(!draw)throw new Error('برای تفکیک برندگان و غیر برندگان، قرعه‌کشی کمپین باید تکمیل شده باشد.');
  }
  const consentJoin=kind==='marketing'
    ?"JOIN participant_marketing_preferences mp ON mp.participant_id=p.id AND mp.marketing_opt_in=1"
    :'';
  const [[row]]=await pool.execute(
    "SELECT COUNT(DISTINCT p.id) AS total FROM campaign_entries e JOIN participants p ON p.id=e.participant_id AND p.status='active' "+consentJoin+" WHERE e.campaign_id=? AND e.status IN ('eligible','pending_payment') AND "+predicate,
    [campaignId]
  );
  return {
    campaignId:Number(campaign.id),
    campaignTitle:campaign.title,
    campaignStatus:campaign.status,
    audienceScope,
    messageKind:kind,
    count:Number(row?.total||0),
    marketingConsentRequired:kind==='marketing'
  };
}

export async function createCampaignBroadcastDraft({adminTelegramId,mode,sourceChatId,sourceMessageId,campaignId,audienceScope,scheduledAt=null,messageKind='marketing'}={}){
  const adminId=actor(adminTelegramId);
  const kind=messageKindValue(messageKind);
  if(!['forward','copy'].includes(mode))throw new TypeError('نوع ارسال معتبر نیست.');
  const {chat,message}=validSource(sourceChatId,sourceMessageId);
  const schedule=normalizeScheduledAt(scheduledAt);
  const preview=await previewCampaignAudience({campaignId,audienceScope,messageKind:kind});
  if(preview.count<1)throw new Error('در این گروه مخاطب فعال و واجد شرایط وجود ندارد.');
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
      'INSERT INTO campaign_broadcast_targets(job_id,campaign_id,audience_scope,message_kind,scheduled_at) VALUES(?,?,?,?,?)',
      [jobId,campaignId,audienceScope,kind,schedule]
    );
    await c.execute(
      'INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',
      [adminId,getCorrelationId(),'broadcast.campaign_draft_created','broadcast_job',jobId,JSON.stringify({campaignId:Number(campaignId),audienceScope,messageKind:kind,marketingConsentRequired:kind==='marketing',estimatedRecipients:preview.count,scheduledAt:schedule,mode})]
    );
    await c.commit();
    return {jobId,campaignId:Number(campaignId),totalRecipients:preview.count,...preview,scheduledAt:schedule,mode};
  }catch(error){await c.rollback();throw error;}
  finally{c.release();}
}

export async function getCampaignBroadcastReport(campaignId){
  const [[campaign]]=await pool.execute('SELECT id,title,status FROM campaigns WHERE id=?',[campaignId]);
  if(!campaign)throw new Error('کمپین پیدا نشد.');
  const [[messages]]=await pool.execute(
    "SELECT COUNT(*) jobs,COALESCE(SUM(b.total_recipients),0) recipients,COALESCE(SUM(b.sent_count),0) sent,COALESCE(SUM(b.failed_count),0) failed,COALESCE(SUM(b.uncertain_count),0) uncertain,SUM(t.message_kind='marketing') marketing_jobs,SUM(t.message_kind='draw_result') result_jobs,COALESCE(SUM(CASE WHEN t.message_kind='marketing' THEN b.sent_count ELSE 0 END),0) marketing_sent,COALESCE(SUM(CASE WHEN t.message_kind='draw_result' THEN b.sent_count ELSE 0 END),0) result_sent FROM campaign_broadcast_targets t JOIN broadcast_jobs b ON b.id=t.job_id WHERE t.campaign_id=? AND b.status<>'draft'",
    [campaignId]
  );
  return {campaign,messages};
}
