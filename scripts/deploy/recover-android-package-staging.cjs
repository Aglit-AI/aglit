'use strict';
// Finalize an original successful native command whose package staging failed.
// Does not compile, allocate versions, upload, accept QA, or rewrite old evidence.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const need=(ok,message)=>{if(!ok)throw Error(message);};
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function validateOriginal(o,{root,home,uid,source,version}){
 const release=path.join(home,'.aglit-ai/pipelines/release-artifacts');
 need(o.version===2&&o.action==='build'&&o.platform==='android'&&o.state==='build-attention','Original failed Android staging operation required');
 need(o.sourceRoot===root&&o.source===source&&o.marketingVersion===version,'Original native source and version differ');
 need(o.outputDirectory===path.join(release,'android/current')&&o.artifact===path.join(o.outputDirectory,'app-release.aab')&&o.stateFile===path.join(root,'.deploy-state/mobile-app-android-package.json'),'Original release paths differ');
 need(o.previousReceiptSha256===null&&o.selectedReceiptPublished===false&&!o.selectedReceiptSha256,'Recovery cannot replace a selected package receipt');
 need(o.bundleNativeOwner?.uid===uid&&o.bundleNativeOwner?.pid===o.owner?.pid&&o.owner?.platform==='darwin','Original device operator differs');
 need(o.ownedNativeCommandGroupsClosed===true&&Array.isArray(o.nativeChildren)&&o.nativeChildren.length===1&&o.nativeChildren.every(c=>Number.isSafeInteger(c.pid)&&c.pid>1&&c.isolatedProcessGroup===true&&c.exitCode===0&&c.groupAbsent===true&&Number.isFinite(Date.parse(c.exitedAt))),'Original native command did not succeed and close');
 const start=Date.parse(o.createdAt),end=Date.parse(o.finishedAt);
 need(Number.isFinite(start)&&Number.isFinite(end)&&start<end&&end<=Date.now()&&o.nativeChildren.every(c=>Date.parse(c.startedAt)>=start&&Date.parse(c.exitedAt)>=Date.parse(c.startedAt)&&Date.parse(c.exitedAt)<=end),'Original native operation timing differs');
 return o;
}
function absent(pid){
 need(Number.isSafeInteger(pid)&&pid>1,'Original process identity unavailable');
 try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')return;throw e;}
 throw Error('Original producer remains live');
}
function canonicalDirectory(p){
 need(path.isAbsolute(p)&&path.normalize(p)===p&&fs.realpathSync(p)===p,'Canonical original directory required');
 const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&!(s.mode&0o022),'Original operator directory required');
}
async function inspect(options){
 need(process.platform==='darwin','Original macOS Android production device required');
 const {root,operation,artifact,sha256}=options,home=os.homedir();
 canonicalDirectory(root);canonicalDirectory(home);
 const release=path.join(home,'.aglit-ai/pipelines/release-artifacts');
 const opRoot=path.join(release,'.package-operations');
 need(path.dirname(path.dirname(operation))===opRoot&&/^[a-f0-9-]{36}$/.test(path.basename(path.dirname(operation)))&&path.basename(operation)==='operation.json','Exact original operation path required');
 const retained=path.join(release,'android/retained');
 const relative=path.relative(retained,artifact);
 need(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative)&&path.basename(artifact)==='app-release.aab','Original retained Android artifact required');
 need(/^[a-f0-9]{64}$/.test(sha256||''),'Operator-verified retained artifact hash required');
 const git=(...args)=>execFileSync('git',['-c','core.fsmonitor=false','-C',root,...args],{encoding:'utf8',timeout:15000,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1'}}).trim();
 const source=git('rev-parse','HEAD');need(/^[a-f0-9]{40}$/.test(source)&&!git('status','--porcelain','--untracked-files=no'),'Unchanged original committed source required');
 const custody=require(path.join(root,'packages/mobile-app/scripts/package-receipt-custody.cjs'));
 const held=custody.read(operation);need(held,'Original operation missing');
 const o=JSON.parse(held.bytes);
 const version=require(path.join(root,'scripts/deploy/mobile-release-version.cjs')).admittedMobileVersion(root,source,'android');
 validateOriginal(o,{root,home,uid:process.getuid(),source,version});
 absent(o.owner.pid);
 for(const c of o.nativeChildren){
  absent(c.pid);
  try{process.kill(-c.pid,0);throw Error('Original native command group remains live');}catch(e){if(e.code!=='ESRCH')throw e;}
 }
 need(!custody.read(o.stateFile),'Selected receipt now exists; preserve both candidates');
 if(fs.existsSync(o.outputDirectory)){
  canonicalDirectory(o.outputDirectory);
  need(fs.readdirSync(o.outputDirectory).length===0,'Release staging contains output; no replacement permitted');
 }else{
  need(!fs.lstatSync(o.outputDirectory,{throwIfNoEntry:false}),'Release staging link is unavailable');
  canonicalDirectory(path.dirname(o.outputDirectory));
 }
 need(await custody.digestArtifact(artifact)===sha256,'Retained signed artifact hash differs');
 const identity=require(path.join(root,'packages/mobile-app/scripts/android-package-identity.cjs')).readAndroidIdentity(artifact);
 need(identity.version===version,'Signed artifact differs from original admitted version');
 const plan={kind:'aglit-android-staging-recovery-v1',source,version,build:identity.build,artifactSha256:sha256,originalOperation:operation,originalOperationSha256:held.sha256,retainedArtifact:artifact,outputDirectory:o.outputDirectory,outputArtifact:o.artifact,stateFile:o.stateFile};
 if(options.resumeRecovery){
  const prior=options.resumeRecovery;
  need(path.dirname(path.dirname(prior))===opRoot&&path.basename(prior)==='operation.json','Exact prior recovery operation required');
  const previous=custody.read(prior),proof=custody.read(path.join(path.dirname(prior),'staging-recovery.json'));
  const lock=custody.read(path.join(path.dirname(operation),'staging-recovery.lock'));
  need(previous&&proof&&lock,'Prior recovery evidence and lock required');
  const record=JSON.parse(previous.bytes),recovery=JSON.parse(proof.bytes),owner=JSON.parse(lock.bytes);
  need(record.action==='build'&&record.platform==='android'&&record.state==='build-attention'&&record.selectedReceiptPublished===false&&record.previousReceiptSha256===null&&record.nativeChildren?.length===0,'Only a failed staging-only recovery may resume');
  need(record.sourceRoot===root&&record.source===source&&record.marketingVersion===version&&record.artifact===o.artifact&&record.stateFile===o.stateFile&&record.bundleNativeOwner?.uid===process.getuid(),'Prior recovery identity differs');
  need(recovery.planSha256===hash(JSON.stringify(plan))&&recovery.nativeCompilationPerformed===false&&recovery.originalNativeOperationRetained===true&&recovery.originalOperation===operation&&recovery.originalOperationSha256===held.sha256&&owner.planSha256===recovery.planSha256&&owner.pid===record.owner?.pid,'Prior recovery plan or lock differs');
  absent(record.owner.pid);
  plan.previousRecovery={operation:prior,operationSha256:previous.sha256,proofSha256:proof.sha256,lockSha256:lock.sha256};
 }
 return {plan,planSha256:hash(JSON.stringify(plan)),custody,original:o,held,git};
}
function copyRetainedBundle(artifact,destination,io=fs){
  try{io.copyFileSync(artifact,destination,io.constants.COPYFILE_EXCL|io.constants.COPYFILE_FICLONE_FORCE);}
  catch(error){
   if(!['ENOSYS','ENOTSUP','EOPNOTSUPP'].includes(error.code))throw error;
   need(!io.lstatSync(destination,{throwIfNoEntry:false}),'Failed clone left output; preserve it');
   const space=io.statfsSync(path.dirname(destination),{bigint:true}),size=io.statSync(artifact,{bigint:true}).size;
   need(space.bavail*space.bsize>size+512n*1024n*1024n,'Insufficient space for verified ordinary staging copy');
   io.copyFileSync(artifact,destination,io.constants.COPYFILE_EXCL);
  }
}
async function recover(options){
 const before=await inspect(options);
 if(!options.apply)return {plan:before.plan,planSha256:before.planSha256,mutation:false};
 need(options.expectedPlan===before.planSha256,'Exact reviewed recovery plan required');
 // Exclusive recovery lock; an interrupted recovery is never silently replayed.
 const lock=path.join(path.dirname(options.operation),'staging-recovery.lock');
 if(options.resumeRecovery){
  const previous=before.plan.previousRecovery,held=before.custody.read(lock);
  need(held&&held.sha256===previous.lockSha256,'Original recovery lock changed');
  const archived=lock+'.retired-'+path.basename(path.dirname(options.resumeRecovery))+'.json';
  need(!fs.lstatSync(archived,{throwIfNoEntry:false}),'Prior lock archive already exists');
  fs.renameSync(lock,archived);
 }
 const fd=fs.openSync(lock,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY,0o600);
 fs.writeFileSync(fd,JSON.stringify({pid:process.pid,planSha256:before.planSha256}));fs.fsyncSync(fd);fs.closeSync(fd);
 const again=before;need(again.git('rev-parse','HEAD')===again.plan.source&&!again.git('status','--porcelain','--untracked-files=no'),'Recovery source changed');
 const {custody,plan,original:o}=again;
 const op=await custody.begin({action:'build',platform:'android',sourceRoot:options.root,source:plan.source,version:plan.version,outputDirectory:o.outputDirectory,artifact:o.artifact,stateFile:o.stateFile});
 const created=custody.read(op.evidence);
 need(created&&JSON.parse(created.bytes).previousReceiptSha256===null,'A selected receipt appeared; preserve the new operation');
 const evidence=path.join(path.dirname(op.evidence),'staging-recovery.json');
 fs.writeFileSync(evidence,JSON.stringify({...plan,planSha256:again.planSha256,recoveredAt:new Date().toISOString(),nativeCompilationPerformed:false,originalNativeOperationRetained:true}),{flag:'wx',mode:0o600});
 try{
  if(!fs.existsSync(o.outputDirectory))fs.mkdirSync(o.outputDirectory,{mode:0o700});
  canonicalDirectory(o.outputDirectory);
  // APFS clone avoids a second allocation of the large signed bundle.
  copyRetainedBundle(options.artifact,o.artifact);
  fs.chmodSync(o.artifact,0o600);
  need(await custody.digestArtifact(o.artifact)===plan.artifactSha256,'Staged artifact differs');
  const original=custody.read(options.operation);
  need(original&&original.sha256===again.held.sha256&&original.bytes.equals(again.held.bytes),'Original native operation changed');
  need(again.git('rev-parse','HEAD')===plan.source&&!again.git('status','--porcelain','--untracked-files=no'),'Original source changed during staging');
  await op.publish({source:plan.source,version:plan.version,platform:'android',directory:o.outputDirectory,artifact:o.artifact,sha256:plan.artifactSha256});
  op.finish(true);
 }catch(error){try{op.finish(false);}catch{}throw error;}
 // No native children are invented and no copied-native-output seal is issued.
 return {state:'staging-recovered',planSha256:again.planSha256,receipt:o.stateFile,evidence,originalOperationUnchanged:true,nativeCompilationPerformed:false,uploadPerformed:false};
}
async function main(){
 const args=process.argv.slice(2),options={};
 while(args.length){const a=args.shift();if(a==='--apply'){options.apply=true;continue;}const keys={'--source-root':'root','--operation':'operation','--artifact':'artifact','--sha256':'sha256','--expected-plan':'expectedPlan','--resume-recovery':'resumeRecovery'};need(keys[a]&&args.length,'Explicit recovery arguments required');need(options[keys[a]]===undefined,'Duplicate recovery argument');options[keys[a]]=args.shift();}
 for(const k of ['root','operation','artifact','sha256'])need(typeof options[k]==='string','Missing recovery '+k);
 console.log(JSON.stringify(await recover(options)));
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={validateOriginal,recover,copyRetainedBundle};
