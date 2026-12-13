import {pool} from '../../database/pool.js';
import {issueCampaignCodes,normalizeRequestedCodeCount,assertCampaignCodeCapacity} from '../codes/code-issuance.service.js';
import {assertCampaignChannelMembership} from '../campaigns/campaign-membership.service.js';
import {missingRequiredProfileFields,profileFieldLabel,issuePendingCodesForParticipant} from '../participants/profile-requirements.service.js';

async function getCampaignCodeCapacityUsage(connection,campaignId,codesPerEntry){
  const [[issued]]=await connection.execute('SELECT COUNT(*) AS total FROM campaign_codes WHERE campaign_id=?',[campaignId]);
  const [[paidReserved]]=await connection.execute(
    "SELECT COALESCE(SUM(o.requested_code_count),0) AS total FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id WHERE e.campaign_id=? AND (o.status='under_review' OR (o.status IN ('awaiting_receipt','rejected') AND o.expires_at>UTC_TIMESTAMP()) OR (o.status='approved' AND o.code_issuance_status='pending_profile'))",
    [campaignId]
  );
  const [[freeReserved]]=await connection.execute(
    "SELECT COUNT(*) AS total FROM campaign_entries e WHERE e.campaign_id=? AND e.status='pending_profile' AND NOT EXISTS (SELECT 1 FROM payment_orders o WHERE o.campaign_entry_id=e.id)",
    [campaignId]
  );
  return Number(issued.total)+Number(paidReserved.total)+Number(freeReserved.total)*Number(codesPerEntry);
}

export async function joinFreeCampaign({telegramUserId,campaignId,telegram}){
  const c=await pool.getConnection();
  let resolveExistingEntryId=null;
  try{
    await c.beginTransaction();
    const [[campaign]]=await c.execute("SELECT id,title,status,participation_type,starts_at,ends_at,capacity,codes_per_entry,code_generation_mode,require_date_of_birth,require_national_id,(starts_at IS NOT NULL AND starts_at>UTC_TIMESTAMP()) AS not_started,(ends_at IS NOT NULL AND ends_at<=UTC_TIMESTAMP()) AS already_ended FROM campaigns WHERE id=? FOR UPDATE",[campaignId]);
    if(!campaign||campaign.status!=='open')throw new Error('این کمپین برای ثبت‌نام باز نیست.');
    const [[profile]]=await c.execute('SELECT id,telegram_user_id,telegram_username,full_name,phone,instagram_handle,(date_of_birth IS NOT NULL) AS date_of_birth,(national_id IS NOT NULL) AS national_id,status FROM participants WHERE telegram_user_id=? FOR UPDATE',[String(telegramUserId)]);
    if(!profile||profile.status!=='active')throw new Error('حساب کاربری فعال پیدا نشد.');
    if(Number(campaign.not_started)===1)throw new Error('زمان شروع این کمپین نرسیده است.');
    if(Number(campaign.already_ended)===1)throw new Error('مهلت این کمپین تمام شده است.');
    const [[existing]]=await c.execute('SELECT id,status,required_profile_fields FROM campaign_entries WHERE campaign_id=? AND participant_id=? FOR UPDATE',[campaignId,profile.id]);
    if(campaign.participation_type!=='free')throw new Error('این کمپین پولی است؛ برای شرکت باید سفارش پرداختی ثبت شود.');
    await assertCampaignChannelMembership({telegram,telegramUserId,executor:c});
    const target=normalizeRequestedCodeCount(campaign.codes_per_entry);
    if(existing){
      if(existing.status==='pending_profile'){
        const missing=missingRequiredProfileFields(profile,existing.required_profile_fields);
        if(missing.length){
          await c.commit();
          return {entryId:existing.id,codes:[],alreadyJoined:true,pendingProfile:true,missingFields:missing};
        }
        resolveExistingEntryId=Number(existing.id);
        await c.commit();
      }else{
        const [existingCodes]=await c.execute('SELECT code,status FROM campaign_codes WHERE campaign_entry_id=? ORDER BY id',[existing.id]);
        if(existing.status!=='eligible')throw new Error('وضعیت شرکت شما در این کمپین قابل صدور کد نیست.');
        if(existingCodes.some(code=>code.status!=='active'))throw new Error('حداقل یکی از کدهای قبلی شما غیرفعال شده است؛ برای بررسی با پشتیبانی تماس بگیرید.');
        if(existingCodes.length>=target){await c.commit();return {entryId:existing.id,codes:existingCodes.map(x=>x.code),alreadyJoined:true,status:existing.status};}
        const missing=target-existingCodes.length;
        const used=await getCampaignCodeCapacityUsage(c,campaignId,target);
        assertCampaignCodeCapacity(campaign.code_generation_mode,used+missing);
        if(campaign.capacity!==null&&used+missing>Number(campaign.capacity))throw new Error('ظرفیت باقی‌مانده کمپین برای تکمیل کدهای شما کافی نیست.');
        const repaired=await issueCampaignCodes(c,existing.id,campaignId,missing);
        const allCodes=[...existingCodes.map(x=>x.code),...repaired];
        await c.commit();
        return {entryId:existing.id,codes:allCodes,alreadyJoined:true,status:existing.status,repaired:true};
      }
    }else{
      const required={date_of_birth:Boolean(campaign.require_date_of_birth),national_id:Boolean(campaign.require_national_id)};
      const missing=missingRequiredProfileFields(profile,required);
      const used=await getCampaignCodeCapacityUsage(c,campaignId,target);
      assertCampaignCodeCapacity(campaign.code_generation_mode,used+target);
      if(campaign.capacity!==null&&used+target>Number(campaign.capacity))throw new Error('ظرفیت باقی‌مانده کمپین برای این تعداد کد کافی نیست. ظرفیت بر اساس کدهای صادرشده و رزروشده محاسبه می‌شود.');
      const snapshot={telegram_user_id:String(profile.telegram_user_id),telegram_username:profile.telegram_username,full_name:profile.full_name,phone:profile.phone,instagram_handle:profile.instagram_handle};
      const status=missing.length?'pending_profile':'eligible';
      const [insert]=await c.execute('INSERT INTO campaign_entries(campaign_id,participant_id,profile_snapshot,required_profile_fields,status) VALUES(?,?,?,?,?)',[campaignId,profile.id,JSON.stringify(snapshot),JSON.stringify(required),status]);
      if(missing.length){
        await c.commit();
        return {entryId:insert.insertId,codes:[],alreadyJoined:false,pendingProfile:true,missingFields:missing};
      }
      const codes=await issueCampaignCodes(c,insert.insertId,campaignId,target);
      await c.commit();
      return {entryId:insert.insertId,codes,alreadyJoined:false,status:'eligible'};
    }
  }catch(error){
    await c.rollback();
    if(error.code==='ER_DUP_ENTRY'){
      const [rows]=await pool.execute("SELECT e.id,e.status,cc.code FROM campaign_entries e LEFT JOIN campaign_codes cc ON cc.campaign_entry_id=e.id AND cc.status='active' JOIN participants p ON p.id=e.participant_id WHERE e.campaign_id=? AND p.telegram_user_id=? AND e.status='eligible' ORDER BY cc.id",[campaignId,String(telegramUserId)]);
      if(rows.length)return {entryId:rows[0].id,codes:rows.map(x=>x.code).filter(Boolean),alreadyJoined:true,status:rows[0].status};
    }
    throw error;
  }finally{c.release();}
  if(resolveExistingEntryId){
    await issuePendingCodesForParticipant(telegramUserId);
    const [rows]=await pool.execute("SELECT code FROM campaign_codes WHERE campaign_entry_id=? AND status='active' ORDER BY id",[resolveExistingEntryId]);
    return {entryId:resolveExistingEntryId,codes:rows.map(row=>row.code),alreadyJoined:true,status:'eligible',repaired:true};
  }
}
