import {getBotSettings} from '../../modules/bot-settings/bot-settings.service.js';
import {screenWithPoster,screenWithoutPoster} from './poster-screen.js';

const USER_SECTION_POSTERS=Object.freeze({
  orders:{file:'ordersPosterFileId',caption:'ordersPosterCaption',fallback:'سفارش‌های شما\nدر این بخش می‌توانید سفارش‌ها و وضعیت پرداخت خود را مشاهده کنید.'},
  codes:{file:'codesPosterFileId',caption:'codesPosterCaption',fallback:'کدهای اختصاصی شما\nکدهای قرعه‌کشی صادرشده برای کمپین‌ها در این بخش در دسترس هستند.'},
  account:{file:'accountPosterFileId',caption:'accountPosterCaption',fallback:'حساب کاربری شما\nاطلاعات حساب و درخواست‌های اصلاح مشخصات از این بخش مدیریت می‌شود.'},
  history:{file:'historyPosterFileId',caption:'historyPosterCaption',fallback:'سوابق شرکت شما\nسوابق حضور و وضعیت شرکت شما در کمپین‌ها در این بخش نمایش داده می‌شود.'},
  discounts:{file:'discountsPosterFileId',caption:'discountsPosterCaption',fallback:'تخفیف‌های شما\nکدهای تخفیف، وضعیت و جزئیات استفاده از آن‌ها را اینجا مشاهده کنید.'},
  support:{file:'supportPosterFileId',caption:'supportPosterCaption',fallback:'پشتیبانی کاربران\nبرای ثبت درخواست جدید یا پیگیری تیکت‌های قبلی از گزینه‌های زیر استفاده کنید.'}
});

export async function showUserSection(ctx,section,text,keyboard,screenReply,settingsLoader=getBotSettings){
  const target=USER_SECTION_POSTERS[section];
  if(!target)throw new TypeError('بخش کاربر برای نمایش پوستر معتبر نیست.');
  const settings=await settingsLoader();
  const fileId=settings[target.file];
  if(fileId)return screenWithPoster(ctx,fileId,settings[target.caption]??target.fallback,keyboard);
  return screenWithoutPoster(ctx,text,keyboard,screenReply);
}
