import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isRegistrationUpdateAllowed} from '../../src/bot/middleware/registration-gate.js';
test('registration does not require privacy acknowledgement',()=>{assert.equal(isRegistrationUpdateAllowed({callbackData:'registration:start'}),true);assert.equal(isRegistrationUpdateAllowed({message:{text:'ثبت‌نام'}}),true);});
test('participant registration code contains no consent tracking',()=>{for(const path of ['../../src/bot/handlers/registration.handler.js','../../src/modules/participants/participant.repository.js','../../src/modules/participants/participant.service.js'])assert.doesNotMatch(readFileSync(new URL(path,import.meta.url),'utf8'),/privacyConsent|privacy_consent|acceptPrivacyConsentSession|updatePrivacyConsent/);});
