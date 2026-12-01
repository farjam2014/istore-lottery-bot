import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const adminSource=readFileSync(new URL('../../src/bot/handlers/admin.handler.js',import.meta.url),'utf8');
const cardService=readFileSync(new URL('../../src/modules/payments/bank-card.service.js',import.meta.url),'utf8');
const migration=readFileSync(new URL('../../src/database/migrations/20261202_001_payment_card_posters.sql',import.meta.url),'utf8');

test('bank card wizard offers optional poster upload and /skip',()=>{
  assert.match(adminSource,/advancePaymentCardSession\(ctx,'instructions','poster',payload\)/);
  assert.match(adminSource,/مرحله اختیاری تصویر کارت بانکی/);
  assert.ok(adminSource.includes("if(/^\\/skip"));
  assert.ok(adminSource.includes("if(/^\\/remove"));
  assert.match(adminSource,/if\(value\.startsWith\('\/'\)&&cardSession\.step!=='poster'\)/);
  assert.ok(adminSource.includes("if(/^\\/skip"));
});

test('bank card wizard accepts photo and explicit poster removal on edit',()=>{
  assert.match(adminSource,/if\(cardSession\?\.step==='poster'\)/);
  assert.match(adminSource,/payload\.posterFileId=ctx\.message\.photo\.at\(-1\)\.file_id/);
  assert.match(adminSource,/\/remove را بفرستید/);
  assert.match(adminSource,/payload\.posterFileId=null/);
  assert.match(adminSource,/if\(cardSession\?\.step==='poster'\)return hasPermission\(id,'payment\.settings'\)/);
});

test('bank card service stores poster id and preserves it when caller omits posterFileId',()=>{
  assert.match(cardService,/poster_file_id/);
  assert.match(cardService,/if\(v\.posterFileId===undefined\)/);
});

test('poster migration adds nullable snapshots to cards and orders',()=>{
  assert.match(migration,/payment_bank_cards[\s\S]*poster_file_id VARCHAR\(1024\) NULL/);
  assert.match(migration,/payment_orders[\s\S]*card_poster_file_id VARCHAR\(1024\) NULL/);
});
