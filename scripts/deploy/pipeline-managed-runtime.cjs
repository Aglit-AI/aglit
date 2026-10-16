'use strict';
// Direct, private Pipeline artifacts. No Git feed, native rebuild or bundle patch.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {artifactRoot}=require('./pipeline-build-workspace.cjs');
const {readAdmittedRelease}=require('./pipeline-release-admission.cjs');
const runtime=require('../../packages/desktop-app/api/src/services/deploy/runtime-release.cjs');
const ID=/^[A-Za-z0-9._-]{1,128}$/,SHA=/^[a-f0-9]{40}$/;
function releaseKey(config){
 const file=config.runtimeRelease?.signingKeyPath;
 if(typeof file!=='string'||!path.isAbsolute(file))throw Error('Pipeline runtime release key is not configured');
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16000||process.platform!=='win32'&&(stat.mode&0o077))throw Error('Protected Pipeline release key required');
 if(process.platform==='win32')require('../../packages/desktop-app/api/src/services/deploy/runtime-release-windows-custody.cjs').verify(path.dirname(file),path.dirname(file),{file});
 const key=crypto.createPrivateKey(fs.readFileSync(file));
 if(key.asymmetricKeyType!=='ed25519')throw Error('Pipeline release key must be Ed25519');
 return {file,publicKey:crypto.createPublicKey(key).export({type:'spki',format:'pem'}),keyId:runtime.sha(crypto.createPublicKey(key).export({type:'spki',format:'der'}))};
}
function expected(job){
 if(job.buildMode!=='managed-runtime'||!SHA.test(job.sha||'')||!ID.test(job.baselineReleaseId||'')||!SHA.test(job.baselineSource||'')||!['native','managed-shell'].includes(job.baselineBuildMode)||!/^[a-f0-9]{64}$/.test(job.baselineReceiptDigest||''))throw Error('Bound native baseline required');
}
async function readManagedRuntime(directory,job,platform,config){
 expected(job);
 const filename=path.join(directory,'receipt.json'),stat=fs.lstatSync(filename);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1048576||!fs.lstatSync(directory).isDirectory()||fs.lstatSync(directory).isSymbolicLink())throw Error('Unsafe runtime receipt');
 const bytes=fs.readFileSync(filename),receipt=JSON.parse(bytes);
 if(Object.keys(receipt).sort().join(',')!=='baseline,baselineBuildMode,baselineReceiptDigest,baselineReleaseId,baselineSource,payloads,sha,version'||receipt.version!==3||receipt.sha!==job.sha||receipt.baselineReleaseId!==job.baselineReleaseId||receipt.baselineSource!==job.baselineSource||receipt.baselineBuildMode!==job.baselineBuildMode||receipt.baselineReceiptDigest!==job.baselineReceiptDigest||
   job.receiptDigest&&runtime.sha(bytes)!==job.receiptDigest||!receipt.payloads||Object.keys(receipt.payloads).join(',')!==platform)throw Error('Runtime receipt binding mismatch');
 const p=receipt.payloads[platform],key=releaseKey(config);
 if(!p||Object.keys(p).sort().join(',')!=='archive,mode,sha256'||p.mode!=='runtime'||p.archive!==platform+'.runtime.gz'||!/^[a-f0-9]{64}$/.test(p.sha256||'')||receipt.baseline?.gitCommit!==job.baselineSource||receipt.baseline.runtimeReleaseKeyId!==key.keyId)throw Error('Runtime baseline or payload mismatch');
 const archive=path.join(directory,p.archive),inspected=await runtime.inspectArchive(archive,key.publicKey);
 if(inspected.archiveSha256!==p.sha256||runtime.sha(runtime.regularFile(archive))!==p.sha256||inspected.envelope.manifest.source!==job.sha)throw Error('Runtime archive source or digest mismatch');
 runtime.assertBaseline(inspected.envelope.manifest,receipt.baseline,platform==='mac'?'darwin':'win32',platform==='mac'?'arm64':'x64');
 return {archive,sha256:p.sha256,baseline:receipt.baseline,receiptDigest:runtime.sha(bytes)};
}
async function buildManagedRuntime({config,job,payload,outputs}){
 expected(job);
 const platform=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
 if(!platform||!path.isAbsolute(payload)||!path.isAbsolute(outputs)||fs.existsSync(payload))throw Error('Fresh native runtime build output required');
 const key=releaseKey(config),state=artifactRoot(config);
 const admitted=await readAdmittedRelease({stateDirectory:state,releaseId:job.baselineReleaseId,platform,source:job.baselineSource,parentReceiptDigest:job.baselineReceiptDigest,allowUnsignedWindows:platform==='win'&&config.allowUnsignedWindows===true,allowUnnotarizedManagedMac:platform==='mac'&&job.baselineBuildMode==='managed-shell'});
 const prepared=require('./shared-release-payload.cjs').prepareSharedReleasePayload({archive:admitted.archive,sha256:admitted.sha256,source:job.baselineSource,platform,allowUnsignedWindows:platform==='win'&&config.allowUnsignedWindows===true,allowUnnotarizedManagedMac:platform==='mac'&&job.baselineBuildMode==='managed-shell'});
 const parent=path.dirname(payload);fs.mkdirSync(parent,{recursive:true,mode:0o700});
 const stage=fs.mkdtempSync(path.join(parent,'.runtime-'));
 try{
  const baselineRoot=platform==='mac'?path.join(prepared.payload.sourceApp,'Contents/Resources/app.asar.unpacked'):path.join(prepared.payload.sourceApp,'resources/app.asar.unpacked');
  const info=JSON.parse(fs.readFileSync(path.join(baselineRoot,'dist-electron/desktop-app/build-info.json'),'utf8'));
  if(info.runtimeReleaseKeyId!==key.keyId||info.runtimeMinified!==true)throw Error('Build and deploy a native shell enrolled for Pipeline runtime updates first');
  const {execFileSync}=require('node:child_process');
  execFileSync('git',['merge-base','--is-ancestor',job.baselineSource,job.sha],{stdio:['ignore','pipe','pipe']});
  const changed=execFileSync('git',['diff','--name-only',job.baselineSource,job.sha],{encoding:'utf8'}).trim().split('\n').filter(Boolean);
  if(!require('../../packages/desktop-app/scripts/utils/runtime-source-compatibility.cjs').sourceChangesSupportRuntimeRelease(changed))throw Error('Native or dependency changes require a new native shell');
  const start=Date.now();
  await require('../../packages/desktop-app/scripts/build-runtime-release.cjs').buildRuntimeRelease({baselineRoot,output:path.join(stage,platform+'.runtime.gz'),signingKeyPath:key.file,workDirectory:path.join(outputs,'compiled-runtime')});
  const archive=path.join(stage,platform+'.runtime.gz');
  const receipt={version:3,sha:job.sha,baselineReleaseId:job.baselineReleaseId,baselineSource:job.baselineSource,baselineBuildMode:job.baselineBuildMode,baselineReceiptDigest:job.baselineReceiptDigest,baseline:info,payloads:{[platform]:{mode:'runtime',archive:platform+'.runtime.gz',sha256:runtime.sha(runtime.regularFile(archive))}}};
  fs.writeFileSync(path.join(stage,'receipt.json'),JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o444});
  fs.writeFileSync(path.join(stage,'.aglit-release-output.json'),JSON.stringify({kind:'pipeline-managed-runtime',source:job.sha})+'\n',{flag:'wx',mode:0o444});
  await readManagedRuntime(stage,job,platform,config);
  if(fs.existsSync(payload))throw Error('Runtime candidate appeared during sealing');
  fs.renameSync(stage,payload);
  console.log(JSON.stringify({pipelineRuntimeTiming:{jobId:job.id,phase:'compile-and-seal',elapsedMs:Date.now()-start,archiveBytes:fs.statSync(archive.replace(stage,payload)).size}}));
 }finally{prepared.dispose();if(fs.existsSync(stage))fs.rmSync(stage,{recursive:true,force:true});}
}
module.exports={releaseKey,readManagedRuntime,buildManagedRuntime};
if(require.main===module){
 (async()=>{
  const file=process.env.AGLIT_PIPELINE_RUNTIME_BUILD_INPUT,configFile=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
  if(!file||!configFile||!path.isAbsolute(file)||!path.isAbsolute(configFile))throw Error('Pipeline runtime build custody required');
  const input=JSON.parse(runtime.regularFile(file,32768)),config=JSON.parse(fs.readFileSync(configFile,'utf8'));
  if(Object.keys(input).sort().join(',')!=='job,outputs,payload'||input.job.id!==process.env.AGLIT_PIPELINE_BUILD_JOB_ID||input.job.sha!==process.env.AGLIT_DEPLOY_SOURCE_REVISION)throw Error('Runtime build job mismatch');
  await buildManagedRuntime({...input,config});
 })().catch(error=>{console.error(String(error.message));process.exitCode=1;});
}
