import {pool} from '../../database/pool.js';

export const BOT_SETTING_KEYS=Object.freeze({
  startPosterFileId:'start_poster_file_id',
  startPosterCaption:'start_poster_caption',
  homeMenuPosterFileId:'home_menu_poster_file_id',
  homeMenuPosterCaption:'home_menu_poster_caption',
  campaignsListPosterFileId:'campaigns_list_poster_file_id',
  campaignsListPosterCaption:'campaigns_list_poster_caption',
  campaignsMenuButtonText:'campaigns_menu_button_text',
  campaignMembershipEnabled:'campaign_membership_enabled',
  campaignMembershipChannelId:'campaign_membership_channel_id',
  campaignMembershipChannelUrl:'campaign_membership_channel_url',
});
const DEFAULT_VALUES=Object.freeze({
  start_poster_file_id:null,start_poster_caption:null,
  home_menu_poster_file_id:null,home_menu_poster_caption:null,
  campaigns_list_poster_file_id:null,campaigns_list_poster_caption:null,
  campaigns_menu_button_text:'🎁 کمپین‌ها',
  campaign_membership_enabled:'0',campaign_membership_channel_id:null,campaign_membership_channel_url:null,
});
const ALLOWED_KEYS=new Set(Object.values(BOT_SETTING_KEYS));
const PHOTO_KEYS=new Set([BOT_SETTING_KEYS.startPosterFileId,BOT_SETTING_KEYS.homeMenuPosterFileId,BOT_SETTING_KEYS.campaignsListPosterFileId]);
const CAPTION_KEYS=new Set([BOT_SETTING_KEYS.startPosterCaption,BOT_SETTING_KEYS.homeMenuPosterCaption,BOT_SETTING_KEYS.campaignsListPosterCaption]);
const BUTTON_TEXT_KEYS=new Set([BOT_SETTING_KEYS.campaignsMenuButtonText]);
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
