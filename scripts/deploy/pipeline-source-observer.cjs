'use strict';
// Source observations never claim a release or acquire/release a build lease.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
function createSourceObserver({config,buildPlatform,api,mobileSourceSha}){
 if(mobileSourceSha!==undefined&&!/^[a-f0-9]{40}$/.test(mobileSourceSha))throw Error('Exact mobile source revision required');
 let pairedSourceSha,pairedSourceCapability=false,iosReviewSourceCapability=false,iosAutomaticPublicationCapability=false,iosCompileOnlyCapability=false;
 const reportSource=async()=>{
   const raw=execFileSync(config.githubExecutable||'gh',['api','repos/Aglit-AI/monorepo/commits?sha=master&per_page=20'],{cwd:config.repo,encoding:'utf8',timeout:20000,maxBuffer:1000000});
   const verifiedCommits=JSON.parse(raw);
   const commits=verifiedCommits.map(c=>({sha:c.sha,message:c.commit.message.split('\n')[0].slice(0,500),committedAt:c.commit.committer.date,url:c.html_url}));
   const mobileSource=mobileSourceSha?commits.find(c=>c.sha===mobileSourceSha):commits[0];
   if(!mobileSource)throw Error('Selected mobile source is outside the verified master history');
   if(buildPlatform==='mac'&&pairedSourceSha!==mobileSource.sha){
    // Admit this capability only from the exact selected source, not the runner version.
    const sourceFile=file=>{const value=JSON.parse(execFileSync(config.githubExecutable||'gh',['api','repos/Aglit-AI/monorepo/contents/'+file+'?ref='+mobileSource.sha],{cwd:config.repo,encoding:'utf8',timeout:20000,maxBuffer:1000000}));if(value.encoding!=='base64'||typeof value.content!=='string')throw Error('Unverified mobile source capability');return Buffer.from(value.content,'base64').toString('utf8');};
    try{const adapter=sourceFile('scripts/deploy/pipeline-resource-release.cjs'),ios=sourceFile('packages/mobile-app/scripts/deploy-ios.js');pairedSourceCapability=adapter.includes('authorization?.pairedMobileRelease')&&ios.includes('App Store target is not authorized for this Pipeline release')&&sourceFile('packages/mobile-app/scripts/deploy-android.js').includes('Paired Android targets are not authorized');iosReviewSourceCapability=adapter.includes('authorization?.submitForReview')&&ios.includes('ensureManualAppStoreRelease')&&ios.includes('authorization?.submitForReview');iosAutomaticPublicationCapability=iosReviewSourceCapability&&adapter.includes('authorization.automaticPublication')&&ios.includes('ios-app-store-publication.cjs')&&sourceFile('scripts/deploy/ios-app-store-publication.cjs').includes('aglit-ios-publication-v1');iosCompileOnlyCapability=adapter.includes("authorization?.compileOnly")&&sourceFile("scripts/deploy/pipeline-local-ios.cjs").includes("Compilation-only Pipeline authorization required")&&ios.includes("Compilation-only Pipeline jobs cannot sign or upload");pairedSourceSha=mobileSource.sha;}catch{pairedSourceCapability=false;iosReviewSourceCapability=false;iosAutomaticPublicationCapability=false;iosCompileOnlyCapability=false;pairedSourceSha=undefined;}
   }
   const runtimeBranches=[];
   const source={branch:'master',headSha:commits[0].sha,checkedAt:Date.now(),commits,runtimeBranches,resourceAdapters:buildPlatform==='mac'?['public-worker','testflight','google-play','website','web-app']:[]};
   // Publish the legacy shape first so an older API can still admit its own update.
   const observed=await api({action:'source',source});
   let modelProxy;
   if(buildPlatform==='mac'&&observed.modelProxyServiceSupported===true)modelProxy=await require('./pipeline-model-proxy.cjs').observe(config);
   const enriched={...source,checkedAt:Date.now(),commits,...(modelProxy?{modelProxy,resourceAdapters:[...source.resourceAdapters,'model-proxy']}:{})};let publish=Boolean(modelProxy);

   if(buildPlatform==='mac'&&observed.pairedMobileReleaseSupported===true){
    mobileSource.pairedMobileRelease=pairedSourceCapability;
    if(observed.iosReviewSubmissionSupported===true)mobileSource.iosReviewSubmission=iosReviewSourceCapability;
    if(observed.iosAutomaticPublicationSupported===true)mobileSource.iosAutomaticPublication=iosAutomaticPublicationCapability;
    if(observed.iosCompileOnlySupported===true)mobileSource.iosCompileOnly=iosCompileOnlyCapability;
    publish=true;
   }
   if(observed.hostProducerSummarySupported===true){
    // Report the actually loaded configuration only. Do not publish private
    // paths, signer identities, profiles or credentials, or imply qualification.
    const configured=config.hostControllerProducers;
    if(configured!==undefined&&(!Array.isArray(configured)||configured.length>100))throw Error('Invalid host producer configuration');
    const producers=(configured??[]).map(value=>{
      const p=require('./pipeline-host-producer.cjs').parse(value);
      return {platform:p.platform,sourceCommit:p.sourceCommit,deviceIds:[...p.deviceIds],buildFlavor:p.buildFlavor??'customer-full'};
    }).filter(p=>p.platform===buildPlatform);
    if(!['mac','win'].includes(buildPlatform))throw Error('Native host producer observation required');
    if(observed.hostProducerAdmissionSupported===true&&config.hostControllerProducerRecipes!==undefined){
      const head=verifiedCommits[0];
      if(head?.sha!==source.headSha||typeof head?.commit?.tree?.sha!=='string'||!/^[a-f0-9]{40}$/.test(head.commit.tree.sha))throw Error('Verified canonical master tree unavailable');
      producers.push(...await require('./pipeline-host-producer-admission.cjs').observeAdmissions({config,platform:buildPlatform,sourceCommit:head.sha,sourceTree:head.commit.tree.sha}));
    }
    if(producers.length>100)throw Error('Host producer observation bound reached');
    enriched.hostProducers=[{platform:buildPlatform,observedAt:enriched.checkedAt,count:producers.length,producers}];publish=true;
   }
   if(publish)await api({action:'source',source:enriched});
   // The CD cursor lives in the state service, not in this listener's checkout.
   // An older Worker has no cursor action and retains the existing manual path.
   if(buildPlatform==='mac'){
    let cursor;try{cursor=await api({action:'cd-cursor'});}catch{/* Older Worker: no automatic release claim. */}
    if(cursor&&cursor.version===1&&(cursor.headSha===null||/^[a-f0-9]{40}$/.test(cursor.headSha))&&cursor.headSha!==source.headSha){
     let paths=[],truncated=false;
     if(cursor.headSha){
      const raw=execFileSync(config.githubExecutable||'gh',['api','repos/Aglit-AI/monorepo/compare/'+cursor.headSha+'...'+source.headSha],{cwd:config.repo,encoding:'utf8',timeout:30000,maxBuffer:4000000});
      const comparison=JSON.parse(raw);
      if(comparison.status!=='ahead'||comparison.merge_base_commit?.sha!==cursor.headSha||!Array.isArray(comparison.files))throw Error('GitHub CD comparison is not an exact forward master range');
      paths=[...new Set(comparison.files.flatMap(file=>file.status==='renamed'&&file.previous_filename?[file.previous_filename,file.filename]:[file.filename]))];
      truncated=comparison.files.length>=300||paths.length>500;
      if(truncated)paths=[];
     }
     await api({action:'cd-report',baseSha:cursor.headSha,headSha:source.headSha,checkedAt:Date.now(),paths,truncated});
    }
   }
   return {headSha:source.headSha,mobileSourceSha:mobileSource.sha,iosReviewSubmissionSupported:observed.iosReviewSubmissionSupported===true,iosReviewSubmissionObserved:observed.iosReviewSubmissionSupported===true&&iosReviewSourceCapability,iosAutomaticPublicationObserved:observed.iosAutomaticPublicationSupported===true&&iosAutomaticPublicationCapability,iosCompileOnlyObserved:observed.iosCompileOnlySupported===true&&iosCompileOnlyCapability};
  };
 return reportSource;
}
module.exports={createSourceObserver};
if(require.main===module){
 (async()=>{
  const args=process.argv.slice(2);
  if(!(args.length===0||args.length===2&&args[0]==='--verify-mobile-source'&&/^[a-f0-9]{40}$/.test(args[1]))||process.platform!=='darwin'||process.arch!=='arm64')throw Error('Native Mac source observer and exact optional mobile revision required');
  const config=JSON.parse(fs.readFileSync(process.env.AGLIT_PIPELINE_RUNNER_CONFIG,'utf8'));
  if(!path.isAbsolute(config.repo)||!path.isAbsolute(config.buildCredentialPath)||!path.isAbsolute(config.ingressCredentialPath))throw Error('Existing source observer configuration required');
  const token=fs.readFileSync(config.buildCredentialPath,'utf8').trim(),ingress=fs.readFileSync(config.ingressCredentialPath,'utf8').trim();
  const api=async body=>{
   const response=await fetch('https://pipeline.aglit.ai/api/pipeline/runner',{method:'POST',headers:{Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':ingress,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
   if(!response.ok)throw Error('Source observation denied');return response.json();
  };
  const observed=await createSourceObserver({config,buildPlatform:'mac',api,mobileSourceSha:args[1]})();
  console.log(JSON.stringify({...observed,buildLeaseChanged:false}));
 })().catch(()=>{console.error('Source observation unavailable; release gates unchanged');process.exitCode=1;});
}
