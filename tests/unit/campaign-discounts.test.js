import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateDiscount,validateDiscountRules,DISCOUNT_GROUPS} from '../../src/modules/discounts/discount.service.js';
import {CAMPAIGN_AUDIENCE_LABELS} from '../../src/modules/broadcast/campaign-broadcast.service.js';

test('a discount offer supports exactly one of the two approved product groups',()=>{
  const phone=validateDiscountRules({phone:{mode:'percent',percentBasisPoints:1250}});
  const accessories=validateDiscountRules({accessories:{mode:'fixed',fixedAmount:2_000_000}});
  assert.equal(phone.phone.percentBasisPoints,1250);
  assert.equal(accessories.accessories.fixedAmount,2_000_000);
  assert.deepEqual(Object.keys(DISCOUNT_GROUPS),['phone','accessories']);
  assert.throws(()=>validateDiscountRules({
    phone:{mode:'percent',percentBasisPoints:500},
    accessories:{mode:'fixed',fixedAmount:1000}
  }),/فقط یک گروه کالایی/);
  assert.throws(()=>validateDiscountRules({other:{mode:'fixed',fixedAmount:1000}}),/گروه کالایی/);
});

test('discount rules allow only percentage or fixed amount, never a combined method',()=>{
  assert.throws(()=>validateDiscountRules({phone:{mode:'both',percentBasisPoints:500,fixedAmount:500_000}}),/روش تخفیف/);
  assert.throws(()=>validateDiscountRules({phone:{mode:'cashback',percentBasisPoints:500}}),/روش تخفیف/);
  assert.throws(()=>validateDiscountRules({phone:{mode:'percent',percentBasisPoints:10001}}),/درصد تخفیف/);
  assert.throws(()=>validateDiscountRules({phone:{mode:'fixed',fixedAmount:0}}),/مبلغ ثابت/);
  assert.throws(()=>validateDiscountRules({}),/فقط یک گروه کالایی/);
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
