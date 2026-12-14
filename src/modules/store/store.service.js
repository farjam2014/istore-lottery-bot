const CATEGORIES=new Set(['new_phone','used_phone','accessory']);

function categoryValue(value){
  if(!CATEGORIES.has(value))throw new TypeError('دسته‌بندی فروشگاه معتبر نیست.');
  return value;
}
function cleanText(value,label,max){
  const text=String(value??'').trim();
  if(!text||text.length>max)throw new RangeError(label+' باید بین ۱ تا '+max+' نویسه باشد.');
  return text;
}
function actorValue(value){
  const actor=String(value??'');
  if(!/^\d{5,20}$/.test(actor))throw new TypeError('شناسه مدیر معتبر نیست.');
  return actor;
}
async function withTransaction(executor,work){
  if(typeof executor?.getConnection!=='function')return work(executor);
  const connection=await executor.getConnection();
  try{
    await connection.beginTransaction();
    const result=await work(connection);
    await connection.commit();
    return result;
  }catch(error){
    try{await connection.rollback();}catch{}
    throw error;
  }finally{
    connection.release();
  }
}
export async function listStoreProducts(category,{activeOnly=true,executor}={}){
  categoryValue(category);
  const [rows]=await executor.execute('SELECT id,category,title,description,telegram_file_id,is_active,display_order FROM store_products WHERE category=?'+(activeOnly?' AND is_active=1':'')+' ORDER BY display_order,id',[category]);
  return rows;
}
export async function getStoreProduct(id,{activeOnly=false,executor}={}){
  const productId=Number(id);
  if(!Number.isSafeInteger(productId)||productId<1)throw new TypeError('شناسه محصول معتبر نیست.');
  const [rows]=await executor.execute('SELECT id,category,title,description,telegram_file_id,is_active,display_order FROM store_products WHERE id=?'+(activeOnly?' AND is_active=1':''),[productId]);
  return rows[0]||null;
}
export async function createStoreProduct({category,title,description,telegramFileId,adminTelegramId,executor}={}){
  const cat=categoryValue(category),name=cleanText(title,'عنوان محصول',150),details=cleanText(description,'توضیحات محصول',800),file=String(telegramFileId??'').trim(),actor=actorValue(adminTelegramId);
  if(!file||file.length>255)throw new TypeError('تصویر محصول معتبر نیست.');
  return withTransaction(executor,async db=>{
    const [[order]]=await db.execute('SELECT COALESCE(MAX(display_order),0)+1 AS next_order FROM store_products WHERE category=?',[cat]);
    const [result]=await db.execute('INSERT INTO store_products(category,title,description,telegram_file_id,is_active,display_order,created_by,updated_by) VALUES(?,?,?,?,1,?,?,?)',[cat,name,details,file,Number(order.next_order),actor,actor]);
    await db.execute('INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)',[actor,'store.product_created','store_product',result.insertId,JSON.stringify({category:cat})]);
    return getStoreProduct(result.insertId,{executor:db});
  });
}
export async function updateStoreProduct({id,field,value,adminTelegramId,executor}={}){
  const actor=actorValue(adminTelegramId),columns={title:'title',description:'description',telegram_file_id:'telegram_file_id'},column=columns[field];
  if(!column)throw new TypeError('فیلد ویرایش محصول معتبر نیست.');
  let normalized;
  if(field==='title')normalized=cleanText(value,'عنوان محصول',150);
  else if(field==='description')normalized=cleanText(value,'توضیحات محصول',800);
  else{normalized=String(value??'').trim();if(!normalized||normalized.length>255)throw new TypeError('شناسه تصویر محصول معتبر نیست.');}
  return withTransaction(executor,async db=>{
    const product=await getStoreProduct(id,{executor:db});
    if(!product)throw new Error('محصول پیدا نشد.');
    await db.execute('UPDATE store_products SET '+column+'=?,updated_by=? WHERE id=?',[normalized,actor,Number(id)]);
    await db.execute('INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)',[actor,'store.product_updated','store_product',Number(id),JSON.stringify({field})]);
    return getStoreProduct(id,{executor:db});
  });
}
export async function setStoreProductActive({id,active,adminTelegramId,executor}={}){
  const actor=actorValue(adminTelegramId);
  return withTransaction(executor,async db=>{
    const product=await getStoreProduct(id,{executor:db});
    if(!product)throw new Error('محصول پیدا نشد.');
    await db.execute('UPDATE store_products SET is_active=?,updated_by=? WHERE id=?',[active?1:0,actor,Number(id)]);
    await db.execute('INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)',[actor,active?'store.product_activated':'store.product_deactivated','store_product',Number(id),JSON.stringify({category:product.category})]);
    return getStoreProduct(id,{executor:db});
  });
}
export async function deleteStoreProduct({id,adminTelegramId,executor}={}){
  const actor=actorValue(adminTelegramId);
  return withTransaction(executor,async db=>{
    const product=await getStoreProduct(id,{executor:db});
    if(!product)return false;
    await db.execute('DELETE FROM store_products WHERE id=?',[Number(id)]);
    await db.execute('INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)',[actor,'store.product_deleted','store_product',Number(id),JSON.stringify({category:product.category})]);
    return true;
  });
}
