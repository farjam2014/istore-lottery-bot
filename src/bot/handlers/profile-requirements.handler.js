import {Markup} from 'telegraf';
import {pool} from '../../database/pool.js';
import {completeFirstProfileField,normalizeDateOfBirth,normalizeNationalId,profileFieldLabel,missingRequiredProfileFields} from '../../modules/participants/profile-requirements.service.js';
import {hasPermission} from '../../modules/admin/admin-role.service.js';
import {issueCampaignCodes,normalizeRequestedCodeCount} from '../../modules/codes/code-issuance.service.js';
import {enqueueTelegramNotification} from '../../modules/notifications/outbox.service.js';
import {getCorrelationId} from '../../shared/request-context.js';

const fields=new Set(['date_of_birth','national_id']);
const labels={date_of_birth:'تاریخ تولد',national_id:'کد ملی'};
const prompt={date_of_birth:'تاریخ تولد را به تقویم شمسی و به‌شکل ۱۳۷۵/۰۵/۲۱ وارد کنید.',national_id:'کد ملی ۱۰ رقمی خود را وارد کنید.'};

function missingKeyboard(missing){
  const rows=missing.map(field=>[Markup.button.callback('ثبت '+profileFieldLabel(field),'profile:complete:'+field)]);
  rows.push([Markup.button.callback('👤 حساب کاربری','user:account')],[Markup.button.callback('🏠 منوی اصلی','user:home')]);
  return Markup.inlineKeyboard(rows);
}


async function adminRespond(ctx,text,keyboard){
  const message=ctx.callbackQuery?.message;
  if(message){
    try{
      if(message.text!==undefined)return await ctx.editMessageText(text,{reply_markup:keyboard.reply_markup});
      if(message.caption!==undefined)return await ctx.editMessageCaption(text,{reply_markup:keyboard.reply_markup});
    }catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;return ctx.reply(text,keyboard);}
  }
  return ctx.reply(text,keyboard);
}
async function requireCampaignWrite(ctx){
  if(await hasPermission(ctx.from?.id,'campaign.write'))return true;
  await ctx.answerCbQuery('برای این عملیات مجوز ندارید.',{show_alert:true});
  return false;
}
async function showProfileRequirements(ctx,campaignId){
  const [[campaign]]=await pool.execute('SELECT id,title,status,require_date_of_birth,require_national_id FROM campaigns WHERE id=?',[campaignId]);
  if(!campaign)return adminRespond(ctx,'کمپین پیدا نشد.',Markup.inlineKeyboard([[Markup.button.callback('بازگشت','admin:campaign:list')]]));
  const rows=[
    [Markup.button.callback((Number(campaign.require_date_of_birth)?'🟢 ':'⚪ ')+'الزام تاریخ تولد','admin:campaign:profile-requirements:toggle:'+campaignId+':date_of_birth')],
    [Markup.button.callback((Number(campaign.require_national_id)?'🟢 ':'⚪ ')+'الزام کد ملی','admin:campaign:profile-requirements:toggle:'+campaignId+':national_id')],
    [Markup.button.callback('⏳ سفارش‌های تأییدشده فاقد کد','admin:campaign:profile-pending:'+campaignId)],
    [Markup.button.callback('↩️ بازگشت به کمپین','admin:campaign:detail:'+campaignId)]
  ];
  return adminRespond(ctx,'الزامات اطلاعاتی کمپین #'+campaignId+' — '+campaign.title+'\n\nتاریخ تولد: '+(Number(campaign.require_date_of_birth)?'الزامی':'اختیاری')+'\nکد ملی: '+(Number(campaign.require_national_id)?'الزامی':'اختیاری')+'\n\nاین تنظیمات فقط برای ورودی‌های جدید اعمال می‌شوند. قانون هر ورودی قبلی ثابت می‌ماند و اطلاعات موردنیاز پیش از تأیید پرداخت به کاربر نمایش داده نمی‌شود.',Markup.inlineKeyboard(rows));
}
async function showPendingProfileQueue(ctx,campaignId,page=0){
  const [[campaign]]=await pool.execute('SELECT id,title FROM campaigns WHERE id=?',[campaignId]);
  if(!campaign)return adminRespond(ctx,'کمپین پیدا نشد.');
  const limit=8,current=Math.max(0,Number(page)||0);
  const [[count]]=await pool.execute("SELECT COUNT(*) AS total FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id WHERE e.campaign_id=? AND o.status='approved' AND o.code_issuance_status='pending_profile'",[campaignId]);
  const total=Number(count.total),pages=Math.max(1,Math.ceil(total/limit)),safePage=Math.min(current,pages-1);
  const [rows]=await pool.execute(
    "SELECT o.id order_id,o.amount,o.requested_code_count,o.approved_at,p.full_name,e.required_profile_fields,(p.date_of_birth IS NOT NULL) AS date_of_birth,(p.national_id IS NOT NULL) AS national_id FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id JOIN participants p ON p.id=e.participant_id WHERE e.campaign_id=? AND o.status='approved' AND o.code_issuance_status='pending_profile' ORDER BY o.approved_at,o.id LIMIT ? OFFSET ?",
    [campaignId,limit,safePage*limit]
  );
  const buttons=rows.map(row=>{
    const missing=missingRequiredProfileFields(row,row.required_profile_fields);
    return [Markup.button.callback('#'+row.order_id+' | '+String(row.full_name||'بدون نام').slice(0,22)+' | '+missing.map(profileFieldLabel).join('، '),'admin:campaign:profile-pending:order:'+row.order_id)];
  });
  const nav=[];if(safePage>0)nav.push(Markup.button.callback('صفحه قبل','admin:campaign:profile-pending:'+campaignId+':'+(safePage-1)));if(safePage+1<pages)nav.push(Markup.button.callback('صفحه بعد','admin:campaign:profile-pending:'+campaignId+':'+(safePage+1)));if(nav.length)buttons.push(nav);
  buttons.push([Markup.button.callback('↩️ الزامات اطلاعاتی','admin:campaign:profile-requirements:'+campaignId)],[Markup.button.callback('بازگشت به کمپین','admin:campaign:detail:'+campaignId)]);
  return adminRespond(ctx,'صف سفارش‌های پرداخت‌شده و فاقد کد\nکمپین: '+campaign.title+'\nتعداد کل: '+total+' | صفحه '+(safePage+1)+' از '+pages+'\n\nاین سفارش‌ها پرداخت تأییدشده دارند؛ ظرفیت آن‌ها همچنان رزرو است.',Markup.inlineKeyboard(buttons));
}
async function showPendingProfileOrder(ctx,orderId){
  const [[row]]=await pool.execute(
    "SELECT o.id,o.status,o.code_issuance_status,o.requested_code_count,o.amount,e.id entry_id,e.campaign_id,e.required_profile_fields,c.title campaign_title,p.full_name,(p.date_of_birth IS NOT NULL) AS date_of_birth,(p.national_id IS NOT NULL) AS national_id FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id JOIN campaigns c ON c.id=e.campaign_id JOIN participants p ON p.id=e.participant_id WHERE o.id=?",
    [orderId]
  );
  if(!row)return adminRespond(ctx,'سفارش پیدا نشد.');
  const missing=missingRequiredProfileFields(row,row.required_profile_fields);
  const buttons=[];
  if(row.status==='approved'&&row.code_issuance_status==='pending_profile')buttons.push([Markup.button.callback('⚠️ صدور کد با استثنای همین سفارش','admin:campaign:profile-exception:confirm:'+orderId)]);
  buttons.push([Markup.button.callback('بازگشت به صف','admin:campaign:profile-pending:'+row.campaign_id)],[Markup.button.callback('بازگشت به کمپین','admin:campaign:detail:'+row.campaign_id)]);
  return adminRespond(ctx,'سفارش #'+row.id+'\nکمپین: '+row.campaign_title+'\nمشتری: '+row.full_name+'\nمبلغ: '+Number(row.amount).toLocaleString('fa-IR')+' ریال\nتعداد کد: '+Number(row.requested_code_count)+'\nوضعیت پرداخت: تأییدشده\nوضعیت کد: در انتظار اطلاعات\nاطلاعات ناقص: '+(missing.length?missing.map(profileFieldLabel).join('، '):'اطلاعات تکمیل شده؛ صدور خودکار در حال انجام است.')+'\n\nاستثنا فقط برای همین سفارش و همین کمپین ثبت می‌شود و هیچ معافیت دائمی برای مشتری ایجاد نمی‌کند.',Markup.inlineKeyboard(buttons));
}
export async function issueOrderByAdminException(ctx,orderId){
  const connection=await pool.getConnection();
  let campaignId=null,ownerId=null,codes=[],usedException=false;
  try{
    await connection.beginTransaction();
    const [[reference]]=await connection.execute('SELECT e.campaign_id FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id WHERE o.id=?',[orderId]);
    if(!reference)throw new Error('سفارش پیدا نشد.');
    campaignId=Number(reference.campaign_id);
    const [[campaign]]=await connection.execute('SELECT id,status FROM campaigns WHERE id=? FOR UPDATE',[campaignId]);
    const [[orderReference]]=await connection.execute('SELECT campaign_entry_id FROM payment_orders WHERE id=?',[orderId]);
    if(!campaign||!orderReference)throw new Error('این سفارش دیگر در صف صدور کد نیست.');
    const [[entryReference]]=await connection.execute('SELECT participant_id FROM campaign_entries WHERE id=?',[orderReference.campaign_entry_id]);
    if(!entryReference)throw new Error('ورودی کمپین سفارش پیدا نشد.');
    const [[participant]]=await connection.execute('SELECT id,telegram_user_id,(date_of_birth IS NOT NULL) AS date_of_birth,(national_id IS NOT NULL) AS national_id,status FROM participants WHERE id=? FOR UPDATE',[entryReference.participant_id]);
    if(!participant)throw new Error('پروفایل مشتری پیدا نشد.');
    if(participant.status!=='active')throw new Error('حساب مشتری مسدود یا غیرفعال است؛ صدور کد استثنایی مجاز نیست.');
    const [[entry]]=await connection.execute('SELECT id,participant_id,required_profile_fields,status FROM campaign_entries WHERE id=? FOR UPDATE',[orderReference.campaign_entry_id]);
    if(!entry)throw new Error('ورودی کمپین سفارش پیدا نشد.');
    if(!['pending_profile','eligible'].includes(entry.status))throw new Error('ورودی این سفارش دیگر در وضعیت انتظار تکمیل اطلاعات نیست.');
    const [[order]]=await connection.execute("SELECT id,status,code_issuance_status,campaign_entry_id,requested_code_count FROM payment_orders WHERE id=? FOR UPDATE",[orderId]);
    if(!order||order.status!=='approved'||order.code_issuance_status!=='pending_profile')throw new Error('این سفارش دیگر در صف صدور استثنایی نیست.');
    const [[draw]]=await connection.execute("SELECT COUNT(*) AS total FROM campaign_draws WHERE campaign_id=? AND status IN ('prepared','completed')",[campaignId]);
    if(Number(draw.total)>0||campaign.status==='drawn')throw new Error('پس از آماده‌سازی یا تکمیل قرعه‌کشی، صدور کد جدید مجاز نیست.');
    const missing=missingRequiredProfileFields(participant,entry.required_profile_fields);
    const [existingException]=await connection.execute('SELECT order_id FROM payment_order_code_exceptions WHERE order_id=?',[orderId]);
    usedException=existingException.length>0;
    if(missing.length&&!existingException.length){
      await connection.execute('INSERT INTO payment_order_code_exceptions(order_id,campaign_id,admin_telegram_id,reason) VALUES(?,?,?,NULL)',[orderId,campaignId,String(ctx.from.id)]);
      usedException=true;
    }
    const target=normalizeRequestedCodeCount(order.requested_code_count);
    const [[count]]=await connection.execute('SELECT COUNT(*) AS total FROM campaign_codes WHERE payment_order_id=?',[orderId]);
    if(Number(count.total)===0)codes=await issueCampaignCodes(connection,entry.id,campaignId,target,orderId);
    else{
      if(Number(count.total)!==target)throw new Error('تعداد کدهای این سفارش ناقص است؛ برای جلوگیری از صدور تکراری عملیات متوقف شد.');
      const [existing]=await connection.execute('SELECT code FROM campaign_codes WHERE payment_order_id=? ORDER BY id',[orderId]);
      codes=existing.map(item=>item.code);
    }
    await connection.execute("UPDATE campaign_entries SET status='eligible' WHERE id=?",[entry.id]);
    await connection.execute("UPDATE payment_orders SET code_issuance_status=? WHERE id=? AND status='approved' AND code_issuance_status='pending_profile'",[usedException?'exception_issued':'issued',orderId]);
    await connection.execute('INSERT INTO payment_events(order_id,actor_telegram_id,event_type,details) VALUES(?,?,?,?)',[orderId,String(ctx.from.id),usedException?'admin_exception_codes_issued':'codes_issued_after_profile_completion',JSON.stringify({codeCount:codes.length})]);
    await connection.execute('INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',[String(ctx.from.id),getCorrelationId(),usedException?'payment.code_issuance_exception':'payment.codes_issued_by_admin','payment_order',orderId,JSON.stringify({campaignId,exceptionApplied:usedException,codeCount:codes.length,reason:null})]);
    ownerId=String(participant.telegram_user_id);
    await enqueueTelegramNotification({chatId:ownerId,text:'کدهای سفارش پرداخت‌شده شما صادر شد:\n'+codes.join('\n'),executor:connection});
    await connection.commit();
  }catch(error){await connection.rollback();throw error;}
  finally{connection.release();}
  return {campaignId,ownerId,codes,usedException};
}

export function registerProfileRequirementHandlers(bot){
  bot.action(/^profile:complete:(date_of_birth|national_id)$/,async ctx=>{
    const field=ctx.match[1],userId=String(ctx.from.id),updateId=Number(ctx.update?.update_id);
    if(!Number.isSafeInteger(updateId))return ctx.answerCbQuery('درخواست معتبر نیست.',{show_alert:true});
    const connection=await pool.getConnection();
    try{
      await connection.beginTransaction();
      const [[participant]]=await connection.execute("SELECT id,("+field+" IS NOT NULL) AS has_value FROM participants WHERE telegram_user_id=? AND status='active' FOR UPDATE",[userId]);
      if(!participant)throw new Error('ابتدا ثبت‌نام را تکمیل کنید.');
      if(participant.has_value)throw new Error('این اطلاعات قبلاً ثبت شده است؛ برای اصلاح آن درخواست بررسی مدیر ثبت کنید.');
      await connection.execute('DELETE FROM support_sessions WHERE telegram_user_id=? AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[userId]);
      await connection.execute('DELETE FROM profile_change_sessions WHERE telegram_user_id=? AND created_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[userId]);
      const [[support]]=await connection.execute('SELECT step,last_update_id FROM support_sessions WHERE telegram_user_id=? FOR UPDATE',[userId]);
      if(support?.step==='admin_reply')throw new Error('ابتدا پاسخ جاری پشتیبانی را تکمیل کنید.');
      const [[profileSession]]=await connection.execute('SELECT step FROM profile_change_sessions WHERE telegram_user_id=? FOR UPDATE',[userId]);
      if(profileSession)throw new Error('ابتدا فرایند اصلاح اطلاعات جاری را تکمیل یا لغو کنید.');
      if(support)throw new Error('ابتدا فرایند پشتیبانی جاری را تکمیل یا لغو کنید.');
      const [[current]]=await connection.execute('SELECT last_update_id FROM participant_profile_requirement_sessions WHERE telegram_user_id=? FOR UPDATE',[userId]);
      if(current&&updateId<=Number(current.last_update_id))throw new Error('این دکمه قدیمی است؛ از حساب کاربری دوباره شروع کنید.');
      await connection.execute(
        'INSERT INTO participant_profile_requirement_sessions(telegram_user_id,step,last_update_id) VALUES(?,?,?) ON DUPLICATE KEY UPDATE step=VALUES(step),last_update_id=VALUES(last_update_id),updated_at=UTC_TIMESTAMP()',
        [userId,field,updateId]
      );
      await connection.commit();
    }catch(error){await connection.rollback();return ctx.answerCbQuery(error.message||'شروع ثبت اطلاعات ناموفق بود.',{show_alert:true});}
    finally{connection.release();}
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
    const [[session]]=await pool.execute('SELECT step,last_update_id,updated_at FROM participant_profile_requirement_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[userId]);
    if(!session){const [expired]=await pool.execute('DELETE FROM participant_profile_requirement_sessions WHERE telegram_user_id=? AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[userId]);if(expired.affectedRows)return ctx.reply('نشست ثبت اطلاعات منقضی شده است. از بخش حساب کاربری دوباره شروع کنید.',Markup.inlineKeyboard([[Markup.button.callback('👤 حساب کاربری','user:account')],[Markup.button.callback('🏠 منوی اصلی','user:home')]]));return next();}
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

  bot.action(/^admin:campaign:profile-requirements:(\d+)$/,async ctx=>{
    if(!await requireCampaignWrite(ctx))return;
    await ctx.answerCbQuery();
    return showProfileRequirements(ctx,Number(ctx.match[1]));
  });
  bot.action(/^admin:campaign:profile-requirements:toggle:(\d+):(date_of_birth|national_id)$/,async ctx=>{
    if(!await requireCampaignWrite(ctx))return;
    const campaignId=Number(ctx.match[1]),field=ctx.match[2],column=field==='date_of_birth'?'require_date_of_birth':'require_national_id',connection=await pool.getConnection();
    try{
      await connection.beginTransaction();
      const [[campaign]]=await connection.execute('SELECT id,status,'+column+' AS current_value FROM campaigns WHERE id=? FOR UPDATE',[campaignId]);
      if(!campaign)throw new Error('کمپین پیدا نشد.');
      if(['drawn','archived'].includes(campaign.status))throw new Error('تنظیمات کمپین قرعه‌کشی‌شده یا بایگانی‌شده قابل تغییر نیست.');
      const next=Number(campaign.current_value)?0:1;
      await connection.execute('UPDATE campaigns SET '+column+'=? WHERE id=?',[next,campaignId]);
      await connection.execute('INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',[String(ctx.from.id),getCorrelationId(),'campaign.profile_requirement_changed','campaign',campaignId,JSON.stringify({field,from:Number(campaign.current_value),to:next,appliesTo:'new_entries_only'})]);
      await connection.commit();
    }catch(error){await connection.rollback();return ctx.answerCbQuery(error.message||'تغییر تنظیمات ناموفق بود.',{show_alert:true});}
    finally{connection.release();}
    await ctx.answerCbQuery('تنظیمات ذخیره شد.');
    return showProfileRequirements(ctx,campaignId);
  });
  bot.action(/^admin:campaign:profile-pending:(\d+)(?::(\d+))?$/,async ctx=>{
    if(!await requireCampaignWrite(ctx))return;
    await ctx.answerCbQuery();
    return showPendingProfileQueue(ctx,Number(ctx.match[1]),Number(ctx.match[2]||0));
  });
  bot.action(/^admin:campaign:profile-pending:order:(\d+)$/,async ctx=>{
    if(!await requireCampaignWrite(ctx))return;
    await ctx.answerCbQuery();
    return showPendingProfileOrder(ctx,Number(ctx.match[1]));
  });
  bot.action(/^admin:campaign:profile-exception:confirm:(\d+)$/,async ctx=>{
    if(!await requireCampaignWrite(ctx))return;
    const orderId=Number(ctx.match[1]);
    await ctx.answerCbQuery();
    return adminRespond(ctx,'تأیید نهایی صدور استثنایی کد برای سفارش #'+orderId+'؟\n\nدر صورت تأیید، فقط همین سفارش و همین کمپین از الزام اطلاعاتی معاف می‌شود. پروفایل مشتری تغییر نمی‌کند و این تصمیم برای کمپین‌های بعدی معتبر نیست.',Markup.inlineKeyboard([[Markup.button.callback('تأیید و صدور کد','admin:campaign:profile-exception:execute:'+orderId)],[Markup.button.callback('انصراف و بازگشت','admin:campaign:profile-pending:order:'+orderId)]]));
  });
  bot.action(/^admin:campaign:profile-exception:execute:(\d+)$/,async ctx=>{
    if(!await requireCampaignWrite(ctx))return;
    let result;
    try{result=await issueOrderByAdminException(ctx,Number(ctx.match[1]));}
    catch(error){return ctx.answerCbQuery(error.message||'صدور استثنایی انجام نشد.',{show_alert:true});}
    await ctx.answerCbQuery(result.usedException?'استثنا فقط برای همین سفارش ثبت شد.':'اطلاعات تکمیل شده بود؛ کدها بدون استثنا صادر شدند.');
    return adminRespond(ctx,'کدهای سفارش #'+ctx.match[1]+' صادر شدند.\n'+result.codes.join('\n'),Markup.inlineKeyboard([[Markup.button.callback('بازگشت به صف','admin:campaign:profile-pending:'+result.campaignId)],[Markup.button.callback('مشاهده کمپین','admin:campaign:detail:'+result.campaignId)]]));
  });
}
