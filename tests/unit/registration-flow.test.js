import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isRegistrationUpdateAllowed} from '../../src/bot/middleware/registration-gate.js';
test('registration does not require privacy acknowledgement',()=>{assert.equal(isRegistrationUpdateAllowed({callbackData:'registration:start'}),true);assert.equal(isRegistrationUpdateAllowed({message:{text:'ثبت‌نام'}}),true);});
test('participant registration code contains no consent tracking',()=>{for(const path of ['../../src/bot/handlers/registration.handler.js','../../src/modules/participants/participant.repository.js','../../src/modules/participants/participant.service.js'])assert.doesNotMatch(readFileSync(new URL(path,import.meta.url),'utf8'),/privacyConsent|privacy_consent|acceptPrivacyConsentSession|updatePrivacyConsent/);});

test('registration completion inserts the participant profile before clearing its temporary session',()=>{
  const repository=readFileSync(new URL('../../src/modules/participants/participant.repository.js',import.meta.url),'utf8');
  const completion=repository.slice(repository.indexOf('export async function completeProfileFromSession'));
  const insert=completion.indexOf("INSERT INTO participants(telegram_user_id,telegram_username,full_name,phone,instagram_handle)");
  const clear=completion.indexOf("DELETE FROM telegram_user_sessions");
  assert.ok(insert>=0,'Registration completion must persist the permanent participant profile.');
  assert.ok(clear>insert,'Temporary registration session may be cleared only after profile insertion.');
});
