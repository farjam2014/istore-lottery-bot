import test from 'node:test';
import assert from 'node:assert/strict';
import {roleHasPermission} from '../../src/modules/admin/permissions.js';

test('finance manager can review and decide payment receipts',()=>{
  assert.equal(roleHasPermission('finance_manager','payment.read'),true);
  assert.equal(roleHasPermission('finance_manager','payment.review'),true);
});

test('campaign manager cannot approve or reject payment receipts',()=>{
  assert.equal(roleHasPermission('campaign_manager','payment.read'),false);
  assert.equal(roleHasPermission('campaign_manager','payment.review'),false);
});

test('support agent cannot access payment review operations',()=>{
  assert.equal(roleHasPermission('support_agent','payment.review'),false);
});

test('general manager receives the former super-admin operational permission set',()=>{
  for(const permission of ['dashboard.read','campaign.write','campaign.draw','participant.manage','payment.review','payment.settings','support.manage','report.read','discount.manage','store.manage'])assert.equal(roleHasPermission('general_manager',permission),true);
});
