#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const {ORIGIN,digest}=require('./runtime.cjs');
const {target,quote,onTarget}=require('./deploy.cjs');
async function verifyRenderer(origin,files){
 async function read(route,file,type){
  const expected=files?.[file];
  if(!/^[a-f0-9]{64}$/.test(expected||''))throw Error('Staging renderer is missing from the manifest: '+file);
  const response=await fetch(origin+route,{redirect:'error',headers:{'Accept-Encoding':'identity'},signal:AbortSignal.timeout(15000)});
  if(response.status!==200||!(response.headers.get('content-type')||'').startsWith(type))throw Error('Staging renderer unavailable: '+route+' (HTTP '+response.status+')');
  const bytes=Buffer.from(await response.arrayBuffer());
  if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Staging renderer differs from the manifest: '+route);
  return bytes;
 }
 const website=Boolean(files?.['website/index.html']);
 const home=await read('/',website?'website/index.html':'assets/index.html','text/html');
 await read('/login','assets/index.html','text/html');
 const consoleIndex=await read('/remote-access/','assets/index.html','text/html');
 await read('/?client=mobile','assets/index.html','text/html');
 for(const [index,prefix,base] of [[home,website?'website':'assets',origin+'/'],[consoleIndex,'assets',origin+'/remote-access/']]){
  const startupAssets=new Set(Array.from(index.toString('utf8').matchAll(/\b(?:src|href)=["']((?:\.\/|\/(?:remote-access\/)?)?assets\/[A-Za-z0-9_.-]+\.(?:js|css))["']/g),match=>match[1]));
  if(!Array.from(startupAssets).some(file=>file.endsWith('.js')))throw Error('Staging renderer has no startup script');
  for(const reference of startupAssets){
   const route=new URL(reference,base).pathname;
   const file=route.replace(/^\/(?:remote-access\/)?/,'');
   await read(route,prefix+'/'+file,file.endsWith('.css')?'text/css':'text/javascript');
  }
 }
 if(website)await read('/web-environment.js','website/web-environment.js','text/javascript');
}
async function verify(){
 const artifact=path.join(os.homedir(),'.aglit-ai/pipelines/public-api-staging/artifact');
 const expected=JSON.parse(fs.readFileSync(path.join(artifact,'manifest.json'),'utf8'));
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:path.resolve(__dirname,'../..'),encoding:'utf8'}).trim();
 const admitted=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT||process.env.AGLIT_DEPLOY_SOURCE_REVISION||head;
 if(expected.sourceSha!==head||expected.sourceSha!==admitted)throw Error('Staging artifact differs from the current admitted source');
 if(expected.sourceMode==='qualification-ref'&&process.argv.includes('--release'))throw Error('Qualification candidates cannot release a stable staging acceptance lease');
 const artifactSha256=digest(path.join(artifact,'manifest.json'));
 const response=await fetch(ORIGIN+'/__aglit_staging_revision',{redirect:'error',signal:AbortSignal.timeout(15000)});
 const revision=await response.json();
 if(!response.ok||revision.version!==2||revision.engine!=='@aglit-ai/server'||revision.qualificationOnly!==true||revision.licenseMode!=='unlicensed-local-login-ledger'||revision.origin!==ORIGIN||revision.sourceSha!==expected.sourceSha||revision.artifactSha256!==artifactSha256||JSON.stringify(revision.services)!==JSON.stringify(['public-api','notification-capabilities']))throw Error('Reachable staging candidate differs from this source-bound run');
 if((revision.sourceMode||'integrated-master')!==(expected.sourceMode||'integrated-master')||(revision.sourceRef||'refs/heads/master')!==(expected.sourceRef||'refs/heads/master'))throw Error('Staging source admission provenance differs');
 const health=await fetch(ORIGIN+'/health',{redirect:'error',signal:AbortSignal.timeout(15000)});
 const status=await health.json();
 if(!health.ok||status.status!=='healthy'||status.environment!=='staging')throw Error('Staging health is unavailable or points at another environment');
 const providers=await fetch(ORIGIN+'/auth/providers',{redirect:'error',signal:AbortSignal.timeout(15000)});
 if(!providers.ok)throw Error('Staging account bootstrap unavailable');
 const discovery=await providers.json();
 if(discovery.deploymentMode!=='self-hosted'||discovery.billing?.provider!=='stripe'||!discovery.billing.enabled||JSON.stringify(discovery.providers.map(p=>p.id).sort())!==JSON.stringify(['apple','google'])||discovery.loginReporting?.enabled!==true||discovery.loginReporting.localRetentionDays!==90||discovery.loginReporting.remoteCollector!==false)throw Error('Staging enterprise/provider/reporting configuration differs');
 await verifyRenderer(ORIGIN,expected.files);
 if(process.argv.includes('--verify-console-alias')){
  await verifyRenderer('https://console.staging.aglit.ai',expected.files);
 }
 if(process.argv.includes('--release')){
  const receipt=JSON.parse(fs.readFileSync(path.join(path.dirname(artifact),'acceptance.json'),'utf8'));
  const cases=['google-login','apple-login','inventory','stream-input','chat','reopen','notification'];
  if(receipt.version!==1||receipt.origin!==ORIGIN||receipt.sourceSha!==expected.sourceSha||receipt.artifactSha256!==artifactSha256||typeof receipt.taskId!=='string'||!receipt.taskId.trim()||!Array.isArray(receipt.cases)||receipt.cases.length!==cases.length)throw Error('Complete source-bound staging acceptance receipt required');
  for(const id of cases){
   const entry=receipt.cases.filter(c=>c.id===id);
   if(entry.length!==1||entry[0].status!=='passed'||!Array.isArray(entry[0].evidence)||!entry[0].evidence.length)throw Error('Staging acceptance missing passing case: '+id);
   for(const evidence of entry[0].evidence){
    if(typeof evidence!=='string'||!path.isAbsolute(evidence))throw Error('Original staging evidence file required: '+id);
    const stat=fs.lstatSync(evidence);if(!stat.isFile()||stat.isSymbolicLink()||stat.size===0)throw Error('Staging evidence unavailable: '+id);
   }
  }
  const selected=target();
  // Release only the exact candidate lease after its preceding acceptance workflows pass.
  const script=`const fs=require('fs'),path=require('path'),os=require('os');const p=path.join(os.homedir(),'.aglit-ai/staging/candidate.lock');const v=JSON.parse(fs.readFileSync(path.join(p,'owner.json')));if(v.sourceSha!==${JSON.stringify(expected.sourceSha)}||v.artifactSha256!==${JSON.stringify(artifactSha256)})throw Error('Staging candidate owner differs');fs.unlinkSync(path.join(p,'owner.json'));fs.rmdirSync(p);`;
  onTarget(selected,quote(selected.nodeBinary)+' -e '+quote(script));
 }
 console.log('Verified staging candidate '+expected.sourceSha+(process.argv.includes('--release')?'; acceptance lease closed':''));
}
module.exports={verifyRenderer};
if(require.main===module)verify().catch(e=>{console.error(e.message);process.exitCode=1;});
