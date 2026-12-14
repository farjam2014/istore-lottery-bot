import {pool} from '../../database/pool.js';

export const BOT_SETTING_KEYS=Object.freeze({
  startPosterFileId:'start_poster_file_id',
  startPosterCaption:'start_poster_caption',
  homeMenuPosterFileId:'home_menu_poster_file_id',
  homeMenuPosterCaption:'home_menu_poster_caption',
  campaignsListPosterFileId:'campaigns_list_poster_file_id',
  campaignsListPosterCaption:'campaigns_list_poster_caption',
  campaignsMenuButtonText:'campaigns_menu_button_text',
  campaignsMenuEnabled:'campaigns_menu_enabled',campaignsMenuLayout:'campaigns_menu_layout',
  ordersMenuEnabled:'orders_menu_enabled',ordersMenuLayout:'orders_menu_layout',
  codesMenuEnabled:'codes_menu_enabled',codesMenuLayout:'codes_menu_layout',
  accountMenuEnabled:'account_menu_enabled',accountMenuLayout:'account_menu_layout',
  historyMenuEnabled:'history_menu_enabled',historyMenuLayout:'history_menu_layout',
  discountsMenuEnabled:'discounts_menu_enabled',discountsMenuLayout:'discounts_menu_layout',
  supportMenuEnabled:'support_menu_enabled',supportMenuLayout:'support_menu_layout',
  ordersMenuButtonText:'orders_menu_button_text',
  codesMenuButtonText:'codes_menu_button_text',
  accountMenuButtonText:'account_menu_button_text',
  historyMenuButtonText:'history_menu_button_text',
  discountsMenuButtonText:'discounts_menu_button_text',
  supportMenuButtonText:'support_menu_button_text',
  ordersPosterFileId:'orders_poster_file_id',ordersPosterCaption:'orders_poster_caption',
  codesPosterFileId:'codes_poster_file_id',codesPosterCaption:'codes_poster_caption',
  accountPosterFileId:'account_poster_file_id',accountPosterCaption:'account_poster_caption',
  historyPosterFileId:'history_poster_file_id',historyPosterCaption:'history_poster_caption',
  discountsPosterFileId:'discounts_poster_file_id',discountsPosterCaption:'discounts_poster_caption',
  supportPosterFileId:'support_poster_file_id',supportPosterCaption:'support_poster_caption',
  storeMenuButtonText:'store_menu_button_text',storeMenuEnabled:'store_menu_enabled',storeMenuLayout:'store_menu_layout',
  storeHomePosterFileId:'store_home_poster_file_id',storeHomePosterCaption:'store_home_poster_caption',
  storePhonePosterFileId:'store_phone_poster_file_id',storePhonePosterCaption:'store_phone_poster_caption',
  storeAccessoriesPosterFileId:'store_accessories_poster_file_id',storeAccessoriesPosterCaption:'store_accessories_poster_caption',
  storeInstallmentsPosterFileId:'store_installments_poster_file_id',storeInstallmentsPosterCaption:'store_installments_poster_caption',storeInstallmentsEnabled:'store_installments_enabled',
  campaignMembershipEnabled:'campaign_membership_enabled',
  campaignMembershipChannelId:'campaign_membership_channel_id',
  campaignMembershipChannelUrl:'campaign_membership_channel_url',
});
const DEFAULT_VALUES=Object.freeze({
  start_poster_file_id:null,start_poster_caption:null,
  home_menu_poster_file_id:null,home_menu_poster_caption:null,
  campaigns_list_poster_file_id:null,campaigns_list_poster_caption:null,
  campaigns_menu_button_text:'🎁 کمپین‌ها',
  campaigns_menu_enabled:'1',campaigns_menu_layout:'full',
  orders_menu_enabled:'1',orders_menu_layout:'paired',
  codes_menu_enabled:'1',codes_menu_layout:'paired',
  account_menu_enabled:'1',account_menu_layout:'paired',
  history_menu_enabled:'1',history_menu_layout:'paired',
  discounts_menu_enabled:'1',discounts_menu_layout:'full',
  support_menu_enabled:'1',support_menu_layout:'full',
  store_menu_button_text:'🛍 فروشگاه',store_menu_enabled:'0',store_menu_layout:'full',
  orders_menu_button_text:'🧾 سفارش‌ها',codes_menu_button_text:'🎟 کدهای من',account_menu_button_text:'👤 حساب کاربری',
  history_menu_button_text:'📚 سوابق شرکت من',discounts_menu_button_text:'🎫 تخفیف‌های من',support_menu_button_text:'💬 پشتیبانی',
  orders_poster_file_id:null,orders_poster_caption:null,codes_poster_file_id:null,codes_poster_caption:null,
  account_poster_file_id:null,account_poster_caption:null,history_poster_file_id:null,history_poster_caption:null,
  discounts_poster_file_id:null,discounts_poster_caption:null,support_poster_file_id:null,support_poster_caption:null,
  store_home_poster_file_id:null,store_home_poster_caption:null,
  store_phone_poster_file_id:null,store_phone_poster_caption:null,
  store_accessories_poster_file_id:null,store_accessories_poster_caption:null,
  store_installments_poster_file_id:null,store_installments_poster_caption:null,store_installments_enabled:'1',
  campaign_membership_enabled:'0',campaign_membership_channel_id:null,campaign_membership_channel_url:null,
});
const ALLOWED_KEYS=new Set(Object.values(BOT_SETTING_KEYS));
const PHOTO_KEYS=new Set([BOT_SETTING_KEYS.startPosterFileId,BOT_SETTING_KEYS.homeMenuPosterFileId,BOT_SETTING_KEYS.campaignsListPosterFileId,BOT_SETTING_KEYS.ordersPosterFileId,BOT_SETTING_KEYS.codesPosterFileId,BOT_SETTING_KEYS.accountPosterFileId,BOT_SETTING_KEYS.historyPosterFileId,BOT_SETTING_KEYS.discountsPosterFileId,BOT_SETTING_KEYS.supportPosterFileId,BOT_SETTING_KEYS.storeHomePosterFileId,BOT_SETTING_KEYS.storePhonePosterFileId,BOT_SETTING_KEYS.storeAccessoriesPosterFileId,BOT_SETTING_KEYS.storeInstallmentsPosterFileId]);
const CAPTION_KEYS=new Set([BOT_SETTING_KEYS.startPosterCaption,BOT_SETTING_KEYS.homeMenuPosterCaption,BOT_SETTING_KEYS.campaignsListPosterCaption,BOT_SETTING_KEYS.ordersPosterCaption,BOT_SETTING_KEYS.codesPosterCaption,BOT_SETTING_KEYS.accountPosterCaption,BOT_SETTING_KEYS.historyPosterCaption,BOT_SETTING_KEYS.discountsPosterCaption,BOT_SETTING_KEYS.supportPosterCaption,BOT_SETTING_KEYS.storeHomePosterCaption,BOT_SETTING_KEYS.storePhonePosterCaption,BOT_SETTING_KEYS.storeAccessoriesPosterCaption,BOT_SETTING_KEYS.storeInstallmentsPosterCaption]);
const BUTTON_TEXT_KEYS=new Set([BOT_SETTING_KEYS.campaignsMenuButtonText,BOT_SETTING_KEYS.ordersMenuButtonText,BOT_SETTING_KEYS.codesMenuButtonText,BOT_SETTING_KEYS.accountMenuButtonText,BOT_SETTING_KEYS.historyMenuButtonText,BOT_SETTING_KEYS.discountsMenuButtonText,BOT_SETTING_KEYS.supportMenuButtonText,BOT_SETTING_KEYS.storeMenuButtonText]);
const MENU_ENABLED_KEYS=new Set([BOT_SETTING_KEYS.storeInstallmentsEnabled,BOT_SETTING_KEYS.campaignsMenuEnabled,BOT_SETTING_KEYS.ordersMenuEnabled,BOT_SETTING_KEYS.codesMenuEnabled,BOT_SETTING_KEYS.accountMenuEnabled,BOT_SETTING_KEYS.historyMenuEnabled,BOT_SETTING_KEYS.discountsMenuEnabled,BOT_SETTING_KEYS.supportMenuEnabled,BOT_SETTING_KEYS.storeMenuEnabled]);
const MENU_LAYOUT_KEYS=new Set([BOT_SETTING_KEYS.campaignsMenuLayout,BOT_SETTING_KEYS.ordersMenuLayout,BOT_SETTING_KEYS.codesMenuLayout,BOT_SETTING_KEYS.accountMenuLayout,BOT_SETTING_KEYS.historyMenuLayout,BOT_SETTING_KEYS.discountsMenuLayout,BOT_SETTING_KEYS.supportMenuLayout,BOT_SETTING_KEYS.storeMenuLayout]);
const MEMBERSHIP_CHANNEL_ID_KEYS=new Set([BOT_SETTING_KEYS.campaignMembershipChannelId]);
const MEMBERSHIP_CHANNEL_URL_KEYS=new Set([BOT_SETTING_KEYS.campaignMembershipChannelUrl]);
const MEMBERSHIP_ENABLED_KEYS=new Set([BOT_SETTING_KEYS.campaignMembershipEnabled]);

export function validateBotSetting(key,value){
  if(!ALLOWED_KEYS.has(key))throw new TypeError('تنظیم انتخاب‌شده معتبر نیست.');
  if(value!==null&&typeof value!=='string')throw new TypeError('مقدار تنظیم باید متن باشد.');
  if(PHOTO_KEYS.has(key)&&value!==null&&(!value.trim()||value.length>255))throw new TypeError('شناسه تصویر تلگرام معتبر نیست.');
  if(CAPTION_KEYS.has(key)&&value!==null&&value.length>1024)throw new RangeError('کپشن پوستر نمی‌تواند بیشتر از ۱۰۲۴ نویسه باشد.');
  if(MEMBERSHIP_ENABLED_KEYS.has(key)&&value!==null){if(!['0','1'].includes(value))throw new TypeError('وضعیت عضویت اجباری معتبر نیست.');return value;}
  if(MEMBERSHIP_CHANNEL_ID_KEYS.has(key)&&value!==null){const normalized=value.trim();if(!/^(?:-100[0-9]{5,}|@[A-Za-z0-9_]{5,})$/.test(normalized))throw new TypeError('شناسه کانال باید مانند -1001234567890 یا @channel باشد.');return normalized;}
  if(MEMBERSHIP_CHANNEL_URL_KEYS.has(key)&&value!==null){const normalized=value.trim();if(!/^https:\/\/t\.me\/(?:[A-Za-z0-9_]{5,}|\+[A-Za-z0-9_-]{10,})\/?$/.test(normalized))throw new TypeError('لینک کانال باید یک لینک معتبر عمومی یا دعوت تلگرام باشد.');return normalized;}
  if(MENU_ENABLED_KEYS.has(key)&&value!==null){if(!['0','1'].includes(value))throw new TypeError('وضعیت نمایش دکمه معتبر نیست.');return value;}
  if(MENU_LAYOUT_KEYS.has(key)&&value!==null){if(!['full','paired'].includes(value))throw new TypeError('چیدمان دکمه معتبر نیست.');return value;}
  if(BUTTON_TEXT_KEYS.has(key)&&value!==null){
    const normalized=value.trim();
    if(!normalized||[...normalized].length>64)throw new RangeError('متن دکمه باید بین ۱ تا ۶۴ نویسه باشد.');
    return normalized;
  }
  return value;
}
export async function getBotSettings(executor=pool){
  const keys=[...ALLOWED_KEYS],placeholders=keys.map(()=>'?').join(',');
  const [rows]=await executor.execute('SELECT setting_key,setting_value FROM bot_settings WHERE setting_key IN ('+placeholders+')',keys);
  const v={...DEFAULT_VALUES};
  for(const row of rows)if(Object.hasOwn(v,row.setting_key))v[row.setting_key]=row.setting_value;
  return {
    startPosterFileId:v.start_poster_file_id,startPosterCaption:v.start_poster_caption,
    homeMenuPosterFileId:v.home_menu_poster_file_id,homeMenuPosterCaption:v.home_menu_poster_caption,
    campaignsListPosterFileId:v.campaigns_list_poster_file_id,campaignsListPosterCaption:v.campaigns_list_poster_caption,
    campaignsMenuButtonText:v.campaigns_menu_button_text||'🎁 کمپین‌ها',
    campaignsMenuEnabled:v.campaigns_menu_enabled!=='0',campaignsMenuLayout:v.campaigns_menu_layout||'full',
    ordersMenuEnabled:v.orders_menu_enabled!=='0',ordersMenuLayout:v.orders_menu_layout||'paired',
    codesMenuEnabled:v.codes_menu_enabled!=='0',codesMenuLayout:v.codes_menu_layout||'paired',
    accountMenuEnabled:v.account_menu_enabled!=='0',accountMenuLayout:v.account_menu_layout||'paired',
    historyMenuEnabled:v.history_menu_enabled!=='0',historyMenuLayout:v.history_menu_layout||'paired',
    discountsMenuEnabled:v.discounts_menu_enabled!=='0',discountsMenuLayout:v.discounts_menu_layout||'full',
    supportMenuEnabled:v.support_menu_enabled!=='0',supportMenuLayout:v.support_menu_layout||'full',
    storeMenuButtonText:v.store_menu_button_text||'🛍 فروشگاه',storeMenuEnabled:v.store_menu_enabled==='1',storeMenuLayout:v.store_menu_layout||'full',
    ordersMenuButtonText:v.orders_menu_button_text||'🧾 سفارش‌ها',codesMenuButtonText:v.codes_menu_button_text||'🎟 کدهای من',
    accountMenuButtonText:v.account_menu_button_text||'👤 حساب کاربری',historyMenuButtonText:v.history_menu_button_text||'📚 سوابق شرکت من',
    discountsMenuButtonText:v.discounts_menu_button_text||'🎫 تخفیف‌های من',supportMenuButtonText:v.support_menu_button_text||'💬 پشتیبانی',
    ordersPosterFileId:v.orders_poster_file_id,ordersPosterCaption:v.orders_poster_caption,
    codesPosterFileId:v.codes_poster_file_id,codesPosterCaption:v.codes_poster_caption,
    accountPosterFileId:v.account_poster_file_id,accountPosterCaption:v.account_poster_caption,
    historyPosterFileId:v.history_poster_file_id,historyPosterCaption:v.history_poster_caption,
    discountsPosterFileId:v.discounts_poster_file_id,discountsPosterCaption:v.discounts_poster_caption,
    supportPosterFileId:v.support_poster_file_id,supportPosterCaption:v.support_poster_caption,
    storeHomePosterFileId:v.store_home_poster_file_id,storeHomePosterCaption:v.store_home_poster_caption,
    storePhonePosterFileId:v.store_phone_poster_file_id,storePhonePosterCaption:v.store_phone_poster_caption,
    storeAccessoriesPosterFileId:v.store_accessories_poster_file_id,storeAccessoriesPosterCaption:v.store_accessories_poster_caption,
    storeInstallmentsPosterFileId:v.store_installments_poster_file_id,storeInstallmentsPosterCaption:v.store_installments_poster_caption,storeInstallmentsEnabled:v.store_installments_enabled!=='0',
    campaignMembershipEnabled:v.campaign_membership_enabled==='1',
    campaignMembershipChannelId:v.campaign_membership_channel_id,
    campaignMembershipChannelUrl:v.campaign_membership_channel_url,
  };
}
export async function setBotSetting({key,value,adminTelegramId,executor=pool}={}){
  const normalized=validateBotSetting(key,value),actor=String(adminTelegramId??'');
  if(!/^\d{5,20}$/.test(actor))throw new TypeError('شناسه مدیر معتبر نیست.');
  await executor.execute('INSERT INTO bot_settings(setting_key,setting_value,updated_by) VALUES(?,?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value),updated_by=VALUES(updated_by),updated_at=UTC_TIMESTAMP()',[key,normalized,actor]);
  await executor.execute('INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)',[actor,normalized===null||normalized===''?'bot_setting.cleared':'bot_setting.updated','bot_setting',null,JSON.stringify({settingKey:key})]);
}
