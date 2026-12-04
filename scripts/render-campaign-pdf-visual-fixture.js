import {writeFile} from 'node:fs/promises';
import {buildCampaignParticipantsPdf} from '../src/modules/campaigns/campaign-participant-pdf.service.js';

const executor={
  async execute(sql){
    if(sql.startsWith('SELECT id,title FROM campaigns')){
      return [[{id:12,title:'آزمایش راست‌به‌چپ'}]];
    }
    if(sql.startsWith('SELECT cc.sequence_number,p.phone,p.full_name')){
      return [[
        {sequence_number:1,phone:'09127137131',full_name:'علی رضایی'},
        {sequence_number:10608,phone:'+989126906908',full_name:'محمد محمدی'},
        {sequence_number:27,phone:'00989137007009',full_name:'نام نمونه فارسی'}
      ]];
    }
    if(sql.startsWith('INSERT INTO admin_audit_log')){
      return [{affectedRows:1}];
    }
    throw new Error('Unexpected SQL in PDF visual fixture: '+sql);
  }
};

const outputPath=process.argv[2]||'/tmp/ustore-vazirmatn-preview.pdf';
const result=await buildCampaignParticipantsPdf({
  campaignId:12,
  adminTelegramId:'123456789',
  executor
});
await writeFile(outputPath,result.buffer);
console.log('PDF_FIXTURE='+outputPath);
console.log('PDF_ROWS='+result.rowCount);
console.log('EXPECTED_PHONE=۰۹۱۲***۷۱۳۱');
