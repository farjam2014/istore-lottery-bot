import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateDiscount,validateDiscountRules,DISCOUNT_GROUPS} from '../../src/modules/discounts/discount.service.js';
import {CAMPAIGN_AUDIENCE_LABELS} from '../../src/modules/broadcast/campaign-broadcast.service.js';

test('discount rules accept percentage, fixed, and combined rules for supported product groups',()=>{
  const rules=validateDiscountRules({
    phone:{mode:'percent',percentBasisPoints:1250},
    accessories:{mode:'fixed',fixedAmount:2_000_000},
    other:{mode:'both',percentBasisPoints:500,fixedAmount:500_000}
  });
  assert.equal(rules.phone.percentBasisPoints,1250);
  assert.equal(rules.accessories.fixedAmount,2_000_000);
  assert.equal(rules.other.mode,'both');
  assert.deepEqual(Object.keys(DISCOUNT_GROUPS),['phone','accessories','other']);
});

test('discount rules reject unsupported groups, invalid modes, and out-of-range values',()=>{
  assert.throws(()=>validateDiscountRules({food:{mode:'percent',percentBasisPoints:500}}),/گروه کالایی/);
  assert.throws(()=>validateDiscountRules({phone:{mode:'cashback',percentBasisPoints:500}}),/روش تخفیف/);
  assert.throws(()=>validateDiscountRules({phone:{mode:'percent',percentBasisPoints:10001}}),/درصد تخفیف/);
  assert.throws(()=>validateDiscountRules({phone:{mode:'fixed',fixedAmount:0}}),/مبلغ ثابت/);
  assert.throws(()=>validateDiscountRules({phone:{mode:'both',percentBasisPoints:500,fixedAmount:-1}}),/ترکیبی/);
  assert.throws(()=>validateDiscountRules({}),/حداقل یک گروه/);
});

test('percentage discount uses basis points and rounds down to whole tomans',()=>{
  const result=calculateDiscount({
    purchaseAmountToman:10_001,
    rule:{mode:'percent',percentBasisPoints:1500}
  });
  assert.deepEqual(result,{
    purchaseAmountToman:10_001,
    percentBasisPoints:1500,
    fixedDiscountToman:0,
    discountAmountToman:1500,
    finalAmountToman:8501
  });
});

test('fixed and combined discounts are capped at the purchase amount',()=>{
  const fixed=calculateDiscount({purchaseAmountToman:1_000_000,rule:{mode:'fixed',fixedAmount:2_000_000}});
  assert.equal(fixed.discountAmountToman,1_000_000);
  assert.equal(fixed.finalAmountToman,0);
  const combined=calculateDiscount({purchaseAmountToman:50_000_000,rule:{mode:'both',percentBasisPoints:1000,fixedAmount:1_000_000}});
  assert.equal(combined.discountAmountToman,6_000_000);
  assert.equal(combined.finalAmountToman,44_000_000);
});

test('discount calculations reject invalid purchase amounts and rules',()=>{
  assert.throws(()=>calculateDiscount({purchaseAmountToman:0,rule:{mode:'fixed',fixedAmount:1}}),/مبلغ خرید/);
  assert.throws(()=>calculateDiscount({purchaseAmountToman:100,rule:{mode:'unknown'}}),/قانون تخفیف/);
});

test('campaign broadcast audience labels cover only the supported campaign segments',()=>{
  assert.deepEqual(Object.keys(CAMPAIGN_AUDIENCE_LABELS),[
    'all_participants','winners','non_winners','codes_issued',
    'payment_approved','payment_pending','discount_issued','discount_unused'
  ]);
});
