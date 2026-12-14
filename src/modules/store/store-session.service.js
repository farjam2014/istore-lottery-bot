export async function upsertStoreAdminSession({telegramUserId,step,categoryId=null,productId=null,payload={},updateId,executor}={}) {
  const id=String(telegramUserId??'').trim();
  const lastUpdateId=Number(updateId);
  if(!/^\\d{5,20}$/.test(id))throw new TypeError('شناسه مدیر معتبر نیست.');
  if(!Number.isSafeInteger(lastUpdateId)||lastUpdateId<0)throw new TypeError('شناسه درخواست معتبر نیست.');
  if(!executor||typeof executor.execute!=='function')throw new TypeError('اجرای ذخیره نشست معتبر نیست.');
  await executor.execute(
    'INSERT INTO store_admin_sessions(telegram_user_id,step,category_id,product_id,payload,last_update_id) VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at),step=IF(VALUES(last_update_id)>last_update_id,VALUES(step),step),category_id=IF(VALUES(last_update_id)>last_update_id,VALUES(category_id),category_id),product_id=IF(VALUES(last_update_id)>last_update_id,VALUES(product_id),product_id),payload=IF(VALUES(last_update_id)>last_update_id,VALUES(payload),payload),last_update_id=GREATEST(last_update_id,VALUES(last_update_id))',
    [id,step,categoryId,productId,JSON.stringify(payload),lastUpdateId]
  );
}
