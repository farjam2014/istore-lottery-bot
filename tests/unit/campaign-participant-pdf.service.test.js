import test from 'node:test';
import assert from 'node:assert/strict';
import {maskCampaignPhone,formatCampaignSequence} from '../../src/modules/campaigns/campaign-participant-pdf.service.js';

test('campaign PDF masks exactly the three central phone digits',()=>{
  assert.equal(maskCampaignPhone('09126906908'),'0912***6908');
  assert.equal(maskCampaignPhone('+989126906908'),'+98912***6908');
});

test('campaign PDF displays only the sequential campaign code in Persian digits',()=>{
  assert.equal(formatCampaignSequence(10608),'۱۰۶۰۸');
  assert.throws(()=>formatCampaignSequence(0));
  assert.throws(()=>formatCampaignSequence('invalid'));
});
