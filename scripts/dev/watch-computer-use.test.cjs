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

test('unreferenced fixtures do not invalidate native source, while imported fixtures and production changes do',()=>{
 const os=require('node:os'),{createHash}=require('node:crypto');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-source-fixture-'));
 try{
  for(const relative of ['packages/desktop-app/scripts','packages/desktop-app/shared','packages/desktop-app/api/src','packages/pipeline-app/src','packages/pipeline-app/scripts','packages/types/schema'])fs.mkdirSync(path.join(root,relative),{recursive:true});
  const fixture=path.join(root,'packages/desktop-app/api/src/pairing.fixture.cjs'),production=path.join(root,'packages/desktop-app/api/src/pairing.cjs');
  fs.writeFileSync(fixture,'fixture one');fs.writeFileSync(production,'production one');
  const source=fs.readFileSync(path.join(__dirname,'watch-computer-use.cjs'),'utf8');
  const hash=source.slice(source.indexOf('function fileHash('),source.indexOf('function unchanged('));
  const inputs=source.slice(source.indexOf('function controlInputKey('),source.indexOf('function currentSourceMatches('));
  const context={fs,path,createHash,source:root,windows:false,__filename:path.join(root,'scripts/dev/watch-computer-use.cjs')};
  vm.createContext(context);vm.runInContext(hash+inputs,context);
  const before=context.inputHashes([]),direct=context.inputHashes([fixture]);
  assert.equal(Object.hasOwn(before,fixture),false);assert.equal(Object.hasOwn(before,production),true);assert.equal(Object.hasOwn(direct,fixture),true);
  fs.writeFileSync(fixture,'fixture two');assert.deepEqual(context.inputHashes([]),before);assert.notEqual(context.inputHashes([fixture])[fixture],direct[fixture]);
  fs.writeFileSync(production,'production two');assert.notEqual(context.inputHashes([])[production],before[production]);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

