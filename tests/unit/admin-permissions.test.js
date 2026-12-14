import test from 'node:test';
import assert from 'node:assert/strict';
import {roleHasPermission,rolePermissions,assignableRoles} from '../../src/modules/admin/permissions.js';

test('system owner has every permission',()=>{
  for(const permission of ['dashboard.read','campaign.write','participant.manage','payment.review','support.manage','report.read'])assert.equal(roleHasPermission('system_owner',permission),true);
});
test('general manager has every operational permission',()=>{
  for(const permission of ['dashboard.read','campaign.read','campaign.write','campaign.draw','participant.read','participant.directory.read','participant.export','participant.manage','payment.read','payment.review','payment.settings','payment.export','support.read','support.reply','support.manage','report.read','discount.manage','discount.redeem','store.manage'])assert.equal(roleHasPermission('general_manager',permission),true);
});
test('campaign manager is limited to campaigns and participant read',()=>{
  assert.equal(roleHasPermission('campaign_manager','campaign.write'),true);
  assert.equal(roleHasPermission('campaign_manager','participant.read'),true);
  assert.equal(roleHasPermission('campaign_manager','campaign.draw'),false);
  for(const permission of ['payment.review','payment.settings','support.reply','support.manage','report.read','participant.manage'])assert.equal(roleHasPermission('campaign_manager',permission),false);
});
test('finance manager can review payments but cannot manage campaigns or support',()=>{
  for(const permission of ['payment.read','payment.review','payment.settings','payment.export','report.read'])assert.equal(roleHasPermission('finance_manager',permission),true);
  assert.equal(roleHasPermission('finance_manager','participant.read'),false);
  assert.equal(roleHasPermission('finance_manager','participant.directory.read'),false);
  for(const permission of ['campaign.write','support.reply','support.manage','participant.manage'])assert.equal(roleHasPermission('finance_manager',permission),false);
});
test('support agent can manage tickets but cannot access finance or campaigns',()=>{
  for(const permission of ['support.read','support.reply','support.manage'])assert.equal(roleHasPermission('support_agent',permission),true);
  assert.equal(roleHasPermission('support_agent','participant.read'),false);
  for(const permission of ['payment.read','payment.review','payment.settings','campaign.write','report.read','participant.manage'])assert.equal(roleHasPermission('support_agent',permission),false);
});
test('store manager has access only to storefront management',()=>{
  assert.deepEqual(rolePermissions.store_manager,['store.manage']);
  assert.equal(roleHasPermission('store_manager','store.manage'),true);
  for(const permission of ['dashboard.read','campaign.write','campaign.read','participant.read','participant.export','payment.read','payment.review','payment.settings','support.read','support.reply','support.manage','report.read','discount.manage','discount.redeem'])assert.equal(roleHasPermission('store_manager',permission),false);
});
test('only general managers and operational roles are assignable through the system-owner role UI',()=>{
  assert.deepEqual(assignableRoles,['store_manager','campaign_manager','finance_manager','support_agent','general_manager']);
});
