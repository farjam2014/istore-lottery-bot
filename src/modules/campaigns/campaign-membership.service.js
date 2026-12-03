import {getBotSettings} from '../bot-settings/bot-settings.service.js';

export class CampaignMembershipUnavailableError extends Error {
  constructor(){super('بررسی عضویت کانال در حال حاضر ممکن نیست. لطفاً کمی بعد دوباره تلاش کنید.');this.name='CampaignMembershipUnavailableError';this.code='CAMPAIGN_MEMBERSHIP_UNAVAILABLE';}
}
export class CampaignMembershipRequiredError extends Error {
  constructor(channelUrl){super('برای شرکت در این کمپین ابتدا باید عضو کانال رسمی شوید.');this.name='CampaignMembershipRequiredError';this.code='CAMPAIGN_MEMBERSHIP_REQUIRED';this.channelUrl=channelUrl;}
}

export async function assertCampaignChannelMembership({telegram,telegramUserId,executor}={}){
  const settings=await getBotSettings(executor);
  if(!settings.campaignMembershipEnabled)return {required:false,member:true};
  if(!settings.campaignMembershipChannelId||!settings.campaignMembershipChannelUrl||!telegram||typeof telegram.getChatMember!=='function'){
    throw new CampaignMembershipUnavailableError();
  }
  let member;
  try{
    const result=await telegram.getChatMember(settings.campaignMembershipChannelId,Number(telegramUserId));
    member=['creator','administrator','member'].includes(result?.status)||(result?.status==='restricted'&&result?.is_member===true);
  }catch{
    throw new CampaignMembershipUnavailableError();
  }
  if(!member)throw new CampaignMembershipRequiredError(settings.campaignMembershipChannelUrl);
  return {required:true,member:true};
}
