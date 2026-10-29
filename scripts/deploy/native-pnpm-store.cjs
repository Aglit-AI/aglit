'use strict';
// Native PackageCD producers keep their existing Library store and graph.
// This adds command custody and the same namespace's original idle prune only.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const {nativePackageManager}=require('./native-package-manager.cjs');
const root=path.resolve(__dirname,'../..'),need=(v,m)=>{if(!v)throw Error(m)},hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const libraryWriters=new Set(['packages/desktop-app','packages/mobile-app','packages/public-api','packages/web-app','packages/model-proxy-service']);
function writerRoots(configPath){
 const v=JSON.parse(fs.readFileSync(configPath)),api=require('../../packages/pipeline-app/scripts/package-cd-build-current.cjs');
 const journal=api.createBuildJournal(v.stateDirectory,true);
 try{return [...new Set(v.targets.filter(t=>(!t.platform||t.platform==='darwin')&&libraryWriters.has(t.package)).flatMap(t=>[t.directory,api.context(v,t,journal).target.directory]))].sort();}
 finally{journal?.close();}
}
function inputs(source){
 const names=execFileSync('/usr/bin/git',['--no-optional-locks','-c','core.fsmonitor=false','ls-files','-z','--','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc',':(glob)packages/*/package.json','packages/sdk/typescript/package.json',':(glob)packages/**/.npmrc','.pnpmfile.cjs','.pnpmfile.js','.pnpmfile.mjs','scripts/install','patches','scripts/deploy/native-pnpm-store.cjs','scripts/deploy/native-pnpm-store.py','scripts/deploy/package-output-native-custody.py','scripts/deploy/package-dependency-heavy-lease.py','scripts/deploy/package-build-dependencies.cjs','scripts/deploy/mobile-dependency-scope.cjs','scripts/deploy/with-heavy-deploy-lease.js','packages/pipeline-app/scripts/package-cd.cjs','packages/pipeline-app/scripts/package-cd-output-maintenance.cjs','packages/pipeline-app/scripts/package-cd-build-current.cjs','packages/pipeline-app/scripts/package-cd-capacity-status.cjs','packages/pipeline-app/scripts/package-cd-dispatcher.cjs','scripts/deploy/pipeline-package-store.cjs','scripts/deploy/pipeline-build-lane.cjs'],{cwd:root,encoding:'utf8',timeout:10000,maxBuffer:1024*1024,env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'}}).split('\0').filter(Boolean).sort();
 need(names.length>=10&&names.length<=512,'Bounded frozen pnpm input closure required');
 return names.map(name=>{
  const file=path.join(root,name),s=fs.lstatSync(file,{bigint:true});need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid())&&!(s.mode&0o022n)&&s.size<=8n*1024n**2n&&fs.realpathSync(file)===file,'Original frozen pnpm source required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k])).join(':');
  try{
   const b=fs.readFileSync(fd);need(BigInt(b.length)===s.size&&stamp(s)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(s)===stamp(fs.lstatSync(file,{bigint:true})),'Frozen pnpm input changed');
   const committed=execFileSync('/usr/bin/git',['--no-optional-locks','show',source+':'+name],{cwd:root,timeout:10000,maxBuffer:8*1024*1024,env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'}});need(b.equals(committed),'Uncommitted pnpm input protected');return {path:file,sha256:hash(b)};
  }finally{fs.closeSync(fd);}
 });
}
function privateBytes(file,maximum=65536){
 const s=fs.lstatSync(file,{bigint:true});need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid())&&!(s.mode&0o077n)&&s.size<=BigInt(maximum)&&fs.realpathSync(file)===file,'Original private native receipt required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k])).join(':');
 try{const b=fs.readFileSync(fd);need(BigInt(b.length)===s.size&&stamp(s)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(s)===stamp(fs.lstatSync(file,{bigint:true})),'Original private receipt changed');return b;}finally{fs.closeSync(fd);}
}
function run({cwd,args,operation='install',configPath=null}){
 let nativeClosed=true;
 try{
 need(process.platform==='darwin'&&process.arch==='arm64','Original Darwin PackageCD pnpm required');
 const source=execFileSync('/usr/bin/git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',timeout:5000}).trim();
 need(/^[a-f0-9]{40}$/.test(source)&&(operation==='prune'||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source),'Original admitted PackageCD source required');
 const pm=nativePackageManager('pnpm');need(pm.args.length===0,'Native original pnpm executable required');
 const executable=(process.env.PATH||'').split(path.delimiter).map(p=>path.join(p,pm.executable)).find(p=>fs.existsSync(p));need(executable,'Original pnpm launcher unavailable');
 let writerRoots=[];
 if(operation==='prune'){
  const home=fs.realpathSync(require('node:os').userInfo().homedir);need(configPath===path.join(home,'.aglit-ai/package-cd/config.json'),'Canonical PackageCD selector required');
  writerRoots=module.exports.writerRoots(configPath);need(writerRoots.length>0&&writerRoots.length<=64,'Complete configured native writers required');
 }
 const request={version:1,id:crypto.randomUUID(),root,source,cwd,operation,args,pm:fs.realpathSync(executable),node:fs.realpathSync(process.execPath),inputs:inputs(source),configPath,writerRoots};
 const requestBytes=Buffer.from(JSON.stringify(request));nativeClosed=false;
 const result=spawnSync('/usr/bin/python3',[path.join(__dirname,'native-pnpm-store.py')],{cwd,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},input:requestBytes,encoding:'utf8',stdio:['pipe','pipe','pipe'],maxBuffer:48*1024*1024,shell:false,detached:true});
 // A positive child join plus this exact request's private native closure is
 // required even when pnpm itself fails. Missing/uncertain evidence retains
 // the outer legacy store reservation as well as the native owner's evidence.
 if(!result.error&&!result.signal&&Number.isInteger(result.status)){
  try{const v=JSON.parse(privateBytes(path.join(require('node:os').userInfo().homedir,'.aglit-ai/native-pnpm-store',request.id,'closure.json')));nativeClosed=Object.keys(v).sort().join(',')==='commandStarted,id,kind,nativeDescendantClosureVerified,nativeGroupsClosed,requestSha256,sourceRetirementAuthorized,version'&&v.kind==='aglit-native-pnpm-store-closure-v1'&&v.version===1&&v.id===request.id&&v.requestSha256===hash(requestBytes)&&typeof v.commandStarted==='boolean'&&v.nativeGroupsClosed===true&&v.nativeDescendantClosureVerified===false&&v.sourceRetirementAuthorized===false;}catch{ /* Unknown closure preserves custody. */ }
 }
 if(result.error||result.signal||result.status!==0||result.stderr)throw Object.assign(Error('Native pnpm custody deferred; original graph/owners retained'),{exitCode:75});
 const value=JSON.parse(result.stdout);need(nativeClosed&&value.kind==='aglit-native-pnpm-store-result-v1'&&value.version===1&&value.operation===operation&&Number.isInteger(value.exitCode)&&value.nativeGroupsClosed===true&&value.nativeDescendantClosureVerified===false&&value.sourceRetirementAuthorized===false,'Positive original native pnpm result required');
 for(const name of ['stdout','stderr']){need(typeof value[name]==='string','Bounded native pnpm output required');const bytes=Buffer.from(value[name],'base64');need(bytes.length<=32*1024*1024&&bytes.toString('base64')===value[name]&&hash(bytes)===value[name+'Sha256'],'Native pnpm output proof differs');process[name].write(bytes);}
 return {status:value.exitCode,receipt:value.receipt};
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
  policy.assertIdleLanes(pipeline);release=false;try{result=run({cwd:root,args:[],operation:'prune',configPath:args[1]});release=true;}catch(error){release=error.nativeClosed===true;throw error;}
  need(privateBytes(legacyFile).equals(before),'Original legacy namespace changed');policy.assertIdleLanes(pipeline);
  console.log(JSON.stringify({nativePnpmStoreRetention:{state:result.status===0?'completed':'deferred',receipt:result.receipt}}));
 }
 process.exitCode=result.status;
}catch{console.error('Native pnpm command deferred; preserve original store/owners.');process.exitCode=75;}finally{if(release)close?.();}})();
