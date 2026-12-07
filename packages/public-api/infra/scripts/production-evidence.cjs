'use strict';
// Read-only publication evidence. Provider credentials and response bodies never
// enter durable receipts; source/artifact hashes and fixed identities do.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const files=require('../../../../scripts/deploy/package-receipt-files.cjs');
const {deploymentConfiguration}=require('../../../../scripts/deploy/private-device-deployment.cjs');
const {resolveCloudflareDeployToken}=require('../../../../scripts/deploy/cloudflare-deploy-auth.cjs');
const root=path.resolve(__dirname,'../../../..'),packageRoot=path.join(root,'packages/public-api');
const accountId='8ccd8a0c0c37fbe50594937c55680004';
const bindings=Object.freeze([
  ['wrangler.toml','aglit-public-api','public-api/public-api-worker.js'],
  ['wrangler-notification.toml','aglit-notification-capabilities','notification/notification-capability-worker.js'],
  ['wrangler-subdomain-proxy.toml','aglit-subdomain-proxy','subdomain/subdomain-proxy-worker.js'],
  ['wrangler-third-party-api.toml','aglit-3p-api','third-party-api/third-party-api-worker.js'],
].map(([config,name,bundle])=>Object.freeze({config,name,bundle:'packages/public-api/dist/bundle/'+bundle})));
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,sha=/^[a-f0-9]{40}$/;
const fail=()=>{throw Error('Public API production evidence is incomplete; preserve the original operation');};
const ordered=value=>Array.isArray(value)?value.map(ordered):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])])):value;
const equal=(a,b)=>JSON.stringify(ordered(a))===JSON.stringify(ordered(b));
let machineIdentity;
const owner=()=>{
  // DHCP/reverse DNS can change gethostname() during a deployment. Bind custody
  // to this original Mac's hardware identity and OS account instead.
  if(!machineIdentity){
    if(process.platform!=='darwin')fail();
    const value=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:5000,maxBuffer:65536});
    const id=value.match(/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/)?.[1];
    if(!uuid.test(id||''))fail();machineIdentity=files.hash(id.toLowerCase());
  }
  return {machineIdentity,uid:process.getuid()};
};
const ownerMatches=value=>equal(value,owner())||equal(value,{host:os.hostname(),uid:process.getuid()});
const closed=(value,keys)=>{if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||Object.keys(value).some(key=>!keys.includes(key)))fail();};
const stamp=stat=>[stat.dev,stat.ino,stat.size,stat.mode,stat.uid,stat.nlink,stat.mtimeNs,stat.ctimeNs].map(String).join(':');
function read(file,maximum=32*1024*1024){
  files.canonical(file);const stat=fs.lstatSync(file,{bigint:true});
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1n||stat.size<1n||stat.size>BigInt(maximum)||typeof process.getuid==='function'&&stat.uid!==BigInt(process.getuid())||process.platform!=='win32'&&(stat.mode&0o022n))fail();
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{const bytes=fs.readFileSync(fd);if(BigInt(bytes.length)!==stat.size||stamp(stat)!==stamp(fs.fstatSync(fd,{bigint:true}))||stamp(stat)!==stamp(fs.lstatSync(file,{bigint:true})))fail();return bytes;}finally{fs.closeSync(fd);}
}
function artifact(file,maximum){const before=stamp(fs.lstatSync(file,{bigint:true})),bytes=read(file,maximum);if(before!==stamp(fs.lstatSync(file,{bigint:true})))fail();return {bytes,custody:before,sha256:files.hash(bytes)};}
function git(args){return execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false',...args],{cwd:root,encoding:'buffer',timeout:10000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}});}
function configurationVariables(text){
  const variableNames=new Set();let section='',apnsBundleConfigured=false;
    // Only committed vars may replace plaintext/JSON bindings. A code release
    // must never shadow an existing opaque provider secret with a source var.
    if(/^\s*(?:vars(?:\s*\.|\s*=)|(?:secrets_file|secrets-file)\s*=)/m.test(text))fail();
    for(const line of text.split(/\r?\n/)){
      // Device IDs are JSON keys within this committed map, never Worker bindings.
      if(/^\s*["'][^=\r\n]*["']\s*(?:\.|=)/.test(line)&&section!=='vars.AGLIT_PRIVATE_DEVICE_PORTS')fail();
      if(/^\s*\[/.test(line)){
        // This intentionally admits only the four committed configs' bare
        // table spelling. Unsupported TOML reformats stop before publication.
        const header=line.match(/^\s*(\[{1,2})([A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*)*)(\]{1,2})\s*(?:#.*)?$/);
        if(!header||header[1].length!==header[3].length||header[2]==='unsafe'||header[2].startsWith('unsafe.'))fail();
        section=header[1].length===2?'':header[2];
        if(header[1].length===2&&(header[2]==='vars'||header[2].startsWith('vars.')))fail();
        if(section.startsWith('vars.')){if(!/^vars\.[A-Z_][A-Z0-9_]*$/.test(section))fail();variableNames.add(section.slice(5));}continue;
      }
      if(section==='vars'&&line.trim()&&!line.trim().startsWith('#')){const key=line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=/);if(!key)fail();variableNames.add(key[1]);}
      // Nested HTTP config fields are public settings, not separate Worker bindings.
      if(['vars','vars.PUBLIC_API_HTTP_CONFIG'].includes(section)&&/^\s*APPLE_BUNDLE_ID\s*=/.test(line)){
        if(!/^\s*APPLE_BUNDLE_ID\s*=\s*"[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)+"\s*(?:#.*)?$/.test(line))fail();apnsBundleConfigured=true;
      }
    }
  return {variableNames,apnsBundleConfigured};
}
function snapshot(){
  files.directory(root);
  const sourceCommit=git(['rev-parse','HEAD']).toString().trim();
  if(!sha.test(sourceCommit)||git(['rev-parse','--show-toplevel']).toString().trim()!==root||git(['status','--porcelain','--untracked-files=normal']).length||
      ['AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_DEPLOY_SOURCE_REVISION'].some(key=>process.env[key]!==undefined&&process.env[key]!==sourceCommit)||
      process.env.CLOUDFLARE_ACCOUNT_ID&&process.env.CLOUDFLARE_ACCOUNT_ID!==accountId||process.env.CLOUDFLARE_ENV||
      process.env.CLOUDFLARE_API_BASE_URL&&process.env.CLOUDFLARE_API_BASE_URL!=='https://api.cloudflare.com/client/v4')fail();
  const authored=[];
  const committed=relative=>{const held=artifact(path.join(root,relative),4*1024*1024);if(!git(['show',sourceCommit+':'+relative]).equals(held.bytes))fail();authored.push({path:relative,sha256:held.sha256,custody:held.custody});return held.bytes;};
  const manifest=JSON.parse(committed('packages/public-api/package.json'));
  if(manifest.name!=='@aglit-ai/public-api'||manifest.scripts?.deploy!=='pnpm run security-scan && node infra/scripts/deploy-hybrid.js'||
      manifest.scripts?.['deploy:verify-production']!=='node infra/scripts/verify-production.cjs'||manifest.scripts.predeploy!==undefined||manifest.scripts.postdeploy!==undefined)fail();
  committed('scripts/deploy/private-device-deployment.cjs');
  for(const name of ['deploy-hybrid.js','deployment-error.cjs','production-evidence.cjs','public-http-failure.schema.json','production-receipt.cjs','verify-production.cjs','verify-remote-ui.cjs','reconcile-cli-production.cjs','cli-publication-quiescence.cjs'])committed('packages/public-api/infra/scripts/'+name);
  const workers=bindings.map(binding=>{
    const config=committed('packages/public-api/'+binding.config),top=config.toString('utf8').split(/^\s*\[/m)[0];
    if(top.match(/^name\s*=\s*"([^"]+)"\s*(?:#.*)?$/m)?.[1]!==binding.name||top.match(/^account_id\s*=\s*"([^"]+)"\s*(?:#.*)?$/m)?.[1]!==accountId)fail();
    const {variableNames,apnsBundleConfigured}=configurationVariables(config.toString('utf8'));
    const prepared=deploymentConfiguration(binding.config,config,packageRoot);
    if(prepared){variableNames.add('AGLIT_PRIVATE_DEVICE_ROUTES');variableNames.add('AGLIT_HOSTED_SITES');}
    const held=artifact(path.join(root,binding.bundle));return {...binding,...(prepared?{deploymentConfig:prepared.file,deploymentConfigSha256:prepared.sha256,routingSetupSha256:prepared.setupSha256}:{}),variableNames:[...variableNames].sort(),apnsBundleConfigured,configSha256:files.hash(config),bundleSha256:held.sha256,bundleBytes:held.bytes.length,bundleCustody:held.custody};
  });
  // Publish only Worker bundles built from this exact checkout (scripts/staging/record-build.cjs);
  // a stale dist/ from an earlier source must stop the deploy, not ship.
  let built;try{built=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.aglit-ai/pipelines/public-api-staging/worker-build.json'),'utf8'));}catch{fail();}
  if(built?.sourceSha!==sourceCommit||!built.files||typeof built.files!=='object')fail();
  for(const key of ['public-api/public-api-worker.js','notification/notification-capability-worker.js']){
    const worker=workers.find(row=>row.bundle==='packages/public-api/dist/bundle/'+key);
    if(!worker||built.files[key]!==worker.bundleSha256)fail();
  }
  const uiRoot=path.join(packageRoot,'remote-access-dist'),uiEntries=['index.html','chat.html'].map(name=>{
    const held=artifact(path.join(uiRoot,name),2*1024*1024);return {name,sha256:held.sha256,size:held.bytes.length,custody:held.custody};
  });
  const {snapshotRemoteUi}=require('./verify-remote-ui.cjs');
  let uiBytes=0;
  const uiAssets=snapshotRemoteUi(uiRoot).sort((a,b)=>a.asset.localeCompare(b.asset)).map(asset=>{
    if(!/^assets\/[A-Za-z0-9_.-]+\.(?:js|css)$/.test(asset.asset))fail();
    const held=artifact(path.join(uiRoot,asset.asset));uiBytes+=held.bytes.length;
    if(uiBytes>128*1024*1024||held.sha256!==asset.sha256)fail();
    return {...asset,size:held.bytes.length,custody:held.custody};
  });
  return {sourceCommit,directory:root,accountId,owner:owner(),authored,workers,uiEntries,uiAssets};
}
const unchanged=expected=>{if(!equal(snapshot(),expected))fail();};
function token(){
  // The standalone verifier needs the same existing credential selection as
  // normal deploy. Parse only in memory; never record env bytes or their hashes.
  const env={...process.env};
  for(const name of ['.env.production','.env.local']){
    const file=path.join(packageRoot,name);if(!fs.existsSync(file))continue;
    for(const line of read(file,262144).toString('utf8').split(/\r?\n/)){
      const trimmed=line.trim(),index=trimmed.indexOf('=');if(!trimmed||trimmed.startsWith('#')||index<1)continue;
      const key=trimmed.slice(0,index).trim();if(key&&!env[key])env[key]=trimmed.slice(index+1).trim().replace(/^['"]|['"]$/g,'');
    }
    break;
  }
  if(env.CLOUDFLARE_ACCOUNT_ID&&env.CLOUDFLARE_ACCOUNT_ID!==accountId||env.CLOUDFLARE_ENV||env.CLOUDFLARE_API_BASE_URL&&env.CLOUDFLARE_API_BASE_URL!=='https://api.cloudflare.com/client/v4')fail();
  return resolveCloudflareDeployToken({env,execute:(command,args,options)=>execFileSync(command,args,{...options,timeout:3000,maxBuffer:65536})});
}
async function body(response,maximum){
  if(!response.body)fail();const reader=response.body.getReader(),chunks=[];let size=0;
  try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>maximum)fail();chunks.push(Buffer.from(part.value));}}finally{await reader.cancel().catch(()=>{});}
  return Buffer.concat(chunks);
}
async function provider(worker,suffix,credential,deadline){
  if(!bindings.some(binding=>binding.name===worker.name)||!/^\/(?:deployments|versions\/[a-f0-9-]{36}|content\/v2)$/.test(suffix))fail();
  const response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/scripts/'+worker.name+suffix,{method:'GET',headers:{Authorization:'Bearer '+credential,Accept:'application/json'},redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.any([deadline,AbortSignal.timeout(suffix==='/content/v2'?180000:12000)])});
  const serverTime=Date.parse(response.headers.get('date')||'');
  if(!response.ok||!Number.isFinite(serverTime)||Math.abs(Date.now()-serverTime)>120000){await response.body?.cancel();fail();}return response;
}
async function jsonProvider(worker,suffix,credential,deadline){const value=JSON.parse((await body(await provider(worker,suffix,credential,deadline),2*1024*1024)).toString('utf8'));if(value.success!==true||!Array.isArray(value.errors)||value.errors.length||!value.result)fail();return value.result;}
async function version(worker,id,credential,deadline){
  if(!uuid.test(id||''))fail();const value=await jsonProvider(worker,'/versions/'+id,credential,deadline);
  if(value.id!==id||typeof value.resources?.script?.etag!=='string'||!value.resources.script.etag||!Number.isFinite(Date.parse(value.metadata?.created_on))||Date.parse(value.metadata.created_on)>Date.now()+120000)fail();return value;
}
function secretBindings(detail){
  const bindings=detail.resources?.bindings;if(!Array.isArray(bindings)||bindings.length>512||new Set(bindings.map(binding=>binding.name)).size!==bindings.length)fail();
  return bindings.filter(binding=>['secret_text','secret_key'].includes(binding.type)).map(binding=>{
    if(typeof binding.name!=='string'||!/^[_A-Za-z][_A-Za-z0-9]{0,127}$/.test(binding.name))fail();return {name:binding.name,type:binding.type};
  }).sort((a,b)=>a.name.localeCompare(b.name));
}
function resourcesDigest(detail){
  // Opaque values, if ever included in a provider response, never enter a
  // receipt or its hashes. Secret preservation uses Wrangler's deploy contract.
  secretBindings(detail);return files.hash(JSON.stringify(ordered({...detail.resources,bindings:detail.resources.bindings.map(binding=>['secret_text','secret_key'].includes(binding.type)?{name:binding.name,type:binding.type}:binding)})));
}
async function active(worker,credential,deadline){
  const result=await jsonProvider(worker,'/deployments',credential,deadline),deployment=result.deployments?.[0];
  if(!uuid.test(deployment?.id||'')||deployment.strategy!=='percentage'||!Number.isFinite(Date.parse(deployment.created_on))||Date.parse(deployment.created_on)>Date.now()+120000||
      !Array.isArray(deployment.versions)||deployment.versions.length!==1||deployment.versions[0].percentage!==100||!uuid.test(deployment.versions[0].version_id||''))fail();
  const detail=await version(worker,deployment.versions[0].version_id,credential,deadline);
  return {name:worker.name,deploymentId:deployment.id,createdAt:deployment.created_on,versionId:detail.id,versionCreatedAt:detail.metadata.created_on,
    scriptEtag:detail.resources.script.etag,resourcesSha256:resourcesDigest(detail),secretBindings:secretBindings(detail)};
}
async function verifyContent(worker,credential,observed,deadline){
  const response=await provider(worker,'/content/v2',credential,deadline),type=response.headers.get('content-type')||'';
  const etag=value=>typeof value==='string'?value.replace(/^W\//,'').replace(/^"|"$/g,''):'';
  const contentEtag=etag(response.headers.get('etag')),bytes=await body(response,32*1024*1024);let content=bytes;
  if(/^multipart\/form-data\s*;/i.test(type)){
    const form=await new Response(bytes,{headers:{'content-type':type}}).formData(),parts=[...form.values()];
    if(parts.length!==1||typeof parts[0]==='string'||parts[0].size>32*1024*1024)fail();content=Buffer.from(await parts[0].arrayBuffer());
  }else if(!/^(?:application|text)\/(?:javascript|ecmascript)(?:\+module)?(?:\s*;|$)/i.test(type))fail();
  const digest=files.hash(content),versionEtag=etag(observed.scriptEtag);
  if(digest!==worker.bundleSha256||content.length!==worker.bundleBytes||!versionEtag||(versionEtag!==digest&&contentEtag!==versionEtag))fail();
}
async function inspect(worker,expected,credential,deadline){
  const first=await active(worker,credential,deadline);
  if(expected&&!equal(first,expected))fail();await verifyContent(worker,credential,first,deadline);
  if(!equal(first,await active(worker,credential,deadline)))fail();return first;
}
// Only this module can mint a recoverable public HTTP observation. Arbitrary
// exceptions, provider failures and caller-shaped objects never become evidence.
const publicFailures=new WeakMap();
function publicFailure(value,snapshot,notBefore=0,notAfter=Date.now()){
  closed(value,['kind','url','expectedStatus','status','observedAt','bodySha256','bodyBytes']);
  const urls=new Map([
    ...snapshot.uiAssets.map(asset=>{if(!/^assets\/[A-Za-z0-9_.-]+\.(?:js|css)$/.test(asset.asset))fail();return ['https://console.aglit.ai/remote-access/'+asset.asset,200];}),
    ['https://console.aglit.ai/health',200],['https://3p-api.aglit.ai/health',200],
    ['https://console.aglit.ai/users/me/remote-pipeline-devices',401],['https://console.aglit.ai/api/team/access',401],
  ]);
  if(value.kind!=='aglit-public-http-status-failure-v1'||typeof value.url!=='string'||value.url.length>2048||urls.get(value.url)!==value.expectedStatus||
      !Number.isInteger(value.status)||value.status<100||value.status>599||value.status===value.expectedStatus||
      !Number.isSafeInteger(value.observedAt)||value.observedAt<notBefore||value.observedAt>notAfter||
      !/^[a-f0-9]{64}$/.test(value.bodySha256||'')||!Number.isSafeInteger(value.bodyBytes)||value.bodyBytes<0||value.bodyBytes>65536)fail();
  return value;
}
function recoverPublicFailure(error,snapshot,notBefore){
  const value=publicFailures.get(error);if(!value)throw error;
  return publicFailure(value,snapshot,notBefore);
}
async function request(url,status,deadline,maximum=2*1024*1024){
    const response=await fetch(url,{method:'GET',redirect:'error',credentials:'omit',cache:'no-store',headers:{'Cache-Control':'no-cache',Pragma:'no-cache'},signal:AbortSignal.any([deadline,AbortSignal.timeout(15000)])});
    if(response.status!==status){
      const bytes=await body(response,65536),error=Error('Public HTTP status does not match the original publication');
      publicFailures.set(error,Object.freeze({kind:'aglit-public-http-status-failure-v1',url,expectedStatus:status,status:response.status,observedAt:Date.now(),bodySha256:files.hash(bytes),bodyBytes:bytes.length}));throw error;
    }
    const bytes=await body(response,maximum);return {response,bytes};
}
async function verifyUi(snapshot,deadline){
  for(const asset of snapshot.uiAssets){const {bytes}=await request('https://console.aglit.ai/remote-access/'+asset.asset,200,deadline,32*1024*1024);if(bytes.length!==asset.size||files.hash(bytes)!==asset.sha256)fail();}
}
async function publicChecks(snapshot,deadline){
  const probes=[];await verifyUi(snapshot,deadline);
  for(const [id,url,key,value]of [['public-api','https://console.aglit.ai/health','status','healthy'],['third-party-api','https://3p-api.aglit.ai/health','worker','3PAPIWorker']]){
    const {response,bytes}=await request(url,200,deadline,65536);if(!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')||JSON.parse(bytes)[key]!==value)fail();probes.push({id,status:200});
  }
  for(const [id,url]of [['pipeline-auth','https://console.aglit.ai/users/me/remote-pipeline-devices'],['team-auth','https://console.aglit.ai/api/team/access']]){
    const {response,bytes}=await request(url,401,deadline,65536);if(!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')||typeof JSON.parse(bytes).error!=='string'||!/no-store/i.test(response.headers.get('cache-control')||''))fail();probes.push({id,status:401});
  }
  for(const [id,authorization]of [['pipeline-publication-auth',undefined],['pipeline-publication-wrong-bearer','Bearer invalid-publication-proof']]){
    const response=await fetch('https://pipelines.aglit.ai/api/pipeline/runner',{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
      headers:{'Content-Type':'application/json','Cache-Control':'no-cache',Pragma:'no-cache',...(authorization?{Authorization:authorization}:{})},
      body:JSON.stringify({action:'package-publication-ready'}),signal:AbortSignal.any([deadline,AbortSignal.timeout(15000)])});
    if(response.status!==410){await response.body?.cancel();fail();}
    const bytes=await body(response,1024);let denial;try{denial=JSON.parse(bytes);}catch{fail();}
    closed(denial,['error','message']);
    if(denial.error!=='cloud_pipeline_retired'||denial.message!=='Pipelines are stored and controlled on your computers. Use Remote Access.'||!/^application\/json(?:;|$)/i.test(response.headers.get('content-type')||'')||!/no-store/i.test(response.headers.get('cache-control')||''))fail();
    probes.push({id,status:410});
  }
  return probes;
}
module.exports={configurationVariables,root,packageRoot,accountId,bindings,uuid,sha,fail,equal,ordered,closed,owner,ownerMatches,read,snapshot,unchanged,token,active,version,inspect,verifyUi,publicChecks,publicFailure,recoverPublicFailure};
