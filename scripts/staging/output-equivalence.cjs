'use strict';
// A complete verified output closure, not a hand-maintained dependency guess.
// Only the website's closed provenance record may differ by source revision.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const need=(value,message)=>{if(!value)throw Error(message);};
const hex=/^[a-f0-9]{64}$/,revision=/^[a-f0-9]{40}$/;
const keys=(value,expected)=>value&&typeof value==='object'&&!Array.isArray(value)&&
 Object.keys(value).sort().join(',')===[...expected].sort().join(',');
function describeArtifact(directory){
 const runtime=require('./runtime.cjs'),manifest=runtime.manifestAt(directory);
 need(keys(manifest,['version','engine','qualificationOnly','licenseMode','services','origin',
  'sourceSha','sourceMode','sourceRef','cacheKey','createdAt','files']),
  'Unknown Staging manifest fields require normal deployment');
 need(hex.test(manifest.cacheKey)&&Number.isFinite(Date.parse(manifest.createdAt)),
  'Source-bound Staging build metadata required');
 const names=Object.keys(manifest.files).sort();
 need(names.length>0&&names.length<=50000&&names.includes('website/release.json'),
  'Complete Staging output closure required');
 const releaseText=fs.readFileSync(path.join(directory,'website/release.json'),'utf8');
 const release=JSON.parse(releaseText);
 need(keys(release,['version','entry','revision'])&&release.version===1&&release.entry==='website'&&
  release.revision===manifest.sourceSha,'Closed website source provenance required');
 need(releaseText.split(manifest.sourceSha).length===2,'One literal source revision required');
 const normalized=names.map(name=>[name,name==='website/release.json'?
  sha(releaseText.replace(manifest.sourceSha,'0'.repeat(40))):manifest.files[name]]);
 const content={version:1,engine:manifest.engine,qualificationOnly:manifest.qualificationOnly,
  licenseMode:manifest.licenseMode,services:manifest.services,origin:manifest.origin,
  sourceMode:manifest.sourceMode,sourceRef:manifest.sourceRef,files:normalized};
 return {version:1,sourceSha:manifest.sourceSha,artifactSha256:runtime.digest(path.join(directory,'manifest.json')),
  contentSha256:sha(JSON.stringify(content)),fileCount:names.length};
}
function privateDirectory(directory,publicOutput=false){
 const stat=fs.lstatSync(directory);
 need(stat.isDirectory()&&!stat.isSymbolicLink()&&fs.realpathSync(directory)===directory&&
  stat.uid===process.getuid()&&!(stat.mode&(publicOutput?0o022:0o077)),'Original Staging directory custody required');
}
function listener(port=58987){
 const ids=[...new Set(execFileSync('/usr/sbin/lsof',
  ['-nP','-a','-iTCP:'+port,'-sTCP:LISTEN','-t'],{encoding:'utf8',timeout:5000,
   stdio:['ignore','pipe','pipe']}).trim().split(/\s+/))];
 need(ids.length===1&&/^[1-9][0-9]*$/.test(ids[0]),'One original Staging listener required');
 const pid=Number(ids[0]),ps=field=>execFileSync('/bin/ps',['-p',String(pid),'-o',field+'='],
  {encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
 const birth=ps('lstart'),executable=ps('comm');
 need(Number(ps('uid'))===process.getuid()&&
  /^([A-Za-z]{3} ){2}\s*\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(birth)&&
  fs.realpathSync(executable)===fs.realpathSync(process.execPath),
  'Original owner and native Node listener required');
 return {pid,birth,executable};
}
async function jsonRead(url){
 const response=await fetch(url,{redirect:'error',cache:'no-store',
  signal:AbortSignal.timeout(5000),headers:{'Cache-Control':'no-cache'}});
 need(response.ok,'Running Staging readiness unavailable');
 const text=await response.text();need(Buffer.byteLength(text)<=65536,'Bounded Staging readiness required');
 return JSON.parse(text);
}
function configurationEvidence(state,original,receipt){
 const runtime=require('./runtime.cjs'),records=new Map();
 function preciseBirth(identity){
  // Darwin SDK sys/proc_info.h: PROC_PIDTBSDINFO=3, proc_bsdinfo.
  // The original native SDK ABI was qualified by a targeted header-only compile.
  const program="import ctypes,json,sys\nclass BSDInfo(ctypes.Structure):\n _fields_=[('pbi_flags',ctypes.c_uint32),('pbi_status',ctypes.c_uint32),('pbi_xstatus',ctypes.c_uint32),('pbi_pid',ctypes.c_uint32),('pbi_ppid',ctypes.c_uint32),('pbi_uid',ctypes.c_uint32),('pbi_gid',ctypes.c_uint32),('pbi_ruid',ctypes.c_uint32),('pbi_rgid',ctypes.c_uint32),('pbi_svuid',ctypes.c_uint32),('pbi_svgid',ctypes.c_uint32),('rfu_1',ctypes.c_uint32),('pbi_comm',ctypes.c_char*16),('pbi_name',ctypes.c_char*32),('pbi_nfiles',ctypes.c_uint32),('pbi_pgid',ctypes.c_uint32),('pbi_pjobc',ctypes.c_uint32),('e_tdev',ctypes.c_uint32),('e_tpgid',ctypes.c_uint32),('pbi_nice',ctypes.c_int32),('pbi_start_tvsec',ctypes.c_uint64),('pbi_start_tvusec',ctypes.c_uint64)]\npid=int(sys.argv[1]);value=BSDInfo();lib=ctypes.CDLL('/usr/lib/libproc.dylib')\nlib.proc_pidinfo.argtypes=[ctypes.c_int,ctypes.c_int,ctypes.c_uint64,ctypes.c_void_p,ctypes.c_int]\nsize=ctypes.sizeof(value)\nassert size==136 and BSDInfo.pbi_start_tvsec.offset==120\nassert lib.proc_pidinfo(pid,3,0,ctypes.byref(value),size)==size\nassert value.pbi_pid==pid and value.pbi_start_tvsec>0 and value.pbi_start_tvusec<1000000\nprint(json.dumps({'pid':pid,'seconds':value.pbi_start_tvsec,'microseconds':value.pbi_start_tvusec}))\n";
  const info=JSON.parse(execFileSync('/usr/bin/python3',['-I','-S','-c',program,String(identity.pid)],
   {encoding:'utf8',timeout:5000,maxBuffer:4096,stdio:['ignore','pipe','pipe']}));
  need(keys(info,['pid','seconds','microseconds'])&&info.pid===identity.pid&&
   Number.isSafeInteger(info.seconds)&&info.seconds>0&&Number.isInteger(info.microseconds)&&
   info.microseconds>=0&&info.microseconds<1000000,'Original native high-resolution birth required');
  const time=info.seconds*1000+info.microseconds/1000,coarse=Date.parse(identity.birth);
  need(Number.isFinite(coarse)&&time>=coarse&&time<coarse+1000,
   'Native process occurrence changed during high-resolution observation');
  return time;
 }

 function defaultNativeEnvironment(identity){
  // Query on the original owner device only. Inspect names in memory; never
  // return, hash, persist or log process environment bytes or credential values.
  const native=execFileSync('/bin/ps',['eww','-p',String(identity.pid),'-o','command='],
   {encoding:'utf8',timeout:5000,maxBuffer:256*1024,stdio:['ignore','pipe','pipe']});
  need(!/(?:^|\s)(?:NODE_[A-Z0-9_]+|AGLIT_DEVICE_TRANSPORT_PROVIDER|AGLIT_TAILSCALE_DOMAIN)=/.test(native),
   'Non-default loaded native environment requires normal deployment');
 }
 defaultNativeEnvironment(original);
 const before=preciseBirth(original);
 need(Number.isFinite(before),'Original native process birth required');
 function track(file,olderThan=before){
  need(path.isAbsolute(file),'Absolute private configuration reference required');
  const s=fs.lstatSync(file);
  need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&
   !(s.mode&0o022)&&fs.realpathSync(file)===file&&Number.isFinite(s.ctimeMs)&&s.ctimeMs<olderThan,
   'Configuration or provisioning changed since the original native occurrence');
  records.set(file,{dev:s.dev,ino:s.ino,size:s.size,ctimeMs:s.ctimeMs,mtimeMs:s.mtimeMs});
 }
 for(const file of ['host.json','serverconfig.json','auth.env','open-orange.json','server/installation-keys.json'])
  track(path.join(state,file));
 track(fs.realpathSync(process.execPath));
 const config=runtime.privateJson(path.join(state,'serverconfig.json'));
 function references(value,key=''){
  if(typeof value==='string'){
   if(path.isAbsolute(value))track(value);
   else if(/(?:File|Path|Directory)$/i.test(key))throw Error('Unqualified relative configuration reference');
  }else if(Array.isArray(value)){for(const entry of value)references(entry,key);}
  else if(value&&typeof value==='object'){for(const [name,entry] of Object.entries(value))references(entry,name);}
 }
 references(config);
 const sharedConfig=runtime.privateJson(path.join(state,'open-orange.json'));
 track(sharedConfig.tokenFile);
 const shared=require('./open-orange.cjs').readSharedEngine(state,true);
 need(receipt.serverRuntime==='open-orange'&&receipt.sharedEngineSha256===shared.sha256,
  'Original private engine provisioning differs from installed receipt');
 // Only the default native environment is qualified here. Non-default launchd
 // overrides, a pool/gateway topology, or an unknown role always deploy normally.
 for(const name of ['AGLIT_DEVICE_TRANSPORT_PROVIDER','AGLIT_TAILSCALE_DOMAIN']){
  const value=execFileSync('/bin/launchctl',['getenv',name],{encoding:'utf8',timeout:5000,
   stdio:['ignore','pipe','pipe']}).trim();
  need(!value,'Non-default native transport environment requires normal deployment');
 }
 const gui=execFileSync('/bin/launchctl',['print','gui/'+process.getuid()],{encoding:'utf8',timeout:5000,
  maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']});
 need(!/\b(?:AGLIT_DEVICE_TRANSPORT_PROVIDER|AGLIT_TAILSCALE_DOMAIN|NODE_[A-Z0-9_]+)\s*(?:=>|=)/.test(gui),
  'Unqualified native GUI environment requires normal deployment');
 const plist=path.join(require('node:os').homedir(),'Library/LaunchAgents/ai.aglit.staging.api.plist');
 track(plist);
 const plistStat=fs.lstatSync(plist);
 need(plistStat.isFile()&&!plistStat.isSymbolicLink()&&plistStat.uid===process.getuid()&&
  !(plistStat.mode&0o077)&&fs.realpathSync(plist)===plist,'Original private native launch configuration required');
 const launch=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',plist],
  {encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}));
 need(keys(launch,['Label','ProgramArguments','RunAtLoad','KeepAlive','ThrottleInterval',
  'ExitTimeOut','StandardOutPath','StandardErrorPath'])&&launch.Label==='ai.aglit.staging.api'&&
  JSON.stringify(launch.ProgramArguments)===JSON.stringify([process.execPath,path.join(state,'current/runtime.cjs'),path.join(state,'current')])&&
  launch.RunAtLoad===true&&launch.KeepAlive===true&&launch.ThrottleInterval===10&&launch.ExitTimeOut===15&&
  launch.StandardOutPath===path.join(state,'api.log')&&launch.StandardErrorPath===path.join(state,'api-error.log'),
  'Native launch role or environment differs');
 const args=execFileSync('/bin/ps',['-p',String(original.pid),'-o','command='],
  {encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
 need(launch.ProgramArguments.every(arg=>!/[\s]/.test(arg))&&args===launch.ProgramArguments.join(' '),
  'Actual native listener arguments differ');
 const launchBytes=fs.readFileSync(plist);
 const gatewayFile=path.join(require('node:os').homedir(),'.aglit-ai/development/private-dev-access/gateway.json');
 const gateway=runtime.privateJson(gatewayFile);
 need(keys(gateway,['version','tlsPort','stagingPort','stagingCertFile','stagingKeyFile',
  'consoleCertFile','consoleKeyFile'])&&gateway.version===4&&gateway.stagingPort===58987&&
  Number.isInteger(gateway.tlsPort)&&gateway.tlsPort>=1024&&gateway.tlsPort<=65535&&gateway.tlsPort!==58987,
  'Only the original standalone TLS ingress is qualified');
 const ingress=listener(gateway.tlsPort),ingressBirth=preciseBirth(ingress);
 defaultNativeEnvironment(ingress);
 need(Number.isFinite(ingressBirth),'Original private TLS process birth required');
 track(gatewayFile,Math.min(before,ingressBirth));
 const ingressCli=path.join(state,'ingress','cli-'+receipt.packageFiles['dist/cli.cjs']+'.cjs');
 track(ingressCli,ingressBirth);
 need(sha(fs.readFileSync(ingressCli))===receipt.packageFiles['dist/cli.cjs'],
  'Original content-addressed ingress differs from audited package');
 const ingressPlist=path.join(require('node:os').homedir(),'Library/LaunchAgents/ai.aglit.staging.tls-gateway.plist');
 track(ingressPlist,ingressBirth);
 need(!(fs.lstatSync(ingressPlist).mode&0o077),'Original owner-only ingress launch configuration required');
 const ingressLaunch=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',ingressPlist],
  {encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}));
 const ingressArgs=[process.execPath,ingressCli,'ingress','--config',gatewayFile,
  '--drain-file',path.join(state,'ingress-maintenance')];
 need(keys(ingressLaunch,['Label','ProgramArguments','RunAtLoad','KeepAlive','ThrottleInterval',
  'StandardOutPath','StandardErrorPath'])&&ingressLaunch.Label==='ai.aglit.staging.tls-gateway'&&
  JSON.stringify(ingressLaunch.ProgramArguments)===JSON.stringify(ingressArgs)&&
  ingressLaunch.RunAtLoad===true&&ingressLaunch.KeepAlive===true&&ingressLaunch.ThrottleInterval===10&&
  ingressLaunch.StandardOutPath===path.join(state,'ingress.log')&&
  ingressLaunch.StandardErrorPath===path.join(state,'ingress-error.log'),
  'Native ingress launch role or environment differs');
 const ingressActual=execFileSync('/bin/ps',['-p',String(ingress.pid),'-o','command='],
  {encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
 need(ingressArgs.every(arg=>!/[\s]/.test(arg))&&ingressActual===ingressArgs.join(' '),
  'Actual native ingress listener arguments differ');

 for(const [file,hostname] of [[gateway.stagingCertFile,'staging.aglit.ai'],
  [gateway.consoleCertFile,'console.staging.aglit.ai']]){
  track(file,Math.min(before,ingressBirth));
  const certificate=new crypto.X509Certificate(fs.readFileSync(file));
  need(certificate.checkHost(hostname)&&Date.parse(certificate.validFrom)<=Date.now()&&
   Date.parse(certificate.validTo)>Date.now(),'Original private TLS certificate is not currently valid');
 }
 for(const file of [gateway.stagingKeyFile,gateway.consoleKeyFile])track(file,Math.min(before,ingressBirth));
 // auth.env owns inline secret values; inspect only absolute file references in
 // memory. Neither secret bytes nor their digests enter evidence or diagnostics.
 for(const line of fs.readFileSync(path.join(state,'auth.env'),'utf8').split(/\r?\n/)){
  const match=/^[A-Z_][A-Z0-9_]*=(.*)$/.exec(line);
  if(!match)continue;
  const value=match[1].trim().replace(/^['"]|['"]$/g,'');
  if(path.isAbsolute(value))track(value);
 }
 function unchanged(){
  need(preciseBirth(original)===before&&preciseBirth(ingress)===ingressBirth,
   'Native occurrence changed during configuration observation');
  defaultNativeEnvironment(original);defaultNativeEnvironment(ingress);
  for(const [file,record] of records){
   const s=fs.lstatSync(file);
   need(s.isFile()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&!(s.mode&0o022)&&
    fs.realpathSync(file)===file&&JSON.stringify({dev:s.dev,ino:s.ino,size:s.size,ctimeMs:s.ctimeMs,mtimeMs:s.mtimeMs})===JSON.stringify(record),
    'Private configuration or provisioning changed during observation');
  }
  need(fs.readFileSync(plist).equals(launchBytes)&&JSON.stringify(listener(gateway.tlsPort))===JSON.stringify(ingress),
   'Native ingress configuration or occurrence changed');
 }
 unchanged();
 return {ingress,unchanged};
}
async function observeRetained(state){
 // Retained-output evidence reads launchd registrations and macOS process records. On a
 // Linux host the deploy treats this refusal like any other: it installs normally.
 if(process.platform!=='darwin')throw Error('Retained Staging output evidence requires macOS; deploying normally');
 privateDirectory(state);
 const directory=fs.realpathSync(path.join(state,'current')),slot=path.basename(directory);
 need(['a','b'].includes(slot)&&path.dirname(directory)===path.join(state,'releases'),
  'Original fixed Staging release slot required');
 privateDirectory(path.dirname(directory));privateDirectory(directory,true);
 const runtime=require('./runtime.cjs'),descriptor=describeArtifact(directory);
 const host=runtime.privateJson(path.join(state,'host.json'));
 const hardwareUuid=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],
  {encoding:'utf8',timeout:5000}).match(/"IOPlatformUUID"\s*=\s*"([A-F0-9-]+)"/)?.[1];
 need(host.version===1&&host.hardwareUuid===hardwareUuid&&host.port===58987,
  'Original Staging physical host required');
 const custody=require('./transfer-custody.cjs').createCustody();
 need(custody.pending(state)===null,'Pending Staging writer requires normal deployment reconciliation');
 const install=path.join(state,'server-install-'+slot);privateDirectory(install);
 const receipt=runtime.privateJson(path.join(install,'installation.json'));
 need(receipt.version===1&&receipt.sourceSha===descriptor.sourceSha&&
  receipt.artifactSha256===descriptor.artifactSha256&&receipt.qualificationOnly===true&&receipt.apiOnly===false&&
  receipt.packageSha256===runtime.digest(path.join(directory,'server.tgz'))&&
  hex.test(receipt.lockSha256)&&receipt.packageFiles&&typeof receipt.packageFiles==='object'&&
  !Array.isArray(receipt.packageFiles)&&Object.keys(receipt.packageFiles).length<=50000,
  'Original audited installed package receipt required');
 const lock=path.join(install,'package-lock.json'),lockStat=fs.lstatSync(lock);
 need(lockStat.isFile()&&!lockStat.isSymbolicLink()&&fs.realpathSync(lock)===lock&&
  runtime.digest(lock)===receipt.lockSha256,'Audited installed dependency lock required');
 const packageRoot=path.join(install,'node_modules/@aglit-ai/server');
 need(fs.realpathSync(packageRoot)===packageRoot,'Original installed package required');
 for(const [name,hash] of Object.entries(receipt.packageFiles)){
  need(!name.includes('\\')&&!path.isAbsolute(name)&&!name.split('/').some(p=>!p||p==='.'||p==='..')&&
   hex.test(hash),'Closed installed package inventory required');
  const file=path.join(packageRoot,name),stat=fs.lstatSync(file);
  need(stat.isFile()&&!stat.isSymbolicLink()&&fs.realpathSync(file)===file&&
   runtime.digest(file)===hash,'Installed package differs from audited receipt');
 }
 for(const name of ['package.json','dist/cli.cjs','dist/runtime.cjs','dist/worker.js','dist/bindings.json'])
  need(hex.test(receipt.packageFiles[name]),'Audited package inventory incomplete');
 const original=listener(),configuration=configurationEvidence(state,original,receipt);
 const live=await jsonRead('http://127.0.0.1:58987/__aglit_staging_revision');
 need(live.version===2&&live.origin===runtime.ORIGIN&&live.sourceSha===descriptor.sourceSha&&
  live.artifactSha256===descriptor.artifactSha256&&live.nodeVersion===process.versions.node&&
  live.serverRuntime==='open-orange'&&live.qualificationOnly===true&&live.apiOnly===false&&live.nativeEnvironmentDefault===true,
  'Actual serving revision, artifact and native Node must match');
 const health=await jsonRead('http://127.0.0.1:58987/health');
 need(health&&typeof health==='object'&&!Array.isArray(health)&&
  health.status==='healthy'&&health.environment==='staging'&&
  typeof health.timestamp==='string'&&Number.isFinite(Date.parse(health.timestamp)),
  'Canonical healthy Staging API response required');
 need(JSON.stringify(listener())===JSON.stringify(original)&&
  fs.realpathSync(path.join(state,'current'))===directory&&
  runtime.digest(path.join(directory,'manifest.json'))===descriptor.artifactSha256&&
  custody.pending(state)===null,'Staging serving occurrence or custody changed');
 configuration.unchanged();
 return {...descriptor,hardwareUuid,nodeVersion:process.versions.node,processIdentity:original,
  ingressProcessIdentity:configuration.ingress,configurationVerified:true,apiOnly:false,observedAt:Date.now()};
}
function validateObservation(value){
 need(keys(value,['version','sourceSha','artifactSha256','contentSha256','fileCount',
  'hardwareUuid','nodeVersion','processIdentity','ingressProcessIdentity','configurationVerified','apiOnly','observedAt'])&&value.version===1&&
  value.configurationVerified===true&&value.apiOnly===false&&
  revision.test(value.sourceSha)&&hex.test(value.artifactSha256)&&hex.test(value.contentSha256)&&
  Number.isSafeInteger(value.fileCount)&&value.fileCount>0&&value.fileCount<=50000&&
  /^[A-F0-9-]{36}$/.test(value.hardwareUuid)&&/^\d+\.\d+\.\d+$/.test(value.nodeVersion)&&
  Number.isSafeInteger(value.observedAt)&&Math.abs(Date.now()-value.observedAt)<30000&&
  keys(value.processIdentity,['pid','birth','executable'])&&
  Number.isSafeInteger(value.processIdentity.pid)&&value.processIdentity.pid>1&&
  typeof value.processIdentity.birth==='string'&&/^([A-Za-z]{3} ){2}\s*\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(value.processIdentity.birth)&&
  typeof value.processIdentity.executable==='string'&&path.isAbsolute(value.processIdentity.executable)&&
  value.processIdentity.executable.length<=4096&&!/[\r\n\0]/.test(value.processIdentity.executable),
  'Closed verified Staging observation required');
 need(keys(value.ingressProcessIdentity,['pid','birth','executable'])&&
  Number.isSafeInteger(value.ingressProcessIdentity.pid)&&value.ingressProcessIdentity.pid>1&&
  typeof value.ingressProcessIdentity.birth==='string'&&Number.isFinite(Date.parse(value.ingressProcessIdentity.birth))&&
  typeof value.ingressProcessIdentity.executable==='string'&&path.isAbsolute(value.ingressProcessIdentity.executable),
  'Closed native ingress occurrence required');
 return value;
}
function validateRetainedReceipt(value){
 need(keys(value,['version','kind','id','installed','requestedSourceSha','requestedArtifactSha256',
  'servingSourceSha','servingArtifactSha256','contentSha256','fileCount','hardwareUuid',
  'nodeVersion','processIdentity','ingressProcessIdentity','configurationVerified','apiOnly','observedAt'])&&value.version===1&&
  value.kind==='aglit-staging-retained-serving-artifact-v1'&&value.installed===false&&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.id)&&
  revision.test(value.requestedSourceSha)&&hex.test(value.requestedArtifactSha256),
  'Closed Staging retained-source receipt required');
 validateObservation({version:1,sourceSha:value.servingSourceSha,
  artifactSha256:value.servingArtifactSha256,contentSha256:value.contentSha256,
  fileCount:value.fileCount,hardwareUuid:value.hardwareUuid,nodeVersion:value.nodeVersion,
  processIdentity:value.processIdentity,ingressProcessIdentity:value.ingressProcessIdentity,
  configurationVerified:value.configurationVerified,apiOnly:value.apiOnly,observedAt:value.observedAt});
 return value;
}
module.exports={describeArtifact,observeRetained,validateObservation,validateRetainedReceipt};
