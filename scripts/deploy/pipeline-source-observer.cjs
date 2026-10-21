'use strict';
// Source observations never claim a release or acquire/release a build lease.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const gitAsync=require('node:util').promisify(require('node:child_process').execFile);
async function completeGitPaths(config,baseSha,headSha,headTree){
 if(![baseSha,headSha,headTree].every(value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value)))throw Error('Verified GitHub comparison identities required');
 const git=async args=>(await gitAsync('git',['--no-optional-locks',...args],{cwd:config.repo,encoding:'buffer',timeout:60000,maxBuffer:2000000,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}})).stdout;
 try{await git(['cat-file','-e',baseSha+'^{commit}']);await git(['cat-file','-e',headSha+'^{commit}']);}
 catch{
  // Fetch only the authenticated GitHub range's objects; do not change HEAD,
  // refs, FETCH_HEAD, tracked files or the source owner's checkout.
  const gh=config.githubExecutable||'gh',quote=value=>"'"+value.replace(/'/g,"'\\''")+"'";
  await git(['-c','credential.helper=','-c','credential.https://github.com.helper=!'+quote(gh)+' auth git-credential','-c','credential.useHttpPath=true','fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules','--no-write-fetch-head','--filter=blob:none','--','https://github.com/Aglit-AI/monorepo.git',baseSha,headSha]);
 }
 if((await git(['rev-parse',headSha+'^{tree}'])).toString('utf8').trim()!==headTree)throw Error('Observed GitHub tree differs from local comparison');
 await git(['merge-base','--is-ancestor',baseSha,headSha]);
 // --no-renames reports both removed and added paths, including every old/new
 // package path in a large folder rename. No worktree contents are inspected.
 const bytes=await git(['diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',baseSha,headSha,'--']);
 const decoded=bytes.toString('utf8');
 if(!Buffer.from(decoded,'utf8').equals(bytes)||decoded&&!decoded.endsWith('\0'))throw Error('Incomplete Git comparison paths');
 return decoded?decoded.slice(0,-1).split('\0'):[];
}
function createSourceObserver({config,configPath,buildPlatform,api,mobileSourceSha,sourceMetadataOnly=false}){
 if(typeof sourceMetadataOnly!=='boolean'||sourceMetadataOnly&&buildPlatform!=='mac')throw Error('Mac-only source metadata recovery required');
 if(mobileSourceSha!==undefined&&!/^[a-f0-9]{40}$/.test(mobileSourceSha))throw Error('Exact mobile source revision required');
 let capabilities=new Map();
 const reportChanges=async(source,cursor,head)=>{
    if(cursor&&cursor.version===1&&(cursor.headSha===null||/^[a-f0-9]{40}$/.test(cursor.headSha))&&cursor.headSha!==source.headSha){
     let paths=[],truncated=false;
     if(cursor.headSha){
      const raw=execFileSync(config.githubExecutable||'gh',['api','repos/Aglit-AI/monorepo/compare/'+cursor.headSha+'...'+source.headSha],{cwd:config.repo,encoding:'utf8',timeout:30000,maxBuffer:4000000});
      const comparison=JSON.parse(raw);
      if(comparison.status!=='ahead'||comparison.merge_base_commit?.sha!==cursor.headSha||!Array.isArray(comparison.files))throw Error('GitHub CD comparison is not an exact forward master range');
      paths=[...new Set(comparison.files.flatMap(file=>file.status==='renamed'&&file.previous_filename?[file.previous_filename,file.filename]:[file.filename]))];
      if(comparison.files.length>=300||paths.length>500)paths=await completeGitPaths(config,cursor.headSha,source.headSha,head.commit.tree.sha);
      truncated=paths.length>2000;
      if(truncated)paths=[];
     }
     const comparisons=[];
     if(cursor.deliverySourcePinsSupported===true){
      const baselines=cursor.deliveryBaselines;
      if(!Array.isArray(baselines)||baselines.length>12||baselines.some(b=>!b||typeof b.scope!=='string'||!/^[a-f0-9]{40}$/.test(b.sourceCommit)))throw Error('Invalid verified delivery baselines');
      for(const baseSha of new Set(baselines.map(b=>b.sourceCommit))){const net=baseSha===source.headSha?[]:await completeGitPaths(config,baseSha,source.headSha,head.commit.tree.sha);if(net.length>2000)throw Error('Incomplete net delivery comparison');comparisons.push({baseSha,paths:net});}
     }
     const report={action:'cd-report',baseSha:cursor.headSha,headSha:source.headSha,checkedAt:Date.now(),paths,truncated,...(cursor.deliverySourcePinsSupported===true?{comparisons}:{})};
     if(Buffer.byteLength(JSON.stringify(report),'utf8')>127000)throw Error('Complete Git comparison exceeds runner payload bound');
     await api(report);
    }
 };
 const reportSource=async()=>{
   let cursor;if(buildPlatform==='mac')try{cursor=await api({action:'cd-cursor'});}catch{/* Older Worker: no automatic release claim. */}
   if(buildPlatform==='win'){
    cursor=await api({action:'cd-cursor'});
    if(cursor?.version!==1||cursor.platformHostSourceObservationSupported!==true)throw Error('Windows host source observation isolation is unavailable; source unchanged');
   }
   if(sourceMetadataOnly&&(!cursor||cursor.version!==1||cursor.headSha!==null&&!/^[a-f0-9]{40}$/.test(cursor.headSha)))throw Error('Current canonical CD cursor required for metadata recovery');
   const github=route=>JSON.parse(execFileSync(config.githubExecutable||'gh',['api','repos/Aglit-AI/monorepo/'+route],{cwd:config.repo,encoding:'utf8',timeout:20000,maxBuffer:4000000}));
   const latest=github('commits?sha=master&per_page=20');
   const pins=buildPlatform==='mac'?(cursor?.mobileSourceShas??[]):[];
   if(!Array.isArray(pins)||pins.length>2||pins.some(sha=>typeof sha!=='string'||!/^[a-f0-9]{40}$/.test(sha)))throw Error('Invalid mobile CD source pins');
   const downloadPins=cursor?.customerDownloadProducerSupported===true?(cursor.downloadSourceShas??[]):[];
   const deliveryPins=cursor?.deliverySourcePinsSupported===true?cursor.deliverySourceShas:[];
   const verifiedCommits=require('./pipeline-mobile-source-history.cjs').verifiedMobileHistory(latest,[...pins,...(mobileSourceSha?[mobileSourceSha]:[])],github,downloadPins,deliveryPins);
   const commits=verifiedCommits.map(c=>({sha:c.sha,message:c.commit.message.split('\n')[0].slice(0,500),committedAt:c.commit.committer.date,url:c.html_url}));
   const mobileSource=mobileSourceSha?commits.find(c=>c.sha===mobileSourceSha):commits[0];
   if(!mobileSource)throw Error('Selected mobile source is outside the verified master history');
   const relevant=new Set([mobileSource.sha,...pins]);
   capabilities=new Map([...capabilities].filter(([sha])=>relevant.has(sha)));
   const sourceCapabilities=sha=>{
    if(capabilities.has(sha))return capabilities.get(sha);
    const sourceFile=file=>{const value=github('contents/'+file+'?ref='+sha);if(value.encoding!=='base64'||typeof value.content!=='string')throw Error('Unverified mobile source capability');return Buffer.from(value.content,'base64').toString('utf8');};
    try{
     const adapter=sourceFile('scripts/deploy/pipeline-resource-release.cjs'),ios=sourceFile('packages/mobile-app/scripts/deploy-ios.js');
     const value={paired:adapter.includes('authorization?.pairedMobileRelease')&&ios.includes('App Store target is not authorized for this Pipeline release')&&sourceFile('packages/mobile-app/scripts/deploy-android.js').includes('Paired Android targets are not authorized'),review:adapter.includes('authorization?.submitForReview')&&ios.includes('ensureManualAppStoreRelease')&&ios.includes('authorization?.submitForReview'),compileOnly:adapter.includes('authorization?.compileOnly')&&sourceFile('scripts/deploy/pipeline-local-ios.cjs').includes('Compilation-only Pipeline authorization required')&&ios.includes('Compilation-only Pipeline jobs cannot sign or upload')};
     value.automaticPublication=value.review&&adapter.includes('authorization.automaticPublication')&&ios.includes('ios-app-store-publication.cjs')&&sourceFile('scripts/deploy/ios-app-store-publication.cjs').includes('aglit-ios-publication-v1');
     capabilities.set(sha,value);return value;
    }catch{return {paired:false,review:false,automaticPublication:false,compileOnly:false};}
   };
   if(buildPlatform==='mac')for(const sha of relevant)sourceCapabilities(sha);
   const selected=capabilities.get(mobileSource.sha)??{paired:false,review:false,automaticPublication:false,compileOnly:false};
   const runtimeBranches=[];
   const source={branch:'master',headSha:commits[0].sha,checkedAt:Date.now(),commits,runtimeBranches,resourceAdapters:buildPlatform==='mac'?['public-worker','testflight','google-play','website','web-app']:[]};
   const downloadObservation=async()=>{
    const download=require('./pipeline-customer-download-producer.cjs');
    if(!download.references(config).some(p=>p.platform===buildPlatform))return{downloadProducers:[],resourceAdapters:[]};
    const pinned=cursor?.downloadSources??[];
    if(!Array.isArray(pinned)||pinned.length>2||pinned.some(p=>!p||!['mac','win'].includes(p.platform)||typeof p.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(p.sourceCommit))||new Set(pinned.map(p=>p.platform)).size!==pinned.length)throw Error('Bounded native download source pins required');
    const sourceSha=pinned.find(p=>p.platform===buildPlatform)?.sourceCommit??source.headSha;
    const commit=verifiedCommits.find(c=>c.sha===sourceSha);if(!commit)throw Error('Native download source is outside verified master history');
    const value=github('contents/packages/host-app/package.json?ref='+sourceSha);
    if(value.encoding!=='base64'||typeof value.content!=='string')throw Error('Verified customer host version unavailable');
    const version=JSON.parse(Buffer.from(value.content,'base64').toString('utf8')).version;
    if(download.usesContinuousVersion(config,buildPlatform))await completeGitPaths(config,sourceSha,sourceSha,commit.commit.tree.sha);
    const selected=download.select(config,buildPlatform,sourceSha,commit.commit.tree.sha,version);
    let sourceReady=false;
    if(download.adapterAvailable())try{
     const observed=github('contents/scripts/deploy/pipeline-customer-download-acceptance.cjs?ref='+sourceSha);
     sourceReady=observed.type==='file'&&observed.path==='scripts/deploy/pipeline-customer-download-acceptance.cjs'&&/^[a-f0-9]{40}$/.test(observed.sha)&&Number.isSafeInteger(observed.size)&&observed.size>0&&observed.size<=262144;
    }catch{/* A source without the fixed native producer stays unconnected. */}
    const ready=sourceReady;
    return{downloadProducers:selected?[selected.summary]:[],resourceAdapters:ready&&selected?['customer-download-'+buildPlatform]:[]};
   };
   const observeHostProducers=async admissionSupported=>{
    const configured=config.hostControllerProducers;
    if(configured!==undefined&&(!Array.isArray(configured)||configured.length>100))throw Error('Invalid host producer configuration');
    const producers=(configured??[]).map(value=>{
      const p=require('./pipeline-host-producer.cjs').parse(value);
      return {platform:p.platform,sourceCommit:p.sourceCommit,deviceIds:[...p.deviceIds],buildFlavor:p.buildFlavor??'customer-full'};
    }).filter(p=>p.platform===buildPlatform);
    if(!['mac','win'].includes(buildPlatform))throw Error('Native host producer observation required');
    if(admissionSupported&&config.hostControllerProducerRecipes!==undefined){
      const hostSources=cursor?.deliverySourcePinsSupported===true?cursor.hostSources:[];
      if(!Array.isArray(hostSources)||hostSources.length>2||hostSources.some(p=>!p||!['mac','win'].includes(p.platform)||!/^[a-f0-9]{40}$/.test(p.sourceCommit))||new Set(hostSources.map(p=>p.platform)).size!==hostSources.length)throw Error('Bounded host delivery sources required');
      const sourceSha=hostSources.find(p=>p.platform===buildPlatform)?.sourceCommit??source.headSha;
      const head=verifiedCommits.find(c=>c.sha===sourceSha);
      if(head?.sha!==sourceSha||typeof head?.commit?.tree?.sha!=='string'||!/^[a-f0-9]{40}$/.test(head.commit.tree.sha))throw Error('Verified canonical master tree unavailable');
      producers.push(...await require('./pipeline-host-producer-admission.cjs').observeAdmissions({config,configPath,platform:buildPlatform,sourceCommit:head.sha,sourceTree:head.commit.tree.sha}));
    }
    if(producers.length>100)throw Error('Host producer observation bound reached');
    return producers;
   };
   if(buildPlatform==='win'){
    // Negotiate read-only first. An older Worker must never receive the empty
    // legacy source shape and overwrite the independent Mac adapter observation.
    const producers=await observeHostProducers(true),checkedAt=Date.now();
    const download=cursor.customerDownloadProducerSupported===true?await downloadObservation():undefined;
    const observed=await api({action:'source',source:{...source,checkedAt,hostProducers:[{platform:'win',observedAt:checkedAt,count:producers.length,producers}],...(download?{downloadProducers:download.downloadProducers.map(p=>({...p,observedAt:checkedAt})),resourceAdapters:download.resourceAdapters}:{})}});
    return {headSha:source.headSha,mobileSourceSha:mobileSource.sha,iosReviewSubmissionSupported:observed.iosReviewSubmissionSupported===true,iosReviewSubmissionObserved:false,iosCompileOnlyObserved:false};
   }
   // A known capable backend must see platform revocation before this first
   // observation can schedule work against a prior fresh producer. Metadata-only
   // bootstrap remains non-admitting; unknown older APIs still negotiate first.
   const initialDownload=!sourceMetadataOnly&&cursor?.customerDownloadProducerSupported===true?await downloadObservation():undefined;
   const observed=await api({action:'source',source:{...source,...(initialDownload?{downloadProducers:initialDownload.downloadProducers.map(p=>({...p,observedAt:source.checkedAt})),resourceAdapters:[...source.resourceAdapters,...initialDownload.resourceAdapters]}:{})}});
   if(sourceMetadataOnly){
    // Bootstrap a stopped change report without advertising admissions that an
    // older serving listener cannot materialize. Host gates stay unqualified.
    await reportChanges(source,cursor,verifiedCommits[0]);
    return {headSha:source.headSha,sourceMetadataOnly:true,hostProducerObservationDeferred:true};
   }
   let modelProxy;
   if(buildPlatform==='mac'&&observed.modelProxyServiceSupported===true)modelProxy=await require('./pipeline-model-proxy.cjs').observe(config);
   const enriched={...source,checkedAt:Date.now(),commits,...(modelProxy?{modelProxy,resourceAdapters:[...source.resourceAdapters,'model-proxy']}:{})};let publish=Boolean(modelProxy);

   if(buildPlatform==='mac'&&observed.pairedMobileReleaseSupported===true){
    for(const sha of relevant){
     const commit=commits.find(c=>c.sha===sha),value=sourceCapabilities(sha);if(!commit)throw Error('Verified mobile source missing');
     commit.pairedMobileRelease=value.paired;
     if(observed.iosReviewSubmissionSupported===true)commit.iosReviewSubmission=value.review;
     if(observed.iosAutomaticPublicationSupported===true)commit.iosAutomaticPublication=value.automaticPublication;
     if(observed.iosCompileOnlySupported===true)commit.iosCompileOnly=value.compileOnly;
    }
    publish=true;
   }
   if(buildPlatform==='mac'&&observed.mobileStoreReviewsSupported===true){
    enriched.mobileStores=await require('./pipeline-mobile-stores.cjs').observe(config);
    enriched.checkedAt=Date.now();publish=true;
   }
   if(observed.hostProducerSummarySupported===true){
    // Report the actually loaded configuration only. Do not publish private
    // paths, signer identities, profiles or credentials, or imply qualification.
    const producers=await observeHostProducers(observed.hostProducerAdmissionSupported===true);
    enriched.hostProducers=[{platform:buildPlatform,observedAt:enriched.checkedAt,count:producers.length,producers}];publish=true;
   }
   if(observed.customerDownloadProducerSupported===true){
    const download=initialDownload??await downloadObservation();enriched.downloadProducers=download.downloadProducers.map(p=>({...p,observedAt:enriched.checkedAt}));
    enriched.resourceAdapters.push(...download.resourceAdapters);publish=true;
   }
   if(publish)await api({action:'source',source:enriched});
   // Source changes have their own exact GitHub proof, independent of native host admissions.
   if(buildPlatform==='mac')await reportChanges(source,cursor,verifiedCommits[0]);
   // The original installed listener may advance its local engine only after
   // the existing handoff job is verified. A deferred update cannot publish or
   // replay a native release and never performs a cloud status read.
   if(buildPlatform==='mac')try{await require('./pipeline-device-upgrade.cjs').updateDeviceEngine(config);}catch{}
   return {headSha:source.headSha,mobileSourceSha:mobileSource.sha,iosReviewSubmissionSupported:observed.iosReviewSubmissionSupported===true,iosReviewSubmissionObserved:observed.iosReviewSubmissionSupported===true&&selected.review,iosAutomaticPublicationObserved:observed.iosAutomaticPublicationSupported===true&&selected.automaticPublication,iosCompileOnlyObserved:observed.iosCompileOnlySupported===true&&selected.compileOnly};
  };
 return reportSource;
}
module.exports={createSourceObserver,completeGitPaths};
if(require.main===module){
 (async()=>{
  const args=process.argv.slice(2);
  const platform=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
  if(!platform||!(args.length===0||platform==='mac'&&(args.length===1&&args[0]==='--source-metadata-only'||args.length===2&&args[0]==='--verify-mobile-source'&&/^[a-f0-9]{40}$/.test(args[1]))))throw Error('Native source observer and exact optional Mac mobile revision required');
  const configFile=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
  const custody=platform==='win'?require('./customer-controller-windows-custody.cjs'):null;
  const config=JSON.parse(custody?custody.heldProtectedWindowsFileBytes(configFile,65536):fs.readFileSync(configFile,'utf8'));
  if(!path.isAbsolute(config.repo)||!path.isAbsolute(config.buildCredentialPath)||!path.isAbsolute(config.ingressCredentialPath))throw Error('Existing source observer configuration required');
  const credentials=custody?custody.heldPrivateWindowsBatch([config.buildCredentialPath,config.ingressCredentialPath],65536):[config.buildCredentialPath,config.ingressCredentialPath].map(file=>fs.readFileSync(file));
  const [token,ingress]=credentials.map(bytes=>bytes.toString('utf8').trim());
  if(!token||!ingress)throw Error('Existing native source credentials required');
  const api=async body=>{
   const response=await fetch(require('./pipeline-runner-endpoint.cjs').pipelineRunnerEndpoint(config),{method:'POST',headers:{Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':ingress,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
   if(!response.ok)throw Error('Source observation denied');return response.json();
  };
  const observed=await createSourceObserver({config,configPath:configFile,buildPlatform:platform,api,mobileSourceSha:args[0]==='--verify-mobile-source'?args[1]:undefined,sourceMetadataOnly:args[0]==='--source-metadata-only'})();
  console.log(JSON.stringify({...observed,buildLeaseChanged:false}));
 })().catch(()=>{console.error('Source observation unavailable; release gates unchanged');process.exitCode=1;});
}
