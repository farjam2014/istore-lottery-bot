import {pool} from '../../database/pool.js';

const parseJson=value=>typeof value==='string'?JSON.parse(value):value;
const boundedInteger=(value,fallback,min,max)=>Math.max(min,Math.min(max,Number.isSafeInteger(Number(value))?Number(value):fallback));

export async function listParticipantDiscountCodesPage({telegramUserId,page=0,pageSize=5}={}){
  const owner=String(telegramUserId??'');
  if(!/^\d{1,20}$/.test(owner))throw new TypeError('شناسه کاربر معتبر نیست.');
  const size=boundedInteger(pageSize,5,1,10);
  const [[count]]=await pool.execute(
    'SELECT COUNT(*) AS total FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id WHERE p.telegram_user_id=?',
    [owner]
  );
  const total=Number(count?.total||0);
  const pageCount=Math.max(1,Math.ceil(total/size));
  const currentPage=boundedInteger(page,0,0,pageCount-1);
  const offset=currentPage*size;
  const [rows]=await pool.execute(
    "SELECT d.id,d.code,d.campaign_id,d.selected_product_group_id,d.rules_snapshot,IF(d.status='issued' AND d.expires_at<=UTC_TIMESTAMP(),'expired',d.status) AS status,d.issued_at,d.expires_at,d.redeemed_at,c.title campaign_title FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id WHERE p.telegram_user_id=? ORDER BY d.id DESC LIMIT ? OFFSET ?",
    [owner,size,offset]
  );
  return {rows:rows.map(row=>({...row,rules:parseJson(row.rules_snapshot)})),total,page:currentPage,pageSize:size};
}

export async function getParticipantDiscountCodeDetails({codeId,telegramUserId}={}){
  const id=Number(codeId),owner=String(telegramUserId??'');
  if(!Number.isSafeInteger(id)||id<1||!/^\d{1,20}$/.test(owner))throw new TypeError('شناسه کد یا کاربر معتبر نیست.');
  const [[row]]=await pool.execute(
    "SELECT d.id,d.code,d.campaign_id,d.selected_product_group_id,d.rules_snapshot,IF(d.status='issued' AND d.expires_at<=UTC_TIMESTAMP(),'expired',d.status) AS status,d.issued_at,d.expires_at,d.redeemed_at,c.title campaign_title FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id WHERE d.id=? AND p.telegram_user_id=? LIMIT 1",
    [id,owner]
  );
  if(!row)return null;
  const [redemptions]=await pool.execute(
    'SELECT id,customer_type,product_group_id,product_group,purchase_amount_toman,discount_amount_toman,final_amount_toman,status,created_at,confirmed_at,confirmation_expires_at FROM campaign_discount_redemptions WHERE discount_code_id=? ORDER BY id DESC LIMIT 20',
    [id]
  );
  return {...row,rules:parseJson(row.rules_snapshot),redemptions};
}
