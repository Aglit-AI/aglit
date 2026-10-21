'use strict';
// One original-profile listener handoff. No credential provisioning, runtime
// restart, service-family rotation, fallback transport or native replay.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync,spawn}=require('node:child_process');
const {createRequire}=require('node:module');
const {checkout,pipelineRoot}=require('./pipeline-build-lane.cjs');
const {authorizePipelineListenerPreparation,pipelineListenerOperation}=require('./pipeline-release-authorize.cjs');
const schema=require('./pipeline-listener-update.schema.json');
const deviceId='6274c588cc041450',host='allens-macbook-pro.tailnet.ts.net';
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
// Process-local only: a retained verified file cannot qualify a restarted PID.
let acknowledgedListenerOccurrence;
const native=(exe,args,input)=>execFileSync(exe,args,{input,encoding:'utf8',timeout:exe==='git'&&args.includes('status')?15000:5000,maxBuffer:2*1024*1024,stdio:['pipe','pipe','pipe'],env:{...process.env,LC_ALL:'C'}}).trim();
function validate(value,rule=schema){
 if(Object.hasOwn(rule,'const')&&value!==rule.const||rule.enum&&!rule.enum.includes(value))throw Error('Invalid private listener constant');
 const type=value===null?'null':Array.isArray(value)?'array':Number.isSafeInteger(value)?'integer':typeof value;
 if(rule.type&&rule.type!==type&&!(rule.type==='number'&&type==='integer'))throw Error('Invalid private listener type');
 if(typeof value==='number'&&(!Number.isFinite(value)||rule.minimum!==undefined&&value<rule.minimum))throw Error('Invalid private listener number');
 if(type==='string'&&(rule.pattern&&!new RegExp(rule.pattern).test(value)||rule.maxLength&&value.length>rule.maxLength))throw Error('Invalid private listener string');
 if(type==='array'){if(value.length<(rule.minItems??0)||value.length>(rule.maxItems??Infinity))throw Error('Invalid private listener collection');for(const item of value)validate(item,rule.items);}
 if(type==='object'){if(rule.required.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!Object.hasOwn(rule.properties,k)))throw Error('Unknown private listener fields');for(const[k,v]of Object.entries(value))validate(v,rule.properties[k]);}
}
function statKey(stat){return Object.fromEntries(['dev','ino','uid','mode','size','mtimeMs','ctimeMs'].map(k=>[k,stat[k]]));}
function regular(file,{privateFile=true,maximum=128000}={}){
 if(!path.isAbsolute(file)||fs.realpathSync(file)!==file)throw Error('Original listener path is not canonical');
 const before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>maximum||process.getuid&&before.uid!==process.getuid()||privateFile&&(before.mode&0o077))throw Error('Original listener file custody unavailable');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const bytes=Buffer.alloc(maximum+1);let count=0,n;while(count<bytes.length&&(n=fs.readSync(fd,bytes,count,bytes.length-count,null))>0)count+=n;
  if(count>maximum||count!==before.size||JSON.stringify(statKey(fs.fstatSync(fd)))!==JSON.stringify(statKey(before))||JSON.stringify(statKey(fs.lstatSync(file)))!==JSON.stringify(statKey(before)))throw Error('Original listener file changed');
  return{bytes:bytes.subarray(0,count),stat:statKey(before)};
 }finally{fs.closeSync(fd);}
}
function privateDirectory(dir){
 if(!path.isAbsolute(dir)||fs.realpathSync(dir)!==dir)throw Error('Private listener directory is not canonical');
 const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)||process.getuid&&s.uid!==process.getuid())throw Error('Private listener directory unavailable');
}
function birth(pid){const value=native('/bin/ps',['-p',String(pid),'-o','lstart=']);if(!value)throw Error('Original native process birth unavailable');return hash(value);}
function processExists(pid){try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw Error('Original listener liveness uncertain');}}
function definition(kind){if(!['build','commands'].includes(kind))throw Error('Fixed listener kind required');return {label:'ai.aglit.pipeline.'+kind,lock:kind==='build'?'build-runner.lock':'command-runner.lock',mode:kind==='build'?['listen-builds']:[]};}
function selectorState(selector,kind){
 const {label,mode}=definition(kind);
 const original=regular(selector,{privateFile:false}),plist=JSON.parse(native('/usr/bin/plutil',['-convert','json','-o','-','-'],original.bytes));
 if(plist.Label!==label||!Array.isArray(plist.ProgramArguments)||plist.ProgramArguments.length!==2+mode.length||!plist.ProgramArguments.slice(0,2).every(v=>typeof v==='string'&&path.isAbsolute(v))||mode.some((v,i)=>plist.ProgramArguments[i+2]!==v)||Object.keys(plist.EnvironmentVariables??{}).some(k=>['PIPELINE_RUNNER_TOKEN','PIPELINE_BUILD_TOKEN','PIPELINE_INGRESS_TOKEN'].includes(k)))throw Error('Original command listener selector unavailable');
 const print=native('/bin/launchctl',['print','gui/'+process.getuid()+'/'+label]),pid=Number(print.match(/^\s*pid = (\d+)\s*$/m)?.[1]);
 if(!Number.isSafeInteger(pid)||pid<1||!processExists(pid))throw Error('Original command listener is not running');
 const command=native('/bin/ps',['-p',String(pid),'-o','command=']);
 if(!command.includes(plist.ProgramArguments[1])||!command.includes(plist.ProgramArguments[0]))throw Error('Original command listener PID binding changed');
 return{original,plist,pid,birthDigest:birth(pid)};
}
// Read only the bounded native argc/argv prefix. Never emit environment or
// raw arguments, including source text carried by Python/ssh/node -e audits.
function nativeRunnerModes(rows){
 const candidates=rows.filter(m=>m[3].includes('scripts/deploy/pipeline-runner.cjs'));
 if(candidates.length>128)throw Error('Native Pipeline runner inventory exceeded its bound');
 const program=String.raw`
import ctypes,errno,json,os,struct,sys
request=json.load(sys.stdin);result=[]
libc=ctypes.CDLL(None,use_errno=True);libproc=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True)
expected=os.path.realpath(request['node'])
def script(value):return value=='scripts/deploy/pipeline-runner.cjs' or value.endswith('/scripts/deploy/pipeline-runner.cjs')
for pid in request['pids']:
 mib=(ctypes.c_int*3)(1,49,pid);size=ctypes.c_size_t()
 if libc.sysctl(mib,3,None,ctypes.byref(size),None,0):
  if ctypes.get_errno()==errno.ESRCH:continue
  raise RuntimeError('Native Pipeline argv unavailable')
 if not 4<=size.value<=1048576:raise RuntimeError('Native Pipeline argv exceeds bound')
 data=ctypes.create_string_buffer(size.value)
 try:
  if libc.sysctl(mib,3,data,ctypes.byref(size),None,0):
   if ctypes.get_errno()==errno.ESRCH:continue
   raise RuntimeError('Native Pipeline argv changed')
  view=memoryview(data).cast('B');argc=struct.unpack_from('i',view,0)[0];at=4
  if not 1<=argc<=256:raise RuntimeError('Native Pipeline argc exceeds bound')
  def text():
   global at
   begin=at
   while at<size.value and view[at]:at+=1
   if at>=size.value:raise RuntimeError('Incomplete native Pipeline argv')
   value=bytes(view[begin:at]).decode('utf-8');at+=1;return value
  text()
  while at<size.value and not view[at]:at+=1
  argv=[text() for _ in range(argc)]
  executable=ctypes.create_string_buffer(4096)
  if libproc.proc_pidpath(pid,executable,4096)<=0:
   if ctypes.get_errno()==errno.ESRCH:continue
   raise RuntimeError('Native Pipeline executable unavailable')
  exe=os.path.realpath(executable.value.decode('utf-8'));args=argv[1:]
  if not args:continue
  node=exe==expected or os.path.basename(exe).lower() in ('node','nodejs','electron')
  if not node:
   if script(args[0]):raise RuntimeError('Unknown native Pipeline executable')
   continue
  if any(a in ('-e','--eval','-p','--print') or a.startswith(('--eval=','--print=')) or a.startswith(('-e','-p')) and not a.startswith('--') and len(a)>2 for a in args[:1]):continue
  atarg=0;ambiguous=False
  values=('-r','--require','--import','--loader','--experimental-loader','-C','--conditions','--input-type','--max-old-space-size','--stack-size','--title','--icu-data-dir','--openssl-config','--redirect-warnings','--diagnostic-dir','--env-file','--env-file-if-exists')
  while atarg<len(args) and args[atarg].startswith('-'):
   flag=args[atarg]
   if 'scripts/deploy/pipeline-runner.cjs' in flag:raise RuntimeError('Pipeline preload or option scope is not a canonical runner')
   if flag=='--':atarg+=1;break
   if flag in ('-e','--eval','-p','--print') or flag.startswith(('--eval=','--print=')):atarg=len(args);break
   ambiguous=True
   if flag in values:
    if atarg+1<len(args) and script(args[atarg+1]):raise RuntimeError('Pipeline preload or option scope is not a canonical runner')
    atarg+=2
   else:ambiguous=True;atarg+=1
  if atarg>=len(args) or not script(args[atarg]):
   if ambiguous and any(script(a) for a in args[atarg:]):raise RuntimeError('Ambiguous native Pipeline script position')
   continue
  if ambiguous:raise RuntimeError('Native Pipeline runner options are not canonical')
  if exe!=expected:raise RuntimeError('Unknown native Pipeline executable')
  mode=args[atarg+1] if atarg+1<len(args) else 'commands'
  allowed=('execute-build','listen-builds','watch','inspect','inspect-listeners','build','update-listeners')
  result.append({'pid':pid,'mode':mode if mode in allowed else 'commands'})
 finally:ctypes.memset(data,0,len(data))
print(json.dumps(result))
`;
 const result=JSON.parse(native('/usr/bin/python3',['-c',program],JSON.stringify({node:process.execPath,pids:candidates.map(m=>Number(m[1]))})));
 if(!Array.isArray(result)||result.length>candidates.length||result.some(r=>Object.keys(r).sort().join(',')!=='mode,pid'||!candidates.some(m=>Number(m[1])===r.pid)||!['commands','execute-build','listen-builds','watch','inspect','inspect-listeners','build','update-listeners'].includes(r.mode)))throw Error('Closed native Pipeline runner modes required');
 return result;
}
function childless(pid,oldScript,kind){
 const rows=native('/bin/ps',['-axo','pid=,ppid=,command=']).split('\n').map(line=>line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean);
 const runners=nativeRunnerModes(rows),commands=runners.filter(r=>r.mode===(kind==='build'?'listen-builds':'commands'));
 if(kind==='build'&&runners.some(r=>r.mode==='execute-build'))throw Error('Original build listener still owns native work');
 if(rows.some(m=>Number(m[2])===pid)||commands.length!==1||commands[0].pid!==pid||!rows.some(m=>Number(m[1])===pid&&m[3].includes(oldScript)))throw Error('Original command listener still owns native work');
}
// Two fresh idle proofs, boundedly waiting only for legitimate owned work to
// settle. Identity/custody failures never become retryable and no child is stopped.
async function stableListenerIdle(assertIdle,budgetMs=15000){
 if(![15000,45000].includes(budgetMs))throw Error('Unsupported original listener proof budget');
 const deadline=performance.now()+budgetMs;let settled=0;
 while(true){
  if(performance.now()>=deadline)throw Error('Original listener still owns native work');
  try{assertIdle();if(performance.now()>=deadline)throw Error('Original listener idle proof exceeded its budget');if(++settled===2)return;}
  catch(error){if(!/still owns native work/.test(error.message))throw error;settled=0;}
  await new Promise(resolve=>setTimeout(resolve,250));
 }
}
async function inspectUnmutatedListenerHandoff({config,configPath,job,authorize}){
 const startedAt=performance.now();
 if(job.listenerInspectionOnly!==true||job.listenerUpdateOnly===true||!/^[a-f0-9]{40}$/.test(job.sha)||job.id===job.targetJobId||job.action!=='reconcile'||job.reconciliationTargetAction!=='resource-release'||job.resourceId!=='public-worker'||!Array.isArray(job.deviceIds)||job.deviceIds.length||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.targetJobId)||!Number.isSafeInteger(job.expectedUpdatedAt)||job.expectedUpdatedAt<1||!Number.isSafeInteger(job.updatedAt)||job.updatedAt<1)throw Error('Exact read-only listener inspection required');
 await authorize();
 const directory=path.join(config.stateDirectory,'listener-handoffs');privateDirectory(directory);
 const file=path.join(directory,job.targetJobId+'-build.json'),handoff=readHandoff(file),p=handoff.plan;
 if(!['prepared','attempted'].includes(handoff.phase)||p.listenerKind!=='build'||p.jobId!==job.targetJobId||p.configurationPath!==configPath||p.oldPid===process.pid||p.selector!==path.join(os.homedir(),'Library/LaunchAgents/ai.aglit.pipeline.build.plist')||!/^[a-f0-9]{40}$/.test(p.source))throw Error('One prepared or attempted unmutated build handoff required');
 for(const name of ['-commands.json','-commands-original.plist','-commands-next.plist'])if(fs.existsSync(path.join(directory,job.targetJobId+name)))throw Error('Command handoff evidence must remain untouched');
 const originalFile=path.join(directory,job.targetJobId+'-build-original.plist'),nextFile=path.join(directory,job.targetJobId+'-build-next.plist');
 const preparedOnly=handoff.phase==='prepared';
 const kernelBootAt=Number(native('/usr/sbin/sysctl',['-n','kern.boottime']).match(/sec = (\d+)/)?.[1])*1000;
 const rebooted=preparedOnly&&Number.isSafeInteger(kernelBootAt)&&p.preparedAt<kernelBootAt&&!processExists(p.oldPid);
 const noPreparedSelectors=()=>{if(fs.existsSync(originalFile)||fs.existsSync(nextFile))throw Error('Prepared-only handoff has unexpected selector copies');};
 if(preparedOnly)noPreparedSelectors();
 const original=regular(preparedOnly?p.selector:originalFile,{privateFile:!preparedOnly}),next=preparedOnly?null:regular(nextFile),configuration=regular(configPath),credentials=credentialFiles(config);
 const oldSource=path.resolve(path.dirname(p.oldScript),'../..');
 const oldCommit=native('git',['-C',oldSource,'rev-parse','HEAD']);
 if(hash(original.bytes)!==p.selectorSha256||hash(configuration.bytes)!==p.configurationSha256||credentials.length!==p.credentials.length||credentials.some((c,i)=>c.file!==p.credentials[i].file||Object.keys(p.credentials[i].stat).some(k=>!(rebooted&&k==='dev')&&c.stat[k]!==p.credentials[i].stat[k]))||sourceIdentity(config,p.sourceRoot,p.source)!==p.sourceTree||hash(regular(p.newScript,{privateFile:false}).bytes)!==p.newScriptSha256||p.newScript!==path.join(p.sourceRoot,'scripts/deploy/pipeline-runner.cjs')||p.oldScript!==path.join(oldSource,'scripts/deploy/pipeline-runner.cjs'))throw Error('Original listener inspection custody changed');
 sourceIdentity(config,oldSource,oldCommit);assertOriginalDevice(p.sourceRoot,config);
 if(native('git',['-C',config.repo,'merge-base','--is-ancestor',p.source,job.sha])!=='')throw Error('Reviewed inspector source ancestry unavailable');
 const before=selectorState(p.selector,'build'),priorPath=before.plist.EnvironmentVariables?.PATH;
 if(rebooted&&(!Number.isFinite(Date.parse(native('/bin/ps',['-p',String(before.pid),'-o','lstart='])))||Date.parse(native('/bin/ps',['-p',String(before.pid),'-o','lstart=']))<kernelBootAt))throw Error('Original selected restart predates kernel boot');
 if(typeof priorPath!=='string'||!priorPath||priorPath.length>8192||/[\r\n]/.test(priorPath))throw Error('Original listener PATH required');
 const nativePath=[...new Set([...priorPath.split(':'),'/usr/sbin','/sbin'])].join(':');
 const expected={...before.plist,ProgramArguments:[p.nodeExecutable,p.newScript,'listen-builds'],EnvironmentVariables:{...before.plist.EnvironmentVariables,PATH:nativePath,AGLIT_PIPELINE_LISTENER_HANDOFF:file}};
 const expectedNext=Buffer.from(native('/usr/bin/plutil',['-convert','xml1','-o','-','-'],JSON.stringify(expected))+'\n');
 if(next&&!next.bytes.equals(expectedNext))throw Error('Prepared next listener selector differs from its original plan');
 const assertUnmutated=()=>{
  if(preparedOnly)noPreparedSelectors();
  if(fs.existsSync(path.join(directory,'.owner'))||!regular(file).bytes.equals(Buffer.from(JSON.stringify(handoff)+'\n'))||!preparedOnly&&(!regular(originalFile).bytes.equals(original.bytes)||!regular(nextFile).bytes.equals(next.bytes))||!regular(configPath).bytes.equals(configuration.bytes)||credentials.some(c=>!regular(c.file).bytes.equals(c.bytes)))throw Error('Original listener inspection owner or evidence changed');
  const current=selectorState(p.selector,'build');
  if(rebooted&&(processExists(p.oldPid)||Number(native('/usr/sbin/sysctl',['-n','kern.boottime']).match(/sec = (\d+)/)?.[1])*1000!==kernelBootAt))throw Error('Original reboot occurrence changed');
  if(current.pid!==(rebooted?before.pid:p.oldPid)||current.birthDigest!==(rebooted?before.birthDigest:p.oldBirthDigest)||current.plist.ProgramArguments[0]!==p.nodeExecutable||current.plist.ProgramArguments[1]!==p.oldScript||!current.original.bytes.equals(original.bytes)||hash(current.original.bytes)!==p.selectorSha256)throw Error('Original listener selection changed; mutation cannot be excluded');
  const commandSelector=path.join(os.homedir(),'Library/LaunchAgents/ai.aglit.pipeline.commands.plist'),command=selectorState(commandSelector,'commands');
  for(const role of ['-commands.json','-commands-original.plist','-commands-next.plist'])if(fs.existsSync(path.join(directory,job.targetJobId+role)))throw Error('Command handoff started during inspection');
  const rows=native('/bin/ps',['-axo','pid=,ppid=,command=']).split('\n');
  if(rows.some(line=>line.includes(p.newScript)))throw Error('Original successor occurrence remains unresolved');
  childless(command.pid,command.plist.ProgramArguments[1],'commands');childless(current.pid,p.oldScript,'build');
 };
 await stableListenerIdle(assertUnmutated);await authorize();assertUnmutated();
 if(sourceIdentity(config,p.sourceRoot,p.source)!==p.sourceTree||sourceIdentity(config,oldSource,oldCommit)!==native('git',['-C',oldSource,'rev-parse',oldCommit+'^{tree}']))throw Error('Original listener source changed');
 if(performance.now()-startedAt>=75000)throw Error('Original listener inspection exceeded its authenticated clock budget');
 return {kind:rebooted?'aglit-mac-listener-handoff-rebooted-v1':'aglit-listener-handoff-unmutated-v1',...(rebooted?{originalListenerClosed:true,rebootedOriginalPid:before.pid,rebootedOriginalBirthDigest:before.birthDigest,kernelBootAt}:{}),targetJobId:job.targetJobId,targetUpdatedAt:job.expectedUpdatedAt,source:p.source,listenerKind:'build',planDigest:handoff.planDigest,ticketSha256:hash(handoff.ticket),oldPid:p.oldPid,oldBirthDigest:p.oldBirthDigest,selectorSha256:p.selectorSha256,configurationSha256:p.configurationSha256,newScriptSha256:p.newScriptSha256,originalSelectorUnchanged:true,originalListenerLive:!rebooted,noSuccessor:true,ownedWorkIdle:true,checkedAt:job.updatedAt};
}
function credentialFiles(config){
 const files=['commandCredentialPath','buildCredentialPath','ingressCredentialPath'].map(k=>config[k]);
 if(files.some(f=>typeof f!=='string')||new Set(files).size!==3)throw Error('Original listener credentials unavailable');
 return files.map(file=>({file,...regular(file,{maximum:32768})}));
}
function assertOriginalDevice(root,config){
 if(process.platform!=='darwin'||!process.getuid)throw Error('Original native Mac listener required');
 const registry=JSON.parse(fs.readFileSync(path.join(require('./pipeline-package-root.cjs').pipelinePackageRoot(root),'data/managed-device-registry.json'))),d=registry.find(d=>d.deviceId===deviceId);
 const connection=config.devices?.[deviceId];
 const key=regular(path.join(os.homedir(),'Library/Application Support/Aglit AI/app-rsa-key.pem'),{maximum:32768});
 const fingerprint=hash(crypto.createPublicKey(key.bytes).export({type:'spki',format:'der'}));
 if(d?.rolloutHostDns!==host||d.vmName!=='dev-base'||d.platform!=='mac'||d.deviceIdentity?.publicKeyFingerprint!==fingerprint||connection?.transport!=='local'||connection.physicalHost!==host||connection.guestDns!==d.dns)throw Error('Original Agle device/host binding changed');
}
function sourceIdentity(config,source,sha){
 if(source!==path.join(pipelineRoot(config),'release-tooling','runner-'+sha,'source')||fs.realpathSync(source)!==source)throw Error('Immutable listener source layout changed');
 const owner=JSON.parse(regular(path.join(path.dirname(source),'source-owner.json')).bytes);
 if(!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,source,owner)||native('git',['-C',source,'rev-parse','HEAD'])!==sha||native('git',['--no-optional-locks','-C',source,'status','--porcelain','--untracked-files=all']))throw Error('Immutable listener source custody unavailable');
 return native('git',['-C',source,'rev-parse',sha+'^{tree}']);
}

// Only fresh successor creation may consume this binding. Hold the original
// materialized donor and selector controls through the synchronous sharing child.
function materializedToolingDonor(config){
 const handles=[];
 const identity=s=>Object.fromEntries(['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>[k,String(s[k])]));
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const hold=(file,maximum=4*1024*1024,privateFile=false)=>{
  const before=fs.lstatSync(file,{bigint:true});
  if(fs.realpathSync(file)!==file||!before.isFile()||before.isSymbolicLink()||before.uid!==BigInt(process.getuid())||before.nlink!==1n||before.size>BigInt(maximum)||(before.mode&0o022n)||privateFile&&(before.mode&0o077n))throw Error('Original tooling donor control unavailable');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=identity(before);let bytes;try{bytes=fs.readFileSync(fd);}catch(error){fs.closeSync(fd);throw error;}const sha256=hash(bytes);
  // readFileSync(fd) consumes its descriptor offset; compare bytes with positional reads.
  const check=()=>{const value=Buffer.alloc(bytes.length);let at=0;while(at<value.length){const n=fs.readSync(fd,value,at,value.length-at,at);if(!n)throw Error('Original tooling donor short read');at+=n;}if(hash(value)!==sha256||!same(identity(fs.fstatSync(fd,{bigint:true})),stamp)||!same(identity(fs.lstatSync(file,{bigint:true})),stamp)||fs.realpathSync(file)!==file)throw Error('Original tooling donor control changed');};
  handles.push({fd,check,audit:{path:file,sha256,identity:stamp}});check();return{bytes,check};
 };
 const close=()=>{for(const h of handles.splice(0))fs.closeSync(h.fd);};
 const root=path.resolve(__dirname,'../..');
 const available=source=>{
  const r=require('node:child_process').spawnSync('python3',[path.join(__dirname,'pipeline-fresh-tooling-inputs.py'),'--inspect-donor',source],{encoding:'utf8',timeout:5000,maxBuffer:16384,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});
  if(r.error||r.status!==0)return false;
  try{const v=JSON.parse(r.stdout);return Object.keys(v).sort().join(',')==='availableFiles,expectedFiles,kind,source'&&v.kind==='aglit-tooling-donor-availability-v1'&&v.source===source&&v.expectedFiles===7&&v.availableFiles===7;}catch{return false;}
 };
 let selected,selectorBindings=[];
 try{
  const configurationPath=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
  if(!configurationPath||!path.isAbsolute(configurationPath))throw Error('Original donor configuration required');
  const configured=hold(configurationPath,128000,true);
  if(JSON.stringify(JSON.parse(configured.bytes))!==JSON.stringify(config))throw Error('Original donor configuration differs');
  // A materialized installed module is the original normal producer donor.
  const relative=path.relative(path.join(pipelineRoot(config),'release-tooling'),root);
  if(/^runner-[a-f0-9]{40}\/source$/.test(relative)&&available(root))selected=root;
  else{
   for(const kind of ['build','commands']){
    const file=path.join(os.homedir(),'Library/LaunchAgents',definition(kind).label+'.plist'),state=selectorState(file,kind),f=hold(file,128000,false),source=path.resolve(path.dirname(state.plist.ProgramArguments[1]),'../..');
    if(!f.bytes.equals(state.original.bytes)||state.plist.ProgramArguments[1]!==path.join(source,'scripts/deploy/pipeline-runner.cjs')||state.plist.EnvironmentVariables?.AGLIT_PIPELINE_RUNNER_CONFIG!==configurationPath||fs.realpathSync(state.plist.ProgramArguments[0])!==fs.realpathSync(process.execPath))throw Error('Original materialized donor selector differs');
    selectorBindings.push({kind,file,source,pid:state.pid,birthDigest:state.birthDigest,selectorSha256:hash(state.original.bytes)});
   }
   if(selectorBindings[0].source!==selectorBindings[1].source)throw Error('Original materialized donor selectors disagree');
   selected=selectorBindings[0].source;
   if(!available(selected))throw Error('Original selected tooling donor inputs unavailable');
  }
  const sha=native('git',['--no-optional-locks','-C',selected,'rev-parse','HEAD']),tree=sourceIdentity(config,selected,sha);
  const directory=fs.openSync(selected,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW),rootIdentity=identity(fs.fstatSync(directory,{bigint:true}));handles.push({fd:directory,check:()=>{if(!same(identity(fs.fstatSync(directory,{bigint:true})),rootIdentity)||!same(identity(fs.lstatSync(selected,{bigint:true})),rootIdentity)||fs.realpathSync(selected)!==selected)throw Error('Original materialized donor root changed');},audit:{path:selected,directory:true,identity:rootIdentity}});
  for(const file of [path.join(path.dirname(selected),'source-owner.json'),path.join(selected,'.git/HEAD'),path.join(selected,'.git/index')])hold(file,4*1024*1024,file.endsWith('source-owner.json'));
  const assert=()=>{
   for(const h of handles)h.check();
   if(sourceIdentity(config,selected,sha)!==tree)throw Error('Original materialized donor source changed');
   for(const b of selectorBindings){const now=selectorState(b.file,b.kind);if(now.pid!==b.pid||now.birthDigest!==b.birthDigest||hash(now.original.bytes)!==b.selectorSha256)throw Error('Original materialized donor occurrence changed');}
  };
  assert();return{source:selected,assert,close,audit:{version:1,source:selected,sha,tree,controls:handles.map(h=>h.audit),selectors:selectorBindings}};
 }catch(error){close();throw error;}
}

async function prepareListenerSource({config,source,jobId,run}){
 if(!/^[a-f0-9]{40}$/.test(source)||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(jobId))throw Error('Original listener source/job required');
 const sourceRoot=path.join(pipelineRoot(config),'release-tooling','runner-'+source,'source');
 const fresh=!fs.existsSync(sourceRoot);
 // An installed successor owns its Git refs as well as its working tree. Read
 // ancestry from the durable integration checkout instead of fetching into it.
 native('git',['-C',config.repo,'merge-base','--is-ancestor',source,'refs/remotes/origin/master']);
 // Reusing a prepared successor is recovery-only. Materializing a new source
 // still writes hundreds of MB and must honor the same machine disk floor.
 const toolingProfile=require('./pipeline-build-lane.cjs').toolingSourceProfile(config,source);
 const donor=fresh&&!toolingProfile&&process.platform==='darwin'?materializedToolingDonor(config):undefined;
 try{
 if(fresh){require('./pipeline-disk-budget.cjs').assertBuildCapacity(config);await checkout(config,sourceRoot,source,run,toolingProfile?{toolingProfile}:{});}
 sourceIdentity(config,sourceRoot,source);
 // Only this fresh preparation may create lifecycle custody. Historical
 // snapshots without a receipt remain protected rather than being adopted.
 const closeTooling=fresh?require('./pipeline-tooling-retention.cjs').registerTooling(config,sourceRoot,jobId,toolingProfile?{toolingProfile}:donor?{donor}:{}):()=>{};
 // Prepare the device-owned engine inside the existing guarded listener job.
 // The live service only loads this hash-checked bundle after handoff verifies.
 const serviceDirectory=path.join(config.stateDirectory,'device-service');
 if(fs.existsSync(path.join(serviceDirectory,'installation.json')))await require(path.join(sourceRoot,'scripts/deploy/pipeline-device-build.cjs')).buildDeviceEngine({root:sourceRoot,config,source,directory:serviceDirectory});
 return{sourceRoot,closeTooling};
 }finally{donor?.close();}
}
function readHandoff(file){const data=JSON.parse(regular(file).bytes);validate(data);if(hash(JSON.stringify(data.plan))!==data.planDigest)throw Error('Original listener plan digest changed');return data;}
function writeHandoff(file,value,exclusive=false){validate(value);if(exclusive){fs.writeFileSync(file,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});return;}const old=readHandoff(file);if(old.planDigest!==value.planDigest||old.ticket!==value.ticket)throw Error('Original listener plan owner changed');const temp=file+'.'+crypto.randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
function verifyDeviceServiceProfile({root,config,configPath}){
 if(JSON.stringify(JSON.parse(regular(configPath).bytes))!==JSON.stringify(config)||process.env.AGLIT_PIPELINE_RUNNER_CONFIG!==configPath)throw Error('Original device service profile unavailable');
 privateDirectory(config.stateDirectory);assertOriginalDevice(root,config);credentialFiles(config);
 const source=native('git',['-C',root,'rev-parse','HEAD']);sourceIdentity(config,root,source);
 const dependencyRequire=createRequire(path.join(config.runnerDependencyRoot||config.repo,'package.json'));
 if(dependencyRequire('ws/package.json').version!=='8.21.0')throw Error('Original pinned service transport unavailable');
 return source;
}
function verifyUpdaterInstallation({root,config,configPath}){
 if(JSON.stringify(JSON.parse(regular(configPath).bytes))!==JSON.stringify(config)||process.env.AGLIT_PIPELINE_RUNNER_CONFIG!==configPath)throw Error('Original updater profile unavailable');
 privateDirectory(config.stateDirectory);assertOriginalDevice(root,config);credentialFiles(config);
 const source=native('git',['-C',root,'rev-parse','HEAD']);sourceIdentity(config,root,source);
 const dependencyRequire=createRequire(path.join(config.runnerDependencyRoot||config.repo,'package.json'));
 if(dependencyRequire('ws/package.json').version!=='8.21.0')throw Error('Original pinned listener dependencies unavailable');
 return source;
}
function verifyUpdaterProfile({root,config,configPath}){
 const source=verifyUpdaterInstallation({root,config,configPath});
 for(const kind of ['build','commands']){
  const d=definition(kind),selector=path.join(os.homedir(),'Library/LaunchAgents',d.label+'.plist'),old=selectorState(selector,kind);
  if(old.pid===process.pid||old.plist.EnvironmentVariables?.AGLIT_PIPELINE_RUNNER_CONFIG!==configPath||fs.realpathSync(old.plist.ProgramArguments[0])!==fs.realpathSync(process.execPath)||regular(path.join(config.stateDirectory,d.lock),{privateFile:false,maximum:32}).bytes.toString().trim()!==String(old.pid))throw Error('Original listener owner changed');
  childless(old.pid,old.plist.ProgramArguments[1],kind);
 }
 return source;
}
function verifyContinuation({authorization,source,sourceOnlyInstallation=false},config){
 const c=authorization.listenerContinuation;if(!c)return;
 if(Object.keys(c).sort().join(',')!=='continuedAt,parentBuildBirthDigest,parentBuildPid,parentBuildPlanDigest,parentJobId,parentSource,parentUpdatedAt'||!/^[a-f0-9-]{36}$/.test(c.parentJobId)||!/^[a-f0-9]{40}$/.test(c.parentSource)||source===c.parentSource)throw Error('Closed original listener continuation required');
 const directory=path.join(config.stateDirectory,'listener-handoffs'),file=path.join(directory,c.parentJobId+'-build.json');
 privateDirectory(directory);
 const h=readHandoff(file),p=h.plan;
 if(!['attempted','verified'].includes(h.phase)||h.phase==='attempted'&&!sourceOnlyInstallation&&authorization.continuationParentVerified!==true||p.listenerKind!=='build'||p.jobId!==c.parentJobId||p.source!==c.parentSource||h.planDigest!==c.parentBuildPlanDigest||p.configurationPath!==authorization.configurationPath||p.configurationSha256!==hash(regular(p.configurationPath).bytes)||p.credentials.some(({file,stat})=>JSON.stringify(regular(file).stat)!==JSON.stringify(stat))||fs.existsSync(path.join(directory,c.parentJobId+'-commands.json'))||fs.existsSync(path.join(directory,c.parentJobId+'.json')))throw Error('Preserved partial listener custody changed');
 const original=regular(path.join(directory,c.parentJobId+'-build-original.plist'));
 if(hash(original.bytes)!==p.selectorSha256)throw Error('Preserved original selector changed');
 const prior=JSON.parse(native('/usr/bin/plutil',['-convert','json','-o','-','-'],original.bytes)),priorPath=prior.EnvironmentVariables?.PATH;
 if(prior.Label!==definition('build').label||typeof priorPath!=='string'||!priorPath||priorPath.length>8192||/[\r\n]/.test(priorPath)||prior.ProgramArguments?.[0]!==p.nodeExecutable||prior.ProgramArguments?.[1]!==p.oldScript)throw Error('Original partial selector profile changed');
 const expected={...prior,ProgramArguments:[p.nodeExecutable,p.newScript,'listen-builds'],EnvironmentVariables:{...prior.EnvironmentVariables,PATH:[...new Set([...priorPath.split(':'),'/usr/sbin','/sbin'])].join(':'),AGLIT_PIPELINE_LISTENER_HANDOFF:file}};
 const expectedBytes=Buffer.from(native('/usr/bin/plutil',['-convert','xml1','-o','-','-'],JSON.stringify(expected))+'\n');
 const build=selectorState(p.selector,'build');
 if(!build.original.bytes.equals(expectedBytes))throw Error('Exact partial successor selector changed');
 if(build.pid!==c.parentBuildPid||build.birthDigest!==c.parentBuildBirthDigest||build.plist.ProgramArguments[1]!==p.newScript||build.plist.EnvironmentVariables?.AGLIT_PIPELINE_LISTENER_HANDOFF!==file||build.plist.EnvironmentVariables?.AGLIT_PIPELINE_RUNNER_CONFIG!==p.configurationPath||sourceIdentity(config,p.sourceRoot,p.source)!==p.sourceTree||hash(regular(p.newScript,{privateFile:false}).bytes)!==p.newScriptSha256)throw Error('Original partial build successor changed');
 native('git',['-C',__dirname,'merge-base','--is-ancestor',c.parentSource,source]);
}
async function waitForIdleListeners(config){
 const deadline=Date.now()+15000;let stable=0;
 do{
  try{for(const kind of ['build','commands']){const selector=path.join(os.homedir(),'Library/LaunchAgents',definition(kind).label+'.plist'),old=selectorState(selector,kind);childless(old.pid,old.plist.ProgramArguments[1],kind);}if(++stable===3)return;}
  catch(error){stable=0;if(!String(error.message).includes('still owns native work'))throw error;}
  await new Promise(resolve=>setTimeout(resolve,500));
 }while(Date.now()<deadline);
 throw Error('Both original listeners must be stably idle before a new handoff');
}
async function updateListener(input){
 if(input.authorization.listenerUpdate?.version!==2)throw Error('Versioned original listener workflow required');
 const config=JSON.parse(regular(input.authorization.configurationPath).bytes);
 await waitForIdleListeners(config);verifyContinuation(input,config);
 const buildReceipt=await updateOneListener({...input,kind:'build'});
 await waitForIdleListeners(config);
 const authorization=await authorizePipelineListenerPreparation();
 const commandReceipt=await updateOneListener({...input,authorization,kind:'commands'});
 return {...commandReceipt,buildOldPid:buildReceipt.oldPid,buildNewPid:buildReceipt.newPid};
}
async function updateOneListener({root,output,jobId,source,authorization,kind}){
 const {label,lock:lockName,mode}=definition(kind),readyState=kind==='build'?'build-ready':'verified';
 if(authorization.authorized!==false||authorization.listenerUpdateOnly!==true||authorization.listenerPreparationAuthorized!==true||authorization.sourceSha!==source||authorization.listenerUpdate?.source!==source||authorization.listenerUpdate?.state!==(kind==='build'?'waiting-idle':'build-ready')||authorization.listenerUpdate.deviceId!==deviceId||authorization.listenerUpdate.physicalHost!==host)throw Error('Explicit original listener workflow required');
 const configurationPath=authorization.configurationPath,configuration=regular(configurationPath),config=JSON.parse(configuration.bytes);
 if(process.env.AGLIT_PIPELINE_RUNNER_CONFIG!==configurationPath||output!==require('./pipeline-build-workspace.cjs').buildWorkspace(config,jobId).outputs||native('git',['-C',root,'rev-parse','HEAD'])!==source)throw Error('Original listener configuration/source changed');
 privateDirectory(config.stateDirectory);assertOriginalDevice(root,config);
 const credentials=credentialFiles(config),selector=path.join(os.homedir(),'Library/LaunchAgents',label+'.plist'),old=selectorState(selector,kind);
 if(old.plist.EnvironmentVariables?.AGLIT_PIPELINE_RUNNER_CONFIG!==configurationPath||old.pid===process.pid||fs.realpathSync(old.plist.ProgramArguments[0])!==fs.realpathSync(process.execPath))throw Error('Original listener configuration selector changed');
 if(regular(path.join(config.stateDirectory,lockName),{privateFile:false,maximum:32}).bytes.toString().trim()!==String(old.pid))throw Error('Original command listener lock owner changed');
 childless(old.pid,old.plist.ProgramArguments[1],kind);
 const dependencyRequire=createRequire(path.join(config.runnerDependencyRoot||config.repo,'package.json'));
 if(dependencyRequire('ws/package.json').version!=='8.21.0')throw Error('Original pinned listener dependencies unavailable');
 const directory=path.join(config.stateDirectory,'listener-handoffs');fs.mkdirSync(directory,{recursive:true,mode:0o700});privateDirectory(directory);
 const lock=path.join(directory,'.owner');fs.mkdirSync(lock,{mode:0o700});
 let stopping=false,ownedChild;
 const stop=()=>{stopping=true;ownedChild?.kill('SIGTERM');};process.on('SIGINT',stop);process.on('SIGTERM',stop);
 try{
  if(kind==='build'&&authorization.listenerContinuation){
   verifyContinuation({authorization,source},config);
   const c=authorization.listenerContinuation;if(old.pid!==c.parentBuildPid||old.birthDigest!==c.parentBuildBirthDigest)throw Error('Original continuation owner changed before native lock');
  }
  const file=path.join(directory,jobId+'-'+kind+'.json');if(fs.existsSync(file))throw Error('Original native handoff already exists; inspect it without replay');
  const run=(exe,args,options={})=>new Promise((resolve,reject)=>{if(stopping)return reject(Error('Original listener preparation stopped'));const child=ownedChild=spawn(exe,args,{cwd:options.cwd||config.repo,env:{...process.env,...options.env},stdio:['ignore','ignore','ignore']});let timedOut=false;const timer=setTimeout(()=>{timedOut=true;child.kill('SIGTERM');},120000);child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',code=>{clearTimeout(timer);if(ownedChild===child)ownedChild=undefined;code===0&&!timedOut&&!stopping?resolve():reject(Error('Immutable listener source preparation failed'));});});
  const {sourceRoot,closeTooling}=await prepareListenerSource({config,source,jobId,run});
  const sourceTree=sourceIdentity(config,sourceRoot,source),newScript=path.join(sourceRoot,'scripts/deploy/pipeline-runner.cjs');
  const plan={version:1,kind:'aglit-private-listener-handoff-v1',listenerKind:kind,jobId,source,deviceId,physicalHost:host,configurationPath,configurationSha256:hash(configuration.bytes),credentials:credentials.map(({file,stat})=>({file,stat})),selector,selectorSha256:hash(old.original.bytes),oldPid:old.pid,oldBirthDigest:old.birthDigest,nodeExecutable:old.plist.ProgramArguments[0],oldScript:old.plist.ProgramArguments[1],sourceRoot,sourceTree,newScript,newScriptSha256:hash(regular(newScript,{privateFile:false}).bytes),preparedAt:Date.now()};
  const planDigest=hash(JSON.stringify(plan));
  const prepared=await pipelineListenerOperation({action:'listener-prepare',listenerKind:kind,planDigest,oldPid:old.pid});
  const handoff={plan,planDigest,ticket:prepared.ticket,phase:'prepared'};writeHandoff(file,handoff,true);
  const assertUnchanged=(requireIdle=true)=>{
   if(stopping)throw Error('Original listener handoff stopped');
   assertOriginalDevice(root,config);
   if(!regular(configurationPath).bytes.equals(configuration.bytes)||credentials.some(c=>!regular(c.file).bytes.equals(c.bytes))||!regular(selector,{privateFile:false}).bytes.equals(old.original.bytes))throw Error('Original listener custody changed before handoff');
   const current=selectorState(selector,kind);if(current.pid!==old.pid||current.birthDigest!==old.birthDigest)throw Error('Original native listener owner changed');if(requireIdle)childless(current.pid,plan.oldScript,kind);
   if(regular(path.join(config.stateDirectory,lockName),{privateFile:false,maximum:32}).bytes.toString().trim()!==String(old.pid))throw Error('Original command listener lock owner changed');
   if(sourceIdentity(config,sourceRoot,source)!==sourceTree||hash(regular(newScript,{privateFile:false}).bytes)!==plan.newScriptSha256)throw Error('Prepared listener source changed');
  };
  const priorPath=old.plist.EnvironmentVariables?.PATH;
  if(typeof priorPath!=='string'||!priorPath||priorPath.length>8192||/[\r\n]/.test(priorPath))throw Error('Original native listener PATH required');
  // Preserve existing tool selection; add the native macOS administration tools.
  const nativePath=[...new Set([...priorPath.split(':'),'/usr/sbin','/sbin'])].join(':');
  await authorizePipelineListenerPreparation();await stableListenerIdle(assertUnchanged);
  await pipelineListenerOperation({action:'listener-attempt',listenerKind:kind,planDigest,ticket:handoff.ticket});
  writeHandoff(file,{...handoff,phase:'attempted'});assertUnchanged(false);
  const next={...old.plist,ProgramArguments:[plan.nodeExecutable,newScript,...mode],EnvironmentVariables:{...old.plist.EnvironmentVariables,PATH:nativePath,AGLIT_PIPELINE_LISTENER_HANDOFF:file}};
  const bytes=Buffer.from(native('/usr/bin/plutil',['-convert','xml1','-o','-','-'],JSON.stringify(next))+'\n');
  fs.writeFileSync(path.join(directory,jobId+'-'+kind+'-original.plist'),old.original.bytes,{flag:'wx',mode:0o600});
  const temporary=path.join(directory,jobId+'-'+kind+'-next.plist');fs.writeFileSync(temporary,bytes,{flag:'wx',mode:0o600});
  await stableListenerIdle(()=>{assertUnchanged();childless(old.pid,plan.oldScript,kind);});fs.renameSync(temporary,selector);
  native('/bin/launchctl',['bootout','gui/'+process.getuid()+'/'+label]);
  const stopDeadline=Date.now()+5000;while(processExists(old.pid)&&Date.now()<stopDeadline)await new Promise(resolve=>setTimeout(resolve,100));
  if(stopping||processExists(old.pid)||fs.existsSync(path.join(config.stateDirectory,lockName))||!regular(configurationPath).bytes.equals(configuration.bytes)||credentials.some(c=>!regular(c.file).bytes.equals(c.bytes)))throw Error('Original listener stop unconfirmed; handoff not replayed');
  native('/bin/launchctl',['bootstrap','gui/'+process.getuid(),selector]);
  let result;const deadline=Date.now()+15000;
  do{result=await pipelineListenerOperation({action:'listener-status',listenerKind:kind,planDigest,ticket:handoff.ticket});if(result.listenerUpdate?.state===readyState)break;await new Promise(resolve=>setTimeout(resolve,1000));}while(Date.now()<deadline);
  const current=selectorState(selector,kind);
  if(result?.listenerUpdate?.state!==readyState||current.pid!==(kind==='build'?result.listenerUpdate.buildNewPid:result.listenerUpdate.newPid)||current.birthDigest!==(kind==='build'?result.listenerUpdate.buildBirthDigest:result.listenerUpdate.newBirthDigest)||current.plist.ProgramArguments[1]!==newScript||!regular(selector,{privateFile:false}).bytes.equals(bytes)||!regular(configurationPath).bytes.equals(configuration.bytes)||credentials.some(c=>!regular(c.file).bytes.equals(c.bytes)))throw Error('Original successor outcome unconfirmed; inspect existing handoff');
  writeHandoff(file,{...handoff,phase:'verified'});
  try{closeTooling();}catch{console.error('Verified listener tooling pin retained; lifecycle finalization deferred');}
  return{jobId,source,deviceId,physicalHost:host,oldPid:old.pid,newPid:current.pid,planDigest,verifiedAt:Date.now()};
 }finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);fs.rmdirSync(lock);}
}
async function acknowledgeListenerStartup({config,configPath,api,kind}){
 const file=process.env.AGLIT_PIPELINE_LISTENER_HANDOFF;if(!file)return;
 if(file!==path.join(config.stateDirectory,'listener-handoffs',path.basename(file))||!/^[-a-f0-9]{36}-(?:build|commands)\.json$/.test(path.basename(file)))throw Error('Original private handoff path required');
 const handoff=readHandoff(file),p=handoff.plan;definition(kind);if(p.listenerKind!==kind)throw Error('Original listener family differs');
 if(p.configurationPath!==configPath||p.newScript!==__dirname+'/pipeline-runner.cjs'||process.argv[1]!==p.newScript||process.pid===p.oldPid||sourceIdentity(config,p.sourceRoot,p.source)!==p.sourceTree||hash(regular(p.newScript,{privateFile:false}).bytes)!==p.newScriptSha256)throw Error('Loaded listener source differs from original plan');
 assertOriginalDevice(p.sourceRoot,config);
 if(handoff.phase==='verified')return;
 if(handoff.phase!=='attempted'||hash(regular(configPath).bytes)!==p.configurationSha256||p.credentials.some(c=>JSON.stringify(regular(c.file).stat)!==JSON.stringify(c.stat)))throw Error('Original listener profile changed before successor receipt');
 const selector=selectorState(p.selector,kind);if(selector.pid!==process.pid||selector.plist.ProgramArguments[1]!==p.newScript||selector.plist.EnvironmentVariables?.AGLIT_PIPELINE_LISTENER_HANDOFF!==file)throw Error('Loaded listener is not the selected original native owner');
 const birthDigest=birth(process.pid);
 const result=await api({action:'listener-ready',listenerKind:kind,jobId:p.jobId,ticket:handoff.ticket,planDigest:handoff.planDigest,source:p.source,pid:process.pid,birthDigest});
 if(result.listenerUpdate?.state!==(kind==='build'?'build-ready':'verified')||(kind==='build'?result.listenerUpdate.buildNewPid:result.listenerUpdate.newPid)!==process.pid||(kind==='build'?result.listenerUpdate.buildBirthDigest:result.listenerUpdate.newBirthDigest)!==birthDigest||!Number.isSafeInteger(result.listenerUpdate.updatedAt)||result.listenerUpdate.updatedAt<1||birth(process.pid)!==birthDigest)throw Error('Original successor receipt unconfirmed');
 acknowledgedListenerOccurrence={file,planDigest:handoff.planDigest,pid:process.pid,birthDigest,serverUpdatedAt:result.listenerUpdate.updatedAt,receivedAt:process.hrtime.bigint()};
}
function listenerHandoffProcessReady({file,planDigest,birthDigest}){
 const occurrence=acknowledgedListenerOccurrence;
 return !!occurrence&&occurrence.file===file&&occurrence.planDigest===planDigest&&occurrence.pid===process.pid&&occurrence.birthDigest===birthDigest;
}
function listenerHandoffCheckedAt(identity){
 if(!listenerHandoffProcessReady(identity))return null;
 const occurrence=acknowledgedListenerOccurrence,elapsed=process.hrtime.bigint()-occurrence.receivedAt;
 if(elapsed<0n)return null;
 // The authenticated server receipt predates its arrival here. Advancing that
 // lower bound monotonically avoids advertising a future local wall clock.
 const checkedAt=occurrence.serverUpdatedAt+Number(elapsed/1000000n);
 return Number.isSafeInteger(checkedAt)&&checkedAt>0?checkedAt:null;
}
function listenerHandoffPairReady({config,configPath,kind}){
 const file=process.env.AGLIT_PIPELINE_LISTENER_HANDOFF;if(!file)return true;
 const directory=path.join(config.stateDirectory,'listener-handoffs');privateDirectory(directory);definition(kind);
 if(file!==path.join(directory,path.basename(file))||!/^[-a-f0-9]{36}-(?:build|commands)\.json$/.test(path.basename(file)))throw Error('Original private handoff path required');
 const current=readHandoff(file),p=current.plan;
 // A completed handoff survives reboot, but its process-local acknowledgement
 // does not. Filesystem device numbers may change across boots. Admit that one
 // stat difference only for an authenticated, unqualified restarted listener;
 // nativeDesktopQualification still requires a fresh actual acknowledgement.
 const unqualifiedRestart=current.phase==='verified'&&acknowledgedListenerOccurrence===undefined;
 const credentialsChanged=p.credentials.some(c=>{
  const actual=regular(c.file).stat;
  return Object.keys(c.stat).some(key=>!(unqualifiedRestart&&key==='dev')&&actual[key]!==c.stat[key]);
 });
 if(p.listenerKind!==kind||file!==path.join(directory,p.jobId+'-'+kind+'.json')||p.configurationPath!==configPath||p.newScript!==__dirname+'/pipeline-runner.cjs'||process.argv[1]!==p.newScript||p.sourceRoot!==path.resolve(__dirname,'../..')||hash(regular(configPath).bytes)!==p.configurationSha256||hash(regular(p.newScript,{privateFile:false}).bytes)!==p.newScriptSha256||credentialsChanged)throw Error('Original successor bootstrap custody changed');
 // Filesystem-only polling leaves both listeners childless while the updater
 // obtains its original stable-idle proof. Never query Git, claim or retain here.
 const identity=['version','kind','jobId','source','deviceId','physicalHost','configurationPath','configurationSha256','nodeExecutable','sourceRoot','sourceTree','newScript','newScriptSha256'];
 let ready=current.phase==='verified';
 for(const listenerKind of ['build','commands']){
  const sibling=path.join(directory,p.jobId+'-'+listenerKind+'.json');
  try{fs.lstatSync(sibling);}catch(error){if(error.code==='ENOENT'){ready=false;continue;}throw error;}
  const handoff=readHandoff(sibling),other=handoff.plan;
  if(other.listenerKind!==listenerKind||identity.some(key=>other[key]!==p[key])||JSON.stringify(other.credentials)!==JSON.stringify(p.credentials))throw Error('Original listener handoff pair identity changed');
  if(handoff.phase!=='verified')ready=false;
 }
 return ready;
}
function classifyListenerFailure(message){
 if(/still owns native work|not running|PID binding|owner changed/.test(message))return 'listener_owner_busy';
 if(/source preparation|source custody|source layout|Prepared listener source|pinned listener dependencies/.test(message))return 'listener_source_unavailable';
 if(/configuration|credential|device\/host|file custody|profile changed|canonical|selector unavailable/.test(message))return 'listener_profile_changed';
 return 'listener_handoff_uncertain';
}
module.exports={verifyUpdaterInstallation,verifyDeviceServiceProfile,inspectUnmutatedListenerHandoff,stableListenerIdle,verifyContinuation,updateListener,acknowledgeListenerStartup,listenerHandoffPairReady,listenerHandoffProcessReady,listenerHandoffCheckedAt,classifyListenerFailure,verifyUpdaterProfile,prepareListenerSource};
