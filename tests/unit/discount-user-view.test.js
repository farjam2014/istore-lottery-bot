import test from 'node:test';
import assert from 'node:assert/strict';
import {
  discountCodeStatusLabel,
  discountRedemptionStatusLabel,
  discountRuleDescription
} from '../../src/modules/discounts/discount-user-view.js';

test('discount rule descriptions show the configured percentage or fixed amount',()=>{
  assert.equal(discountRuleDescription({label:'گوشی موبایل',mode:'percent',percentBasisPoints:250}), 'گوشی موبایل — ۲٫۵٪ تخفیف');
  assert.equal(discountRuleDescription({label:'لوازم جانبی',mode:'fixed',fixedAmount:500000}), 'لوازم جانبی — ۵۰۰٬۰۰۰ تومان تخفیف');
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
