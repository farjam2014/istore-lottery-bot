import {createRequire} from 'node:module';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pool} from '../../database/pool.js';
import {getCorrelationId} from '../../shared/request-context.js';

const require=createRequire(import.meta.url);
const pdfmake=require('pdfmake-rtl');

const persianDigits='۰۱۲۳۴۵۶۷۸۹';
function toPersianDigits(value){return String(value).replace(/[0-9]/g,digit=>persianDigits[Number(digit)]);}
export function maskCampaignPhone(value){
  let digits=String(value??'').replace(/[۰-۹٠-٩]/g,digit=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)>=0?'۰۱۲۳۴۵۶۷۸۹'.indexOf(digit):'٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/\D/g,'');
  if(digits.startsWith('0098')&&digits.length===14)digits='0'+digits.slice(4);
  else if(digits.startsWith('98')&&digits.length===12)digits='0'+digits.slice(2);
  else if(digits.length===10&&digits.startsWith('9'))digits='0'+digits;
  if(digits.length!==11)return '*'.repeat(digits.length);
  return toPersianDigits(digits.slice(0,4))+'xxx'+toPersianDigits(digits.slice(-4));
}
export function isolateLtrForPdf(value){
  return '\u200E'+String(value??'')+'\u200E';
}
export function reversePersianNumbersForPdf(value){
  const text=String(value??'');
  if(/^[۰-۹]+xxx[۰-۹]+$/.test(text))return Array.from(text).reverse().join('');
  return text.replace(/[۰-۹]+/g,digits=>Array.from(digits).reverse().join(''));
}
function normalizePdfTextNodes(node){
  if(Array.isArray(node)){
    for(const item of node)normalizePdfTextNodes(item);
    return;
  }
  if(!node||typeof node!=='object')return;
  for(const [key,value] of Object.entries(node)){
    if(key==='text'&&typeof value==='string')node[key]=reversePersianNumbersForPdf(value);
    else normalizePdfTextNodes(value);
  }
}
export function formatCampaignSequence(value){
  const sequence=Number(value);
  if(!Number.isSafeInteger(sequence)||sequence<1)throw new TypeError('شماره ترتیبی کد معتبر نیست.');
  return sequence.toLocaleString('fa-IR',{useGrouping:false});
}
export async function getCampaignParticipantDirectory(campaignId,{executor=pool}={}){
  const id=Number(campaignId);
  if(!Number.isSafeInteger(id)||id<1)throw new TypeError('شناسه کمپین معتبر نیست.');
  const [[campaign]]=await executor.execute('SELECT id,title FROM campaigns WHERE id=?',[id]);
  if(!campaign)throw new Error('کمپین پیدا نشد.');
  const [rows]=await executor.execute(
    "SELECT cc.sequence_number,p.phone,p.full_name FROM campaign_codes cc JOIN campaign_entries e ON e.id=cc.campaign_entry_id AND e.campaign_id=cc.campaign_id JOIN participants p ON p.id=e.participant_id WHERE cc.campaign_id=? AND cc.status='active' AND e.status='eligible' ORDER BY cc.sequence_number ASC,cc.id ASC",
    [id]
  );
  return {campaign,rows};
}
export async function buildCampaignParticipantsPdf({campaignId,adminTelegramId,executor=pool}={}){
  const adminId=String(adminTelegramId??'');
  if(!/^\d{5,20}$/.test(adminId))throw new TypeError('شناسه مدیر معتبر نیست.');
  const {campaign,rows}=await getCampaignParticipantDirectory(campaignId,{executor});
  if(rows.length>50000)throw new RangeError('تعداد کدها برای ساخت یک فایل PDF بیش از حد مجاز است؛ با پشتیبانی تماس بگیرید.');
  const body=[
    [
      {text:'نام و نام خانوادگی',color:'#FFFFFF',alignment:'right'},
      {text:'شماره تلفن',color:'#FFFFFF',alignment:'center'},
      {text:'کد قرعه‌کشی',color:'#FFFFFF',alignment:'center'}
    ],
    ...rows.map(row=>[
      {text:String(row.full_name||''),alignment:'right'},
      {text:maskCampaignPhone(row.phone),alignment:'center',fontSize:9},
      {text:formatCampaignSequence(row.sequence_number),alignment:'center',fontSize:9}
    ])
  ];
  const documentDefinition={
    pageSize:'A4',
    pageOrientation:'portrait',
    pageMargins:[32,42,32,48],
    rtl:true,
    defaultStyle:{font:'Vazirmatn',fontSize:10},
    content:[
      {text:String(campaign.title),fontSize:16,alignment:'center',margin:[0,0,0,6]},
      {text:'فهرست اسامی و کدهای قرعه‌کشی',fontSize:11,alignment:'center',color:'#475569',margin:[0,0,0,14]},
      {text:'تعداد کدهای فعال: '+rows.length.toLocaleString('fa-IR'),fontSize:9,alignment:'right',margin:[0,0,0,8]},
      {
        table:{headerRows:1,keepWithHeaderRows:1,widths:['*',125,90],body},
        layout:{
          fillColor:rowIndex=>rowIndex===0?'#5147DF':rowIndex%2===0?'#EEF0FF':null,
          hLineColor:()=> '#D9DDF8',
          vLineColor:()=> '#D9DDF8',
          hLineWidth:()=>0.6,
          vLineWidth:()=>0.6,
          paddingLeft:()=>7,
          paddingRight:()=>7,
          paddingTop:()=>6,
          paddingBottom:()=>6
        }
      }
    ],
    footer:(currentPage,pageCount)=>({
      text:[{text:'صفحه '},{text:toPersianDigits(currentPage)},{text:' از '},{text:toPersianDigits(pageCount)}],
      alignment:'center',fontSize:8,color:'#64748B',margin:[0,14,0,0]
    }),
    info:{title:'اسامی و کدهای قرعه‌کشی '+campaign.title,subject:'فهرست مدیریتی شرکت‌کنندگان',creator:'UStore Telegram Bot'}
  };
  normalizePdfTextNodes(documentDefinition);
  const directory=await mkdtemp(join(tmpdir(),'ustore-campaign-pdf-'));
  const output=join(directory,'campaign-participants.pdf');
  try{
    const regularFont=await readFile(new URL('../../assets/fonts/Vazirmatn-Regular.ttf',import.meta.url));
    const boldFont=await readFile(new URL('../../assets/fonts/Vazirmatn-Bold.ttf',import.meta.url));
    const regularFontPath=join(directory,'Vazirmatn-Regular.ttf');
    const boldFontPath=join(directory,'Vazirmatn-Bold.ttf');
    await writeFile(regularFontPath,regularFont);
    await writeFile(boldFontPath,boldFont);
    pdfmake.addFonts({Vazirmatn:{normal:regularFontPath,bold:boldFontPath,italics:regularFontPath,bolditalics:boldFontPath}});
    const pdf=pdfmake.createPdf(documentDefinition);
    await pdf.write(output);
    const buffer=await readFile(output);
    await executor.execute('INSERT INTO admin_audit_log(admin_telegram_id,correlation_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)',[adminId,getCorrelationId(),'campaign.participants_pdf_exported','campaign',Number(campaignId),JSON.stringify({count:rows.length,format:'pdf',limit:50000})]);
    return {buffer,campaignTitle:campaign.title,rowCount:rows.length};
  }finally{
    await rm(directory,{recursive:true,force:true});
  }
}
