#!/usr/bin/env node
'use strict';
// Test-only outbound Stripe CLI transport. No public ingress, credentials in argv,
// event payload logs, webhook endpoint provisioning or production profile fallback.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const forwardTo='http://127.0.0.1:58987/api/subscriptions/webhook';
const events=['checkout.session.completed','customer.subscription.created','customer.subscription.updated','customer.subscription.deleted','invoice.paid','invoice.payment_failed'];
function privateFile(file){
 if(!path.isAbsolute(file)||fs.realpathSync(file)!==file)throw Error('Original private Stripe configuration required');
 const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid()||s.mode&0o077||s.size>65536)throw Error('Owned private Stripe configuration required');
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function writePrivate(file,value){
 if(fs.existsSync(file)){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid()||s.mode&0o077)throw Error('Original private listener state required');}
 const next=file+'.next-'+process.pid;fs.writeFileSync(next,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(next,file);
}
async function listen(keyFile,state){
 if(!['darwin','linux'].includes(process.platform)||!path.isAbsolute(state)||!state.startsWith(path.join(os.homedir(),'.aglit-ai')+path.sep)||fs.realpathSync(state)!==state)throw Error('Original private macOS or Linux listener state required');
 const directory=fs.lstatSync(state);if(!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==process.getuid()||directory.mode&0o077)throw Error('Owned private listener state required');
 const settings=privateFile(keyFile);
 if(settings.accountId!=='acct_1UXTCQLqXkUkNp42'||settings.mode!=='test'||typeof settings.secretKey!=='string'||!/^(?:sk_test_|rk_test_)/.test(settings.secretKey))throw Error('Explicit original Stripe test account required');
 const response=await fetch('https://api.stripe.com/v1/account',{headers:{Authorization:'Bearer '+settings.secretKey},signal:AbortSignal.timeout(15000)});
 if(!response.ok)throw Error('Original Stripe test account verification unavailable');
 const account=await response.json();if(account.id!==settings.accountId)throw Error('Original Stripe test account differs');
 const config=path.join(state,'stripe-cli.toml');
 if(!fs.existsSync(config))fs.writeFileSync(config,'',{flag:'wx',mode:0o600});
 const configStat=fs.lstatSync(config);if(!configStat.isFile()||configStat.isSymbolicLink()||configStat.uid!==process.getuid()||configStat.mode&0o077||fs.readFileSync(config,'utf8')!=='')throw Error('Empty isolated Stripe CLI configuration required');
 const statusFile=path.join(state,'stripe-listener-status.json'),secretFile=path.join(state,'stripe-webhook.json');
 const homebrewStripe='/opt/homebrew/bin/stripe';
 const stripe=fs.existsSync(homebrewStripe)?homebrewStripe:path.join(os.homedir(),'.local/bin/stripe');
 const child=spawn(stripe,['listen','--skip-update','--config',config,'--forward-to',forwardTo,'--events',events.join(','),'--color','off'],
  {env:{...process.env,STRIPE_API_KEY:settings.secretKey,STRIPE_DEVICE_NAME:'aglit-staging-local-webhooks',NO_COLOR:'1'},stdio:['ignore','pipe','pipe']});
 const status={version:1,testOnly:true,accountId:settings.accountId,forwardTo,ready:false,pid:child.pid||null,events,deliveries:0,lastResponseStatus:null,updatedAt:new Date().toISOString()};
 const persist=()=>{status.updatedAt=new Date().toISOString();writePrivate(statusFile,status);};persist();
 let buffer='',stopping=false,failed=false;
 const fail=()=>{failed=true;child.kill('SIGTERM');};
 const watchdog=setTimeout(()=>{if(!status.ready)fail();},45000);
 function consume(chunk){
  try{
   buffer=(buffer+chunk.toString('utf8')).slice(-32768);
   const secret=/whsec_[A-Za-z0-9]+(?=\s)/.exec(buffer)?.[0];
   if(secret&&!status.ready){
    if(fs.existsSync(secretFile)){const original=privateFile(secretFile);if(original.accountId!==settings.accountId||original.mode!=='test'||original.forwardTo!==forwardTo||original.signingSecret!==secret)throw Error('Original test webhook secret changed; keep API configuration pinned');}
    else writePrivate(secretFile,{accountId:settings.accountId,mode:'test',forwardTo,signingSecret:secret});
    status.ready=true;clearTimeout(watchdog);persist();buffer='';
    console.log(JSON.stringify({event:'stripe-test-listener-ready',forwardTo,publicIngress:false}));
   }
   const lines=buffer.split(/\r?\n/);buffer=lines.pop()||'';
   for(const line of lines){const match=/\[\s*([1-5][0-9]{2})\s*\]\s+POST\b/.exec(line);if(match){status.deliveries++;status.lastResponseStatus=Number(match[1]);persist();}}
  }catch{fail();}
 }
 child.stdout.on('data',consume);child.stderr.on('data',consume);
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{stopping=true;child.kill('SIGTERM');});
 child.once('error',()=>{failed=true;clearTimeout(watchdog);status.ready=false;persist();console.error('Stripe test listener failed to start; credential contents withheld');process.exitCode=1;});
 child.once('close',(code,signal)=>{clearTimeout(watchdog);status.ready=false;status.pid=null;persist();console.log(JSON.stringify({event:'stripe-test-listener-closed',code:Number.isInteger(code)?code:null,signal:signal||null,requestedStop:stopping}));process.exitCode=stopping?0:failed||code!==0?1:0;});
 return child;
}
module.exports={listen};
if(require.main===module){
 const[keyFlag,keyFile,stateFlag,state,...rest]=process.argv.slice(2);
 if(keyFlag!=='--key-file'||stateFlag!=='--state-dir'||rest.length)throw Error('Usage: stripe-listener.cjs --key-file PRIVATE_JSON --state-dir PRIVATE_DIRECTORY');
 listen(keyFile,state).catch(()=>{console.error('Stripe test listener configuration or account verification failed; credential contents withheld');process.exitCode=1;});
}
