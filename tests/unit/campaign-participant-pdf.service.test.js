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

test('campaign participant PDF is generated with campaign-scoped sequential rows',async()=>{
  const calls=[];
  const executor={execute:async(sql,params)=>{
    calls.push({sql,params});
    if(sql.startsWith('SELECT id,title FROM campaigns'))return [[{id:12,title:'کمپین آزمایشی'}]];
    if(sql.startsWith('SELECT cc.sequence_number,p.phone,p.full_name'))return [[
      {sequence_number:1,phone:'09126906908',full_name:'نام نمونه'},
      {sequence_number:2,phone:'09137007009',full_name:'نام دوم'}
    ]];
    if(sql.startsWith('INSERT INTO admin_audit_log'))return [{affectedRows:1}];
    throw new Error('Unexpected SQL in PDF test: '+sql);
  }};
  const {buildCampaignParticipantsPdf}=await import('../../src/modules/campaigns/campaign-participant-pdf.service.js');
  const result=await buildCampaignParticipantsPdf({campaignId:12,adminTelegramId:123456789,executor});
  assert.equal(result.campaignTitle,'کمپین آزمایشی');
  assert.equal(result.rowCount,2);
  assert.equal(result.buffer.subarray(0,5).toString('ascii'),'%PDF-');
  assert.ok(calls.some(call=>call.sql.startsWith('INSERT INTO admin_audit_log')));
});
