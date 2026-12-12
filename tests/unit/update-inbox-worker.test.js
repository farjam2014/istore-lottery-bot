import test from 'node:test';
import assert from 'node:assert/strict';
import {createUpdateInboxWorker} from '../../src/bot/update-inbox.worker.js';

test('recovery worker replays stored payloads and counts only completed updates',async()=>{
  const rows=[
    {update_id:1,payload:JSON.stringify({update_id:1,message:{text:'/start'}}),attempts:1},
    {update_id:2,payload:{update_id:2,callback_query:{id:'cb'}},attempts:1}
  ];
  const calls=[],cleanup=[];
  const database={async execute(sql,params=[]){
    if(sql.startsWith('DELETE FROM telegram_update_inbox')){cleanup.push(sql);return [{affectedRows:0},[]];}
    if(sql.startsWith('SELECT update_id,payload,attempts')){assert.equal(params[0],2);return [rows,[]];}
    if(sql.startsWith('SELECT status FROM telegram_update_inbox'))return [[{status:'completed'}],[]];
    throw new Error('Unexpected SQL: '+sql);
  }};
  const worker=createUpdateInboxWorker({database,log:{error(){}}});
  const bot={async handleUpdate(update){calls.push(update.update_id);}};
  const result=await worker(bot,{limit:2});
  assert.deepEqual(calls,[1,2]);
  assert.equal(cleanup.length,3,'worker must enforce completed, pending/failed and stale-processing retention');
  assert.deepEqual(result,{scanned:2,replayed:2,failed:0,skipped:0});
});

test('malformed payloads are quarantined with bounded retry metadata and worker continues',async()=>{
  const rows=[
    {update_id:1,payload:'not-json',attempts:7},
    {update_id:2,payload:{update_id:999},attempts:1},
    {update_id:3,payload:JSON.stringify({update_id:3}),attempts:1}
  ];
  const calls=[],updates=[],terminalUpdates=[],emitted=[];
  const database={async execute(sql,params=[]){
    if(sql.startsWith('DELETE FROM telegram_update_inbox'))return [{affectedRows:0},[]];
    if(sql.startsWith('SELECT update_id,payload,attempts'))return [rows,[]];
    if(sql.startsWith("UPDATE telegram_update_inbox SET status='failed'")){
      updates.push({params,sql});return [{affectedRows:1},[]];
    }
    if(sql.startsWith("UPDATE telegram_update_inbox SET status='completed'")){
      terminalUpdates.push({params,sql});return [{affectedRows:1},[]];
    }
    if(sql.startsWith('SELECT status FROM telegram_update_inbox'))return [[{status:'completed'}],[]];
    throw new Error('Unexpected SQL: '+sql);
  }};
  const worker=createUpdateInboxWorker({database,log:{error(data){emitted.push(data);}}});
  const bot={async handleUpdate(update){calls.push(update.update_id);}};
  const result=await worker(bot);
  assert.deepEqual(calls,[],'pre-consent minimized payloads must not be replayed');
  assert.deepEqual(result,{scanned:3,replayed:0,failed:2,skipped:1});
  assert.equal(terminalUpdates.length,1,'minimized payload must be completed terminally');
  assert.match(terminalUpdates[0].sql,/payload_minimized_pre_consent/);
  assert.equal(updates.length,2);
  assert.equal(updates[0].params[0],30*24*60*60,'attempt 8 must receive terminal backoff');
  assert.equal(updates[0].params[1],'invalid_payload');
  assert.equal(updates[1].params[1],'payload_update_id_mismatch');
  assert.equal(JSON.stringify(emitted).includes('not-json'),false,'malformed raw payload must not be copied into logs');
  assert.match(updates[0].sql,/available_at<=UTC_TIMESTAMP\(\)/,'quarantine must not race with future-backoff rows');
});



test('pre-consent minimized payloads are completed without replay or repeated retries',async()=>{
  const rows=[
    {update_id:41,payload:{update_id:41},attempts:1},
    {update_id:42,payload:JSON.stringify({update_id:42}),attempts:2},
    {update_id:43,payload:{update_id:43,message:{text:'/start'}},attempts:1}
  ];
  const calls=[],terminalUpdates=[];
  const database={async execute(sql,params=[]){
    if(sql.startsWith('DELETE FROM telegram_update_inbox'))return [{affectedRows:0},[]];
    if(sql.startsWith('SELECT update_id,payload,attempts'))return [rows,[]];
    if(sql.startsWith("UPDATE telegram_update_inbox SET status='completed'")){
      terminalUpdates.push({sql,params});
      return [{affectedRows:1},[]];
    }
    if(sql.startsWith('SELECT status FROM telegram_update_inbox'))return [[{status:'completed'}],[]];
    throw new Error('Unexpected SQL: '+sql);
  }};
  const worker=createUpdateInboxWorker({database,log:{error(){}}});
  const result=await worker({async handleUpdate(update){calls.push(update.update_id);}});
  assert.deepEqual(calls,[43],'only complete payloads may be replayed');
  assert.equal(terminalUpdates.length,2);
  assert.ok(terminalUpdates.every(x=>x.sql.includes("last_error='payload_minimized_pre_consent'")));
  assert.ok(terminalUpdates.every(x=>x.sql.includes("status='completed'")));
  assert.deepEqual(result,{scanned:3,replayed:1,failed:0,skipped:2});
});

test('handler replay exceptions are not copied into worker logs',async()=>{
  const rows=[{update_id:77,payload:JSON.stringify({update_id:77,message:{text:'/start'}}),attempts:1}];
  const emitted=[];
  const database={async execute(sql){
    if(sql.startsWith('DELETE FROM telegram_update_inbox'))return [{affectedRows:0},[]];
    if(sql.startsWith('SELECT update_id,payload,attempts'))return [rows,[]];
    if(sql.startsWith('SELECT status FROM telegram_update_inbox'))return [[{status:'failed'}],[]];
    throw new Error('Unexpected SQL: '+sql);
  }};
  const worker=createUpdateInboxWorker({database,log:{error(data,message){emitted.push({data,message});}}});
  const secretError='handler failure phone +989121234567 receipt SECRET-INBOX';
  const result=await worker({async handleUpdate(){throw new Error(secretError);}});
  assert.deepEqual(result,{scanned:1,replayed:0,failed:1,skipped:0});
  assert.equal(JSON.stringify(emitted).includes(secretError),false);
  assert.deepEqual(emitted[0].data,{reason:'telegram_update_replay_failed',stage:'replay_handle_update',errorCode:'UNCLASSIFIED',updateId:77});
});
