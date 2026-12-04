import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeActorId} from '../../src/modules/bot-menu-buttons/bot-menu-buttons.service.js';

test('custom menu actor IDs accept numeric Telegram IDs from 5 through 20 digits',()=>{
  assert.equal(normalizeActorId('12345'),'12345');
  assert.equal(normalizeActorId('12345678901234567890'),'12345678901234567890');
});

test('custom menu actor IDs reject non-digits and values outside the supported length',()=>{
  for(const value of ['1234','123456789012345678901','12abc45','12 345','-12345','',null,undefined]){
    assert.throws(()=>normalizeActorId(value),{name:'TypeError',message:'شناسه مدیر معتبر نیست.'});
  }
});
