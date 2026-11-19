#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const {ORIGIN,digest,privateJson}=require('./runtime.cjs');
const {target,quote,onTarget}=require('./deploy.cjs');
const {verifyWebsiteEnvironment}=require('./website-environment.cjs');
function verificationFetch(){
 const selected=target(),home=os.homedir();
 const gatewayFile=path.join(home,'.aglit-ai/development/private-dev-access/gateway.json');
 if(selected.mode!=='local'||!fs.existsSync(gatewayFile))return fetch;
 const gateway=privateJson(gatewayFile),host=privateJson(path.join(home,'.aglit-ai/staging/host.json'));
 if(host.hardwareUuid!==selected.hardwareUuid||gateway.stagingPort!==host.port||!Number.isInteger(gateway.tlsPort)||gateway.tlsPort<1||gateway.tlsPort>65535)throw Error('Local staging TLS gateway differs from the verified host');
 // The serving Mac may not be able to connect to its own Tailscale IP. Use
 // the existing TLS listener while preserving certificate and Host checks.
 return (value,options={})=>new Promise((resolve,reject)=>{
  const url=new URL(value);
  if(![ORIGIN,'https://console.staging.aglit.ai'].includes(url.origin)||url.username||url.password)throw Error('Unexpected staging verification origin');
  const request=require('node:https').get({hostname:'127.0.0.1',port:gateway.tlsPort,servername:url.hostname,path:url.pathname+url.search,
   headers:{...options.headers,Host:url.hostname},signal:options.signal,rejectUnauthorized:true},res=>{
   const body=[204,205,304].includes(res.statusCode)?null:require('node:stream').Readable.toWeb(res);
   if(!body)res.resume();
   resolve(new Response(body,{status:res.statusCode,headers:res.headers}));
  });
  request.on('error',reject);
 });
}
async function verifyRenderer(origin,files,readOrigin=fetch){
 const consoleOrigin='https://console.'+new URL(origin).hostname;
 async function read(route,file,type,host=origin){
  const expected=files?.[file];
  if(!/^[a-f0-9]{64}$/.test(expected||''))throw Error('Staging renderer is missing from the manifest: '+file);
  const response=await readOrigin(host+route,{redirect:'error',headers:{'Accept-Encoding':'identity'},signal:AbortSignal.timeout(15000)});
  if(response.status!==200||!(response.headers.get('content-type')||'').startsWith(type))throw Error('Staging renderer unavailable: '+route+' (HTTP '+response.status+')');
  const bytes=Buffer.from(await response.arrayBuffer());
  if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Staging renderer differs from the manifest: '+route);
  return bytes;
 }
 const website=Boolean(files?.['website/index.html']);
 const home=await read('/',website?'website/index.html':'assets/index.html','text/html');
 if(website)await read('/oauth/callback','website/index.html','text/html');
 const consoleIndex=await read('/','assets/index.html','text/html',consoleOrigin);
 await read('/login','assets/index.html','text/html',consoleOrigin);
 await read('/remote-access/','assets/index.html','text/html',consoleOrigin);
 await read('/?client=mobile','assets/index.html','text/html');
 for(const route of ['/remote-access/','/employees/00000000-0000-4000-8000-000000000000/chats?mode=text']){
  const response=await readOrigin(origin+route,{redirect:'manual',signal:AbortSignal.timeout(15000)});
  await response.body?.cancel();
  if(response.status!==307||response.headers.get('location')!==consoleOrigin+route)throw Error('Staging website did not redirect to the Console: '+route);
 }
 for(const [index,prefix,base] of [[home,website?'website':'assets',origin+'/'],[consoleIndex,'assets',consoleOrigin+'/']]){
  const startupAssets=new Set(Array.from(index.toString('utf8').matchAll(/\b(?:src|href)=["']((?:\.\/|\/(?:remote-access\/)?)?assets\/[A-Za-z0-9_.-]+\.(?:js|css))["']/g),match=>match[1]));
  if(!Array.from(startupAssets).some(file=>file.endsWith('.js')))throw Error('Staging renderer has no startup script');
  for(const reference of startupAssets){
   const url=new URL(reference,base);
   const file=url.pathname.replace(/^\/(?:remote-access\/)?/,'');
   await read(url.pathname,prefix+'/'+file,file.endsWith('.css')?'text/css':'text/javascript',url.origin);
  }
 }
 if(website){
  const bytes=await read('/web-environment.js','website/web-environment.js','text/javascript');
  verifyWebsiteEnvironment(bytes.toString('utf8'),origin);
 }
}
async function verify(){
 // --release requires the agent acceptance report; --release-after-readiness closes the
 // candidate lease once these readiness checks pass (agent acceptance is disabled).
 const release=process.argv.includes('--release')||process.argv.includes('--release-after-readiness');
 const artifact=path.join(os.homedir(),'.aglit-ai/pipelines/public-api-staging/artifact');
 const expected=JSON.parse(fs.readFileSync(path.join(artifact,'manifest.json'),'utf8'));
 const head=execFileSync('git',['rev-parse','HEAD'],{cwd:path.resolve(__dirname,'../..'),encoding:'utf8'}).trim();
 const admitted=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT||process.env.AGLIT_DEPLOY_SOURCE_REVISION||head;
 if(expected.sourceSha!==head||expected.sourceSha!==admitted)throw Error('Staging artifact differs from the current admitted source');
 if(expected.sourceMode==='qualification-ref'&&release)throw Error('Qualification candidates cannot release a stable staging acceptance lease');
 const artifactSha256=digest(path.join(artifact,'manifest.json'));
 const readOrigin=verificationFetch();
 const response=await readOrigin(ORIGIN+'/__aglit_staging_revision',{redirect:'error',signal:AbortSignal.timeout(15000)});
 const revision=await response.json();
 if(!response.ok||revision.version!==2||revision.engine!=='@aglit-ai/server'||!['miniflare','open-orange'].includes(revision.serverRuntime)||revision.qualificationOnly!==true||revision.licenseMode!=='unlicensed-local-login-ledger'||revision.origin!==ORIGIN||revision.sourceSha!==expected.sourceSha||revision.artifactSha256!==artifactSha256||JSON.stringify(revision.services)!==JSON.stringify(['public-api','notification-capabilities']))throw Error('Reachable staging candidate differs from this source-bound run');
 if((revision.sourceMode||'integrated-master')!==(expected.sourceMode||'integrated-master')||(revision.sourceRef||'refs/heads/master')!==(expected.sourceRef||'refs/heads/master'))throw Error('Staging source admission provenance differs');
 const health=await readOrigin(ORIGIN+'/health',{redirect:'error',signal:AbortSignal.timeout(15000)});
 const status=await health.json();
 if(!health.ok||status.status!=='healthy'||status.environment!=='staging')throw Error('Staging health is unavailable or points at another environment');
 const providers=await readOrigin(ORIGIN+'/auth/providers',{redirect:'error',signal:AbortSignal.timeout(15000)});
 if(!providers.ok)throw Error('Staging account bootstrap unavailable');
 const discovery=await providers.json();
 if(discovery.deploymentMode!=='self-hosted'||discovery.billing?.provider!=='stripe'||!discovery.billing.enabled||discovery.loginReporting?.enabled!==true||discovery.loginReporting.localRetentionDays!==90||discovery.loginReporting.remoteCollector!==false)throw Error('Staging enterprise, billing, or reporting configuration differs');
 const providerIds=JSON.stringify(discovery.providers.map(provider=>provider.id).sort());
 // Qualification requires both OAuth providers. Email-code login has a separate opt-in.
 if(providerIds!=='["apple","google"]'&&providerIds!=='["apple","email","google"]')throw Error('Staging login providers must include Apple and Google; email code is optional');
 await verifyRenderer(ORIGIN,expected.files,readOrigin);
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
 }
 if(release){
  const selected=target();
  // Close only the exact candidate lease after its preceding verification passes. The lease
  // holds ingress rollback evidence, so archive it instead of deleting it.
  const script=`const fs=require('fs'),path=require('path'),os=require('os');const p=path.join(os.homedir(),'.aglit-ai/staging/candidate.lock');const v=JSON.parse(fs.readFileSync(path.join(p,'owner.json')));if(v.sourceSha!==${JSON.stringify(expected.sourceSha)}||v.artifactSha256!==${JSON.stringify(artifactSha256)})throw Error('Staging candidate owner differs');const d=path.join(os.homedir(),'.aglit-ai/staging/closed-candidate-leases');fs.mkdirSync(d,{recursive:true,mode:0o700});fs.renameSync(p,path.join(d,v.sourceSha+'-'+Date.now()));`;
  onTarget(selected,quote(selected.nodeBinary)+' -e '+quote(script));
 }
 console.log('Verified staging candidate '+expected.sourceSha+(release?'; candidate lease closed':''));
}
module.exports={verifyRenderer};
if(require.main===module)verify().catch(e=>{console.error(e.message);process.exitCode=1;});
