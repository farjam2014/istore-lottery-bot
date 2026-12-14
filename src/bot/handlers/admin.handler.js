import {createHash,randomBytes} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {logger} from '../../shared/logger.js';
import {config} from '../../config/env.js';
import {pool} from '../../database/pool.js';
import {Markup} from 'telegraf';
import {listPendingReceipts} from '../../modules/payments/payment.service.js';
import {toCsv} from '../../shared/csv.js';
import {hasPermission,isConfiguredSystemOwner,getAdminRole} from '../../modules/admin/admin-role.service.js';
import {changeAdminRole,setAdminActive,assignAdminRoleFromSession} from '../../modules/admin/admin-access.service.js';
import {getManagementReport,reportRows} from '../../modules/reports/management-report.service.js';
import {normalizeFullName,normalizePhone,normalizeInstagram} from '../../modules/participants/participant.service.js';
import {normalizeDateOfBirth,normalizeNationalId,issuePendingCodesForParticipant} from '../../modules/participants/profile-requirements.service.js';
import {buildParticipantSearch,paginateParticipantResults} from '../../modules/participants/participant-admin-search.js';
import {listManagedOrders,searchManagedOrders,getManagedOrderDetail,exportManagedOrders} from '../../modules/payments/payment-admin.service.js';
import {enqueueTelegramNotification} from '../../modules/notifications/outbox.service.js';
import {retryOutboxNotification} from '../../modules/notifications/outbox-admin.service.js';
import {getCorrelationId} from '../../shared/request-context.js';
import {listPaymentCards,getPaymentCard,createPaymentCard,updatePaymentCard,setDefaultPaymentCard,setPaymentCardActive,normalizeCardNumber} from '../../modules/payments/bank-card.service.js';
import {isTelegramCommandText} from '../../modules/admin/admin-role-session.js';
import {clearAdminTextSessions} from '../../modules/admin/admin-text-sessions.js';
import {formatTehranDate,formatTehranDateTime,parseJalaliDateTime,parseUtcDateTime} from '../../shared/datetime.js';
import {prepareCampaignDraw,completeCampaignDraw} from '../../modules/draw/draw.service.js';
import {getCampaignDrawProof} from '../../modules/draw/draw-proof.service.js';
import {isValidPublicationReference} from '../../modules/draw/draw-verifier.js';
import {archiveCampaign,closeCampaign,setCampaignStatus,createCampaignFromWizard,copyCampaign} from '../../modules/campaigns/campaign-admin.service.js';
import {isOlderAdminWizardReplay,isExpiredAdminWizardSession,isStaleAdminReplyUpdate,advanceAdminWizard} from '../../modules/admin/admin-wizard-replay.js';
import {BOT_SETTING_KEYS,getBotSettings,setBotSetting} from '../../modules/bot-settings/bot-settings.service.js';

function safeOutboxErrorLabel(value){
  const known=new Set(['invalid_payload','telegram_http_408_timeout','telegram_http_429','telegram_http_4xx','telegram_http_5xx','network_or_unknown','marketing_opted_out','manually_requeued','Delivery outcome unknown after worker lease expired']);
  return known.has(String(value||''))?String(value):'legacy_error_redacted';
}

async function isAdmin(ctx){
  const id=ctx.from?.id;if(!id)return false;
  // Resolve active storefront sessions before the wildcard manager shortcut.
  // A stale campaign wizard must not consume text/photo intended for the store.
  if(ctx.message?.text||ctx.message?.photo){
    const [[storeSession]]=await pool.execute('SELECT step FROM store_admin_sessions WHERE telegram_user_id=?',[String(id)]);
    if(storeSession){
      const [[staleWizard]]=await pool.execute('SELECT step FROM admin_wizards WHERE telegram_user_id=?',[String(id)]);
      if(staleWizard)return false;
      return hasPermission(id,'store.manage');
    }
  }
  if(await hasPermission(id,'*'))return true;
  if(ctx.callbackQuery){
    const data=ctx.callbackQuery.data||'';
    if(data.startsWith('admin:roles'))return false;
    if(data.startsWith('admin:campaign:draw:'))return hasPermission(id,'campaign.draw');
    if(data.startsWith('admin:campaign'))return hasPermission(id,'campaign.write');
    if(data.startsWith('admin:participants:export'))return hasPermission(id,'participant.export');
    if(data==='admin:participants:search')return hasPermission(id,'participant.directory.read');
    if(data.startsWith('admin:participant:'))return hasPermission(id,data.includes(':block:')||data.includes(':unblock:')?'participant.manage':'participant.directory.read');
    if(data.startsWith('admin:participants'))return hasPermission(id,'participant.directory.read');
    if(data.startsWith('admin:support:reply'))return hasPermission(id,'support.reply');
    if(data.startsWith('admin:support:assign')||data.startsWith('admin:support:status')||data.startsWith('admin:support:priority'))return hasPermission(id,'support.manage');
    if(data.startsWith('admin:support'))return hasPermission(id,'support.read');
    if(data==='admin:payment:export')return hasPermission(id,'payment.export');
    if(data.startsWith('admin:payments')||data.startsWith('admin:payment:order:')||data==='admin:payment:search')return hasPermission(id,'payment.read');
    if(data==='admin:payment-settings'||data==='admin:payment-cards'||data.startsWith('admin:payment-card:'))return hasPermission(id,'payment.settings');
    if(data==='admin:stats'||data.startsWith('admin:reports')||data.startsWith('admin:report:'))return hasPermission(id,'report.read');
    if(data==='admin:home')return (await hasPermission(id,'dashboard.read'))||(await hasPermission(id,'campaign.read'))||(await hasPermission(id,'store.manage'));
    return false;
  }
  if(ctx.message?.text?.startsWith('/admin'))return (await hasPermission(id,'dashboard.read'))||(await hasPermission(id,'store.manage'));
  if(ctx.message?.text){
    const [[paySession]]=await pool.execute('SELECT step FROM payment_admin_sessions WHERE telegram_user_id=? AND created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(id)]);if(paySession?.step==='search_order')return hasPermission(id,'payment.read');
    const [[searchSession]]=await pool.execute("SELECT step FROM admin_search_sessions WHERE telegram_user_id=? AND created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(id)]);if(searchSession?.step==='participant')return hasPermission(id,'participant.directory.read');if(searchSession?.step==='campaign_code')return (await hasPermission(id,'campaign.read'))&&(await hasPermission(id,'participant.read'));
    const [[session]]=await pool.execute('SELECT step FROM support_sessions WHERE telegram_user_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(id)]);
    if(session?.step==='admin_reply')return hasPermission(id,'support.reply');
    const [[cardSession]]=await pool.execute('SELECT step FROM payment_card_admin_sessions WHERE telegram_user_id=?',[String(id)]);if(cardSession)return hasPermission(id,'payment.settings');
    const [[wizard]]=await pool.execute('SELECT step FROM admin_wizards WHERE telegram_user_id=?',[String(id)]);
    if(wizard?.step==='payment_settings')return hasPermission(id,'payment.settings');
    if(['draw_publication_reference','draw_publication_confirm'].includes(wizard?.step))return hasPermission(id,'campaign.draw');
    if(wizard?.step==='payment_reject')return hasPermission(id,'payment.review');
    const [[storeSession]]=await pool.execute('SELECT step FROM store_admin_sessions WHERE telegram_user_id=?',[String(id)]);
    if(storeSession){const [[staleWizard]]=await pool.execute('SELECT step FROM admin_wizards WHERE telegram_user_id=?',[String(id)]);if(staleWizard)return false;return hasPermission(id,'store.manage');}
    return hasPermission(id,'campaign.write');
  }
  if(ctx.message?.photo){
    const [[cardSession]]=await pool.execute('SELECT step FROM payment_card_admin_sessions WHERE telegram_user_id=?',[String(id)]);
    if(cardSession?.step==='poster')return hasPermission(id,'payment.settings');
    const [[storeSession]]=await pool.execute('SELECT step FROM store_admin_sessions WHERE telegram_user_id=?',[String(id)]);
    if(storeSession){const [[staleWizard]]=await pool.execute('SELECT step FROM admin_wizards WHERE telegram_user_id=?',[String(id)]);if(staleWizard)return false;return hasPermission(id,'store.manage');}
    return hasPermission(id,'campaign.write');
  }
  return false;
}
async function respond(ctx,...args){
  const message=ctx.callbackQuery?.message;
  if(message){
    try{
      if(message.text!==undefined)return await ctx.editMessageText(...args);
      if(message.caption!==undefined)return await ctx.editMessageCaption(...args);
    }catch(error){
      if(/message is not modified/i.test(String(error?.message||'')))return;
      return ctx.reply(...args);
    }
  }
  return ctx.reply(...args);
}
const can=async(ctx,permission)=>hasPermission(ctx.from?.id,permission);
const deny=ctx=>ctx.answerCbQuery('برای این عملیات مجوز ندارید.',{show_alert:true});
const adminRoleTitle=role=>({super_admin:'مدیر کل',general_manager:'مدیر کل',campaign_manager:'مدیر کمپین',finance_manager:'مدیر مالی',support_agent:'اپراتور پشتیبانی',store_manager:'مدیر فروشگاه'}[role]||role);
const menu=role=>{
  const buttons=[];
  const allow=p=>role==='system_owner'||role==='general_manager'||(rolePermissionsForMenu[role]||[]).includes(p);
  if(allow('campaign.write'))buttons.push(Markup.button.callback('🎯 مدیریت کمپین‌ها','admin:campaigns'));
  if(allow('participant.directory.read'))buttons.push(Markup.button.callback('👥 مدیریت شرکت‌کنندگان','admin:participants'));
  if(allow('support.read'))buttons.push(Markup.button.callback('💬 تیکت‌های پشتیبانی','admin:support'));
  if(role==='system_owner')buttons.push(Markup.button.callback('🛡 مدیران و نقش‌ها','admin:roles'));
  if(allow('report.read'))buttons.push(Markup.button.callback('📊 گزارش‌ها و عملکرد مالی','admin:reports'));
  if(allow('payment.read'))buttons.push(Markup.button.callback('🧾 سفارش‌ها و پرداخت‌ها','admin:payments'));
  if(allow('payment.settings'))buttons.push(Markup.button.callback('💳 مدیریت کارت‌های بانکی','admin:payment-cards'));
  if(allow('store.manage'))buttons.push(Markup.button.callback('🛍 مدیریت فروشگاه','admin:store:manage'));
  if(role==='system_owner'||role==='general_manager')buttons.push(Markup.button.callback('📝 اصلاح پروفایل','admin:profile-requests'));
  if(role==='system_owner'||role==='general_manager')buttons.push(Markup.button.callback('🩺 سلامت سامانه','admin:system'));
  if(role==='system_owner'||role==='general_manager')buttons.push(Markup.button.callback('⚙️ تنظیمات ربات','admin:bot-settings'));
  if(role==='system_owner'||role==='general_manager')buttons.push(Markup.button.callback('📣 مرکز پیام','admin:message-center'));
  else if(allow('campaign.write'))buttons.push(Markup.button.callback('📣 پیام‌رسانی کمپین','admin:message-center:targeted'));
  if(allow('discount.manage')||allow('discount.redeem'))buttons.push(Markup.button.callback('🎫 مدیریت تخفیف‌ها','admin:discounts'));
  const rows=[];
  for(let i=0;i<buttons.length;i+=2)rows.push(buttons.slice(i,i+2));
  return Markup.inlineKeyboard(rows);
};
const rolePermissionsForMenu={
  campaign_manager:['campaign.write'],
  finance_manager:['payment.read','payment.settings','report.read'],
  support_agent:['support.read'],
  store_manager:['store.manage']
};

const campaignMenu=()=>Markup.inlineKeyboard([
  [Markup.button.callback('➕ افزودن کمپین','admin:campaign:add'),Markup.button.callback('📋 فهرست کمپین‌ها','admin:campaign:list')],
  [Markup.button.callback('↩️ بازگشت به مدیریت','admin:home')]
]);
const typeMenu=(selected=null,cursor)=>Markup.inlineKeyboard([
  [Markup.button.callback((selected==='free'?'🔘 ':'🟢 ')+'رایگان','admin:campaign:type:free')],
  [Markup.button.callback((selected==='paid'?'🔘 ':'💳 ')+'پولی','admin:campaign:type:paid')],
  [Markup.button.callback('ادامه','admin:campaign:continue')],
  [Markup.button.callback('لغو','admin:campaign:cancel:'+cursor)]
]);
async function getWizard(id){const [r]=await pool.execute('SELECT step,payload,last_update_id,updated_at FROM admin_wizards WHERE telegram_user_id=?',[String(id)]);if(!r[0])return null;if(isExpiredAdminWizardSession(r[0].updated_at)){await pool.execute('DELETE FROM admin_wizards WHERE telegram_user_id=? AND step=? AND updated_at=? AND last_update_id <=> ?',[String(id),r[0].step,r[0].updated_at,r[0].last_update_id]);return {expired:true};}return {step:r[0].step,payload:typeof r[0].payload==='string'?JSON.parse(r[0].payload):r[0].payload,lastUpdateId:r[0].last_update_id===null?null:Number(r[0].last_update_id)};}
async function saveWizard(id,step,payload,updateId){const cursor=Number(updateId);if(!Number.isSafeInteger(cursor))throw new TypeError('Telegram update ID is required for admin wizard advancement.');await clearAdminTextSessions({telegramUserId:id,keep:'admin_wizards'});await pool.execute('INSERT INTO admin_wizards(telegram_user_id,step,payload,last_update_id) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),VALUES(step),step),payload=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),VALUES(payload),payload),last_update_id=GREATEST(COALESCE(last_update_id,-1),VALUES(last_update_id))',[String(id),step,JSON.stringify(payload),cursor]);}
async function advanceWizard(id,wizard,step,payload,updateId){return advanceAdminWizard({execute:pool.execute.bind(pool),telegramUserId:id,expectedStep:wizard.step,expectedLastUpdateId:wizard.lastUpdateId,step,payload,updateId});}
async function clearWizard(id){await pool.execute('DELETE FROM admin_wizards WHERE telegram_user_id=?',[String(id)]);}
async function audit(id,action,type,entityId,details={}){await pool.execute('INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',[String(id),getCorrelationId(),action,type,entityId,JSON.stringify(details)]);}
async function showPaymentCards(ctx){
  await pool.execute('DELETE FROM payment_card_admin_sessions WHERE updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)');
  const cards=await listPaymentCards();
  const buttons=cards.map(card=>[Markup.button.callback(
    (Number(card.is_active)?'🟢 ':'⚫ ')+(Number(card.is_default)?'⭐ ':'')+card.bank_name+' •••• '+card.card_number.slice(-4),
    'admin:payment-card:view:'+card.id
  )]);
  buttons.push([Markup.button.callback('➕ افزودن کارت جدید','admin:payment-card:add')]);
  buttons.push([Markup.button.callback('↩️ بازگشت به پنل','admin:home')]);
  return respond(ctx,'💳 مدیریت کارت‌های بانکی\n\nکارت فعال و پیش‌فرض برای سفارش‌های جدید استفاده می‌شود. اطلاعات کارت سفارش‌های قبلی ثابت می‌ماند.\n\nتعداد کارت‌ها: '+cards.length,Markup.inlineKeyboard(buttons));
}
async function beginPaymentCardSession(ctx,step,cardId=null,payload={}){
  const updateId=Number(ctx.update?.update_id);if(!Number.isSafeInteger(updateId))throw new TypeError('Telegram update ID is required for payment-card wizard advancement.');
  await clearAdminTextSessions({telegramUserId:ctx.from.id,keep:'payment_card_admin_sessions'});
  await pool.execute('INSERT INTO payment_card_admin_sessions(telegram_user_id,step,card_id,payload,last_update_id) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),VALUES(step),step),card_id=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),VALUES(card_id),card_id),payload=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),VALUES(payload),payload),last_update_id=GREATEST(COALESCE(last_update_id,-1),VALUES(last_update_id))',[String(ctx.from.id),step,cardId,JSON.stringify(payload),updateId]);
}
async function advancePaymentCardSession(ctx,expectedStep,step,payload){
  const updateId=Number(ctx.update?.update_id);if(!Number.isSafeInteger(updateId))throw new TypeError('Telegram update ID is required for payment-card wizard advancement.');
  const [result]=await pool.execute('UPDATE payment_card_admin_sessions SET step=?,payload=?,last_update_id=? WHERE telegram_user_id=? AND step=? AND (last_update_id IS NULL OR last_update_id<?)',[step,JSON.stringify(payload),updateId,String(ctx.from.id),expectedStep,updateId]);
  if(!result.affectedRows)throw new Error('مرحله ثبت کارت تغییر کرده یا این پیام قبلاً پردازش شده است؛ فهرست کارت‌ها را دوباره باز کنید.');
}
async function finishPaymentCardSession(ctx,expectedStep,cardId,payload){
  const updateId=Number(ctx.update?.update_id);
  await advancePaymentCardSession(ctx,expectedStep,'saving',payload);
  if(cardId)await updatePaymentCard(Number(cardId),payload,ctx.from.id);
  else await createPaymentCard(payload,ctx.from.id);
  const [deleted]=await pool.execute('DELETE FROM payment_card_admin_sessions WHERE telegram_user_id=? AND step=\'saving\' AND last_update_id=?',[String(ctx.from.id),updateId]);
  if(!deleted.affectedRows)throw new Error('کارت ذخیره شد، اما نشست تغییر کرده است؛ فهرست کارت‌ها را بررسی کنید.');
  return showPaymentCards(ctx);
}
async function showPaymentCardInput(ctx,editing=false){
  return respond(ctx,(editing?'✏️ ویرایش کارت بانکی':'➕ افزودن کارت بانکی')+'\n\nمرحله ۱ از ۴: نام بانک را ارسال کنید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:payment-card:cancel:'+ctx.update.update_id),Markup.button.callback('↩️ فهرست کارت‌ها','admin:payment-cards')]]));
}
function slugify(title){const suffix=randomBytes(3).toString('hex');const base=title.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g,'-').replace(/^-|-$/g,'').slice(0,55)||'campaign';return `${base}-${suffix}`;}
const CAMPAIGNS_PER_PAGE=6;
const campaignStatusLabel=status=>({draft:'پیش‌نویس',scheduled:'زمان‌بندی‌شده',open:'فعال',paused:'متوقف',closed:'بسته',drawn:'قرعه‌کشی‌شده',archived:'بایگانی'}[status]||status);
async function showCampaignList(ctx,page=0){
  const [[counts]]=await pool.execute("SELECT COUNT(*) total, SUM(status='draft') drafts, SUM(status='open') active, SUM(participation_type='paid') paid FROM campaigns");
  const total=Number(counts.total||0),pages=Math.max(1,Math.ceil(total/CAMPAIGNS_PER_PAGE));
  const current=Math.min(Math.max(0,Number.isInteger(page)?page:0),pages-1);
  const offset=current*CAMPAIGNS_PER_PAGE;
  const [rows]=await pool.execute("SELECT id,title,status,participation_type FROM campaigns ORDER BY id DESC LIMIT ? OFFSET ?",[CAMPAIGNS_PER_PAGE,offset]);
  const buttons=rows.map(row=>[Markup.button.callback(
    (row.status==='draft'?'📝 ':row.status==='open'?'🟢 ':row.status==='archived'?'🗄 ':'⚪ ')+
    '#'+row.id+' '+String(row.title||'بدون عنوان').slice(0,42)+' · '+(row.participation_type==='paid'?'پولی':'رایگان'),
    'admin:campaign:detail:'+row.id
  )]);
  if(pages>1){
    const nav=[];
    if(current>0)nav.push(Markup.button.callback('⬅️ قبلی','admin:campaign:list:page:'+(current-1)));
    nav.push(Markup.button.callback((current+1)+' از '+pages,'admin:campaign:list:page:'+current));
    if(current<pages-1)nav.push(Markup.button.callback('بعدی ➡️','admin:campaign:list:page:'+(current+1)));
    buttons.push(nav);
  }
  buttons.push([Markup.button.callback('➕ افزودن کمپین','admin:campaign:add')]);
  buttons.push([Markup.button.callback('↩️ بازگشت به مدیریت','admin:home')]);
  const message='🎯 مدیریت کمپین‌ها\n\nکل کمپین‌ها: '+total+
    '\nپیش‌نویس: '+Number(counts.drafts||0)+' · فعال: '+Number(counts.active||0)+
    ' · پولی: '+Number(counts.paid||0)+'\n\nبرای مشاهده جزئیات، یک کمپین را انتخاب کنید.'+
    (total?'\nنمایش '+(offset+1)+' تا '+(offset+rows.length)+' از '+total:'\nهنوز کمپینی ایجاد نشده است.');
  return respond(ctx,message,Markup.inlineKeyboard(buttons));
}
async function showCampaignDetail(ctx,id){
  const [[c]]=await pool.execute("SELECT id,title,description,status,participation_type,entry_price,prize_title,starts_at,ends_at,draw_at,capacity,codes_per_entry,require_date_of_birth,require_national_id,(SELECT COUNT(*) FROM campaign_codes cc WHERE cc.campaign_id=campaigns.id) code_count,(SELECT COUNT(*) FROM campaign_entries ce WHERE ce.campaign_id=campaigns.id AND ce.status IN ('eligible','pending_payment','pending_profile')) participant_count,((SELECT COALESCE(SUM(o.requested_code_count),0) FROM payment_orders o JOIN campaign_entries pe ON pe.id=o.campaign_entry_id WHERE pe.campaign_id=campaigns.id AND (o.status='under_review' OR (o.status IN ('awaiting_receipt','rejected') AND o.expires_at>UTC_TIMESTAMP()) OR (o.status='approved' AND o.code_issuance_status='pending_profile'))) + (SELECT COUNT(*)*campaigns.codes_per_entry FROM campaign_entries fe WHERE fe.campaign_id=campaigns.id AND fe.status='pending_profile' AND NOT EXISTS (SELECT 1 FROM payment_orders fo WHERE fo.campaign_entry_id=fe.id))) reserved_code_count,(SELECT id FROM campaign_draws WHERE campaign_id=campaigns.id AND status='prepared' ORDER BY id DESC LIMIT 1) prepared_draw_id,(SELECT commitment_published_at FROM campaign_draws WHERE campaign_id=campaigns.id AND status='prepared' ORDER BY id DESC LIMIT 1) commitment_published_at,(SELECT COUNT(*) FROM payment_orders po JOIN campaign_entries pe ON pe.id=po.campaign_entry_id WHERE pe.campaign_id=campaigns.id AND po.status='approved' AND po.code_issuance_status='pending_profile') pending_profile_order_count FROM campaigns WHERE id=?",[id]);
  if(!c)return respond(ctx,'کمپین پیدا نشد.',Markup.inlineKeyboard([[Markup.button.callback('↩️ بازگشت به فهرست','admin:campaign:list')]]));
  const actions=[];
  const canDraw=await hasPermission(ctx.from?.id,'campaign.draw');
  const canExportParticipantData=await hasPermission(ctx.from?.id,'participant.export');
  if(['draft','scheduled','paused','open'].includes(c.status)){const action=c.status==='open'?'pause':'activate';actions.push([Markup.button.callback(action==='pause'?'⏸ توقف کمپین':'▶️ فعال‌سازی کمپین','admin:campaign:toggle:'+c.id+':'+action+':'+c.status)]);}
  if(['open','paused','scheduled'].includes(c.status))actions.push([Markup.button.callback('🔒 بستن کمپین و آماده‌سازی قرعه‌کشی','admin:campaign:close:'+c.id)]);
  if(c.status==='draft')actions.push([Markup.button.callback('✏️ ویرایش مشخصات','admin:campaign:edit-menu:'+c.id)]);
  actions.push([Markup.button.callback('🧾 الزامات اطلاعاتی','admin:campaign:profile-requirements:'+c.id)]);
  actions.push([Markup.button.callback('⏳ سفارش‌های تأییدشده فاقد کد ('+Number(c.pending_profile_order_count||0)+')','admin:campaign:profile-pending:'+c.id)]);
  actions.push([Markup.button.callback('📄 کپی به‌عنوان پیش‌نویس','admin:campaign:copy:'+c.id)]);
  actions.push([Markup.button.callback('🔎 جست‌وجوی کدهای کمپین','admin:campaign:codes:search:'+c.id)]);
  if(canExportParticipantData)actions.push([Markup.button.callback('📥 خروجی CSV کدها','admin:campaign:codes:export:'+c.id)]);
  if(canExportParticipantData)actions.push([Markup.button.callback('📄 اسامی و کدهای دوره (PDF)','admin:campaign:participants:pdf:'+c.id)]);
  if(canDraw&&c.status==='closed'&&c.prepared_draw_id&&!c.commitment_published_at)actions.push([Markup.button.callback('🔗 ثبت انتشار Commitment','admin:campaign:draw:publish:'+c.prepared_draw_id)]);
  else if(canDraw&&c.status==='closed'&&c.prepared_draw_id&&c.commitment_published_at)actions.push([Markup.button.callback('▶️ اجرای قرعه‌کشی آماده‌شده','admin:campaign:draw:complete:'+c.prepared_draw_id)]);
  else if(canDraw&&c.status==='closed')actions.push([Markup.button.callback('🎲 آماده‌سازی قرعه‌کشی','admin:campaign:draw:prepare:'+c.id)]);
  if(['draft','paused','closed'].includes(c.status)&&!c.prepared_draw_id)actions.push([Markup.button.callback('🗄 بایگانی کمپین','admin:campaign:archive:'+c.id)]);
  actions.push([Markup.button.callback('↩️ بازگشت به فهرست','admin:campaign:list')]);
  const message='🎯 کمپین #'+c.id+' — '+c.title+
    '\nنوع: '+(c.participation_type==='free'?'رایگان':'پولی')+
    '\nوضعیت: '+campaignStatusLabel(c.status)+
    (c.participation_type==='paid'?'\nقیمت هر کد: '+Number(c.entry_price).toLocaleString('fa-IR')+' ریال':'')+
    '\nجایزه: '+(c.prize_title||'ثبت نشده')+
    '\nتوضیح: '+(c.description||'ثبت نشده')+
    '\nکدهای صادرشده: '+Number(c.code_count).toLocaleString('fa-IR')+
    '\nشرکت‌کنندگان/رزروها: '+Number(c.participant_count).toLocaleString('fa-IR')+'\nکدهای رزروشده: '+Number(c.reserved_code_count||0)+
    '\nظرفیت کل کد: '+(c.capacity??'نامحدود')+
    '\n'+(c.participation_type==='paid'?'حداکثر کد قابل خرید هر نفر: ':'کد ثابت هر نفر: ')+c.codes_per_entry+
    '\nشروع: '+(c.starts_at?formatTehranDateTime(c.starts_at):'تعیین نشده')+
    '\nپایان: '+(c.ends_at?formatTehranDateTime(c.ends_at):'تعیین نشده')+
    '\nقرعه‌کشی: '+(c.draw_at?formatTehranDateTime(c.draw_at):'تعیین نشده');
  return respond(ctx,message,Markup.inlineKeyboard(actions));
}

const botPosterSlots={
  start:{title:'پوستر صفحه شروع',fileKey:BOT_SETTING_KEYS.startPosterFileId,fileProp:'startPosterFileId',captionKey:BOT_SETTING_KEYS.startPosterCaption,captionProp:'startPosterCaption'},
  home:{title:'پوستر منوی اصلی',fileKey:BOT_SETTING_KEYS.homeMenuPosterFileId,fileProp:'homeMenuPosterFileId',captionKey:BOT_SETTING_KEYS.homeMenuPosterCaption,captionProp:'homeMenuPosterCaption'},
  campaigns:{title:'پوستر فهرست کمپین‌ها',fileKey:BOT_SETTING_KEYS.campaignsListPosterFileId,fileProp:'campaignsListPosterFileId',captionKey:BOT_SETTING_KEYS.campaignsListPosterCaption,captionProp:'campaignsListPosterCaption'},
  orders:{title:'پوستر سفارش‌ها',fileKey:BOT_SETTING_KEYS.ordersPosterFileId,fileProp:'ordersPosterFileId',captionKey:BOT_SETTING_KEYS.ordersPosterCaption,captionProp:'ordersPosterCaption',defaultCaption:'سفارش‌های شما\nدر این بخش می‌توانید سفارش‌ها و وضعیت پرداخت خود را مشاهده کنید.'},
  codes:{title:'پوستر کدهای من',fileKey:BOT_SETTING_KEYS.codesPosterFileId,fileProp:'codesPosterFileId',captionKey:BOT_SETTING_KEYS.codesPosterCaption,captionProp:'codesPosterCaption',defaultCaption:'کدهای اختصاصی شما\nکدهای قرعه‌کشی صادرشده برای کمپین‌ها در این بخش در دسترس هستند.'},
  account:{title:'پوستر حساب کاربری',fileKey:BOT_SETTING_KEYS.accountPosterFileId,fileProp:'accountPosterFileId',captionKey:BOT_SETTING_KEYS.accountPosterCaption,captionProp:'accountPosterCaption',defaultCaption:'حساب کاربری شما\nاطلاعات حساب و درخواست‌های اصلاح مشخصات از این بخش مدیریت می‌شود.'},
  history:{title:'پوستر سوابق شرکت من',fileKey:BOT_SETTING_KEYS.historyPosterFileId,fileProp:'historyPosterFileId',captionKey:BOT_SETTING_KEYS.historyPosterCaption,captionProp:'historyPosterCaption',defaultCaption:'سوابق شرکت شما\nسوابق حضور و وضعیت شرکت شما در کمپین‌ها در این بخش نمایش داده می‌شود.'},
  discounts:{title:'پوستر تخفیف‌های من',fileKey:BOT_SETTING_KEYS.discountsPosterFileId,fileProp:'discountsPosterFileId',captionKey:BOT_SETTING_KEYS.discountsPosterCaption,captionProp:'discountsPosterCaption',defaultCaption:'تخفیف‌های شما\nکدهای تخفیف، وضعیت و جزئیات استفاده از آن‌ها را اینجا مشاهده کنید.'},
  support:{title:'پوستر پشتیبانی',fileKey:BOT_SETTING_KEYS.supportPosterFileId,fileProp:'supportPosterFileId',captionKey:BOT_SETTING_KEYS.supportPosterCaption,captionProp:'supportPosterCaption',defaultCaption:'پشتیبانی کاربران\nبرای ثبت درخواست جدید یا پیگیری تیکت‌های قبلی از گزینه‌های زیر استفاده کنید.'},
  storeHome:{title:'پوستر اصلی فروشگاه (الزامی)',fileKey:BOT_SETTING_KEYS.storeHomePosterFileId,fileProp:'storeHomePosterFileId',captionKey:BOT_SETTING_KEYS.storeHomePosterCaption,captionProp:'storeHomePosterCaption',defaultCaption:'به فروشگاه iStore خوش آمدید. دسته موردنظر را انتخاب کنید.'},
  storeInstallments:{title:'پوستر شرایط اقساط',fileKey:BOT_SETTING_KEYS.storeInstallmentsPosterFileId,fileProp:'storeInstallmentsPosterFileId',captionKey:BOT_SETTING_KEYS.storeInstallmentsPosterCaption,captionProp:'storeInstallmentsPosterCaption',defaultCaption:'شرایط خرید اقساطی'}
};
const userMenuButtonSlots={
  orders:{title:'سفارش‌ها',key:BOT_SETTING_KEYS.ordersMenuButtonText,prop:'ordersMenuButtonText',fallback:'🧾 سفارش‌ها'},
  codes:{title:'کدهای من',key:BOT_SETTING_KEYS.codesMenuButtonText,prop:'codesMenuButtonText',fallback:'🎟 کدهای من'},
  account:{title:'حساب کاربری',key:BOT_SETTING_KEYS.accountMenuButtonText,prop:'accountMenuButtonText',fallback:'👤 حساب کاربری'},
  history:{title:'سوابق شرکت من',key:BOT_SETTING_KEYS.historyMenuButtonText,prop:'historyMenuButtonText',fallback:'📚 سوابق شرکت من'},
  discounts:{title:'تخفیف‌های من',key:BOT_SETTING_KEYS.discountsMenuButtonText,prop:'discountsMenuButtonText',fallback:'🎫 تخفیف‌های من'},
  support:{title:'پشتیبانی',key:BOT_SETTING_KEYS.supportMenuButtonText,prop:'supportMenuButtonText',fallback:'💬 پشتیبانی'},
  store:{title:'فروشگاه',key:BOT_SETTING_KEYS.storeMenuButtonText,prop:'storeMenuButtonText',fallback:'🛍 فروشگاه'}
};
const userMenuDisplaySlots={
  campaigns:{title:'کمپین‌ها',enabledKey:BOT_SETTING_KEYS.campaignsMenuEnabled,enabledProp:'campaignsMenuEnabled',layoutKey:BOT_SETTING_KEYS.campaignsMenuLayout,layoutProp:'campaignsMenuLayout'},
  orders:{title:'سفارش‌ها',enabledKey:BOT_SETTING_KEYS.ordersMenuEnabled,enabledProp:'ordersMenuEnabled',layoutKey:BOT_SETTING_KEYS.ordersMenuLayout,layoutProp:'ordersMenuLayout'},
  codes:{title:'کدهای من',enabledKey:BOT_SETTING_KEYS.codesMenuEnabled,enabledProp:'codesMenuEnabled',layoutKey:BOT_SETTING_KEYS.codesMenuLayout,layoutProp:'codesMenuLayout'},
  account:{title:'حساب کاربری',enabledKey:BOT_SETTING_KEYS.accountMenuEnabled,enabledProp:'accountMenuEnabled',layoutKey:BOT_SETTING_KEYS.accountMenuLayout,layoutProp:'accountMenuLayout'},
  history:{title:'سوابق شرکت من',enabledKey:BOT_SETTING_KEYS.historyMenuEnabled,enabledProp:'historyMenuEnabled',layoutKey:BOT_SETTING_KEYS.historyMenuLayout,layoutProp:'historyMenuLayout'},
  discounts:{title:'تخفیف‌های من',enabledKey:BOT_SETTING_KEYS.discountsMenuEnabled,enabledProp:'discountsMenuEnabled',layoutKey:BOT_SETTING_KEYS.discountsMenuLayout,layoutProp:'discountsMenuLayout'},
  support:{title:'پشتیبانی',enabledKey:BOT_SETTING_KEYS.supportMenuEnabled,enabledProp:'supportMenuEnabled',layoutKey:BOT_SETTING_KEYS.supportMenuLayout,layoutProp:'supportMenuLayout'},
  store:{title:'فروشگاه',enabledKey:BOT_SETTING_KEYS.storeMenuEnabled,enabledProp:'storeMenuEnabled',layoutKey:BOT_SETTING_KEYS.storeMenuLayout,layoutProp:'storeMenuLayout'}
};
async function saveBotSettingsFromAdmin(ctx,entries){
   const c=await pool.getConnection();
   try{await c.beginTransaction();for(const [key,value] of entries)await setBotSetting({key,value,adminTelegramId:ctx.from.id,executor:c});await c.commit();}
   catch(error){try{await c.rollback();}catch{}throw error;}
   finally{c.release();}
}
async function saveBotSettingFromAdmin(ctx,key,value){return saveBotSettingsFromAdmin(ctx,[[key,value]]);}
async function showBotSettingsMenu(ctx){
  const s=await getBotSettings();
  return respond(ctx,'⚙️ تنظیمات ربات\n\nمتن فعلی دکمه «کمپین‌ها»: '+s.campaignsMenuButtonText,Markup.inlineKeyboard([
    [Markup.button.callback('✏️ ویرایش متن دکمه «کمپین‌ها»','admin:bot-settings:campaigns-button')],
    [Markup.button.callback('✏️ ویرایش متن دکمه‌های منوی کاربر','admin:bot-settings:menu-buttons')],
    [Markup.button.callback('👁 مدیریت نمایش و چیدمان دکمه‌ها','admin:bot-settings:menu-display')],
    [Markup.button.callback('🔘 کلیدهای سفارشی منوی کاربران','admin:custom-buttons')],
    [Markup.button.callback('📢 عضویت اجباری کانال','admin:bot-settings:membership')],
    [Markup.button.callback('🖼 مدیریت پوسترها','admin:bot-settings:posters')],
    [Markup.button.callback('🛍 مدیریت فروشگاه','admin:store:manage')],
    [Markup.button.callback('↩️ بازگشت به مدیریت','admin:home')]
  ]));
}
async function showUserMenuButtonSettings(ctx){
  const settings=await getBotSettings();
  const rows=Object.entries(userMenuButtonSlots).map(([slot,target])=>[Markup.button.callback(target.title+' | '+settings[target.prop],'admin:bot-settings:menu-button:'+slot)]);
  rows.push([Markup.button.callback('↩️ بازگشت به تنظیمات ربات','admin:bot-settings')]);
  return respond(ctx,'✏️ ویرایش متن دکمه‌های منوی کاربر\nدکمه موردنظر را انتخاب کنید. شناسه داخلی و عملکرد هر دکمه ثابت می‌ماند:',Markup.inlineKeyboard(rows));
}
async function showUserMenuDisplaySettings(ctx){
  const settings=await getBotSettings();
  const rows=[];
  for(const [slot,target] of Object.entries(userMenuDisplaySlots)){
    const enabled=settings[target.enabledProp];
    const layout=settings[target.layoutProp];
    rows.push([
      Markup.button.callback((enabled?'🟢 روشن: ':'🔴 خاموش: ')+target.title,'admin:bot-settings:menu-visibility:'+slot),
      Markup.button.callback(layout==='full'?'✓ تمام‌عرض':'تمام‌عرض','admin:bot-settings:menu-layout:'+slot+':full'),
      Markup.button.callback(layout==='paired'?'✓ جفتی':'جفتی','admin:bot-settings:menu-layout:'+slot+':paired')
    ]);
  }
  rows.push([Markup.button.callback('↩️ بازگشت به تنظیمات ربات','admin:bot-settings')]);
  return respond(ctx,'👁 مدیریت نمایش و چیدمان دکمه‌های منوی کاربر\n\nبا انتخاب وضعیت، دکمه فوراً از منوی کاربر حذف یا دوباره نمایش داده می‌شود. چیدمان هر دکمه مستقل است. دکمه‌های جفتی به ترتیب منو کنار هم قرار می‌گیرند؛ اگر تعدادشان فرد باشد، دکمه آخر به‌تنهایی در یک ردیف می‌آید.',Markup.inlineKeyboard(rows));
}
async function showCampaignMembershipSettings(ctx){
  const s=await getBotSettings();
  const status=s.campaignMembershipEnabled?'فعال':'غیرفعال';
  const channel=s.campaignMembershipChannelId||'تنظیم نشده';
  const url=s.campaignMembershipChannelUrl||'تنظیم نشده';
  return respond(ctx,'📢 عضویت اجباری کانال\n\nوضعیت: '+status+'\nشناسه کانال: '+channel+'\nلینک عضویت: '+url+'\n\nبرای بررسی عضویت، ربات باید در کانال دسترسی لازم داشته باشد. تا زمانی که شناسه و لینک معتبر ثبت نشده‌اند، امکان فعال‌سازی وجود ندارد.',Markup.inlineKeyboard([
    [Markup.button.callback('✏️ تنظیم شناسه کانال','admin:bot-settings:membership-channel-id')],
    [Markup.button.callback('🔗 تنظیم لینک عضویت','admin:bot-settings:membership-channel-url')],
    [Markup.button.callback(s.campaignMembershipEnabled?'🔴 غیرفعال‌سازی':'🟢 فعال‌سازی','admin:bot-settings:membership-toggle')],
    [Markup.button.callback('↩️ بازگشت به تنظیمات ربات','admin:bot-settings')]
  ]));
}
async function showBotPosterSlots(ctx){
  return respond(ctx,'🖼 مدیریت پوسترهای ربات\nجایگاه موردنظر را انتخاب کنید:',Markup.inlineKeyboard([
    [Markup.button.callback('پوستر صفحه شروع','admin:bot-settings:poster:start')],
    [Markup.button.callback('پوستر منوی اصلی','admin:bot-settings:poster:home')],
    [Markup.button.callback('پوستر فهرست کمپین‌ها','admin:bot-settings:poster:campaigns')],
    [Markup.button.callback('پوستر سفارش‌ها','admin:bot-settings:poster:orders')],
    [Markup.button.callback('پوستر کدهای من','admin:bot-settings:poster:codes')],
    [Markup.button.callback('پوستر حساب کاربری','admin:bot-settings:poster:account')],
    [Markup.button.callback('پوستر سوابق شرکت من','admin:bot-settings:poster:history')],
    [Markup.button.callback('پوستر تخفیف‌های من','admin:bot-settings:poster:discounts')],
    [Markup.button.callback('پوستر پشتیبانی','admin:bot-settings:poster:support')],
    [Markup.button.callback('پوستر اصلی فروشگاه (الزامی)','admin:bot-settings:poster:storeHome')],
    [Markup.button.callback('پوستر شرایط اقساط','admin:bot-settings:poster:storeInstallments')],
    [Markup.button.callback('↩️ بازگشت به تنظیمات ربات','admin:bot-settings')]
  ]));
}
async function showBotPosterSlot(ctx,slot){
  const target=botPosterSlots[slot];if(!target)return showBotPosterSlots(ctx);
  const s=await getBotSettings(),fileId=s[target.fileProp],caption=s[target.captionProp];
  const rows=[
    [Markup.button.callback(fileId?'🔄 جایگزینی تصویر':'➕ افزودن تصویر','admin:bot-settings:poster:image:'+slot)],
    [Markup.button.callback('✏️ ویرایش کپشن','admin:bot-settings:poster:caption:'+slot)],
    ...(fileId?[[Markup.button.callback('👁 پیش‌نمایش پوستر','admin:bot-settings:poster:preview:'+slot)],[Markup.button.callback('🗑 حذف تصویر','admin:bot-settings:poster:delete:'+slot)]]:[]),
    ...(caption!==null&&caption!==''?[[Markup.button.callback('پاک‌کردن کپشن','admin:bot-settings:poster:caption-clear:'+slot)]]:[]),
    [Markup.button.callback('بازگرداندن کپشن پیش‌فرض','admin:bot-settings:poster:caption-reset:'+slot)],
    [Markup.button.callback('↩️ بازگشت به پوسترها','admin:bot-settings:posters')]
  ];
  return respond(ctx,target.title+'\n\nتصویر: '+(fileId?'ثبت شده':'ثبت نشده')+'\nکپشن: '+(caption===null?'پیش‌فرض':caption===''?'خالی':caption),Markup.inlineKeyboard(rows));
}
async function beginBotSettingsInput(ctx,key,inputType,prompt){
  if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);
  const cursor=Number(ctx.update?.update_id);if(!Number.isSafeInteger(cursor))return ctx.answerCbQuery('شناسه درخواست معتبر نیست.',{show_alert:true});
  await clearAdminTextSessions({telegramUserId:ctx.from.id});
  await pool.execute('INSERT INTO bot_settings_admin_sessions(telegram_user_id,setting_key,input_type,last_update_id) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE setting_key=IF(VALUES(last_update_id)>last_update_id,VALUES(setting_key),setting_key),input_type=IF(VALUES(last_update_id)>last_update_id,VALUES(input_type),input_type),updated_at=IF(VALUES(last_update_id)>last_update_id,UTC_TIMESTAMP(),updated_at),last_update_id=GREATEST(last_update_id,VALUES(last_update_id))',[String(ctx.from.id),key,inputType,cursor]);
  await ctx.answerCbQuery();
  return respond(ctx,prompt,Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:bot-settings:cancel:'+cursor)]]));
}
async function completeBotSettingsInput(ctx,inputType,value){
  const updateId=Number(ctx.update?.update_id),id=String(ctx.from.id),c=await pool.getConnection();let key;
  try{
    await c.beginTransaction();
    const [[session]]=await c.execute('SELECT setting_key,input_type,last_update_id,updated_at FROM bot_settings_admin_sessions WHERE telegram_user_id=? FOR UPDATE',[id]);
    if(!session){await c.rollback();return respond(ctx,'نشست تنظیمات پیدا نشد؛ دوباره شروع کنید.');}
    if(isExpiredAdminWizardSession(session.updated_at)){await c.execute('DELETE FROM bot_settings_admin_sessions WHERE telegram_user_id=?',[id]);await c.commit();return respond(ctx,'نشست تنظیمات منقضی شد؛ دوباره شروع کنید.');}
    if(session.input_type!==inputType||isStaleAdminReplyUpdate(updateId,session.last_update_id)){await c.rollback();return respond(ctx,'این ورودی به مرحله فعلی تعلق ندارد یا قدیمی است.');}
    key=session.setting_key;
    const normalizedValue=key.endsWith('_menu_button_text')&&value.trim()==='-'?null:value;
    await setBotSetting({key,value:normalizedValue,adminTelegramId:ctx.from.id,executor:c});
    const [deleted]=await c.execute('DELETE FROM bot_settings_admin_sessions WHERE telegram_user_id=? AND setting_key=? AND last_update_id=?',[id,key,session.last_update_id]);
    if(!deleted.affectedRows)throw new Error('نشست تنظیمات تغییر کرده است؛ عملیات انجام نشد.');
    await c.commit();
  }catch(error){try{await c.rollback();}catch{}return respond(ctx,error.message||'ذخیره تنظیمات انجام نشد.');}
  finally{c.release();}
  const slot=Object.keys(botPosterSlots).find(name=>botPosterSlots[name].fileKey===key||botPosterSlots[name].captionKey===key);
  const buttonSlot=Object.keys(userMenuButtonSlots).find(name=>userMenuButtonSlots[name].key===key);
  return slot?showBotPosterSlot(ctx,slot):buttonSlot?showUserMenuButtonSettings(ctx):showBotSettingsMenu(ctx);
}
async function cancelBotSettingsInput(ctx,expected){
  if(isStaleAdminReplyUpdate(Number(ctx.update?.update_id),expected))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است.',{show_alert:true});
  await pool.execute('DELETE FROM bot_settings_admin_sessions WHERE telegram_user_id=? AND last_update_id=?',[String(ctx.from.id),expected]);
  await ctx.answerCbQuery('لغو شد.');return showBotSettingsMenu(ctx);
}

export function registerAdminHandlers(bot){
  bot.command('admin',async ctx=>{if(!await isAdmin(ctx))return respond(ctx,'دسترسی غیرمجاز.');const admin=await getAdminRole(ctx.from.id);return respond(ctx,'پنل مدیریت ربات',menu(admin?.role));});

  bot.action('admin:bot-settings',async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);await ctx.answerCbQuery();return showBotSettingsMenu(ctx);});
  bot.action('admin:bot-settings:membership',async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);await ctx.answerCbQuery();return showCampaignMembershipSettings(ctx);});
  bot.action('admin:bot-settings:membership-channel-id',async ctx=>beginBotSettingsInput(ctx,BOT_SETTING_KEYS.campaignMembershipChannelId,'text','شناسه کانال را ارسال کنید؛ مانند -1001234567890 یا @channel.'));
  bot.action('admin:bot-settings:membership-channel-url',async ctx=>beginBotSettingsInput(ctx,BOT_SETTING_KEYS.campaignMembershipChannelUrl,'text','لینک عمومی یا دعوت کانال را ارسال کنید؛ مانند https://t.me/channel.'));
  bot.action('admin:bot-settings:membership-toggle',async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);const settings=await getBotSettings();const next=!settings.campaignMembershipEnabled;if(next&&(!settings.campaignMembershipChannelId||!settings.campaignMembershipChannelUrl))return ctx.answerCbQuery('ابتدا شناسه و لینک کانال را ثبت کنید.',{show_alert:true});if(next){try{const me=await ctx.telegram.getMe();const botMember=await ctx.telegram.getChatMember(settings.campaignMembershipChannelId,me.id);if(!['administrator','creator'].includes(botMember?.status))return ctx.answerCbQuery('ربات باید در کانال مدیر باشد تا بتواند عضویت کاربران را بررسی کند.',{show_alert:true});}catch{return ctx.answerCbQuery('دسترسی ربات به کانال تأیید نشد. شناسه کانال و دسترسی مدیریتی ربات را بررسی کنید.',{show_alert:true});}}await saveBotSettingFromAdmin(ctx,BOT_SETTING_KEYS.campaignMembershipEnabled,next?'1':'0');await ctx.answerCbQuery(next?'عضویت اجباری فعال شد.':'عضویت اجباری غیرفعال شد.');return showCampaignMembershipSettings(ctx);});
  bot.action('admin:bot-settings:campaigns-button',async ctx=>beginBotSettingsInput(ctx,BOT_SETTING_KEYS.campaignsMenuButtonText,'text','متن جدید دکمه «کمپین‌ها» را ارسال کنید. حداکثر ۶۴ نویسه. برای بازگرداندن متن پیش‌فرض «🎁 کمپین‌ها»، علامت - را بفرستید.'));
  bot.action('admin:bot-settings:menu-buttons',async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);await ctx.answerCbQuery();return showUserMenuButtonSettings(ctx);});
  bot.action('admin:bot-settings:menu-display',async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);await ctx.answerCbQuery();return showUserMenuDisplaySettings(ctx);});
  bot.action(/^admin:bot-settings:menu-visibility:(campaigns|orders|codes|account|history|discounts|support|store)$/,async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);const target=userMenuDisplaySlots[ctx.match[1]],settings=await getBotSettings();const enabling=!settings[target.enabledProp];if(ctx.match[1]==='store'&&enabling&&!settings.storeHomePosterFileId)return ctx.answerCbQuery('ابتدا پوستر اصلی فروشگاه را ثبت کنید؛ این پوستر برای ثابت ماندن پیام فروشگاه لازم است.',{show_alert:true});await saveBotSettingFromAdmin(ctx,target.enabledKey,enabling?'1':'0');await ctx.answerCbQuery(enabling?'دکمه روشن شد.':'دکمه خاموش شد.');return showUserMenuDisplaySettings(ctx);});
  bot.action(/^admin:bot-settings:menu-layout:(campaigns|orders|codes|account|history|discounts|support|store):(full|paired)$/,async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);const target=userMenuDisplaySlots[ctx.match[1]];await saveBotSettingFromAdmin(ctx,target.layoutKey,ctx.match[2]);await ctx.answerCbQuery(ctx.match[2]==='full'?'چیدمان تمام‌عرض ثبت شد.':'چیدمان جفتی ثبت شد.');return showUserMenuDisplaySettings(ctx);});
  bot.action(/^admin:bot-settings:menu-button:(orders|codes|account|history|discounts|support|store)$/,async ctx=>{const target=userMenuButtonSlots[ctx.match[1]];if(!target)return deny(ctx);return beginBotSettingsInput(ctx,target.key,'text','متن جدید دکمه «'+target.title+'» را ارسال کنید. حداکثر ۶۴ نویسه. برای بازگرداندن متن پیش‌فرض «'+target.fallback+'»، علامت - را بفرستید.');});
  bot.action('admin:bot-settings:posters',async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);await ctx.answerCbQuery();return showBotPosterSlots(ctx);});
  bot.action(/^admin:bot-settings:poster:(start|home|campaigns|orders|codes|account|history|discounts|support|storeHome|storeInstallments)$/,async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);await ctx.answerCbQuery();return showBotPosterSlot(ctx,ctx.match[1]);});
  bot.action(/^admin:bot-settings:poster:image:(start|home|campaigns|orders|codes|account|history|discounts|support|storeHome|storeInstallments)$/,async ctx=>{const s=botPosterSlots[ctx.match[1]];return beginBotSettingsInput(ctx,s.fileKey,'photo','عکس پوستر را ارسال کنید؛ تصویر قبلی جایگزین می‌شود.');});
  bot.action(/^admin:bot-settings:poster:caption:(start|home|campaigns|orders|codes|account|history|discounts|support|storeHome|storeInstallments)$/,async ctx=>{const s=botPosterSlots[ctx.match[1]];return beginBotSettingsInput(ctx,s.captionKey,'text','کپشن زیر پوستر را ارسال کنید؛ حداکثر ۱۰۲۴ نویسه. برای کپشن خالی «-» بفرستید.');});
  bot.action(/^admin:bot-settings:poster:preview:(start|home|campaigns|orders|codes|account|history|discounts|support|storeHome|storeInstallments)$/,async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);await ctx.answerCbQuery();const s=botPosterSlots[ctx.match[1]],v=await getBotSettings();if(!v[s.fileProp])return respond(ctx,'برای این جایگاه تصویری ثبت نشده است.');return ctx.replyWithPhoto(v[s.fileProp],{caption:v[s.captionProp]??s.defaultCaption??s.title});});
  bot.action(/^admin:bot-settings:poster:delete:(start|home|campaigns|orders|codes|account|history|discounts|support|storeHome|storeInstallments)$/,async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);const s=botPosterSlots[ctx.match[1]];await ctx.answerCbQuery();return respond(ctx,'تصویر «'+s.title+'» حذف شود؟',Markup.inlineKeyboard([[Markup.button.callback('تأیید حذف','admin:bot-settings:poster:delete-confirm:'+ctx.match[1])],[Markup.button.callback('انصراف','admin:bot-settings:poster:'+ctx.match[1])]]));});
  bot.action(/^admin:bot-settings:poster:delete-confirm:(start|home|campaigns|orders|codes|account|history|discounts|support|storeHome|storeInstallments)$/,async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);const s=botPosterSlots[ctx.match[1]];await saveBotSettingsFromAdmin(ctx,[[s.fileKey,null],...(ctx.match[1]==='storeHome'?[[BOT_SETTING_KEYS.storeMenuEnabled,'0']]:[])]);await ctx.answerCbQuery(ctx.match[1]==='storeHome'?'پوستر حذف شد و دکمه فروشگاه نیز خاموش شد.':'تصویر حذف شد.');return showBotPosterSlot(ctx,ctx.match[1]);});
  bot.action(/^admin:bot-settings:poster:caption-clear:(start|home|campaigns|orders|codes|account|history|discounts|support|storeHome|storeInstallments)$/,async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);const s=botPosterSlots[ctx.match[1]];await saveBotSettingFromAdmin(ctx,s.captionKey,'');await ctx.answerCbQuery('کپشن پاک شد.');return showBotPosterSlot(ctx,ctx.match[1]);});
  bot.action(/^admin:bot-settings:poster:caption-reset:(start|home|campaigns|orders|codes|account|history|discounts|support|storeHome|storeInstallments)$/,async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);const s=botPosterSlots[ctx.match[1]];await saveBotSettingFromAdmin(ctx,s.captionKey,null);await ctx.answerCbQuery('کپشن پیش‌فرض بازگردانده شد.');return showBotPosterSlot(ctx,ctx.match[1]);});
  bot.action(/^admin:bot-settings:cancel:(\d{1,16})$/,async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);return cancelBotSettingsInput(ctx,Number(ctx.match[1]));});

  bot.command('cancel',async(ctx,next)=>{if(!isConfiguredSystemOwner(ctx.from.id))return next();const [result]=await pool.execute('DELETE FROM admin_role_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);if(!result.affectedRows)return next();return respond(ctx,'مرحله افزودن مدیر لغو شد.');});
  bot.action('admin:roles',async ctx=>{if(!isConfiguredSystemOwner(ctx.from.id))return deny(ctx);await ctx.answerCbQuery();const [storedRows]=await pool.execute('SELECT telegram_user_id,role,is_active,display_name FROM admin_users ORDER BY role,telegram_user_id');const rows=storedRows.filter(r=>!isConfiguredSystemOwner(r.telegram_user_id));const buttons=rows.map(r=>[Markup.button.callback((Number(r.is_active)?'🟢 ':'🔴 ')+r.telegram_user_id+' | '+adminRoleTitle(r.role),'admin:roles:member:'+r.telegram_user_id)]);buttons.unshift([Markup.button.callback('➕ افزودن مدیر','admin:roles:add')]);buttons.push([Markup.button.callback('بازگشت','admin:home')]);return respond(ctx,'🛡 مدیریت دسترسی مدیران\nمدیران ثبت‌شده: '+rows.length+'\nمالک‌های سیستمی تعریف‌شده در تنظیمات محیطی، مدیریت مدیران و نقش‌ها را در اختیار دارند.',Markup.inlineKeyboard(buttons));});
  bot.action('admin:roles:add',async ctx=>{if(!isConfiguredSystemOwner(ctx.from.id))return deny(ctx);await ctx.answerCbQuery();return respond(ctx,'نقش مدیر جدید را انتخاب کنید:',Markup.inlineKeyboard([[Markup.button.callback('مدیر کمپین','admin:roles:select:campaign_manager')],[Markup.button.callback('مدیر مالی','admin:roles:select:finance_manager')],[Markup.button.callback('اپراتور پشتیبانی','admin:roles:select:support_agent')],[Markup.button.callback('مدیر فروشگاه','admin:roles:select:store_manager')],[Markup.button.callback('مدیر کل','admin:roles:select:general_manager')],[Markup.button.callback('↩️ بازگشت به مدیران','admin:roles')],[Markup.button.callback('بازگشت به پنل مدیریت','admin:home')]]));});
  bot.action(/^admin:roles:select:(general_manager|store_manager|campaign_manager|finance_manager|support_agent)$/,async ctx=>{if(!isConfiguredSystemOwner(ctx.from.id))return deny(ctx);const updateId=Number(ctx.update?.update_id);if(!Number.isSafeInteger(updateId))return ctx.answerCbQuery('شناسه پیام معتبر نیست؛ دوباره تلاش کنید.',{show_alert:true});await clearAdminTextSessions({telegramUserId:ctx.from.id,keep:'admin_role_sessions'});await pool.execute('INSERT INTO admin_role_sessions(telegram_user_id,role,last_update_id) VALUES(?,?,?) ON DUPLICATE KEY UPDATE role=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),VALUES(role),role),created_at=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),CURRENT_TIMESTAMP,created_at),last_update_id=GREATEST(COALESCE(last_update_id,-1),VALUES(last_update_id))',[String(ctx.from.id),ctx.match[1],updateId]);await ctx.answerCbQuery();return respond(ctx,'شناسه عددی تلگرام مدیر جدید را ارسال کنید.\nبرای لغو این مرحله، /cancel را بفرستید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو افزودن مدیر','admin:roles:cancel:'+updateId)]]));});
  bot.action(/^admin:roles:cancel:(\d{1,16})$/,async ctx=>{if(!isConfiguredSystemOwner(ctx.from.id))return deny(ctx);const expected=Number(ctx.match[1]),updateId=Number(ctx.update?.update_id);if(isStaleAdminReplyUpdate(updateId,expected))return ctx.answerCbQuery('این دکمه مربوط به نشست قبلی است و نشست فعال را تغییر نمی‌دهد.',{show_alert:true});const [deleted]=await pool.execute('DELETE FROM admin_role_sessions WHERE telegram_user_id=? AND last_update_id=? AND created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(ctx.from.id),expected]);if(!deleted.affectedRows)return ctx.answerCbQuery('نشست تغییر کرده یا منقضی شده است؛ این دکمه اثری ندارد.',{show_alert:true});await ctx.answerCbQuery('مرحله لغو شد.');return respond(ctx,'افزودن مدیر لغو شد.');});
  bot.action('admin:roles:cancel',async ctx=>{if(!isConfiguredSystemOwner(ctx.from.id))return deny(ctx);return ctx.answerCbQuery('این دکمه قدیمی است؛ نشست فعال تغییر نکرد.',{show_alert:true});});
  bot.action(/^admin:roles:member:(\d+)$/,async ctx=>{if(!isConfiguredSystemOwner(ctx.from.id))return deny(ctx);const id=ctx.match[1];if(isConfiguredSystemOwner(id))return ctx.answerCbQuery('مالک سیستمی از طریق تنظیمات محیطی مدیریت می‌شود و قابل تغییر نیست.',{show_alert:true});const [[r]]=await pool.execute('SELECT telegram_user_id,role,is_active,display_name FROM admin_users WHERE telegram_user_id=?',[id]);if(!r)return ctx.answerCbQuery('مدیر پیدا نشد.',{show_alert:true});await ctx.answerCbQuery();return respond(ctx,'مدیر: '+id+'\nنقش: '+adminRoleTitle(r.role)+'\nوضعیت: '+(Number(r.is_active)?'فعال':'غیرفعال'),Markup.inlineKeyboard([[Markup.button.callback('تغییر به مدیر کمپین','admin:roles:change:'+id+':campaign_manager')],[Markup.button.callback('تغییر به مدیر مالی','admin:roles:change:'+id+':finance_manager')],[Markup.button.callback('تغییر به پشتیبانی','admin:roles:change:'+id+':support_agent')],[Markup.button.callback('تغییر به مدیر فروشگاه','admin:roles:change:'+id+':store_manager')],[Markup.button.callback('تغییر به مدیر کل','admin:roles:change:'+id+':general_manager')],[Markup.button.callback(Number(r.is_active)?'غیرفعال‌سازی':'فعال‌سازی','admin:roles:set-active:'+id+':'+Number(r.is_active)+':'+(Number(r.is_active)?0:1))],[Markup.button.callback('بازگشت','admin:roles')]]));});
  bot.action(/^admin:roles:change:(\d+):(general_manager|store_manager|campaign_manager|finance_manager|support_agent)$/,async ctx=>{if(!isConfiguredSystemOwner(ctx.from.id))return deny(ctx);if(isConfiguredSystemOwner(ctx.match[1]))return ctx.answerCbQuery('مالک سیستمی قابل تغییر نیست.',{show_alert:true});try{await changeAdminRole({targetId:ctx.match[1],actorId:ctx.from.id,role:ctx.match[2]});}catch(e){return ctx.answerCbQuery(e.message||'تغییر نقش ناموفق بود.',{show_alert:true});}await ctx.answerCbQuery('نقش تغییر کرد.');return respond(ctx,'نقش مدیر به‌روزرسانی شد.',Markup.inlineKeyboard([[Markup.button.callback('بازگشت به مدیران','admin:roles')]]));});
  bot.action(/^admin:roles:set-active:(\d+):(0|1):(0|1)$/,async ctx=>{if(!isConfiguredSystemOwner(ctx.from.id))return deny(ctx);if(isConfiguredSystemOwner(ctx.match[1]))return ctx.answerCbQuery('مالک سیستمی قابل غیرفعال‌سازی نیست.',{show_alert:true});try{const result=await setAdminActive({targetId:ctx.match[1],actorId:ctx.from.id,expectedActive:Number(ctx.match[2]),isActive:Number(ctx.match[3])});await ctx.answerCbQuery(result.changed?'وضعیت تغییر کرد.':'این وضعیت قبلاً اعمال شده است.');}catch(e){return ctx.answerCbQuery(e.message||'تغییر وضعیت ناموفق بود.',{show_alert:true});}return respond(ctx,'وضعیت دسترسی مدیر به‌روزرسانی شد.',Markup.inlineKeyboard([[Markup.button.callback('بازگشت به مدیران','admin:roles')]]));});
  bot.action('admin:system',async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);await ctx.answerCbQuery();const [[outbox]]=await pool.execute("SELECT SUM(status='pending') pending,SUM(status='sending') sending,SUM(status='sent') sent,SUM(status='failed') failed,SUM(status='uncertain') uncertain FROM telegram_notification_outbox");const [[updates]]=await pool.execute("SELECT COUNT(*) total FROM telegram_update_inbox WHERE status='completed' AND completed_at>=UTC_TIMESTAMP()-INTERVAL 24 HOUR");const [[limits]]=await pool.execute("SELECT COUNT(*) total FROM telegram_rate_limits WHERE window_started_at>=UTC_TIMESTAMP()-INTERVAL 1 HOUR AND request_count>10");const [failed]=await pool.execute("SELECT id,attempts,manual_retry_count,last_error,created_at FROM telegram_notification_outbox WHERE status='failed' ORDER BY id DESC LIMIT 8");const msg='🩺 سلامت سامانه\n\n📨 صف اعلان‌ها\nدر انتظار: '+Number(outbox.pending||0)+'\nدر حال ارسال: '+Number(outbox.sending||0)+'\nارسال‌شده: '+Number(outbox.sent||0)+'\nناموفق نهایی: '+Number(outbox.failed||0)+'\nنتیجه نامشخص (نیازمند بررسی): '+Number(outbox.uncertain||0)+'\n\n🔐 پردازش و محدودسازی\nUpdateهای ۲۴ ساعت: '+Number(updates.total||0)+'\nکاربران با محدودیت فعال در ساعت اخیر: '+Number(limits.total||0)+'\n\nخطاهای اخیر:\n'+(failed.length?failed.map(x=>'#'+x.id+' | تلاش خودکار: '+x.attempts+' | تلاش دستی: '+x.manual_retry_count+' | '+safeOutboxErrorLabel(x.last_error)).join('\n'):'خطای نهایی ثبت نشده است.');return respond(ctx,msg,Markup.inlineKeyboard([[Markup.button.callback('بررسی اعلان‌های ناموفق','admin:system:outbox:failed')],[Markup.button.callback('⚠️ بررسی نتایج نامشخص','admin:system:outbox:uncertain')],[Markup.button.callback('بازخوانی وضعیت','admin:system')],[Markup.button.callback('بازگشت','admin:home')]]));});
  bot.action(/^admin:system:outbox:(failed|uncertain)$/,async ctx=>{
    if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);
    const status=ctx.match[1];
    const [rows]=await pool.execute('SELECT id,attempts,manual_retry_count,last_error,created_at FROM telegram_notification_outbox WHERE status=? ORDER BY id DESC LIMIT 20',[status]);
    await ctx.answerCbQuery();
    const buttons=rows.map(row=>[Markup.button.callback('#'+row.id+' | تلاش '+Number(row.attempts)+' | دستی '+Number(row.manual_retry_count),'admin:system:outbox:review:'+status+':'+row.id)]);
    buttons.push([Markup.button.callback('↩️ سلامت سامانه','admin:system')]);
    return respond(ctx,(status==='uncertain'?'⚠️ اعلان‌های با نتیجه نامشخص':'اعلان‌های ناموفق')+'\nحداکثر ۲۰ مورد اخیر. هر اعلان باید جداگانه بررسی و تأیید شود.\n'+(rows.length?'موارد: '+rows.length:'موردی وجود ندارد.'),Markup.inlineKeyboard(buttons));
  });
  bot.action(/^admin:system:outbox:review:(failed|uncertain):(\d+)$/,async ctx=>{
    if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);
    const status=ctx.match[1],id=Number(ctx.match[2]);
    const [[row]]=await pool.execute('SELECT id,status,attempts,manual_retry_count,last_error,created_at FROM telegram_notification_outbox WHERE id=?',[id]);
    if(!row||row.status!==status)return ctx.answerCbQuery('وضعیت اعلان تغییر کرده است؛ فهرست را دوباره باز کنید.',{show_alert:true});
    await ctx.answerCbQuery();
    const warning=status==='uncertain'?'\n\nهشدار جدی: ممکن است تلگرام پیام را دریافت کرده باشد. ارسال مجدد می‌تواند پیام تکراری ایجاد کند.':'\n\nقبل از ارسال مجدد، علت خطا و وضعیت مقصد را بررسی کنید.';
    return respond(ctx,'بررسی اعلان #'+id+'\nوضعیت: '+row.status+'\nتلاش‌ها: '+row.attempts+'\nتلاش دستی: '+row.manual_retry_count+'\nخطا: '+safeOutboxErrorLabel(row.last_error)+warning,Markup.inlineKeyboard([[Markup.button.callback('تأیید ارسال مجدد فقط همین اعلان','admin:system:outbox:retry-one:'+status+':'+id)],[Markup.button.callback('↩️ بازگشت به فهرست','admin:system:outbox:'+status)],[Markup.button.callback('سلامت سامانه','admin:system')]]));
  });
  bot.action(/^admin:system:outbox:retry-one:(failed|uncertain):(\d+)$/,async ctx=>{
    if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);
    try{await retryOutboxNotification({notificationId:Number(ctx.match[2]),adminId:String(ctx.from.id),expectedStatus:ctx.match[1]});}
    catch(error){return ctx.answerCbQuery(error.message||'بازیابی اعلان انجام نشد.',{show_alert:true});}
    await ctx.answerCbQuery('فقط همین اعلان به صف بازگشت.');
    return respond(ctx,'اعلان #'+ctx.match[2]+' به صف بازگشت. ارسال مجدد ممکن است تکراری باشد؛ نتیجه را در صف بررسی کنید.',Markup.inlineKeyboard([[Markup.button.callback('بازگشت به سلامت سامانه','admin:system')],[Markup.button.callback('بررسی همین صف','admin:system:outbox:'+ctx.match[1])]]));
  });
    bot.action('admin:profile-requests',async ctx=>{if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);await ctx.answerCbQuery();const [rows]=await pool.execute("SELECT r.id,r.created_at,p.full_name,p.phone FROM profile_change_requests r JOIN participants p ON p.id=r.participant_id WHERE r.status='pending' ORDER BY r.created_at ASC LIMIT 30");if(!rows.length)return respond(ctx,'درخواست اصلاح پروفایل در انتظار بررسی وجود ندارد.',Markup.inlineKeyboard([[Markup.button.callback('بازگشت','admin:home')]]));const buttons=rows.map(r=>[Markup.button.callback('#'+r.id+' | '+r.full_name+' | '+r.phone,'admin:profile-request:view:'+r.id)]);buttons.push([Markup.button.callback('بازگشت','admin:home')]);return respond(ctx,'درخواست‌های اصلاح پروفایل: '+rows.length,Markup.inlineKeyboard(buttons));});
  bot.action(/^admin:profile-request:view:(\d+)$/,async ctx=>{
    if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);
    const id=Number(ctx.match[1]);
    const [[r]]=await pool.execute("SELECT r.id,r.participant_id,r.requested_profile,r.reason,r.status,p.full_name,p.phone,p.instagram_handle,p.date_of_birth,p.national_id FROM profile_change_requests r JOIN participants p ON p.id=r.participant_id WHERE r.id=?",[id]);
    if(!r)return ctx.answerCbQuery('درخواست پیدا نشد.',{show_alert:true});
    await audit(ctx.from.id,'profile_change_request.viewed','profile_change_request',id);
    const request=typeof r.requested_profile==='string'?JSON.parse(r.requested_profile):r.requested_profile;
    const allowedFields=new Set(['full_name','phone','instagram_handle','date_of_birth','national_id']);
    if(!allowedFields.has(request?.field))return ctx.answerCbQuery('ساختار درخواست معتبر نیست.',{show_alert:true});
    await ctx.answerCbQuery();
    const header='درخواست اصلاح پروفایل #'+id+'\nمشتری: '+r.full_name+'\nموبایل: '+r.phone+'\nاینستاگرام: @'+r.instagram_handle+'\nفیلد: '+request.field+'\nوضعیت: '+r.status;
    if(r.status!=='pending')return respond(ctx,header+'\n\nمقادیر حساس پس از تعیین تکلیف از سابقه درخواست پاک شده‌اند.',Markup.inlineKeyboard([[Markup.button.callback('بازگشت','admin:profile-requests')]]));
    const previousValue=r[request.field]??'ثبت نشده';
    const newValue=request.value??'مقدار درخواست موجود نیست';
    return respond(ctx,header+'\nمقدار فعلی: '+previousValue+'\nمقدار درخواستی: '+newValue,Markup.inlineKeyboard([[Markup.button.callback('تأیید درخواست','admin:profile-request:approve:'+id)],[Markup.button.callback('رد درخواست','admin:profile-request:reject:'+id)],[Markup.button.callback('بازگشت','admin:profile-requests')]]));
  });
  bot.action(/^admin:profile-request:(approve|reject):(\d+)$/,async ctx=>{
    if(!(await hasPermission(ctx.from.id,'*')))return deny(ctx);
    const decision=ctx.match[1],id=Number(ctx.match[2]),c=await pool.getConnection();
    let userId;
    try{
      await c.beginTransaction();
      const [[r]]=await c.execute("SELECT r.id,r.participant_id,r.requested_profile,r.status,p.telegram_user_id FROM profile_change_requests r JOIN participants p ON p.id=r.participant_id WHERE r.id=? FOR UPDATE",[id]);
      if(!r||r.status!=='pending')throw new Error('درخواست وجود ندارد یا قبلاً بررسی شده است.');
      userId=String(r.telegram_user_id);
      const request=typeof r.requested_profile==='string'?JSON.parse(r.requested_profile):r.requested_profile;
      const validators={full_name:normalizeFullName,phone:normalizePhone,instagram_handle:normalizeInstagram,date_of_birth:normalizeDateOfBirth,national_id:normalizeNationalId};
      const column=request?.field;
      if(!Object.hasOwn(validators,column))throw new Error('فیلد درخواست معتبر نیست.');
      if(decision==='approve'){
        if(typeof request.value!=='string')throw new Error('مقدار درخواست معتبر نیست.');
        const value=validators[column](request.value);
        await c.execute('UPDATE participants SET '+column+'=? WHERE id=?',[value,r.participant_id]);
      }
      await c.execute("UPDATE profile_change_requests SET requested_profile=JSON_OBJECT('field',?),status=?,reviewed_by=?,reviewed_at=UTC_TIMESTAMP() WHERE id=?",[column,decision==='approve'?'approved':'rejected',String(ctx.from.id),id]);
      await c.execute("INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)",[String(ctx.from.id),'profile_change.'+decision,'profile_change_request',id,JSON.stringify({participant_id:r.participant_id,field:column})]);
      await enqueueTelegramNotification({chatId:userId,text:decision==='approve'?'درخواست اصلاح اطلاعات شما تأیید شد. اطلاعات حساب به‌روزرسانی شد.':'درخواست اصلاح اطلاعات شما رد شد. برای پیگیری با پشتیبانی تماس بگیرید.',executor:c});
      await c.commit();
    }catch(e){
      await c.rollback();
      const safeMessage=e?.code==='ER_DUP_ENTRY'?'این کد ملی قبلاً در حساب دیگری ثبت شده است. برای بررسی با پشتیبانی تماس بگیرید.':e.message;
      return ctx.answerCbQuery(safeMessage||'بررسی درخواست ناموفق بود.',{show_alert:true});
    }finally{c.release();}
    if(decision==='approve')await issuePendingCodesForParticipant(userId);
    await ctx.answerCbQuery(decision==='approve'?'تأیید شد.':'رد شد.');
    return respond(ctx,'نتیجه درخواست ثبت شد.',Markup.inlineKeyboard([[Markup.button.callback('بازگشت به درخواست‌ها','admin:profile-requests')]]));
  });
  bot.action('admin:home',async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});await pool.execute('DELETE FROM payment_card_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);await ctx.answerCbQuery();const admin=await getAdminRole(ctx.from.id);return respond(ctx,'پنل مدیریت ربات',menu(admin?.role));});
  bot.action('admin:campaigns',async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});await ctx.answerCbQuery();return respond(ctx,'مدیریت کمپین‌ها',campaignMenu());});
  bot.action('admin:campaign:add',async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});await saveWizard(ctx.from.id,'select_type',{},ctx.update.update_id);await ctx.answerCbQuery();return respond(ctx,'نوع کمپین را انتخاب کنید و سپس «ادامه» را بزنید:',typeMenu(null,ctx.update.update_id));});
  bot.action(/^admin:campaign:type:(free|paid)$/,async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    const current=await getWizard(ctx.from.id);if(!current||current.step!=='select_type')return ctx.answerCbQuery('ابتدا از افزودن کمپین شروع کنید.',{show_alert:true});const type=ctx.match[1];await saveWizard(ctx.from.id,'select_type',{type},ctx.update.update_id);await ctx.answerCbQuery(type==='free'?'رایگان انتخاب شد.':'پولی انتخاب شد.');try{return await ctx.editMessageReplyMarkup(typeMenu(type,ctx.update.update_id).reply_markup);}catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;throw error;}
  });
  bot.action('admin:campaign:continue',async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});const current=await getWizard(ctx.from.id);if(!current||current.step!=='select_type'||!['free','paid'].includes(current.payload?.type))return ctx.answerCbQuery('ابتدا رایگان یا پولی را انتخاب کنید.',{show_alert:true});await saveWizard(ctx.from.id,'title',current.payload,ctx.update.update_id);await ctx.answerCbQuery('ادامه ساخت کمپین');return respond(ctx,current.payload.type==='free'?'نوع رایگان انتخاب شد. عنوان کمپین را ارسال کنید.':'نوع پولی انتخاب شد. عنوان کمپین را ارسال کنید.');});
  bot.action(/^admin:campaign:cancel:(\d{1,16})$/,async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});const expected=Number(ctx.match[1]),updateId=Number(ctx.update?.update_id);if(isStaleAdminReplyUpdate(updateId,expected))return ctx.answerCbQuery('این دکمه مربوط به فرایند قبلی است و فرایند فعال را تغییر نمی‌دهد.',{show_alert:true});const [deleted]=await pool.execute("DELETE FROM admin_wizards WHERE telegram_user_id=? AND step IN ('select_type','confirm') AND last_update_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id),expected]);if(!deleted.affectedRows)return ctx.answerCbQuery('فرایند تغییر کرده یا منقضی شده است؛ این دکمه اثری ندارد.',{show_alert:true});await ctx.answerCbQuery('لغو شد.');return respond(ctx,'ساخت کمپین لغو شد.',campaignMenu());});
  bot.action('admin:campaign:cancel',async ctx=>ctx.answerCbQuery('این دکمه قدیمی است؛ فرایند فعال تغییر نکرد.',{show_alert:true}));
  bot.action('admin:campaign:list',async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    await ctx.answerCbQuery();
    return showCampaignList(ctx,0);
  });
  bot.action(/^admin:campaign:list:page:(\d+)$/,async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    await ctx.answerCbQuery();
    return showCampaignList(ctx,Number(ctx.match[1]));
  });
  bot.action(/^admin:campaign:detail:(\d+)$/,async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    const campaignId=Number(ctx.match[1]);
    await ctx.answerCbQuery();
    try{
      return await showCampaignDetail(ctx,campaignId);
    }catch(error){
      logger.error({err:error,campaignId,adminTelegramId:ctx.from?.id},'Admin campaign detail could not be opened');
      return ctx.reply('نمایش جزئیات کمپین با خطا مواجه شد. خطا در گزارش سامانه ثبت شد؛ دوباره تلاش کنید.',Markup.inlineKeyboard([[Markup.button.callback('📋 فهرست کمپین‌ها','admin:campaign:list')],[Markup.button.callback('🏠 مدیریت','admin:home')]]));
    }
  });
  bot.action(/^admin:campaign:draw:prepare:(\d+)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.draw'))return deny(ctx);
    const campaignId=Number(ctx.match[1]);
    try{
      const draw=await prepareCampaignDraw({campaignId,createdBy:ctx.from.id,winnerCount:1});
      await ctx.answerCbQuery('Snapshot قرعه‌کشی ثبت شد.');
      return respond(ctx,'🎲 قرعه‌کشی آماده شد؛ هنوز اجرا نشده است.\n\nشناسه قرعه‌کشی: '+draw.drawId+'\nتعداد کدهای واجد شرایط: '+draw.candidateCount+'\nالگوریتم: '+draw.algorithm+'\nتعهد Seed (SHA-256):\n'+draw.seedHash+'\nHash فهرست نامزدها:\n'+draw.candidateSnapshotHash+'\n\nاین مقادیر را پیش از اجرا ثبت و منتشر کنید. پس از اجرا Seed افشا می‌شود و نتیجه قابل بازبینی خواهد بود.',Markup.inlineKeyboard([[Markup.button.callback('🔗 ثبت انتشار عمومی Commitment','admin:campaign:draw:publish:'+draw.drawId)],[Markup.button.callback('بازگشت به کمپین','admin:campaign:detail:'+campaignId)]]));
    }catch(error){
      logger.error({err:error,campaignId,adminTelegramId:ctx.from?.id},'Campaign draw preparation failed');
      return ctx.answerCbQuery(error.message||'آماده‌سازی قرعه‌کشی ناموفق بود.',{show_alert:true});
    }
  });
  bot.action(/^admin:campaign:draw:publish:(\d+)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.draw'))return deny(ctx);
    const drawId=Number(ctx.match[1]);
    const [[draw]]=await pool.execute("SELECT id,status,commitment_published_at FROM campaign_draws WHERE id=?",[drawId]);
    if(!draw||draw.status!=='prepared')return ctx.answerCbQuery('قرعه‌کشی آماده پیدا نشد.',{show_alert:true});
    if(draw.commitment_published_at)return ctx.answerCbQuery('انتشار Commitment قبلاً ثبت شده است.',{show_alert:true});
    await saveWizard(ctx.from.id,'draw_publication_reference',{drawId},ctx.update.update_id);
    await ctx.answerCbQuery();
    return respond(ctx,'لینک عمومی محل انتشار Seed Commitment و Hash نامزدها را ارسال کنید. فقط لینک HTTPS پذیرفته می‌شود. ثبت لینک، خوداظهاری مدیر است و سامانه محتوای آن را مستقلاً تأیید نمی‌کند.',Markup.inlineKeyboard([[Markup.button.callback('لغو','admin:draw:cancel:'+drawId+':'+ctx.update.update_id)]]));
  });
  bot.action(/^admin:draw:cancel:(\d+):(\d{1,16})$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.draw'))return deny(ctx);
    const drawId=Number(ctx.match[1]),expected=Number(ctx.match[2]),updateId=Number(ctx.update?.update_id);
    if(isStaleAdminReplyUpdate(updateId,expected))return ctx.answerCbQuery('این دکمه مربوط به مرحله قبلی انتشار است.',{show_alert:true});
    const [deleted]=await pool.execute("DELETE FROM admin_wizards WHERE telegram_user_id=? AND step IN ('draw_publication_reference','draw_publication_confirm') AND last_update_id=? AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.drawId'))=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id),expected,String(drawId)]);
    if(!deleted.affectedRows)return ctx.answerCbQuery('مرحله انتشار تغییر کرده یا منقضی شده است؛ این دکمه اثری ندارد.',{show_alert:true});
    await ctx.answerCbQuery('لغو شد.');return respond(ctx,'ثبت انتشار لغو شد.',Markup.inlineKeyboard([[Markup.button.callback('🏠 مدیریت','admin:home')]]));
  });
  bot.action(/^admin:campaign:draw:publication-cancel:(\d+)$/,async ctx=>ctx.answerCbQuery('این دکمه قدیمی است؛ مرحله فعال انتشار تغییر نکرد.',{show_alert:true}));
  bot.action(/^admin:campaign:draw:publication-confirm:(\d+):(\d+)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.draw'))return deny(ctx);
    const drawId=Number(ctx.match[1]),expectedCursor=Number(ctx.match[2]),callbackUpdateId=Number(ctx.update?.update_id),connection=await pool.getConnection();let campaignId=null;
    try{
      await connection.beginTransaction();
      const [[lockedWizard]]=await connection.execute('SELECT step,payload,last_update_id,updated_at FROM admin_wizards WHERE telegram_user_id=? FOR UPDATE',[String(ctx.from.id)]);
      const payload=lockedWizard?(typeof lockedWizard.payload==='string'?JSON.parse(lockedWizard.payload):lockedWizard.payload):null;
      if(!lockedWizard||lockedWizard.step!=='draw_publication_confirm'||isExpiredAdminWizardSession(lockedWizard.updated_at)||Number(lockedWizard.last_update_id)!==expectedCursor||!Number.isSafeInteger(callbackUpdateId)||callbackUpdateId<=expectedCursor||Number(payload?.drawId)!==drawId||!payload?.reference)throw new Error('مرحله ثبت انتشار منقضی شده است.');
      const [[draw]]=await connection.execute('SELECT campaign_id,status,commitment_published_at FROM campaign_draws WHERE id=? FOR UPDATE',[drawId]);
      if(!draw||draw.status!=='prepared'||draw.commitment_published_at)throw new Error('قرعه‌کشی تغییر کرده یا انتشار قبلاً ثبت شده است.');
      const [updated]=await connection.execute("UPDATE campaign_draws SET commitment_publication_reference=?,commitment_published_at=UTC_TIMESTAMP(),commitment_published_by=? WHERE id=? AND status='prepared' AND commitment_published_at IS NULL",[payload.reference,String(ctx.from.id),drawId]);
      if(!updated.affectedRows)throw new Error('قرعه‌کشی تغییر کرده یا انتشار قبلاً ثبت شده است.');
      await connection.execute('INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',[String(ctx.from.id),getCorrelationId(),'draw.commitment_published','campaign_draw',drawId,JSON.stringify({reference:payload.reference})]);
      await connection.execute('DELETE FROM admin_wizards WHERE telegram_user_id=?',[String(ctx.from.id)]);
      campaignId=Number(draw.campaign_id);
      await connection.commit();
    }catch(error){await connection.rollback();await ctx.answerCbQuery(error.message||'ثبت انتشار ناموفق بود.',{show_alert:true});return;}
    finally{connection.release();}
    await ctx.answerCbQuery('انتشار ثبت شد.');
    return respond(ctx,'لینک انتشار ثبت شد. این ثبت به معنی تأیید مستقل محتوای لینک نیست. اکنون اجرای قرعه‌کشی فعال است.',Markup.inlineKeyboard([[Markup.button.callback('▶️ اجرای قرعه‌کشی','admin:campaign:draw:complete:'+drawId)],[Markup.button.callback('بازگشت به کمپین','admin:campaign:detail:'+campaignId)]]));
  });
  bot.action(/^admin:campaign:draw:complete:(\d+)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.draw'))return deny(ctx);
    const drawId=Number(ctx.match[1]);
    try{
      const result=await completeCampaignDraw({drawId,completedBy:ctx.from.id});
      await ctx.answerCbQuery('قرعه‌کشی تکمیل شد.');
      const winners=result.winners.map(w=>'رتبه '+w.rank+': '+w.code+' | شناسه شرکت‌کننده: '+w.participantId).join('\n');
      const resultActions=[[Markup.button.callback('📦 دریافت پرونده اثبات قرعه‌کشی','admin:campaign:draw:proof:'+drawId)]];
      if(await hasPermission(ctx.from.id,'*'))resultActions.push([Markup.button.callback('📨 آماده‌سازی اطلاع‌رسانی نتیجه','admin:campaign-broadcast:result:'+result.campaignId)]);
      resultActions.push([Markup.button.callback('مشاهده کمپین','admin:campaign:detail:'+result.campaignId)]);
      resultActions.push([Markup.button.callback('بازگشت به مدیریت','admin:home')]);
      return respond(ctx,'🏆 نتیجه قرعه‌کشی کمپین #'+result.campaignId+'\n\nتعداد نامزدها: '+result.candidateCount+'\nالگوریتم: '+result.algorithm+'\nتعهد Seed:\n'+result.seedHash+'\nSeed افشاشده:\n'+result.revealedSeed+'\nHash Snapshot:\n'+result.candidateSnapshotHash+'\n\nبرندگان:\n'+winners+'\n\nبرای دریافت پرونده کامل و راستی‌آزمایی آفلاین، دکمه زیر را بزنید.',Markup.inlineKeyboard(resultActions));
    }catch(error){
      logger.error({err:error,drawId,adminTelegramId:ctx.from?.id},'Campaign draw completion failed');
      return ctx.answerCbQuery(error.message||'اجرای قرعه‌کشی ناموفق بود.',{show_alert:true});
    }
  });
  bot.action(/^admin:campaign:draw:proof:(\d+)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.draw'))return deny(ctx);
    const drawId=Number(ctx.match[1]);
    try{
      const proof=await getCampaignDrawProof(drawId);
      const compressed=gzipSync(Buffer.from(JSON.stringify(proof)));
      const maxBytes=45*1024*1024;
      if(compressed.length>maxBytes)return ctx.answerCbQuery('پرونده فشرده از سقف امن ارسال تلگرام بزرگ‌تر است؛ خروجی چندبخشی هنوز فعال نشده است.',{show_alert:true});
      await audit(ctx.from.id,'draw.proof_export_requested','campaign_draw',drawId,{candidateCount:proof.candidates.length,winnerCount:proof.winners.length,compressedBytes:compressed.length});
      await ctx.answerCbQuery('پرونده اثبات آماده شد.');
      await ctx.replyWithDocument(
        {source:compressed,filename:'campaign-draw-'+drawId+'-proof.json.gz'},
        {caption:'پرونده اثبات نسخه ۱ قرعه‌کشی #'+drawId+'\nبرای راستی‌آزمایی آفلاین: gunzip -c campaign-draw-'+drawId+'-proof.json.gz > proof.json سپس node scripts/verify-draw-proof.js proof.json\nاین پرونده شامل شناسه‌های عددی داخلی شرکت‌کنندگان است؛ فاقد نام، شماره تماس و شناسه تلگرام است.'}
      );
    }catch(error){
      logger.error({err:error,drawId,adminTelegramId:ctx.from?.id},'Campaign draw proof export failed');
      return ctx.reply('ساخت یا ارسال پرونده اثبات ناموفق بود: '+(error.message||'خطای ناشناخته'));
    }
  });
  bot.action(/^admin:campaign:edit-menu:(\d+)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.write'))return deny(ctx);
    const id=Number(ctx.match[1]);const [[row]]=await pool.execute("SELECT id,status FROM campaigns WHERE id=?",[id]);
    if(!row||row.status!=='draft')return ctx.answerCbQuery('فقط کمپین پیش‌نویس قابل ویرایش است.',{show_alert:true});
    await ctx.answerCbQuery();
    return respond(ctx,'فیلدی را برای ویرایش انتخاب کنید:',Markup.inlineKeyboard([
      [Markup.button.callback('عنوان','admin:campaign:edit:'+id+':title'),Markup.button.callback('توضیحات','admin:campaign:edit:'+id+':description')],
      [Markup.button.callback('نام جایزه','admin:campaign:edit:'+id+':prize_title'),Markup.button.callback('توضیح جایزه','admin:campaign:edit:'+id+':prize_description')],
      [Markup.button.callback('قوانین','admin:campaign:edit:'+id+':terms')],
      [Markup.button.callback('شروع','admin:campaign:edit:'+id+':starts_at'),Markup.button.callback('پایان','admin:campaign:edit:'+id+':ends_at'),Markup.button.callback('زمان قرعه‌کشی','admin:campaign:edit:'+id+':draw_at')],
      [Markup.button.callback('مبلغ شرکت','admin:campaign:edit:'+id+':entry_price'),Markup.button.callback('ظرفیت','admin:campaign:edit:'+id+':capacity')],
      [Markup.button.callback('تعداد کد هر نفر','admin:campaign:edit:'+id+':codes_per_entry')],
      [Markup.button.callback('↩️ بازگشت به جزئیات','admin:campaign:detail:'+id)]
    ]));
  });
  bot.action(/^admin:campaign:edit:(\d+):(title|description|prize_title|prize_description|terms|entry_price|capacity|codes_per_entry|starts_at|ends_at|draw_at)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.write'))return deny(ctx);
    const id=Number(ctx.match[1]),field=ctx.match[2];const [[row]]=await pool.execute("SELECT status,participation_type FROM campaigns WHERE id=?",[id]);
    if(!row||row.status!=='draft')return ctx.answerCbQuery('فقط کمپین پیش‌نویس قابل ویرایش است.',{show_alert:true});
    if(field==='entry_price'&&row.participation_type!=='paid')return ctx.answerCbQuery('کمپین رایگان مبلغ شرکت ندارد.',{show_alert:true});
    await saveWizard(ctx.from.id,'campaign_edit_value',{campaignId:id,field},ctx.update.update_id);await ctx.answerCbQuery();
    return respond(ctx,field==='entry_price'?'قیمت جدید هر کد را به ریال ارسال کنید.':field==='capacity'?'ظرفیت کل کدهای کمپین را ارسال کنید؛ ۰ یعنی نامحدود.':field==='codes_per_entry'?(row.participation_type==='paid'?'حداکثر کد قابل خرید هر نفر را ارسال کنید (۱ تا ۱۰۰).':'تعداد کد ثابت هر نفر را ارسال کنید (۱ تا ۱۰۰).'):'مقدار جدید را ارسال کنید. برای پاک‌کردن فیلدهای متنی «-» بفرستید.',Markup.inlineKeyboard([[Markup.button.callback('❌ لغو و بازگشت به جزئیات','admin:campaign:edit:cancel:'+id+':'+ctx.update.update_id)],[Markup.button.callback('🏠 مدیریت','admin:home')]]));
  });
  bot.action(/^admin:campaign:edit:cancel:(\d+):(\d{1,16})$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.write'))return deny(ctx);
    const id=Number(ctx.match[1]),expected=Number(ctx.match[2]),updateId=Number(ctx.update?.update_id);
    if(isStaleAdminReplyUpdate(updateId,expected))return ctx.answerCbQuery('این دکمه مربوط به ویرایش قبلی است.',{show_alert:true});
    const [deleted]=await pool.execute("DELETE FROM admin_wizards WHERE telegram_user_id=? AND step='campaign_edit_value' AND last_update_id=? AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.campaignId'))=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id),expected,String(id)]);
    if(!deleted.affectedRows)return ctx.answerCbQuery('مرحله ویرایش تغییر کرده یا منقضی شده است؛ این دکمه اثری ندارد.',{show_alert:true});
    await ctx.answerCbQuery('ویرایش لغو شد.');return showCampaignDetail(ctx,id);
  });
  bot.action(/^admin:campaign:edit:cancel:(\d+)$/,async ctx=>ctx.answerCbQuery('این دکمه قدیمی است؛ مرحله فعال ویرایش تغییر نکرد.',{show_alert:true}));
  bot.action(/^admin:campaign:copy:(\d+)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.write'))return deny(ctx);
    const id=Number(ctx.match[1]);
    let result;
    try{result=await copyCampaign({campaignId:id,actorId:String(ctx.from.id),idempotencyKey:createHash('sha256').update(['campaign.copy',ctx.from.id,id,ctx.callbackQuery?.message?.chat?.id,ctx.callbackQuery?.message?.message_id].join(':')).digest('hex')});}
    catch(error){return ctx.answerCbQuery(error.message||'کپی کمپین انجام نشد.',{show_alert:true});}
    await ctx.answerCbQuery(result.alreadyProcessed?'این درخواست قبلاً پردازش شده است.':'پیش‌نویس کپی ساخته شد.');
    return showCampaignDetail(ctx,result.campaignId);
  });
  bot.action(/^admin:campaign:archive:(\d+)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.write'))return deny(ctx);
    const id=Number(ctx.match[1]);
    try{await archiveCampaign({campaignId:id,actorId:String(ctx.from.id)});}
    catch(error){return ctx.answerCbQuery(error.message||'بایگانی انجام نشد.',{show_alert:true});}
    await ctx.answerCbQuery('بایگانی شد.');return showCampaignList(ctx,0);
  });
  bot.action(/^admin:campaign:close:(\d+)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.write'))return deny(ctx);
    const id=Number(ctx.match[1]);
    const [[campaign]]=await pool.execute('SELECT id,title,status FROM campaigns WHERE id=?',[id]);
    if(!campaign||!['open','paused','scheduled'].includes(campaign.status))return ctx.answerCbQuery('این کمپین امکان بستن دستی ندارد.',{show_alert:true});
    await ctx.answerCbQuery();
    return respond(ctx,'آیا مطمئن هستید کمپین «'+campaign.title+'» بسته شود؟ پس از بسته‌شدن، ثبت شرکت جدید متوقف می‌شود و کمپین برای آماده‌سازی قرعه‌کشی در وضعیت بسته قرار می‌گیرد.',Markup.inlineKeyboard([[Markup.button.callback('🔒 تأیید بستن کمپین','admin:campaign:close-confirm:'+id)],[Markup.button.callback('لغو','admin:campaign:detail:'+id)]]));
  });
  bot.action(/^admin:campaign:close-confirm:(\d+)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'campaign.write'))return deny(ctx);
    const id=Number(ctx.match[1]);
    try{await closeCampaign({campaignId:id,actorId:String(ctx.from.id)});}
    catch(error){return ctx.answerCbQuery(error.message||'بستن کمپین ناموفق بود.',{show_alert:true});}
    await ctx.answerCbQuery('کمپین بسته شد.');
    return showCampaignDetail(ctx,id);
  });
  bot.action(/^admin:campaign:toggle:(\d+):(pause|activate):(draft|scheduled|paused|open)$/,async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    const id=Number(ctx.match[1]);
    try{
      const result=await setCampaignStatus({campaignId:id,actorId:String(ctx.from.id),expectedStatus:ctx.match[3],action:ctx.match[2]});
      await ctx.answerCbQuery(result.changed?(result.to==='paused'?'کمپین متوقف شد.':result.to==='scheduled'?'برای شروع زمان‌بندی شد.':'کمپین فعال شد.'):'این وضعیت قبلاً اعمال شده است.');
      return showCampaignDetail(ctx,id);
    }catch(error){return ctx.answerCbQuery(error.message||'تغییر وضعیت کمپین ناموفق بود.',{show_alert:true});}
  });

  bot.action(/^admin:campaign:codes:search:(\d+)$/,async ctx=>{
    if(!(await hasPermission(ctx.from.id,'campaign.read'))||!(await hasPermission(ctx.from.id,'participant.read')))return deny(ctx);
    const campaignId=Number(ctx.match[1]);
    const [[campaign]]=await pool.execute('SELECT id,title FROM campaigns WHERE id=?',[campaignId]);
    if(!campaign)return ctx.answerCbQuery('کمپین پیدا نشد.',{show_alert:true});
    await clearAdminTextSessions({telegramUserId:ctx.from.id,keep:'admin_search_sessions'});
    const updateId=Number(ctx.update?.update_id);if(!Number.isSafeInteger(updateId))return ctx.answerCbQuery('شناسه پیام معتبر نیست؛ دوباره تلاش کنید.',{show_alert:true});
    await pool.execute("INSERT INTO admin_search_sessions(telegram_user_id,step,campaign_id,last_update_id) VALUES(?,'campaign_code',?,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),VALUES(step),step),campaign_id=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),VALUES(campaign_id),campaign_id),created_at=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),CURRENT_TIMESTAMP,created_at),last_update_id=GREATEST(COALESCE(last_update_id,-1),VALUES(last_update_id))",[String(ctx.from.id),campaignId,updateId]);
    await ctx.answerCbQuery();
    const contactLookup=await hasPermission(ctx.from.id,'*');
    return respond(ctx,'عبارت جست‌وجو را ارسال کنید. '+(contactLookup?'کد، Telegram ID یا شماره موبایل قابل جست‌وجو است.':'فقط کد کامل یا بخشی از کد قابل جست‌وجو است.')+'\nکمپین: '+campaign.title,Markup.inlineKeyboard([[Markup.button.callback('لغو','admin:codes:cancel:'+campaignId+':'+updateId)]]));
  });
  bot.action(/^admin:codes:cancel:(\d+):(\d{1,16})$/,async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    const campaignId=Number(ctx.match[1]),expected=Number(ctx.match[2]),updateId=Number(ctx.update?.update_id);
    if(isStaleAdminReplyUpdate(updateId,expected))return ctx.answerCbQuery('این دکمه مربوط به جست‌وجوی قبلی است.',{show_alert:true});
    const [deleted]=await pool.execute("DELETE FROM admin_search_sessions WHERE telegram_user_id=? AND step='campaign_code' AND campaign_id=? AND last_update_id=? AND created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id),campaignId,expected]);
    if(!deleted.affectedRows)return ctx.answerCbQuery('جست‌وجو تغییر کرده یا منقضی شده است؛ این دکمه اثری ندارد.',{show_alert:true});
    await ctx.answerCbQuery('جست‌وجو لغو شد.');
    return showCampaignDetail(ctx,campaignId);
  });
  bot.action(/^admin:campaign:codes:cancel:(\d+)$/,async ctx=>ctx.answerCbQuery('این دکمه قدیمی است؛ جست‌وجوی فعال تغییر نکرد.',{show_alert:true}));

  bot.action(/^admin:campaign:codes:export:(\d+)$/,async ctx=>{
    if(!(await hasPermission(ctx.from.id,'campaign.read'))||!(await hasPermission(ctx.from.id,'participant.export')))return deny(ctx);
    const campaignId=Number(ctx.match[1]);
    const [[campaign]]=await pool.execute('SELECT id,title FROM campaigns WHERE id=?',[campaignId]);
    if(!campaign)return ctx.answerCbQuery('کمپین پیدا نشد.',{show_alert:true});
    await ctx.answerCbQuery('در حال آماده‌سازی خروجی...');
    const [rows]=await pool.execute("SELECT cc.id code_id,cc.code,cc.sequence_number,cc.random_prefix,cc.random_suffix,cc.format_version,cc.status,e.id entry_id,e.status entry_status,p.telegram_user_id,p.full_name,p.phone,p.instagram_handle,p.date_of_birth,p.national_id,cc.created_at FROM campaign_codes cc JOIN campaign_entries e ON e.id=cc.campaign_entry_id JOIN participants p ON p.id=e.participant_id WHERE cc.campaign_id=? ORDER BY cc.sequence_number IS NULL,cc.sequence_number,cc.id LIMIT 50000",[campaignId]);
    const columns=['code_id','code','sequence_number','random_prefix','random_suffix','format_version','status','entry_id','entry_status','telegram_user_id','full_name','phone','instagram_handle','date_of_birth','national_id','created_at'];
    const csv=toCsv(rows.map(row=>({...row,date_of_birth:formatTehranDate(row.date_of_birth),created_at:formatTehranDateTime(row.created_at)})),columns);
    await audit(ctx.from.id,'campaign.codes_exported','campaign',campaignId,{count:rows.length,limit:50000});
    return ctx.replyWithDocument({source:Buffer.from(csv,'utf8'),filename:'campaign-'+campaignId+'-codes.csv'},{caption:'خروجی کدهای کمپین «'+campaign.title+'»: '+rows.length+' کد (حداکثر ۵۰٬۰۰۰ رکورد).'});
  });
  bot.action('admin:participants',async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});await pool.execute("DELETE FROM admin_search_sessions WHERE telegram_user_id=? AND step IN ('participant','participant_results')",[String(ctx.from.id)]);await ctx.answerCbQuery();return showParticipants(ctx,0);});
  bot.action('admin:participants:search',async ctx=>{
    if(!await hasPermission(ctx.from.id,'participant.directory.read'))return deny(ctx);
    await clearAdminTextSessions({telegramUserId:ctx.from.id,keep:'admin_search_sessions'});
    const updateId=Number(ctx.update?.update_id);if(!Number.isSafeInteger(updateId))return ctx.answerCbQuery('شناسه پیام معتبر نیست؛ دوباره تلاش کنید.',{show_alert:true});
    await pool.execute("INSERT INTO admin_search_sessions(telegram_user_id,step,campaign_id,query_text,last_update_id) VALUES(?,'participant',NULL,NULL,?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),'participant',step),campaign_id=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),NULL,campaign_id),query_text=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),NULL,query_text),created_at=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),CURRENT_TIMESTAMP,created_at),last_update_id=GREATEST(COALESCE(last_update_id,-1),VALUES(last_update_id))",[String(ctx.from.id),updateId]);
    await ctx.answerCbQuery();
    return respond(ctx,'عبارت جست‌وجو را ارسال کنید. نام، شماره موبایل، آیدی اینستاگرام یا Telegram ID قابل جست‌وجو است.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو جست‌وجو','admin:participants:search:cancel:'+updateId)]]));
  });
  bot.action(/^admin:participants:search:cancel:(\d{1,16})$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'participant.directory.read'))return deny(ctx);
    const expected=Number(ctx.match[1]),updateId=Number(ctx.update?.update_id);
    if(isStaleAdminReplyUpdate(updateId,expected))return ctx.answerCbQuery('این دکمه مربوط به جست‌وجوی قبلی است.',{show_alert:true});
    const [deleted]=await pool.execute("DELETE FROM admin_search_sessions WHERE telegram_user_id=? AND step IN ('participant','participant_results') AND last_update_id=? AND created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id),expected]);
    if(!deleted.affectedRows)return ctx.answerCbQuery('جست‌وجو تغییر کرده یا منقضی شده است؛ این دکمه اثری ندارد.',{show_alert:true});
    await ctx.answerCbQuery('جست‌وجو لغو شد.');
    return showParticipants(ctx,0);
  });
  bot.action('admin:participants:search:cancel',async ctx=>ctx.answerCbQuery('این دکمه قدیمی است؛ جست‌وجوی فعال تغییر نکرد.',{show_alert:true}));
  bot.action(/^admin:participants:page:(\d+)$/,async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});const [[searchState]]=await pool.execute("SELECT query_text FROM admin_search_sessions WHERE telegram_user_id=? AND step='participant_results'",[String(ctx.from.id)]);await ctx.answerCbQuery();return showParticipants(ctx,Number(ctx.match[1]),searchState?.query_text||'');});
  bot.action(/^admin:participant:view:(\d+)(?::(\d+))?$/,async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    await ctx.answerCbQuery();const id=Number(ctx.match[1]);
    const [[p]] = await pool.execute('SELECT id,telegram_user_id,telegram_username,full_name,phone,instagram_handle,status,created_at FROM participants WHERE id=?',[id]);
    if(!p)return respond(ctx,'شرکت‌کننده پیدا نشد.');
    await audit(ctx.from.id,'participant.viewed','participant',id);
    const [entries]=await pool.execute("SELECT c.id campaign_id,c.title,e.status entry_status,e.created_at,(SELECT COUNT(*) FROM campaign_codes cc WHERE cc.campaign_entry_id=e.id) code_count,(SELECT GROUP_CONCAT(cc.code ORDER BY cc.id SEPARATOR ', ') FROM campaign_codes cc WHERE cc.campaign_entry_id=e.id) codes FROM campaign_entries e JOIN campaigns c ON c.id=e.campaign_id WHERE e.participant_id=? ORDER BY e.id DESC LIMIT 30",[id]);
    const [orders]=await pool.execute("SELECT o.id,o.amount,o.requested_code_count,o.status,o.payment_reference,c.title campaign_title,o.created_at FROM payment_orders o JOIN campaign_entries e ON e.id=o.campaign_entry_id JOIN campaigns c ON c.id=e.campaign_id WHERE e.participant_id=? ORDER BY o.id DESC LIMIT 20",[id]);
    const status=p.status==='active'?'فعال':'مسدود';
    let message='👤 پروفایل شرکت‌کننده\nشناسه: '+p.id+'\nTelegram ID: '+p.telegram_user_id+'\nنام: '+p.full_name+'\nموبایل: '+p.phone+'\nاینستاگرام: @'+p.instagram_handle+'\nنام کاربری تلگرام: '+(p.telegram_username?'@'+p.telegram_username:'ندارد')+'\nوضعیت: '+status+'\nعضویت: '+formatTehranDateTime(p.created_at)+'\n\n🎁 سوابق کمپین:';
    message+='\n'+(entries.length?entries.map(x=>'#'+x.campaign_id+' '+x.title+' | '+x.entry_status+' | '+formatTehranDateTime(x.created_at)+' | '+x.code_count+' کد'+(x.codes?'\n'+x.codes:'')).join('\n'):'بدون سابقه');
    message+='\n\n🧾 سفارش‌ها:';
    message+='\n'+(orders.length?orders.map(x=>'#'+x.id+' '+x.campaign_title+' | '+formatTehranDateTime(x.created_at)+' | '+Number(x.requested_code_count||1)+' کد | '+Number(x.amount).toLocaleString('fa-IR')+' ریال | '+x.status+' | '+(x.payment_reference||'')).join('\n'):'بدون سفارش');
    const buttons=[];if(await hasPermission(ctx.from.id,'participant.manage')){const action=p.status==='active'?'block':'unblock';buttons.push([Markup.button.callback(p.status==='active'?'🚫 مسدودسازی':'✅ رفع مسدودی',`admin:participant:${action}:${id}:${Number(ctx.match[2])||0}:${p.status}`)]);}buttons.push([Markup.button.callback('↩️ بازگشت به فهرست شرکت‌کنندگان','admin:participants:page:'+(Number(ctx.match[2])||0))]);
    return respond(ctx,message,Markup.inlineKeyboard(buttons));
  });
  bot.action(/^admin:participant:(block|unblock):(\d+):(\d+):(active|blocked)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'participant.manage'))return deny(ctx);
    const id=Number(ctx.match[2]),action=ctx.match[1],page=Number(ctx.match[3])||0,expectedStatus=ctx.match[4],status=action==='block'?'blocked':'active';
    const c=await pool.getConnection();try{await c.beginTransaction();const [[p]]=await c.execute('SELECT id,status FROM participants WHERE id=? FOR UPDATE',[id]);if(!p){await c.rollback();return ctx.answerCbQuery('شرکت‌کننده پیدا نشد.',{show_alert:true});}if(p.status!==expectedStatus){await c.rollback();return ctx.answerCbQuery('وضعیت شرکت‌کننده از زمان نمایش این دکمه تغییر کرده است؛ پروفایل را تازه‌سازی کنید.',{show_alert:true});}if(p.status!==status){await c.execute('UPDATE participants SET status=? WHERE id=?',[status,id]);await c.execute('INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)',[String(ctx.from.id),'participant.'+action,'participant',id,JSON.stringify({from:p.status,to:status})]);}await c.commit();}catch(e){await c.rollback();throw e;}finally{c.release();}
    await ctx.answerCbQuery(action==='block'?'کاربر مسدود شد.':'مسدودی برداشته شد.');return respond(ctx,action==='block'?'حساب شرکت‌کننده مسدود شد.':'حساب شرکت‌کننده دوباره فعال شد.',Markup.inlineKeyboard([[Markup.button.callback('👤 مشاهده پروفایل','admin:participant:view:'+id+':'+page)],[Markup.button.callback('↩️ فهرست شرکت‌کنندگان','admin:participants:page:'+page)],[Markup.button.callback('🏠 مدیریت','admin:home')]]));
  });
  bot.action('admin:participants:export',async ctx=>{
    if(!await hasPermission(ctx.from.id,'participant.export'))return deny(ctx);
    await ctx.answerCbQuery('در حال آماده‌سازی خروجی...');
    const [rows]=await pool.execute('SELECT id,telegram_user_id,telegram_username,full_name,phone,instagram_handle,date_of_birth,national_id,status,created_at FROM participants ORDER BY id DESC LIMIT 10000');
    const columns=['id','telegram_user_id','telegram_username','full_name','phone','instagram_handle','date_of_birth','national_id','status','created_at'];
    const csv=toCsv(rows.map(row=>({...row,date_of_birth:formatTehranDate(row.date_of_birth),created_at:formatTehranDateTime(row.created_at)})),columns);
    await audit(ctx.from.id,'participants.exported','participants',null,{count:rows.length,limit:10000});
    return ctx.replyWithDocument({source:Buffer.from(csv,'utf8'),filename:'participants-export.csv'},{caption:`خروجی شرکت‌کنندگان: ${rows.length} رکورد (حداکثر ۱۰٬۰۰۰ رکورد)`});
  });
  bot.action('admin:support',async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});await ctx.answerCbQuery();return showSupportQueue(ctx,0,'all');});
  bot.action(/^admin:support:page:(all|new|in_progress|answered|closed):(\d+)$/,async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});await ctx.answerCbQuery();return showSupportQueue(ctx,Number(ctx.match[2]),ctx.match[1]);});
  bot.action(/^admin:support:filter:(all|new|in_progress|answered|closed)$/,async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});await ctx.answerCbQuery();return showSupportQueue(ctx,0,ctx.match[1]);});
  bot.action(/^admin:support:view:(\d+)$/,async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});await ctx.answerCbQuery();const id=Number(ctx.match[1]);const [[t]]=await pool.execute('SELECT t.*,p.full_name FROM support_tickets t JOIN participants p ON p.id=t.participant_id WHERE t.id=?',[id]);if(!t)return respond(ctx,'تیکت پیدا نشد.');await audit(ctx.from.id,'support_ticket.viewed','support_ticket',id);const [messages]=await pool.execute('SELECT sender_type,body,created_at FROM support_messages WHERE ticket_id=? ORDER BY id DESC LIMIT 12',[id]);const transcript=messages.reverse().map(m=>formatTehranDateTime(m.created_at)+' | '+(m.sender_type==='admin'?'اپراتور':m.sender_type==='system'?'سیستم':'مشتری')+': '+m.body).join('\n\n').slice(0,3000);const label={new:'جدید',in_progress:'در حال بررسی',answered:'پاسخ داده‌شده',closed:'بسته'}[t.status]||t.status;const priority={low:'کم',normal:'عادی',high:'زیاد',urgent:'فوری'}[t.priority]||t.priority;return respond(ctx,'🎫 تیکت '+t.ticket_number+'\nمشتری: '+t.full_name+'\nموضوع: '+t.category+'\nعنوان: '+t.subject+'\nوضعیت: '+label+'\nاولویت: '+priority+'\nمسئول: '+(t.assigned_admin_id||'تخصیص‌نیافته')+'\n\n'+(transcript||'بدون پیام'),Markup.inlineKeyboard([[Markup.button.callback('✍️ پاسخ به مشتری','admin:support:reply:'+id)],[Markup.button.callback('👤 تخصیص به من','admin:support:assign:'+id)],[Markup.button.callback(t.status==='closed'?'بازگشایی':'بستن تیکت','admin:support:status:'+id+':'+(t.status==='closed'?'new':'closed')+':'+t.status)],[Markup.button.callback('اولویت: زیاد','admin:support:priority:'+id+':high:'+t.priority),Markup.button.callback('اولویت: فوری','admin:support:priority:'+id+':urgent:'+t.priority)],[Markup.button.callback('↩️ صف تیکت‌ها','admin:support')]]));});
  bot.action(/^admin:support:assign:(\d+)$/,async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    const id=Number(ctx.match[1]),c=await pool.getConnection();
    try{
      await c.beginTransaction();
      const [[ticket]]=await c.execute('SELECT id,assigned_admin_id,status FROM support_tickets WHERE id=? FOR UPDATE',[id]);
      if(!ticket)throw new Error('تیکت پیدا نشد.');
      if(String(ticket.assigned_admin_id||'')!==String(ctx.from.id)||ticket.status==='new'){
        await c.execute("UPDATE support_tickets SET assigned_admin_id=?,status=IF(status='new','in_progress',status) WHERE id=?",[String(ctx.from.id),id]);
        await c.execute('INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',[String(ctx.from.id),getCorrelationId(),'support.assigned','support_ticket',id,JSON.stringify({previousAssignee:ticket.assigned_admin_id||null})]);
      }
      await c.commit();
    }catch(error){await c.rollback();return ctx.answerCbQuery(error.message||'تخصیص تیکت ناموفق بود.',{show_alert:true});}
    finally{c.release();}
    await ctx.answerCbQuery('تیکت به شما تخصیص یافت.');
    return respond(ctx,'تیکت به شما تخصیص یافت.',Markup.inlineKeyboard([[Markup.button.callback('مشاهده تیکت','admin:support:view:'+id)]]));
  });
  bot.action(/^admin:support:status:(\d+):(new|in_progress|answered|closed):(new|in_progress|answered|closed)$/,async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});const id=Number(ctx.match[1]),status=ctx.match[2],expectedStatus=ctx.match[3],c=await pool.getConnection();const labels={new:'جدید',in_progress:'در حال بررسی',answered:'پاسخ داده‌شده',closed:'بسته'};try{await c.beginTransaction();const [[ticket]]=await c.execute('SELECT t.ticket_number,t.status,p.telegram_user_id FROM support_tickets t JOIN participants p ON p.id=t.participant_id WHERE t.id=? FOR UPDATE',[id]);if(!ticket)throw new Error('تیکت پیدا نشد.');if(ticket.status!==expectedStatus)throw new Error('وضعیت تیکت از زمان نمایش این دکمه تغییر کرده است؛ فهرست را تازه‌سازی کنید.');if(ticket.status!==status){await c.execute('UPDATE support_tickets SET status=? WHERE id=?',[status,id]);await c.execute('INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)',[String(ctx.from.id),'support.status_changed','support_ticket',id,JSON.stringify({from:ticket.status,to:status})]);await enqueueTelegramNotification({chatId:ticket.telegram_user_id,text:'وضعیت تیکت '+ticket.ticket_number+' به «'+labels[status]+'» تغییر کرد.',executor:c});}await c.commit();}catch(e){await c.rollback();return ctx.answerCbQuery(e.message||'تغییر وضعیت ناموفق بود.',{show_alert:true});}finally{c.release();}await ctx.answerCbQuery('وضعیت تغییر کرد.');return respond(ctx,'وضعیت تیکت به‌روزرسانی شد.',Markup.inlineKeyboard([[Markup.button.callback('مشاهده تیکت','admin:support:view:'+id)],[Markup.button.callback('صف تیکت‌ها','admin:support')],[Markup.button.callback('مدیریت','admin:home')]]));});
  bot.action(/^admin:support:priority:(\d+):(low|normal|high|urgent):(low|normal|high|urgent)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'support.manage'))return deny(ctx);
    const id=Number(ctx.match[1]),priority=ctx.match[2],expectedPriority=ctx.match[3],c=await pool.getConnection();
    try{
      await c.beginTransaction();
      const [[ticket]]=await c.execute('SELECT id,priority FROM support_tickets WHERE id=? FOR UPDATE',[id]);
      if(!ticket)throw new Error('تیکت پیدا نشد.');
      if(ticket.priority!==expectedPriority)throw new Error('اولویت تیکت از زمان نمایش این دکمه تغییر کرده است؛ جزئیات تیکت را تازه‌سازی کنید.');
      if(ticket.priority!==priority){
        await c.execute('UPDATE support_tickets SET priority=? WHERE id=?',[priority,id]);
        await c.execute('INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',[String(ctx.from.id),getCorrelationId(),'support.priority_changed','support_ticket',id,JSON.stringify({from:ticket.priority,to:priority})]);
      }
      await c.commit();
    }catch(error){await c.rollback();return ctx.answerCbQuery(error.message||'تغییر اولویت ناموفق بود.',{show_alert:true});}
    finally{c.release();}
    await ctx.answerCbQuery('اولویت تغییر کرد.');
    return respond(ctx,'اولویت تیکت تغییر کرد.',Markup.inlineKeyboard([[Markup.button.callback('مشاهده تیکت','admin:support:view:'+id)],[Markup.button.callback('صف تیکت‌ها','admin:support')],[Markup.button.callback('مدیریت','admin:home')]]));
  });
  bot.action(/^admin:support:priority:(\d+):(low|normal|high|urgent)$/,async ctx=>ctx.answerCbQuery('این دکمه قدیمی است؛ اولویت فعلی تیکت تغییر نکرد.',{show_alert:true}));
  bot.action(/^admin:support:reply:(\d+)$/,async ctx=>{
    if(!await hasPermission(ctx.from.id,'support.reply'))return deny(ctx);
    const id=Number(ctx.match[1]),adminId=String(ctx.from.id),updateId=Number(ctx.update?.update_id);
    if(!Number.isSafeInteger(updateId))return ctx.answerCbQuery('شناسه پیام معتبر نیست؛ دوباره تلاش کنید.',{show_alert:true});
    const [rows]=await pool.execute("SELECT id FROM support_tickets WHERE id=? AND status<>'closed'",[id]);
    if(!rows.length)return ctx.answerCbQuery('تیکت بسته است یا وجود ندارد.',{show_alert:true});
    const c=await pool.getConnection();
    try{
      await c.beginTransaction();
      // Starting support reply is an explicit switch: cancel other pending admin text-entry flows.
      await clearAdminTextSessions({telegramUserId:adminId,keep:'support_sessions',executor:c});
      await c.execute("INSERT INTO support_sessions(telegram_user_id,step,ticket_id,last_update_id) VALUES(?,'admin_reply',?,?) ON DUPLICATE KEY UPDATE step='admin_reply',ticket_id=VALUES(ticket_id),category=NULL,last_update_id=VALUES(last_update_id),updated_at=CURRENT_TIMESTAMP",[adminId,id,updateId]);
      await c.commit();
    }catch(error){await c.rollback();throw error;}finally{c.release();}
    await ctx.answerCbQuery();
    return respond(ctx,'پاسخ خود را به مشتری در یک پیام ارسال کنید. نشست‌های متنی قبلی مدیریت لغو شدند.',Markup.inlineKeyboard([[Markup.button.callback('❌ لغو پاسخ','admin:support:reply:cancel:'+updateId)],[Markup.button.callback('↩️ مشاهده تیکت','admin:support:view:'+id)],[Markup.button.callback('🏠 مدیریت','admin:home')]]));
  });
  bot.action(/^admin:support:reply:cancel:(\d{1,16})$/,async ctx=>{if(!await hasPermission(ctx.from.id,'support.reply'))return deny(ctx);const expected=Number(ctx.match[1]),updateId=Number(ctx.update?.update_id);if(isStaleAdminReplyUpdate(updateId,expected))return ctx.answerCbQuery('این دکمه مربوط به پاسخ قبلی است.',{show_alert:true});const [deleted]=await pool.execute("DELETE FROM support_sessions WHERE telegram_user_id=? AND step='admin_reply' AND last_update_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id),expected]);if(!deleted.affectedRows)return ctx.answerCbQuery('نشست پاسخ تغییر کرده یا منقضی شده است؛ این دکمه اثری ندارد.',{show_alert:true});await ctx.answerCbQuery('پاسخ لغو شد.');return showSupportQueue(ctx,0,'all');});
  bot.action('admin:support:reply:cancel',async ctx=>ctx.answerCbQuery('این دکمه قدیمی است؛ نشست فعال تغییر نکرد.',{show_alert:true}));
  bot.action('admin:payments',async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    await ctx.answerCbQuery();
    return showManagedOrders(ctx,'all',0);
  });
  bot.action(/^admin:payments:status:(all|awaiting_receipt|under_review|approved|rejected|cancelled|expired)$/,async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    await ctx.answerCbQuery();return showManagedOrders(ctx,ctx.match[1],0);
  });
  bot.action(/^admin:payments:page:(all|awaiting_receipt|under_review|approved|rejected|cancelled|expired):(\d+)$/,async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    await ctx.answerCbQuery();return showManagedOrders(ctx,ctx.match[1],Number(ctx.match[2]));
  });
  bot.action(/^admin:payment:order:(\d+)$/,async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    await ctx.answerCbQuery();return showManagedOrderDetail(ctx,Number(ctx.match[1]));
  });
  bot.action('admin:payment:search',async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    await clearAdminTextSessions({telegramUserId:ctx.from.id,keep:'payment_admin_sessions'});
    const updateId=Number(ctx.update?.update_id);if(!Number.isSafeInteger(updateId))return ctx.answerCbQuery('شناسه پیام معتبر نیست؛ دوباره تلاش کنید.',{show_alert:true});
    await pool.execute("INSERT INTO payment_admin_sessions(telegram_user_id,step,status_filter,last_update_id) VALUES(?,'search_order','all',?) ON DUPLICATE KEY UPDATE step=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),VALUES(step),step),status_filter=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),'all',status_filter),created_at=IF(VALUES(last_update_id)>COALESCE(last_update_id,-1),CURRENT_TIMESTAMP,created_at),last_update_id=GREATEST(COALESCE(last_update_id,-1),VALUES(last_update_id))",[String(ctx.from.id),updateId]);
    await ctx.answerCbQuery();return respond(ctx,'شناسه سفارش، شناسه پرداخت (ISTPAY-...)، Telegram ID یا شماره موبایل را ارسال کنید.');
  });
  bot.action('admin:payment:export',async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    await ctx.answerCbQuery('در حال ساخت خروجی...');
    const rows=await exportManagedOrders({limit:10000});
    const columns=['id','payment_reference','requested_code_count','amount','currency','status','campaign_id','campaign_title','created_at','expires_at','approved_at'];
    await audit(ctx.from.id,'payment.orders_exported','payment_order',null,{count:rows.length,limit:10000});
    return ctx.replyWithDocument({source:Buffer.from(toCsv(rows.map(row=>({...row,created_at:formatTehranDateTime(row.created_at),expires_at:formatTehranDateTime(row.expires_at),approved_at:formatTehranDateTime(row.approved_at)})),columns),'utf8'),filename:'payment-orders.csv'},{caption:'گزارش سفارش‌ها؛ حداکثر ۱۰٬۰۰۰ سفارش اخیر. مبلغ‌ها به واحد ریال هستند.'});
  });
  bot.action('admin:payment-settings',async ctx=>{if(!await isAdmin(ctx))return deny(ctx);await clearWizard(ctx.from.id);await pool.execute('DELETE FROM payment_card_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);await ctx.answerCbQuery();return showPaymentCards(ctx);});
  bot.action('admin:payment-cards',async ctx=>{if(!await isAdmin(ctx))return deny(ctx);await clearWizard(ctx.from.id);await pool.execute('DELETE FROM payment_card_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);await ctx.answerCbQuery();return showPaymentCards(ctx);});
  bot.action('admin:payment-card:add',async ctx=>{
    if(!await isAdmin(ctx))return deny(ctx);
    await beginPaymentCardSession(ctx,'bank_name',null,{});
    await ctx.answerCbQuery();
    return showPaymentCardInput(ctx,false);
  });
  bot.action(/^admin:payment-card:view:(\d+)$/,async ctx=>{
    if(!await isAdmin(ctx))return deny(ctx);
    const card=await getPaymentCard(Number(ctx.match[1]));
    if(!card)return ctx.answerCbQuery('کارت پیدا نشد.',{show_alert:true});
    await ctx.answerCbQuery();
    const status=Number(card.is_active)?'فعال':'غیرفعال';
    const text='💳 جزئیات کارت #'+card.id+'\nبانک: '+card.bank_name+'\nشماره کارت: '+card.card_number+'\nصاحب کارت: '+card.card_holder+'\nتصویر کارت: '+(card.poster_file_id?'ثبت شده':'ثبت نشده')+'\nوضعیت: '+status+'\nپیش‌فرض: '+(Number(card.is_default)?'بله':'خیر')+'\nتوضیحات: '+(card.instructions||'—');
    const buttons=[];
    buttons.push([Markup.button.callback('✏️ ویرایش','admin:payment-card:edit:'+card.id)]);
    if(Number(card.is_active)&&!Number(card.is_default))buttons.push([Markup.button.callback('⭐ انتخاب به‌عنوان پیش‌فرض','admin:payment-card:default:'+card.id)]);
    if(!Number(card.is_active))buttons.push([Markup.button.callback('🟢 فعال‌سازی','admin:payment-card:activate:'+card.id)]);
    else buttons.push([Markup.button.callback('⚫ غیرفعال‌سازی','admin:payment-card:deactivate:'+card.id)]);
    buttons.push([Markup.button.callback('↩️ فهرست کارت‌ها','admin:payment-cards')]);
    return respond(ctx,text,Markup.inlineKeyboard(buttons));
  });
  bot.action(/^admin:payment-card:edit:(\d+)$/,async ctx=>{
    if(!await isAdmin(ctx))return deny(ctx);
    const card=await getPaymentCard(Number(ctx.match[1]));
    if(!card)return ctx.answerCbQuery('کارت پیدا نشد.',{show_alert:true});
    await beginPaymentCardSession(ctx,'bank_name',card.id,{bankName:card.bank_name,cardNumber:card.card_number,cardHolder:card.card_holder,instructions:card.instructions||'',posterFileId:card.poster_file_id||null});
    await ctx.answerCbQuery();
    return showPaymentCardInput(ctx,true);
  });
  bot.action(/^admin:payment-card:default:(\d+)$/,async ctx=>{
    if(!await isAdmin(ctx))return deny(ctx);
    try{await setDefaultPaymentCard(Number(ctx.match[1]),ctx.from.id);}
    catch(e){return ctx.answerCbQuery(e.message||'تغییر کارت پیش‌فرض ناموفق بود.',{show_alert:true});}
    await ctx.answerCbQuery('کارت پیش‌فرض تغییر کرد.');
    return showPaymentCards(ctx);
  });
  bot.action(/^admin:payment-card:(activate|deactivate):(\d+)$/,async ctx=>{
    if(!await isAdmin(ctx))return deny(ctx);
    const active=ctx.match[1]==='activate',id=Number(ctx.match[2]);
    try{await setPaymentCardActive(id,active,ctx.from.id);}
    catch(e){return ctx.answerCbQuery(e.message||'تغییر وضعیت کارت ناموفق بود.',{show_alert:true});}
    await ctx.answerCbQuery(active?'کارت فعال شد.':'کارت غیرفعال شد.');
    return showPaymentCards(ctx);
  });
  bot.action(/^admin:payment-card:cancel:(\d{1,16})$/,async ctx=>{
    if(!await isAdmin(ctx))return deny(ctx);
    const expected=Number(ctx.match[1]),updateId=Number(ctx.update?.update_id);
    if(isStaleAdminReplyUpdate(updateId,expected))return ctx.answerCbQuery('این دکمه مربوط به مرحله قبلی ثبت کارت است.',{show_alert:true});
    const [deleted]=await pool.execute('DELETE FROM payment_card_admin_sessions WHERE telegram_user_id=? AND last_update_id=? AND updated_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(ctx.from.id),expected]);
    if(!deleted.affectedRows)return ctx.answerCbQuery('مرحله ثبت کارت تغییر کرده یا منقضی شده است؛ این دکمه اثری ندارد.',{show_alert:true});
    await ctx.answerCbQuery('فرایند لغو شد.');
    return showPaymentCards(ctx);
  });
  bot.action('admin:payment-card:cancel',async ctx=>ctx.answerCbQuery('این دکمه قدیمی است؛ نشست فعال تغییر نکرد.',{show_alert:true}));

  bot.action('admin:stats',async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});await ctx.answerCbQuery();return respond(ctx,'گزارش‌ها و عملکرد مالی',Markup.inlineKeyboard([[Markup.button.callback('مشاهده گزارش جامع','admin:reports')],[Markup.button.callback('بازگشت','admin:home')]]));});
  bot.action('admin:reports',async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    await ctx.answerCbQuery();
    const r=await getManagementReport();
    const n=v=>Number(v||0).toLocaleString('fa-IR');
    const msg='📊 گزارش مدیریتی ربات\n\n👥 کاربران\nکل کاربران: '+n(r.users.total)+'\nفعال: '+n(r.users.active)+' | مسدود: '+n(r.users.blocked)+'\nکاربران جدید ۳۰ روز اخیر: '+n(r.newUsers.new_users_30d)+'\n\n🎯 کمپین‌ها\nکل: '+n(r.campaigns.total)+'\nفعال: '+n(r.campaigns.open_count)+' | پیش‌نویس: '+n(r.campaigns.draft_count)+' | بسته: '+n(r.campaigns.closed_count)+'\n\n🎟 شرکت‌کنندگان\nکل ورودی‌ها: '+n(r.entries.total)+'\nواجد شرایط: '+n(r.entries.eligible)+' | منتظر پرداخت: '+n(r.entries.pending_payment)+' | لغوشده: '+n(r.entries.cancelled)+'\n\n💳 امور مالی\nکل سفارش‌ها: '+n(r.payments.total)+'\nپرداخت تأییدشده: '+n(r.payments.approved_count)+' | در انتظار رسید/بررسی: '+n(r.payments.pending_count)+' | ردشده: '+n(r.payments.rejected_count)+'\nدرآمد تأییدشده: '+n(r.payments.revenue)+' ریال\nمبالغ سفارش‌های باز: '+n(r.payments.pending_amount)+' ریال\nدرآمد ۳۰ روز اخیر بر اساس تاریخ تأیید پرداخت: '+n(r.recent.revenue_30d)+' ریال\n\n🧾 رسیدها\nکل: '+n(r.receipts.total)+' | بررسی‌نشده: '+n(r.receipts.submitted)+' | تأیید: '+n(r.receipts.approved)+' | رد: '+n(r.receipts.rejected);
    const top=r.topCampaigns.length?r.topCampaigns.map((c,i)=>(i+1)+'. '+c.title+' | ورودی: '+n(c.entries)+' | تأیید پرداخت: '+n(c.paid_orders)+' | درآمد: '+n(c.revenue)+' ریال').join('\n'):'هنوز کمپینی ثبت نشده است.';
    return respond(ctx,msg+'\n\n🏆 ۱۰ کمپین برتر بر اساس درآمد\n'+top,Markup.inlineKeyboard([[Markup.button.callback('📥 خروجی CSV کمپین‌ها','admin:report:export')],[Markup.button.callback('↩️ بازگشت','admin:home')]]));
  });
  bot.action('admin:report:export',async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    await ctx.answerCbQuery('در حال ساخت گزارش...');
    const report=await getManagementReport();
    const rows=reportRows(report);
    const columns=['campaign_id','title','status','type','entry_price','entries','eligible','approved_orders','revenue_irr'];
    const csv=toCsv(rows,columns);
    await audit(ctx.from.id,'report.export_generated','management_report',null,{rowCount:rows.length,columns});
    return ctx.replyWithDocument({source:Buffer.from(csv,'utf8'),filename:'campaign-financial-report.csv'},{caption:'گزارش کمپین‌ها؛ درآمد فقط شامل سفارش‌های تأییدشده است. مبلغ‌ها به ریال هستند.',reply_markup:{inline_keyboard:[[{text:'📊 بازگشت به گزارش‌ها',callback_data:'admin:reports'}],[{text:'🏠 مدیریت',callback_data:'admin:home'}]]}});
  });
  bot.on('photo',async(ctx,next)=>{
    if(!await isAdmin(ctx))return next();
    if(await hasPermission(ctx.from.id,'*')){
      const [[session]]=await pool.execute('SELECT setting_key,input_type,last_update_id,updated_at FROM bot_settings_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
      if(session){
        if(isExpiredAdminWizardSession(session.updated_at)){await pool.execute('DELETE FROM bot_settings_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);return respond(ctx,'نشست تنظیمات منقضی شد؛ دوباره شروع کنید.');}
        if(session.input_type==='photo')return completeBotSettingsInput(ctx,'photo',ctx.message.photo.at(-1).file_id);
        return respond(ctx,'در حال حاضر منتظر دریافت متن تنظیمات هستیم؛ عکس کمپین را بعد از پایان این مرحله ارسال کنید.');
      }
    }
    const [[cardSession]]=await pool.execute('SELECT step,card_id,payload,last_update_id,updated_at FROM payment_card_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
    if(cardSession?.step==='poster'){
      if(isExpiredAdminWizardSession(cardSession.updated_at)){await pool.execute('DELETE FROM payment_card_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);return respond(ctx,'نشست مدیریت کارت منقضی شد؛ از فهرست کارت‌ها دوباره شروع کنید.');}
      if(isOlderAdminWizardReplay(ctx,{lastUpdateId:cardSession.last_update_id===null?null:Number(cardSession.last_update_id)}))return respond(ctx,'این عکس مربوط به مرحله قبلی است؛ لطفاً تصویر را دوباره در مرحله فعلی ارسال کنید.');
      const payload=typeof cardSession.payload==='string'?JSON.parse(cardSession.payload):cardSession.payload;
      payload.posterFileId=ctx.message.photo.at(-1).file_id;
      try{return await finishPaymentCardSession(ctx,'poster',cardSession.card_id,payload);}
      catch(error){return respond(ctx,error.message||'ذخیره تصویر کارت ناموفق بود.');}
    }
    const wizard=await getWizard(ctx.from.id);if(wizard?.expired)return respond(ctx,'فرایند مدیریت پس از ۲۴ ساعت عدم فعالیت منقضی شد؛ از پنل مدیریت دوباره شروع کنید.');if(!wizard||wizard.step!=='poster')return next();if(isOlderAdminWizardReplay(ctx,wizard))return respond(ctx,'این پیام قبلاً پردازش شده است. لطفاً مرحله فعلی را ادامه دهید.');const photo=ctx.message.photo.at(-1);wizard.payload.posterFileId=photo.file_id;await advanceWizard(ctx.from.id,wizard,'prize_title',wizard.payload,ctx.update.update_id);return respond(ctx,'پوستر دریافت شد. نام جایزه را وارد کنید (برای نداشتن جایزه «-»).');});
  bot.on('text',async(ctx,next)=>{
    if(!await isAdmin(ctx))return next();
    if(await hasPermission(ctx.from.id,'*')){
      const [[session]]=await pool.execute('SELECT setting_key,input_type,last_update_id,updated_at FROM bot_settings_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
      if(session){
        const raw=ctx.message.text.trim();
        if(/^\/cancel(?:@\w+)?$/i.test(raw)){await pool.execute('DELETE FROM bot_settings_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);return respond(ctx,'مرحله تنظیمات لغو شد.');}
        if(isTelegramCommandText(raw))return next();
        if(isExpiredAdminWizardSession(session.updated_at)){await pool.execute('DELETE FROM bot_settings_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);return respond(ctx,'نشست تنظیمات منقضی شد؛ دوباره شروع کنید.');}
        if(session.input_type==='photo')return respond(ctx,'برای این مرحله باید عکس ارسال کنید.');
        const value=raw==='-'&&session.setting_key.endsWith('_caption')?'':raw;
        return completeBotSettingsInput(ctx,'text',value);
      }
    }
    if(isConfiguredSystemOwner(ctx.from.id)){const [pending]=await pool.execute('SELECT role,last_update_id FROM admin_role_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);if(pending[0]){if(isTelegramCommandText(ctx.message.text))return next();const updateId=Number(ctx.update?.update_id);if(isStaleAdminReplyUpdate(updateId,pending[0].last_update_id))return respond(ctx,'این پیام پیش از شروع نشست فعلی ارسال شده یا قبلاً پردازش شده است؛ شناسه مدیر را دوباره ارسال کنید.');const target=ctx.message.text.trim();if(!/^\d{5,20}$/.test(target))return respond(ctx,'شناسه تلگرام باید عددی و معتبر باشد.');if(isConfiguredSystemOwner(target))return respond(ctx,'این شناسه مالک سیستمی تنظیم‌شده در محیط است و از این بخش قابل تغییر نیست.');let assignment;try{assignment=await assignAdminRoleFromSession({actorId:ctx.from.id,targetId:target,updateId});}catch(error){return respond(ctx,error.message||'ثبت دسترسی مدیر ناموفق بود.');}if(assignment.expired)return respond(ctx,'نشست افزودن مدیر پس از ۲۴ ساعت منقضی شد؛ از بخش افزودن مدیر دوباره شروع کنید.');const status=assignment.isActive===0?'نقش مدیر ثبت شد، اما حساب غیرفعال باقی ماند. برای فعال‌سازی از فهرست مدیران اقدام کنید.':'دسترسی مدیر ثبت شد: '+target;return respond(ctx,status,Markup.inlineKeyboard([[Markup.button.callback('مدیریت مدیران','admin:roles')]]));}}
    const [[participantSearch]]=await pool.execute("SELECT step,last_update_id FROM admin_search_sessions WHERE telegram_user_id=? AND step='participant' AND created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id)]);
    if(participantSearch){
      const updateId=Number(ctx.update?.update_id);
      if(isStaleAdminReplyUpdate(updateId,participantSearch.last_update_id))return respond(ctx,'این پیام قدیمی یا تکراری است و به جست‌وجوی فعلی تعلق ندارد. جست‌وجو را دوباره آغاز کنید.');
      const raw=ctx.message.text.trim();
      if(/^\/cancel(?:@\w+)?$/i.test(raw)){
        await pool.execute("DELETE FROM admin_search_sessions WHERE telegram_user_id=? AND step IN ('participant','participant_results')",[String(ctx.from.id)]);
        return showParticipants(ctx,0);
      }
      if(isTelegramCommandText(raw))return next();
      const query=raw.slice(0,100);
      if(!query){
        const [consumed]=await pool.execute("UPDATE admin_search_sessions SET last_update_id=? WHERE telegram_user_id=? AND step='participant' AND last_update_id=?",[updateId,String(ctx.from.id),participantSearch.last_update_id]);
        if(!consumed.affectedRows)return respond(ctx,'این پیام قدیمی یا تکراری است. جست‌وجو را دوباره آغاز کنید.');
        return respond(ctx,'عبارت جست‌وجو خالی است. دوباره ارسال کنید.');
      }
      const [advanced]=await pool.execute("UPDATE admin_search_sessions SET step='participant_results',campaign_id=NULL,query_text=?,last_update_id=? WHERE telegram_user_id=? AND step='participant' AND last_update_id=?",[query,updateId,String(ctx.from.id),participantSearch.last_update_id]);
      if(!advanced.affectedRows)return respond(ctx,'این پیام قدیمی یا تکراری است. جست‌وجو را دوباره آغاز کنید.');
      return showParticipants(ctx,0,query);
    }
    const [[codeSearch]]=await pool.execute("SELECT step,campaign_id,last_update_id FROM admin_search_sessions WHERE telegram_user_id=? AND step='campaign_code' AND created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id)]);
    if(codeSearch){
      const updateId=Number(ctx.update?.update_id);
      if(isStaleAdminReplyUpdate(updateId,codeSearch.last_update_id))return respond(ctx,'این پیام قدیمی یا تکراری است و به جست‌وجوی فعلی تعلق ندارد. جست‌وجو را دوباره آغاز کنید.');
      const query=ctx.message.text.trim().slice(0,100);
      const [consumed]=await pool.execute("DELETE FROM admin_search_sessions WHERE telegram_user_id=? AND step='campaign_code' AND last_update_id=?",[String(ctx.from.id),codeSearch.last_update_id]);
      if(!consumed.affectedRows)return respond(ctx,'این پیام قدیمی یا تکراری است. جست‌وجو را دوباره آغاز کنید.');
      if(!query||query.startsWith('/'))return respond(ctx,'عبارت جست‌وجو معتبر نیست.');
      const like='%'+query.split('!').join('!!').split('%').join('!%').split('_').join('!_')+'%';
      const contactLookup=await hasPermission(ctx.from.id,'*');
      const [rows]=contactLookup
        ?await pool.execute("SELECT cc.code,cc.sequence_number,cc.status code_status,e.status entry_status,p.telegram_user_id,p.full_name,p.phone,p.instagram_handle FROM campaign_codes cc JOIN campaign_entries e ON e.id=cc.campaign_entry_id JOIN participants p ON p.id=e.participant_id WHERE cc.campaign_id=? AND (cc.code LIKE ? ESCAPE '!' OR CAST(p.telegram_user_id AS CHAR)=? OR p.phone LIKE ? ESCAPE '!') ORDER BY cc.sequence_number IS NULL,cc.sequence_number,cc.id LIMIT 30",[codeSearch.campaign_id,like,query,like])
        :await pool.execute("SELECT cc.code,cc.sequence_number,cc.status code_status,e.status entry_status,p.full_name FROM campaign_codes cc JOIN campaign_entries e ON e.id=cc.campaign_entry_id JOIN participants p ON p.id=e.participant_id WHERE cc.campaign_id=? AND cc.code LIKE ? ESCAPE '!' ORDER BY cc.sequence_number IS NULL,cc.sequence_number,cc.id LIMIT 30",[codeSearch.campaign_id,like]);
      if(!rows.length)return respond(ctx,'کدی با این مشخصات در این کمپین پیدا نشد.');
      const message=contactLookup
        ?rows.map(x=>x.code+' | '+x.full_name+' | '+x.phone+' | '+x.telegram_user_id+' | '+x.code_status+' | '+x.entry_status).join('\n')
        :rows.map(x=>x.code+' | '+x.full_name+' | '+x.code_status+' | '+x.entry_status).join('\n');
      return respond(ctx,'نتایج جست‌وجو (حداکثر ۳۰ مورد):\n'+message);
    }
    const [paymentSearch]=await pool.execute("SELECT step,last_update_id FROM payment_admin_sessions WHERE telegram_user_id=? AND step='search_order' AND created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",[String(ctx.from.id)]);
    if(paymentSearch[0]){const updateId=Number(ctx.update?.update_id);if(isStaleAdminReplyUpdate(updateId,paymentSearch[0].last_update_id))return respond(ctx,'این پیام قدیمی یا تکراری است و به جست‌وجوی فعلی تعلق ندارد. جست‌وجو را دوباره آغاز کنید.');const query=ctx.message.text.trim();const [consumed]=await pool.execute("DELETE FROM payment_admin_sessions WHERE telegram_user_id=? AND step='search_order' AND last_update_id=?",[String(ctx.from.id),paymentSearch[0].last_update_id]);if(!consumed.affectedRows)return respond(ctx,'این پیام قدیمی یا تکراری است. جست‌وجو را دوباره آغاز کنید.');if(!query||isTelegramCommandText(query))return respond(ctx,'شناسه سفارش یا عبارت جست‌وجو معتبر نیست.');const rows=await searchManagedOrders(query);await audit(ctx.from.id,'payment.orders_searched','payment_order',null,{queryLength:query.length,resultCount:rows.length});if(!rows.length)return respond(ctx,'سفارشی با این مشخصات پیدا نشد.');const kb=rows.map(o=>[Markup.button.callback('#'+o.id+' | '+o.payment_reference+' | '+Number(o.requested_code_count||1)+' کد | '+o.full_name,'admin:payment:order:'+o.id)]);kb.push([Markup.button.callback('بازگشت به مرکز پرداخت','admin:payments')]);return respond(ctx,'نتایج جست‌وجوی سفارش: '+rows.length,Markup.inlineKeyboard(kb));}
    const [[cardSession]]=await pool.execute('SELECT step,card_id,payload,last_update_id,updated_at FROM payment_card_admin_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
    if(cardSession&&isExpiredAdminWizardSession(cardSession.updated_at)){
      await pool.execute('DELETE FROM payment_card_admin_sessions WHERE telegram_user_id=? AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)',[String(ctx.from.id)]);
      return respond(ctx,'نشست مدیریت کارت پس از ۲۴ ساعت عدم فعالیت منقضی شد؛ برای ادامه دوباره از فهرست کارت‌ها شروع کنید.',Markup.inlineKeyboard([[Markup.button.callback('فهرست کارت‌ها','admin:payment-cards')]]));
    }
    if(cardSession){
      if(isOlderAdminWizardReplay(ctx,{lastUpdateId:cardSession.last_update_id===null?null:Number(cardSession.last_update_id)}))return respond(ctx,'این پیام قبلاً پردازش شده است. لطفاً مرحله فعلی را ادامه دهید.');
      if(cardSession.step==='saving')return respond(ctx,'ذخیره کارت در مرحله قبل آغاز شده اما نتیجه نهایی ثبت نشده است. ابتدا فهرست کارت‌ها را بررسی کنید؛ در صورت نیاز، نشست را لغو و دوباره شروع کنید.',Markup.inlineKeyboard([[Markup.button.callback('بررسی فهرست کارت‌ها','admin:payment-cards')],[Markup.button.callback('لغو نشست کارت','admin:payment-card:cancel:'+cardSession.last_update_id)]]));
      const payload=typeof cardSession.payload==='string'?JSON.parse(cardSession.payload):cardSession.payload;
      const value=ctx.message.text.trim();
      if(value.startsWith('/')&&cardSession.step!=='poster')return respond(ctx,'برای ادامه اطلاعات کارت را وارد کنید یا دکمه لغو را بزنید.');
      if(cardSession.step==='bank_name'){
        if(value.length<2||value.length>80)return respond(ctx,'نام بانک باید بین ۲ تا ۸۰ نویسه باشد.');
        payload.bankName=value;
        await advancePaymentCardSession(ctx,'bank_name','card_number',payload);
        return respond(ctx,'مرحله ۲ از ۴: شماره کارت ۱۶ رقمی را ارسال کنید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:payment-card:cancel:'+ctx.update.update_id)]]));
      }
      if(cardSession.step==='card_number'){
        try{payload.cardNumber=normalizeCardNumber(value);}catch(e){return respond(ctx,e.message);}
        await advancePaymentCardSession(ctx,'card_number','card_holder',payload);
        return respond(ctx,'مرحله ۳ از ۴: نام و نام خانوادگی صاحب کارت را ارسال کنید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:payment-card:cancel:'+ctx.update.update_id)]]));
      }
      if(cardSession.step==='card_holder'){
        if(value.length<3||value.length>120)return respond(ctx,'نام صاحب کارت باید بین ۳ تا ۱۲۰ نویسه باشد.');
        payload.cardHolder=value;
        await advancePaymentCardSession(ctx,'card_holder','instructions',payload);
        return respond(ctx,'مرحله ۴ از ۴: توضیحات پرداخت را ارسال کنید؛ اگر توضیحی ندارید «-» بفرستید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:payment-card:cancel:'+ctx.update.update_id)]]));
      }
      if(cardSession.step==='instructions'){
        if(value.length>500)return respond(ctx,'توضیحات حداکثر ۵۰۰ نویسه باشد.');
        payload.instructions=value==='-'?'':value;
        await advancePaymentCardSession(ctx,'instructions','poster',payload);
        return respond(ctx,'🖼 مرحله اختیاری تصویر کارت بانکی\nعکس کارت را ارسال کنید تا هنگام پرداخت برای کاربر نمایش داده شود. پیش از ارسال، CVV2 و تاریخ انقضا را بپوشانید.\nاگر نمی‌خواهید تصویر جدید بگذارید، /skip را بفرستید؛ در ویرایش، تصویر فعلی حفظ می‌شود.\nبرای حذف تصویر قبلی، /remove را بفرستید.',Markup.inlineKeyboard([[Markup.button.callback('✖️ لغو','admin:payment-card:cancel:'+ctx.update.update_id)]]));
      }
      if(cardSession.step==='poster'){
        if(/^\/skip(?:@\w+)?$/i.test(value)){
          try{return await finishPaymentCardSession(ctx,'poster',cardSession.card_id,payload);}
          catch(e){return respond(ctx,e.message||'ذخیره کارت ناموفق بود.');}
        }
        if(/^\/remove(?:@\w+)?$/i.test(value)){
          payload.posterFileId=null;
          try{return await finishPaymentCardSession(ctx,'poster',cardSession.card_id,payload);}
          catch(e){return respond(ctx,e.message||'ذخیره کارت ناموفق بود.');}
        }
        return respond(ctx,'در این مرحله عکس کارت را ارسال کنید یا برای ردکردن تصویر /skip را بفرستید.');
      }
      return respond(ctx,'مرحله ثبت کارت معتبر نیست؛ فرایند را لغو و دوباره شروع کنید.');
    }
    const wizard=await getWizard(ctx.from.id);
    if(wizard?.expired)return respond(ctx,'فرایند مدیریت پس از ۲۴ ساعت عدم فعالیت منقضی شد؛ از پنل مدیریت دوباره شروع کنید.');
    const [supportRows]=await pool.execute("SELECT step,ticket_id,last_update_id,updated_at FROM support_sessions WHERE telegram_user_id=? AND step='admin_reply'",[String(ctx.from.id)]);
    if(supportRows[0]){
      const ticketId=supportRows[0].ticket_id,updateId=Number(ctx.update?.update_id),body=ctx.message.text.trim();
      if(!Number.isSafeInteger(updateId))return respond(ctx,'شناسه پیام معتبر نیست؛ دوباره تلاش کنید.');
      const c=await pool.getConnection();let chatId;
      try{
        await c.beginTransaction();
        const [[lockedSession]]=await c.execute("SELECT step,ticket_id,last_update_id,updated_at FROM support_sessions WHERE telegram_user_id=? AND step='admin_reply' FOR UPDATE",[String(ctx.from.id)]);
        if(!lockedSession||lockedSession.step!=='admin_reply'||Number(lockedSession.ticket_id)!==Number(ticketId))throw new Error('نشست پاسخ‌گویی تغییر کرده است؛ تیکت را دوباره باز کنید.');
        if(isExpiredAdminWizardSession(lockedSession.updated_at)){
          await c.execute("DELETE FROM support_sessions WHERE telegram_user_id=? AND step='admin_reply'",[String(ctx.from.id)]);
          await c.commit();
          return respond(ctx,'نشست پاسخ‌گویی پشتیبانی پس از ۲۴ ساعت منقضی شد؛ تیکت را دوباره باز کنید.');
        }
        if(isStaleAdminReplyUpdate(updateId,lockedSession.last_update_id)){
          await c.rollback();
          return respond(ctx,'این پیام قدیمی یا تکراری است و به‌عنوان پاسخ ثبت نشد.');
        }
        if(!body||body.startsWith('/')||body.length>4000){
          await c.execute("UPDATE support_sessions SET last_update_id=? WHERE telegram_user_id=? AND step='admin_reply'",[updateId,String(ctx.from.id)]);
          await c.commit();
          return respond(ctx,!body||body.startsWith('/')?'متن پاسخ را ارسال کنید؛ پیام فرمان یا خالی پذیرفته نمی‌شود.':'پاسخ حداکثر ۴۰۰۰ نویسه باشد.');
        }
        const [[t]]=await c.execute("SELECT t.id,t.ticket_number,t.status,p.telegram_user_id FROM support_tickets t JOIN participants p ON p.id=t.participant_id WHERE t.id=? FOR UPDATE",[ticketId]);
        if(!t||t.status==='closed')throw new Error('تیکت بسته شده یا وجود ندارد.');
        chatId=String(t.telegram_user_id);
        await c.execute("INSERT INTO support_messages(ticket_id,sender_type,sender_telegram_id,body) VALUES(?,'admin',?,?)",[ticketId,String(ctx.from.id),body]);
        await c.execute("UPDATE support_tickets SET status='answered',last_message_at=UTC_TIMESTAMP() WHERE id=?",[ticketId]);
        await c.execute('DELETE FROM support_sessions WHERE telegram_user_id=?',[String(ctx.from.id)]);
        await enqueueTelegramNotification({chatId,text:'پاسخ پشتیبانی برای تیکت شما:\n'+body,executor:c});
        await c.commit();
      }catch(e){await c.rollback();throw e;}finally{c.release();}
      return respond(ctx,'پاسخ ثبت شد و برای مشتری ارسال شد.',Markup.inlineKeyboard([[Markup.button.callback('مشاهده تیکت','admin:support:view:'+ticketId)]]));
    }
    if(!wizard)return next();
    if(isOlderAdminWizardReplay(ctx,wizard))return respond(ctx,'این پیام قبلاً پردازش شده است. لطفاً مرحله فعلی را ادامه دهید.');
    if(wizard.step==='draw_publication_reference'){
      const reference=ctx.message.text.trim();
      if(!isValidPublicationReference(reference))return respond(ctx,'لینک معتبر HTTPS بدون نام کاربری یا رمز و حداکثر ۵۰۰ نویسه ارسال کنید.');
      const [[draw]]=await pool.execute("SELECT id,status,commitment_published_at FROM campaign_draws WHERE id=?",[wizard.payload.drawId]);
      if(!draw||draw.status!=='prepared'||draw.commitment_published_at){await clearWizard(ctx.from.id);return respond(ctx,'قرعه‌کشی دیگر در وضعیت ثبت انتشار نیست.');}
      await advanceWizard(ctx.from.id,wizard,'draw_publication_confirm',{drawId:Number(draw.id),reference},ctx.update.update_id);
      return respond(ctx,'لطفاً تأیید کنید که این لینک، محل انتشار عمومی Commitment و Hash نامزدهاست. سامانه صحت یا عمومی‌بودن محتوای لینک را مستقلاً بررسی نمی‌کند.',Markup.inlineKeyboard([[Markup.button.callback('تأیید ثبت لینک انتشار','admin:campaign:draw:publication-confirm:'+draw.id+':'+ctx.update.update_id)],[Markup.button.callback('لغو','admin:draw:cancel:'+draw.id+':'+ctx.update.update_id)]]));
    }
    const value=ctx.message.text.trim();const p=wizard.payload;
    if(wizard.step==='campaign_edit_value'){
      const fields={title:'title',description:'description',prize_title:'prize_title',prize_description:'prize_description',terms:'terms',entry_price:'entry_price',capacity:'capacity',codes_per_entry:'codes_per_entry',starts_at:'starts_at',ends_at:'ends_at',draw_at:'draw_at'};
      const column=fields[p.field];if(!column)return respond(ctx,'درخواست ویرایش معتبر نیست.');
      let nextValue=value;
      if(['description','prize_title','prize_description','terms'].includes(column)&&value==='-')nextValue=null;
      if(column==='title'&&(value.length<3||value.length>180))return respond(ctx,'عنوان باید بین ۳ تا ۱۸۰ نویسه باشد.');
      if(column==='description'&&value.length>3000)return respond(ctx,'توضیحات حداکثر ۳۰۰۰ نویسه باشد.');
      if(column==='prize_title'&&value.length>180)return respond(ctx,'نام جایزه حداکثر ۱۸۰ نویسه باشد.');
      if(column==='prize_description'&&value.length>2000)return respond(ctx,'توضیح جایزه حداکثر ۲۰۰۰ نویسه باشد.');
      if(column==='terms'&&value.length>8000)return respond(ctx,'قوانین حداکثر ۸۰۰۰ نویسه باشد.');
      if(['starts_at','ends_at','draw_at'].includes(column)){if(value==='-')nextValue=null;else{try{nextValue=parseJalaliDateTime(value);}catch(error){return respond(ctx,error.message+' یا «-» بفرستید.');}}}
            if(column==='entry_price'){if(!/^\d+$/.test(value)||Number(value)<1||Number(value)>1000000000000)return respond(ctx,'مبلغ باید عدد صحیح مثبت و به ریال باشد.');nextValue=Number(value);}
      if(column==='capacity'||column==='codes_per_entry'){if(!/^\d+$/.test(value))return respond(ctx,'مقدار باید عدد صحیح نامنفی باشد.');nextValue=Number(value);if(column==='codes_per_entry'&&(nextValue<1||nextValue>100))return respond(ctx,'تعداد کد باید بین ۱ تا ۱۰۰ باشد.');if(column==='capacity'&&nextValue>10000000)return respond(ctx,'ظرفیت بیش از حد مجاز است.');if(column==='capacity'&&nextValue===0)nextValue=null;}
      const db=await pool.getConnection();try{await db.beginTransaction();const [[lockedWizard]]=await db.execute('SELECT step,payload,last_update_id,updated_at FROM admin_wizards WHERE telegram_user_id=? FOR UPDATE',[String(ctx.from.id)]);const lockedPayload=lockedWizard?(typeof lockedWizard.payload==='string'?JSON.parse(lockedWizard.payload):lockedWizard.payload):null;if(!lockedWizard||lockedWizard.step!=='campaign_edit_value'||isExpiredAdminWizardSession(lockedWizard.updated_at)||Number(lockedWizard.last_update_id)!==Number(wizard.lastUpdateId)||Number(ctx.update?.update_id)<=Number(lockedWizard.last_update_id)||Number(lockedPayload?.campaignId)!==Number(p.campaignId)||lockedPayload?.field!==p.field)throw new Error('مرحله ویرایش تغییر کرده یا منقضی شده است.');const [[locked]]=await db.execute('SELECT status,starts_at,ends_at,draw_at FROM campaigns WHERE id=? FOR UPDATE',[p.campaignId]);if(!locked||locked.status!=='draft')throw new Error('وضعیت کمپین تغییر کرده و دیگر قابل ویرایش نیست.');const candidate={starts_at:column==='starts_at'?nextValue:locked.starts_at,ends_at:column==='ends_at'?nextValue:locked.ends_at,draw_at:column==='draw_at'?nextValue:locked.draw_at};if(candidate.starts_at&&candidate.ends_at&&parseUtcDateTime(candidate.starts_at).getTime()>=parseUtcDateTime(candidate.ends_at).getTime())throw new Error('زمان پایان باید بعد از شروع باشد.');if(candidate.draw_at&&candidate.ends_at&&parseUtcDateTime(candidate.draw_at).getTime()<parseUtcDateTime(candidate.ends_at).getTime())throw new Error('زمان قرعه‌کشی نباید قبل از پایان کمپین باشد.');const [[counts]]=await db.execute('SELECT COUNT(*) total FROM campaign_entries WHERE campaign_id=?',[p.campaignId]);if(Number(counts.total)>0)throw new Error('کمپین دارای سابقه شرکت‌کننده است و ویرایش مستقیم آن مجاز نیست.');await db.execute('UPDATE campaigns SET '+column+'=? WHERE id=?',[nextValue,p.campaignId]);await db.execute('INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)',[String(ctx.from.id),'campaign.field_updated','campaign',p.campaignId,JSON.stringify({field:column})]);await db.execute('DELETE FROM admin_wizards WHERE telegram_user_id=?',[String(ctx.from.id)]);await db.commit();}catch(error){await db.rollback();return respond(ctx,error.message||'ویرایش کمپین انجام نشد.');}finally{db.release();}
      return respond(ctx,'مشخصات کمپین به‌روزرسانی شد.',Markup.inlineKeyboard([[Markup.button.callback('ویرایش فیلدهای دیگر','admin:campaign:edit-menu:'+p.campaignId)],[Markup.button.callback('فهرست کمپین‌ها','admin:campaign:list')]]));
    }
    try{
      if(wizard.step==='title'){if(value.length<3||value.length>180)throw new Error('عنوان باید بین ۳ تا ۱۸۰ نویسه باشد.');p.title=value;await advanceWizard(ctx.from.id,wizard,'description',p,ctx.update.update_id);return respond(ctx,'توضیح کمپین را بنویسید. برای بدون توضیح، «-» ارسال کنید.');}
      if(wizard.step==='description'){p.description=value==='-'?'':value;if(p.description.length>3000)throw new Error('توضیح حداکثر ۳۰۰۰ نویسه باشد.');await advanceWizard(ctx.from.id,wizard,'poster',p,ctx.update.update_id);return respond(ctx,'پوستر کمپین را به‌صورت عکس ارسال کنید؛ برای رد کردن این مرحله /skip را بفرستید.');}
      if(wizard.step==='poster'){if(value!=='/skip')throw new Error('برای پوستر عکس ارسال کنید یا /skip را بزنید.');await advanceWizard(ctx.from.id,wizard,'prize_title',p,ctx.update.update_id);return respond(ctx,'نام جایزه را وارد کنید (برای نداشتن جایزه «-»).');}
      if(wizard.step==='prize_title'){p.prizeTitle=value==='-'?'':value;if(p.prizeTitle.length>180)throw new Error('نام جایزه حداکثر ۱۸۰ نویسه باشد.');await advanceWizard(ctx.from.id,wizard,'prize_description',p,ctx.update.update_id);return respond(ctx,'توضیحات جایزه را وارد کنید یا «-» بفرستید.');}
      if(wizard.step==='prize_description'){p.prizeDescription=value==='-'?'':value;if(p.prizeDescription.length>2000)throw new Error('توضیحات جایزه حداکثر ۲۰۰۰ نویسه باشد.');await advanceWizard(ctx.from.id,wizard,'prize_value',p,ctx.update.update_id);return respond(ctx,'ارزش تقریبی جایزه را به ریال وارد کنید؛ ۰ یعنی ثبت نشده.');}
      if(wizard.step==='prize_value'){if(!/^\d+$/.test(value)||Number(value)>100000000000000)throw new Error('ارزش جایزه باید عدد صحیح نامنفی باشد.');p.prizeValue=Number(value)||null;await advanceWizard(ctx.from.id,wizard,'starts_at',p,ctx.update.update_id);return respond(ctx,'زمان شروع را به‌شکل ۱۴۰۵/۰۹/۰۱ ۱۸:۳۰ (ساعت تهران) وارد کنید یا «-» بفرستید.');}
      if(['starts_at','ends_at','draw_at'].includes(wizard.step)){const key=wizard.step;if(value==='-')p[key]=null;else{p[key]=parseJalaliDateTime(value);}const nextStep={starts_at:'ends_at',ends_at:'draw_at',draw_at:'terms'}[key];await advanceWizard(ctx.from.id,wizard,nextStep,p,ctx.update.update_id);return respond(ctx,nextStep==='terms'?'قوانین و شرایط شرکت را وارد کنید؛ برای بدون قانون «-».':nextStep==='ends_at'?'زمان پایان را به‌شکل ۱۴۰۵/۰۹/۰۱ ۱۸:۳۰ (ساعت تهران) وارد کنید یا «-» بفرستید.':'زمان قرعه‌کشی را به‌شکل ۱۴۰۵/۰۹/۰۱ ۱۸:۳۰ (ساعت تهران) وارد کنید یا «-» بفرستید.');}
      if(wizard.step==='terms'){p.terms=value==='-'?'':value;if(p.terms.length>8000)throw new Error('قوانین حداکثر ۸۰۰۰ نویسه باشد.');await advanceWizard(ctx.from.id,wizard,'capacity',p,ctx.update.update_id);return respond(ctx,'ظرفیت کل کدهای کمپین را وارد کنید. عدد ۰ یعنی نامحدود.');}
      if(wizard.step==='capacity'){if(!/^\d+$/.test(value)||Number(value)>10000000)throw new Error('ظرفیت باید عدد صحیح باشد؛ ۰ یعنی نامحدود.');p.capacity=Number(value)||null;await advanceWizard(ctx.from.id,wizard,'code_generation_mode',p,ctx.update.update_id);return respond(ctx,'روش شماره‌گذاری کدهای این کمپین را انتخاب کنید:\n۱) تصادفی ترتیبی (روش فعلی)\n۲) فقط ترتیبی (از ۱۰۰۰۱ تا ۹۹۹۹۹)\nعدد ۱ یا ۲ را ارسال کنید.');}
      if(wizard.step==='code_generation_mode'){if(['1','۱','١'].includes(value))p.codeGenerationMode='random_sequential';else if(['2','۲','٢'].includes(value))p.codeGenerationMode='sequential';else throw new Error('برای روش شماره‌گذاری فقط عدد ۱ یا ۲ را ارسال کنید.');await advanceWizard(ctx.from.id,wizard,'codes',p,ctx.update.update_id);return respond(ctx,p.type==='paid'?'حداکثر تعداد کد قابل خرید برای هر شرکت‌کننده را وارد کنید (۱ تا ۱۰۰).':'تعداد کد ثابت هر شرکت‌کننده در کمپین رایگان را وارد کنید (۱ تا ۱۰۰).');}
      if(wizard.step==='codes'){if(!/^\d+$/.test(value)||Number(value)<1||Number(value)>100)throw new Error('تعداد کد باید بین ۱ تا ۱۰۰ باشد.');p.codes=Number(value);if(p.type==='paid'){await advanceWizard(ctx.from.id,wizard,'price',p,ctx.update.update_id);return respond(ctx,'قیمت هر کد را به ریال وارد کنید (عدد صحیح مثبت).');}p.paymentMethods=[];return showConfirmation(ctx,p,wizard);}
      if(wizard.step==='price'){if(!/^\d+$/.test(value)||Number(value)<1||Number(value)>1000000000000)throw new Error('مبلغ باید عدد صحیح مثبت و به ریال باشد.');p.price=Number(value);p.paymentMethods=['card_transfer'];return showConfirmation(ctx,p,wizard);}
    }catch(error){return respond(ctx,error.message||'ورودی نامعتبر است. دوباره تلاش کنید.');}
    return next();
  });
  bot.action(/^admin:campaign:confirm:(\d+)$/,async ctx=>{
    if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});
    let created;
    try{created=await createCampaignFromWizard({telegramUserId:String(ctx.from.id),actorId:String(ctx.from.id),expectedLastUpdateId:Number(ctx.match[1]),updateId:Number(ctx.update?.update_id)});}
    catch(error){return ctx.answerCbQuery(error.message||'ساخت کمپین انجام نشد.',{show_alert:true});}
    await ctx.answerCbQuery('کمپین ایجاد شد.');
    return respond(ctx,`کمپین «${created.title}» به‌صورت پیش‌نویس ایجاد شد. برای نمایش به کاربران، آن را از فهرست کمپین‌ها فعال کنید.`,campaignMenu());
  });
  bot.action('admin:campaign:restart',async ctx=>{if(!await isAdmin(ctx))return ctx.answerCbQuery('دسترسی غیرمجاز.',{show_alert:true});await saveWizard(ctx.from.id,'select_type',{},ctx.update.update_id);await ctx.answerCbQuery();return respond(ctx,'نوع کمپین را انتخاب کنید و سپس «ادامه» را بزنید:',typeMenu(null,ctx.update.update_id));});
}

async function showParticipants(ctx,page=0,query=''){
  const limit=8;
  const search=String(query||'').trim().slice(0,100);
  const terms=search?buildParticipantSearch(search):null;
  const where=terms?.where||'';
  const [[count]]=await pool.execute("SELECT COUNT(*) total FROM participants p "+where,terms?.params||[]);
  const pagination=paginateParticipantResults(page,Number(count.total),limit);
  const params=[...(terms?.params||[]),limit,pagination.offset];
  const [rows]=await pool.execute(
    "SELECT p.id,p.telegram_user_id,p.full_name,p.phone,p.instagram_handle,p.status,p.created_at,(SELECT COUNT(*) FROM campaign_entries e WHERE e.participant_id=p.id) entry_count,(SELECT COUNT(*) FROM campaign_codes cc JOIN campaign_entries e ON e.id=cc.campaign_entry_id WHERE e.participant_id=p.id) code_count FROM participants p "+where+" ORDER BY p.id DESC LIMIT ? OFFSET ?",params);
  const participantButtons=rows.map(p=>Markup.button.callback(
    (p.status==='blocked'?'🔴 ':'🟢 ')+String(p.full_name||'بدون نام').slice(0,18)+' · #'+p.id,
    'admin:participant:view:'+p.id+':'+pagination.page
  ));
  const buttons=[];
  for(let i=0;i<participantButtons.length;i+=2)buttons.push(participantButtons.slice(i,i+2));
  const nav=[];
  if(pagination.page>0)nav.push(Markup.button.callback('صفحه قبل','admin:participants:page:'+(pagination.page-1)));
  if(pagination.page+1<pagination.pages)nav.push(Markup.button.callback('صفحه بعد','admin:participants:page:'+(pagination.page+1)));
  if(nav.length)buttons.push(nav);
  const participantActions=[Markup.button.callback('🔎 جست‌وجوی مشتری','admin:participants:search')];
  if(await hasPermission(ctx.from?.id,'participant.export'))participantActions.push(Markup.button.callback('📥 خروجی CSV','admin:participants:export'));
  buttons.push(participantActions);
  buttons.push([Markup.button.callback('بازگشت','admin:home')]);
  const summary=rows.map(p=>'#'+p.id+' | '+(p.full_name||'بدون نام')+' | '+p.status+' | '+p.entry_count+' شرکت | '+p.code_count+' کد').join('\n');
  return respond(ctx,'👥 مدیریت مشتریان\nتعداد: '+pagination.total+' | صفحه '+(pagination.page+1)+' از '+pagination.pages+(terms?'\nجست‌وجو: '+terms.query:'')+'\n\n'+(summary||'مشتری‌ای پیدا نشد.'),Markup.inlineKeyboard(buttons));
}
async function showSupportQueue(ctx,page=0,status='all'){
  const allowed=new Set(['all','new','in_progress','answered','closed']);
  const filter=allowed.has(status)?status:'all',limit=8,offset=Math.max(0,Number(page)||0)*limit;
  const where=filter==='all'?'':'WHERE t.status=?',params=filter==='all'?[limit,offset]:[filter,limit,offset];
  const [rows]=await pool.execute("SELECT t.id,t.ticket_number,t.subject,t.status,t.priority,t.assigned_admin_id,t.last_message_at,p.full_name FROM support_tickets t JOIN participants p ON p.id=t.participant_id "+where+" ORDER BY FIELD(t.priority,'urgent','high','normal','low'),t.last_message_at DESC LIMIT ? OFFSET ?",params);
  const [[count]]=await pool.execute("SELECT COUNT(*) total FROM support_tickets t "+where,filter==='all'?[]:[filter]);
  const total=Number(count.total),pages=Math.max(1,Math.ceil(total/limit));
  const buttons=[
    [Markup.button.callback('همه','admin:support:filter:all'),Markup.button.callback('جدید','admin:support:filter:new')],
    [Markup.button.callback('در حال بررسی','admin:support:filter:in_progress'),Markup.button.callback('پاسخ‌داده‌شده','admin:support:filter:answered')],
    [Markup.button.callback('بسته','admin:support:filter:closed')]
  ];
  for(const t of rows)buttons.push([Markup.button.callback((t.priority==='urgent'?'🔴 ':t.priority==='high'?'🟠 ':'')+'#'+t.ticket_number+' | '+t.full_name+' | '+t.subject,'admin:support:view:'+t.id)]);
  const nav=[];if(page>0)nav.push(Markup.button.callback('صفحه قبل','admin:support:page:'+filter+':'+(page-1)));if(page+1<pages)nav.push(Markup.button.callback('صفحه بعد','admin:support:page:'+filter+':'+(page+1)));if(nav.length)buttons.push(nav);
  buttons.push([Markup.button.callback('بازگشت','admin:home')]);
  return respond(ctx,'💬 صف پشتیبانی\nفیلتر: '+filter+' | کل: '+total+' | صفحه '+(page+1)+' از '+pages+'\n\n'+(rows.length?rows.map(t=>'#'+t.ticket_number+' | '+t.full_name+' | '+t.status+' | '+t.priority+' | '+formatTehranDateTime(t.last_message_at)).join('\n'):'تیکتی در این فیلتر وجود ندارد.'),Markup.inlineKeyboard(buttons));
}

async function showManagedOrders(ctx,status,page){
  const r=await listManagedOrders({status,page,limit:8});
  await audit(ctx.from.id,'payment.orders_listed','payment_order',null,{status,page,resultCount:r.rows.length});
  const names={all:'همه',awaiting_receipt:'منتظر رسید',under_review:'در حال بررسی',approved:'تأییدشده',rejected:'ردشده',cancelled:'لغوشده',expired:'منقضی'};
  const buttons=[
    [Markup.button.callback('همه','admin:payments:status:all'),Markup.button.callback('منتظر رسید','admin:payments:status:awaiting_receipt')],
    [Markup.button.callback('در حال بررسی','admin:payments:status:under_review'),Markup.button.callback('تأییدشده','admin:payments:status:approved')],
    [Markup.button.callback('ردشده','admin:payments:status:rejected'),Markup.button.callback('لغوشده','admin:payments:status:cancelled'),Markup.button.callback('منقضی','admin:payments:status:expired')]
  ];
  for(const o of r.rows)buttons.push([Markup.button.callback('#'+o.id+' | '+Number(o.requested_code_count||1)+' کد | '+Number(o.amount).toLocaleString('fa-IR')+' ریال','admin:payment:order:'+o.id)]);
  const pages=Math.max(1,Math.ceil(r.total/r.limit));
  const nav=[];if(page>0)nav.push(Markup.button.callback('صفحه قبل','admin:payments:page:'+status+':'+(page-1)));if(page+1<pages)nav.push(Markup.button.callback('صفحه بعد','admin:payments:page:'+status+':'+(page+1)));if(nav.length)buttons.push(nav);
  const paymentActions=[Markup.button.callback('🔎 جست‌وجوی سفارش','admin:payment:search')];
  if(await hasPermission(ctx.from.id,'payment.export'))paymentActions.push(Markup.button.callback('📥 خروجی CSV','admin:payment:export'));
  buttons.push(paymentActions);
  buttons.push([Markup.button.callback('بازگشت به مدیریت','admin:home')]);
  const text='🧾 مرکز سفارش‌ها و پرداخت‌ها\nفیلتر: '+names[status]+'\nتعداد کل: '+Number(r.total).toLocaleString('fa-IR')+'\nصفحه: '+(page+1)+' از '+pages+'\n\n'+(r.rows.length?r.rows.map(o=>'#'+o.id+' | '+o.full_name+' | '+o.campaign_title+' | '+Number(o.requested_code_count||1)+' کد | '+Number(o.amount).toLocaleString('fa-IR')+' ریال | '+o.status).join('\n'):'سفارشی در این فیلتر وجود ندارد.');
  return respond(ctx,text,Markup.inlineKeyboard(buttons));
}
async function showManagedOrderDetail(ctx,id){
  const d=await getManagedOrderDetail(id);if(!d)return respond(ctx,'سفارش پیدا نشد.');
  await audit(ctx.from.id,'payment.order_viewed','payment_order',Number(id),{receiptCount:d.receipts.length,eventCount:d.events.length});
  const o=d.order,n=v=>Number(v||0).toLocaleString('fa-IR');
  const text='🧾 جزئیات سفارش #'+o.id+'\nشناسه پرداخت: '+o.payment_reference+'\nوضعیت: '+o.status+'\nتعداد کد: '+Number(o.requested_code_count||1)+'\nمبلغ: '+n(o.amount)+' ریال\nکمپین: '+o.campaign_title+'\nشرکت‌کننده: '+o.full_name+'\nموبایل: '+o.phone+'\nوضعیت ورودی: '+o.entry_status+'\n\n🏦 تصویر کارت ثبت‌شده در زمان سفارش\nبانک: '+(o.bank_name||'—')+'\nشماره کارت: '+(o.card_number||'—')+'\nصاحب کارت: '+(o.card_holder||'—')+'\nزمان ایجاد: '+formatTehranDateTime(o.created_at)+'\nانقضا: '+formatTehranDateTime(o.expires_at)+'\nتأیید: '+formatTehranDateTime(o.approved_at)+'\nدلیل رد: '+(o.rejection_reason||'—')+'\n\n🧾 رسیدها:\n'+(d.receipts.length?d.receipts.map(x=>'رسید #'+x.id+' | '+x.status+' | '+formatTehranDateTime(x.created_at)+(x.note?' | '+x.note:'')+(x.review_note?' | یادداشت بررسی: '+x.review_note:'')).join('\n'):'بدون رسید')+'\n\n📜 رویدادها:\n'+(d.events.length?d.events.map(x=>x.event_type+' | '+formatTehranDateTime(x.created_at)).join('\n'):'بدون رویداد');
  const buttons=[];
  for(const receipt of d.receipts.filter(x=>x.status==='submitted'))buttons.push([Markup.button.callback('تأیید رسید #'+receipt.id,'payment:approve:'+receipt.id),Markup.button.callback('رد رسید #'+receipt.id,'payment:reject:'+receipt.id)]);
  buttons.push([Markup.button.callback('بازگشت به سفارش‌ها','admin:payments')]);
  await respond(ctx,text,Markup.inlineKeyboard(buttons));
  for(const receipt of d.receipts.slice(0,5)){try{await ctx.telegram.sendPhoto(ctx.chat.id,receipt.telegram_file_id,{caption:'تصویر رسید #'+receipt.id+' | وضعیت: '+receipt.status});}catch{}}
}

async function showConfirmation(ctx,p,wizard){
  await advanceWizard(ctx.from.id,wizard,'confirm',p,ctx.update.update_id);
  const type=p.type==='free'?'رایگان':'پولی';const price=p.type==='paid'?`\nقیمت هر کد: ${Number(p.price).toLocaleString('fa-IR')} ریال`:'';
  const codeMode=p.codeGenerationMode==='sequential'?'فقط ترتیبی (۱۰۰۰۱ تا ۹۹۹۹۹)':'تصادفی ترتیبی (روش فعلی)';
  const summary=`پیش‌نمایش کمپین\nعنوان: ${p.title}\nنوع: ${type}${price}\nروش شماره‌گذاری کدها: ${codeMode}\nجایزه: ${p.prizeTitle||'ثبت نشده'}\nارزش جایزه: ${p.prizeValue?Number(p.prizeValue).toLocaleString('fa-IR')+' ریال':'ثبت نشده'}\nشروع: ${p.starts_at?formatTehranDateTime(p.starts_at):'تعیین نشده'}\nپایان: ${p.ends_at?formatTehranDateTime(p.ends_at):'تعیین نشده'}\nقرعه‌کشی: ${p.draw_at?formatTehranDateTime(p.draw_at):'تعیین نشده'}\nظرفیت کل کد: ${p.capacity??'نامحدود'}\n${p.type==='paid'?'حداکثر کد قابل خرید هر نفر: ':'کد ثابت هر نفر: '}${p.codes}\nپوستر: ${p.posterFileId?'دریافت شد':'ندارد'}\nتوضیح: ${p.description||'ندارد'}\nقوانین: ${p.terms||'ثبت نشده'}\n\nبا تأیید، کمپین به‌صورت پیش‌نویس ذخیره می‌شود.`;
  return respond(ctx,summary,Markup.inlineKeyboard([[Markup.button.callback('تأیید و ایجاد کمپین','admin:campaign:confirm:'+ctx.update.update_id)],[Markup.button.callback('لغو','admin:campaign:cancel:'+ctx.update.update_id)]]));
}
