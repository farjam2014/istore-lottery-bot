import {randomUUID} from 'node:crypto';
import {pool} from '../../database/pool.js';
import {hasPermission,isConfiguredSuperAdmin} from '../admin/admin-role.service.js';

function actor(value){const id=String(value??'');if(!/^\d{5,20}$/.test(id))throw new TypeError('شناسه مدیر معتبر نیست.');return id;}
function modeValue(mode){if(!['forward','copy'].includes(mode))throw new TypeError('نوع ارسال معتبر نیست.');return mode;}
async function audit(executor,adminId,action,jobId,details={}){await executor.execute('INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)',[adminId,action,'broadcast_job',jobId,JSON.stringify(details)]);}

export async function createBroadcastDraft({adminTelegramId,mode,sourceChatId,sourceMessageId}={}){
  const adminId=actor(adminTelegramId),normalizedMode=modeValue(mode),chat=String(sourceChatId??''),message=Number(sourceMessageId);
  if(!/^-?\d{1,20}$/.test(chat)||!Number.isSafeInteger(message)||message<1)throw new TypeError('پیام منبع معتبر نیست.');
  const [result]=await pool.execute("INSERT INTO broadcast_jobs(created_by,mode,source_chat_id,source_message_id,status,target_scope) VALUES(?,?,?,?,'draft','registered')",[adminId,normalizedMode,chat,message]);
  await audit(pool,adminId,'broadcast.draft_created',result.insertId,{mode:normalizedMode});
  return Number(result.insertId);
}

export async function confirmBroadcastJob({jobId,adminTelegramId}={}){
  const id=Number(jobId),adminId=actor(adminTelegramId);
  if(!Number.isSafeInteger(id)||id<1)throw new TypeError('شناسه ارسال معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[job]]=await c.execute("SELECT id,status,created_by FROM broadcast_jobs WHERE id=? FOR UPDATE",[id]);
    if(!job||job.status!=='draft'||String(job.created_by)!==adminId)throw new Error('ارسال پیش‌نویس پیدا نشد یا دیگر قابل تأیید نیست.');
    const [[target]]=await c.execute('SELECT campaign_id,audience_scope,message_kind FROM campaign_broadcast_targets WHERE job_id=? FOR UPDATE',[id]);
    if(target){
      if(String(job.created_by)!==adminId||(!isConfiguredSuperAdmin(adminId)&&!await hasPermission(adminId,'campaign.write')))throw new Error('فقط سازنده مجازِ این پیام هدفمند می‌تواند آن را تأیید کند.');
    }else if(!isConfiguredSuperAdmin(adminId)){
      throw new Error('ارسال همگانی فقط توسط مدیر کل قابل تأیید است.');
    }
    if(target){
      const predicates={
        all_participants:'1=1',
        winners:'EXISTS (SELECT 1 FROM draw_winners w WHERE w.campaign_id=e.campaign_id AND w.participant_id=e.participant_id)',
        non_winners:'NOT EXISTS (SELECT 1 FROM draw_winners w WHERE w.campaign_id=e.campaign_id AND w.participant_id=e.participant_id)'
      };
      const predicate=predicates[target.audience_scope];
      if(!predicate||!['marketing','draw_result'].includes(target.message_kind))throw new Error('گروه مخاطبان یا نوع پیام این ارسال معتبر نیست.');
      if(target.message_kind==='draw_result'&&!['winners','non_winners'].includes(target.audience_scope))throw new Error('اطلاع‌رسانی نتیجه فقط برای برندگان یا غیر برندگان مجاز است.');
      await c.execute(
        "INSERT IGNORE INTO broadcast_recipients(job_id,chat_id) SELECT ?,p.telegram_user_id FROM campaign_entries e JOIN participants p ON p.id=e.participant_id AND p.status='active' WHERE e.campaign_id=? AND e.status='eligible' AND "+predicate,
        [id,target.campaign_id]
      );
    }else{
      await c.execute("INSERT IGNORE INTO broadcast_recipients(job_id,chat_id) SELECT ?,telegram_user_id FROM participants WHERE status='active'",[id]);
    }
    const [[count]]=await c.execute('SELECT COUNT(*) AS total FROM broadcast_recipients WHERE job_id=?',[id]);
    await c.execute("UPDATE broadcast_jobs SET status=?,total_recipients=?,completed_at=IF(?=0,UTC_TIMESTAMP(),NULL) WHERE id=? AND status='draft'",[Number(count.total)===0?'completed':'queued',Number(count.total),Number(count.total),id]);
    await audit(c,adminId,'broadcast.confirmed',id,{recipientCount:Number(count.total)});
    await c.commit();return {jobId:id,totalRecipients:Number(count.total)};
  }catch(error){try{await c.rollback();}catch{}throw error;}finally{c.release();}
}

export async function getBroadcastJob(jobId,executor=pool){
  const [[row]]=await executor.execute('SELECT b.id,b.created_by,b.mode,b.status,b.total_recipients,b.sent_count,b.failed_count,b.uncertain_count,b.created_at,b.started_at,b.completed_at,t.campaign_id,t.audience_scope,t.message_kind,t.scheduled_at,c.title campaign_title FROM broadcast_jobs b LEFT JOIN campaign_broadcast_targets t ON t.job_id=b.id LEFT JOIN campaigns c ON c.id=t.campaign_id WHERE b.id=?',[jobId]);
  return row??null;
}
export async function listBroadcastJobs({limit=10,executor=pool}={}){
  const bounded=Math.max(1,Math.min(30,Number(limit)||10));
  const [rows]=await executor.execute('SELECT b.id,b.mode,b.status,b.total_recipients,b.sent_count,b.failed_count,b.uncertain_count,b.created_at,b.completed_at,t.campaign_id,t.audience_scope,t.message_kind,t.scheduled_at,c.title campaign_title FROM broadcast_jobs b LEFT JOIN campaign_broadcast_targets t ON t.job_id=b.id LEFT JOIN campaigns c ON c.id=t.campaign_id ORDER BY b.id DESC LIMIT ?',[bounded]);
  return rows;
}
export async function setBroadcastJobState({jobId,action,adminTelegramId}={}){
  const id=Number(jobId),adminId=actor(adminTelegramId);
  if(!Number.isSafeInteger(id)||id<1||!['pause','resume','cancel'].includes(action))throw new TypeError('عملیات ارسال معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[job]]=await c.execute('SELECT id,status,created_by FROM broadcast_jobs WHERE id=? FOR UPDATE',[id]);
    if(!job)throw new Error('ارسال موردنظر پیدا نشد.');
    const [[target]]=await c.execute('SELECT campaign_id FROM campaign_broadcast_targets WHERE job_id=? FOR UPDATE',[id]);
    if(target){
      if(String(job.created_by)!==adminId||(!isConfiguredSuperAdmin(adminId)&&!await hasPermission(adminId,'campaign.write')))throw new Error('فقط سازنده مجازِ این پیام هدفمند می‌تواند وضعیت آن را تغییر دهد.');
    }else if(!isConfiguredSuperAdmin(adminId)){
      throw new Error('مدیریت ارسال همگانی فقط در اختیار مدیر کل است.');
    }
    if(action==='pause'){
      if(!['queued','running'].includes(job.status))throw new Error('این ارسال قابل توقف موقت نیست.');
      await c.execute("UPDATE broadcast_jobs SET status='paused' WHERE id=?",[id]);
    }else if(action==='resume'){
      if(job.status!=='paused')throw new Error('فقط ارسال متوقف‌شده قابل ادامه است.');
      await c.execute("UPDATE broadcast_jobs SET status='queued' WHERE id=?",[id]);
    }else{
      if(['completed','cancelled','failed'].includes(job.status))throw new Error('این ارسال قبلاً پایان یافته است.');
      await c.execute("UPDATE broadcast_jobs SET status='cancelled' WHERE id=?",[id]);
      await c.execute("UPDATE broadcast_recipients SET status='failed',error_code='cancelled_by_admin',locked_at=NULL,lease_token=NULL WHERE job_id=? AND status='pending'",[id]);
      await refreshJobCounters(c,id);
    }
    await audit(c,adminId,'broadcast.'+action,id);
    await c.commit();return getBroadcastJob(id);
  }catch(error){try{await c.rollback();}catch{}throw error;}finally{c.release();}
}

export function classifyBroadcastDeliveryError(error){
  const code=Number(error?.response?.error_code||error?.response?.errorCode||0);
  const retryAfter=Number(error?.response?.parameters?.retry_after||error?.parameters?.retry_after||0);
  if(code===429&&retryAfter>0)return {status:'pending',errorCode:'telegram_rate_limited',retryAfter};
  if(code===400||code===403)return {status:'failed',errorCode:code===403?'recipient_unreachable':'telegram_bad_request',retryAfter:0};
  return {status:'uncertain',errorCode:'delivery_outcome_unknown',retryAfter:0};
}

async function refreshJobCounters(executor,jobId){
  await executor.execute(
    "UPDATE broadcast_jobs b SET sent_count=(SELECT COUNT(*) FROM broadcast_recipients r WHERE r.job_id=b.id AND r.status='sent'),failed_count=(SELECT COUNT(*) FROM broadcast_recipients r WHERE r.job_id=b.id AND r.status='failed'),uncertain_count=(SELECT COUNT(*) FROM broadcast_recipients r WHERE r.job_id=b.id AND r.status='uncertain') WHERE b.id=?",
    [jobId]
  );
  await executor.execute(
    "UPDATE broadcast_jobs b SET status='completed',completed_at=UTC_TIMESTAMP() WHERE b.id=? AND b.status IN ('queued','running') AND NOT EXISTS (SELECT 1 FROM broadcast_recipients r WHERE r.job_id=b.id AND r.status IN ('pending','sending'))",
    [jobId]
  );
}

export async function processBroadcastQueue(telegram,{limit=15}={}){
  const bounded=Math.max(1,Math.min(30,Number(limit)||15));
  const stats={claimed:0,sent:0,failed:0,retried:0,uncertain:0};
  // A crashed worker may have sent a message before losing its lease. Never retry it blindly.
  await pool.execute("UPDATE broadcast_recipients SET status='uncertain',error_code='delivery_unknown_lease_expired',locked_at=NULL,lease_token=NULL WHERE status='sending' AND locked_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 3 MINUTE)");
  const [affectedJobs]=await pool.execute("SELECT DISTINCT job_id FROM broadcast_recipients WHERE status='uncertain' AND error_code='delivery_unknown_lease_expired' LIMIT 50");
  for(const row of affectedJobs)await refreshJobCounters(pool,row.job_id);
  for(let index=0;index<bounded;index++){
    const c=await pool.getConnection();let job;
    try{
      await c.beginTransaction();
      const [[row]]=await c.execute(
        "SELECT r.id recipient_id,r.job_id,r.chat_id,b.mode,b.source_chat_id,b.source_message_id,t.campaign_id,t.message_kind FROM broadcast_recipients r JOIN broadcast_jobs b ON b.id=r.job_id LEFT JOIN campaign_broadcast_targets t ON t.job_id=b.id WHERE r.status='pending' AND r.available_at<=UTC_TIMESTAMP() AND b.status IN ('queued','running') AND (t.job_id IS NULL OR t.scheduled_at IS NULL OR t.scheduled_at<=UTC_TIMESTAMP()) ORDER BY r.id LIMIT 1 FOR UPDATE SKIP LOCKED"
      );
      if(!row){await c.commit();break;}
      const lease=randomUUID();
      const [claimed]=await c.execute("UPDATE broadcast_recipients SET status='sending',attempts=attempts+1,locked_at=UTC_TIMESTAMP(),lease_token=? WHERE id=? AND status='pending'",[lease,row.recipient_id]);
      if(!claimed.affectedRows){await c.rollback();continue;}
      await c.execute("UPDATE broadcast_jobs SET status='running',started_at=COALESCE(started_at,UTC_TIMESTAMP()) WHERE id=? AND status='queued'",[row.job_id]);
      await c.commit();
      job={...row,lease};
    }catch(error){try{await c.rollback();}catch{}throw error;}finally{c.release();}
    if(!job)continue;
    stats.claimed++;
    if(job.campaign_id!==null){
      const [[participant]]=await pool.execute(
        'SELECT status FROM participants WHERE telegram_user_id=?',
        [String(job.chat_id)]
      );
      if(!participant||participant.status!=='active'){
        await pool.execute("UPDATE broadcast_recipients SET status='failed',error_code='participant_inactive',locked_at=NULL,lease_token=NULL WHERE id=? AND status='sending' AND lease_token=?",[job.recipient_id,job.lease]);
        stats.failed++;
        await refreshJobCounters(pool,job.job_id);
        continue;
      }
    }
    try{
      if(job.mode==='forward')await telegram.forwardMessage(String(job.chat_id),String(job.source_chat_id),Number(job.source_message_id));
      else await telegram.copyMessage(String(job.chat_id),String(job.source_chat_id),Number(job.source_message_id));
      const [updated]=await pool.execute("UPDATE broadcast_recipients SET status='sent',sent_at=UTC_TIMESTAMP(),locked_at=NULL,lease_token=NULL,error_code=NULL WHERE id=? AND status='sending' AND lease_token=?",[job.recipient_id,job.lease]);
      if(updated.affectedRows)stats.sent++;else stats.uncertain++;
    }catch(error){
      const outcome=classifyBroadcastDeliveryError(error);
      const availableAt=outcome.retryAfter?new Date(Date.now()+outcome.retryAfter*1000):null;
      if(outcome.status==='pending')stats.retried++;
      else if(outcome.status==='failed')stats.failed++;
      else stats.uncertain++;
      await pool.execute('UPDATE broadcast_recipients SET status=?,error_code=?,available_at=COALESCE(?,available_at),locked_at=NULL,lease_token=NULL WHERE id=? AND status=\'sending\' AND lease_token=?',[outcome.status,outcome.errorCode,availableAt,job.recipient_id,job.lease]);
    }
    await refreshJobCounters(pool,job.job_id);
  }
  return stats;
}
