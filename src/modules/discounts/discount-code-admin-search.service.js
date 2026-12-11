import {pool} from '../../database/pool.js';
import {buildDiscountCodeSearch,paginateDiscountCodeResults,discountCodeAdminStatus,discountCodeSearchStatusPredicate} from './discount-code-search.js';

const parseJson=value=>{
  if(value&&typeof value==='object')return value;
  if(typeof value!=='string')return {};
  try{return JSON.parse(value);}catch{return {};}
};

export async function searchDiscountCodes({query,page=0,limit=5,status='all'}={}){
  const search=buildDiscountCodeSearch(query);
  const statusPredicate=discountCodeSearchStatusPredicate[status];
  if(!statusPredicate)throw new TypeError('فیلتر وضعیت کد تخفیف معتبر نیست.');
  const where=search.where+' AND ('+statusPredicate+')';
  const [[count]]=await pool.execute(
    'SELECT COUNT(*) AS total FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id '+where,
    search.params
  );
  const pagination=paginateDiscountCodeResults(page,count?.total,limit);
  const [rows]=await pool.execute(
    "SELECT d.id,d.code,d.status,IF(d.status='issued' AND d.expires_at<=UTC_TIMESTAMP(),1,0) AS is_expired,IF(d.status='reserved' AND d.reserved_until<=UTC_TIMESTAMP(),1,0) AS is_reserved_expired,d.expires_at,d.issued_at,d.redeemed_at,p.id participant_id,p.full_name,p.phone,p.telegram_username,p.telegram_user_id,c.id campaign_id,c.title campaign_title,(SELECT COUNT(*) FROM campaign_discount_redemptions r WHERE r.discount_code_id=d.id) redemption_count,(SELECT IF(r.status='pending_confirmation' AND r.confirmation_expires_at<=UTC_TIMESTAMP(),'expired',r.status) FROM campaign_discount_redemptions r WHERE r.discount_code_id=d.id ORDER BY r.id DESC LIMIT 1) latest_redemption_status FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id "+where+" ORDER BY d.id DESC LIMIT ? OFFSET ?",
    [...search.params,pagination.limit,pagination.offset]
  );
  return {query:search.query,pagination,rows:rows.map(row=>({...row,status:discountCodeAdminStatus(row)}))};
}

export async function getDiscountCodeAdminDetail(codeId){
  const id=Number(codeId);
  if(!Number.isSafeInteger(id)||id<1)throw new TypeError('شناسه کد تخفیف معتبر نیست.');
  const [[code]]=await pool.execute(
    "SELECT d.id,d.code,d.status,IF(d.status='issued' AND d.expires_at<=UTC_TIMESTAMP(),1,0) AS is_expired,IF(d.status='reserved' AND d.reserved_until<=UTC_TIMESTAMP(),1,0) AS is_reserved_expired,d.expires_at,d.issued_at,d.redeemed_at,d.reserved_until,d.rules_snapshot,d.selected_product_group_id,p.id participant_id,p.full_name,p.phone,p.telegram_username,p.telegram_user_id,c.id campaign_id,c.title campaign_title,g.name selected_product_group FROM campaign_discount_codes d JOIN participants p ON p.id=d.participant_id JOIN campaigns c ON c.id=d.campaign_id LEFT JOIN discount_product_groups g ON g.id=d.selected_product_group_id WHERE d.id=? LIMIT 1",
    [id]
  );
  if(!code)return null;
  const [redemptions]=await pool.execute(
    'SELECT id,admin_telegram_id,customer_type,product_group_id,product_group,purchase_amount_rial,percent_basis_points,fixed_discount_rial,discount_amount_rial,final_amount_rial,status,confirmation_expires_at,IF(status='pending_confirmation' AND confirmation_expires_at<=UTC_TIMESTAMP(),1,0) AS is_confirmation_expired,confirmed_at,created_at,updated_at FROM campaign_discount_redemptions WHERE discount_code_id=? ORDER BY id DESC LIMIT 20',
    [id]
  );
  const redemptionIds=redemptions.map(row=>Number(row.id));
  let events=[];
  if(redemptionIds.length){
    const placeholders=redemptionIds.map(()=>'?').join(',');
    const [rows]=await pool.execute(
      "SELECT id,admin_telegram_id,action,entity_type,entity_id,details,created_at FROM admin_audit_log WHERE (entity_type='campaign_discount_code' AND entity_id=?) OR (entity_type='campaign_discount_redemption' AND entity_id IN ("+placeholders+")) ORDER BY id DESC LIMIT 50",
      [id,...redemptionIds]
    );
    events=rows;
  }else{
    const [rows]=await pool.execute(
      "SELECT id,admin_telegram_id,action,entity_type,entity_id,details,created_at FROM admin_audit_log WHERE entity_type='campaign_discount_code' AND entity_id=? ORDER BY id DESC LIMIT 50",
      [id]
    );
    events=rows;
  }
  return {
    code:{...code,status:discountCodeAdminStatus(code),rules:parseJson(code.rules_snapshot)},
    redemptions:redemptions.map(row=>({...row,status:Number(row.is_confirmation_expired)===1?'expired':row.status})),
    events:events.map(event=>({...event,details:parseJson(event.details)}))
  };
}
