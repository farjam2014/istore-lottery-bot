import test from 'node:test';
import assert from 'node:assert/strict';
import {toCsv} from '../../src/shared/csv.js';
import {calculateDiscount} from '../../src/modules/discounts/discount.service.js';
import {
  discountCodeStatusLabel,
  discountRedemptionStatusLabel,
  discountRuleDescription
} from '../../src/modules/discounts/discount-user-view.js';

test('discount rule descriptions show the configured percentage or fixed amount',()=>{
  assert.equal(discountRuleDescription({label:'گوشی موبایل',mode:'percent',percentBasisPoints:250}), 'گوشی موبایل — ۲٫۵٪ تخفیف');
  assert.equal(discountRuleDescription({label:'لوازم جانبی',mode:'fixed',fixedAmount:500000}), 'لوازم جانبی — ۵۰۰٬۰۰۰ ریال تخفیف');
});

test('discount code statuses have explicit participant-facing labels',()=>{
  assert.equal(discountCodeStatusLabel('issued'),'قابل استفاده');
  assert.equal(discountCodeStatusLabel('reserved'),'رزروشده؛ در انتظار تأیید خرید');
  assert.equal(discountCodeStatusLabel('redeemed'),'استفاده‌شده');
  assert.equal(discountCodeStatusLabel('expired'),'منقضی‌شده');
});

test('discount redemption history distinguishes pending, confirmed, rejected, and expired attempts',()=>{
  assert.equal(discountRedemptionStatusLabel('pending_confirmation'),'در انتظار تأیید شما');
  assert.equal(discountRedemptionStatusLabel('confirmed'),'خرید تأیید و کد مصرف شد');
  assert.equal(discountRedemptionStatusLabel('rejected'),'اطلاعات خرید رد شده');
  assert.equal(discountRedemptionStatusLabel('expired'),'مهلت استعلام پایان یافته');
});


test('fixed discounts and purchase amounts are calculated consistently in rial',()=>{
  const result=calculateDiscount({purchaseAmountToman:50000000,rule:{mode:'fixed',fixedAmount:20000000}});
  assert.equal(result.purchaseAmountToman,50000000);
  assert.equal(result.fixedDiscountToman,20000000);
  assert.equal(result.discountAmountToman,20000000);
  assert.equal(result.finalAmountToman,30000000);
});

test('percentage discounts are calculated from the rial purchase amount',()=>{
  const result=calculateDiscount({purchaseAmountToman:50000000,rule:{mode:'percent',percentBasisPoints:250}});
  assert.equal(result.discountAmountToman,1250000);
  assert.equal(result.finalAmountToman,48750000);
});

test('fixed discount is capped at the purchase amount',()=>{
  const result=calculateDiscount({purchaseAmountToman:10000000,rule:{mode:'fixed',fixedAmount:20000000}});
  assert.equal(result.discountAmountToman,10000000);
  assert.equal(result.finalAmountToman,0);
});


test('discount CSV values are quoted and formula-like fields are neutralized',()=>{
  const csv=toCsv([{code:'UST-123',full_name:'نام، "نمونه"',phone:'=1+1'}],['code','full_name','phone']);
  assert.ok(csv.startsWith('\\uFEFFcode,full_name,phone'));
  assert.ok(csv.includes('"UST-123"'));
  assert.ok(csv.includes('"نام، ""نمونه"""'));
  assert.ok(csv.includes('"\'=1+1"'));
});
