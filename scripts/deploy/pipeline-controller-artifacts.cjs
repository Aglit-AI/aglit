'use strict';
// A controller revision is a distinct artifact. It is never an application candidate.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {readCandidate,digestPath}=require('./pipeline-artifacts.cjs');
const service='electron/runtime-generation-supervisor.js';
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function cleanupFailedAssembly(output,owned){
 const ledger=output+'.failure-cleanup.json',result={version:1,createdAt:Date.now(),output,disposition:'preserved',reason:'unverified',freeBytesBefore:null,freeBytesAfter:null,netFreeBytes:null};
 let ledgerFd;
 try{
  ledgerFd=fs.openSync(ledger,'wx',0o600);fs.writeFileSync(ledgerFd,JSON.stringify(result,null,2));fs.fsyncSync(ledgerFd);
  const stat=fs.lstatSync(output);
  if(!stat.isDirectory()||stat.isSymbolicLink()||stat.dev!==owned.dev||stat.ino!==owned.ino||fs.realpathSync(output)!==owned.real)throw Error('Output ownership changed');
  if(fs.existsSync(path.join(output,'receipt.json')))throw Error('Output has a receipt');
  const processes=execFileSync('/bin/ps',['-axo','pid=,args='],{encoding:'utf8',timeout:10000,maxBuffer:8000000});
  if(processes.split('\n').some(line=>{const match=line.match(/^\s*(\d+)\s+(.*)$/);return match&&Number(match[1])!==process.pid&&match[2].includes(owned.real);}))throw Error('Output has a process reference');
  let references;
  try{references=execFileSync('/usr/sbin/lsof',['-nP','-Fpn'],{encoding:'utf8',timeout:10000,maxBuffer:16000000});}
  catch(error){if(error.status!==1||String(error.stderr||'').trim())throw Error('Native open-file inventory unavailable');references=String(error.stdout||'');}
  if(references.split('\n').some(line=>line.startsWith('n')&&(line.slice(1)===owned.real||line.slice(1).startsWith(owned.real+path.sep))))throw Error('Output has an open-file reference');
  // Synchronous build/signing calls have returned; revalidate immediately before removal.
  const current=fs.lstatSync(output);
  if(current.dev!==owned.dev||current.ino!==owned.ino||fs.realpathSync(output)!==owned.real||fs.existsSync(path.join(output,'receipt.json')))throw Error('Output changed during inspection');
  const parent=path.dirname(output),before=fs.statfsSync(parent,{bigint:true});
  result.freeBytesBefore=Number(before.bavail*before.bsize);
  fs.rmSync(output,{recursive:true,force:false});
  const after=fs.statfsSync(parent,{bigint:true});result.freeBytesAfter=Number(after.bavail*after.bsize);result.netFreeBytes=result.freeBytesAfter-result.freeBytesBefore;
  result.disposition='removed';result.reason='new-owned-unsealed-output-without-native-references';
 }catch(error){result.reason=String(error.message).slice(0,300);}
 // The interval includes concurrent writes and APFS sharing; it is not exclusive reclaim.
 try{if(ledgerFd===undefined)throw Error('Ledger unavailable');fs.ftruncateSync(ledgerFd,0);fs.writeSync(ledgerFd,JSON.stringify(result,null,2),0,'utf8');fs.fsyncSync(ledgerFd);}catch{result.ledgerUnavailable=true;}finally{if(ledgerFd!==undefined)fs.closeSync(ledgerFd);}
 return result;
}
function runtimeRecord(app){
 const roots=[path.join(app,'Contents/Resources/app.asar.unpacked'),path.join(app,'Contents/Resources/app')];
 const records=roots.flatMap(root=>[root,path.join(root,'dist-electron/desktop-app')])
  .filter(root=>fs.existsSync(path.join(root,'build-info.json'))&&fs.existsSync(path.join(root,service)));
 if(records.length!==1)throw Error('Controller artifact requires one unambiguous unpacked runtime');
 const root=records[0],info=JSON.parse(fs.readFileSync(path.join(root,'build-info.json'),'utf8'));
 if(!Array.isArray(info.files)||typeof info.fingerprint!=='string')throw Error('Controller baseline manifest is unavailable');
 return {root,info};
}
function verifyRuntimeArtifacts(app,records){
 const {root,info}=runtimeRecord(app),archive=path.join(app,'Contents/Resources/app.asar');
 const manifest=fs.readFileSync(path.join(root,'build-info.json')),retainedInactiveRecords=[];let verifiedRecords=0;
 const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
 let held,fd,asar,archiveDigest;
 const assertArchive=()=>{if(stamp(fs.fstatSync(fd))!==stamp(held)||stamp(fs.lstatSync(archive))!==stamp(held))throw Error('Controller ASAR custody changed');};
 const hashArchive=()=>{const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(65536);let offset=0,count;while((count=fs.readSync(fd,buffer,0,buffer.length,offset))>0){hash.update(buffer.subarray(0,count));offset+=count;}if(offset!==held.size)throw Error('Controller ASAR size changed');return hash.digest('hex');};
 try{
  for(const record of records){
   if(!record||typeof record.path!=='string'||record.path.length>512||/[\\:\x00-\x1f\x7f]/.test(record.path)||path.isAbsolute(record.path)||record.path.split('/').some(p=>!p||p==='.'||p==='..')||!Number.isSafeInteger(record.bytes)||record.bytes<0||record.bytes>134217728||!/^[a-f0-9]{64}$/.test(record.sha256))throw Error('Invalid controller artifact record');
   let bytes;
   try{bytes=fs.readFileSync(path.join(root,record.path));}
   catch(error){
    if(error.code!=='ENOENT'||root!==path.join(app,'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app'))throw error;
    // Installed signed apps retain JavaScript in ASAR. Verify its logical bytes;
    // never expand code into the original bundle or replace missing native files.
    if(fd===undefined){
     held=fs.lstatSync(archive);
     if(!held.isFile()||held.isSymbolicLink()||held.nlink!==1||held.uid!==process.getuid()||(held.mode&0o022)||held.size<1||held.size>4294967296||fs.realpathSync(archive)!==archive)throw Error('Canonical controller ASAR required');
     fd=fs.openSync(archive,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);assertArchive();archiveDigest=hashArchive();
     asar=require(require.resolve('@electron/asar',{paths:[path.resolve(__dirname,'../../packages/desktop-app')]}));
    }
    assertArchive();const relative='dist-electron/desktop-app/'+record.path;let metadata;
    try{metadata=asar.statFile(archive,relative,false);}
    catch(error){
     const original=info.files.filter(row=>row.path===record.path);
     if(process.platform!=='darwin'||record.path!=='native/WindowsInputHelper.exe'||original.length!==1||original[0].sha256!==record.sha256||original[0].bytes!==record.bytes)throw error;
     const entries=asar.listPackage(archive);if(entries.length>200000||entries.some(entry=>entry.replace(/^\//,'')===relative))throw error;
     // Mac packaging omits this Windows executable but preserves its original
     // cross-platform manifest metadata. Only a strict original-publisher app
     // with no bytes in either location may retain that exact inactive record.
     execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','--test-requirement','=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"',app],{stdio:'pipe',timeout:120000});
     assertArchive();if(!fs.readFileSync(path.join(root,'build-info.json')).equals(manifest))throw Error('Controller manifest changed');
     retainedInactiveRecords.push({...record});continue;
    }
    if(metadata.link||metadata.unpacked||metadata.size!==record.bytes)throw Error('Controller packed artifact metadata mismatch');
    bytes=asar.extractFile(archive,relative);assertArchive();
   }
   if(bytes.length!==record.bytes||sha(bytes)!==record.sha256)throw Error('Controller runtime artifact mismatch');
   verifiedRecords++;
  }
  if(fd!==undefined){assertArchive();if(hashArchive()!==archiveDigest)throw Error('Controller ASAR bytes changed');assertArchive();}
  if(!fs.readFileSync(path.join(root,'build-info.json')).equals(manifest))throw Error('Controller manifest changed');
  return {verifiedRecords,retainedInactiveRecords};
 }finally{if(fd!==undefined)fs.closeSync(fd);}
}
async function controllerCandidate(directory,source,receiptDigest){
 const file=path.join(directory,'receipt.json'),bytes=fs.readFileSync(file);
 if(sha(bytes)!==receiptDigest)throw Error('Controller source receipt changed');
 const receipt=JSON.parse(bytes);
 if(receipt.version===1)return {payload:readCandidate(directory,source,['mac']).mac,dispose(){},admission:null};
 // Normal managed guest builds retain admitted v2 ZIPs. Consume their existing
 // native admission; never manufacture a legacy candidate receipt or re-sign it.
 const release=path.dirname(directory),state=path.dirname(path.dirname(release)),releaseId=path.basename(release);
 if(receipt.version!==2||receipt.sha!==source||path.basename(directory)!=='payload'||path.basename(path.dirname(release))!=='candidates'||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(releaseId)||fs.realpathSync(directory)!==directory)throw Error('Original canonical archive candidate required');
 const archive=require('./pipeline-archive-candidate.cjs').readArchiveCandidate(directory,source,'mac');
 const admitted=await require('./pipeline-release-admission.cjs').readAdmittedRelease({stateDirectory:state,releaseId,platform:'mac',source,parentReceiptDigest:receiptDigest,allowUnnotarizedManagedMac:true});
 if(admitted.sha256!==archive.sha256||sha(fs.readFileSync(file))!==receiptDigest)throw Error('Controller admitted archive binding changed');
 const prepared=require('./shared-release-payload.cjs').prepareSharedReleasePayload({archive:admitted.archive,sha256:admitted.sha256,source,platform:'mac',allowUnnotarizedManagedMac:admitted.admission==='signed-managed-vm'});
 try{
  if(sha(fs.readFileSync(file))!==receiptDigest)throw Error('Controller source receipt changed during native preparation');
  return {...prepared,admission:{version:2,releaseId,source,parentReceiptDigest:receiptDigest,archiveSha256:admitted.sha256,nativeAdmission:admitted.admission}};
 }catch(error){prepared.dispose();throw error;}
}
function installedVersionEnvironment(source,revision,info){
 const version=require('./package-release-version.cjs').packageVersion(source,'desktop-app',revision,true);
 if(info.version!==version)throw Error('Signed installed baseline version differs from original source');
 return {AGLIT_PACKAGE_RELEASE_VERSION:version,AGLIT_GITHUB_RELEASE:'1',AGLIT_GITHUB_RELEASE_PACKAGE:'desktop-app',AGLIT_PACKAGE_CD_SOURCE_COMMIT:revision};
}
async function assembleControllerRevision(options){
 const installed=Object.hasOwn(options||{},'installedBaseline');
 const keys=['baselineSource','baselineSha','controllerDirectory','controllerSha','controllerReceiptDigest','outputDirectory','signingIdentity','signingKeychain',...(installed?['installedBaseline']:['baselineDirectory','baselineReceiptDigest'])];
 if(!options||typeof options!=='object'||Object.keys(options).length!==keys.length||Object.keys(options).some(k=>!keys.includes(k))||keys.filter(k=>k!=='installedBaseline').some(k=>typeof options[k]!=='string'))throw Error('Invalid controller assembly inputs');
 for(const k of ['baselineSha','controllerSha'])if(!/^[a-f0-9]{40}$/.test(options[k]))throw Error('Controller assembly requires exact source revisions');
 for(const k of [...(installed?[]:['baselineReceiptDigest']),'controllerReceiptDigest'])if(!/^[a-f0-9]{64}$/.test(options[k]))throw Error('Controller assembly requires sealed receipts');
 if(process.platform!=='darwin'||!/^Developer ID Application: [^\r\n]+ \([A-Z0-9]{10}\)$/.test(options.signingIdentity))throw Error('Controller assembly requires the configured Developer ID identity on macOS');
 for(const k of [...(installed?[]:['baselineDirectory']),'baselineSource','controllerDirectory','outputDirectory','signingKeychain'])if(!path.isAbsolute(options[k])||/[\r\n]/.test(options[k]))throw Error('Controller assembly paths must be absolute');
 const output=path.resolve(options.outputDirectory);
 if(installed){const baseline='/Applications/Aglit AI.app';if(output===baseline||output.startsWith(baseline+path.sep)||baseline.startsWith(output+path.sep))throw Error('Installed controller output must be isolated from the original app');}
 for(const key of [...(installed?[]:['baselineDirectory']),'baselineSource','controllerDirectory']){
  const input=path.resolve(options[key]);
  if(output===input||output.startsWith(input+path.sep)||input.startsWith(output+path.sep))throw Error('Controller output must be isolated from source artifacts');
 }
 const receipts=[...(installed?[]:[[options.baselineDirectory,options.baselineReceiptDigest]]),[options.controllerDirectory,options.controllerReceiptDigest]];
 for(const [directory,digest] of receipts){
  if(sha(fs.readFileSync(path.join(directory,'receipt.json')))!==digest)throw Error('Controller source receipt changed');
 }
 const preparations=[];
 try{
 const baselinePrepared=installed?await require('./pipeline-installed-controller-baseline.cjs').readInstalledBaseline(options.installedBaseline):await controllerCandidate(options.baselineDirectory,options.baselineSha,options.baselineReceiptDigest);preparations.push(baselinePrepared);
 const controllerPrepared=await controllerCandidate(options.controllerDirectory,options.controllerSha,options.controllerReceiptDigest);preparations.push(controllerPrepared);
 if(installed&&!controllerPrepared.admission)throw Error('Installed baseline requires an original admitted controller archive');
 const baseline=baselinePrepared.payload,controller=controllerPrepared.payload;
 const before=runtimeRecord(baseline.sourceApp),replacement=runtimeRecord(controller.sourceApp);
 if(before.info.gitCommit!==options.baselineSha||replacement.info.gitCommit!==options.controllerSha)throw Error('Controller source manifest revision mismatch');
 verifyRuntimeArtifacts(baseline.sourceApp,before.info.files);
 const sourceSha=execFileSync('git',['rev-parse','HEAD'],{cwd:options.baselineSource,encoding:'utf8'}).trim();
 if(sourceSha!==options.baselineSha)throw Error('Controller baseline build source changed');
 execFileSync('git',['diff','--quiet','HEAD','--','packages/desktop-app/scripts/write-build-info.js','packages/desktop-app/scripts/utils/electron-dist-paths.js','packages/desktop-app/scripts/utils/build-info-fingerprint.js','packages/desktop-app/electron-bootstrap.js'],{cwd:options.baselineSource,stdio:'pipe'});
 const serviceRecords=replacement.info.files.filter(f=>f.path===service);
 if(serviceRecords.length!==1)throw Error('Controller service identity is ambiguous');
 const bytes=fs.readFileSync(path.join(replacement.root,service));
 if(sha(bytes)!==serviceRecords[0].sha256||bytes.length!==serviceRecords[0].bytes)throw Error('Controller service bytes do not match sealed manifest');
 const versionEnvironment=installed?installedVersionEnvironment(options.baselineSource,options.baselineSha,before.info):{};
 if(fs.existsSync(options.outputDirectory))throw Error('Controller revision already exists; never overwrite sealed artifacts');
 fs.mkdirSync(options.outputDirectory,{recursive:false,mode:0o700});
 const stat=fs.lstatSync(output),owned={dev:stat.dev,ino:stat.ino,real:fs.realpathSync(output)};
 try{
 const app=path.join(options.outputDirectory,'Aglit AI.app');
 // Agle's Node 26 reports FICLONE success while allocating private copies.
 // Native CLONE_FORCE preserves the signed bundle and refuses a full-copy fallback.
 const cloned=JSON.parse(execFileSync('/usr/bin/python3',[path.join(__dirname,'clone-controller-app.py'),baseline.sourceApp,app],{encoding:'utf8',timeout:150000,maxBuffer:65536}));
 if(cloned.version!==1||cloned.method!=='native-copyfile-clone-force')throw Error('Native controller clone was not verified');
 const assembled=runtimeRecord(app);
 const baselineManifest=path.join(options.outputDirectory,'baseline-build-info.json');
 fs.writeFileSync(baselineManifest,JSON.stringify(before.info),{flag:'wx',mode:0o600});
 // Use the baseline's actual fingerprint algorithm and retained bootstrap source.
 // A no-change rewrite must reproduce every component identity and file record.
 // Older sealed manifests can use a different aggregate-fingerprint recipe;
 // declare that normalization separately instead of claiming the owner changed.
 const dist=path.join(options.outputDirectory,'manifest-work');
 fs.mkdirSync(dist);fs.symlinkSync(assembled.root,path.join(dist,'desktop-app'));
 const env={...process.env,...versionEnvironment,AGLIT_ELECTRON_DIST_DIR:dist,AGLIT_CONTROLLER_SERVICE_REVISION_BASELINE:baselineManifest,AGLIT_DEPLOY_SOURCE_COMMIT:options.baselineSha};
 delete env.PIPELINE_RUNNER_TOKEN;delete env.PIPELINE_BUILD_TOKEN;delete env.PIPELINE_GITHUB_TOKEN;
 const rewrite=()=>execFileSync(process.execPath,[path.join(options.baselineSource,'packages/desktop-app/scripts/write-build-info.js')],{cwd:options.baselineSource,env,stdio:'pipe',timeout:30000});
 rewrite();
 const normalized=runtimeRecord(app).info;
 if(installed&&normalized.version!==before.info.version)throw Error('Installed baseline version changed during normalization');
 if(normalized.supervisorFingerprint!==before.info.supervisorFingerprint||normalized.publisherFingerprint!==before.info.publisherFingerprint||JSON.stringify(normalized.files)!==JSON.stringify(before.info.files)||JSON.stringify(normalized.uiBuild)!==JSON.stringify(before.info.uiBuild))throw Error('Baseline component identity cannot be reproduced; controller artifact remains unsealed');
 fs.writeFileSync(path.join(assembled.root,service),bytes);
 rewrite();
 const after=runtimeRecord(app).info;
 const retained=before.info.files.filter(f=>f.path!==service);
 if(installed&&after.version!==before.info.version)throw Error('Installed baseline version changed during assembly');
 if(after.gitCommit!==options.baselineSha||after.publisherFingerprint!==before.info.publisherFingerprint||JSON.stringify(after.files.filter(f=>f.path!==service))!==JSON.stringify(retained))throw Error('Controller assembly changed a retained artifact identity');
 // Re-seal only the outer application. Never deep-force-sign retained nested code.
 execFileSync('/usr/bin/codesign',['--force','--keychain',options.signingKeychain,'--sign',options.signingIdentity,'--preserve-metadata=entitlements,requirements,flags','--options','runtime','--timestamp=none',app],{stdio:'pipe',timeout:90000});
 execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',app],{stdio:'pipe',timeout:30000});
 verifyRuntimeArtifacts(app,after.files);
 if(runtimeRecord(app).info.fingerprint!==after.fingerprint)throw Error('Signing changed controller manifest identity');
 // Installation remains the baseline application, with separately declared controller provenance.
 for(const [directory,digest]of receipts)if(sha(fs.readFileSync(path.join(directory,'receipt.json')))!==digest)throw Error('Controller source receipt changed before sealing');
 if(installed)await baselinePrepared.assertUnchanged();
 const receipt={version:installed?3:2,kind:'controller-service',baselineRevision:options.baselineSha,controllerRevision:options.controllerSha,
  ...(installed?{installedBaseline:{...options.installedBaseline,admission:baselinePrepared.admission}}:{baselineReceiptDigest:options.baselineReceiptDigest}),controllerReceiptDigest:options.controllerReceiptDigest,
  ...(!installed&&baselinePrepared.admission?{baselineAdmission:baselinePrepared.admission}:{}),...(controllerPrepared.admission?{controllerAdmission:controllerPrepared.admission}:{}),
  baselineFingerprint:before.info.fingerprint,baselineNormalizedFingerprint:normalized.fingerprint,baselineFingerprintReproduced:normalized.fingerprint===before.info.fingerprint,
  fingerprint:after.fingerprint,supervisorFingerprint:after.supervisorFingerprint,
  service:{path:service,sha256:sha(bytes),bytes:bytes.length},retainedArtifacts:retained,
  signature:{identity:options.signingIdentity,verification:'codesign-deep-strict'},sourceApp:app,digest:digestPath(app),createdAt:Date.now()};
 fs.writeFileSync(path.join(options.outputDirectory,'receipt.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600});
 return receipt;
 }catch(error){
  error.controllerAssemblyCleanup=cleanupFailedAssembly(output,owned);
  throw error;
 }
 }finally{try{preparations[1]?.dispose();}finally{preparations[0]?.dispose();}}
}
module.exports={assembleControllerRevision,runtimeRecord,verifyRuntimeArtifacts};
