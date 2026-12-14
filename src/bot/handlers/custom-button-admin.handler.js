import {Markup} from 'telegraf';
import {pool} from '../../database/pool.js';
import {hasPermission} from '../../modules/admin/admin-role.service.js';
import {listBotMenuButtons,getBotMenuButton,createBotMenuButton,updateBotMenuButton,setBotMenuButtonActive,deleteBotMenuButton,moveBotMenuButton,setBotMenuButtonPlacement} from '../../modules/bot-menu-buttons/bot-menu-buttons.service.js';

async function respond(ctx,text,keyboard){
  const message=ctx.callbackQuery?.message;
  if(message){
    try{
      if(message.text!==undefined)return await ctx.editMessageText(text,keyboard);
      if(message.caption!==undefined)return await ctx.editMessageCaption(text,keyboard);
    }catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;return ctx.reply(text,keyboard);}
  }
  return ctx.reply(text,keyboard);
}
const denied=ctx=>ctx.answerCbQuery('فقط مدیر کل به این بخش دسترسی دارد.',{show_alert:true});
const validAdmin=async ctx=>Boolean(ctx.from?.id&&await hasPermission(ctx.from.id,'*'));
async function showList(ctx){
  const rows=await listBotMenuButtons();
  const buttons=rows.map(row=>[Markup.button.callback((Number(row.is_active)?'🟢 ':'⚫ ')+row.title+' | '+(row.placement==='bottom'?'پایین منو':'زیر کمپین‌ها')+' | ترتیب '+row.display_order,'admin:custom-button:view:'+row.id)]);
  buttons.push([Markup.button.callback('➕ افزودن کلید','admin:custom-button:add')]);
  buttons.push([Markup.button.callback('↩️ بازگشت به تنظیمات ربات','admin:bot-settings')]);
  return respond(ctx,'🔘 مدیریت کلیدهای سفارشی\n\nتعداد کلیدها: '+rows.length+'\nکلیدهای فعال در منوی اصلی کاربران نمایش داده می‌شوند.',Markup.inlineKeyboard(buttons));
}
async function showDetail(ctx,id){
  const button=await getBotMenuButton(id);
  if(!button)return showList(ctx);
  const rows=[
    [Markup.button.callback('✏️ ویرایش عنوان','admin:custom-button:edit-title:'+id)],
    [Markup.button.callback('📝 ویرایش پاسخ','admin:custom-button:edit-response:'+id)],
    [Markup.button.callback(Number(button.is_active)?'🔴 غیرفعال‌سازی':'🟢 فعال‌سازی','admin:custom-button:toggle:'+id)],
    [Markup.button.callback('📍 انتقال به '+(button.placement==='bottom'?'زیر شرکت در قرعه‌کشی':'پایین منو'),'admin:custom-button:placement:'+id)],
    [Markup.button.callback('⬆️ جابه‌جایی به بالا','admin:custom-button:up:'+id),Markup.button.callback('⬇️ جابه‌جایی به پایین','admin:custom-button:down:'+id)],
    [Markup.button.callback('🗑 حذف کلید','admin:custom-button:delete:'+id)],
    [Markup.button.callback('↩️ بازگشت به فهرست','admin:custom-buttons')]
  ];
  return respond(ctx,'🔘 '+button.title+'\nوضعیت: '+(Number(button.is_active)?'فعال':'غیرفعال')+'\nجایگاه: '+(button.placement==='bottom'?'پایین همه کلیدها':'زیر دکمه کمپین‌ها')+'\nترتیب در جایگاه: '+button.display_order+'\n\nپاسخ فعلی:\n'+button.response_text,Markup.inlineKeyboard(rows));
}
async function beginSession(ctx,step,buttonId=null,payload={}){
  const updateId=Number(ctx.update?.update_id);
  if(!Number.isSafeInteger(updateId))throw new TypeError('شناسه به‌روزرسانی تلگرام معتبر نیست.');
  await pool.execute('INSERT INTO bot_menu_button_admin_sessions(telegram_user_id,step,button_id,payload,last_update_id) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>last_update_id,VALUES(step),step),button_id=IF(VALUES(last_update_id)>last_update_id,VALUES(button_id),button_id),payload=IF(VALUES(last_update_id)>last_update_id,VALUES(payload),payload),last_update_id=GREATEST(last_update_id,VALUES(last_update_id)),updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at)',[String(ctx.from.id),step,buttonId,JSON.stringify(payload),updateId]);
}
export function registerCustomButtonAdminHandlers(bot){
  bot.action('admin:custom-buttons',async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);await ctx.answerCbQuery();return showList(ctx);});
  bot.action('admin:custom-button:add',async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);await beginSession(ctx,'create_title');await ctx.answerCbQuery();return respond(ctx,'عنوان کلید جدید را ارسال کنید (حداکثر ۶۴ نویسه).',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:custom-button:cancel')]]));});
  bot.action(/^admin:custom-button:placement:(\d+)$/,async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);const button=await getBotMenuButton(Number(ctx.match[1]));if(!button)return ctx.answerCbQuery('کلید پیدا نشد.',{show_alert:true});const placement=button.placement==='bottom'?'after_lottery':'bottom';await setBotMenuButtonPlacement({id:button.id,placement,adminTelegramId:ctx.from.id});await ctx.answerCbQuery('جایگاه کلید تغییر کرد.');return showDetail(ctx,button.id);});
  bot.action(/^admin:custom-button:create-placement:(after_lottery|bottom)$/,async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);const [[session]]=await pool.execute("SELECT step,payload,last_update_id FROM bot_menu_button_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id)]);if(!session||session.step!=='create_placement')return ctx.answerCbQuery('مرحله ساخت کلید منقضی شده است.',{show_alert:true});const payload=typeof session.payload==='string'?JSON.parse(session.payload):session.payload;await createBotMenuButton({title:payload.title,responseText:payload.responseText,placement:ctx.match[1],adminTelegramId:ctx.from.id});await pool.execute('DELETE FROM bot_menu_button_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),session.last_update_id]);await ctx.answerCbQuery('کلید ساخته شد.');return showList(ctx);});
  bot.action(/^admin:custom-button:view:(\d+)$/,async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);await ctx.answerCbQuery();return showDetail(ctx,Number(ctx.match[1]));});
  bot.action(/^admin:custom-button:edit-title:(\d+)$/,async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);const button=await getBotMenuButton(Number(ctx.match[1]));if(!button)return ctx.answerCbQuery('کلید پیدا نشد.',{show_alert:true});await beginSession(ctx,'edit_title',button.id,{responseText:button.response_text});await ctx.answerCbQuery();return respond(ctx,'عنوان جدید را ارسال کنید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:custom-button:cancel')]]));});
  bot.action(/^admin:custom-button:edit-response:(\d+)$/,async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);const button=await getBotMenuButton(Number(ctx.match[1]));if(!button)return ctx.answerCbQuery('کلید پیدا نشد.',{show_alert:true});await beginSession(ctx,'edit_response',button.id,{title:button.title});await ctx.answerCbQuery();return respond(ctx,'متن پاسخ جدید را ارسال کنید (حداکثر ۴۰۰۰ نویسه).',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:custom-button:cancel')]]));});
  bot.action(/^admin:custom-button:toggle:(\d+)$/,async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);const button=await getBotMenuButton(Number(ctx.match[1]));if(!button)return ctx.answerCbQuery('کلید پیدا نشد.',{show_alert:true});await setBotMenuButtonActive({id:button.id,active:!Number(button.is_active),adminTelegramId:ctx.from.id});await ctx.answerCbQuery('وضعیت کلید تغییر کرد.');return showDetail(ctx,button.id);});
  bot.action(/^admin:custom-button:(up|down):(\d+)$/,async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);await moveBotMenuButton({id:Number(ctx.match[2]),direction:ctx.match[1],adminTelegramId:ctx.from.id});await ctx.answerCbQuery('ترتیب نمایش به‌روزرسانی شد.');return showList(ctx);});
  bot.action(/^admin:custom-button:delete:(\d+)$/,async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);await ctx.answerCbQuery();return respond(ctx,'این کلید حذف شود؟',Markup.inlineKeyboard([[Markup.button.callback('تأیید حذف','admin:custom-button:delete-confirm:'+Number(ctx.match[1]))],[Markup.button.callback('انصراف','admin:custom-button:view:'+Number(ctx.match[1]))]]));});
  bot.action(/^admin:custom-button:delete-confirm:(\d+)$/,async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);await deleteBotMenuButton({id:Number(ctx.match[1]),adminTelegramId:ctx.from.id});await ctx.answerCbQuery('کلید حذف شد.');return showList(ctx);});
  bot.action('admin:custom-button:cancel',async ctx=>{if(!(await validAdmin(ctx)))return denied(ctx);await pool.execute('DELETE FROM bot_menu_button_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);await ctx.answerCbQuery('لغو شد.');return showList(ctx);});
  bot.on('text',async(ctx,next)=>{
    if(!(await validAdmin(ctx)))return next();
    const [[session]]=await pool.execute('SELECT step,button_id,payload,last_update_id,updated_at FROM bot_menu_button_admin_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(ctx.from.id)]);
    if(!session)return next();
    const updateId=Number(ctx.update?.update_id);
    if(!Number.isSafeInteger(updateId)||updateId<=Number(session.last_update_id))return respond(ctx,'این پیام قدیمی یا تکراری است؛ مرحله فعلی را از فهرست کلیدها ادامه دهید.');
    const raw=ctx.message.text.trim();
    if(/^\/cancel(?:@\w+)?$/i.test(raw)){await pool.execute('DELETE FROM bot_menu_button_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);return showList(ctx);}
    if(raw.startsWith('/'))return next();
    if(session.step==='create_title'||session.step==='edit_title'){
      if(!raw||[...raw].length>64)return respond(ctx,'عنوان باید بین ۱ تا ۶۴ نویسه باشد.');
      const payload=typeof session.payload==='string'?JSON.parse(session.payload):session.payload;
      if(session.step==='create_title'){
        await pool.execute("UPDATE bot_menu_button_admin_sessions SET step='create_response',payload=?,last_update_id=?,updated_at=UTC_TIMESTAMP() WHERE telegram_user_id=? AND step='create_title' AND last_update_id=?",[JSON.stringify({title:raw}),updateId,String(ctx.from.id),session.last_update_id]);
        return respond(ctx,'متن پاسخ این کلید را ارسال کنید (حداکثر ۴۰۰۰ نویسه).');
      }
      await updateBotMenuButton({id:session.button_id,title:raw,responseText:payload.responseText,adminTelegramId:ctx.from.id});
    }else if(session.step==='create_response'){
      if(!raw||raw.length>4000)return respond(ctx,'متن پاسخ باید بین ۱ تا ۴۰۰۰ نویسه باشد.');
      const payload=typeof session.payload==='string'?JSON.parse(session.payload):session.payload;
      await pool.execute("UPDATE bot_menu_button_admin_sessions SET step='create_placement',payload=?,last_update_id=?,updated_at=UTC_TIMESTAMP() WHERE telegram_user_id=? AND step='create_response' AND last_update_id=?",[JSON.stringify({title:payload.title,responseText:raw}),updateId,String(ctx.from.id),session.last_update_id]);
      return respond(ctx,'جایگاه نمایش کلید را انتخاب کنید.',Markup.inlineKeyboard([[Markup.button.callback('زیر دکمه شرکت در قرعه‌کشی','admin:custom-button:create-placement:after_lottery')],[Markup.button.callback('پایین همه کلیدهای منو','admin:custom-button:create-placement:bottom')],[Markup.button.callback('✖️ لغو','admin:custom-button:cancel')]]));
    }else if(session.step==='edit_response'){
      if(!raw||raw.length>4000)return respond(ctx,'متن پاسخ باید بین ۱ تا ۴۰۰۰ نویسه باشد.');
      const payload=typeof session.payload==='string'?JSON.parse(session.payload):session.payload;
      const button=await getBotMenuButton(session.button_id);
      if(!button)return respond(ctx,'کلید موردنظر حذف شده است.');
      await updateBotMenuButton({id:button.id,title:payload.title,responseText:raw,adminTelegramId:ctx.from.id});
    }
    await pool.execute('DELETE FROM bot_menu_button_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),session.last_update_id]);
    return showList(ctx);
  });
}
