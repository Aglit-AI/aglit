'use strict';
// Original NEW controller-source admission only. Holds the existing runner
// SQLite lease until the canonical pruner has either finished or deferred.
// This program never unlocks Git or removes a source directory.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const refs=require('./package-output-references.cjs');
const policy=require('./package-output-reader-policy.cjs');
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,SHA=/^[a-f0-9]{64}$/,COMMIT=/^[a-f0-9]{40}$/;
const need=(v,m)=>{if(!v)throw Error(m);},hash=b=>createHash('sha256').update(b).digest('hex'),equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const native=path.join(__dirname,'package-output-native-custody.py');
const stamp=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k]));
function read(file,maximum=4*1024**2){
 need(path.isAbsolute(file)&&path.normalize(file)===file&&fs.realpathSync(file)===file,'Canonical source control required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd,{bigint:true});need(s.isFile()&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&!(s.mode&0o022n)&&s.size>0n&&s.size<=BigInt(maximum),'Owned bounded source control required');const bytes=fs.readFileSync(fd);need(equal(stamp(s),stamp(fs.fstatSync(fd,{bigint:true})))&&equal(stamp(s),stamp(fs.lstatSync(file,{bigint:true})))&&BigInt(bytes.length)===s.size,'Source control changed');return {path:file,bytes,sha256:hash(bytes),native:stamp(s)};}finally{fs.closeSync(fd);}
}
function json(file,canonical=true){const r=read(file),value=JSON.parse(r.bytes);need(!canonical||Buffer.from(JSON.stringify(value)+'\n').equals(r.bytes),'Original canonical source JSON required');return {...r,value};}
const gitEnv=()=>({...process.env,GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1'});
function git(root,...argv){return execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','diff.autoRefreshIndex=false','-C',root,...argv],{env:gitEnv(),timeout:10000,maxBuffer:16*1024**2,stdio:['ignore','pipe','pipe']});}
function textGit(root,...argv){return git(root,...argv).toString().trim();}
function absent(file){try{fs.lstatSync(file);return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}}
function privateDirectory(file){const s=fs.lstatSync(file);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(file)===file&&s.uid===process.getuid()&&!(s.mode&0o077),'Original private controller directory required');}
const nativeProbe=String.raw`import sys,json,runpy,os,subprocess
r=json.load(sys.stdin);n=runpy.run_path(sys.argv[1],run_name='readonly_controller_collection')
def observe(row):
 p=row['path'];fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|(os.O_DIRECTORY if row['directory']else 0))
 try:
  s=os.fstat(fd);v={'volume':n['volume'](fd),'identity':[str(x)for x in n['stamp'](s)],'birth':n['birth'](fd),'metadata':n['metadata'](fd)}
  assert s.st_dev==os.lstat(p).st_dev and s.st_ino==os.lstat(p).st_ino
  assert v=={'volume':n['volume'](fd),'identity':[str(x)for x in n['stamp'](os.fstat(fd))],'birth':n['birth'](fd),'metadata':n['metadata'](fd)}
  if row['directory']:v['identity']=[str(x)for x in n['invariant'](s)]
  return v
 finally:os.close(fd)
def child_absent():
 p=subprocess.run(['/bin/ps','-axo','pid='],capture_output=True,timeout=5);assert p.returncode==0 and not p.stderr and 0<len(p.stdout)<4*1024**2
 rows=p.stdout.splitlines();assert rows and all(x.strip().isdigit()for x in rows)
 ids=[int(x)for x in rows];assert len(ids)==len(set(ids))and r['child']['pid']not in ids
child_absent()
parent_argv,parent=n['original_argv'](r['launcher']['pid']);assert parent==r['launcher'] and parent_argv==r['argv']
child_absent()
print(json.dumps({'parent':parent,'argvSha256':__import__('hashlib').sha256(json.dumps(parent_argv,separators=(',',':')).encode()).hexdigest(),'controls':[observe(p)for p in r['files']]}))`;
function originalNative(admission,paths){
 const r=spawnSync('/usr/bin/python3',['-c',nativeProbe,native],{input:JSON.stringify({launcher:admission.launcher,child:admission.child,argv:admission.launcherContract.argv,files:paths}),encoding:'utf8',timeout:10000,maxBuffer:4*1024**2,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original native child/parent/source binding unavailable');return JSON.parse(r.stdout);
}
function originalSource(a,closing){
 need(textGit(a.sourceRoot,'rev-parse','HEAD')===a.sourceCommit&&textGit(a.sourceRoot,'rev-parse','--absolute-git-dir')===a.registration&&textGit(a.sourceRoot,'rev-parse','--path-format=absolute','--git-common-dir')===a.common&&a.common===path.join(a.repository,'.git')&&path.dirname(a.registration)===path.join(a.common,'worktrees'),'Original source/Git registration changed');
 need(!textGit(a.sourceRoot,'status','--porcelain=v1','--untracked-files=normal'),'Original controller source changed');
 for(const [name,relative]of [['contract','scripts/deploy/package-cd-controller-source-retention.cjs'],['controller','packages/pipeline-app/scripts/package-cd-controller.cjs'],['entry','packages/pipeline-app/scripts/package-cd.cjs'],['nativeObserver','scripts/deploy/package-output-native-custody.py']]){
  const control=a.controls[name];need(control?.path===path.join(a.sourceRoot,relative)&&hash(git(a.repository,'show',a.sourceCommit+':'+relative))===control.sha256,'Original committed controller contract differs');const observed=read(control.path);need(observed.sha256===control.sha256,'Original source contract bytes changed');
 }
 // The exact first v1 producer has the same authenticated admission/closing
 // protocol. The first over-required unrelated child files; the second
 // accepts its actual six coordination files. Both explicit CLOSED contracts
 // remain usable after this optional dependency-pass flag is introduced.
 // Its original committed bytes and explicit closing are still mandatory;
 // unknown contracts and historical locks without admissions stay protected.
 const firstV1Producer='1532c44e756b773f3d4cce2aa2f033f2cb36af468d6e7d3e455875a33dee3a9c';
 const currentProducer=a.controls.contract.sha256===read(path.join(__dirname,'package-cd-controller-source-retention.cjs')).sha256;
 const firstV1Closed=[firstV1Producer,'0c5112af155671c2889d5d180c38f4c18c3d3e0cd2524b0a4b3499ca9b730734'].includes(a.controls.contract.sha256)&&closing&&equal(Object.keys(closing).sort(),['kind','version','id','generationId','admissionSha256','state','child','returned','exitCode','packageOwnersEmpty','nativeClosureVerified','observedAt'].sort())&&closing.kind==='aglit-controller-source-closing-v1'&&closing.version===1&&closing.id===a.id&&closing.generationId===a.generationId&&closing.admissionSha256===hash(Buffer.from(JSON.stringify(a)+'\n'))&&closing.state==='closing'&&closing.returned===true&&Number.isInteger(closing.exitCode)&&closing.exitCode>=0&&closing.exitCode<=255&&closing.packageOwnersEmpty===true&&closing.nativeClosureVerified===false&&equal(closing.child,a.child);
 need((currentProducer||firstV1Closed)&&a.controls.nativeObserver.sha256===read(native).sha256,'Unknown original source producer contract');
}

// Active successor eligibility exists ONLY while its authenticated main is
// awaiting the original cleanup child before any package/runner admission.
function waitingSuccessor({selected,active,original,pool,configPath}){
 if(active===null)return null;
 require('./package-cd-controller-source-retention.cjs').assertMaintenanceEnabled(path.join(fs.realpathSync(os.userInfo().homedir),'Library/LaunchAgents/ai.aglit.prune-merged-worktrees.plist'));
 const sameKeys=(v,n)=>need(v&&equal(Object.keys(v).sort(),[...n].sort()),'Unknown pre-admission source schema');
 sameKeys(active,[...Object.keys(selected),'node','secretSha256']);
 need(equal(Object.fromEntries(Object.entries(active).filter(([k])=>!['node','secretSha256'].includes(k))),selected)&&active.node===original.launcherContract.argv[0]&&SHA.test(active.secretSha256||''),'Active successor differs from exact selection');
 const home=path.dirname(selected.directory),file=path.join(home,'source-retention/pre-admission.json'),completed=path.join(home,'source-retention/pre-admission-complete.json');
 const pointer=json(file),w=pointer.value;sameKeys(w,['kind','version','id','generationId','sourceRoot','configPath','admissionSha256','child','launcher','state','packageCommandStarted','nativeClosureVerified','collector','observedAt']);
 need(w.kind==='aglit-controller-source-pre-admission-v1'&&w.version===1&&UUID.test(w.id||'')&&w.generationId===selected.id&&w.sourceRoot===selected.directory&&w.configPath===configPath&&w.state==='waiting'&&w.packageCommandStarted===false&&w.nativeClosureVerified===false&&SHA.test(w.admissionSha256||'')&&equal(w.launcher,original.launcher)&&absent(completed),'Selected successor is not waiting before package admission');
 const admission=json(path.join(home,'source-retention/invocations',w.id,'admission.json')),a=admission.value;
 sameKeys(a,['kind','version','id','generationId','sourceRoot','sourceCommit','repository','common','registration','configPath','configSha256','hostname','uid','device','launcherContract','sourceRole','state','controls','child','launcher','childArgvSha256','observedAt','nativeClosureVerified']);
 need(admission.sha256===w.admissionSha256&&a.kind==='aglit-controller-source-invocation-v1'&&a.version===1&&a.id===w.id&&a.generationId===selected.id&&a.sourceRoot===selected.directory&&a.sourceCommit===selected.sourceCommit&&a.repository===original.repository&&a.common===original.common&&a.configPath===configPath&&a.configSha256===active.configSha256&&a.state==='admitted'&&a.sourceRole==='controller-generation'&&a.nativeClosureVerified===false&&a.uid===process.getuid()&&a.hostname===os.hostname()&&equal(a.device,original.device)&&equal(a.child,w.child)&&equal(a.launcher,w.launcher)&&equal(a.launcherContract,original.launcherContract),'Original selected successor admission differs');
 need(a.child.ppid===a.launcher.pid&&a.child.pid!==original.child.pid&&a.child.uid===process.getuid()&&a.controls.active.path===path.join(pool,'active.json')&&a.controls.active.sha256===hash(Buffer.from(JSON.stringify(active)+'\n')),'Original waiting child/active custody differs');
 const bundle=path.resolve(__dirname,'../..');sameKeys(w.collector,['bundle','bundleId','selectorSha256','selectorNative']);
 need(w.collector.bundle===bundle&&path.basename(bundle)===w.collector.bundleId&&SHA.test(w.collector.bundleId||'')&&SHA.test(w.collector.selectorSha256||''),'Waiting child has not requested this exact installed collector');
 const manifest=read(path.join(bundle,'source-hashes.json'));need(manifest.sha256===w.collector.bundleId,'Installed collector manifest changed');
 const selector=read(path.join(fs.realpathSync(os.userInfo().homedir),'Library/LaunchAgents/ai.aglit.prune-merged-worktrees.plist'));need(selector.sha256===w.collector.selectorSha256&&equal(selector.native,w.collector.selectorNative),'Waiting cleanup selection changed');
 const started=BigInt(a.child.startSeconds)*1000000000n+BigInt(a.child.startMicroseconds)*1000n,controls=[];
 for(const relative of ['packages/pipeline-app/scripts/package-cd.cjs','packages/pipeline-app/scripts/package-cd-controller.cjs','scripts/deploy/package-cd-controller-source-retention.cjs','scripts/deploy/package-cd-controller-source-collect.cjs','scripts/deploy/prune-merged-worktrees.py']){
  const current=read(path.join(selected.directory,relative)),reviewed=read(path.join(bundle,relative));need(current.sha256===reviewed.sha256&&BigInt(current.native[7])<=started&&BigInt(current.native[8])<=started&&BigInt(current.native[9])<=started,'Waiting successor source not loaded from the reviewed contract');controls.push(current);
 }
 const argv=[active.node,path.join(selected.directory,'packages/pipeline-app/scripts/package-cd.cjs'),'--config',configPath,'--controller-generation',selected.id];
 const script=String.raw`import json,sys,runpy
r=json.load(sys.stdin);n=runpy.run_path(sys.argv[1],run_name='readonly_waiting_successor');a,p=n['original_argv'](r['owner']['pid']);assert p==r['owner']and a==r['argv']and n['occurrence'](p['pid'])==p
print(json.dumps({'owner':p}))`;
 const observed=spawnSync('/usr/bin/python3',['-c',script,native],{input:JSON.stringify({owner:a.child,argv}),encoding:'utf8',timeout:5000,maxBuffer:16384,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});need(!observed.error&&!observed.signal&&observed.status===0&&!observed.stderr&&equal(JSON.parse(observed.stdout).owner,a.child),'Original native successor no longer waiting');
 need(absent(completed)&&json(file).sha256===pointer.sha256&&json(admission.path).sha256===admission.sha256,'Waiting successor scope completed or changed');
 return {generationId:selected.id,activeSha256:hash(Buffer.from(JSON.stringify(active)+'\n')),child:a.child,controls:[pointer,admission,manifest,selector,...controls].map(({path,sha256,native})=>({path,sha256,native})),nativeClosureVerified:false};
}

function selectionBinding({admission:a,closing:z,selected:s,active,prepare,ready,configPath,pool,waiting}){
 need(z.kind==='aglit-controller-source-closing-v1'&&z.id===a.id&&z.generationId===a.generationId&&z.returned===true&&z.packageOwnersEmpty===true&&z.nativeClosureVerified===false&&equal(z.child,a.child),'Original explicit closing required');
 need(active===null||waiting&&waiting.generationId===s.id&&waiting.activeSha256===hash(Buffer.from(JSON.stringify(active)+'\n')),'Another controller invocation is selected or closing');
 need(s.version===1&&UUID.test(s.id||'')&&s.id!==a.generationId&&COMMIT.test(s.sourceCommit||'')&&s.sourceCommit!==a.sourceCommit&&s.directory===path.join(pool,'generations',s.id,'source')&&s.repository===a.repository&&s.common===a.common&&s.configPath===configPath&&s.launcherPid===a.launcher.pid&&s.uid===a.uid&&s.hostname===a.hostname,'Exact original-parent successor required');
 need(equal(ready,s)&&prepare.id===s.id&&prepare.sourceCommit===s.sourceCommit&&COMMIT.test(prepare.previous||'')&&prepare.previous===s.previous&&prepare.launcherPid===a.launcher.pid&&prepare.configPath===configPath&&prepare.repository===a.repository&&prepare.common===a.common,'Original successor preparation required');
 // The immutable launcher never looks up a retired old directory: prepare
 // creates a fresh UUID from a descendant commit, and selected is monotonic.
 need(Number.isSafeInteger(s.createdAt)&&s.createdAt>=(Number(a.child.startSeconds)*1000+Number(a.child.startMicroseconds)/1000),'Successor predates original child');
 return s;
}
function begin(request){
 need(process.platform==='darwin'&&request&&Object.keys(request).sort().join(',')==='configurationPath,generationId,invocationId'&&UUID.test(request.generationId||'')&&UUID.test(request.invocationId||''),'Exact new Mac controller source request required');
 const home=fs.realpathSync(os.userInfo().homedir),configPath=path.join(home,'.aglit-ai/package-cd/config.json');need(request.configurationPath===configPath,'Original canonical PackageCD config required');
 const config=json(configPath,false),state=path.join(home,'.aglit-ai/package-cd/state');need(config.value.stateDirectory===state,'Exact managed controller pool required');
 const capacity=require('../../packages/pipeline-app/scripts/package-cd-capacity-status.cjs'),dispatcher=require('../../packages/pipeline-app/scripts/package-cd-dispatcher.cjs'),owners=[...new Set(config.value.targets.filter(t=>!t.platform||t.platform==='darwin').map(dispatcher.canonicalPackageOwner))];need(owners.length>0&&owners.length<=6,'Original configured package owner roles required');
 const pool=path.join(state,'controllers'),sourceRoot=path.join(pool,'generations',request.generationId,'source'),capsule=path.join(path.dirname(sourceRoot),'source-retention/invocations',request.invocationId);
 privateDirectory(capsule);const admission=json(path.join(capsule,'admission.json')),closing=json(path.join(capsule,'closing.json')),a=admission.value,z=closing.value;
 need(a.kind==='aglit-controller-source-invocation-v1'&&a.version===1&&a.id===request.invocationId&&a.generationId===request.generationId&&a.sourceRoot===sourceRoot&&a.state==='admitted'&&a.sourceRole==='controller-generation'&&a.uid===process.getuid()&&a.hostname===os.hostname()&&a.configPath===configPath&&z.admissionSha256===admission.sha256,'Original producer source admission required');
 const profile=policy.bootstrap.find(p=>hash(Buffer.from(JSON.stringify(p)+'\n'))===a.launcherContract?.profileSha256);need(profile&&equal(profile.files,a.launcherContract.files)&&equal(profile.absent||[],a.launcherContract.absent),'Unreviewed original immutable parent');
 need(a.launcherContract.argv[0]===process.execPath,'Collector must use the original native controller Node');
 // Refuse BEFORE taking SQLite unless the actual successor has the exact
 // reviewed authenticated-child coordination. An old collector must never
 // contend with an unknown child protocol and trigger parent closure failure.
 const successor=json(path.join(pool,'selected.json'));
 need(UUID.test(successor.value.id||'')&&successor.value.directory===path.join(pool,'generations',successor.value.id,'source'),'Exact selected successor source required');
 for(const relative of ['packages/pipeline-app/scripts/package-cd.cjs','packages/pipeline-app/scripts/package-cd-controller.cjs','scripts/deploy/package-cd-controller-source-retention.cjs','scripts/deploy/package-cd-controller-source-collect.cjs','scripts/deploy/prune-merged-worktrees.py'])need(read(path.join(successor.value.directory,relative)).sha256===read(path.resolve(__dirname,'../..',relative)).sha256,'Selected successor coordination is not adopted');
 const initialActive=absent(path.join(pool,'active.json'))?null:json(path.join(pool,'active.json')).value;
 const waiting=waitingSuccessor({selected:successor.value,active:initialActive,original:a,pool,configPath});
 const lockPath=path.join(state,'runner-lock.sqlite'),lockFd=fs.openSync(lockPath,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let db;
 const originalLock=fs.fstatSync(lockFd,{bigint:true});
 const checkLock=()=>{need(originalLock.isFile()&&originalLock.uid===BigInt(process.getuid())&&originalLock.nlink===1n&&!(originalLock.mode&0o022n)&&fs.realpathSync(lockPath)===lockPath&&equal(stamp(originalLock),stamp(fs.fstatSync(lockFd,{bigint:true})))&&equal(stamp(originalLock),stamp(fs.lstatSync(lockPath,{bigint:true}))),'Original runner SQLite identity changed');};
 try{
  checkLock();db=new DatabaseSync(lockPath);db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');checkLock();
  const selected=json(path.join(pool,'selected.json')),selectedHome=path.dirname(selected.value.directory||'/invalid');need(selected.sha256===successor.sha256,'Successor changed during runner gap admission');
  const prepare=json(path.join(selectedHome,'prepare.json')),ready=json(path.join(selectedHome,'ready.json'));
  const originalNames=['gitLink','gitHead','gitIndex','gitBackLink','gitCommon','contract','controller','entry','nativeObserver','sourceDirectory','registrationDirectory','generationDirectory'];
  const ownerStarted=BigInt(a.launcher.startSeconds)*1000000000n+BigInt(a.launcher.startMicroseconds)*1000n;
  let snapshot;
  function assertCurrent(){
   checkLock();need(json(configPath,false).sha256===config.sha256&&json(path.join(capsule,'admission.json')).sha256===admission.sha256&&json(path.join(capsule,'closing.json')).sha256===closing.sha256,'Original source custody controls changed');
   need(capacity.readCapacityOwnership(state,owners).size===0,'Current package owner custody still active');
   const current=json(selected.path);need(current.sha256===selected.sha256&&json(prepare.path).sha256===prepare.sha256&&json(ready.path).sha256===ready.sha256,'Original successor changed');
   const active=absent(path.join(pool,'active.json'))?null:json(path.join(pool,'active.json')).value;
   const freshWaiting=waitingSuccessor({selected:current.value,active,original:a,pool,configPath});need(equal(freshWaiting,waiting),'Original pre-admission waiting authority changed');
   selectionBinding({admission:a,closing:z,selected:current.value,active,prepare:prepare.value,ready:ready.value,configPath,pool,waiting:freshWaiting});
   git(a.repository,'merge-base','--is-ancestor',a.sourceCommit,current.value.sourceCommit);originalSource(a,z);
   for(const [relative,digest]of Object.entries(profile.files)){const r=read(path.join(a.launcherContract.root,relative));need(r.sha256===digest&&BigInt(r.native[7])<=ownerStarted&&BigInt(r.native[8])<=ownerStarted&&BigInt(r.native[9])<=ownerStarted,'Immutable parent source changed after load');}
   for(const relative of profile.absent||[])need(absent(path.join(a.launcherContract.root,relative)),'Original absent launcher module appeared');
   const nativeState=originalNative(a,originalNames.map(n=>({path:a.controls[n].path,directory:n.endsWith('Directory')})));need(nativeState.argvSha256===a.launcherContract.argvSha256&&nativeState.controls.length===originalNames.length,'Original launcher invocation changed');
   originalNames.forEach((name,i)=>{const {path,sha256,...expected}=a.controls[name];need(equal(nativeState.controls[i],expected),'Original admitted Git/source identity changed');});checkLock();
   if(snapshot)refs.assertControllerSourceUnchanged(snapshot);
  }
  assertCurrent();snapshot=refs.snapshotControllerSource(request);need(snapshot.complete&&snapshot.matches.length===0,'Current/queued/native source reference coverage incomplete or in use');assertCurrent();
  return {sourceRoot,capsule,registration:a.registration,row:{sourceRoot,registration:a.registration,original:a.controls.gitLocked,admissionSha256:admission.sha256,closingSha256:closing.sha256,guardBinding:{sourceReferenceSha256:snapshot.sha256,launcher:a.launcher,successorGenerationId:selected.value.id,runnerLockNative:stamp(originalLock)}},assertCurrent,close(){db?.close();db=undefined;fs.closeSync(lockFd);}};
 }catch(error){db?.close();fs.closeSync(lockFd);throw error;}
}
async function serve(){
 // Bounded newline protocol; paths never occur in this process's argv. EOF,
 // malformed command or timeout releases only our SQLite handle, not Git locks.
 const readline=require('node:readline');const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});let guard,timer,seen=0;
 const emit=v=>process.stdout.write(JSON.stringify(v)+'\n');
 try{for await(const line of lines){need(Buffer.byteLength(line)<=16384&&++seen<=16,'Bounded source collector protocol required');clearTimeout(timer);const message=JSON.parse(line);
  if(!guard){need(equal(Object.keys(message).sort(),['request']),'Initial original source request required');guard=begin(message.request);emit({state:'ready',sourceRoot:guard.sourceRoot,capsule:guard.capsule,row:guard.row});}
  else if(equal(Object.keys(message).sort(),['assert'])&&message.assert===true){guard.assertCurrent();emit({state:'unchanged'});}
  else if(equal(Object.keys(message).sort(),['holdRemoval'])&&message.holdRemoval===true){guard.assertCurrent();emit({state:'removal-window-held',nativeClosureClaim:false});timer=setTimeout(()=>{lines.close();process.stdin.destroy();},650000);timer.unref();continue;}
  else if(equal(Object.keys(message).sort(),['close'])&&message.close===true){emit({state:'closed',nativeClosureClaim:false});break;}
  else throw Error('Unknown source collector protocol');
  timer=setTimeout(()=>{lines.close();process.stdin.destroy();},30000);timer.unref();
 }}finally{clearTimeout(timer);guard?.close();lines.close();}
}
if(require.main===module){if(process.argv.length!==2)process.exitCode=2;else serve().catch(()=>{console.error('Original controller source retained; source custody/reference guard unavailable.');process.exitCode=75;});}
module.exports={begin,selectionBinding,waitingSuccessor,originalSource,read,stamp};
