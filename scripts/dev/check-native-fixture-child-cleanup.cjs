#!/usr/bin/env node
'use strict';
// Real owned /bin/sleep children, executed in place. No binary copying, app
// bundles, renaming, ad-hoc signing or installed application access.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const sources=['check-installed-controller-baseline.cjs','check-installed-controller-maintenance.cjs'];
let passed=0;const owned=new Set;
async function bounded(action){let timer;try{return await Promise.race([action,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Cleanup waited for an already emitted exit')),1000);})]);}finally{clearTimeout(timer);}}
async function child(){const value=spawn('/bin/sleep',['30'],{stdio:'ignore'});await once(value,'spawn');owned.add(value);return value;}
async function main(){
 for(const name of sources){
  const source=fs.readFileSync(path.join(__dirname,name),'utf8'),marker='.finally(async()=>{',start=source.indexOf(marker)+marker.length,end=source.indexOf('fs.rmSync(root',start);assert(start>=marker.length&&end>start);
  // Execute the exact shipping fixture guard, not a mirrored cleanup function.
  const cleanup=new AsyncFunction('child','once',source.slice(source.indexOf('if(child',start),end));
  let value=await child();await bounded(cleanup(value,once));assert.equal(value.signalCode,'SIGTERM');passed++;
  value=await child();const killed=once(value,'exit');value.kill('SIGKILL');await killed;assert.equal(value.exitCode,null);assert.equal(value.signalCode,'SIGKILL');await bounded(cleanup(value,once));passed++;
  value=spawn('/bin/sleep',['0'],{stdio:'ignore'});owned.add(value);await once(value,'exit');assert.equal(value.exitCode,0);await bounded(cleanup(value,once));passed++;
 }
 console.log(JSON.stringify({passed,trustedExecutable:'/bin/sleep',actualSignalTermination:true,actualAlreadyExitedSignal:true,appFixturesExecuted:false}));
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{for(const value of owned)if(value.exitCode===null&&value.signalCode===null){const exit=once(value,'exit');value.kill('SIGTERM');await exit;}});
