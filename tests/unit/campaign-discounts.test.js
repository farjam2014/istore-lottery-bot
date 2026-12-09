import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateDiscount,validateDiscountRules} from '../../src/modules/discounts/discount.service.js';
import {CAMPAIGN_AUDIENCE_LABELS} from '../../src/modules/broadcast/campaign-broadcast.service.js';

test('a campaign discount offer supports multiple dynamically identified product groups with independent rules',()=>{
  const rules=validateDiscountRules({
    11:{mode:'percent',percentBasisPoints:1250},
    28:{mode:'fixed',fixedAmount:2_000_000},
    93:{mode:'percent',percentBasisPoints:750}
  });
  assert.deepEqual(Object.keys(rules),['11','28','93']);
  assert.equal(rules['11'].percentBasisPoints,1250);
  assert.equal(rules['28'].fixedAmount,2_000_000);
  assert.equal(rules['93'].percentBasisPoints,750);
  assert.equal(rules['11'].groupId,11);
});

test('discount rules reject missing or malformed product group identifiers',()=>{
  assert.throws(()=>validateDiscountRules({}),/حداقل یک گروه/);
  assert.throws(()=>validateDiscountRules({phone:{mode:'percent',percentBasisPoints:500}}),/گروه کالایی/);
  assert.throws(()=>validateDiscountRules({0:{mode:'fixed',fixedAmount:1000}}),/گروه کالایی/);
  assert.throws(()=>validateDiscountRules({'-1':{mode:'fixed',fixedAmount:1000}}),/گروه کالایی/);
});

test('each selected product group must have exactly one valid discount method',()=>{
  assert.throws(()=>validateDiscountRules({1:{mode:'both',percentBasisPoints:500,fixedAmount:500_000}}),/روش تخفیف/);
  assert.throws(()=>validateDiscountRules({2:{mode:'cashback',percentBasisPoints:500}}),/روش تخفیف/);
  assert.throws(()=>validateDiscountRules({3:{mode:'percent',percentBasisPoints:10001}}),/درصد تخفیف/);
  assert.throws(()=>validateDiscountRules({4:{mode:'fixed',fixedAmount:0}}),/مبلغ ثابت/);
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

test('fixed discounts are capped at the purchase amount',()=>{
  const fixed=calculateDiscount({purchaseAmountToman:1_000_000,rule:{mode:'fixed',fixedAmount:2_000_000}});
  assert.equal(fixed.discountAmountToman,1_000_000);
  assert.equal(fixed.finalAmountToman,0);
});

test('discount calculations reject invalid purchase amounts and rules',()=>{
  assert.throws(()=>calculateDiscount({purchaseAmountToman:0,rule:{mode:'fixed',fixedAmount:1}}),/مبلغ خرید/);
  assert.throws(()=>calculateDiscount({purchaseAmountToman:100,rule:{mode:'unknown'}}),/قانون تخفیف/);
  assert.throws(()=>calculateDiscount({purchaseAmountToman:100,rule:{mode:'percent',percentBasisPoints:10001}}),/درصد تخفیف/);
});

test('campaign messaging is limited to the three agreed audience segments',()=>{
  assert.deepEqual(Object.keys(CAMPAIGN_AUDIENCE_LABELS),[
    'all_participants','winners','non_winners'
  ]);
});
