import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const startHandler=readFileSync(new URL('../../src/bot/handlers/start.handler.js',import.meta.url),'utf8');

test('/start imports bot settings before reading the optional start poster',()=>{
  assert.ok(startHandler.includes("import {getBotSettings} from '../../modules/bot-settings/bot-settings.service.js';"));
  assert.ok(startHandler.includes('const settings=await getBotSettings();'));
  assert.ok(startHandler.includes('return ctx.reply(text,keyboard);'));
});
