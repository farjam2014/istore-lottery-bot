import {getBotSettings} from '../../modules/bot-settings/bot-settings.service.js';
import {listBotMenuButtons} from '../../modules/bot-menu-buttons/bot-menu-buttons.service.js';
import {userMenuKeyboard} from '../keyboards/user.keyboard.js';
import {screenWithPoster,screenWithoutPoster} from './poster-screen.js';

export async function showUserMenu(ctx,text,{screenReply}={}){
  const [settings,customButtons]=await Promise.all([getBotSettings(),listBotMenuButtons({activeOnly:true})]);
  const keyboard=userMenuKeyboard(settings.campaignsMenuButtonText,customButtons,{orders:settings.ordersMenuButtonText,codes:settings.codesMenuButtonText,account:settings.accountMenuButtonText,history:settings.historyMenuButtonText,discounts:settings.discountsMenuButtonText,support:settings.supportMenuButtonText,store:settings.storeMenuButtonText},{enabled:{campaigns:settings.campaignsMenuEnabled,orders:settings.ordersMenuEnabled,codes:settings.codesMenuEnabled,account:settings.accountMenuEnabled,history:settings.historyMenuEnabled,discounts:settings.discountsMenuEnabled,support:settings.supportMenuEnabled,store:settings.storeMenuEnabled},layout:{campaigns:settings.campaignsMenuLayout,orders:settings.ordersMenuLayout,codes:settings.codesMenuLayout,account:settings.accountMenuLayout,history:settings.historyMenuLayout,discounts:settings.discountsMenuLayout,support:settings.supportMenuLayout,store:settings.storeMenuLayout}});
  if(ctx.callbackQuery?.message){
    if(settings.homeMenuPosterFileId)return screenWithPoster(ctx,settings.homeMenuPosterFileId,settings.homeMenuPosterCaption??text,keyboard);
    if(ctx.callbackQuery.message.photo?.length){
      try{return await ctx.editMessageCaption(text,keyboard);}
      catch(error){if(/message is not modified/i.test(String(error?.message||'')))return;throw error;}
    }
    if(screenReply)return screenWithoutPoster(ctx,text,keyboard,screenReply);
  }
  if(settings.homeMenuPosterFileId)return ctx.replyWithPhoto(settings.homeMenuPosterFileId,{caption:settings.homeMenuPosterCaption??text,reply_markup:keyboard.reply_markup});
  return ctx.reply(text,keyboard);
}
