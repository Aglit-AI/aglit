'use strict';
// Preparation inputs are disposable job state, not a permanent source per commit.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function createLifecycle(options={}) {
 const pipeline=fs.realpathSync(options.pipelineRoot||path.join(os.homedir(),'.aglit-ai/pipelines'));
 const uid=process.getuid?.();
 function owned(p,directory=false){const s=fs.lstatSync(p);if(s.isSymbolicLink()||(directory?!s.isDirectory():!s.isFile())||(uid!==undefined&&s.uid!==uid))throw Error('Original owned preparation path required');return s;}
 const state=path.join(pipeline,'cache/mobile-preparations');fs.mkdirSync(state,{recursive:true,mode:0o700});
 if(fs.realpathSync(state)!==state)throw Error('Canonical preparation catalog required');owned(state,true);
 function read(file){const s=owned(file);if(s.size>16*1024**2)throw Error('Preparation record exceeded bound');return JSON.parse(fs.readFileSync(file,'utf8'));}
 function destination(output){if(!path.isAbsolute(output)||path.resolve(output)!==output||!output.startsWith(pipeline+path.sep)||output.startsWith(state+path.sep)||fs.realpathSync(path.dirname(output))!==path.dirname(output))throw Error('Canonical generated output below Pipeline required');}
 function catalog(kind){if(!['development-ios','development-android','staging-ios','staging-android'].includes(kind))throw Error('Closed preparation kind required');const p=path.join(state,kind);fs.mkdirSync(p,{mode:0o700,recursive:true});owned(p,true);if(fs.realpathSync(p)!==p)throw Error('Aliased preparation catalog');return p;}
 function id(output){return hash(Buffer.from(output));}
 function write(file,value){const temp=file+'.'+process.pid+'.tmp';fs.writeFileSync(temp,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
 function locked(kind,fn){const dir=catalog(kind),lock=path.join(dir,'.lock');fs.mkdirSync(lock,{mode:0o700});try{return fn(dir);}finally{fs.rmdirSync(lock);}}
 const generated=(parent,name)=>name==='node_modules'||['.nx','.expo','.gradle'].includes(name)||(['.cxx','build'].includes(name)&&path.basename(parent)==='app'&&path.basename(path.dirname(parent))==='android')||(['Pods','build','DerivedData'].includes(name)&&['ios','android'].includes(path.basename(parent)))||(name==='target'&&fs.existsSync(path.join(parent,'Cargo.toml')));
 const androidBuildOutputs=new Set([
  'packages/mobile-app/android/local.properties',
  'packages/mobile-app/android/build/generated/autolinking/autolinking.json',
  'packages/mobile-app/android/build/generated/autolinking/package.json.sha',
 ]);
 function sourceIdentity(output,originalGenerated){const root=path.join(output,'source');if(!fs.existsSync(root))return null;owned(root,true);const rows=[];let bytes=0;
  const androidPreparation=path.dirname(output)===path.join(pipeline,'mobile-staging-android');
  function visit(p){if(rows.length>50000)throw Error('Source inventory bound exceeded');const rel=path.relative(root,p),s=fs.lstatSync(p);if(uid!==undefined&&s.uid!==uid)throw Error('Foreign preparation member');if(androidPreparation&&s.isFile()&&(androidBuildOutputs.has(rel)||/^scripts\/mobile\/__pycache__\/android_native_cache\.cpython-\d+(?:\.opt-[12])?\.pyc$/.test(rel)))return;if(originalGenerated?.has(rel)){if(!s.isFile()||s.isSymbolicLink())throw Error('Generated preparation role changed');const digest=originalGenerated.get(rel);if(digest!==null)rows.push([rel,s.mode,digest]);return;}if(s.isSymbolicLink()){rows.push([rel,'link',fs.readlinkSync(p)]);return;}if(s.isDirectory()){if(path.basename(p)==='.git')throw Error('Authored Git source is never disposable');for(const n of fs.readdirSync(p).sort())if(!generated(p,n))visit(path.join(p,n));return;}if(!s.isFile())throw Error('Unknown preparation source member');bytes+=s.size;if(bytes>8*1024**3)throw Error('Source hash budget exceeded');rows.push([rel,s.mode,hash(fs.readFileSync(p))]);}
  visit(root);return hash(Buffer.from(JSON.stringify(rows)));
 }
 const uploadJournal='pipeline-upload.json';
 const pipelinePreparationName=/^pipeline-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/;
 const slotName=/^slot-[012]$/,uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
 function consumerIds(r){
  const legacy=pipelinePreparationName.exec(path.basename(r.output));if(legacy)return legacy.slice(1);
  const c=r.pipelineConsumer;
  return slotName.test(path.basename(r.output))&&uuid.test(c?.run||'')&&uuid.test(c?.attempt||'')?[c.run,c.attempt]:null;
 }
 function snapshot(output,omitUploadJournal=false){owned(output,true);const payload=crypto.createHash('sha256');let count=0;
  function inspect(p){if(++count>200000)throw Error('Output inventory bound exceeded');const rel=path.relative(output,p),s=fs.lstatSync(p);if(s.isSymbolicLink()){payload.update(JSON.stringify([rel,'link',fs.readlinkSync(p)]));return;}if(s.isDirectory()){for(const n of fs.readdirSync(p).sort())inspect(path.join(p,n));return;}if(!s.isFile()||(uid!==undefined&&s.uid!==uid))throw Error('Unknown output member');if(!/\.log(?:[.-].*)?$/.test(p))payload.update(JSON.stringify([rel,s.dev,s.ino,s.mode,s.size,s.mtimeMs,s.ctimeMs]));}
  const entries=fs.readdirSync(output).sort().filter(name=>!omitUploadJournal||name!==uploadJournal);
  for(const n of entries)if(n!=='source')inspect(path.join(output,n));
  return {sourceSha256:sourceIdentity(output),entries,payloadIdentity:payload.digest('hex')};
 }
 function native(output){if(options.nativeInventory)return options.nativeInventory(output);
  const ps=cp.spawnSync('/bin/ps',['-ww','-axo','pid=,args='],{encoding:'utf8',timeout:15000,maxBuffer:16*1024**2});if(ps.status!==0||ps.stderr?.trim())throw Error('Native process inventory unavailable');if(ps.stdout.includes(output))return false;
  const opened=cp.spawnSync('/usr/sbin/lsof',['-nP','-Fpn'],{encoding:'utf8',timeout:60000,maxBuffer:16*1024**2});if(opened.status!==0||opened.stderr?.trim())return false;return !opened.stdout.split('\n').some(line=>line.startsWith('n')&&(line.slice(1)===output||line.slice(1).startsWith(output+path.sep)));
 }
 function pinned(output){if(options.isPinned)return options.isPinned(output);
  const repo=path.resolve(__dirname,'../../..'),controls=[path.join(pipeline,'execution.json'),path.join(os.homedir(),'.aglit-ai/package-cd/config.json')];const deploy=path.join(repo,'.deploy-state');if(fs.existsSync(deploy))for(const n of fs.readdirSync(deploy))if(n.endsWith('.json'))controls.push(path.join(deploy,n));
  const agents=path.join(os.homedir(),'Library/LaunchAgents');if(fs.existsSync(agents))for(const n of fs.readdirSync(agents))if(n.endsWith('.plist'))controls.push(path.join(agents,n));
  for(const file of controls){if(!fs.existsSync(file))continue;const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>2*1024**2)throw Error('Unknown preparation selection control');if(fs.readFileSync(file).includes(Buffer.from(output)))return true;}return false;
 }
 function records(dir,kind){return fs.readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).map(n=>{const file=path.join(dir,n),r=read(file);if(r.kind!=='aglit-mobile-preparation-v1'||r.pool!==kind||r.id!==n.slice(0,-5)||r.id!==id(r.output))throw Error('Unknown preparation custody');destination(r.output);return {file,r};});}

 const generatedConsumerPaths=["packages/mobile-app/on-device-computer/generated/local-ui-documents.ts", "packages/types/src/generated/desktop-api-types.ts", "packages/types/src/generated/tool-builder-input.ts", "packages/types/src/generated/public-api-types.ts", "packages/types/src/generated/docs-examples.ts", "packages/types/src/generated/runtime-api-types.ts", "packages/types/src/generated/deployment-control-api.ts", "packages/types/src/generated/tool-schemas.ts", "packages/types/src/generated/tool-ids.ts", "packages/types/src/generated/host-ios-bridge-client.ts", "packages/runtime-ui/src/generated/tool-client.ts", "packages/runtime-ui/src/generated/tool-interface-reference.ts", "packages/runtime-ui/src/generated/task-interface-reference.ts", "packages/runtime-ui/src/generated/output-schema-reference.ts", "packages/desktop-app/scripts/iphone/host-ios-bridge-contract.js", "packages/desktop-app/api/src/generated/tool-interface-reference.ts", "packages/desktop-app/api/src/generated/task-interface-reference.ts"];
 const archiveGeneratedPaths=[
  'packages/mobile-app/ios/.xcode.env.local',
  'packages/mobile-app/ios/AglitAI/Info.plist',
  'packages/mobile-app/ios/AglitAI/PrivacyInfo.xcprivacy',
  'packages/mobile-app/ios/AglitAI.xcodeproj/project.pbxproj',
  'packages/mobile-app/ios/NotificationService/Info.plist',
  'packages/mobile-app/ios/VoiceLiveActivity/Info.plist',
 ];
 const preparationPaths=[...generatedConsumerPaths,...archiveGeneratedPaths];
 const closedPid=pid=>{if(!Number.isSafeInteger(pid)||pid<2)return false;try{process.kill(pid,0);return false;}catch(error){return error.code==='ESRCH';}};
 function privateEvidence(file,json=true){
  const s=owned(file),stamp=x=>[x.dev,x.ino,x.size,x.mtimeMs,x.ctimeMs,x.mode,x.nlink].join(':');
  if(s.nlink!==1||s.mode&0o077||s.size<1||s.size>16*1024**2||fs.realpathSync(file)!==file)throw Error('Original private consumer evidence required');
  const bytes=fs.readFileSync(file);if(stamp(fs.lstatSync(file))!==stamp(s))throw Error('Consumer evidence changed');
  return {value:json?JSON.parse(bytes):undefined,bytes,sha256:hash(bytes),assertCurrent(){if(stamp(fs.lstatSync(file))!==stamp(s)||!fs.readFileSync(file).equals(bytes))throw Error('Consumer evidence changed');}};
 }
 function stagingRegistration(output){
  const receipt=privateEvidence(path.join(output,'staging-client.json')),v=receipt.value;
  if(v.kind!=='aglit-isolated-staging-client-v1'||v.platform!=='ios'||v.bundleId!=='ai.aglit.mobile.staging'||v.javascriptSource!=='frozen-commit'||!/^[a-f0-9]{40}$/.test(v.sourceCommit))throw Error('Original staging preparation identity required');
  return receipt;
 }
 function stagingPipelineOutput(r){
  return r.pool==='staging-ios'&&path.dirname(r.output)===path.join(pipeline,'mobile-staging-ios')&&!!consumerIds(r);
 }
 const completedPreparation=r=>r.status==='complete'||r.status==='consumer-trimmed'&&Number.isSafeInteger(r.completedAt)&&Number.isSafeInteger(r.sourceRetiredAt);
 function completedPublication(r){
  const consumer=consumerIds(r);
  if(!stagingPipelineOutput(r)||!completedPreparation(r)||!closedPid(r.ownerPid))throw Error('Original completed staging output required');
  const registration=stagingRegistration(r.output),build=privateEvidence(path.join(r.output,'staging-build.json'));
  const journal=privateEvidence(path.join(r.output,uploadJournal)),value=journal.value;
  const bytes=journal.bytes.toString('utf8'),ipa=build.value.ipa;
  const exports=['export','export-recovery'].map(directory=>path.join(r.output,directory,'AglitAI.ipa'));
  if(Object.keys(value).sort().join(',')!=='phase,run,sha256,source'||value.phase!=='internal-testflight-completed'||
     value.run!==consumer[0]||value.source!==registration.value.sourceCommit||value.source!==build.value.sourceCommit||
     build.value.kind!=='aglit-staging-ios-build-v1'||build.value.internalOnly!==true||build.value.bundleId!==registration.value.bundleId||
     String(build.value.build)!==String(registration.value.build)||!/^\d+$/.test(String(build.value.build))||
     !/^[a-f0-9]{64}$/.test(value.sha256)||value.sha256!==build.value.sha256||!Buffer.from(bytes).equals(journal.bytes)||
     !exports.includes(ipa)||fs.realpathSync(ipa)!==ipa||!owned(ipa).size)throw Error('Original completed TestFlight journal required');
  return {bytes,sha256:journal.sha256,assertCurrent(){
   registration.assertCurrent();build.assertCurrent();journal.assertCurrent();
   if(!closedPid(r.ownerPid))throw Error('Original staging producer changed');
  }};
 }
 function sealedStagingPreparation(r){
  if(r.pool!=='staging-ios'||r.status!=='prepared'||!closedPid(r.ownerPid)||
     path.dirname(r.output)!==path.join(pipeline,'mobile-staging-ios')||
     !fs.existsSync(path.join(r.output,'staging-build.json')))return false;
  try{
   owned(r.output,true);
   const registration=stagingRegistration(r.output),build=privateEvidence(path.join(r.output,'staging-build.json'));
   const value=build.value,ipa=value.ipa;
   const exports=['export','export-recovery'].map(directory=>path.join(r.output,directory,'AglitAI.ipa'));
   if(value.kind!=='aglit-staging-ios-build-v1'||value.sourceCommit!==registration.value.sourceCommit||
      value.bundleId!==registration.value.bundleId||!/^\d+$/.test(String(value.build))||String(value.build)!==String(registration.value.build)||
      value.internalOnly!==true||!exports.includes(ipa)||!/^[a-f0-9]{64}$/.test(value.sha256)||
      fs.realpathSync(ipa)!==ipa||!owned(ipa).size)return false;
   return true;
  }catch{return false;}
 }
 function originalGenerated(r){
  const receipt=stagingRegistration(r.output),v=receipt.value;
  if(r.generatedSource){
   const {receiptSha256,hashes}=r.generatedSource;
   if(receiptSha256!==receipt.sha256||!Array.isArray(hashes)||hashes.length!==preparationPaths.length||hashes.some(digest=>digest!==null&&!/^[a-f0-9]{64}$/.test(digest)))throw Error('Original generated source inventory required');
   return {receipt,originals:new Map(preparationPaths.map((name,i)=>[name,hashes[i]]))};
  }
  const repo=path.resolve(__dirname,'../../..'),git=args=>cp.execFileSync('git',args,{cwd:repo,env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'},timeout:15000,maxBuffer:8*1024**2,stdio:['ignore','pipe','pipe']});
  if(hash(git(['show',v.sourceCommit+':packages/mobile-app/scripts/prepare-staging-client.cjs']))!==v.preparationScriptSha256)throw Error('Original preparation script changed');
  const originals=new Map(generatedConsumerPaths.map(name=>[name,null]));
  for(const row of git(['ls-tree','-z',v.sourceCommit,'--',...generatedConsumerPaths]).toString('utf8').split('\0').filter(Boolean)){
   const match=/^[0-7]+ blob ([a-f0-9]{40})\t(.+)$/.exec(row);if(!match||!originals.has(match[2]))throw Error('Unknown generated consumer source');originals.set(match[2],hash(git(['cat-file','blob',match[1]])));
  }
  return {receipt,originals};
 }
 function consumerSnapshot(r){
  if(path.dirname(r.output)!==path.join(pipeline,'mobile-staging-ios')||JSON.stringify(fs.readdirSync(r.output).sort())!==JSON.stringify(['source','staging-client.json','staging.env']))throw Error('Only prearchive preparation failures may reconcile');
  const original=originalGenerated(r),first=snapshot(r.output);
  if(!r.snapshot||JSON.stringify(first.entries)!==JSON.stringify(r.snapshot.entries)||first.payloadIdentity!==r.snapshot.payloadIdentity||sourceIdentity(r.output,original.originals)!==r.snapshot.sourceSha256)throw Error('Non-generated preparation source changed');
  original.receipt.assertCurrent();return {first,registration:original.receipt};
 }
 function stagingIosBuild(key,script,pool='staging-ios'){
  if(pool==='staging-android')return key==='android/build'&&['build:apps:android','build:staging:android'].includes(script)||key==='android/build-staging'&&script==='build:staging:android';
  return (key==='staging-ios/build'||key==='ios/build-staging')&&script==='build:staging:ios'||(key==='ios/build'||key==='ios/build-apps')&&['build:apps:ios','build:staging:ios'].includes(script);
 }
 function failedExternalPipelineEvidence(r,run,attempt){
  const device=path.join(os.homedir(),'Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)/pipelines');
  const external=path.join(device,'external'),receipts=path.join(external,'receipts');
  if(!fs.existsSync(receipts))return;
  const names=fs.readdirSync(receipts);
  if(names.length>4096)throw Error('External consumer evidence inventory exceeded bound');
  let found;
  for(const name of names){
   if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.json$/.test(name))continue;
   const receiptId=name.slice(0,-5),directory=path.join(external,'commands',receiptId,attempt);
   const launchFile=path.join(directory,'launch.json');
   if(!fs.existsSync(launchFile))continue;
   const externalReceipt=privateEvidence(path.join(receipts,name)),row=externalReceipt.value;
   if(row.id!==receiptId||row.runId!==run||!stagingIosBuild(row.nodeKey,row.command,r.pool)||row.attemptDirectory!==directory||row.status!=='failed'||row.executionStarted!==true||row.closureConfirmed!==true||row.exitCode===0)continue;
   const launch=privateEvidence(launchFile),v=launch.value,receiptFile=path.join(directory,'receipt.json');
   if(v.runId!==run||v.sourceCommit!==row.sourceCommit||!/^[a-f0-9]{40}$/.test(v.sourceCommit)||v.script!==row.command||v.stateDirectory!==device||v.receiptPath!==receiptFile||v.logPath!==path.join(directory,'log.json')||typeof v.buildDirectory!=='string'||v.cwd!==path.join(v.buildDirectory,'packages/mobile-app')||typeof v.token!=='string'||!v.token||v.token!==row.token)continue;
   const source=path.relative(path.join(pipeline,'mobile-app'),v.buildDirectory);
   const sourcePattern=r.pool==='staging-android'?/^external-[a-f0-9]{32}\/branches\/android\/builds\/[^/]+\/reusable-v1\/source$/:/^external-[a-f0-9]{32}\/branches\/(?:staging-ios|ios)\/builds\/[^/]+\/reusable-v1\/source$/;
   if(!sourcePattern.test(source))continue;
   const receipt=privateEvidence(receiptFile),q=receipt.value;
   if(q.token!==v.token||q.status!=='failed'||q.closureConfirmed!==true||q.exitCode===0||(q.exitCode??null)!==(row.exitCode??null)||q.supervisorIdentity?.pid!==q.supervisorPid||!closedPid(q.supervisorPid))continue;
   if(found)throw Error('Ambiguous external preparation consumer');
   const assertCurrent=()=>{
    externalReceipt.assertCurrent();launch.assertCurrent();receipt.assertCurrent();
    if(!closedPid(r.ownerPid)||!closedPid(q.supervisorPid))throw Error('External consumer producer changed');
   };
   assertCurrent();
   found={sourceCommit:v.sourceCommit,assertCurrent,summary:{kind:'original-failed-closed-pipeline-consumer-v1',runId:run,attemptId:attempt,externalReceiptId:receiptId,sourceCommit:v.sourceCommit,launchSha256:launch.sha256,receiptSha256:receipt.sha256,externalReceiptSha256:externalReceipt.sha256}};
  }
  return found;
 }
 function failedPipelineEvidence(r){
  const consumer=consumerIds(r);
  if(!consumer||!closedPid(r.ownerPid))throw Error('Original preparation producer closure required');
  const [run,attempt]=consumer;
  const external=failedExternalPipelineEvidence(r,run,attempt);
  if(external)return external;
  const device=path.join(pipeline,'device'),commands=path.join(device,'commands'),names=fs.readdirSync(commands);if(names.length>512)throw Error('Consumer evidence inventory exceeded bound');
  let found;
  for(const name of names){
   if(!/^pipeline-[a-f0-9]{32}$/.test(name))continue;
   const directory=path.join(commands,name,run,attempt),file=path.join(directory,'launch.json');if(!fs.existsSync(file))continue;
   const launch=privateEvidence(file),v=launch.value,receiptFile=path.join(directory,'receipt.json');
   if(!['build:staging:ios','build:apps:ios'].includes(v.script)||v.runId!==run||v.stateDirectory!==device||v.receiptPath!==receiptFile||v.logPath!==path.join(directory,'log.json')||v.cwd!==path.join(v.buildDirectory,'packages/mobile-app')||typeof v.token!=='string'||!v.token||v.token.length>512)throw Error('Original staging consumer launch required');
   const branch=path.relative(path.join(pipeline,'mobile-app',name,'branches'),v.buildDirectory).split(path.sep)[0];
   if(!(v.script==='build:staging:ios'?['staging-ios','ios']:['ios']).includes(branch))throw Error('Original staging consumer branch required');
   const relative=path.relative(path.join(pipeline,'mobile-app',name,'branches',branch,'builds'),v.buildDirectory).split(path.sep);if(relative.length!==3||relative[1]!=='reusable-v1'||relative[2]!=='source'||relative[0]==='..')throw Error('Original reusable staging source required');
   const receipt=privateEvidence(receiptFile),q=receipt.value,runRecord=privateEvidence(path.join(device,'runs',name,run+'.json')),command=runRecord.value.commands?.find(x=>stagingIosBuild(x.key,v.script)),issued=command?.attempts?.find(x=>x.id===attempt);
   if(q.token!==v.token||q.status!=='failed'||q.closureConfirmed!==true||q.exitCode!==1||!q.supervisorIdentity||q.supervisorIdentity.pid!==q.supervisorPid||!closedPid(q.supervisorPid)||!issued||issued.token!==v.token||issued.status!=='failed'||issued.closureConfirmed!==true||issued.exitCode!==1||issued.supervisorPid!==q.supervisorPid||runRecord.value.sourceCommit!==v.sourceCommit)throw Error('Original failed closed staging consumer required');
   if(found)throw Error('Ambiguous preparation consumer');
   const assertCurrent=()=>{launch.assertCurrent();receipt.assertCurrent();runRecord.assertCurrent();if(!closedPid(r.ownerPid)||!closedPid(q.supervisorPid))throw Error('Consumer producer changed');};
   assertCurrent();found={sourceCommit:v.sourceCommit,assertCurrent,summary:{kind:'original-failed-closed-pipeline-consumer-v1',runId:run,attemptId:attempt,pipelineId:name,sourceCommit:v.sourceCommit,launchSha256:launch.sha256,receiptSha256:receipt.sha256,runSha256:runRecord.sha256}};
  }
  if(!found)throw Error('Original failed staging consumer unavailable');return found;
 }
 function trimClosedConsumer(record,evidence){
  const r=record.value;
  if(path.dirname(r.output)!==path.join(pipeline,'mobile-staging-ios')||JSON.stringify(fs.readdirSync(r.output).sort())!==JSON.stringify(['source','staging-client.json','staging.env']))return false;
  const registration=stagingRegistration(r.output);
  if(registration.value.sourceCommit!==evidence.sourceCommit||fs.realpathSync(r.output)!==r.output||pinned(r.output)||!native(r.output))return false;
  const paths=['source/node_modules','source/packages/mobile-app/node_modules','source/packages/mobile-app/ios/Pods'];
  const directories=paths.map(relative=>path.join(r.output,relative)).filter(file=>fs.existsSync(file));
  for(const file of directories){owned(file,true);if(fs.realpathSync(file)!==file)return false;}
  record.assertCurrent();evidence.assertCurrent();registration.assertCurrent();
  if(!native(r.output)||pinned(r.output))return false;
  for(const file of directories)fs.rmSync(file,{recursive:true});
  return true;
 }
 function androidRegistration(output){
  const receipt=privateEvidence(path.join(output,'staging-client.json')),v=receipt.value;
  if(v.kind!=='aglit-isolated-staging-client-v1'||v.platform!=='android'||v.bundleId!=='ai.aglit.mobile.staging'||v.javascriptSource!=='frozen-commit'||!/^[a-f0-9]{40}$/.test(v.sourceCommit))throw Error('Original Android preparation identity required');
  return receipt;
 }
 function reconcileAndroidConsumers(dir,kind){
  for(const {file,r}of records(dir,kind)){
   if(r.status!=='prepared'||path.dirname(r.output)!==path.join(pipeline,'mobile-staging-android')||!fs.existsSync(path.join(r.output,'source')))continue;
   try{
    const consumer=consumerIds(r);
    if(!consumer||!closedPid(r.ownerPid)||!r.snapshot||!r.generatedSource)continue;
    const record=privateEvidence(file),registration=androidRegistration(r.output),environment=privateEvidence(path.join(r.output,'staging.env'),false);
    const {receiptSha256,environmentSha256,hashes}=r.generatedSource;
    if(receiptSha256!==registration.sha256||environmentSha256!==environment.sha256||!Array.isArray(hashes)||hashes.length!==generatedConsumerPaths.length||hashes.some(digest=>digest!==null&&!/^[a-f0-9]{64}$/.test(digest)))continue;
    const evidence=failedExternalPipelineEvidence(r,...consumer);
    if(!evidence||evidence.sourceCommit!==registration.value.sourceCommit)continue;
    const originals=new Map(generatedConsumerPaths.map((name,i)=>[name,hashes[i]]));
    const unchanged=()=>sourceIdentity(r.output,originals)===r.snapshot.sourceSha256;
    const products=path.join(r.output,'source/packages/mobile-app/android/app/build/outputs');
    const packaged=()=>['apk','bundle'].some(directory=>fs.existsSync(path.join(products,directory)));
    if(packaged()||!unchanged()||pinned(r.output)||!native(r.output))continue;
    record.assertCurrent();registration.assertCurrent();environment.assertCurrent();evidence.assertCurrent();
    if(packaged()||!unchanged()||!native(r.output)||pinned(r.output))continue;
    // Only the unchanged frozen source is disposable. Signed APKs, build
    // receipts and any other output remain under their original custody.
    fs.rmSync(path.join(r.output,'source'),{recursive:true});
    write(file,{...r,status:'consumer-trimmed',consumerFailure:evidence.summary,sourceRetiredAt:Date.now()});
   }catch{/* Missing, changed, active or unknown consumer evidence preserves source. */}
  }
 }
 function reconcileConsumers(dir,kind){
  if(kind==='staging-android'&&process.platform==='darwin')return reconcileAndroidConsumers(dir,kind);
  if(kind!=='staging-ios'||process.platform!=='darwin')return;
  for(const {file,r}of records(dir,kind)){
   if(r.status!=='prepared'||!fs.existsSync(r.output))continue;
   try{
    const record=privateEvidence(file),evidence=failedPipelineEvidence(r);
    let admitted;
    try{admitted=consumerSnapshot(r);}catch{
     // Older or changed preparations can still shed known generated dependencies.
     if(trimClosedConsumer(record,evidence))write(file,{...r,status:'consumer-trimmed',consumerFailure:evidence.summary});
     continue;
    }
    if(admitted.registration.value.sourceCommit!==evidence.sourceCommit||pinned(r.output)||!native(r.output))continue;
    record.assertCurrent();evidence.assertCurrent();admitted.registration.assertCurrent();
    if(!native(r.output)||pinned(r.output)||JSON.stringify(snapshot(r.output))!==JSON.stringify(admitted.first))continue;
    record.assertCurrent();evidence.assertCurrent();
    write(file,{...r,status:'consumer-failed',preparedSnapshot:r.snapshot,snapshot:admitted.first,consumerFailure:evidence.summary});
   }catch{/* Unknown, changed, active and non-generated work keeps its original custody. */}
  }
 }
 function failConsumer(output,kind){destination(output);if(kind!=='staging-ios')return {preserved:true};return locked(kind,dir=>{
  const file=path.join(dir,id(output)+'.json');if(!fs.existsSync(file))return {preserved:true};const record=privateEvidence(file),r=record.value;
  if(r.output!==output||r.pool!==kind||r.status!=='prepared'||r.ownerPid!==process.pid)return {preserved:true};
  const admitted=consumerSnapshot(r);if(pinned(output)||!native(output))return {preserved:true};
  record.assertCurrent();admitted.registration.assertCurrent();if(!native(output)||pinned(output)||JSON.stringify(snapshot(output))!==JSON.stringify(admitted.first))return {preserved:true};record.assertCurrent();
  write(file,{...r,status:'consumer-failed',preparedSnapshot:r.snapshot,snapshot:admitted.first,consumerFailure:{kind:'original-preparation-owner-failed-consumer-v1',ownerPid:process.pid}});return {consumerFailureRecorded:true};
 });}

 function trimCompletedDependencies(file,r,retireSource=false){
  // Publication can remain pending after a successful export. Its signed
  // archive needs custody; the closed preparation's dependencies do not.
  if(r.pool!=='staging-ios'||!completedPreparation(r)||!r.snapshot||!closedPid(r.ownerPid)||
     path.dirname(r.output)!==path.join(pipeline,'mobile-staging-ios'))return;
  const source=path.join(r.output,'source');if(!fs.existsSync(source))return;
  const record=privateEvidence(file),registration=stagingRegistration(r.output),build=privateEvidence(path.join(r.output,'staging-build.json'));
  if(build.value.kind!=='aglit-staging-ios-build-v1'||build.value.sourceCommit!==registration.value.sourceCommit||
     build.value.bundleId!==registration.value.bundleId||String(build.value.build)!==String(registration.value.build)||
     build.value.internalOnly!==true||!r.snapshot.entries.includes('staging-build.json'))return;
  const paths=(retireSource?[source]:['node_modules','packages/mobile-app/node_modules','packages/mobile-app/ios/Pods'].map(p=>path.join(source,p))).filter(p=>fs.existsSync(p));
  if(!paths.length)return;
  for(const p of paths){owned(p,true);if(fs.realpathSync(p)!==p)return {disposition:'preserved',reason:'aliased-dependency'};}
  if(pinned(r.output))return {disposition:'preserved',reason:'selected-output'};
  if(!native(r.output))return {disposition:'preserved',reason:'native-reference-or-unavailable-inventory'};
  // Signed products stay in their original output. Later upload/archive metadata
  // does not pin preparation inputs; the frozen source itself still must match.
  if(sourceIdentity(r.output)!==r.snapshot.sourceSha256)return {disposition:'preserved',reason:'changed-source'};
  record.assertCurrent();registration.assertCurrent();build.assertCurrent();
  if(pinned(r.output)||!native(r.output)||sourceIdentity(r.output)!==r.snapshot.sourceSha256)return {disposition:'preserved',reason:'consumer-changed'};
  for(const p of paths)fs.rmSync(p,{recursive:true});
  // Dependencies are excluded from source identity: no receipt or source
  // snapshot is rewritten to hide a changed authored file or signed output.
  if(retireSource){r.status='consumer-trimmed';r.sourceRetiredAt=Date.now();write(file,r);}
  return {disposition:retireSource?'retired-source':'retired-dependencies',paths};
 }
 function retireTrimmedAndroidSlot(dir,file,r){
  if(r.status!=='consumer-trimmed'||r.completedAt!==undefined||!Number.isSafeInteger(r.sourceRetiredAt)||
     path.dirname(r.output)!==path.join(pipeline,'mobile-staging-android')||!slotName.test(path.basename(r.output))||
     !fs.existsSync(r.output))return false;
  owned(r.output,true);
  if(JSON.stringify(fs.readdirSync(r.output).sort())!==JSON.stringify(['staging-client.json','staging.env']))return false;
  const record=privateEvidence(file),registration=androidRegistration(r.output),environment=privateEvidence(path.join(r.output,'staging.env'),false);
  const consumer=consumerIds(r),evidence=consumer&&failedExternalPipelineEvidence(r,...consumer);
  if(!evidence||evidence.sourceCommit!==registration.value.sourceCommit||
     JSON.stringify(evidence.summary)!==JSON.stringify(r.consumerFailure)||
     r.generatedSource?.receiptSha256!==registration.sha256||r.generatedSource.environmentSha256!==environment.sha256||
     pinned(r.output)||!native(r.output))return false;
  const history=path.join(dir,'retired-receipts');
  fs.mkdirSync(history,{recursive:true,mode:0o700});
  owned(history,true);
  if(fs.realpathSync(history)!==history)throw Error('Canonical retired preparation receipts required');
  const retiredAt=Date.now(),archived=path.join(history,r.id+'-'+retiredAt+'-preparation');
  if(fs.existsSync(archived))return false;
  record.assertCurrent();registration.assertCurrent();environment.assertCurrent();evidence.assertCurrent();
  if(pinned(r.output)||!native(r.output)||JSON.stringify(fs.readdirSync(r.output).sort())!==JSON.stringify(['staging-client.json','staging.env']))return false;
  fs.renameSync(r.output,archived);
  try{write(file,{...r,status:'retired',retiredAt,archivedPreparation:archived});}
  catch(error){fs.renameSync(archived,r.output);throw error;}
  return true;
 }
 function retire(dir,kind){
  reconcileConsumers(dir,kind);
  const result=[];
  if(kind==='staging-android')for(const {file,r}of records(dir,kind)){
   try{
    if(retireTrimmedAndroidSlot(dir,file,r)){result.push(r.output);continue;}
    // A failed preparation can close before creating its reserved slot at all.
    if(r.status!=='preparation-failed'||r.snapshot!==null||!closedPid(r.ownerPid)||
       path.dirname(r.output)!==path.join(pipeline,'mobile-staging-android')||!slotName.test(path.basename(r.output))||
       fs.lstatSync(r.output,{throwIfNoEntry:false}))continue;
    const record=privateEvidence(file),consumer=consumerIds(r),evidence=consumer&&failedExternalPipelineEvidence(r,...consumer);
    if(!evidence)continue;
    record.assertCurrent();evidence.assertCurrent();
    if(fs.lstatSync(r.output,{throwIfNoEntry:false}))continue;
    write(file,{...r,status:'retired',retiredAt:Date.now(),consumerFailure:evidence.summary});
    result.push(r.output);
   }
   catch{/* Closed metadata remains protected if custody cannot be proven. */}
  }
  const all=records(dir,kind);
  for(const {file,r}of all)if(fs.existsSync(r.output))try{
   const result=trimCompletedDependencies(file,r);
   if(result)console.log(JSON.stringify({kind:'aglit-mobile-preparation-dependencies-v1',output:r.output,...result}));
  }catch(error){console.error('Completed preparation dependencies preserved: '+error.message);}
  const complete=all.filter(x=>completedPreparation(x.r)&&fs.existsSync(x.r.output)).sort((a,b)=>b.r.completedAt-a.r.completedAt);
  // Bound preparation sources independently of signed archives and upload custody.
  // Keep the two newest completed sources; an unchanged older source is disposable.
  for(const {file,r}of complete.filter(x=>fs.existsSync(path.join(x.r.output,'source'))).slice(2))try{
   const result=trimCompletedDependencies(file,r,true);
   if(result)console.log(JSON.stringify({kind:'aglit-mobile-preparation-source-v1',output:r.output,...result}));
  }catch(error){console.error('Completed preparation source preserved: '+error.message);}
  const publications=new Map(),keep=new Set();let otherComplete=0;
  for(const {r}of complete){
   if(stagingPipelineOutput(r)){
    try{
     const publication=completedPublication(r);
     if(publications.size<2)keep.add(r.id);
     publications.set(r.id,publication);
    }catch{keep.add(r.id);/* An unconfirmed export cannot displace a verified rollback. */}
   }else if(otherComplete++<2)keep.add(r.id);
  }
  for(const {file,r}of all){if(!fs.existsSync(r.output)||keep.has(r.id)||!(completedPreparation(r)||['preparation-failed','consumer-failed'].includes(r.status))||!r.snapshot)continue;
   try{
    let consumer,original,failureRecord;
    if(r.status==='consumer-failed'){
     if(!closedPid(r.ownerPid)||!['original-failed-closed-pipeline-consumer-v1','original-preparation-owner-failed-consumer-v1'].includes(r.consumerFailure?.kind))continue;
     failureRecord=privateEvidence(file);if(JSON.stringify(failureRecord.value)!==JSON.stringify(r))continue;
     consumer=failedPipelineEvidence(r);original=consumerSnapshot({...r,snapshot:r.preparedSnapshot});
     if(original.registration.value.sourceCommit!==consumer.sourceCommit)continue;
     if(r.consumerFailure.kind==='original-failed-closed-pipeline-consumer-v1'&&JSON.stringify(r.consumerFailure)!==JSON.stringify(consumer.summary))continue;
     if(r.consumerFailure.kind==='original-preparation-owner-failed-consumer-v1'&&r.consumerFailure.ownerPid!==r.ownerPid)continue;
    }
    if(pinned(r.output)||!native(r.output))continue;
    const publication=publications.get(r.id);
    const omitUploadJournal=!!publication&&!r.snapshot.entries.includes(uploadJournal);
    const first=snapshot(r.output,omitUploadJournal);
    const expected=r.sourceRetiredAt&&!fs.existsSync(path.join(r.output,'source'))?{...r.snapshot,sourceSha256:null,entries:r.snapshot.entries.filter(name=>name!=='source')}:r.snapshot;
    if(JSON.stringify(first)!==JSON.stringify(expected))continue;
    if(!native(r.output)||pinned(r.output)||JSON.stringify(snapshot(r.output,omitUploadJournal))!==JSON.stringify(first))continue;
    consumer?.assertCurrent();original?.registration.assertCurrent();failureRecord?.assertCurrent();if(r.status==='consumer-failed'&&!closedPid(r.ownerPid))continue;
    const retained=publication?{...r,publicationJournal:{bytes:publication.bytes,sha256:publication.sha256}}:r;
    if(publication){publication.assertCurrent();write(file,retained);}
    fs.rmSync(r.output,{recursive:true});write(file,{...retained,status:'retired',retiredAt:Date.now()});result.push(r.output);}catch{/* Changed, unknown and active preparations retain custody. */}
  }return result;
 }
 function begin(output,kind){destination(output);return locked(kind,dir=>{retire(dir,kind);const rows=records(dir,kind),materialized=rows.filter(({r})=>{
  // Trimming dependencies can leave the entire frozen source behind. Keep that
  // payload in the capacity count until its original owner actually retires it.
  if(r.status==='consumer-trimmed')return fs.existsSync(path.join(r.output,'source'));
  // Failed inputs that could not be retired still consume a preparation slot.
  // A closed PID alone must not admit unbounded replacement source copies.
  // A legacy export may have written its signed build receipt before recording
  // completion in the preparation catalog. Preserve the archive and upload journal.
  if(sealedStagingPreparation(r))return false;
  return fs.existsSync(r.output)||['preparing','prepared'].includes(r.status);
 });if(materialized.length>=3)throw Error('Mobile preparation pool is full: reconcile its current/rollback/pending inputs before allocating another source');if(fs.existsSync(output))throw Error('Existing preparation must be reused or reconciled, never overwritten');const file=path.join(dir,id(output)+'.json');let pipelineConsumer;
  if(slotName.test(path.basename(output))){
   const run=process.env.AGLIT_PIPELINE_RUN_ID,attempt=path.basename(path.dirname(process.env.AGLIT_PIPELINE_RESULT_FILE||''));
   if(!['staging-ios','staging-android'].includes(kind)||path.dirname(output)!==path.join(pipeline,'mobile-'+kind)||!uuid.test(run||'')||!uuid.test(attempt))throw Error('Original reusable Pipeline slot context required');
   pipelineConsumer={run,attempt};
  }
  if(fs.existsSync(file)){
   const previous=read(file);
   if(!pipelineConsumer||previous.status!=='retired'||previous.output!==output)throw Error('An original preparation record already owns this output');
   const history=path.join(dir,'retired-receipts');fs.mkdirSync(history,{recursive:true,mode:0o700});owned(history,true);
   if(fs.realpathSync(history)!==history)throw Error('Canonical retired preparation receipts required');
   fs.writeFileSync(path.join(history,id(output)+'-'+previous.retiredAt+'.json'),JSON.stringify(previous)+'\n',{flag:'wx',mode:0o600});
  }
  const r={kind:'aglit-mobile-preparation-v1',pool:kind,id:id(output),output,status:'preparing',createdAt:Date.now(),ownerPid:process.pid,...(pipelineConsumer?{pipelineConsumer}:{})};write(file,r);return {file,r};});}
 function pipelineOutput(kind){
  if(!['staging-ios','staging-android'].includes(kind))throw Error('Staging Pipeline pool required');
  const parent=path.join(pipeline,'mobile-'+kind);fs.mkdirSync(parent,{recursive:true,mode:0o700});owned(parent,true);
  if(fs.realpathSync(parent)!==parent)throw Error('Canonical Pipeline preparation parent required');
  return locked(kind,dir=>{
   retire(dir,kind);
   for(let i=0;i<3;i++){
    const output=path.join(parent,'slot-'+i),file=path.join(dir,id(output)+'.json');
    if(!fs.existsSync(output)&&(!fs.existsSync(file)||read(file).status==='retired'))return output;
   }
   throw Error('All reusable mobile preparation slots are retained: reconcile current/rollback/pending custody');
  });
 }
 function prepared(handle,status){return locked(handle.r.pool,()=>{
  const r=read(handle.file);if(r.ownerPid!==process.pid||r.status!=='preparing')throw Error('Original preparation owner required');
  let generatedSource;
  if(status==='prepared'&&['staging-ios','staging-android'].includes(r.pool)){
   const receipt=r.pool==='staging-ios'?stagingRegistration(r.output):androidRegistration(r.output);
   const paths=r.pool==='staging-ios'?preparationPaths:generatedConsumerPaths;
   const hashes=paths.map(name=>{
    const file=path.join(r.output,'source',name);
    if(!fs.existsSync(file))return null;
    owned(file);return hash(fs.readFileSync(file));
   });
   generatedSource={receiptSha256:receipt.sha256,hashes};
   if(r.pool==='staging-android')generatedSource.environmentSha256=privateEvidence(path.join(r.output,'staging.env'),false).sha256;
  }
  write(handle.file,{...r,status,generatedSource,snapshot:fs.existsSync(r.output)?snapshot(r.output):null});
 });}
 async function withPreparation(output,kind,fn){const handle=begin(output,kind);try{const value=await fn();prepared(handle,'prepared');return value;}catch(error){try{prepared(handle,'preparation-failed');}catch{}throw error;}}
 function complete(output){destination(output);for(const kind of ['development-ios','development-android','staging-ios','staging-android']){const dir=catalog(kind),file=path.join(dir,id(output)+'.json');if(!fs.existsSync(file))continue;return locked(kind,()=>{const r=read(file);if(r.output!==output||!['prepared','complete'].includes(r.status))throw Error('Original prepared input required');write(file,{...r,status:'complete',completedAt:Math.max(Date.now(),...records(dir,kind).map(x=>(x.r.completedAt||0)+1)),snapshot:snapshot(output)});return {retired:retire(dir,kind),boundedPool:kind};});}return {legacyOutputPreserved:true};}
 return {withPreparation,complete,begin,failConsumer,pipelineOutput,retire:kind=>locked(kind,dir=>retire(dir,kind))};
}
function completeDevelopmentPreparation(output,appPath) {
 if(process.platform!=='darwin')throw Error('Verify a signed development app on its macOS build host');
 const root=fs.realpathSync(output),app=fs.realpathSync(appPath);
 if(root!==output||!app.startsWith(root+path.sep)||!app.endsWith('.app'))throw Error('Original app inside its preparation output required');
 const file=path.join(root,'development-client.json'),st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.size>1024**2||st.uid!==process.getuid())throw Error('Original development preparation required');
 const receipt=JSON.parse(fs.readFileSync(file,'utf8'));
 if(receipt.kind!=='aglit-isolated-ios-development-client-v1'||receipt.bundleId!=='ai.aglit.mobile.dev')throw Error('Separate native Dev identity required');
 const identity=require('../../../scripts/mobile/ios-scene-lifecycle.cjs').validateArchive({appPath:app,expectedBundleId:receipt.bundleId,expectedBuild:receipt.build,expectedVersion:receipt.version,kind:'development'});
 cp.execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',app],{stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:1024**2});
 return {identity,...createLifecycle().complete(output)};
}
module.exports={createLifecycle,completeDevelopmentPreparation};
if(require.main===module){const[action,output,flag,app,...extra]=process.argv.slice(2);if(action!=='complete-development'||flag!=='--app'||!app||extra.length)throw Error('Usage: mobile-preparation-lifecycle.cjs complete-development OUTPUT --app SIGNED_APP');console.log(JSON.stringify(completeDevelopmentPreparation(output,app)));}

