'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');

for(const mode of ['identity-failure','requested-stop'])test('local CLI supervision: '+mode,async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-supervision-test-'));
 const runtime=path.join(dir,'runtime.cjs'),profile=path.join(dir,mode==='requested-stop'?'env.config':'.env');
 fs.writeFileSync(runtime,'#!/usr/bin/env node\nprocess.on("SIGTERM",()=>process.exit(0));console.log("RUNTIME_READY");setInterval(()=>{},1000);\n',{mode:0o700});
 fs.mkdirSync(path.join(dir,'tsidp'),{mode:0o700});
 const client={issuer:'https://identity.tail1234.ts.net',clientId:'fixture-client'};
 fs.writeFileSync(path.join(dir,'tsidp','client.json'),JSON.stringify({client}),{mode:0o600});
 fs.writeFileSync(profile,"AGLIT_TARGET=local\nAGLIT_INGRESS=existing-https\nAGLIT_APP_ORIGIN=https://app.example.com\nAGLIT_MANAGED_TSIDP=work\nAUTH_PROVIDERS='"+JSON.stringify([{id:'work',type:'oidc',displayName:'Work',...client,tokenEndpointAuthMethod:'none'}])+"'\n",{mode:0o600});
 // Replace only the external identity transport. The actual CLI parser, process
 // supervision and shutdown run against real child processes.
 const script=`
 const {spawn}=require('node:child_process');
 const lifecycle=require(${JSON.stringify(path.join(__dirname,'server-tsidp.cjs'))});
 lifecycle.waitReady=async()=>{};
 lifecycle.start=async()=>{
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)});
  console.log('IDENTITY_PID '+child.pid);
  return {child,stop:async()=>{if(child.exitCode!==null||child.signalCode)return;child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}};
 };
 require(${JSON.stringify(path.join(__dirname,'server.cjs'))}).runServer(['start','--config',process.argv[1],'--runtime-bin',process.argv[2]],'production').then(code=>process.exitCode=code).catch(e=>{console.error(e.message);process.exitCode=1});`;
 const child=spawn(process.execPath,['-e',script,profile,runtime],{stdio:['ignore','pipe','pipe']});
 let output='',identityPid,acted=false;
 const timeout=setTimeout(()=>child.kill('SIGTERM'),10000);
 t.after(()=>{clearTimeout(timeout);child.kill('SIGTERM');if(identityPid)try{process.kill(identityPid,'SIGTERM')}catch{}fs.rmSync(dir,{recursive:true,force:true});});
 const observe=chunk=>{
  output+=chunk;identityPid=Number(output.match(/IDENTITY_PID (\d+)/)?.[1])||identityPid;
  if(!acted&&identityPid&&output.includes('RUNTIME_READY')){acted=true;if(mode==='identity-failure')process.kill(identityPid,'SIGTERM');else child.kill('SIGTERM');}
 };
 child.stdout.on('data',observe);child.stderr.on('data',observe);
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)});
 assert.equal(acted,true,output);assert.equal(code,mode==='identity-failure'?1:0,output);
 assert.throws(()=>process.kill(identityPid,0),{code:'ESRCH'});
});
