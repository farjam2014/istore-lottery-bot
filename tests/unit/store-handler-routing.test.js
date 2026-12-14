import test from 'node:test';
import assert from 'node:assert/strict';
import {pool} from '../../src/database/pool.js';
import {registerStoreHandlers} from '../../src/bot/handlers/store.handler.js';

function fakeBot(){
  const actions=[];
  const listeners=[];
  return {
    actions,
    listeners,
    action(trigger,handler){actions.push({trigger,handler});},
    on(event,handler){listeners.push({event,handler});}
  };
}

function callbackContext(userId,data){
  const calls={answers:[],edits:[],replies:[]};
  return {
    calls,
    from:{id:userId},
    update:{update_id:1001,callback_query:{data}},
    callbackQuery:{data,message:{message_id:77,text:'menu'}},
    async answerCbQuery(...args){calls.answers.push(args);},
    async editMessageText(...args){calls.edits.push(args);},
    async editMessageCaption(...args){calls.edits.push(args);},
    async reply(...args){calls.replies.push(args);}
  };
}

async function withFakePoolExecute(execute,work){
  const hadOwn=Object.hasOwn(pool,'execute');
  const original=pool.execute;
  pool.execute=execute;
  try{return await work();}
  finally{
    if(hadOwn)pool.execute=original;
    else delete pool.execute;
  }
}

function exactAction(bot,data){
  const route=bot.actions.find(item=>item.trigger===data);
  assert.ok(route,'Expected registered Telegram callback route: '+data);
  return route.handler;
}

test('registered storefront management callback allows a store_manager and renders its real admin menu',async()=>{
  const bot=fakeBot();
  registerStoreHandlers(bot);
  await withFakePoolExecute(async(sql,params)=>{
    if(sql.startsWith('SELECT role,is_active,display_name FROM admin_users WHERE telegram_user_id=?')){
      assert.deepEqual(params,['12345001']);
      return [[{role:'store_manager',is_active:1,display_name:'Store manager'}],[]];
    }
    if(sql.startsWith('SELECT id,parent_id,title,description,poster_file_id,poster_caption,is_active,display_order FROM store_categories')){
      return [[],[]];
    }
    if(sql.startsWith('SELECT setting_key,setting_value FROM bot_settings WHERE setting_key IN (')){
      return [[],[]];
    }
    throw new Error('Unexpected SQL in storefront handler test: '+sql);
  },async()=>{
    const ctx=callbackContext(12345001,'admin:store:manage');
    await exactAction(bot,'admin:store:manage')(ctx);
    assert.equal(ctx.calls.answers.length,1);
    assert.match(ctx.calls.edits[0][0],/مدیریت فروشگاه/);
    const markup=ctx.calls.edits[0][1];
    const callbackData=markup.reply_markup.inline_keyboard.flat().map(button=>button.callback_data);
    assert.ok(callbackData.includes('admin:store:create-category:root'));
    assert.ok(callbackData.includes('admin:store:installments-toggle'));
    assert.ok(callbackData.includes('admin:store:posters'));
  });
});

test('registered storefront management callback denies a finance_manager before rendering or changing state',async()=>{
  const bot=fakeBot();
  registerStoreHandlers(bot);
  await withFakePoolExecute(async(sql,params)=>{
    if(sql.startsWith('SELECT role,is_active,display_name FROM admin_users WHERE telegram_user_id=?')){
      assert.deepEqual(params,['12345002']);
      return [[{role:'finance_manager',is_active:1,display_name:'Finance manager'}],[]];
    }
    throw new Error('Unexpected SQL after denied storefront authorization: '+sql);
  },async()=>{
    const ctx=callbackContext(12345002,'admin:store:manage');
    await exactAction(bot,'admin:store:manage')(ctx);
    assert.equal(ctx.calls.answers.length,1);
    assert.match(ctx.calls.answers[0][0],/مدیر فروشگاه یا مدیر کل/);
    assert.equal(ctx.calls.answers[0][1]?.show_alert,true);
    assert.equal(ctx.calls.edits.length,0);
    assert.equal(ctx.calls.replies.length,0);
  });
});

test('registered user storefront callback fails closed when the store menu and poster are not configured',async()=>{
  const bot=fakeBot();
  registerStoreHandlers(bot);
  await withFakePoolExecute(async(sql)=>{
    if(sql.startsWith('SELECT setting_key,setting_value FROM bot_settings WHERE setting_key IN ('))return [[],[]];
    throw new Error('Unexpected SQL in disabled storefront test: '+sql);
  },async()=>{
    const ctx=callbackContext(12345003,'user:store');
    await exactAction(bot,'user:store')(ctx);
    assert.equal(ctx.calls.answers.length,1);
    assert.match(ctx.calls.answers[0][0],/فروشگاه در حال حاضر غیرفعال است/);
    assert.equal(ctx.calls.answers[0][1]?.show_alert,true);
    assert.equal(ctx.calls.edits.length,0);
    assert.equal(ctx.calls.replies.length,0);
  });
});
