import {pool} from '../../database/pool.js';

export const BOT_SETTING_KEYS=Object.freeze({
  startPosterFileId:'start_poster_file_id',
  startPosterCaption:'start_poster_caption',
  homeMenuPosterFileId:'home_menu_poster_file_id',
  homeMenuPosterCaption:'home_menu_poster_caption',
  campaignsListPosterFileId:'campaigns_list_poster_file_id',
  campaignsListPosterCaption:'campaigns_list_poster_caption',
  registrationButtonLabel:'registration_button_label',
  campaignsButtonLabel:'campaigns_button_label'
});
const DEFAULT_VALUES=Object.freeze({
  start_poster_file_id:null,start_poster_caption:null,
  home_menu_poster_file_id:null,home_menu_poster_caption:null,
  campaigns_list_poster_file_id:null,campaigns_list_poster_caption:null,
  registration_button_label:'ثبت‌نام',campaigns_button_label:'🎁 کمپین‌ها'
});
const ALLOWED_KEYS=new Set(Object.values(BOT_SETTING_KEYS));
const PHOTO_KEYS=new Set([BOT_SETTING_KEYS.startPosterFileId,BOT_SETTING_KEYS.homeMenuPosterFileId,BOT_SETTING_KEYS.campaignsListPosterFileId]);
const CAPTION_KEYS=new Set([BOT_SETTING_KEYS.startPosterCaption,BOT_SETTING_KEYS.homeMenuPosterCaption,BOT_SETTING_KEYS.campaignsListPosterCaption]);
const BUTTON_KEYS=new Set([BOT_SETTING_KEYS.registrationButtonLabel,BOT_SETTING_KEYS.campaignsButtonLabel]);

export function validateBotSetting(key,value){
  if(!ALLOWED_KEYS.has(key))throw new TypeError('تنظیم انتخاب‌شده معتبر نیست.');
  if(value!==null&&typeof value!=='string')throw new TypeError('مقدار تنظیم باید متن باشد.');
  if(PHOTO_KEYS.has(key)&&value!==null&&(!value.trim()||value.length>255))throw new TypeError('شناسه تصویر تلگرام معتبر نیست.');
  if(CAPTION_KEYS.has(key)&&value!==null&&value.length>1024)throw new RangeError('کپشن پوستر نمی‌تواند بیشتر از ۱۰۲۴ نویسه باشد.');
  if(BUTTON_KEYS.has(key)&&(value===null||!value.trim()||value.length>64))throw new RangeError('نام دکمه باید بین ۱ تا ۶۴ نویسه باشد.');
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
    registrationButtonLabel:v.registration_button_label,campaignsButtonLabel:v.campaigns_button_label
  };
}
export async function setBotSetting({key,value,adminTelegramId,executor=pool}={}){
  const normalized=validateBotSetting(key,value),actor=String(adminTelegramId??'');
  if(!/^\d{5,20}$/.test(actor))throw new TypeError('شناسه مدیر معتبر نیست.');
  await executor.execute('INSERT INTO bot_settings(setting_key,setting_value,updated_by) VALUES(?,?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value),updated_by=VALUES(updated_by),updated_at=UTC_TIMESTAMP()',[key,normalized,actor]);
  await executor.execute('INSERT INTO admin_audit_log(admin_telegram_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)',[actor,normalized===null||normalized===''?'bot_setting.cleared':'bot_setting.updated','bot_setting',null,JSON.stringify({settingKey:key})]);
}
