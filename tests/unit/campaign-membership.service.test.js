import test from 'node:test';
import assert from 'node:assert/strict';
import {assertCampaignChannelMembership,CampaignMembershipRequiredError,CampaignMembershipUnavailableError} from '../../src/modules/campaigns/campaign-membership.service.js';
import {BOT_SETTING_KEYS,validateBotSetting} from '../../src/modules/bot-settings/bot-settings.service.js';

function settingsExecutor(values={}){
  return {execute:async(_sql,keys)=>[keys.filter(key=>Object.hasOwn(values,key)).map(setting_key=>({setting_key,setting_value:values[setting_key]}))]};
}
const base={
  [BOT_SETTING_KEYS.campaignMembershipEnabled]:'1',
  [BOT_SETTING_KEYS.campaignMembershipChannelId]:'-1001234567890',
  [BOT_SETTING_KEYS.campaignMembershipChannelUrl]:'https://t.me/ustore_channel'
};

test('disabled channel membership does not call Telegram',async()=>{
  let called=false;
  const result=await assertCampaignChannelMembership({
    telegramUserId:123456,
    executor:settingsExecutor({...base,[BOT_SETTING_KEYS.campaignMembershipEnabled]:'0'}),
    telegram:{getChatMember:async()=>{called=true;}}
  });
  assert.deepEqual(result,{required:false,member:true});
  assert.equal(called,false);
});

test('channel members and administrators pass membership check',async()=>{
  for(const status of ['creator','administrator','member']){
    const result=await assertCampaignChannelMembership({
      telegramUserId:123456,executor:settingsExecutor(base),
      telegram:{getChatMember:async(chatId,userId)=>{assert.equal(chatId,base[BOT_SETTING_KEYS.campaignMembershipChannelId]);assert.equal(userId,123456);return {status};}}
    });
    assert.equal(result.member,true);
  }
});

test('restricted user passes only when Telegram marks is_member true',async()=>{
  await assertCampaignChannelMembership({telegramUserId:123456,executor:settingsExecutor(base),telegram:{getChatMember:async()=>({status:'restricted',is_member:true})}});
  await assert.rejects(
    assertCampaignChannelMembership({telegramUserId:123456,executor:settingsExecutor(base),telegram:{getChatMember:async()=>({status:'restricted',is_member:false})}}),
    CampaignMembershipRequiredError
  );
});

test('non-member receives required-membership error with configured join URL',async()=>{
  await assert.rejects(
    assertCampaignChannelMembership({telegramUserId:123456,executor:settingsExecutor(base),telegram:{getChatMember:async()=>({status:'left'})}}),
    error=>error instanceof CampaignMembershipRequiredError&&error.channelUrl===base[BOT_SETTING_KEYS.campaignMembershipChannelUrl]
  );
});

test('Telegram API failures fail closed as operational errors, not non-membership',async()=>{
  await assert.rejects(
    assertCampaignChannelMembership({telegramUserId:123456,executor:settingsExecutor(base),telegram:{getChatMember:async()=>{throw new Error('private details');}}}),
    CampaignMembershipUnavailableError
  );
});

test('enabled setting without channel configuration is unavailable',async()=>{
  await assert.rejects(
    assertCampaignChannelMembership({telegramUserId:123456,executor:settingsExecutor({[BOT_SETTING_KEYS.campaignMembershipEnabled]:'1'}),telegram:{getChatMember:async()=>({status:'member'})}}),
    CampaignMembershipUnavailableError
  );
});

test('membership setting validators reject malformed values',()=>{
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.campaignMembershipEnabled,'yes'));
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.campaignMembershipChannelId,'not-a-channel'));
  assert.throws(()=>validateBotSetting(BOT_SETTING_KEYS.campaignMembershipChannelUrl,'javascript:alert(1)'));
  assert.equal(validateBotSetting(BOT_SETTING_KEYS.campaignMembershipChannelId,'@ustore_channel'),'@ustore_channel');
});
