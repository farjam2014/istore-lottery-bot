import {pool} from '../../database/pool.js';

const placements=new Set(['after_lottery','bottom']);
function normalizeButton({title,responseText}={}){
  const normalizedTitle=String(title??'').trim();
  const normalizedResponse=String(responseText??'').trim();
  if(!normalizedTitle||[...normalizedTitle].length>64)throw new TypeError('عنوان کلید باید بین ۱ تا ۶۴ نویسه باشد.');
  if(!normalizedResponse||normalizedResponse.length>4000)throw new TypeError('متن پاسخ باید بین ۱ تا ۴۰۰۰ نویسه باشد.');
  return {title:normalizedTitle,responseText:normalizedResponse};
}
function normalizePlacement(value='after_lottery'){
  if(!placements.has(value))throw new TypeError('جایگاه کلید معتبر نیست.');
  return value;
}
export function normalizeActorId(value){const id=String(value??'');if(!/^\d{5,20}$/.test(id))throw new TypeError('شناسه مدیر معتبر نیست.');return id;}
async function audit(executor,actor,action,id,details={}){
  await executor.execute('INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)',[actor,action,'bot_menu_button',id,JSON.stringify(details)]);
}
export async function listBotMenuButtons({activeOnly=false,executor=pool}={}){
  const [rows]=await executor.execute("SELECT id,title,response_text,is_active,display_order,placement FROM bot_menu_buttons "+(activeOnly?'WHERE is_active=1 ':'')+"ORDER BY CASE placement WHEN 'after_lottery' THEN 0 ELSE 1 END,display_order,id");
  return rows;
}
export async function getBotMenuButton(id,{activeOnly=false,executor=pool}={}){
  const [rows]=await executor.execute('SELECT id,title,response_text,is_active,display_order,placement FROM bot_menu_buttons WHERE id=?'+(activeOnly?' AND is_active=1':''),[id]);
  return rows[0]??null;
}
export async function createBotMenuButton({title,responseText,placement='after_lottery',adminTelegramId}={}){
  const value=normalizeButton({title,responseText}),position=normalizePlacement(placement),actor=normalizeActorId(adminTelegramId);
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [existing]=await c.execute('SELECT id FROM bot_menu_buttons FOR UPDATE');
    if(existing.length>=20)throw new Error('حداکثر ۲۰ کلید سفارشی قابل تعریف است.');
    const [[order]]=await c.execute('SELECT COALESCE(MAX(display_order),0)+1 next_order FROM bot_menu_buttons WHERE placement=?',[position]);
    const [result]=await c.execute('INSERT INTO bot_menu_buttons(title,response_text,is_active,display_order,placement,created_by,updated_by) VALUES(?,?,1,?,?,?,?)',[value.title,value.responseText,Number(order.next_order),position,actor,actor]);
    await audit(c,actor,'bot_menu_button.created',result.insertId,{title:value.title,placement:position});
    await c.commit();return Number(result.insertId);
  }catch(error){await c.rollback();throw error;}finally{c.release();}
}
export async function updateBotMenuButton({id,title,responseText,adminTelegramId}={}){
  const buttonId=Number(id),value=normalizeButton({title,responseText}),actor=normalizeActorId(adminTelegramId);
  if(!Number.isSafeInteger(buttonId)||buttonId<1)throw new TypeError('شناسه کلید معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [result]=await c.execute('UPDATE bot_menu_buttons SET title=?,response_text=?,updated_by=? WHERE id=?',[value.title,value.responseText,actor,buttonId]);
    if(!result.affectedRows)throw new Error('کلید موردنظر پیدا نشد.');
    await audit(c,actor,'bot_menu_button.updated',buttonId,{title:value.title});
    await c.commit();
  }catch(error){try{await c.rollback();}catch{}throw error;}finally{c.release();}
}
export async function setBotMenuButtonPlacement({id,placement,adminTelegramId}={}){
  const buttonId=Number(id),position=normalizePlacement(placement),actor=normalizeActorId(adminTelegramId);
  if(!Number.isSafeInteger(buttonId)||buttonId<1)throw new TypeError('شناسه کلید معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[button]]=await c.execute('SELECT id,placement FROM bot_menu_buttons WHERE id=? FOR UPDATE',[buttonId]);
    if(!button)throw new Error('کلید موردنظر پیدا نشد.');
    if(button.placement===position){await c.commit();return false;}
    const [[order]]=await c.execute('SELECT COALESCE(MAX(display_order),0)+1 next_order FROM bot_menu_buttons WHERE placement=?',[position]);
    await c.execute('UPDATE bot_menu_buttons SET placement=?,display_order=?,updated_by=? WHERE id=?',[position,Number(order.next_order),actor,buttonId]);
    await audit(c,actor,'bot_menu_button.placement_changed',buttonId,{from:button.placement,to:position});
    await c.commit();return true;
  }catch(error){try{await c.rollback();}catch{}throw error;}finally{c.release();}
}
export async function setBotMenuButtonActive({id,active,adminTelegramId}={}){
  const buttonId=Number(id),actor=normalizeActorId(adminTelegramId);
  if(!Number.isSafeInteger(buttonId)||buttonId<1||typeof active!=='boolean')throw new TypeError('وضعیت کلید معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [result]=await c.execute('UPDATE bot_menu_buttons SET is_active=?,updated_by=? WHERE id=?',[active?1:0,actor,buttonId]);
    if(!result.affectedRows)throw new Error('کلید موردنظر پیدا نشد.');
    await audit(c,actor,active?'bot_menu_button.activated':'bot_menu_button.deactivated',buttonId);
    await c.commit();
  }catch(error){try{await c.rollback();}catch{}throw error;}finally{c.release();}
}
export async function deleteBotMenuButton({id,adminTelegramId}={}){
  const buttonId=Number(id),actor=normalizeActorId(adminTelegramId);
  if(!Number.isSafeInteger(buttonId)||buttonId<1)throw new TypeError('شناسه کلید معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[button]]=await c.execute('SELECT title,placement FROM bot_menu_buttons WHERE id=? FOR UPDATE',[buttonId]);
    if(!button){await c.rollback();throw new Error('کلید موردنظر پیدا نشد.');}
    await c.execute('DELETE FROM bot_menu_buttons WHERE id=?',[buttonId]);
    await audit(c,actor,'bot_menu_button.deleted',buttonId,{title:button.title,placement:button.placement});
    await c.commit();
  }catch(error){try{await c.rollback();}catch{}throw error;}finally{c.release();}
}
export async function moveBotMenuButton({id,direction,adminTelegramId}={}){
  const buttonId=Number(id),actor=normalizeActorId(adminTelegramId);
  if(!Number.isSafeInteger(buttonId)||buttonId<1||!['up','down'].includes(direction))throw new TypeError('درخواست جابه‌جایی معتبر نیست.');
  const c=await pool.getConnection();
  try{
    await c.beginTransaction();
    const [[selected]]=await c.execute('SELECT placement FROM bot_menu_buttons WHERE id=? FOR UPDATE',[buttonId]);
    if(!selected){await c.rollback();throw new Error('کلید موردنظر پیدا نشد.');}
    const [rows]=await c.execute('SELECT id,display_order FROM bot_menu_buttons WHERE placement=? ORDER BY display_order,id FOR UPDATE',[selected.placement]);
    const index=rows.findIndex(row=>Number(row.id)===buttonId),otherIndex=index+(direction==='up'?-1:1);
    if(index<0){await c.rollback();throw new Error('کلید موردنظر پیدا نشد.');}
    if(otherIndex<0||otherIndex>=rows.length){await c.rollback();return false;}
    const current=rows[index],other=rows[otherIndex];
    await c.execute('UPDATE bot_menu_buttons SET display_order=?,updated_by=? WHERE id=?',[other.display_order,actor,current.id]);
    await c.execute('UPDATE bot_menu_buttons SET display_order=?,updated_by=? WHERE id=?',[current.display_order,actor,other.id]);
    await audit(c,actor,'bot_menu_button.reordered',buttonId,{direction});
    await c.commit();return true;
  }catch(error){try{await c.rollback();}catch{}throw error;}finally{c.release();}
}
