'use strict';
const {resolveCommandContext}=require('./device-pipeline-execution-context.cjs');
const {sessionCommandEnvironment}=require('../../../scripts/deploy/pipeline-session-environment.cjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const {execFileSync,spawn}=require('node:child_process');
const {compilePipelineConfig}=require('./pipeline-config.cjs');
const {repositoryIdentity}=require('./device-pipeline-repository.cjs');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const windows=require('../../../scripts/deploy/pipeline-windows-private.cjs');
const storage=require('../scripts/package-cd-storage.cjs');
const hash=value=>createHash('sha256').update(value).digest('hex');
const copy=value=>JSON.parse(JSON.stringify(value));
const now=()=>new Date().toISOString();
const environmentKeys=new Set(['AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_PACKAGE_CD_STATE_DIRECTORY','AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT','AGLIT_DEPLOY_CONFIG_ROOT','AGLIT_PIPELINE_RUNNER_CONFIG','AGLIT_PACKAGE_CD_BYPASS_MEMORY_LIMITS',
 'AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS','AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST','AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST','AGLIT_CUSTOMER_GUEST_RELEASE_TRUST','APPLE_NOTARY_PROFILE','CSC_NAME','PATH']);
function nativeEnvironment(value,source){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Original physical operator context required');
 const result={};for(const [key,text] of Object.entries(value)){
  if(!environmentKeys.has(key)||typeof text!=='string'||text.length>32768||/[\0\r\n]/.test(text))throw Error('Closed nonsecret physical native context required');result[key]=text;
 }
 if(result.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined&&result.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==source)throw Error('Physical native source context differs');
 return {...result,AGLIT_PACKAGE_CD_SOURCE_COMMIT:source};
}
function resource(name){
 const candidates=name==='device-pipeline-command.cjs' ? [path.join(__dirname,'physical-pipeline-resources','device-pipeline-command.js'),path.join(__dirname,'device-pipeline-command.js'),path.join(__dirname,'device-pipeline-command.cjs')]
  : [path.join(__dirname,'physical-pipeline-resources',name),path.join(__dirname,'pipeline-resources',name),path.resolve(__dirname,'../../../scripts/dev',name)];
 const file=candidates.find(candidate=>fs.existsSync(candidate));
 if(!file)throw Error('Shipped standalone physical pipeline resource unavailable');
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>4*1024*1024||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('Physical pipeline resource custody unavailable');
 return file;
}
async function createPhysicalPipelineExecutor({stateRoot,assertOwner,certificatePath,onError}){
 if(process.platform!=='win32'||process.arch!=='x64'||typeof assertOwner!=='function')throw Error('Original physical Windows executor required');
 // This concrete module verifies protected enrollment, hardware, disabled task,
 // original native queue ownership and frozen native inputs. No allow callback.
 const {createOriginalWindowsPipelineCustody}=require('./original-windows-pipeline-custody.cjs');
 const custody=await createOriginalWindowsPipelineCustody({certificatePath});
 const certificate=files.read(certificatePath);if(!certificate)throw Error('Original protected physical handoff certificate unavailable');
 const ledger=await require('./physical-pipeline-executor.cjs').createPhysicalPipelineLedger({stateRoot,assertOwner,ownerSha256:certificate.sha256});
 const root=path.join(stateRoot,'physical-pipeline-executions-v1');
 await windows.ensurePrivateDirectory(root,assertOwner);
 const pending=new Map(),handles=new Map(),advancing=new Map();let closing=false,closed=false;
 const report=()=>{try{onError?.(Error('Physical pipeline custody or command evidence unavailable; retained work was not replayed'));}catch{}};
 function read(file,maximum=65536){
  if(!fs.existsSync(file))return null;
  const bytes=windows.heldPrivateBytes(file,maximum);return JSON.parse(bytes.toString('utf8'));
 }
 function save(file,value){const bytes=Buffer.from(JSON.stringify(value));if(bytes.length>65536)throw Error('Bounded physical execution record required');const prior=files.read(file);if(prior)files.replace(file,bytes,prior);else files.exclusive(file,bytes);}
 async function owner(){if(closed)throw Error('Physical executor closed');await assertOwner();files.unchanged(certificatePath,certificate);windows.admitPrivateDirectory(root);}
 function git(directory,args,maximum=1024*1024){return execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.hooksPath=NUL','-C',directory,...args],{encoding:'utf8',timeout:15000,maxBuffer:maximum,stdio:['ignore','pipe','pipe'],env:{...sessionCommandEnvironment({environment:process.env}),GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}}).trim();}
 async function revalidate(handle){await owner();if(await handle.revalidate()!==true)throw Error('Original physical command custody changed');}
 async function release(id){const handle=handles.get(id);if(handle){await handle.close();handles.delete(id);}}
 function inspectSource(repository,command){
  const grant=command.authorization,input=command.admission;
  if(repositoryIdentity(git(repository,['remote','get-url','origin'],4096))!==repositoryIdentity(grant.repositoryUrl))throw Error('Original physical source repository differs');
  git(repository,['merge-base','--is-ancestor',input.sourceCommit,'refs/remotes/origin/'+grant.branch],4096);
  const raw=git(repository,['show',input.sourceCommit+':'+grant.configPath]);
  if(hash(raw)!==input.configRevision){
   // Git's text output is preserved for YAML hashes, including final newlines.
   const exact=execFileSync('git',['-C',repository,'show',input.sourceCommit+':'+grant.configPath],{timeout:15000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});
   if(hash(exact)!==input.configRevision)throw Error('Frozen physical pipeline config differs');
  }
  const YAML=require('yaml'),document=YAML.parseDocument(raw,{uniqueKeys:true,maxAliasCount:0});
  if(document.errors.length)throw Error('Invalid frozen physical pipeline YAML');
  const plan=compilePipelineConfig(document.toJS({maxAliasCount:0})),node=plan.nodes.find(value=>value.key===input.nodeKey);
  if(!node||node.agent||node.command!==input.command||node.platform&&node.platform!=='win32')throw Error('Frozen physical command or platform differs');
  const packagePath=path.posix.dirname(path.posix.dirname(grant.configPath)),manifestPath=(packagePath==='.'?'':packagePath+'/')+'package.json';
  const manifest=JSON.parse(git(repository,['show',input.sourceCommit+':'+manifestPath]));
  if(typeof manifest.scripts?.[input.command]!=='string'||hash(manifest.scripts[input.command])!==input.scriptSha256)throw Error('Frozen physical package script differs');
  return {config:plan.config,node,packagePath};
 }
 function sourcePaths(repository,source,packagePath,inputs){
  const names=git(repository,['ls-tree','-d','--name-only',source+':packages'],65536).split('\n').filter(Boolean);
  if(names.length>256||names.some(name=>!/^[-a-zA-Z0-9._]+$/.test(name)))throw Error('Bounded physical workspace catalog required');
  const manifests=new Map(),byName=new Map();
  for(const name of names){try{const value=JSON.parse(git(repository,['show',source+':packages/'+name+'/package.json'],262144));manifests.set('packages/'+name,value);if(value.name)byName.set(value.name,'packages/'+name);}catch{/* Non-package source directories are not dependencies. */}}
  const selected=new Set(),visit=directory=>{if(selected.has(directory))return;selected.add(directory);const manifest=manifests.get(directory);if(!manifest)return;for(const name of Object.keys({...manifest.dependencies,...manifest.devDependencies,...manifest.optionalDependencies})){const dependency=byName.get(name);if(dependency)visit(dependency);}};
  visit(packagePath);selected.add('scripts');
  for(const input of inputs||[]){
   const prefix=input.split(/[?*{]/,1)[0].replace(/\/$/,'');
   const relative=path.posix.normalize(path.posix.join(packagePath,prefix||'.'));
   if(relative==='..'||relative.startsWith('../')||path.posix.isAbsolute(relative))throw Error('Physical pipeline source input escapes repository');
   try{git(repository,['cat-file','-t',source+':'+relative],1024);selected.add(relative);}catch{/* An absent input contributes no source path. */}
  }
  return [...selected];
 }
 function cacheRoot(config,command,node){
  const configured=config.cache.directory;
  const base=configured.startsWith('~/')?path.join(os.homedir(),configured.slice(2)):path.isAbsolute(configured)?configured:path.join(os.homedir(),configured);
  const relative=path.relative(os.homedir(),path.resolve(base));
  if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw Error('Physical pipeline cache must remain in the original user profile');
  return path.join(path.resolve(base),'physical',hash(command.authorization.id).slice(0,32),...(node.branch?['branches',...node.branch.split('/')]:[]));
 }
 async function assertNoUnclosedPredecessor(command){
  const packagePath=value=>path.posix.dirname(path.posix.dirname(value.authorization.configPath));
  let cursor=0;
  for(let page=0;page<10;page++){
   const result=await ledger.listCommands({after:cursor,limit:100});
   for(const prior of result.records){
    if(prior.command.receiptId===command.receiptId||packagePath(prior.command)!==packagePath(command)||repositoryIdentity(prior.command.authorization.repositoryUrl)!==repositoryIdentity(command.authorization.repositoryUrl))continue;
    const directory=path.join(root,prior.command.receiptId),record=read(path.join(directory,'execution.json'));
    if(!record)continue; // A retained delivery alone never began source work.
    if(record.commandSha256!==prior.commandSha256)throw Error('Original physical predecessor ledger differs');
    if(record.phase==='retained'||record.phase==='preparation-failed')continue;
    const result=observation(prior.command,record,directory);
    if(!result?.receipt.closureConfirmed||!result.receipt.completedAt)throw Error('Original same-package physical work requires positive closure before a new source admission');
   }
   if(!result.hasMore)return;
   cursor=result.nextCursor;
  }
  throw Error('Bounded physical predecessor history incomplete');
 }
 async function prepare(command,record,file){
  let handle;
  try{
   await owner();await assertNoUnclosedPredecessor(command);handle=await custody.acquire(command);
   if(!handle||handle.allowed!==true||typeof handle.revalidate!=='function'||typeof handle.close!=='function'||typeof handle.sourceRepositoryDirectory!=='string'||!path.isAbsolute(handle.sourceRepositoryDirectory))throw Error('Concrete original physical command handoff unavailable');
   handles.set(command.receiptId,handle);await revalidate(handle);
   const repository=fs.realpathSync(handle.sourceRepositoryDirectory),environment=nativeEnvironment(handle.environment,command.admission.sourceCommit);
   const executionContext=resolveCommandContext(handle.commandContext,environment);
   const capacity=storage.configuration(repository,environment.AGLIT_PACKAGE_CD_STATE_DIRECTORY||stateRoot);
   // The durable preparation intent precedes every fetch/worktree side effect.
   record.phase='preparing';record.preparationStartedAt=now();save(file,record);
   await storage.run('git',['-C',repository,'fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules','origin',command.authorization.branch],{cwd:repository,env:{...executionContext.environment,...environment,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'},stdio:'ignore',shell:false,windowsHide:true},capacity);
   await revalidate(handle);
   const definition=inspectSource(repository,command),cacheDirectory=cacheRoot(definition.config,command,definition.node);
   await windows.ensurePrivateDirectory(cacheDirectory,()=>revalidate(handle));
   const builds=path.join(cacheDirectory,'builds');await windows.ensurePrivateDirectory(builds,()=>revalidate(handle));
   const buildDirectory=path.join(builds,command.admission.sourceCommit+'-'+command.admission.configRevision.slice(0,16));
   const captures=path.join(cacheDirectory,'captures');await windows.ensurePrivateDirectory(captures,()=>revalidate(handle));
   const capture=path.join(captures,command.admission.sourceCommit+'-'+command.admission.configRevision+'.json');
   if(fs.existsSync(buildDirectory)){
    const saved=read(capture);
    if(!saved||saved.buildDirectory!==buildDirectory||saved.sourceCommit!==command.admission.sourceCommit||saved.configRevision!==command.admission.configRevision)throw Error('Retained physical source preparation is unproven; preserve it');
   }else{
    const includes=sourcePaths(repository,command.admission.sourceCommit,definition.packagePath,definition.config.inputs);
    await revalidate(handle);
    await storage.run('python3',[resource('create-task-worktree.py'),buildDirectory,'--repo',repository,'--branch','pipeline-physical/'+command.receiptId,'--base',command.admission.sourceCommit,...includes.flatMap(value=>['--include',value])],{cwd:repository,env:{...executionContext.environment,...environment},stdio:'ignore',shell:false,windowsHide:true},capacity);
    save(capture,{buildDirectory,sourceCommit:command.admission.sourceCommit,configRevision:command.admission.configRevision,inputsSha256:hash(JSON.stringify(includes)),completedAt:now()});
   }
   await revalidate(handle);
   const cwd=path.resolve(buildDirectory,definition.packagePath);
   if(git(buildDirectory,['rev-parse','HEAD'],4096)!==command.admission.sourceCommit||git(buildDirectory,['status','--porcelain','--untracked-files=no'],65536)||hash(JSON.parse(fs.readFileSync(path.join(cwd,'package.json'),'utf8')).scripts?.[command.admission.command]||'')!==command.admission.scriptSha256)throw Error('Prepared physical source or script changed');
   record.phase='prepared';record.buildDirectory=buildDirectory;record.cacheDirectory=cacheDirectory;record.cwd=cwd;record.preparedAt=now();save(file,record);
  }catch(error){
   const sourceClosed=error.nativeClosureUnconfirmed!==true&&(error.packageCommandClosed===true||error.packageCommandStarted===false||!record.preparationStartedAt);
   record.phase=!record.preparationStartedAt?'retained':sourceClosed?'preparation-failed':'uncertain';record.reason=sourceClosed?'Physical source preparation failed before package command execution':'Physical source preparation or original native custody requires reconciliation';
   if(sourceClosed){record.preparationClosureConfirmed=true;record.completedAt=now();}
   save(file,record);report();
   // Once preparation started, a detached source process may remain after a
   // controller fault. Keep original leases until a positive closure is known.
   if(sourceClosed)await release(command.receiptId);
  }
 }
 function observation(command,record,directory){
  if(record.phase==='preparation-failed'&&record.preparationClosureConfirmed===true){return {receipt:{id:command.receiptId,...copy(command.admission),sourceDeviceId:command.authorization.sourceDeviceId,targetDeviceId:command.authorization.targetDeviceId,status:'failed',createdAt:record.createdAt,completedAt:record.completedAt,closureConfirmed:true,executionStarted:false,reason:record.reason},log:{available:false,chunks:[],complete:false,truncated:false}};}
  const evidenceDirectory=record.activeDirectory||directory;
  const native=read(path.join(evidenceDirectory,'receipt.json')),log=read(path.join(evidenceDirectory,'log.json'),2*1024*1024);
  if(!native)return null;
  if(native.token!==record.token||!['running','waiting','succeeded','failed','interrupted'].includes(native.status)||typeof native.startedAt!=='string'||!Number.isFinite(Date.parse(native.startedAt))||native.exitCode!==undefined&&!Number.isInteger(native.exitCode))throw Error('Original physical supervisor receipt differs');
  if(native.status==='succeeded'&&(native.exitCode!==0||native.closureConfirmed!==true||!native.completedAt))throw Error('Unproven physical supervisor success');
  const a=command.admission,receipt={id:command.receiptId,...copy(a),sourceDeviceId:command.authorization.sourceDeviceId,targetDeviceId:command.authorization.targetDeviceId,status:native.status,createdAt:record.createdAt,startedAt:native.startedAt,
   ...(native.completedAt?{completedAt:native.completedAt}:{}),...(Number.isInteger(native.exitCode)?{exitCode:native.exitCode}:{}),...(typeof native.closureConfirmed==='boolean'?{closureConfirmed:native.closureConfirmed}:{}),...(typeof native.executionStarted==='boolean'?{executionStarted:native.executionStarted}:{}),...(native.error?{reason:String(native.error).slice(0,2000)}:{})};
  if(native.result!==undefined&&(native.status==='running'||native.closureConfirmed===true&&['waiting','succeeded','failed'].includes(native.status)))receipt.result=require('./device-pipeline-result.cjs').validatePipelineResult(native.result);
  if(log&&(!Array.isArray(log.chunks)||log.chunks.length>256||typeof log.complete!=='boolean'||typeof log.truncated!=='boolean'))throw Error('Original physical command logs unavailable');
  if(log){let sequence=0;for(const chunk of log.chunks){if(!chunk||Object.keys(chunk).sort().join(',')!=='sequence,stream,text'||!Number.isSafeInteger(chunk.sequence)||chunk.sequence<=sequence||!log.truncated&&chunk.sequence!==sequence+1||!['stdout','stderr'].includes(chunk.stream)||typeof chunk.text!=='string'||chunk.text.length>4096)throw Error('Original physical command log chunk differs');sequence=chunk.sequence;}}
  if(native.completedAt!==undefined&&(!Number.isFinite(Date.parse(native.completedAt))||Date.parse(native.completedAt)<Date.parse(native.startedAt))||native.closureConfirmed!==undefined&&typeof native.closureConfirmed!=='boolean')throw Error('Original physical supervisor closure evidence differs');
  return {receipt,log:log?{available:true,chunks:log.chunks,complete:log.complete&&native.status!=='waiting',truncated:log.truncated}:{available:false,chunks:[],complete:false,truncated:false}};
 }
 return {leaseId:ledger.leaseId,
  async advance(command,checkpoint){
   if(advancing.has(command.receiptId))return advancing.get(command.receiptId);
   const operation=(async()=>{
   if(closing||typeof checkpoint!=='function')throw Error('Live physical executor and guest claim checkpoint required');
   await owner();
   const retained=await ledger.retainCommand(command,{ownerSha256:certificate.sha256});
   const directory=path.join(root,command.receiptId);await windows.ensurePrivateDirectory(directory,owner);
   const file=path.join(directory,'execution.json');let record=read(file);
   if(record&&(record.commandSha256!==retained.commandSha256||record.admissionSha256!==command.admissionSha256))throw Error('Physical durable execution occurrence differs');
   if(!record){record={version:1,commandSha256:retained.commandSha256,admissionSha256:command.admissionSha256,createdAt:now(),phase:'retained'};save(file,record);}
   if(['starting','launched','terminal','capacity-waiting','preparation-failed'].includes(record.phase)){
    const result=observation(command,record,directory);
    const capacityClosed=result?.receipt.status==='waiting'&&result.receipt.closureConfirmed===true&&result.receipt.executionStarted===false&&result.receipt.completedAt;
    if(capacityClosed&&(record.admissions||0)<32){
     // Canonical supervisor waiting is issued only when disk admission failed
     // before a package child existed. Preserve that receipt; a fresh generation
     // still needs fresh protected custody AND the guest grant checkpoint.
     if(!record.nextAdmissionAt){record.phase='capacity-waiting';record.nextAdmissionAt=Date.now()+30000;save(file,record);}
     if(Date.now()<record.nextAdmissionAt)return result;
     if(!handles.has(command.receiptId)){
      await assertNoUnclosedPredecessor(command);
      const handle=await custody.acquire(command);
      if(!handle||handle.allowed!==true||typeof handle.revalidate!=='function'||typeof handle.close!=='function')throw Error('Original physical custody unavailable for closed prestart capacity recovery');
      handles.set(command.receiptId,handle);
     }
     await revalidate(handles.get(command.receiptId));
     record.phase='prepared';delete record.nextAdmissionAt;save(file,record);
    }else{
     if(result?.receipt.closureConfirmed===true&&result.receipt.completedAt){if(record.phase!=='preparation-failed')record.phase='terminal';save(file,record);await release(command.receiptId);}
     return result;
    }
   }
   if(pending.has(command.receiptId))return null;
   if(record.phase==='retained'){
    const operation=prepare(command,record,file).catch(()=>report()).finally(()=>pending.delete(command.receiptId));pending.set(command.receiptId,operation);return null;
   }
   if(record.phase!=='prepared'||!handles.has(command.receiptId))return null;
   const handle=handles.get(command.receiptId);await revalidate(handle);
   if(git(record.buildDirectory,['rev-parse','HEAD'],4096)!==command.admission.sourceCommit||hash(JSON.parse(fs.readFileSync(path.join(record.cwd,'package.json'),'utf8')).scripts?.[command.admission.command]||'')!==command.admission.scriptSha256)throw Error('Physical source changed at command boundary');
   const native=nativeEnvironment(handle.environment,command.admission.sourceCommit),entry=resource('device-pipeline-command.cjs'),executionContext=resolveCommandContext(handle.commandContext,native);
   const admissionsDirectory=path.join(directory,'admissions');await windows.ensurePrivateDirectory(admissionsDirectory,()=>revalidate(handle));
   const generation=(record.admissions||0)+1;
   if(generation>32)throw Error('Physical capacity recovery budget exhausted; preserve original receipts');
   const activeDirectory=path.join(admissionsDirectory,String(generation).padStart(2,'0'));
   windows.createExclusiveDirectory(activeDirectory);
   const launch=path.join(activeDirectory,'launch.json');record.token=randomUUID();record.admissions=generation;record.activeDirectory=activeDirectory;
   save(launch,{token:record.token,script:command.admission.command,cwd:record.cwd,buildDirectory:record.buildDirectory,cacheDirectory:record.cacheDirectory,stateDirectory:stateRoot,runId:command.admission.runId,sourceCommit:command.admission.sourceCommit,configRevision:command.admission.configRevision,nativeEnvironment:native,commandContext:executionContext.context,logPath:path.join(activeDirectory,'log.json'),receiptPath:path.join(activeDirectory,'receipt.json')});
   await revalidate(handle);await checkpoint();await revalidate(handle);
   // Persist uncertainty before process creation. A crash here is never replayed.
   record.phase='starting';record.launchIntentAt=now();save(file,record);
   const child=spawn(executionContext.executable,[entry,launch],{cwd:record.buildDirectory,detached:true,stdio:'ignore',windowsHide:true,env:{...executionContext.environment,...native,...(executionContext.context?{}:{ELECTRON_RUN_AS_NODE:'1'})}});
   await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.unref();
   record.phase='launched';record.supervisorPid=child.pid;save(file,record);
   return observation(command,record,directory);
   })();advancing.set(command.receiptId,operation);try{return await operation;}finally{advancing.delete(command.receiptId);}
  },
  async close(){
   if(closed)return;closing=true;
   // Preparation owns watched native processes; let it positively settle.
   await Promise.allSettled([...advancing.values()]);
   await Promise.all([...pending.values()]);
   for(const id of [...handles.keys()]){
    const directory=path.join(root,id),record=read(path.join(directory,'execution.json'));
    const native=read(path.join(record?.activeDirectory||directory,'receipt.json'));
    if(record?.phase==='prepared'||native?.token===record?.token&&native?.closureConfirmed===true&&native?.completedAt)await release(id);
   }
   if(handles.size){closing=false;throw Error('Original physical work retains native leases; executor cannot close until positive reconciliation');}
   closed=true;await ledger.close();
  },
 };
}
module.exports={createPhysicalPipelineExecutor};
