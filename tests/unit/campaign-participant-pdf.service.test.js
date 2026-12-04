import test from 'node:test';
import assert from 'node:assert/strict';
import {maskCampaignPhone,formatCampaignSequence,isolateLtrForPdf,reversePersianNumbersForPdf} from '../../src/modules/campaigns/campaign-participant-pdf.service.js';

test('campaign PDF masks exactly the three central phone digits',()=>{
  assert.equal(maskCampaignPhone('09126906908'),'۰۹۱۲xxx۶۹۰۸');
  assert.equal(maskCampaignPhone('+989126906908'),'۰۹۱۲xxx۶۹۰۸');
  assert.equal(maskCampaignPhone('00989126906908'),'۰۹۱۲xxx۶۹۰۸');
  assert.equal(maskCampaignPhone('9126906908'),'۰۹۱۲xxx۶۹۰۸');
  assert.equal(maskCampaignPhone('۰۹۱۲۶۹۰۶۹۰۸'),'۰۹۱۲xxx۶۹۰۸');
  assert.equal(maskCampaignPhone('٠٩١٢٦٩٠٦٩٠٨'),'۰۹۱۲xxx۶۹۰۸');
  assert.equal(maskCampaignPhone('123456'),'******');
  assert.equal(maskCampaignPhone('12345'),'*****');
});

test('PDF LTR isolation uses boundary marks without embedding controls',()=>{
  assert.equal(isolateLtrForPdf('۰۹۱۲xxx۷۱۳۱'),'\u200E۰۹۱۲xxx۷۱۳۱\u200E');
  assert.equal(isolateLtrForPdf('۱۰۶۰۸'),'\u200E۱۰۶۰۸\u200E');
});

test('campaign PDF displays only the sequential campaign code in Persian digits',()=>{
  assert.equal(formatCampaignSequence(10608),'۱۰۶۰۸');
  assert.throws(()=>formatCampaignSequence(0));
  assert.throws(()=>formatCampaignSequence('invalid'));
});


test('PDF reverses Persian numeral runs to preserve their visual order in RTL rendering',()=>{
  assert.equal(reversePersianNumbersForPdf('۱۲۳۴۵'),'۵۴۳۲۱');
  assert.equal(reversePersianNumbersForPdf('صفحه ۱۲ از ۳۴'),'صفحه ۲۱ از ۴۳');
  assert.equal(reversePersianNumbersForPdf('کمپین ۱۴۰۵ - کد ۱۲۳'),'کمپین ۵۰۴۱ - کد ۳۲۱');
  assert.equal(reversePersianNumbersForPdf('۰۹۱۲xxx۷۱۳۱'),'۱۳۱۷xxx۲۱۹۰');
  assert.equal(reversePersianNumbersForPdf('نام فارسی ۱۲۳ ABC ۴۵۶'),'نام فارسی ۳۲۱ ABC ۶۵۴');
  assert.equal(reversePersianNumbersForPdf('تنها ۷'),'تنها ۷');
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
  assert.ok(result.buffer.includes(Buffer.from('Vazirmatn')),'PDF must embed the Vazirmatn font family');
  assert.ok(calls.some(call=>call.sql.startsWith('INSERT INTO admin_audit_log')));
});


test('campaign participant PDF rejects oversized exports without recording a successful export audit',async()=>{
  const calls=[];
  const executor={execute:async(sql)=>{
    calls.push(sql);
    if(sql.startsWith('SELECT id,title FROM campaigns'))return [[{id:12,title:'کمپین آزمایشی'}]];
    if(sql.startsWith('SELECT cc.sequence_number,p.phone,p.full_name'))return [Array.from({length:50001},(_,index)=>({sequence_number:index+1,phone:'09126906908',full_name:'نام نمونه'}))];
    if(sql.startsWith('INSERT INTO admin_audit_log'))return [{affectedRows:1}];
    throw new Error('Unexpected SQL in oversized PDF test: '+sql);
  }};
  const {buildCampaignParticipantsPdf}=await import('../../src/modules/campaigns/campaign-participant-pdf.service.js');
  await assert.rejects(buildCampaignParticipantsPdf({campaignId:12,adminTelegramId:123456789,executor}),RangeError);
  assert.equal(calls.some(sql=>sql.startsWith('INSERT INTO admin_audit_log')),false);
});
