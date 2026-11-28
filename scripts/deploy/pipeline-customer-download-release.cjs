'use strict';
// Native customer download publication. No candidate, readiness or destination
// selected by an HTTP caller can substitute for the frozen protected producer.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const producer=require('./pipeline-customer-download-producer.cjs');
const {parseReceipt}=require('./github-package-contract.cjs');
const {authorizePipelineRelease}=require('./pipeline-release-authorize.cjs');
const ACCOUNT='8ccd8a0c0c37fbe50594937c55680004',BUCKET='aglit-package-artifacts';
const ORIGIN='https://console.aglit.ai';
const sha=producer.sha;
function need(value,message){if(!value)throw Error(message);}
function runNative(executable,args,options={}){
 return new Promise((resolve,reject)=>{
  const child=spawn(executable,args,{cwd:options.cwd,env:{...process.env,...options.env},stdio:['ignore','pipe','pipe'],windowsHide:true});
  let output='',length=0,failure;child.stderr.resume();
  child.stdout.on('data',chunk=>{if(options.capture){length+=chunk.length;if(length>256000){failure=Error('Native producer output exceeds bound');child.kill('SIGTERM');}else output+=chunk;}else process.stdout.write(chunk);});
  const timer=setTimeout(()=>{failure=Error('Native producer timed out; outputs retained');child.kill('SIGTERM');},options.timeout??7200000);
  child.once('error',()=>{failure=Error('Native customer producer unavailable');});
  child.once('close',code=>{clearTimeout(timer);if(failure||code!==0)reject(failure||Error('Native customer producer failed; private outputs retained'));else resolve(output);});
 });
}
function privateBytes(file,maximum=1048576){
 if(process.platform==='win32')return require('./pipeline-windows-private.cjs').heldPrivateBytes(file,maximum);
 const before=fs.lstatSync(file),stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mode,s.uid,s.mtimeMs,s.ctimeMs].join(':');
 need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size>0&&before.size<=maximum&&before.uid===process.getuid()&&!(before.mode&0o077)&&fs.realpathSync(file)===file,'Original private download evidence required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const bytes=fs.readFileSync(fd);need(stamp(fs.fstatSync(fd))===stamp(before)&&stamp(fs.lstatSync(file))===stamp(before),'Download evidence changed');return bytes;}finally{fs.closeSync(fd);}
}
function persist(file,value,exclusive=false){
 const bytes=JSON.stringify(value)+'\n';need(Buffer.byteLength(bytes)<=4*1024**2,'Bounded download evidence required');
 const temporary=exclusive?file:file+'.'+crypto.randomUUID()+'.tmp';
 const fd=fs.openSync(temporary,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 if(!exclusive)fs.renameSync(temporary,file);
 privateBytes(file,4*1024**2);
}
function assetNames(platform,version){
 const stem=`Aglit.Customer-${version}-${platform==='mac'?'mac-arm64':'windows-x64'}`;
 return platform==='mac'?[stem+'.dmg',stem+'.zip',stem+'.zip.blockmap','latest-mac.yml','customer-installer.json','SHA256SUMS']:[stem+'.exe','customer-installer-windows.json'];
}
function keyAllowed(key,platform,version){
 const prefix=`desktop/customer-releases/${platform}`;
 if(key===prefix+'/latest.json')return true;
 if(key===prefix+'/versions/v'+version+'/publication.json')return true;
 const assets=prefix+'/versions/v'+version+'/assets/';if(!key.startsWith(assets))return false;
 const name=key.slice(assets.length);
 return assetNames(platform,version).some(asset=>name===asset||name===asset+'.parts/manifest.json'||name.startsWith(asset+'.parts/')&&/^[0-9]{6}$/.test(name.slice((asset+'.parts/').length)));
}
function workerIdentity(platform){
 if(platform==='win')return require('./pipeline-resource-windows-occurrence.cjs').verifierIdentity(process.pid);
 const birth=execFileSync('/bin/ps',['-p',String(process.pid),'-o','lstart='],{encoding:'utf8',timeout:5000,env:{...process.env,LC_ALL:'C'}}).trim();
 return{nativePid:process.pid,nativeBirthDigest:sha(birth),executableSha256:sha(fs.readFileSync(fs.realpathSync(process.execPath)))};
}
async function fileDigest(file,maximum=8*1024**3){
 const before=fs.lstatSync(file),stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
 need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size>0&&before.size<=maximum&&fs.realpathSync(file)===file,'Confined final customer asset required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),hash=crypto.createHash('sha256');
 try{for await(const chunk of fs.createReadStream(file,{fd,autoClose:false}))hash.update(chunk);need(stamp(fs.fstatSync(fd))===stamp(before)&&stamp(fs.lstatSync(file))===stamp(before),'Customer asset changed');return{size:before.size,sha256:hash.digest('hex')};}finally{fs.closeSync(fd);}
}
async function bounded(response,limit){
 need(response.ok&&response.body,'Download observation unavailable');const chunks=[];let length=0;
 try{for await(const bytes of response.body){length+=bytes.length;need(length<=limit,'Download observation exceeds bound');chunks.push(Buffer.from(bytes));}return Buffer.concat(chunks);}catch(error){await response.body.cancel().catch(()=>{});throw error;}
}
async function storageBackend(){
 // Observe actual active deployment bindings, not an operator env default or
 // a proposed configuration. Credential bytes remain within this process.
 const token=require('./cloudflare-deploy-auth.cjs').resolveCloudflareDeployToken();
 const api=async suffix=>JSON.parse((await bounded(await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/aglit-public-api/${suffix}`,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(30000)}),2*1024**2)).toString('utf8'));
 const response=await api('deployments');need(response.success===true&&Array.isArray(response.result?.deployments)&&response.result.deployments.length>0,'Actual production deployment unavailable');
 const active=response.result.deployments[0];need(typeof active.id==='string'&&Array.isArray(active.versions)&&active.versions.length>0&&active.versions.length<=10,'Bounded active production versions required');
 let total=0;const versions=[];
 for(const version of active.versions){
  need(typeof version.version_id==='string'&&/^[a-f0-9-]{36}$/.test(version.version_id)&&Number.isFinite(version.percentage)&&version.percentage>0,'Actual active production version required');
  const data=await api('versions/'+version.version_id);need(data.success===true&&data.result?.id===version.version_id&&Array.isArray(data.result?.resources?.bindings),'Production binding observation unavailable');
  const bindings=data.result.resources.bindings.filter(b=>b.name==='PUBLIC_API_CUSTOMER_RELEASE_STORAGE');
  need(bindings.length<=1&&(!bindings.length||bindings[0].type==='plain_text'&&bindings[0].text!=='github'),'Production customer storage is not the admitted R2 backend');
  total+=version.percentage;versions.push(version.version_id);
 }
 need(Math.abs(total-100)<0.001,'Complete production traffic observation required');return{deploymentId:active.id,versionIds:versions,storage:'r2',observedAt:Date.now()};
}
async function separateVerification({root,directory,platform,version,source,allowUnsignedWindows}){
 const script=path.join(root,'scripts/deploy/scan-github-release.py'),scriptSha256=sha(fs.readFileSync(script));
 const environment=Object.fromEntries(['PATH','SystemRoot','ProgramFiles','TEMP','TMP','TMPDIR','LANG','LC_ALL'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
 let native;
 const receipt=await new Promise((resolve,reject)=>{
  const args=[directory,'host-app',platform,version,source,...(allowUnsignedWindows?['--allow-unsigned-windows']:[])];
  const owned=platform==='win'?require('./windows-release-inspector.cjs').spawnInspector('scan-github-release.py',args,{env:environment}):null;
  const child=owned?owned.child:spawn('python3',[script,...args],{cwd:root,env:environment,stdio:['ignore','pipe','pipe'],windowsHide:true});
  let bytes=0,output='',failure;child.stderr.resume();
  child.once('spawn',()=>{
   try{
    if(platform==='win')native=require('./pipeline-resource-windows-occurrence.cjs').verifierIdentity(child.pid);
    else{
     const birth=execFileSync('/bin/ps',['-p',String(child.pid),'-o','lstart='],{encoding:'utf8',timeout:5000,env:{...process.env,LC_ALL:'C'}}).trim();
     const executable=fs.realpathSync(execFileSync('/bin/ps',['-p',String(child.pid),'-o','comm='],{encoding:'utf8',timeout:5000}).trim());
     const stat=fs.lstatSync(executable);need(stat.isFile()&&!stat.isSymbolicLink()&&stat.size>0&&stat.size<=256*1024**2,'Actual native verifier executable required');
     native={nativePid:child.pid,nativeBirthDigest:sha(birth),executableSha256:sha(fs.readFileSync(executable))};
     need(execFileSync('/bin/ps',['-p',String(child.pid),'-o','lstart='],{encoding:'utf8',timeout:5000,env:{...process.env,LC_ALL:'C'}}).trim()===birth,'Native verifier occurrence changed');
    }
   }catch{failure=Error('Native verifier occurrence unavailable');child.kill('SIGTERM');}
  });
  child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>65536){failure=Error('Native verification exceeds bound');child.kill('SIGTERM');}else output+=chunk;});
  const timer=setTimeout(()=>{failure=Error('Native verification timed out; candidate retained');child.kill('SIGTERM');},1800000);
  child.once('error',()=>{failure=Error('Native byte verifier unavailable');});
  // The close event, not a signal or timeout, proves this owned verifier closed.
  child.once('close',code=>{clearTimeout(timer);try{owned?.close();}catch{failure=Error('Native verifier source/runtime custody changed');}if(failure||code!==0)return reject(failure||Error('Native byte verification rejected the candidate'));try{resolve(parseReceipt(JSON.parse(output)));}catch{reject(Error('Closed native verification receipt required'));}});
 });
 need(receipt.package==='host-app'&&receipt.platform===platform&&receipt.sourceCommit===source&&receipt.version===version,'Native verification candidate binding changed');
 need(native,'Actual native verifier custody required');
 return{receipt,verifier:{sourceCommit:source,scriptSha256,receiptSha256:sha(JSON.stringify(receipt)+'\n'),platform,...native,closed:true}};
}
function acceptanceProducer({root,config,job,selected,releaseDir,inspection}){
 const file=path.join(root,'scripts/deploy/pipeline-customer-download-acceptance.cjs');
 need(producer.adapterAvailable(root),'Final installer native acceptance producer is not connected');
 // Fixed reviewed source module, never a caller command/hook or supplied JSON.
 const physical=require(path.join(root,'scripts/deploy/pipeline-customer-download-physical.cjs'));
 const native=physical.shouldUse(config)?physical:require(file);need(typeof native.admit==='function','Canonical final installer acceptance admission required');
 return{native,args:{config,job,qualificationDirectory:selected.profile.qualificationDirectory,producer:selected.producer,inputSha256:selected.inputSha256,releaseDirectory:releaseDir,inspectionReceipt:inspection.receipt}};
}
async function collectCandidate(options){
 const {native,args}=acceptanceProducer(options);need(typeof native.collect==='function','Canonical final installer native collection required');
 // One normal original-candidate production step. Its return value grants no
 // authority; the independent read-only admission must admit the held receipt.
 await native.collect(args);
}
async function qualifiedCandidate(options){
 const {native,args}=acceptanceProducer(options),{selected,inspection}=options;
 const proof=await native.admit(args);
 const fields=['receiptSha256','producerSource','producerPid','producerBirthDigest','inputSha256','installerSha256','checkedAt'];
 need(proof&&typeof proof==='object'&&!Array.isArray(proof)&&Object.keys(proof).sort().join(',')===fields.sort().join(',')&&/^[a-f0-9]{64}$/.test(proof.receiptSha256)&&/^[a-f0-9]{40}$/.test(proof.producerSource)&&Number.isSafeInteger(proof.producerPid)&&proof.producerPid>0&&/^[a-f0-9]{64}$/.test(proof.producerBirthDigest)&&proof.inputSha256===selected.inputSha256&&proof.installerSha256===inspection.receipt.assets[0].sha256&&Number.isSafeInteger(proof.checkedAt)&&proof.checkedAt>0&&proof.checkedAt<=Date.now(),'Authoritative exact final installer native acceptance required');
 return proof;
}
async function servingMetadata(platform,version,manifest,manifestBytes){
 const base='/api/downloads/customer/'+(platform==='mac'?'mac':'windows');
 const get=route=>fetch(ORIGIN+route,{redirect:'error',headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(1800000)});
 const metadataBytes=await bounded(await get(base),65536),metadata=JSON.parse(metadataBytes.toString('utf8'));
 need(metadata.success===true&&metadata.platform===platform&&metadata.tagName==='v'+version&&Array.isArray(metadata.assets)&&metadata.assets.length===2&&metadata.assets.some(a=>a.name===manifest.fileName&&a.size===manifest.size),'Actual public customer metadata differs');
 const manifestName=platform==='mac'?'customer-installer.json':'customer-installer-windows.json';
 const servedManifest=await bounded(await get(`${base}/versions/v${version}/assets/${manifestName}`),16384);
 need(metadata.assets.some(a=>a.name===manifestName),'Actual public customer manifest metadata missing');
 need(producer.canonical(JSON.parse(servedManifest.toString('utf8')))===producer.canonical(JSON.parse(manifestBytes.toString('utf8'))),'Actual public customer manifest differs');
 return{manifestSha256:sha(servedManifest),metadataSha256:sha(metadataBytes),checkedAt:Date.now()};
}
async function verifyServing(platform,version,manifest,manifestBytes){
 await servingMetadata(platform,version,manifest,manifestBytes);
 const base='/api/downloads/customer/'+(platform==='mac'?'mac':'windows');
 const get=route=>fetch(ORIGIN+route,{redirect:'error',headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(1800000)});
 const response=await get(`${base}/versions/v${version}/assets/${manifest.fileName}`);need(response.ok&&response.body,'Actual public installer unavailable');
 const digest=crypto.createHash('sha256');let count=0;
 for await(const bytes of response.body){count+=bytes.length;need(count<=manifest.size,'Actual public installer exceeds admitted length');digest.update(bytes);}
 need(count===manifest.size&&digest.digest('hex')===manifest.sha256,'Actual public installer bytes differ');
 return{provider:'r2',versionString:version,installerSha256:manifest.sha256,installerBytes:count,...await servingMetadata(platform,version,manifest,manifestBytes)};
}
async function release({root,output,run}){
 const authorization=await authorizePipelineRelease(),resource=authorization?.resourceId,platform=producer.platformFor(resource);
 need(platform&&platform===producer.nativePlatform()&&authorization?.authorized===true&&authorization.sourceSha===process.env.AGLIT_DEPLOY_SOURCE_REVISION,'Exact native customer release authority required');
 const source=authorization.sourceSha,jobId=authorization.jobId,config=JSON.parse(privateBytes(authorization.configurationPath,1048576));
 need(/^[a-f0-9-]{36}$/.test(jobId)&&path.isAbsolute(output)&&fs.realpathSync(output)===output,'Original private customer job required');
 const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:30000,stdio:['ignore','pipe','ignore']}).trim();
 need(git(['rev-parse','HEAD'])===source&&!git(['status','--porcelain','--untracked-files=no']),'Clean frozen customer source required');
 const sourceTree=git(['rev-parse','HEAD^{tree}']),baseVersion=require('./package-release-version.cjs').packageVersion(root,'host-app',source);
 const selected=producer.select(config,platform,source,sourceTree,baseVersion),version=selected?.summary.versionString,frozen=authorization.customerDownloadProducer;
 need(selected&&frozen&&frozen.platform===platform&&frozen.sourceCommit===source&&frozen.versionString===version&&frozen.inputSha256===selected.inputSha256&&frozen.storage==='r2','Protected customer producer differs from the queued source');
 need(producer.adapterAvailable(root),'Final installer native acceptance producer is not connected');
 const job={id:jobId,sha:source,resourceId:resource,customerDownloadProducer:frozen};
 const intentFile=path.join(output,'customer-download-intent.json');
 const intent={version:1,kind:'aglit-customer-download-intent-v1',jobId,source,sourceTree,resourceId:resource,platform,versionString:version,inputSha256:selected.inputSha256,storage:'r2',phase:'preparing',releaseDirectory:null,assets:[],qualification:null,verifier:null,operations:[],metadata:null,backend:null};
 persist(intentFile,intent,true);
 const authorize=async()=>{const a=await authorizePipelineRelease();need(a?.authorized===true&&a.jobId===jobId&&a.sourceSha===source&&a.resourceId===resource&&producer.canonical(a.customerDownloadProducer)===producer.canonical(frozen),'Original customer release lease changed');};
 await require('./pipeline-host-producer.cjs').admitInputs(selected.producer);await authorize();
 const resourceKeys=['AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE','AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST','AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST','AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST','AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE','AGLIT_CUSTOMER_GUEST_RELEASE_TRUST'];
 need(!resourceKeys.some(key=>process.env[key]&&!Object.hasOwn(selected.producer.inputs,key)),'Unbound inherited customer resource input denied');
 need(!Object.hasOwn(process.env,'AGLIT_CUSTOMER_SETUP_SOURCE')||process.env.AGLIT_CUSTOMER_SETUP_SOURCE===selected.producer.setupSource,'Unbound inherited customer setup mode denied');
 need(!['SKIP_CODE_SIGNING','APPLE_SKIP_NOTARIZE','AGLIT_MANAGED_PLAIN_FILES','AGLIT_DESKTOP_DIST_SOURCE'].some(key=>(process.env[key]||'').trim()),'Existing native signing policy cannot be bypassed');
 const env=Object.fromEntries(Object.entries(selected.producer.inputs).map(([k,v])=>[k,v.path]));
 const {desktopPath,frozenToolchainPath}=require('./store-controller-toolchain.cjs');
 env.AGLIT_STORE_CONTROLLER_TOOLCHAIN=frozenToolchainPath(root,source)===desktopPath?'desktop':'legacy';
 if(selected.producer.setupSource)env.AGLIT_CUSTOMER_SETUP_SOURCE=selected.producer.setupSource;
 if(platform==='mac'&&selected.producer.setupSource==='official-vendor-image')env.AGLIT_PACKAGE_CD_SOURCE_COMMIT=source;
 if(platform==='mac'){env.APPLE_NOTARY_PROFILE=selected.producer.notaryProfile;env.CSC_NAME=selected.producer.publisherIdentity.slice('Developer ID Application: '.length);}
 else if(selected.producer.windowsPublisher){env.AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT=selected.producer.windowsPublisher.subject;env.AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT=selected.producer.windowsPublisher.certificateThumbprint;}
 const unsigned=platform==='win'&&!selected.producer.windowsPublisher;
 const readBuild=platform==='mac'&&process.platform==='darwin'?await require('./build-github-package.cjs').prepareReadBuild('host-app',platform,'signed','pipeline-customer-download-input'):null;
 let inputUse;
 try {
 const buildEnv=readBuild?{...env,AGLIT_PACKAGE_BUILD_RESERVATION:JSON.stringify(readBuild.reservation)}:env;
 const built=JSON.parse((await run(process.execPath,['scripts/deploy/build-github-package.cjs','host-app',platform,...(unsigned?['--windows-signing-policy','unsigned-user-accepted']:[])],{cwd:root,env:buildEnv,capture:true})).trim());
 if(readBuild)inputUse=await readBuild.complete(built.releaseDirectory);
 const releaseDir=built.releaseDirectory;need(typeof releaseDir==='string'&&path.isAbsolute(releaseDir)&&fs.realpathSync(releaseDir)===releaseDir&&(releaseDir.startsWith(root+path.sep+'release'+path.sep)||platform==='mac'&&require('./package-output-allocation.cjs').releasedDirectory(releaseDir,root,source)),'Original full customer output required');
 intent.releaseDirectory=releaseDir;persist(intentFile,intent);
 const inspection=await separateVerification({root,directory:releaseDir,platform,version,source,allowUnsignedWindows:unsigned});
 persist(path.join(output,'customer-download-byte-inspection.json'),inspection,true);intent.verifier=inspection.verifier;
 const manifestName=platform==='mac'?'customer-installer.json':'customer-installer-windows.json',manifestBytes=fs.readFileSync(path.join(releaseDir,manifestName)),manifest=JSON.parse(manifestBytes);
 need(manifest.kind==='aglit-customer-installer'&&manifest.sourceCommit===source&&manifest.version===version&&manifest.sha256===inspection.receipt.assets[0].sha256,'Final customer manifest differs from byte inspection');
 need(Number.isSafeInteger(manifest.size)&&manifest.size>0&&manifest.size<=128*16*1024**2,'Final installer exceeds the existing public R2 multipart contract');
 for(const name of assetNames(platform,version))intent.assets.push({name,...await fileDigest(path.join(releaseDir,name),128*16*1024**2)});
 for(const asset of inspection.receipt.assets){const held=intent.assets.find(a=>a.name===asset.name);if(held)need(held.size===asset.size&&held.sha256===asset.sha256,'Final published asset differs from separate native byte inspection');}
 intent.phase='byte-verified';persist(intentFile,intent);
 persist(path.join(output,'customer-download-candidate.json'),{version:1,kind:'aglit-native-customer-download-candidate-v1',jobId,sourceCommit:source,sourceTree,platform,versionString:version,inputSha256:selected.inputSha256,releaseDirectory:releaseDir,assets:intent.assets,installerSha256:manifest.sha256,installerBytes:manifest.size,inspectionReceiptSha256:inspection.verifier.receiptSha256,worker:workerIdentity(platform)},true);
 await collectCandidate({root,config,job,selected,releaseDir,inspection});
 intent.qualification=await qualifiedCandidate({root,config,job,selected,releaseDir,inspection});intent.phase='native-qualified';persist(intentFile,intent);
 await authorize();await require('./pipeline-host-producer.cjs').admitInputs(selected.producer);intent.backend=await storageBackend();persist(intentFile,intent);
 const storage=require('./desktop-release-storage.cjs'),remote=storage.customerR2Transport(16*1024**2),prefix=`desktop/customer-releases/${platform}`,latestKey=prefix+'/latest.json';
 const put=async(key,body,type)=>{
  need(intent.operations.length<4096&&keyAllowed(key,platform,version),'Bounded original customer destination required');
  need(!intent.operations.some(op=>op.key===key),'Original R2 write cannot be replayed');
  await authorize();const operation={key,size:body.length,sha256:sha(body),state:'pending'};intent.operations.push(operation);persist(intentFile,intent);
  await remote('PUT',key,body,type);
 };
 const get=async(key,existenceOnly=false)=>{
  const bytes=await remote('GET',key,undefined,undefined,existenceOnly);
  if(!existenceOnly){const operation=intent.operations.findLast(op=>op.key===key&&op.state==='pending');if(operation){need(bytes&&bytes.length===operation.size&&sha(bytes)===operation.sha256,'Original R2 write readback differs');operation.state='verified';persist(intentFile,intent);}}
  return bytes;
 };
 intent.phase='staging';persist(intentFile,intent);
 const staged=platform==='mac'?await storage.stageR2CustomerRelease({releaseDir,sourceCommit:source,version,putObject:put,getObject:get}):await storage.stageR2CustomerWindowsRelease({releaseDir,sourceCommit:source,version,installerSha256:manifest.sha256,allowUnsignedWindows:unsigned,putObject:put,getObject:get});
 for(const asset of intent.assets){const current=await fileDigest(path.join(releaseDir,asset.name));need(current.size===asset.size&&current.sha256===asset.sha256,'Staged bytes differ from the original native-qualified candidate');}
 intent.metadata=staged.metadata;intent.phase='staged';persist(intentFile,intent);
 await authorize();const latestQualification=await qualifiedCandidate({root,config,job,selected,releaseDir,inspection});need(producer.canonical(latestQualification)===producer.canonical(intent.qualification),'Original native installer acceptance custody changed');await storageBackend();
 intent.phase='publication-attempted';persist(intentFile,intent);
 if(platform==='win')await staged.publish({nativeAcceptance:'reviewed-customer-e2e'});else await staged.publish();
 need(intent.operations.every(op=>op.state==='verified'),'R2 publication write remains uncertain');intent.phase='published';persist(intentFile,intent);
 const publication={provider:'r2',accountId:ACCOUNT,bucket:BUCKET,versionPrefix:prefix+'/versions/v'+version+'/assets',latestKey,latestSha256:sha(JSON.stringify(staged.metadata)),inspectionReceiptSha256:inspection.verifier.receiptSha256,assets:intent.assets,checkedAt:Date.now(),verifier:inspection.verifier};
 let serving=await verifyServing(platform,version,manifest,manifestBytes);await storageBackend();await authorize();
 const finalLatest=await get(latestKey);need(finalLatest&&sha(finalLatest)===publication.latestSha256,'Final original R2 publication changed');publication.checkedAt=Date.now();
 serving={...serving,...await servingMetadata(platform,version,manifest,manifestBytes)};
 const customerDownload={version:1,kind:'aglit-customer-download-publication-v1',jobId,resourceId:resource,sourceCommit:source,sourceTree,package:'host-app',platform,versionString:version,storage:'r2',inputSha256:selected.inputSha256,installerSha256:manifest.sha256,inspectionReceiptSha256:inspection.verifier.receiptSha256,qualification:intent.qualification,publication,serving};
 require('./pipeline-customer-download-contract.cjs').parseNativeDownloadReceipt(customerDownload);
 intent.phase='serving-verified';persist(intentFile,intent);
 const receipt={version:1,jobId,sha:source,resourceId:resource,createdAt:Date.now(),evidence:'Exact native-qualified customer installer published through the existing R2 backend; actual public metadata, manifest and streamed installer bytes verified',artifacts:[],customerDownload};
 persist(path.join(output,'resource-receipt.json'),receipt,true);return receipt;
 }finally{
  if(inputUse)try{await inputUse.close();}catch{console.warn('[PackageOutput] Original R2 input remains protected; reader close deferred.');}
  else if(readBuild)await readBuild.failed();
 }
}
function parseIntent(value,job){
 const fields=['version','kind','jobId','source','sourceTree','resourceId','platform','versionString','inputSha256','storage','phase','releaseDirectory','assets','qualification','verifier','operations','metadata','backend'];
 need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===fields.sort().join(',')&&value.version===1&&value.kind==='aglit-customer-download-intent-v1'&&value.jobId===job.targetJobId&&value.source===job.sha&&value.resourceId===job.resourceId&&value.platform===producer.platformFor(job.resourceId)&&/^[a-f0-9]{40}$/.test(value.sourceTree)&&/^[a-f0-9]{64}$/.test(value.inputSha256)&&/^\d+\.\d+\.\d+$/.test(value.versionString)&&value.storage==='r2'&&['preparing','byte-verified','native-qualified','staging','staged','publication-attempted','published','serving-verified'].includes(value.phase),'Closed original customer publication intent required');
 need(Array.isArray(value.operations)&&value.operations.length<=4096&&new Set(value.operations.map(op=>op.key)).size===value.operations.length,'Bounded original write intents required');
 for(const op of value.operations)need(op&&Object.keys(op).sort().join(',')==='key,sha256,size,state'&&typeof op.key==='string'&&keyAllowed(op.key,value.platform,value.versionString)&&op.key.length<600&&Number.isSafeInteger(op.size)&&op.size>0&&op.size<=17*1024**2&&/^[a-f0-9]{64}$/.test(op.sha256)&&['pending','verified'].includes(op.state),'Closed original customer write intent required');
 need(value.releaseDirectory===null||typeof value.releaseDirectory==='string'&&path.isAbsolute(value.releaseDirectory)&&path.resolve(value.releaseDirectory)===value.releaseDirectory,'Original candidate directory required');
 need(Array.isArray(value.assets)&&value.assets.length<=6,'Bounded original assets required');
 return value;
}
async function inspect(config,job){
 const platform=producer.platformFor(job.resourceId);need(platform&&platform===producer.nativePlatform(),'Original native customer inspector required');
 const result={targetJobId:job.targetJobId,expectedUpdatedAt:job.expectedUpdatedAt,checkedAt:Date.now(),runnerState:'unknown',devices:[],resource:{resourceId:job.resourceId,sha:job.sha,preparationState:'unknown',downloadInspection:{state:'unknown'}}};
 let closed;
 try{closed=require('./pipeline-resource-lifecycle.cjs').inspectDownloadResourceClosure(config,job);}catch{return result;}
 result.runnerState='idle';const {workspace,value:lifecycle}=closed,file=path.join(workspace.outputs,'customer-download-intent.json');
 if(!fs.existsSync(file)){
  // An empty stopped preflight predates candidate preparation. Unknown files,
  // partial producers and missing native closure never become no-write proof.
  if(fs.readdirSync(workspace.outputs).length===0){result.resource.preparationState=lifecycle.sourceRoot?'source-only':'absent';result.resource.downloadInspection={state:'no-write'};}
  result.checkedAt=Date.now();return result;
 }
 let intent,bytes;
 try{bytes=privateBytes(file,4*1024**2);intent=parseIntent(JSON.parse(bytes),job);}catch{return result;}
 result.resource.preparationState='present';result.resource.downloadInspection={state:intent.operations.length?'draft':'no-write',intentSha256:sha(bytes)};
 if(!intent.operations.length)return result;
 const receiptFile=path.join(workspace.outputs,'resource-receipt.json');if(!fs.existsSync(receiptFile))return result;
 let inspectionUse;
 try{
  need(typeof lifecycle.sourceRoot==='string'&&intent.releaseDirectory&&fs.realpathSync(intent.releaseDirectory)===intent.releaseDirectory&&(intent.releaseDirectory.startsWith(lifecycle.sourceRoot+path.sep+'release'+path.sep)||platform==='mac'&&require('./package-output-allocation.cjs').releasedDirectory(intent.releaseDirectory,lifecycle.sourceRoot,job.sha)),'Original retained candidate escaped its frozen source');
  if(platform==='mac'&&fs.existsSync(path.join(path.dirname(intent.releaseDirectory),'allocation-owner.json')))inspectionUse=await require('./package-output-use.cjs').begin(intent.releaseDirectory,'pipeline-customer-download-input');
  const originalBytes=privateBytes(receiptFile),original=JSON.parse(originalBytes),proof=require('./pipeline-customer-download-contract.cjs').parseNativeDownloadReceipt(original.customerDownload);
  need(original.jobId===job.targetJobId&&original.sha===job.sha&&original.resourceId===job.resourceId&&proof.jobId===job.targetJobId&&proof.sourceCommit===job.sha&&proof.sourceTree===intent.sourceTree&&proof.inputSha256===intent.inputSha256,'Original retained completion binding differs');
  const selected=producer.select(config,platform,job.sha,intent.sourceTree,intent.versionString);
  need(selected&&selected.inputSha256===intent.inputSha256&&intent.qualification&&producer.canonical(intent.qualification)===producer.canonical(proof.qualification),'Original native input/acceptance binding unavailable');
  await storageBackend();const remote=require('./desktop-release-storage.cjs').customerR2Transport(16*1024**2);
  for(const op of intent.operations){const current=await remote('GET',op.key);need(current&&current.length===op.size&&sha(current)===op.sha256,'Original external write outcome differs or is unknown');}
  const latest=intent.operations.find(op=>op.key===proof.publication.latestKey);need(latest&&latest.sha256===proof.publication.latestSha256,'Original latest pointer intent unavailable');
  const manifestName=platform==='mac'?'customer-installer.json':'customer-installer-windows.json',manifestBytes=fs.readFileSync(path.join(intent.releaseDirectory,manifestName)),manifest=JSON.parse(manifestBytes);
  need(manifest.sourceCommit===job.sha&&manifest.sha256===proof.installerSha256,'Original final installer manifest changed');
  const inspectionBytes=privateBytes(path.join(workspace.outputs,'customer-download-byte-inspection.json')),inspection=JSON.parse(inspectionBytes);
  need(producer.canonical(inspection.verifier)===producer.canonical(proof.publication.verifier)&&sha(JSON.stringify(parseReceipt(inspection.receipt))+'\n')===proof.inspectionReceiptSha256,'Original closed byte verifier receipt changed');
  const currentQualification=await qualifiedCandidate({root:path.resolve(__dirname,'../..'),config,job:{...job,id:job.targetJobId},selected,releaseDir:intent.releaseDirectory,inspection});
  need(producer.canonical(currentQualification)===producer.canonical(proof.qualification),'Original authoritative native acceptance changed');
  let serving=await verifyServing(platform,intent.versionString,manifest,manifestBytes);
  const finalLatest=await remote('GET',proof.publication.latestKey);need(finalLatest&&sha(finalLatest)===proof.publication.latestSha256,'Final original latest pointer changed');
  const publication={...proof.publication,checkedAt:Date.now()};serving={...serving,...await servingMetadata(platform,intent.versionString,manifest,manifestBytes)};
  const completionProof={...proof,publication,serving};require('./pipeline-customer-download-contract.cjs').parseNativeDownloadReceipt(completionProof);
  // Recheck native closure after all external reads. Nothing is repaired or
  // rewritten; the new inspection retains the original completion byte digest.
  require('./pipeline-resource-lifecycle.cjs').inspectDownloadResourceClosure(config,job);
  result.resource.downloadInspection={state:'published',intentSha256:sha(bytes),completionReceiptSha256:sha(originalBytes),completionProof};
 }catch{result.resource.downloadInspection={state:'unknown',intentSha256:sha(bytes)};}
 finally{if(inspectionUse)try{await inspectionUse.close();}catch{console.warn('[PackageOutput] Original reconciliation input remains protected; reader close deferred.');}}
 result.checkedAt=Date.now();return result;
}
function publicationSettlement({workspace,job,completion,resourceReceipt}){
 if(!producer.platformFor(job.resourceId)||completion?.job?.state!=='succeeded')return null;
 const bytes=privateBytes(path.join(workspace.outputs,'resource-receipt.json')),receipt=JSON.parse(bytes),proof=require('./pipeline-customer-download-contract.cjs').parseNativeDownloadReceipt(receipt.customerDownload),ack=completion.job;
 const {nativeBuild,...authenticated}=ack.resourceReceipt?.customerDownload??{};
 need(receipt.jobId===job.id&&receipt.sha===job.sha&&receipt.resourceId===job.resourceId&&ack.id===job.id&&ack.sha===job.sha&&ack.resourceId===job.resourceId&&resourceReceipt.receiptDigest===sha(bytes)&&ack.resourceReceipt?.receiptDigest===sha(bytes)&&nativeBuild&&producer.canonical(authenticated)===producer.canonical(proof),'Original authenticated customer settlement differs');
 return{kind:'aglit-authoritative-resource-settlement-v1',jobId:job.id,source:job.sha,resourceId:job.resourceId,outcome:'settled-success',receiptDigest:sha(bytes),verifiedAt:Date.now()};
}
module.exports={release,inspect,publicationSettlement,privateBytes,persist,assetNames,fileDigest,separateVerification,storageBackend,verifyServing,runNative};
