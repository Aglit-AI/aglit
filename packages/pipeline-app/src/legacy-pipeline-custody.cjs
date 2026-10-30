'use strict';
// This boundary reads/fences the original installation. It never stops a
// service, signals a process, changes a native gate or starts an adoption itself.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const {repositoryIdentity}=require('./device-pipeline-repository.cjs');
const {readLegacyPipelineSnapshot}=require('./legacy-pipeline-snapshot.cjs');
const {buildLegacyPipelineAdoptionPlan}=require('./legacy-pipeline-adoption.cjs');
const {parsePackageCdGate,packageCdGateKey}=require('./package-cd-report.cjs');
const deviceId='6274c588cc041450',physicalHost='allens-macbook-pro.tailnet.ts.net';
const packages=new Set(['public-api','web-app','model-proxy-service','mobile-app','desktop-app','host-app']);
const hash=value=>crypto.createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const isOriginalRepository=url=>{try{return repositoryIdentity(url)==='github.com/aglit-ai/monorepo';}catch{return false;}};
function privateFile(file,maximum=1048576,content=true){
 const before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>maximum||fs.realpathSync(file)!==file||typeof process.getuid!=='function'||before.uid!==process.getuid()||before.mode&0o022)throw Error('Original native pipeline file custody unavailable');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const held=fs.fstatSync(fd),bytes=content?fs.readFileSync(fd):undefined,after=fs.lstatSync(file);if(['dev','ino','size','mtimeMs','ctimeMs'].some(key=>before[key]!==held[key]||held[key]!==after[key]))throw Error('Original native pipeline file changed');return bytes;}finally{fs.closeSync(fd);}
}
function configuration(configPath){
 const value=JSON.parse(privateFile(configPath));
 if(value.branch!=='master'||value.report?.key!=='package-cd:agle'||!path.isAbsolute(value.stateDirectory)||path.resolve(value.stateDirectory)!==value.stateDirectory||!Array.isArray(value.targets)||!value.targets.length||value.targets.length>32||value.targets.some(target=>!packages.has(target.package?.replace(/^packages\//,''))||!/^packages\/[a-z0-9-]+$/.test(target.package)||!path.isAbsolute(target.directory)||!/^[-a-z0-9]{1,64}$/.test(target.id)))throw Error('Original Agle pipeline configuration unavailable');return value;
}
// A finite/manual native command may not own the old dispatch lease. Read the
// original guest AND original host, with bounded process/cwd inventories. An
// uninspectable candidate never establishes idle custody. No command text is
// returned to product clients or included in the certificate.
function processInventory(host,supervisedOwners=[]){
 if(host){const native=require('./original-mac-host-custody.cjs').readOriginalMacHostCustody();if(native)return native;}
 const run=(command,args)=>execFileSync(host?'ssh':command,host?['-o','BatchMode=yes','-o','ConnectTimeout=10',physicalHost,command,...args]:args,{stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:4*1024*1024,encoding:'utf8'});
 const output=run('/bin/ps',['-axo','pid=,ppid=,command=']);
 const lines=output.split('\n').filter(line=>line.trim());
 if(lines.length>8192||!lines.length)throw Error('Bounded original native process inventory unavailable');
 const rows=lines.map(line=>{const item=/^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);if(!item||!item[3].trim()||![item[1],item[2]].every(value=>Number.isSafeInteger(Number(value))))throw Error('Complete original native process inventory required');return {pid:Number(item[1]),ppid:Number(item[2]),command:item[3]};});
 if(new Set(rows.map(row=>row.pid)).size!==rows.length)throw Error('Unique original native process inventory required');
 let cwdOutput;try{cwdOutput=run('/usr/sbin/lsof',['-n','-P','-d','cwd','-Fpn']);}catch{throw Error('Original native working-directory inventory unavailable');}
 const cwd=new Map();let pid;for(const line of cwdOutput.split('\n')){if(/^p\d+$/.test(line))pid=Number(line.slice(1));else if(line.startsWith('n')&&pid)cwd.set(pid,line.slice(1));}
 const exempt=new Set();if(!host){let current=process.pid;for(let depth=0;current&&depth<32;depth++){exempt.add(current);current=rows.find(row=>row.pid===current)?.ppid;}}
 if(!host){
  const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs');
  const supervised=new Set();
  for(const owner of supervisedOwners){const row=rows.find(value=>value.pid===owner.pid);if(!row||nativeProcessIdentity(owner.pid).birth!==owner.birth||!row.command.endsWith(owner.launchPath)||!row.command.includes('device-pipeline-command.'))throw Error('Generalized supervisor native identity changed');exempt.add(owner.pid);supervised.add(owner.pid);}
  for(let depth=0;depth<64;depth++){let added=false;for(const row of rows)if(supervised.has(row.ppid)&&!supervised.has(row.pid)){supervised.add(row.pid);exempt.add(row.pid);added=true;}if(!added)break;}
 }
 const nativePattern=/(?:package-cd(?:-launcher|-controller)?\.cjs|device-pipeline-command\.(?:cjs|js)|heavy-deploy|host-takeover|scripts\/[^\s]*(?:release|deploy|build|pipeline)[^\s]*\.(?:cjs|mjs|js|py)|\b(?:build|pipeline):(?:windows|mac|ios|android|deploy|install)\b)/i;
 const candidate=/\b(?:node|pnpm|npm|yarn|python3?|bash|zsh|sh|xcodebuild|swift|cargo|rustc|clang|cmake|ninja|gradle|java|dotnet|msbuild)(?:\s|$)/i;
 const owners=rows.filter(row=>!exempt.has(row.pid)&&(nativePattern.test(row.command)||candidate.test(row.command)&&(!cwd.has(row.pid)||/(?:\/aglit-ai(?:\/|$)|\/aglit-task-worktrees(?:\/|$)|\/\.aglit-ai\/package-cd(?:\/|$))/.test(cwd.get(row.pid)))));
 if(owners.length)throw Error('Original '+(host?'physical host':'guest')+' finite/native work retains custody ('+owners.length+' candidates)');
 return {scope:host?physicalHost:'original-agle-guest',sha256:hash({rows,cwd:[...cwd]}),observedAt:new Date().toISOString()};
}
function gateDigest(entries){
 if(!Array.isArray(entries)||entries.length>512)throw Error('Fresh authoritative native gate evidence required');
 const seen=new Set(),values=entries.map(entry=>{if(entry.reportKey!=='package-cd:agle')throw Error('Original native gate report differs');const key=packageCdGateKey(entry.reportKey,entry.targetId,entry.stage);if(seen.has(key))throw Error('Duplicate native gate evidence');seen.add(key);parsePackageCdGate(entry.value);return {key,rawSha256:hash(entry.value===null?'null':entry.value)};}).sort((a,b)=>a.key.localeCompare(b.key));return hash(values);
}
function originalTargetBindings(pipelines,targets){
 const branches={'public-api':'','web-app':'','model-proxy':'','mobile-ios':'ios','mobile-android':'android','desktop-mac':'mac','host-mac':'mac','host-mac-store':'mac-store'};
 return Object.fromEntries(pipelines.map(pipeline=>[pipeline.id,targets.filter(target=>target.package===pipeline.packagePath).map(target=>{
  const branch=branches[target.id];if(branch===undefined)throw Error('Original target branch has no reviewed migration binding');
  if(!pipeline.nodes)return {targetId:target.id,branch};
  const selected=pipeline.nodes.filter(node=>node.branch===branch);
  if(!selected.length){
   if(target.id==='host-mac'&&pipeline.packagePath==='packages/host-app')return {targetId:target.id,branch,historicalOnly:true};
   throw Error('Original target branch is absent from the current pipeline');
  }
  const available=new Set(['build',...target.stages]),gateStages={};
  for(const node of selected){const stage=node.command==='pipeline:install'?'build':node.workflow?node.key.split('/').at(-1):node.stageId;if(available.has(stage))gateStages[node.key]=stage;}
  return {targetId:target.id,branch,gateStages};
 })]));
}
function createLegacyPipelineCustody(identity){
 const configPath=identity.configPath||path.join(os.homedir(),'.aglit-ai/package-cd/config.json');
 let leases=[],binding,journals,configSha256,ownerProof,certificate;
 function close(){for(const database of [...leases].reverse()){try{database.close();}catch{}}leases=[];binding=undefined;journals=undefined;certificate=undefined;}
 function scope(){if(identity.deviceId!==deviceId||require('./original-agle-pipeline-identity.cjs').assertOriginalAglePipelineIdentity().deviceId!==deviceId||process.platform!=='darwin')throw Error('Original Agle native custody is unavailable on this device');}
 function acquire(supervisedOwners=[]){
  scope();if(leases.length)return;
  const config=configuration(configPath);
  try{execFileSync('/bin/launchctl',['print','gui/'+process.getuid()+'/ai.aglit.package-cd'],{stdio:'pipe',timeout:5000,maxBuffer:16384});throw Error('Original native launcher remains registered');}catch(error){if(error.status!==113)throw error;}
  if(fs.existsSync(path.join(config.stateDirectory,'controllers/active.json')))throw Error('Original native controller custody remains unresolved');
  const owners=[...new Set(config.targets.map(target=>target.package.slice(9)))];
  function hold(file,transaction){privateFile(file,512*1024*1024,false);const database=new DatabaseSync(file);try{database.exec('PRAGMA busy_timeout=0; '+transaction);}catch(error){database.close();throw error;}leases.push(database);return database;}
  try{
   for(const file of [path.join(config.stateDirectory,'controllers/launcher.sqlite'),path.join(config.stateDirectory,'runner-lock.sqlite'),...owners.map(owner=>path.join(config.stateDirectory,'package-dispatch',owner+'-lease.sqlite'))])hold(file,'BEGIN EXCLUSIVE');
   journals={dispatchDatabase:hold(path.join(config.stateDirectory,'package-dispatch/journal.sqlite'),'BEGIN IMMEDIATE'),recoveryDatabase:hold(path.join(config.stateDirectory,'recovery.sqlite'),'BEGIN IMMEDIATE'),buildDatabase:hold(path.join(config.stateDirectory,'build-current.sqlite'),'BEGIN IMMEDIATE')};
   if(journals.dispatchDatabase.prepare('SELECT owner FROM owners WHERE active_id IS NOT NULL LIMIT 1').get())throw Error('Original native package owner remains active');
   ownerProof=[processInventory(false,supervisedOwners),processInventory(true)];binding=config;configSha256=hash(privateFile(configPath));
  }catch(error){close();throw error;}
 }
 function prepareAdoption({supervisedOwners=[]}={}){acquire(supervisedOwners);if(hash(privateFile(configPath))!==configSha256)throw Error('Original native configuration changed');const snapshot=readLegacyPipelineSnapshot({config:binding,...journals});if(snapshot.blockers.length)throw Error('Original native queue/work custody remains unresolved');return {snapshot,configuration:binding,ownerProof};}
 async function commitAdoption(service,input){
  if(input.preserveAdmissionHold!==undefined&&typeof input.preserveAdmissionHold!=='boolean')throw Error('Explicit original admission hold policy required');
  if(await service.getLegacyAdoptionReceipt(input.repositoryId))return restoreAdoption(service,{repositoryId:input.repositoryId});
  const prepared=prepareAdoption();if(typeof identity.readRemoteEvidence!=='function')throw Error('Canonical original gate/history reader is required for adoption');
  const remoteEvidence=await identity.readRemoteEvidence({configuration:binding,includeHistory:true,snapshot:prepared.snapshot});if(input.remoteEvidence&&hash(input.remoteEvidence)!==hash(remoteEvidence))throw Error('Supplied evidence differs from fresh canonical native state');
  const repository=(await service.listRepositories()).repositories.find(value=>value.id===input.repositoryId);
  const pipelines=await service.getLegacyAdoptionDefinitions(input.repositoryId,input.legacyTargetsByPipeline);
  const plan=buildLegacyPipelineAdoptionPlan({snapshot:prepared.snapshot,pipelines,repository,remoteEvidence});
  if(!plan.ready)throw Object.assign(Error('Original pipeline evidence is not ready for adoption'),{adoptionBlockers:[...plan.blockers,...plan.pipelines.flatMap(value=>value.blockers)]});
  // Re-read process custody after remote I/O and immediately before the atomic
  // generalized catalog commit. Held original SQL leases prevent admissions.
  ownerProof=[processInventory(false),processInventory(true)];if(readLegacyPipelineSnapshot({config:binding,...journals}).sha256!==prepared.snapshot.sha256)throw Error('Original native evidence changed before adoption commit');
  const receipt=await service.applyLegacyAdoption({repositoryId:input.repositoryId,legacyTargetsByPipeline:input.legacyTargetsByPipeline,snapshot:prepared.snapshot,remoteEvidence,configuration:binding,configurationText:privateFile(configPath).toString('utf8'),configurationSha256:configSha256});
  if(receipt.planSha256!==plan.sha256||receipt.snapshotSha256!==prepared.snapshot.sha256)throw Error('Committed adoption certificate differs');
  certificate={...receipt,configSha256,gateSha256:gateDigest(remoteEvidence.gates),pipelineIds:plan.pipelines.map(value=>value.pipelineId),ownerProof};
  if(!input.preserveAdmissionHold)await service.setAdmissionHold(input.repositoryId,null);return {...receipt,ownerProof:ownerProof.map(value=>({...value}))};
 }
 async function restoreAdoption(service,{repositoryId}){
  const receipt=await service.getLegacyAdoptionReceipt(repositoryId);if(!receipt)throw Error('Committed original pipeline adoption is unavailable');
  const supervisedOwners=await service.getNativeSupervisorCustody();
  const prepared=prepareAdoption({supervisedOwners});
  if(receipt.snapshotSha256!==prepared.snapshot.sha256||receipt.configurationSha256!==configSha256)throw Error('Original native custody or configuration changed after adoption');
  if(typeof identity.readRemoteEvidence!=='function')throw Error('Canonical original gate reader required');
  const evidence=await identity.readRemoteEvidence({configuration:binding,includeHistory:false});
  if(gateDigest(evidence.gates)!==receipt.gateEvidenceSha256)throw Error('Original native gate revisions changed after adoption');
  // Re-certify existing immutable evidence, without reimporting histories or
  // replacing current definitions, gates, active work or newly observed source.
  certificate={...receipt,configSha256,gateSha256:receipt.gateEvidenceSha256,ownerProof:prepared.ownerProof};
  return {...receipt,ownerProof:prepared.ownerProof.map(value=>({...value}))};
 }
 async function policy(pipeline){
  if(!isOriginalRepository(pipeline.repositoryUrl))return {allowed:true};
  try{scope();if(!certificate||!leases.length||certificate.repositoryId!==pipeline.repositoryId||hash(privateFile(configPath))!==certificate.configSha256)return {allowed:false,reason:'Waiting for verified adoption of original queues, gates and history'};
   const evidence=await identity.readRemoteEvidence({configuration:binding,includeHistory:false});if(gateDigest(evidence.gates)!==certificate.gateSha256)return {allowed:false,reason:'Original native gate revisions changed; controlled reconciliation is required'};
   return {allowed:true};
  }catch{return {allowed:false,reason:'Waiting for original native ownership and adoption evidence'};}
 }
 async function nativeEnvironment(input){
  const decision=await policy(input);if(!decision.allowed)throw Error(decision.reason);
  return readPipelineNativeEnvironment(input,configPath);
 }

 return {policy,nativeEnvironment,prepareAdoption,commitAdoption,restoreAdoption,close,inspect:()=>({deviceId,physicalHost,config:configuration(configPath),handoffHeld:leases.length>0,certified:Boolean(certificate)})};
}
// Native input descriptors and operator files are configuration, not an old
// scheduler admission. Current registered jobs retain their exact package pins.
function readPipelineNativeEnvironment(input,configPath=path.join(os.homedir(),'.aglit-ai/package-cd/config.json')){
  if(!isOriginalRepository(input.repositoryUrl))return {};
  require('./original-agle-pipeline-identity.cjs').assertOriginalAglePipelineIdentity();
  const binding=configuration(configPath);
  const target=binding.targets.find(target=>(input.packagePath!=='packages/host-app'||input.node.branch!=='mac-store'||target.id==='host-mac-store')&&target.package===input.packagePath&&(!target.platform||target.platform===(input.node.platform||process.platform))&&(input.packagePath!=='packages/mobile-app'||!input.node.branch||target.buildScript==='build:'+input.node.branch.split('/')[0]));
  if(!target&&binding.targets.some(value=>value.package===input.packagePath))throw Error('Original package native input binding unavailable');
  const runnerConfig=path.join(os.homedir(),'.aglit-ai/pipeline/config.json'),files=require('../../../scripts/deploy/package-receipt-files.cjs'),held=files.read(runnerConfig);
  if(!held)throw Error('Original private operator configuration unavailable');
  const configuration=JSON.parse(held.bytes),configured=configuration.operatorConfigRoot??configuration.repo;
  if(typeof configured!=='string'||!path.isAbsolute(configured))throw Error('Original operator root binding unavailable');
  const operatorRoot=fs.realpathSync(configured);files.directory(operatorRoot);files.unchanged(runnerConfig,held);
  return {AGLIT_DEPLOY_CONFIG_ROOT:operatorRoot,AGLIT_PIPELINE_RUNNER_CONFIG:runnerConfig,AGLIT_PACKAGE_CD_SOURCE_COMMIT:input.sourceCommit,AGLIT_PACKAGE_CD_STATE_DIRECTORY:binding.stateDirectory,...(target?.nativeBuildInput?{AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT:target.nativeBuildInput}:{})};
 }
function originalControllerSourceDirectory(){
 require('./original-agle-pipeline-identity.cjs').assertOriginalAglePipelineIdentity();
 const directory=path.join(os.homedir(),'Projects','aglit-ai');
 if(fs.realpathSync(directory)!==directory)throw Error('Canonical original controller repository required');
 return directory;
}
module.exports={readPipelineNativeEnvironment,originalTargetBindings,createLegacyPipelineCustody,isOriginalRepository,originalControllerSourceDirectory,requiresPrivateSourceParent:false};
