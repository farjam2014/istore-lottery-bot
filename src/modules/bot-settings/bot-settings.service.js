import {pool} from '../../database/pool.js';

export const BOT_SETTING_KEYS=Object.freeze({
  startPosterFileId:'start_poster_file_id',
  startPosterCaption:'start_poster_caption',
  homeMenuPosterFileId:'home_menu_poster_file_id',
  homeMenuPosterCaption:'home_menu_poster_caption',
  campaignsListPosterFileId:'campaigns_list_poster_file_id',
  campaignsListPosterCaption:'campaigns_list_poster_caption',
  campaignsMenuButtonText:'campaigns_menu_button_text',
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
  campaignMembershipEnabled:'campaign_membership_enabled',
  campaignMembershipChannelId:'campaign_membership_channel_id',
  campaignMembershipChannelUrl:'campaign_membership_channel_url',
});
const DEFAULT_VALUES=Object.freeze({
  start_poster_file_id:null,start_poster_caption:null,
  home_menu_poster_file_id:null,home_menu_poster_caption:null,
  campaigns_list_poster_file_id:null,campaigns_list_poster_caption:null,
  campaigns_menu_button_text:'🎁 کمپین‌ها',
  orders_menu_button_text:'🧾 سفارش‌ها',codes_menu_button_text:'🎟 کدهای من',account_menu_button_text:'👤 حساب کاربری',
  history_menu_button_text:'📚 سوابق شرکت من',discounts_menu_button_text:'🎫 تخفیف‌های من',support_menu_button_text:'💬 پشتیبانی',
  orders_poster_file_id:null,orders_poster_caption:null,codes_poster_file_id:null,codes_poster_caption:null,
  account_poster_file_id:null,account_poster_caption:null,history_poster_file_id:null,history_poster_caption:null,
  discounts_poster_file_id:null,discounts_poster_caption:null,support_poster_file_id:null,support_poster_caption:null,
  campaign_membership_enabled:'0',campaign_membership_channel_id:null,campaign_membership_channel_url:null,
});
const ALLOWED_KEYS=new Set(Object.values(BOT_SETTING_KEYS));
const PHOTO_KEYS=new Set([BOT_SETTING_KEYS.startPosterFileId,BOT_SETTING_KEYS.homeMenuPosterFileId,BOT_SETTING_KEYS.campaignsListPosterFileId,BOT_SETTING_KEYS.ordersPosterFileId,BOT_SETTING_KEYS.codesPosterFileId,BOT_SETTING_KEYS.accountPosterFileId,BOT_SETTING_KEYS.historyPosterFileId,BOT_SETTING_KEYS.discountsPosterFileId,BOT_SETTING_KEYS.supportPosterFileId]);
const CAPTION_KEYS=new Set([BOT_SETTING_KEYS.startPosterCaption,BOT_SETTING_KEYS.homeMenuPosterCaption,BOT_SETTING_KEYS.campaignsListPosterCaption,BOT_SETTING_KEYS.ordersPosterCaption,BOT_SETTING_KEYS.codesPosterCaption,BOT_SETTING_KEYS.accountPosterCaption,BOT_SETTING_KEYS.historyPosterCaption,BOT_SETTING_KEYS.discountsPosterCaption,BOT_SETTING_KEYS.supportPosterCaption]);
const BUTTON_TEXT_KEYS=new Set([BOT_SETTING_KEYS.campaignsMenuButtonText,BOT_SETTING_KEYS.ordersMenuButtonText,BOT_SETTING_KEYS.codesMenuButtonText,BOT_SETTING_KEYS.accountMenuButtonText,BOT_SETTING_KEYS.historyMenuButtonText,BOT_SETTING_KEYS.discountsMenuButtonText,BOT_SETTING_KEYS.supportMenuButtonText]);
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
    ordersMenuButtonText:v.orders_menu_button_text||'🧾 سفارش‌ها',codesMenuButtonText:v.codes_menu_button_text||'🎟 کدهای من',
    accountMenuButtonText:v.account_menu_button_text||'👤 حساب کاربری',historyMenuButtonText:v.history_menu_button_text||'📚 سوابق شرکت من',
    discountsMenuButtonText:v.discounts_menu_button_text||'🎫 تخفیف‌های من',supportMenuButtonText:v.support_menu_button_text||'💬 پشتیبانی',
    ordersPosterFileId:v.orders_poster_file_id,ordersPosterCaption:v.orders_poster_caption,
    codesPosterFileId:v.codes_poster_file_id,codesPosterCaption:v.codes_poster_caption,
    accountPosterFileId:v.account_poster_file_id,accountPosterCaption:v.account_poster_caption,
    historyPosterFileId:v.history_poster_file_id,historyPosterCaption:v.history_poster_caption,
    discountsPosterFileId:v.discounts_poster_file_id,discountsPosterCaption:v.discounts_poster_caption,
    supportPosterFileId:v.support_poster_file_id,supportPosterCaption:v.support_poster_caption,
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
