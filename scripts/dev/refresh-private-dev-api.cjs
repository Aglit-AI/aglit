#!/usr/bin/env node
'use strict';
// Source watching belongs to Wrangler. This compatibility command only checks
// the existing local service; it never publishes a snapshot or restarts auth.
// It also reports degraded Dev/Staging states (public origins, host memory,
// crash-looping agents, Staging host isolation) before users notice them.
// See docs/development/environment-reliability.md.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {PRIVATE_DEV_API_HEALTH_TIMEOUT_MS}=require('./private-dev-api-health.cjs');
const PUBLIC_TIMEOUT_MS=10_000;
const AGLE_SWAP_WARN_MB=6144,MEMORY_FREE_WARN_PERCENT=15,CRASH_LOOP_RUNS=100;
async function refresh(){
 const root=path.resolve(__dirname,'../..');
 const state=path.join(os.homedir(),'.aglit-ai/development/private-dev-api');
 const projectConfig=path.join(state,'worker-project','wrangler.json');
 const config=JSON.parse(fs.readFileSync(fs.existsSync(projectConfig)?projectConfig:path.join(state,'wrangler.json'),'utf8'));
 if(config.name!=='aglit-private-development-api'||config.main!==path.join(root,'packages/public-api/src/worker/public-api-worker.ts')||config.no_bundle!==false)
  throw Error('Reload the original private Dev API launcher once to enable source watching');
 if(config.vars?.AGLIT_APP_ORIGIN!=='https://dev.aglit.ai')throw Error('Private Dev API origin must be https://dev.aglit.ai');
 const account=require('./private-dev-account-config.cjs').loadPrivateDevAccountConfig({optional:true});
 const {privateDevHealthHeaders}=require('./private-dev-origins.cjs');
 const response=await fetch('http://127.0.0.1:58887/health',{headers:privateDevHealthHeaders(new URL(config.vars.AGLIT_APP_ORIGIN).hostname,Boolean(account)),signal:AbortSignal.timeout(PRIVATE_DEV_API_HEALTH_TIMEOUT_MS)});
 const health=await response.json();
 if(response.status!==200||health.status!=='healthy'||health.environment!=='development')throw Error('Local source API is not ready');
 console.log('Private Dev API is healthy and watching source; no refresh or deployment required.');
}

async function json(url,timeout=PUBLIC_TIMEOUT_MS){
 const started=Date.now();
 const response=await fetch(url,{signal:AbortSignal.timeout(timeout),headers:{'cache-control':'no-store'}});
 let body=null;try{body=await response.json();}catch{}
 return {status:response.status,body,ms:Date.now()-started};
}
// Public origins through their real TLS routes. A failure here is an outage.
async function publicOrigins(){
 const failures=[];
 for(const [origin,environment] of [['https://dev.aglit.ai','development'],['https://staging.aglit.ai','staging']]){
  try{
   const {status,body,ms}=await json(origin+'/health');
   if(status!==200||body?.status!=='healthy'||body?.environment!==environment)failures.push(`${origin}/health returned ${status} ${body?.status||''} ${body?.environment||''}`.trim());
   else console.log(`${origin} healthy (${environment}, ${ms}ms)`);
  }catch(error){failures.push(`${origin}/health unreachable: ${error.name==='TimeoutError'?'timed out':error.message}`);}
 }
 return failures;
}
// Staging host census served by the Staging front (Milly). Warn only.
async function stagingHost(){
 try{
  const {status,body}=await json('https://staging.aglit.ai/__aglit_staging_host');
  if(status!==200||!body?.status)return [`Staging host census unavailable (HTTP ${status}); the running release may predate it`];
  const s=body.server||{};
  console.log(`Staging host ${body.status}: server ${body.serverRssMb}MB/${s.rssLimitMb}MB, recycles ${s.recycles}, swap ${body.swapUsedMb}/${body.swapTotalMb}MB, memory free ${body.memoryFreePercent}%`);
  return body.status==='healthy'?[]:[`Staging host degraded: ${(body.reasons||[]).join(', ')} (details: ~/.aglit-ai/staging/api-error.log on Milly)`];
 }catch(error){return [`Staging host census unreachable: ${error.message}`];}
}
function sysctl(name){return execFileSync('/usr/sbin/sysctl',['-n',name],{encoding:'utf8',timeout:5000}).trim();}
// This Mac: memory pressure and ai.aglit LaunchAgents stuck in respawn loops.
function localHost(){
 if(process.platform!=='darwin')return [];
 const warnings=[];
 try{
  const swap=sysctl('vm.swapusage'),used=Math.round(+(swap.match(/used = ([\d.]+)M/)||[])[1]||0),free=Number(sysctl('kern.memorystatus_level'));
  const load=os.loadavg()[0].toFixed(1),cores=os.cpus().length;
  console.log(`${os.hostname()}: load ${load}/${cores} cores, swap ${used}MB, memory free ${free}%`);
  if(used>=AGLE_SWAP_WARN_MB)warnings.push(`${os.hostname()} swap ${used}MB (>= ${AGLE_SWAP_WARN_MB}MB)`);
  if(free<MEMORY_FREE_WARN_PERCENT)warnings.push(`${os.hostname()} memory free ${free}%`);
  if(+load>=cores*1.5)warnings.push(`${os.hostname()} load ${load} on ${cores} cores`);
 }catch{}
 try{
  const uid=process.getuid(),labels=execFileSync('/bin/launchctl',['list'],{encoding:'utf8',timeout:5000}).split('\n')
   .map(l=>l.trim().split(/\s+/)).filter(c=>c.length===3&&c[0]==='-'&&/^ai\.aglit\./.test(c[2])).map(c=>c[2]);
  for(const label of labels){
   let text='';try{text=execFileSync('/bin/launchctl',['print',`gui/${uid}/${label}`],{encoding:'utf8',timeout:5000});}catch{continue;}
   const runs=+(text.match(/\n\s*runs = (\d+)/)||[])[1]||0,exit=(text.match(/\n\s*last exit code = ([^\n]+)/)||[])[1]||'';
   if(runs>=CRASH_LOOP_RUNS&&!/^0\b/.test(exit))warnings.push(`LaunchAgent ${label} is respawning (${runs} runs, last exit ${exit.trim()}); disable or fix it`);
  }
 }catch{}
 return warnings;
}
async function main(){
 let failed=false;
 try{await refresh();}catch(error){console.error(error.message);failed=true;}
 const failures=await publicOrigins();
 const warnings=[...await stagingHost(),...localHost()];
 for(const f of failures)console.error('FAIL '+f);
 for(const w of warnings)console.warn('WARN '+w);
 if(failed||failures.length)process.exitCode=1;
}
module.exports={refresh,publicOrigins,stagingHost,localHost};if(require.main===module)main();
