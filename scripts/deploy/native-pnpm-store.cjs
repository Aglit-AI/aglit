'use strict';
// Native PackageCD producers keep their existing Library store and graph.
// This adds command custody and the same namespace's original idle prune only.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const {nativePackageManager}=require('./native-package-manager.cjs');
const root=path.resolve(__dirname,'../..'),need=(v,m)=>{if(!v)throw Error(m)},hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const libraryWriters=new Set(['packages/desktop-app','packages/mobile-app','packages/public-api','packages/web-app','packages/model-proxy-service']);
const diagnosticPhases=new Set(['request','helper-inputs','package-manager-image','input-projection','heavy-ancestry','heavy-lease','native-namespaces','namespace-claims','source-and-owner','package-manager-qualification','native-idle','operation']);
const diagnosticCodes=new Set(['producer-arguments','helper-inputs','package-manager-image','package-manager-ownership','input-projection','heavy-ancestry','waiting-node-image','heavy-wrapper','heavy-lease','namespace-identity','source-input-changed','writer-root-changed','native-writer-present','package-manager-version','store-path','cache-or-hook-config','command-stopped','lease-owned-namespace','lease-owned-volume','lease-owned-parent','lease-owned-file','lease-owned-mode','lease-owned-open','lease-owned-bytes','lease-owned-schema','native-closure-unconfirmed','native-child-unconfirmed','observation-unavailable']);
const ownRefusals=new Map([
 ['Original admitted PackageCD source required','admitted-source'],
 ['Native original pnpm executable required','package-manager-arguments'],
 ['Original pnpm launcher unavailable','package-manager-launcher'],
 ['Untracked pnpm inputs require review','untracked-input'],
 ['Original tracked input custody required','tracked-input-custody'],
 ['Missing unprojected pnpm input protected','missing-input'],
 ['Original frozen pnpm source required','input-native-identity'],
 ['Frozen pnpm input changed','input-changed'],
 ['Uncommitted pnpm input protected','uncommitted-input'],
 ['Original sparse Git control required','sparse-control'],
 ['Sparse Git control changed','sparse-control-changed'],
]);
let diagnosticPhase='cli-arguments',nativeDiagnostic;
function nativeRefusal(stderr){
 if(typeof stderr!=='string'||stderr.length>4096)return;
 for(const line of stderr.split('\n').slice(0,2))try{const v=JSON.parse(line);if(v&&Object.keys(v).sort().join(',')==='code,kind,phase'&&v.kind==='aglit-native-pnpm-refusal-v1'&&diagnosticPhases.has(v.phase)&&diagnosticCodes.has(v.code))return v;}catch{/* Raw native errors never leave their original guard. */}
}
function writerRoots(configPath){
 const v=JSON.parse(fs.readFileSync(configPath)),api=require('../../packages/pipeline-app/scripts/package-cd-build-current.cjs');
 const journal=api.createBuildJournal(v.stateDirectory,true);
 try{return [...new Set(v.targets.filter(t=>(!t.platform||t.platform==='darwin')&&libraryWriters.has(t.package)).flatMap(t=>[t.directory,api.context(v,t,journal).target.directory]))].sort();}
 finally{journal?.close();}
}
function inputs(source){
 const selectors=['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc',':(glob)packages/*/package.json','packages/sdk/typescript/package.json',':(glob)packages/**/.npmrc','.pnpmfile.cjs','.pnpmfile.js','.pnpmfile.mjs','scripts/install','patches','scripts/deploy/native-pnpm-store.cjs','scripts/deploy/native-pnpm-store.py','scripts/deploy/package-output-native-custody.py','scripts/deploy/package-dependency-heavy-lease.py','scripts/deploy/package-build-dependencies.cjs','scripts/deploy/mobile-dependency-scope.cjs','scripts/deploy/with-heavy-deploy-lease.js','packages/pipeline-app/scripts/package-cd.cjs','packages/pipeline-app/scripts/package-cd-output-maintenance.cjs','packages/pipeline-app/scripts/package-cd-build-current.cjs','packages/pipeline-app/scripts/package-cd-capacity-status.cjs','packages/pipeline-app/scripts/package-cd-dispatcher.cjs','scripts/deploy/pipeline-package-store.cjs','scripts/deploy/pipeline-build-lane.cjs'];
 const env={...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'},git=args=>execFileSync('/usr/bin/git',['--no-optional-locks','-c','core.fsmonitor=false',...args],{cwd:root,timeout:10000,maxBuffer:1024*1024,env});
 need(git(['ls-files','--others','-z','--',...selectors]).length===0,'Untracked pnpm inputs require review');
 const listing=git(['ls-files','-v','-z','--',...selectors]),indexed=new Map(listing.toString('utf8').split('\0').filter(Boolean).map(row=>{need(/^[HS] /.test(row),'Original tracked input custody required');return [row.slice(2),row[0]];}));
 const absent=[];
 const names=execFileSync('/usr/bin/git',['--no-optional-locks','-c','core.fsmonitor=false','ls-files','-z','--','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc',':(glob)packages/*/package.json','packages/sdk/typescript/package.json',':(glob)packages/**/.npmrc','.pnpmfile.cjs','.pnpmfile.js','.pnpmfile.mjs','scripts/install','patches','scripts/deploy/native-pnpm-store.cjs','scripts/deploy/native-pnpm-store.py','scripts/deploy/package-output-native-custody.py','scripts/deploy/package-dependency-heavy-lease.py','scripts/deploy/package-build-dependencies.cjs','scripts/deploy/mobile-dependency-scope.cjs','scripts/deploy/with-heavy-deploy-lease.js','packages/pipeline-app/scripts/package-cd.cjs','packages/pipeline-app/scripts/package-cd-output-maintenance.cjs','packages/pipeline-app/scripts/package-cd-build-current.cjs','packages/pipeline-app/scripts/package-cd-capacity-status.cjs','packages/pipeline-app/scripts/package-cd-dispatcher.cjs','scripts/deploy/pipeline-package-store.cjs','scripts/deploy/pipeline-build-lane.cjs'],{cwd:root,encoding:'utf8',timeout:10000,maxBuffer:1024*1024,env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'}}).split('\0').filter(Boolean).sort();
 need(names.length>=10&&names.length<=512,'Bounded frozen pnpm input closure required');
 const rows=names.flatMap(name=>{
  const file=path.join(root,name);let s;try{s=fs.lstatSync(file,{bigint:true});}catch(error){if(error.code!=='ENOENT')throw error;need(indexed.get(name)==='S','Missing unprojected pnpm input protected');const entry=git(['ls-tree',source,'--',name]);need(/^100(?:644|755) blob [a-f0-9]{40}\t/.test(entry.toString('utf8')),'Exact projected Git member required');absent.push({path:file,treeSha256:hash(entry)});return [];}
 need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid())&&!(s.mode&0o022n)&&s.size<=8n*1024n**2n&&fs.realpathSync(file)===file,'Original frozen pnpm source required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k])).join(':');
  try{
   const b=fs.readFileSync(fd);need(BigInt(b.length)===s.size&&stamp(s)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(s)===stamp(fs.lstatSync(file,{bigint:true})),'Frozen pnpm input changed');
   const committed=execFileSync('/usr/bin/git',['--no-optional-locks','show',source+':'+name],{cwd:root,timeout:10000,maxBuffer:8*1024*1024,env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'}});need(b.equals(committed),'Uncommitted pnpm input protected');return [{path:file,sha256:hash(b)}];
  }finally{fs.closeSync(fd);}
 });
 const controls=absent.length?['index','info/sparse-checkout'].map(name=>{const file=path.resolve(root,git(['rev-parse','--git-path',name]).toString('utf8').trim());const bytes=sourceBytes(file);return {path:file,sha256:hash(bytes)};}):[];
 return {rows,projection:{listingSha256:hash(listing),selectors,absent,controls}};
}
function sourceBytes(file){
 const s=fs.lstatSync(file,{bigint:true});need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid())&&!(s.mode&0o022n)&&s.size<=8n*1024n**2n&&fs.realpathSync(file)===file,'Original sparse Git control required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k])).join(':');
 try{const b=fs.readFileSync(fd);need(BigInt(b.length)===s.size&&stamp(s)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(s)===stamp(fs.lstatSync(file,{bigint:true})),'Sparse Git control changed');return b;}finally{fs.closeSync(fd);}
}
function privateBytes(file,maximum=65536){
 const s=fs.lstatSync(file,{bigint:true});need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid())&&!(s.mode&0o077n)&&s.size<=BigInt(maximum)&&fs.realpathSync(file)===file,'Original private native receipt required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k])).join(':');
 try{const b=fs.readFileSync(fd);need(BigInt(b.length)===s.size&&stamp(s)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(s)===stamp(fs.lstatSync(file,{bigint:true})),'Original private receipt changed');return b;}finally{fs.closeSync(fd);}
}
function run({cwd,args,operation='install',configPath=null}){
 let nativeClosed=true;
 try{
 diagnosticPhase='source-admission';
 need(process.platform==='darwin'&&process.arch==='arm64','Original Darwin PackageCD pnpm required');
 const source=execFileSync('/usr/bin/git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',timeout:5000}).trim();
 need(/^[a-f0-9]{40}$/.test(source)&&(operation==='prune'||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source),'Original admitted PackageCD source required');
 diagnosticPhase='package-manager-selection';
 const pm=nativePackageManager('pnpm');need(pm.args.length===0,'Native original pnpm executable required');
 const executable=(process.env.PATH||'').split(path.delimiter).map(p=>path.join(p,pm.executable)).find(p=>fs.existsSync(p));need(executable,'Original pnpm launcher unavailable');
 let writerRoots=[];
 if(operation==='prune'){
  const home=fs.realpathSync(require('node:os').userInfo().homedir);need(configPath===path.join(home,'.aglit-ai/package-cd/config.json'),'Canonical PackageCD selector required');
  writerRoots=module.exports.writerRoots(configPath);need(writerRoots.length>0&&writerRoots.length<=64,'Complete configured native writers required');
 }
 diagnosticPhase='frozen-inputs';
 const frozen=inputs(source);
 const request={version:1,id:crypto.randomUUID(),root,source,cwd,operation,args,pm:fs.realpathSync(executable),node:fs.realpathSync(process.execPath),inputs:frozen.rows,projection:frozen.projection,configPath,writerRoots};
 const requestBytes=Buffer.from(JSON.stringify(request));nativeClosed=false;
 diagnosticPhase='native-child';
 const result=spawnSync('/usr/bin/python3',[path.join(__dirname,'native-pnpm-store.py')],{cwd,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},input:requestBytes,encoding:'utf8',stdio:['pipe','pipe','pipe'],maxBuffer:48*1024*1024,shell:false,detached:true});
 // A positive child join plus this exact request's private native closure is
 // required even when pnpm itself fails. Missing/uncertain evidence retains
 // the outer legacy store reservation as well as the native owner's evidence.
 if(!result.error&&!result.signal&&Number.isInteger(result.status)){
  try{const p=JSON.parse(result.stdout);if(result.status===75&&Object.keys(p).sort().join(',')==='commandStarted,id,kind,originalNamespaceLeasesClosed,requestSha256,version'&&p.kind==='aglit-native-pnpm-preclaim-result-v1'&&p.version===1&&p.id===request.id&&p.requestSha256===hash(requestBytes)&&p.commandStarted===false&&p.originalNamespaceLeasesClosed===true)nativeClosed=true;}catch{ /* Only this joined original preclaim protocol is admitted. */ }
  try{const v=JSON.parse(privateBytes(path.join(require('node:os').userInfo().homedir,'.aglit-ai/native-pnpm-store',request.id,'closure.json')));nativeClosed ||= Object.keys(v).sort().join(',')==='commandStarted,id,kind,nativeDescendantClosureVerified,nativeGroupsClosed,requestSha256,sourceRetirementAuthorized,version'&&v.kind==='aglit-native-pnpm-store-closure-v1'&&v.version===1&&v.id===request.id&&v.requestSha256===hash(requestBytes)&&typeof v.commandStarted==='boolean'&&v.nativeGroupsClosed===true&&v.nativeDescendantClosureVerified===false&&v.sourceRetirementAuthorized===false;}catch{ /* Unknown closure preserves custody. */ }
 }
 nativeDiagnostic=nativeRefusal(result.stderr);
 if(result.error||result.signal||result.status!==0||result.stderr)throw Object.assign(Error('Native pnpm custody deferred; original graph/owners retained'),{exitCode:75});
 const value=JSON.parse(result.stdout);need(value.receipt===path.join(require('node:os').userInfo().homedir,'.aglit-ai/native-pnpm-store',request.id,'result.json'),'Exact private command receipt required');need(nativeClosed&&value.kind==='aglit-native-pnpm-store-result-v1'&&value.version===1&&value.operation===operation&&Number.isInteger(value.exitCode)&&value.nativeGroupsClosed===true&&value.nativeDescendantClosureVerified===false&&value.sourceRetirementAuthorized===false,'Positive original native pnpm result required');
 for(const name of ['stdout','stderr']){need(typeof value[name]==='string','Bounded native pnpm output required');const bytes=Buffer.from(value[name],'base64');need(bytes.length<=32*1024*1024&&bytes.toString('base64')===value[name]&&hash(bytes)===value[name+'Sha256'],'Native pnpm output proof differs');process[name].write(bytes);}
 if(value.exitCode===0){const files=require('./package-receipt-files.cjs');files.exclusive(path.join(path.dirname(value.receipt),'acknowledged.json'),JSON.stringify({kind:'aglit-native-pnpm-store-acknowledged-v1',version:1,id:request.id,requestSha256:hash(requestBytes),resultSha256:hash(privateBytes(value.receipt)),closureSha256:hash(privateBytes(path.join(path.dirname(value.receipt),'closure.json'))),exitCode:0})+'\n');}
 return {status:value.exitCode,receipt:value.receipt,id:request.id};
 }catch(error){error.nativeClosed=nativeClosed;throw error;}
}
module.exports={run,writerRoots};
if(require.main===module)(async()=>{let close,release=true;try{
 const args=process.argv.slice(2);let result;
 if(args[0]==='--install')result=run({cwd:process.cwd(),args:args.slice(1)});
 else if(args.length===1&&args[0]==='--mobile-scope')result=run({cwd:process.cwd(),args:[],operation:'mobile'});
 else{
  need(args.length===2&&args[0]==='--prune','Use original install or configured idle prune');
  const home=fs.realpathSync(require('node:os').userInfo().homedir),legacyFile=path.join(home,'.aglit-ai/pipeline/config.json'),before=privateBytes(legacyFile),legacy=JSON.parse(before);
  const pipeline=require('./pipeline-build-lane.cjs').pipelineRoot(legacy),policy=require('./pipeline-package-store.cjs');
  policy.assertIdleLanes(pipeline);close=await policy.acquireStore({store:path.join(pipeline,'shared/package-store'),jobId:'package-cd-native-pnpm-retention',wait:false});
  policy.assertIdleLanes(pipeline);
  const admission=require('./heavy-deploy-lease-disk-admission.cjs'),requiredFreeBytes=admission.RESERVE_BYTES+admission.DEFAULT_ALLOWANCE_BYTES;
  const files=require('./package-receipt-files.cjs'),latestFile=path.join(home,'.aglit-ai/native-pnpm-store/retention-latest.json'),latest=files.read(latestFile),prior=latest&&JSON.parse(latest.bytes);
  if(prior)need(Object.keys(prior).sort().join(',')==='attemptId,finishedAt,kind,requiredFreeBytes,resultSha256,version'&&prior.kind==='aglit-native-pnpm-retention-latest-v1'&&prior.version===1&&/^[a-f0-9-]{36}$/.test(prior.attemptId)&&/^[a-f0-9]{64}$/.test(prior.resultSha256)&&Number.isSafeInteger(prior.finishedAt)&&prior.finishedAt>0&&prior.finishedAt<=Date.now()+60000&&prior.requiredFreeBytes===requiredFreeBytes,'Known native retention cadence required');
  const disk=fs.statfsSync(home),free=disk.bavail*disk.bsize;need(Number.isSafeInteger(free),'Actual native capacity required');
  if(prior&&Date.now()-prior.finishedAt<86400000&&free>=requiredFreeBytes){console.log(JSON.stringify({nativePnpmStoreRetention:{state:'completed',disposition:'cadence-preserved',receipt:latestFile}}));return;}
  release=false;try{result=run({cwd:root,args:[],operation:'prune',configPath:args[1]});release=true;}catch(error){release=error.nativeClosed===true;throw error;}
  need(privateBytes(legacyFile).equals(before),'Original legacy namespace changed');policy.assertIdleLanes(pipeline);
  if(result.status===0)files.replace(latestFile,JSON.stringify({kind:'aglit-native-pnpm-retention-latest-v1',version:1,attemptId:result.id,finishedAt:Date.now(),requiredFreeBytes:requiredFreeBytes,resultSha256:hash(privateBytes(result.receipt))})+'\n',latest);
  console.log(JSON.stringify({nativePnpmStoreRetention:{state:result.status===0?'completed':'deferred',receipt:latestFile}}));
 }
 process.exitCode=result.status;
}catch(error){console.error(JSON.stringify(nativeDiagnostic??{kind:'aglit-native-pnpm-refusal-v1',phase:diagnosticPhase,code:ownRefusals.get(error?.message)??'observation-unavailable'}));console.error('Native pnpm command deferred; preserve original store/owners.');process.exitCode=75;}finally{if(release)close?.();}})();
