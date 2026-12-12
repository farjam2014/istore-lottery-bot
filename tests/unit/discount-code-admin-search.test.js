import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDiscountCodeSearch,
  paginateDiscountCodeResults,
  discountCodeAdminStatus,
  discountCodeAdminStatusLabel,
  discountRedemptionAdminStatusLabel,
  discountCodeSearchStatusPredicate
} from '../../src/modules/discounts/discount-code-search.js';

test('discount code search normalizes Persian and Arabic digits and matches canonical Iranian phone format',()=>{
  const search=buildDiscountCodeSearch('۰۹۱۲٣٤٥٦٧٨٩٠');
  assert.equal(search.query,'091234567890');
  assert.ok(search.params.includes('%+9891234567890%'));
  assert.ok(search.params.includes('%091234567890%'));
  assert.ok(search.params.includes('091234567890')); // exact Telegram-ID candidate for numeric queries
});

test('discount code search supports exact Telegram IDs and usernames with or without @',()=>{
  const id=buildDiscountCodeSearch('۱۲۳۴۵۶۷۸');
  assert.ok(id.where.includes('CAST(p.telegram_user_id AS CHAR)=?'));
  assert.ok(id.params.includes('12345678'));
  const username=buildDiscountCodeSearch('@iStore.Shop');
  assert.ok(username.params.includes('%iStore.Shop%'));
  assert.ok(!buildDiscountCodeSearch('@').params.includes('%%'),'A lone @ must not turn username search into a match-all query.');
});

test('discount code search escapes SQL LIKE wildcard and escape characters',()=>{
  const search=buildDiscountCodeSearch('UST!%_CODE');
  assert.ok(search.params.includes('%UST!!!%!_CODE%'));
});

test('discount code search rejects empty input and bounds long queries',()=>{
  assert.throws(()=>buildDiscountCodeSearch('   '),/خالی/);
  assert.equal(buildDiscountCodeSearch('x'.repeat(150)).query.length,100);
});

test('discount code result pagination clamps invalid and stale pages',()=>{
  assert.deepEqual(paginateDiscountCodeResults(99,11),{page:2,pages:3,offset:10,total:11,limit:5});
  assert.deepEqual(paginateDiscountCodeResults(-1,11),{page:0,pages:3,offset:0,total:11,limit:5});
  assert.deepEqual(paginateDiscountCodeResults('bad',0),{page:0,pages:1,offset:0,total:0,limit:5});
});

test('discount code status exposes expiry without mutating persisted code state',()=>{
  assert.equal(discountCodeAdminStatus({status:'issued',is_expired:1}),'expired');
  assert.equal(discountCodeAdminStatus({status:'issued',is_expired:0}),'issued');
  assert.equal(discountCodeAdminStatus({status:'redeemed',is_expired:0}),'redeemed');
  assert.equal(discountCodeAdminStatus({status:'reserved',is_reserved_expired:1}),'expired');
  assert.equal(discountCodeAdminStatusLabel.reserved,'رزروشده؛ در انتظار تأیید مشتری');
  assert.equal(discountRedemptionAdminStatusLabel.pending_confirmation,'در انتظار تأیید مشتری');
});

test('discount code status filters map only to existing persisted states',()=>{
  assert.match(discountCodeSearchStatusPredicate.unused,/d.status='issued'/);
  assert.match(discountCodeSearchStatusPredicate.redeemed,/d.status='redeemed'/);
  assert.match(discountCodeSearchStatusPredicate.expired,/expires_at<=UTC_TIMESTAMP/);
  assert.match(discountCodeSearchStatusPredicate.expired,/reserved_until<=UTC_TIMESTAMP/);
  assert.match(discountCodeSearchStatusPredicate.pending,/d.status='reserved'/);
  assert.match(discountCodeSearchStatusPredicate.pending,/reserved_until>UTC_TIMESTAMP/);
  assert.doesNotMatch(Object.values(discountCodeSearchStatusPredicate).join(' '),/pending_admin_approval/);
});
