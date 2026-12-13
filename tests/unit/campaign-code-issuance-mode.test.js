import test from 'node:test';
import assert from 'node:assert/strict';
import {issueCampaignCodes,SEQUENTIAL_ONLY_CAPACITY} from '../../src/modules/codes/code-issuance.service.js';

function fakeConnection({mode='sequential',lastSequence=null}={}){
  const state={mode,lastSequence,inserted:[],counterInserted:null,updated:null};
  return {state,async execute(sql,params=[]){
    if(sql.startsWith('SELECT code_generation_mode FROM campaigns'))return [[{code_generation_mode:state.mode}],[]];
    if(sql.startsWith('INSERT IGNORE INTO campaign_code_counters')){if(state.lastSequence===null){state.lastSequence=Number(params[1]);state.counterInserted=Number(params[1]);}return [{affectedRows:state.counterInserted===null?0:1},[]];}
    if(sql.startsWith('SELECT last_sequence FROM campaign_code_counters'))return [[{last_sequence:state.lastSequence}],[]];
    if(sql.startsWith('INSERT INTO campaign_codes')){state.inserted.push({sql,params});return [{insertId:state.inserted.length},[]];}
    if(sql.startsWith('UPDATE campaign_code_counters')){state.lastSequence=Number(params[0]);state.updated=Number(params[0]);return [{affectedRows:1},[]];}
    throw new Error('Unexpected SQL: '+sql);
  }};
}

test('sequential mode starts at 10001, omits random fragments and stores format version 3',async()=>{
  const connection=fakeConnection();
  const codes=await issueCampaignCodes(connection,7,4,3);
  assert.deepEqual(codes,['P4-10001','P4-10002','P4-10003']);
  assert.equal(connection.state.counterInserted,10000);
  assert.equal(connection.state.updated,10003);
  assert.equal(connection.state.inserted[0].sql.includes(",2,'active')"),true);
  assert.equal(connection.state.inserted[0].params[4],10001);
});

test('random sequential mode retains the existing format and starts at sequence 1',async()=>{
  const connection=fakeConnection({mode:'random_sequential'});
  const [code]=await issueCampaignCodes(connection,7,4,1);
  assert.match(code,/^P4-[A-Z0-9]{6}-[A-Z0-9][A-Z0]$/);
  assert.equal(connection.state.counterInserted,0);
  assert.equal(connection.state.inserted[0].sql.includes(',2,\\'active\\')||connection.state.inserted[0].sql.includes(',2,\\'active\\') ,true);
  assert.equal(connection.state.inserted[0].params[4],1);
});

test('sequential mode rejects issuance beyond 99999 without inserting partial codes',async()=>{
  const connection=fakeConnection({mode:'sequential',lastSequence:99998});
  await assert.rejects(issueCampaignCodes(connection,7,4,2),/ظرفیت روش کدگذاری ترتیبی/);
  assert.equal(connection.state.inserted.length,0);
  assert.equal(connection.state.lastSequence,99998);
});

test('sequential mode permits exactly the remaining code count up to 99999',async()=>{
  const connection=fakeConnection({mode:'sequential',lastSequence:99998});
  const [code]=await issueCampaignCodes(connection,7,4,1);
  assert.equal(code,'P4-99999');
  assert.equal(connection.state.updated,99999);
  assert.equal(SEQUENTIAL_ONLY_CAPACITY,89999);
});
