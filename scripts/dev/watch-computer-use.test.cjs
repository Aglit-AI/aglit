'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');

test('explicit next-launch update deferral preserves the native owner without polling',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'watch-computer-use.cjs'),'utf8');
 const body=source.slice(source.indexOf('async function retire(beforePrepare)'),source.indexOf('let retryDelay=1000;'));
 const calls=[];
 const context={replacementAdmission:async()=>{},originalPids:()=>[123],config:'/private/sdk-ipc.json',path,
  fs:{readdirSync:()=>['sdk-3f-original.sock']},windows:false,closing:false,
  nativeControl:async(_endpoint,action)=>{calls.push(action);return action==='update-status'
   ?{supported:true,pid:123,busy:false}:{pid:123,quitting:false,activation:'next-launch'};},
  log:()=>assert.fail('Deferral must not be reported as busy'),wait:()=>assert.fail('Deferral must not poll'),Object,Error};
 vm.createContext(context);vm.runInContext(body+';globalThis.retire=retire;',context);
 await assert.rejects(context.retire(async()=>{}),error=>error.code==='AGLIT_NATIVE_UPDATE_DEFERRED');
 assert.deepEqual(calls,['update-status','update-prepare']);
});
