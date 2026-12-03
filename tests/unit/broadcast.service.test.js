import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyBroadcastDeliveryError} from '../../src/modules/broadcast/broadcast.service.js';

test('broadcast rate limits are safely retried only when Telegram supplies retry_after',()=>{
  assert.deepEqual(classifyBroadcastDeliveryError({response:{error_code:429,parameters:{retry_after:17}}}),{
    status:'pending',errorCode:'telegram_rate_limited',retryAfter:17
  });
  assert.equal(classifyBroadcastDeliveryError({response:{error_code:429}}).status,'uncertain');
});

test('blocked and invalid recipients are terminal failures',()=>{
  assert.deepEqual(classifyBroadcastDeliveryError({response:{error_code:403}}),{
    status:'failed',errorCode:'recipient_unreachable',retryAfter:0
  });
  assert.deepEqual(classifyBroadcastDeliveryError({response:{error_code:400}}),{
    status:'failed',errorCode:'telegram_bad_request',retryAfter:0
  });
});

test('ambiguous delivery errors become uncertain and are not automatically retried',()=>{
  assert.deepEqual(classifyBroadcastDeliveryError(new Error('network timeout')),{
    status:'uncertain',errorCode:'delivery_outcome_unknown',retryAfter:0
  });
  assert.equal(classifyBroadcastDeliveryError({response:{error_code:500}}).status,'uncertain');
});
