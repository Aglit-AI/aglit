#!/usr/bin/env node
'use strict';
// Package-only group leader. It never removes outputs or invents descendant closure.
const {spawn}=require('node:child_process');
const os=require('node:os');
const lifecycle=require('./package-output-lifecycle.cjs');
async function main(){
 const [role,id,command,...args]=process.argv.slice(2);if(!command)throw Error('Original package workload required');
 const group=await lifecycle.beginGroup(role,id);let child,closed,result,stopping=false;
 const signal=name=>{if(stopping)return;stopping=true;try{process.kill(-process.pid,name);}catch(error){if(error.code!=='ESRCH')throw error;}};
 const handlers=new Map(['SIGINT','SIGTERM'].map(name=>[name,()=>signal(name)]));
 for(const [name,handler]of handlers)process.on(name,handler);
 try{
  child=spawn(command,args,{cwd:process.cwd(),env:{...process.env,...group.env},stdio:'inherit',detached:false});
  closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(exitCode,signal)=>{result={kind:'native-child-close',pid:child.pid,exitCode,signal};resolve();});});
  await closed;
  // Keep this exact live group leader until every other current member closes.
  // A success exit from the command alone cannot release the caller's lease.
  while(!group.close(result))await new Promise(resolve=>setTimeout(resolve,100));
  process.exitCode=result.signal?128+(os.constants.signals[result.signal]||1):Number.isInteger(result.exitCode)?result.exitCode:1;
 }finally{for(const [name,handler]of handlers)process.off(name,handler);}
}
main().catch(()=>{console.error('Original package native group closure unconfirmed; outputs preserved.');process.exitCode=1;});
