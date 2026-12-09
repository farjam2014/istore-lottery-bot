import {createBot} from './bot/register.js';
import {pingDatabase,pool,adminLockPool} from './database/pool.js';
import {logger} from './shared/logger.js';
import {expirePendingOrders} from './modules/payments/payment.service.js';
import {processNotificationOutbox} from './modules/notifications/outbox.worker.js';
import {processBroadcastQueue} from './modules/broadcast/broadcast.service.js';
import {processUpdateInbox} from './bot/update-inbox.worker.js';
import {cleanupExpiredRetentionRows} from './modules/privacy/retention-cleanup.worker.js';
import {processCampaignSchedule} from './modules/campaigns/campaign-scheduler.js';
import {processDiscountOfferIssuance,expireDiscountRedemptions} from './modules/discounts/discount.service.js';
import {loadDrawKeyring} from './modules/draw/draw-keyring.js';
import {config} from './config/env.js';
import {assertRuntimeCredentialsSeparated} from './database/migration-credentials.js';

function safeErrorContext(error){
 const context={};
 if(error&&typeof error==='object'){
  if(typeof error.name==='string'&&/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name))context.errorName=error.name;
  if(typeof error.code==='string'&&/^[A-Z0-9_]{1,64}$/.test(error.code))context.errorCode=error.code;
  if(Number.isSafeInteger(error.errno))context.errorNumber=error.errno;
 }
 return context;
}

async function main(){
 assertRuntimeCredentialsSeparated(config);
 const drawKeyringConfigured=Boolean(config.DRAW_SEED_ENCRYPTION_KEYS||config.DRAW_SEED_ENCRYPTION_KEY);
 if(config.NODE_ENV==='production'||drawKeyringConfigured)loadDrawKeyring(config);
 await pingDatabase();
 logger.info('Database connection established');
 const bot=createBot();
 const webhookInfo=await bot.telegram.getWebhookInfo();
 if(webhookInfo?.url){
  logger.warn({webhookConfigured:true},'A stale webhook was found; removing it before long polling. Pending updates are preserved.');
  await bot.telegram.deleteWebhook({drop_pending_updates:false});
 }
 let expiryRunning=false,outboxRunning=false,broadcastRunning=false,campaignScheduleRunning=false,updateInboxRunning=false,retentionCleanupRunning=false,discountIssuanceRunning=false,discountExpiryRunning=false;
 const expiryTimer=setInterval(async()=>{
  if(expiryRunning)return;expiryRunning=true;
  try{const count=await expirePendingOrders();if(count)logger.info({count},'Expired payment orders and released reservations');}
  catch(error){logger.error({err:error},'Payment expiry worker failed');}
  finally{expiryRunning=false;}
 },60_000);
 const discountIssuanceTimer=setInterval(async()=>{
  if(discountIssuanceRunning)return;discountIssuanceRunning=true;
  try{const result=await processDiscountOfferIssuance({limit:25});if(result.processed)logger.info(result,'Campaign discount code issuance processed');}
  catch(error){logger.error({err:error},'Campaign discount issuance worker failed');}
  finally{discountIssuanceRunning=false;}
 },5_000);
 const discountExpiryTimer=setInterval(async()=>{
  if(discountExpiryRunning)return;discountExpiryRunning=true;
  try{const result=await expireDiscountRedemptions();if(result.redemptions||result.codes)logger.info(result,'Discount redemptions and expired codes processed');}
  catch(error){logger.error({err:error},'Discount expiry worker failed');}
  finally{discountExpiryRunning=false;}
 },60_000);
 const campaignScheduleTimer=setInterval(async()=>{
  if(campaignScheduleRunning)return;campaignScheduleRunning=true;
  try{const count=await processCampaignSchedule();if(count)logger.info({count},'Campaign schedule transitions processed');}
  catch(error){logger.error({err:error},'Campaign scheduler failed');}
  finally{campaignScheduleRunning=false;}
 },60_000);
 const updateInboxTimer=setInterval(async()=>{
  if(updateInboxRunning)return;updateInboxRunning=true;
  try{const result=await processUpdateInbox(bot,{limit:10});if(result.scanned)logger.info(result,'Durable Telegram update inbox recovery scanned');}
  catch(error){logger.error({reason:'update_inbox_worker_failed',...safeErrorContext(error)},'Durable Telegram update inbox recovery failed');}
  finally{updateInboxRunning=false;}
 },15_000);
 const outboxTimer=setInterval(async()=>{
  if(outboxRunning)return;outboxRunning=true;
  try{const result=await processNotificationOutbox(bot.telegram);if(result.claimed)logger.info(result,'Notification outbox processed');}
  catch(error){logger.error({err:error},'Notification outbox worker failed');}
  finally{outboxRunning=false;}
 },15_000);
 const broadcastTimer=setInterval(async()=>{
  if(broadcastRunning)return;broadcastRunning=true;
  try{const result=await processBroadcastQueue(bot.telegram,{limit:10});if(result.claimed)logger.info(result,'Broadcast delivery worker processed recipients');}
  catch(error){logger.error({reason:'broadcast_worker_failed',...safeErrorContext(error)},'Broadcast delivery worker failed');}
  finally{broadcastRunning=false;}
 },5_000);
 const runRetentionCleanup=async()=>{
  if(retentionCleanupRunning)return;retentionCleanupRunning=true;
  try{const result=await cleanupExpiredRetentionRows();if(result.deleted||result.redacted)logger.info(result,'Retention cleanup completed');}
  catch(error){logger.error({err:error},'Retention cleanup worker failed');}
  finally{retentionCleanupRunning=false;}
 };
 let retentionCleanupTimer=null;
 if(config.RETENTION_CLEANUP_ENABLED){
  retentionCleanupTimer=setInterval(runRetentionCleanup,15*60_000);
  retentionCleanupTimer.unref?.();
  void runRetentionCleanup();
 }else{
  logger.warn({enabled:false},'Retention cleanup is disabled pending explicit business/legal approval');
 }
 expiryTimer.unref?.();outboxTimer.unref?.();broadcastTimer.unref?.();campaignScheduleTimer.unref?.();updateInboxTimer.unref?.();discountIssuanceTimer.unref?.();discountExpiryTimer.unref?.();
 const shutdown=async signal=>{
  logger.info({signal},'Shutting down');
  clearInterval(expiryTimer);clearInterval(outboxTimer);clearInterval(broadcastTimer);clearInterval(campaignScheduleTimer);clearInterval(updateInboxTimer);clearInterval(retentionCleanupTimer);clearInterval(discountIssuanceTimer);clearInterval(discountExpiryTimer);
  try{bot.stop(signal);}catch{}
  await Promise.all([pool.end(),adminLockPool.end()]);
  process.exit(0);
 };
 process.once('SIGINT',()=>shutdown('SIGINT'));
 process.once('SIGTERM',()=>shutdown('SIGTERM'));
 await bot.launch({dropPendingUpdates:false});
 logger.info('Telegram bot launched with long polling');
}
main().catch(error=>{logger.fatal({err:error},'Startup failed');process.exit(1);});
