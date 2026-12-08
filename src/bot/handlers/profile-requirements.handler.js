import {Markup} from 'telegraf';
import {pool} from '../../database/pool.js';
import {completeFirstProfileField,normalizeDateOfBirth,normalizeNationalId,profileFieldLabel} from '../../modules/participants/profile-requirements.service.js';

const fields=new Set(['date_of_birth','national_id']);
const labels={date_of_birth:'تاریخ تولد',national_id:'کد ملی'};
const prompt={date_of_birth:'تاریخ تولد را به تقویم شمسی و به‌شکل ۱۳۷۵/۰۵/۲۱ وارد کنید.',national_id:'کد ملی ۱۰ رقمی خود را وارد کنید.'};

function missingKeyboard(missing){
  const rows=missing.map(field=>[Markup.button.callback('ثبت '+profileFieldLabel(field),'profile:complete:'+field)]);
  rows.push([Markup.button.callback('👤 حساب کاربری','user:account')],[Markup.button.callback('🏠 منوی اصلی','user:home')]);
  return Markup.inlineKeyboard(rows);
}

export function registerProfileRequirementHandlers(bot){
  bot.action(/^profile:complete:(date_of_birth|national_id)$/,async ctx=>{
    const field=ctx.match[1],userId=String(ctx.from.id),updateId=Number(ctx.update?.update_id);
    if(!Number.isSafeInteger(updateId))return ctx.answerCbQuery('درخواست معتبر نیست.',{show_alert:true});
    const [[participant]]=await pool.execute('SELECT '+field+' AS value FROM participants WHERE telegram_user_id=? AND status=\'active\'',[userId]);
    if(!participant)return ctx.answerCbQuery('ابتدا ثبت‌نام را تکمیل کنید.',{show_alert:true});
    if(participant.value)return ctx.answerCbQuery('این اطلاعات قبلاً ثبت شده است؛ برای اصلاح آن درخواست بررسی مدیر ثبت کنید.',{show_alert:true});
    const [[support]]=await pool.execute("SELECT step FROM support_sessions WHERE telegram_user_id=? AND step='admin_reply'",[userId]);
    if(support)return ctx.answerCbQuery('ابتدا پاسخ جاری پشتیبانی را تکمیل کنید.',{show_alert:true});
    await pool.execute(
      'INSERT INTO participant_profile_requirement_sessions(telegram_user_id,step,last_update_id) VALUES(?,?,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>last_update_id,VALUES(step),step),last_update_id=GREATEST(last_update_id,VALUES(last_update_id)),updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at)',
      [userId,field,updateId]
    );
    await ctx.answerCbQuery();
    return ctx.reply(prompt[field],Markup.inlineKeyboard([[Markup.button.callback('❌ لغو','profile:complete:cancel:'+updateId)],[Markup.button.callback('🏠 منوی اصلی','user:home')]]));
  });

  bot.action(/^profile:complete:cancel:(\d{1,16})$/,async ctx=>{
    const expected=Number(ctx.match[1]),updateId=Number(ctx.update?.update_id);
    const [deleted]=await pool.execute('DELETE FROM participant_profile_requirement_sessions WHERE telegram_user_id=? AND last_update_id=? AND last_update_id<?',[String(ctx.from.id),expected,updateId]);
    if(!deleted.affectedRows)return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
    await ctx.answerCbQuery('لغو شد.');
    return ctx.reply('ثبت اطلاعات لغو شد.',Markup.inlineKeyboard([[Markup.button.callback('👤 حساب کاربری','user:account')],[Markup.button.callback('🏠 منوی اصلی','user:home')]]));
  });

  bot.on('text',async(ctx,next)=>{
    const userId=String(ctx.from?.id||'');
    if(!userId)return next();
    const [[session]]=await pool.execute('SELECT step,last_update_id,updated_at FROM participant_profile_requirement_sessions WHERE telegram_user_id=?',[userId]);
    if(!session)return next();
    const updateId=Number(ctx.update?.update_id),last=Number(session.last_update_id);
    if(!Number.isSafeInteger(updateId)||!Number.isSafeInteger(last)||updateId<=last)return;
    if(!fields.has(session.step))return next();
    let value;
    try{value=session.step==='date_of_birth'?normalizeDateOfBirth(ctx.message.text):normalizeNationalId(ctx.message.text);}
    catch(error){return ctx.reply(error.message||'مقدار واردشده معتبر نیست.',Markup.inlineKeyboard([[Markup.button.callback('❌ لغو','profile:complete:cancel:'+last)],[Markup.button.callback('🏠 منوی اصلی','user:home')]]));}
    try{
      const result=await completeFirstProfileField({telegramUserId:userId,field:session.step,value,expectedUpdateId:last,updateId});
      const issued=result.issuance.filter(item=>item.issued);
      const missing=[...new Set(result.issuance.flatMap(item=>item.missing||[]))];
      if(missing.length)return ctx.reply('اطلاعات '+labels[session.step]+' ثبت شد. هنوز اطلاعات دیگری برای صدور بعضی کدها لازم است:',missingKeyboard(missing));
      if(issued.length)return ctx.reply('اطلاعات '+labels[session.step]+' ثبت شد. کدهای واجد شرایط به‌صورت خودکار صادر شدند و از بخش «کدهای من» در دسترس هستند.',Markup.inlineKeyboard([[Markup.button.callback('🎟 کدهای من','user:codes')],[Markup.button.callback('👤 حساب کاربری','user:account')],[Markup.button.callback('🏠 منوی اصلی','user:home')]]));
      return ctx.reply('اطلاعات '+labels[session.step]+' با موفقیت ثبت شد.',Markup.inlineKeyboard([[Markup.button.callback('👤 حساب کاربری','user:account')],[Markup.button.callback('🏠 منوی اصلی','user:home')]]));
    }catch(error){return ctx.reply(error.message||'ثبت اطلاعات انجام نشد. دوباره تلاش کنید.');}
  });
}
