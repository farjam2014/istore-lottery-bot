import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {envSchema} from '../../src/config/env-schema.js';
import {isRegistrationUpdateAllowed} from '../../src/bot/middleware/registration-gate.js';
const base={NODE_ENV:'production',BOT_TOKEN:'12345678901234567890:test-token',BOT_ADMIN_IDS:'123456789',MYSQL_HOST:'127.0.0.1',MYSQL_PORT:'3306',MYSQL_DATABASE:'ustore_test',MYSQL_USER:'ustore',MYSQL_PASSWORD:'test'};
test('production configuration no longer requires a privacy notice URL or version',()=>{assert.equal(envSchema.safeParse(base).success,true);});
test('registration starts directly without a privacy acknowledgement callback',()=>{
 assert.equal(isRegistrationUpdateAllowed({callbackData:'registration:start'}),true);
 assert.equal(isRegistrationUpdateAllowed({message:{text:'ثبت‌نام'}}),true);
 assert.equal(isRegistrationUpdateAllowed({callbackData:'registration:cancel:12345'}),true);
 assert.equal(isRegistrationUpdateAllowed({callbackData:'pa:-1:v1'}),false);
});
test('registration and profile middleware contain no mandatory privacy-notice gate',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/registration.handler.js',import.meta.url),'utf8');
 const gate=readFileSync(new URL('../../src/bot/middleware/profile-gate.js',import.meta.url),'utf8');
 const keyboard=readFileSync(new URL('../../src/bot/keyboards/user.keyboard.js',import.meta.url),'utf8');
 const service=readFileSync(new URL('../../src/modules/participants/participant.service.js',import.meta.url),'utf8');
 assert.doesNotMatch(handler,/privacyNotice|privacyConsent|PRIVACY_NOTICE|\bpa:/);
 assert.doesNotMatch(gate,/privacyNotice|privacyConsent|PRIVACY_NOTICE|\bpa:/);
 assert.doesNotMatch(keyboard,/privacyNoticeKeyboard|خواندم و می‌پذیرم/);
 assert.match(service,/export const acceptPrivacyConsentSession=repo\.acceptPrivacyConsentSession/);
 assert.match(service,/export const updatePrivacyConsent=repo\.updatePrivacyConsent/);
 assert.doesNotMatch(handler,/acceptPrivacyConsent|updatePrivacyConsent|privacyNoticeKeyboard/);
});
test('registration retains verified phone sharing, cancellation, and replay protection',()=>{
 const handler=readFileSync(new URL('../../src/bot/handlers/registration.handler.js',import.meta.url),'utf8');
 assert.match(handler,/contact\.user_id/);assert.match(handler,/advanceSession/);
 assert.match(handler,/isOlderRegistrationReplay/);assert.match(handler,/registration:cancel/);
});
