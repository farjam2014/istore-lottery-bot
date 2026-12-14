import {getBotSettings} from '../../modules/bot-settings/bot-settings.service.js';
import {listBotMenuButtons} from '../../modules/bot-menu-buttons/bot-menu-buttons.service.js';
import {userMenuKeyboard} from '../keyboards/user.keyboard.js';
import {screenWithPoster,screenWithoutPoster} from './poster-screen.js';

export async function showUserMenu(ctx,text,{screenReply}={}){
  const [settings,customButtons]=await Promise.all([getBotSettings(),listBotMenuButtons({activeOnly:true})]);
  const keyboard=userMenuKeyboard(settings.campaignsMenuButtonText,customButtons,{orders:settings.ordersMenuButtonText,codes:settings.codesMenuButtonText,account:settings.accountMenuButtonText,history:settings.historyMenuButtonText,discounts:settings.discountsMenuButtonText,support:settings.supportMenuButtonText});
  if(ctx.callbackQuery?.message){
    if(settings.homeMenuPosterFileId)return screenWithPoster(ctx,settings.homeMenuPosterFileId,settings.homeMenuPosterCaption??text,keyboard);
    if(screenReply)return screenWithoutPoster(ctx,text,keyboard,screenReply);
  }
  if(settings.homeMenuPosterFileId)return ctx.replyWithPhoto(settings.homeMenuPosterFileId,{caption:settings.homeMenuPosterCaption??text,reply_markup:keyboard.reply_markup});
  return ctx.reply(text,keyboard);
}
