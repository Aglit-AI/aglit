"use strict";
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const context=require('./macos-signing-keychain.cjs');
const timestampMissing=-67882; // Security.framework errSecTimestampMissing
const timestampServiceUnavailable=-67885; // Security.framework errSecTimestampServiceNotAvailable
// Use the builder's first two backoffs without repackaging the app.
const timestampRetryDelaysMs=[15_000,30_000];
// On Staging a missing timestamp on one nested binary restarted the entire
// 197-second Electron packaging step. Spread the same 45 seconds of sleep
// across more attempts on that binary, still under the original deadline.
const stagingTimestampRetryDelaysMs=[2_000,4_000,8_000,15_000,16_000];
const signingStages=new Set(['open','identity','static-code','signer-create','sign']);
function need(v){if(!v)throw Error('Exact private Desktop signing operation required');}
function parseSigningArguments(args,env){
 need(Array.isArray(args)&&args.every(a=>typeof a==='string')&&args.length<64);
 const out={context:env.AGLIT_MAC_SIGNING_CONTEXT,target:null,identity:null,keychain:null,entitlements:null,timestamp:'default',requirements:null,identifier:null,flags:[],deep:false,force:false};
 // Swift's .build/release is a directory alias; pin the existing target before
 // the private native signer validates its canonical path and ownership.
 const seen=new Set();let force=false;
 const take=(name,value)=>{need(!seen.has(name));seen.add(name);out[name]=value;};
 for(let i=0;i<args.length;i++){
  const a=args[i],next=()=>{need(i+1<args.length);return args[++i];};
  if(a==='--force'||a==='-f'){need(!force);force=true;}
  else if(a==='--sign'||a==='-s')take('identity',next());
  else if(a==='--keychain')take('keychain',next());
  else if(a==='--entitlements')take('entitlements',path.resolve(next()));
  else if(a==='--identifier'||a==='-i')take('identifier',next());
  else if(a==='--options'||a==='-o'){const flags=next().split(',');need(flags.length===1&&flags[0]==='runtime');take('flags',flags);}
  else if(a==='--deep'){need(!out.deep);out.deep=true;}
  else if(a==='--timestamp')take('timestamp','default');
  else if(a.startsWith('--timestamp='))take('timestamp',a.slice(12));
  else if(a==='--requirements')take('requirements',{type:'file',value:path.resolve(next())});
  else if(a.startsWith('-r='))take('requirements',{type:'inline',value:a.slice(3)});
  else if(a==='--'){need(i===args.length-2);take('target',fs.realpathSync(path.resolve(next())));}
  else {need(!a.startsWith('-')&&i===args.length-1);take('target',fs.realpathSync(path.resolve(a)));}
 }
 out.force=force;
 need(out.target&&out.identity&&out.keychain&&out.context&&out.timestamp);
 need(out.identity===env.CSC_NAME||out.identity.toLowerCase()==='736f7c4a5fd0613affbea1085d3efcd9cd62d005');
 need(out.keychain===env.CSC_KEYCHAIN);
 return out;
}
function signMacCode(args,{env=process.env,timeout=120000}={}){
 need(process.platform==='darwin');const scoped=context.signingEnvironment(env.AGLIT_MAC_SIGNING_CONTEXT);
 const input=parseSigningArguments(args,{...env,...scoped});
 const signerArgs=['-I',path.join(__dirname,'macos-signing-native.py')];
 const signerOptions={input:JSON.stringify(input),encoding:'utf8',stdio:['pipe','pipe','pipe'],env:{...env,...scoped}};
 const deadline=performance.now()+timeout;
 let result,proof;
 const delays=env.AGLIT_DESKTOP_ENVIRONMENT==='staging'?stagingTimestampRetryDelaysMs:timestampRetryDelaysMs;
 for(const delayMs of [...delays,null]){
  result=cp.spawnSync('/usr/bin/python3',signerArgs,{...signerOptions,timeout:Math.max(1,Math.floor(deadline-performance.now()))});
  try{proof=JSON.parse(result.stdout||'null');}catch{proof=null;}
  const canRetry=!result.error&&result.status!==0&&proof?.signed===false&&proof.identityKeyIsOwned===true&&
   proof.stage==='sign'&&(proof.status===timestampMissing||proof.status===timestampServiceUnavailable)&&
   input.force&&input.timestamp!=='none';
  if(!canRetry||delayMs===null||performance.now()+delayMs>=deadline)break;
  // The same owned target and required timestamp remain bound across attempts.
  // Keep the original signing deadline and leave other failures to the caller.
  process.stderr.write(`Retrying Apple timestamp for this signing operation in ${delayMs/1000}s.\n`);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)),0,0,delayMs);
  if(performance.now()>=deadline)break;
 }
 if(!result.error&&result.status!==0&&proof?.signed===false&&signingStages.has(proof.stage)&&Number.isInteger(proof.status)&&proof.status!==0){
  let message=`Native signer failed at ${proof.stage} (OSStatus ${proof.status}).`;
  if(proof.stage==='sign'&&proof.status===timestampMissing)message='A timestamp was expected but was not found.';
  if(proof.stage==='sign'&&proof.status===timestampServiceUnavailable)message='The timestamp service is not available.';
  throw Object.assign(new Error(message),{code:'MAC_SIGNING_NATIVE_STATUS'});
 }
 need(!result.error&&result.status===0&&proof?.signed===true&&proof.identityKeyIsOwned===true);
 const checked=cp.spawnSync('/usr/bin/codesign',['--verify','--strict',...(input.deep?['--deep']:[]),input.target],{encoding:'utf8',timeout,stdio:['ignore','pipe','pipe']});
 need(!checked.error&&checked.status===0);return {status:0,stdout:'',stderr:''};
}
module.exports={parseSigningArguments,signMacCode};
