'use strict';
// Manual native development uses the existing frozen-source, host-dependency,
// capacity and child-closure implementations. It never authors the projection.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const reusable=require('../../packages/pipeline-app/src/pipeline-build-source.cjs');
const storage=require('../../packages/pipeline-app/scripts/package-cd-storage.cjs');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
function need(value,message='Original private native development source required'){if(!value)throw Error(message);}
function directory(file){
 for(let at=file;;at=path.dirname(at)){if(fs.existsSync(at)){const s=fs.lstatSync(at);need(s.isDirectory()&&!s.isSymbolicLink());}if(path.dirname(at)===at)break;}
 fs.mkdirSync(file,{recursive:true,mode:0o700});
 const s=fs.lstatSync(file);need(fs.realpathSync(file)===file&&s.uid===process.getuid()&&!(s.mode&0o077));
}
function ownedJSON(file){
 const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o077)&&s.size>0&&s.size<=65536);
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function save(file,value){
 const temporary=file+'.'+crypto.randomUUID();fs.writeFileSync(temporary,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,file);
}
async function withFrozenHostDevelopmentSource({repository,sourceCommit,cacheRoot,dependencyRoot=repository,install=false},operation){
 need(process.platform!=='win32'&&typeof process.getuid==='function'&&process.getuid()>0,'Original non-elevated POSIX development user required');
 for(const value of [repository,dependencyRoot]){need(typeof value==='string'&&path.isAbsolute(value)&&path.resolve(value)===value&&fs.realpathSync(value)===value);const s=fs.lstatSync(value);need(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o022),'Original owned repository and tooling required');}
 need(/^[a-f0-9]{40}$/.test(sourceCommit)&&typeof operation==='function'&&typeof install==='boolean');
 cacheRoot=cacheRoot||path.join(os.homedir(),'.aglit-ai','builds','host-development',digest(repository).slice(0,16));
 need(path.isAbsolute(cacheRoot)&&path.resolve(cacheRoot)===cacheRoot&&cacheRoot!==repository&&!cacheRoot.startsWith(repository+path.sep)&&!repository.startsWith(cacheRoot+path.sep));
 directory(cacheRoot);
 const source=reusable.buildSourceDirectory(cacheRoot),parent=path.dirname(source);directory(parent);
 const lock=path.join(parent,'native-development.lock');fs.mkdirSync(lock,{mode:0o700});
 const ownerFile=path.join(lock,'owner.json'),invocation=crypto.randomUUID();
 const owner={kind:'aglit-native-development-source-owner-v1',invocation,pid:process.pid,uid:process.getuid(),repository,source,sourceCommit};
 const ownerBytes=Buffer.from(JSON.stringify(owner)+'\n');fs.writeFileSync(ownerFile,ownerBytes,{flag:'wx',mode:0o600});
 const held=fs.openSync(ownerFile,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),identity=fs.fstatSync(held);
 const assertOwner=async()=>{
  const now=fs.lstatSync(ownerFile),opened=fs.fstatSync(held),named=fs.lstatSync(lock);
  need(named.isDirectory()&&!named.isSymbolicLink()&&named.uid===process.getuid()&&!(named.mode&0o077)&&fs.realpathSync(lock)===lock);
  need(now.dev===identity.dev&&now.ino===identity.ino&&opened.dev===identity.dev&&opened.ino===identity.ino&&now.uid===owner.uid&&now.nlink===1&&!(now.mode&0o077)&&fs.readFileSync(ownerFile).equals(ownerBytes));
 };
 const stateFile=path.join(parent,'native-development-state.json'),commands=path.join(parent,'native-development-commands');directory(commands);
 let previous,admittedSourceCommit;
 if(fs.existsSync(stateFile)){previous=ownedJSON(stateFile);need(previous.kind==='aglit-native-development-source-state-v1'&&previous.repository===repository&&previous.source===source&&previous.closed===true&&/^[a-f0-9]{40}$/.test(previous.sourceCommit),'Unclosed native development predecessor preserved');}
 admittedSourceCommit=previous?.sourceCommit;
 const sourceOwner='native-development:'+digest(JSON.stringify([repository,source,owner.uid]));
 const capacity=storage.configuration(repository,cacheRoot),pending=new Set();let uncertain=false,sequence=0;
 const execute=(command,args,settings={},capture=false)=>{
  const promise=(async()=>{
   await assertOwner();need(!uncertain,'Unclosed native development child preserved');need(typeof command==='string'&&Array.isArray(args)&&args.every(value=>typeof value==='string'));
   const cwd=settings.cwd||source;
   const executable=settings.heavy?process.execPath:command;
   const parameters=settings.heavy?[path.join(source,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','host-development','--wait-ms','1800000','--',process.execPath,path.join(source,'scripts/dev/low-resource-run.js'),'--',command,...args]:args;
   const signature=digest(JSON.stringify([command,args,cwd])),file=path.join(commands,invocation+'-'+(++sequence)+'.json');
   save(file,{kind:'aglit-native-development-command-v1',invocation,sourceCommit,signature,closed:false});
   let stdout='',overflow=false;
   const environment={...process.env,...settings.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'};
   delete environment.NODE_PATH;
   try{
    await storage.run(executable,parameters,{cwd,env:environment,stdio:'inherit',shell:false},capacity,assertOwner,
     capture?((stream,bytes)=>{if(stream!=='stdout')return;stdout+=bytes.toString('utf8');if(Buffer.byteLength(stdout)>(settings.maxBuffer||8*1024*1024)){overflow=true;stdout='';}}):undefined,!capture);
    await assertOwner();save(file,{kind:'aglit-native-development-command-v1',invocation,sourceCommit,signature,closed:true,succeeded:true});
    if(overflow)throw Error('Bounded native development command output required');
    return {stdout};
   }catch(error){
    if(error.nativeClosureUnconfirmed||error.packageCommandStarted===true&&error.packageCommandClosed===false)uncertain=true;
    save(file,{kind:'aglit-native-development-command-v1',invocation,sourceCommit,signature,closed:!uncertain,succeeded:false});throw error;
   }
  })();
  pending.add(promise);void promise.then(()=>pending.delete(promise),()=>pending.delete(promise));return promise;
 };
 const git=async args=>(await execute('git',args,{cwd:repository,maxBuffer:8*1024*1024},true)).stdout.trim();
 try{
  await assertOwner();
  await git(['merge-base','--is-ancestor',sourceCommit,'refs/remotes/origin/master']);
  await reusable.prepareBuildSource({repository,directory:source,sourceCommit,sourcePaths:['.'],owner:sourceOwner,
   mkdir:async file=>{await assertOwner();directory(file);},
   run:(command,args,settings)=>execute(command,args,settings,true),
   assertReusable:async receipt=>{await assertOwner();if(receipt)need(receipt.owner===sourceOwner&&previous?.closed===true&&previous.sourceCommit===receipt.sourceCommit,'Unknown source owner preserved');},
   assertInitializationClosed:async expected=>{
    await assertOwner();const receipts=fs.readdirSync(commands).map(name=>ownedJSON(path.join(commands,name)));
    for(const row of expected){const signature=digest(JSON.stringify(['git',row.args,row.cwd]));need(receipts.some(value=>value.kind==='aglit-native-development-command-v1'&&value.sourceCommit===sourceCommit&&value.signature===signature&&value.closed===true&&value.succeeded===true),'Unclosed source initialization preserved');}
   }});
  admittedSourceCommit=sourceCommit;
  save(stateFile,{kind:'aglit-native-development-source-state-v1',invocation,repository,source,sourceCommit,closed:false});
  if(install){
   const planner=require(path.join(source,'scripts/deploy/pipeline-host-dependencies.cjs'));
   const {desktopPath,frozenToolchainPath}=require('../deploy/store-controller-toolchain.cjs');
   const plan=planner.planHostDependencies(source,sourceCommit,dependencyRoot,undefined,{desktopStore:frozenToolchainPath(source,sourceCommit)===desktopPath});
   const {nativePackageManager}=require('./../deploy/native-package-manager.cjs'),pm=nativePackageManager('pnpm');
   const version=(await execute(pm.executable,[...pm.args,'--version'],{cwd:source,maxBuffer:4096},true)).stdout.trim();
   const pin=JSON.parse(fs.readFileSync(path.join(source,'package.json'),'utf8')).packageManager;
   need(typeof pin==='string'&&pin.split('+')[0]==='pnpm@'+version,'Frozen package-manager pin required');
   const store=path.join(cacheRoot,'shared','package-store');directory(store);
   const packages=require('../deploy/pipeline-package-store.cjs');
   const release=await packages.acquireStore({store,jobId:invocation,authorize:assertOwner,stopped:()=>false});
   try{
    await packages.assertCapacity(store);await assertOwner();plan.prepare();
    const importer=require(path.join(source,'scripts/deploy/pipeline-pnpm-import.cjs')),method=importer.packageImportMethod('host-app');
    await execute(pm.executable,[...pm.args,'install','--prefer-offline','--frozen-lockfile','--node-linker=isolated','--config.package-import-method='+method,'--store-dir',store,'--os',process.platform,'--cpu',process.arch,'--network-concurrency','4'],{cwd:plan.directory,env:{CI:'true'},heavy:true});
    plan.verify();plan.link();
    if(process.platform==='darwin'&&method==='clone')await importer.shareNativeDependencies({source,modules:path.dirname(plan.modules),store,revision:sourceCommit,jobId:invocation,run:(command,args,settings)=>execute(command,args,{...settings,heavy:true}),authorize:assertOwner,stopped:()=>false});
    plan.verify();plan.verifyLink();await packages.assertCapacity(store);
   }finally{release();}
  }
  return await operation({source,sourceCommit,run:(command,args,settings)=>execute(command,args,{...settings,heavy:true}),assertOwner});
 }finally{
  await Promise.allSettled([...pending]);
  if(!uncertain){
   await assertOwner();save(stateFile,{kind:'aglit-native-development-source-state-v1',invocation,repository,source,sourceCommit:admittedSourceCommit||sourceCommit,closed:true});
   fs.closeSync(held);fs.unlinkSync(ownerFile);fs.rmdirSync(lock);
  }else fs.closeSync(held); // Unknown descendants retain their source and lock.
 }
}
module.exports={withFrozenHostDevelopmentSource};
