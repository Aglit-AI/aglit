'use strict';
// Read-only recovery for releases which failed before creating a candidate.
// Unknown candidates preserve quarantine. A verified sealed web snapshot may end
// only a stopped attempt; its publication outcome stays unknown. Empty source preparation
// can fail independently of a previously existing Apple build.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const {parseEnv,isDeepStrictEqual}=require('node:util');
const {buildWorkspace}=require('./pipeline-build-workspace.cjs');
const {pipelineRoot}=require('./pipeline-build-lane.cjs');
// Local compilation reserves native/ before it starts. An empty reservation is
// source preparation only; any file, extra entry or uncertain custody retains quarantine.
function emptyMobilePreparation(output){
 try{
  const privateDirectory=directory=>{const s=fs.lstatSync(directory);return s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(directory)===directory&&s.uid===process.getuid()&&!(s.mode&0o077);};
  if(!privateDirectory(output))return false;
  const entries=fs.readdirSync(output);
  if(!entries.length)return true;
  if(entries.length!==1||entries[0]!=='native')return false;
  const native=path.join(output,'native');
  return privateDirectory(native)&&fs.readdirSync(native).length===0;
 }catch{return false;}
}
function recordInspectionFailure(config,job,stage,error){
 try{
  const root=path.join(config.stateDirectory,'resource-inspection-receipts');
  fs.mkdirSync(root,{recursive:true,mode:0o700});const stat=fs.lstatSync(root);
  if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o077)||stat.uid!==process.getuid())return;
  const token=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(value)?value:undefined;
  const value={targetJobId:job.targetJobId,stage,checkedAt:Date.now(),code:token(error?.code),signal:token(error?.signal),name:token(error?.name),status:Number.isInteger(error?.status)?error.status:undefined};
  fs.writeFileSync(path.join(root,job.targetJobId+'-'+stage+'-'+Date.now()+'-'+process.pid+'.json'),JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});
 }catch{} // Diagnostics never change ownership or turn uncertainty into success.
}

function inspectPublicWorker(config,job){
 const workspace=buildWorkspace(config,job.targetJobId);
 const roots=[workspace.root,workspace.source,
  path.join(path.dirname(config.stateDirectory),'builds','pipeline','jobs',job.targetJobId),
  path.join(config.stateDirectory,'candidates',job.targetJobId),
  path.join(workspace.base,'candidates',job.targetJobId)];
 let preparationState='absent',runnerState='unknown',retainedPreparation;
 const legacy=roots[2];
 if(workspace.legacySource)roots.push(workspace.legacySource);
 const partialTypeScriptOnly=source=>{
  const api=path.join(source,'packages/public-api'),dist=path.join(api,'dist');
  const pkg=JSON.parse(fs.readFileSync(path.join(api,'package.json'),'utf8'));
  const options=JSON.parse(fs.readFileSync(path.join(api,'tsconfig.json'),'utf8')).compilerOptions;
  // This exact frozen chain must complete all dry-run bundles before publishing.
  if(options.rootDir!=='./src'||options.outDir!=='./dist'||pkg.scripts?.['build:compile:raw']!=='tsc && pnpm run build:workers'||
   pkg.scripts?.['deploy:production']!=='node ../../scripts/deploy/with-heavy-deploy-lease.js --label public-api-production -- sh -c "pnpm run build:raw && pnpm run security-scan && node infra/scripts/deploy-hybrid.js"')return false;
  const workers=['public-api','subdomain','third-party-api','notification'];
  if(pkg.scripts?.['build:workers']!==workers.map(w=>'pnpm run build:worker-'+w).join(' && '))return false;
  const configs={'public-api':'',subdomain:' --config wrangler-subdomain-proxy.toml','third-party-api':' --config wrangler-third-party-api.toml',notification:' --config wrangler-notification.toml'};
  for(const worker of workers)if(pkg.scripts['build:worker-'+worker]!=='wrangler deploy --dry-run --outdir dist/bundle/'+worker+configs[worker])return false;
  try{fs.lstatSync(path.join(dist,'bundle'));return false;}catch(error){if(error.code!=='ENOENT')throw error;}
  let count=0,bytes=0;
  const visit=(directory,depth)=>{
   const stat=fs.lstatSync(directory);
   if(depth>16||!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||fs.realpathSync(directory)!==directory)return false;
   for(const entry of fs.readdirSync(directory)){
    if(++count>25000)return false;
    const file=path.join(directory,entry),s=fs.lstatSync(file);
    if(s.isSymbolicLink()||s.uid!==process.getuid())return false;
    if(s.isDirectory()){if(!visit(file,depth+1))return false;continue;}
    if(!s.isFile()||(bytes+=s.size)>200*1024*1024)return false;
    const relative=path.relative(dist,file);
    const input=relative.endsWith('.d.ts')?relative.slice(0,-5)+'.ts':relative.endsWith('.js')?relative.slice(0,-3)+'.ts':relative.endsWith('.json')?relative:null;
    if(!input)return false;
    const original=path.join(api,'src',input);
    const sourceStat=fs.lstatSync(original);
    if(!sourceStat.isFile()||sourceStat.isSymbolicLink()||fs.realpathSync(original)!==original)return false;
    if(input.endsWith('.json')&&!isDeepStrictEqual(JSON.parse(fs.readFileSync(file,'utf8')),JSON.parse(fs.readFileSync(original,'utf8'))))return false;
   }
   return true;
  };
  // Preserve compiler cache bytes. No ready bundle or arbitrary artifact is admitted.
  return visit(dist,0);
 };
 const isSourceOnly=root=>{
  const source=root===legacy?path.join(root,'source'):root;
  const stat=fs.lstatSync(root);
  if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(root)!==root)return false;
  if(root===legacy&&fs.readdirSync(root).join(',')!=='source')return false;
  const ss=fs.lstatSync(source);if(!ss.isDirectory()||ss.isSymbolicLink()||fs.realpathSync(source)!==source)return false;
  if(execFileSync('git',['rev-parse','HEAD'],{cwd:source,encoding:'utf8',timeout:5000}).trim()!==job.sha)return false;
  // Preparation regenerates tracked contracts/UI before tsc. Preserve those
  // exact output paths; every authored source edit still prevents recovery.
  const changed=execFileSync('git',['diff','--name-only','-z','HEAD'],{cwd:source,encoding:'utf8',timeout:5000}).split('\0').filter(Boolean);
  const pipelinePackage=path.relative(source,require('./pipeline-package-root.cjs').pipelinePackageRoot(source)).split(path.sep).join('/');
  const generated=name=>name===pipelinePackage+'/data/generated-enterprise-workspaces.json'||name==='packages/public-api-client/src/generated-routes.ts'||name.startsWith('packages/public-api/remote-access-dist/');
  if(changed.some(name=>job.resourceId!=='public-worker'||!generated(name)))return false;
  for(const name of ['payload','outputs','resource-receipt.json','packages/web-app/dist','packages/web-app/dist-app']){
   try{fs.lstatSync(path.join(source,name));return false;}catch(error){if(error.code!=='ENOENT')throw error;}
  }
  let hasCompilerOutput=false;
  try{fs.lstatSync(path.join(source,'packages/public-api/dist'));hasCompilerOutput=true;}catch(error){if(error.code!=='ENOENT')throw error;}
  if(hasCompilerOutput&&(job.resourceId!=='public-worker'||!partialTypeScriptOnly(source)))return false;
  // The frozen publication path requires Worker compilation before any upload.
  if(job.resourceId==='public-worker'){
   const pkg=JSON.parse(fs.readFileSync(path.join(source,'packages/public-api/package.json'),'utf8'));
   return pkg.scripts?.['deploy:production']?.includes('pnpm run build:raw')&&
    (pkg.scripts?.['build:raw']?.includes('tsc')||pkg.scripts?.['build:raw']?.includes('pnpm run build:compile')&&pkg.scripts?.['build:compile']?.includes('verify-public-api-release-source.cjs')&&pkg.scripts?.['build:compile:raw']?.includes('tsc && pnpm run build:workers'));
  }
  const pkg=JSON.parse(fs.readFileSync(path.join(source,'packages/web-app/package.json'),'utf8'));
  const adapter=fs.readFileSync(path.join(source,'scripts/deploy/pipeline-resource-release.cjs'),'utf8');
  return ['website','web-app'].includes(job.resourceId)&&pkg.scripts?.[job.resourceId==='website'?'build:raw':'build:app:raw']?.includes('tsc')&&adapter.includes("pnpm(['--filter','@aglit-ai/web-app','run',resource==='website'?'build':'build:app'])")&&adapter.indexOf("pnpm(['--filter','@aglit-ai/web-app'")<adapter.indexOf("'wrangler','pages','deploy'");
 };
 const persistentJobOnly=()=>{
  const stat=fs.lstatSync(workspace.root);
  if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(workspace.root)!==workspace.root||(stat.mode&0o077)||stat.uid!==process.getuid())return false;
  const entries=fs.readdirSync(workspace.root);
  if(entries.some(name=>!['outputs','release-authorization.json','source-provenance.json'].includes(name))||!entries.includes('source-provenance.json'))return false;
  for(const name of entries.filter(name=>name!=='outputs')){
   const s=fs.lstatSync(path.join(workspace.root,name));if(!s.isFile()||s.isSymbolicLink()||(s.mode&0o077)||s.uid!==process.getuid()||s.size>32768)return false;
  }
  const output=fs.lstatSync(workspace.outputs);if(!output.isDirectory()||output.isSymbolicLink()||fs.realpathSync(workspace.outputs)!==workspace.outputs||fs.readdirSync(workspace.outputs).length)return false;
  const value=JSON.parse(fs.readFileSync(path.join(workspace.root,'source-provenance.json'),'utf8'));
  // The read-only sidecar can run a different Node major from the compiler.
  // Bind its recorded lane to this target, then verify the exact source/tree.
  const source=value.sourceRoot,target={'public-worker':'public-api',website:'web/site','web-app':'web/app'}[job.resourceId];
  if(typeof source!=='string'||!path.isAbsolute(source)||!target)return false;
  const lane=require('./pipeline-lane-layout.cjs').sourceLaneWithin(path.join(pipelineRoot(config),target),source,job.sha,new RegExp('^'+process.platform+'-'+process.arch+'-node[1-9][0-9]*$'));
  if(!lane)return false;
  if(Object.keys(value).sort().join(',')!=='jobId,sourceCommit,sourceRoot,sourceTree,version'||value.version!==1||value.jobId!==job.targetJobId||value.sourceCommit!==job.sha||value.sourceRoot!==source||!isSourceOnly(source)||!fs.lstatSync(path.join(source,'.git')).isDirectory())return false;
  if(execFileSync('git',['rev-parse','HEAD^{tree}'],{cwd:source,encoding:'utf8',timeout:5000}).trim()!==value.sourceTree)return false;
  roots.push(source);return true;
 };
 try{for(const root of new Set(roots)){
  try{fs.lstatSync(root);}catch(error){if(error.code==='ENOENT')continue;throw error;}
  // A closed preflight can leave only its authenticated lifecycle and empty outputs.
  // This proves no preparation; publication remains unknown and all files stay retained.
  if(root===workspace.root&&['public-worker','website'].includes(job.resourceId)&&require('./pipeline-resource-lifecycle.cjs').inspectStoppedResourcePreflight(config,job))continue;
  const emptyOutputs=root===workspace.root&&fs.lstatSync(root).isDirectory()&&!fs.lstatSync(root).isSymbolicLink()&&fs.realpathSync(root)===root&&fs.readdirSync(root).join(',')==='outputs'&&fs.lstatSync(workspace.outputs).isDirectory()&&!fs.lstatSync(workspace.outputs).isSymbolicLink()&&!fs.readdirSync(workspace.outputs).length;
  if(emptyOutputs||root===workspace.root&&persistentJobOnly()||((root===legacy||root===workspace.source||root===workspace.legacySource)&&isSourceOnly(root))){
   if(preparationState==='absent')preparationState='source-only';
  }else preparationState='present';
 }}catch{preparationState='unknown';}
 if(job.resourceId==='public-worker'&&preparationState==='present')try{
  const provenance=JSON.parse(fs.readFileSync(path.join(workspace.root,'source-provenance.json'),'utf8')),source=provenance.sourceRoot;
  const lane=require('./pipeline-lane-layout.cjs').sourceLaneWithin(path.join(pipelineRoot(config),'public-api'),source,job.sha,new RegExp('^'+process.platform+'-'+process.arch+'-node[1-9][0-9]*$'));
  if(!lane||!fs.lstatSync(path.join(source,'.git')).isDirectory())throw Error('Unbound retained compiler source');
  for(const root of new Set(roots)){
   if(root===workspace.root||root===source||!fs.existsSync(root))continue;
   if(![legacy,workspace.source,workspace.legacySource].includes(root)||!isSourceOnly(root))throw Error('Another candidate remains protected');
  }
  retainedPreparation=require('./pipeline-web-retained-preparation.cjs').readRetainedWebPreparation({root:source,output:workspace.outputs,jobId:job.targetJobId,sha:job.sha,gitRoot:source,config,job});
  roots.push(source);
 }catch{}
 try{
  const processes=execFileSync('/bin/ps',['-axo','pid=,command='],{encoding:'utf8',timeout:5000,maxBuffer:4000000});
  const cwd=execFileSync('/usr/sbin/lsof',['-a','-d','cwd','-Fpn'],{encoding:'utf8',timeout:10000,maxBuffer:4000000});
  runnerState=processes.split('\n').some(line=>{const m=line.match(/^\s*(\d+)\s+(.*)$/);return m&&Number(m[1])!==process.pid&&m[2].includes(job.targetJobId);})||cwd.split('\n').some(line=>line.startsWith('n')&&roots.some(root=>line.slice(1)===root||line.slice(1).startsWith(root+path.sep)))?'active':'idle';
 }catch{}
 return {targetJobId:job.targetJobId,expectedUpdatedAt:job.expectedUpdatedAt,checkedAt:Date.now(),runnerState,devices:[],resource:{resourceId:job.resourceId,sha:job.sha,preparationState,publicationState:'unknown',...(retainedPreparation?{retainedPreparation}:{})}};
}

// Android recovery is deliberately limited to a stopped pre-upload attempt.
// No signed bundle, Play edit or publication outcome is adopted or retried.
// Qualification is exact reviewed adapter content, never an inferred upload result.
const {closedAndroidLeaseQualified}=require('./pipeline-android-preparation-proof.cjs');
function inspectAndroidPreparation(config,job){
 // No lane, child or artifact ever existed: use the same canonical closed
 // preflight proof as iOS and Worker recovery, without adopting an upload.
 if(require('./pipeline-resource-lifecycle.cjs').inspectStoppedResourcePreflight(config,job))return {targetJobId:job.targetJobId,expectedUpdatedAt:job.expectedUpdatedAt,checkedAt:Date.now(),runnerState:'idle',devices:[],resource:{resourceId:'google-play',sha:job.sha,preparationState:'source-only',publicationState:'unknown'}};
 let preparationState='unknown',runnerState='unknown';
 try{
  const workspace=buildWorkspace(config,job.targetJobId);
  if(!emptyMobilePreparation(workspace.outputs)||fs.readdirSync(workspace.outputs).length)throw Error('Retained Android output');
  const provenancePath=path.join(workspace.root,'source-provenance.json'),st=fs.lstatSync(provenancePath);
  if(!st.isFile()||st.isSymbolicLink()||(st.mode&0o077)||st.uid!==process.getuid()||st.size>32768)throw Error('Unknown Android provenance');
  const raw=fs.readFileSync(provenancePath),p=JSON.parse(raw),source=p.sourceRoot;
  if(Object.keys(p).sort().join(',')!=='jobId,sourceCommit,sourceRoot,sourceTree,version'||p.version!==1||p.jobId!==job.targetJobId||p.sourceCommit!==job.sha||typeof source!=='string'||!path.isAbsolute(source))throw Error('Unbound Android source');
  const lane=require('./pipeline-lane-layout.cjs').sourceLaneWithin(path.join(pipelineRoot(config),'mobile/android'),source,job.sha,new RegExp('^'+process.platform+'-'+process.arch+'-node[1-9][0-9]*$'));
  if(!lane||fs.realpathSync(source)!==source||!fs.lstatSync(path.join(source,'.git')).isDirectory())throw Error('Unknown Android lane');
  const ownerPath=path.join(path.dirname(source),'source-owner.json'),os=fs.lstatSync(ownerPath),ownerBytes=fs.readFileSync(ownerPath);
  if(!os.isFile()||os.isSymbolicLink()||(os.mode&0o077)||os.uid!==process.getuid()||os.size>32768||!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,source,JSON.parse(ownerBytes)))throw Error('Unknown Android owner');
  const git=args=>execFileSync('git',args,{cwd:source,encoding:'utf8',timeout:5000}).trim();
  if(git(['rev-parse','HEAD'])!==job.sha||git(['rev-parse','HEAD^{tree}'])!==p.sourceTree)throw Error('Android source changed');
  require('./pipeline-generated-route-proof.cjs').inspectGeneratedRoute(source,job.sha);
  const app=JSON.parse(fs.readFileSync(path.join(source,'packages/mobile-app/app.json'))),pkg=JSON.parse(fs.readFileSync(path.join(source,'packages/mobile-app/package.json')));
  if(app.expo?.android?.package!=='ai.aglit.mobile'||!Number.isSafeInteger(app.expo.android.versionCode)||app.expo.android.versionCode<1||app.expo.version!==pkg.version)throw Error('Unknown Android native identity');
  for(const root of [workspace.source,path.join(config.stateDirectory,'candidates',job.targetJobId),path.join(workspace.base,'candidates',job.targetJobId),path.join(path.dirname(config.stateDirectory),'builds/pipeline/jobs',job.targetJobId)])if(fs.existsSync(root))throw Error('Another retained preparation');
  if(!require('./pipeline-resource-lifecycle.cjs').inspectStoppedResourcePreparation(config,job,source,closedAndroidLeaseQualified(source)))throw Error('Android occurrence still protected');
  const cwd=execFileSync('/usr/sbin/lsof',['-a','-d','cwd','-Fpn'],{encoding:'utf8',timeout:10000,maxBuffer:4000000});
  if(cwd.split('\n').some(line=>line.startsWith('n')&&(line.slice(1)===source||line.slice(1).startsWith(source+path.sep))))throw Error('Android source remains in use');
  require('./pipeline-generated-route-proof.cjs').inspectGeneratedRoute(source,job.sha);
  if(git(['rev-parse','HEAD'])!==job.sha||!fs.readFileSync(ownerPath).equals(ownerBytes)||!fs.readFileSync(provenancePath).equals(raw)||fs.readdirSync(workspace.outputs).length||!require('./pipeline-resource-lifecycle.cjs').inspectStoppedResourcePreparation(config,job,source,closedAndroidLeaseQualified(source)))throw Error('Android preparation changed');
  preparationState='source-only';runnerState='idle';
 }catch{} // Every unknown input or retained artifact keeps the original quarantine.
 return {targetJobId:job.targetJobId,expectedUpdatedAt:job.expectedUpdatedAt,checkedAt:Date.now(),runnerState,devices:[],resource:{resourceId:'google-play',sha:job.sha,preparationState,publicationState:'unknown'}};
}

function inspect(config,job){
 if(['customer-download-mac','customer-download-win'].includes(job.resourceId)){
  if(job.action!=='reconcile'||job.reconciliationTargetAction!=='resource-release'||!Array.isArray(job.deviceIds)||job.deviceIds.length||!/^[-A-Za-z0-9._]{1,128}$/.test(job.targetJobId)||!Number.isSafeInteger(job.expectedUpdatedAt)||!/^[a-f0-9]{40}$/.test(job.sha))throw Error('Invalid customer resource inspection binding');
  return require('./pipeline-customer-download-release.cjs').inspect(config,job);
 }
 if(job.action!=='reconcile'||job.reconciliationTargetAction!=='resource-release'||!['testflight','google-play','public-worker','website','web-app'].includes(job.resourceId)||job.deviceIds.length||!/^[-A-Za-z0-9._]{1,128}$/.test(job.targetJobId)||!Number.isSafeInteger(job.expectedUpdatedAt)||!/^[a-f0-9]{40}$/.test(job.sha))throw Error('Invalid resource inspection binding');
 if(job.resourceId==='google-play')return inspectAndroidPreparation(config,job);
 if(['public-worker','website','web-app'].includes(job.resourceId))return inspectPublicWorker(config,job);
 const read=file=>execFileSync('git',['show',job.sha+':'+file],{cwd:config.repo,encoding:'utf8',timeout:10000,maxBuffer:256000});
 const app=JSON.parse(read('packages/mobile-app/app.json'));
 const pkg=JSON.parse(read('packages/mobile-app/package.json'));
 const plist=read('packages/mobile-app/ios/AglitAI/Info.plist');
 const version=app.expo?.version,build=app.expo?.ios?.buildNumber;
 if(app.expo?.ios?.bundleIdentifier!=='ai.aglit.mobile'||version!==pkg.version||!/^\d+\.\d+\.\d+$/.test(version)||!/^\d+$/.test(build)||plist.match(/<key>CFBundleVersion<\/key>\s*<string>(\d+)<\/string>/)?.[1]!==build)throw Error('Frozen mobile identity is inconsistent');
 const workspace=buildWorkspace(config,job.targetJobId);
 const legacy=path.join(path.dirname(config.stateDirectory),'builds','pipeline','jobs',job.targetJobId);
 const roots=[workspace.root,workspace.source,legacy,path.join(config.stateDirectory,'candidates',job.targetJobId),path.join(path.dirname(config.stateDirectory),'pipeline-sources',job.targetJobId)];
 if(config.artifactDirectory){
  if(!path.isAbsolute(config.artifactDirectory))throw Error('Invalid artifact root');
  roots.push(path.join(config.artifactDirectory,'jobs',job.targetJobId),path.join(config.artifactDirectory,'candidates',job.targetJobId));
 }
 let preparationState='absent',unsignedReceipt,persistentSourceOnly=false;
 try{
  const nativeOutput=path.join(workspace.outputs,'native');
  let hasNativeArchive=false;
  const beforeNativeRecipe=fs.existsSync(nativeOutput)&&emptyMobilePreparation(workspace.outputs);
  if(fs.existsSync(nativeOutput)){
   const nativeStat=fs.lstatSync(nativeOutput);
   if(!nativeStat.isDirectory()||nativeStat.isSymbolicLink()||fs.realpathSync(nativeOutput)!==nativeOutput)throw Error('Unsafe native output');
   hasNativeArchive=fs.readdirSync(nativeOutput).length>0;
  }
  if(hasNativeArchive){
   const admitted=require('./pipeline-local-archive.cjs').inspectLocalArchive(config,{targetJobId:job.targetJobId,source:job.sha,version,build});
   if([...new Set(roots)].some(root=>root!==workspace.root&&fs.existsSync(root)))throw Error('Another retained candidate prevents local resume');
   roots.push(admitted.sourceRoot);
   unsignedReceipt={archiveSha256:admitted.archiveSha256,compiler:'local-xcode'};
  }else{
  const sourceRoots=new Set([workspace.source,path.join(path.dirname(config.stateDirectory),'pipeline-sources',job.targetJobId),path.join(legacy,'source')]);
  const sourceOnly=root=>{
   const stat=fs.lstatSync(root);
   if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(root)!==root) return false;
   if(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',timeout:5000}).trim()!==job.sha)return false;
   // CocoaPods/Expo rewrite these two metadata files during preparation. They
   // are retained for inspection, never reused by a subsequent release job.
   execFileSync('git',['diff','--quiet','HEAD','--','packages/mobile-app','scripts/deploy/pipeline-resource-release.cjs',':(exclude)packages/mobile-app/ios/AglitAI.xcodeproj/project.pbxproj',':(exclude)packages/mobile-app/ios/AglitAI/Info.plist'],{cwd:root,timeout:5000});
   const native=fs.readFileSync(path.join(root,'packages/mobile-app/ios/AglitAI/Info.plist'),'utf8');
   if(native.match(/<key>CFBundleVersion<\/key>\s*<string>(\d+)<\/string>/)?.[1]!==build||native.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)?.[1]!==version)return false;
   // Only the reviewed external-output adapter can leave reusable source-only
   // preparation. Preserve every partial output and every upload marker.
   const adapter=read('scripts/deploy/pipeline-resource-release.cjs');
   if(!adapter.includes("path.join(output,'ios')")||!adapter.includes("'upload-started.json'"))return false;
   if(['build','release'].some(p=>fs.existsSync(path.join(root,'packages/mobile-app',p))))return false;
   const generated=path.join(root,'packages/mobile-app/ios/build');
   if(fs.existsSync(generated)){const s=fs.lstatSync(generated);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(generated)!==generated||fs.readdirSync(generated).some(name=>name!=='generated'&&!(beforeNativeRecipe&&name==='local-compiler')))return false;}
   return true;
  };
  const persistentPreparation=root=>{
   if(root!==workspace.root)return false;
   const privateEntry=(file,directory=false)=>{const st=fs.lstatSync(file);return !st.isSymbolicLink()&&fs.realpathSync(file)===file&&st.uid===process.getuid()&&!(st.mode&0o077)&&(directory?st.isDirectory():st.isFile()&&st.size<=32768);};
   if(!privateEntry(root,true)||!['outputs,source-provenance.json','outputs,resource-lifecycle.json,source-provenance.json'].includes(fs.readdirSync(root).sort().join(','))||!emptyMobilePreparation(workspace.outputs))return false;
   const marker=path.join(root,'source-provenance.json');if(!privateEntry(marker))return false;
   const provenance=JSON.parse(fs.readFileSync(marker,'utf8')),source=provenance.sourceRoot;
   if(Object.keys(provenance).sort().join(',')!=='jobId,sourceCommit,sourceRoot,sourceTree,version'||provenance.version!==1||provenance.jobId!==job.targetJobId||provenance.sourceCommit!==job.sha||typeof source!=='string'||!path.isAbsolute(source))return false;
   const lane=require('./pipeline-lane-layout.cjs').sourceLaneWithin(path.join(pipelineRoot(config),'mobile/ios'),source,job.sha,new RegExp('^'+process.platform+'-'+process.arch+'-node[1-9][0-9]*$'));
   if(!lane||!sourceOnly(source)||!fs.lstatSync(path.join(source,'.git')).isDirectory())return false;
   // An empty native reservation precedes source admission and recipe creation.
   // The route generator may already have refreshed this tracked generated file;
   // preserve that preparation and old compiler caches, never reuse them here.
   // Every authored input and native metadata file must still match frozen Git.
   execFileSync('git',['diff','--quiet','HEAD',...(beforeNativeRecipe?['--','.',':(exclude)packages/public-api-client/src/generated-routes.ts']:[])],{cwd:source,timeout:5000});
   if(execFileSync('git',['rev-parse','HEAD^{tree}'],{cwd:source,encoding:'utf8',timeout:5000}).trim()!==provenance.sourceTree)return false;
   const ownerPath=path.join(path.dirname(source),'source-owner.json');if(!privateEntry(ownerPath))return false;
   const owner=JSON.parse(fs.readFileSync(ownerPath,'utf8'));
   if(!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,source,owner)||fs.existsSync(path.join(lane,'.build-lock')))return false;
   if(fs.existsSync(path.join(root,'resource-lifecycle.json'))&&!require('./pipeline-resource-lifecycle.cjs').inspectStoppedResourcePreparation(config,job,source))return false;
   sourceRoots.add(source);roots.push(source);persistentSourceOnly=true;return true;
  };
  const emptyDirectory=root=>{const s=fs.lstatSync(root);return s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(root)===root&&!fs.readdirSync(root).length;};
  const failedUnsignedCloud=cloud=>{
   const stat=fs.lstatSync(cloud);
   if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(cloud)!==cloud||fs.readdirSync(cloud).sort().join(',')!=='build.json,submission-started.json')return false;
   const record=name=>{const file=path.join(cloud,name),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>2048)throw Error('Unsafe cloud receipt');return JSON.parse(fs.readFileSync(file,'utf8'));};
   const buildRecord=record('build.json'),submission=record('submission-started.json');
   if(!/^[a-f0-9-]{36}$/.test(buildRecord.id)||buildRecord.source!==job.sha||buildRecord.version!==version||String(buildRecord.build)!==build||submission.source!==job.sha||submission.jobId!==job.targetJobId||!Number.isSafeInteger(submission.startedAt))return false;
   const source=[...sourceRoots].find(root=>fs.existsSync(root)&&sourceOnly(root));if(!source)return false;
   const recipe=JSON.parse(fs.readFileSync(path.join(source,'packages/mobile-app/.eas/unsigned-release.json'),'utf8'));
   if(recipe.source!==job.sha||recipe.version!==version||String(recipe.build)!==build)return false;
   const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>['HOME','PATH','TMPDIR','TMP','TEMP','LANG','LC_ALL','EXPO_TOKEN'].includes(key)));env.CI='1';env.EXPO_NO_DOTENV='1';
   const observed=spawnSync('npm',['exec','--yes','--package=eas-cli@24.4.1','--','eas','build:view',buildRecord.id,'--json'],{cwd:path.join(source,'packages/mobile-app'),env,encoding:'utf8',timeout:30000,maxBuffer:1000000});
   if(observed.status!==0)return false;
   const b=JSON.parse(observed.stdout),project=app.expo.extra.eas.projectId;
   // Terminal unsigned compile failure only. Artifacts, unknown submissions and
   // every local export/upload attempt remain protected and are never retried.
   return b.id===buildRecord.id&&['ERRORED','CANCELED'].includes(b.status)&&b.platform==='IOS'&&b.buildProfile==='fido-unsigned'&&(b.project?.id||b.app?.id)===project&&b.appIdentifier==='ai.aglit.mobile'&&b.isForIosSimulator===false&&b.gitCommitHash===job.sha&&!b.artifacts?.buildUrl&&!b.artifacts?.applicationArchiveUrl;
  };
  const unstartedOutputs=root=>{
   if(emptyDirectory(root))return true;
   const entries=fs.readdirSync(root);
   if(entries.length===1&&entries[0]==='cloud'){
    try{
     const resume=job.resourceResume;
     const helper=require('./pipeline-unsigned-archive.cjs');
     const admitted=helper.inspectUnsignedArchive(config,resume?{...resume,targetJobId:resume.archiveOwnerJobId||resume.targetJobId}:{targetJobId:job.targetJobId,source:job.sha,version,build});
     if(resume){
      const cloud=path.join(root,'cloud');
      if(fs.readdirSync(cloud).sort().join(',')!=='build.json,download.json,native-archive.tar.gz,resume-started.json,unpacked')return false;
      const record=name=>{const file=path.join(cloud,name),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||fs.realpathSync(file)!==file||st.size>2000000)throw Error('Unsafe resume receipt');return JSON.parse(fs.readFileSync(file,'utf8'));};
      const started=record('resume-started.json'),download=record('download.json'),buildRecord=record('build.json');
      if(started.jobId!==job.targetJobId||!Number.isSafeInteger(started.startedAt)||Object.entries(resume).some(([key,value])=>started[key]!==value)||download.source!==resume.source||download.id!==resume.cloudBuildId||download.sha256!==resume.archiveSha256||download.size!==admitted.size||buildRecord.source!==resume.source||buildRecord.id!==resume.cloudBuildId||buildRecord.version!==version||String(buildRecord.build)!==build||helper.fileHash(path.join(cloud,'native-archive.tar.gz'))!==admitted.archiveSha256||JSON.stringify(record('unpacked/provenance.json'))!==JSON.stringify(admitted.proof))return false;
      const application=path.join(cloud,'unpacked/AglitAI.xcarchive/Products/Applications/AglitAI.app');
      const info=JSON.parse(execFileSync('plutil',['-convert','json','-o','-',path.join(application,'Info.plist')],{encoding:'utf8',timeout:10000}));
      if(fs.existsSync(path.join(application,'_CodeSignature'))||typeof info.CFBundleExecutable!=='string'||path.basename(info.CFBundleExecutable)!==info.CFBundleExecutable||info.CFBundleIdentifier!=='ai.aglit.mobile'||String(info.CFBundleVersion)!==build||info.CFBundleShortVersionString!==version||helper.fileHash(path.join(application,info.CFBundleExecutable))!==admitted.proof.binarySha256)return false;
     }
     if(root!==path.join(config.artifactDirectory,'jobs',job.targetJobId,'outputs'))return false;
     unsignedReceipt={archiveSha256:admitted.archiveSha256,cloudBuildId:admitted.cloudBuildId};return true;
    }catch{return failedUnsignedCloud(path.join(root,'cloud'));}
   }
   if(entries.length!==1||entries[0]!=='ios')return false;
   const ios=path.join(root,'ios'),stat=fs.lstatSync(ios);
   if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(ios)!==ios)return false;
   const prepared=fs.readdirSync(ios);
   if(!prepared.includes('.aglit-release-output.json')||prepared.some(name=>!['.aglit-release-output.json','DerivedData'].includes(name)))return false;
   if(prepared.includes('DerivedData')){
    const derived=path.join(ios,'DerivedData'),d=fs.lstatSync(derived);
    if(!d.isDirectory()||d.isSymbolicLink()||fs.realpathSync(derived)!==derived||fs.readdirSync(derived).some(name=>name!=='Build'))return false;
    // Retain failed dependency compilation in place. Never release an app,
    // even a partial one, or an archive/export/upload attempt.
    for(const relative of ['Build/Products/Release-iphoneos','Build/Intermediates.noindex/UninstalledProducts/iphoneos','Build/Intermediates.noindex/ArchiveIntermediates/AglitAI/InstallationBuildProductsLocation/Applications']){
     const dir=path.join(derived,relative);if(fs.existsSync(dir)){const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(dir)!==dir||fs.readdirSync(dir).some(name=>name.endsWith('.app')))return false;}
    }
   }
   const marker=path.join(ios,'.aglit-release-output.json'),m=fs.lstatSync(marker);
   if(!m.isFile()||m.isSymbolicLink()||m.size>1024)return false;
   const value=JSON.parse(fs.readFileSync(marker,'utf8'));
   return Object.keys(value).sort().join(',')==='build,createdAt,status,version'&&value.status==='reserved'&&value.version===version&&String(value.build)===build&&Number.isFinite(Date.parse(value.createdAt));
  };
  for(const root of new Set(roots)){
   if(!fs.existsSync(root)){try{fs.lstatSync(root);preparationState='unknown';}catch(error){if(error.code!=='ENOENT')throw error;}continue;}
   const stat=fs.lstatSync(root);
   if(stat.isSymbolicLink()||!stat.isDirectory()){preparationState='unknown';break;}
   if(sourceRoots.has(root)){if(!sourceOnly(root)){preparationState='present';break;}continue;}
   const entries=fs.readdirSync(root);
   if(entries.length){
    const jobRoot=[workspace.root,legacy,config.artifactDirectory&&path.join(config.artifactDirectory,'jobs',job.targetJobId)].includes(root);
    if(persistentPreparation(root)||root===workspace.root&&require('./pipeline-resource-lifecycle.cjs').inspectStoppedResourcePreflight(config,job))continue;
    if(!jobRoot||entries.some(name=>name==='outputs'?!unstartedOutputs(path.join(root,name)):name==='source'&&sourceRoots.has(path.join(root,name))?!sourceOnly(path.join(root,name)):true)){preparationState='present';break;}
   }
  }
  const registered=execFileSync('git',['worktree','list','--porcelain'],{cwd:config.repo,encoding:'utf8',timeout:10000,maxBuffer:2000000});
  for(const line of registered.split('\n').filter(line=>line.startsWith('worktree ')&&line.includes(job.targetJobId))){const root=line.slice(9);if(!sourceRoots.has(root)||!sourceOnly(root))preparationState='present';}
  }
 }catch(error){preparationState='unknown';recordInspectionFailure(config,job,'native-preparation',error);}
 if(preparationState==='absent'&&unsignedReceipt)preparationState='unsigned';
 else if(preparationState==='absent'&&persistentSourceOnly)preparationState='source-only';
 let runnerState='unknown';
 const processes=()=>execFileSync('/bin/ps',['-axo','pid=,command='],{encoding:'utf8',timeout:5000,maxBuffer:4000000}).split('\n').some(line=>{
  const m=line.match(/^\s*(\d+)\s+(.*)$/);return m&&Number(m[1])!==process.pid&&m[2].includes(job.targetJobId);
 })||execFileSync('/usr/sbin/lsof',['-a','-d','cwd','-Fpn'],{encoding:'utf8',timeout:10000,maxBuffer:4000000}).split('\n').some(line=>line.startsWith('n')&&roots.some(root=>line.slice(1)===root||line.slice(1).startsWith(root+path.sep)));
 try{runnerState=processes()?'active':'idle';}catch{}
 let storeState='unknown';
 try{
  const env={...process.env};
  const operator=config.operatorConfigRoot;
  if(!path.isAbsolute(operator))throw Error('Operator configuration missing');
  for(const file of ['.env.shared','.env.production','.env.local','packages/mobile-app/.env.local']){
   const p=path.join(operator,file);if(fs.existsSync(p))Object.assign(env,parseEnv(fs.readFileSync(p,'utf8')));
  }
  for(const key of ['APP_STORE_CONNECT_KEY_PATH','APP_STORE_CONNECT_PRIVATE_KEY_PATH','ASC_KEY_PATH'])if(env[key]&&!path.isAbsolute(env[key]))env[key]=path.resolve(operator,'packages/mobile-app',env[key]);
  const script=path.resolve(__dirname,'../../packages/mobile-app/scripts/asc-status.js');
  // No upload, account mutation, key export or provider permission change.
  const result=spawnSync(process.execPath,[script,'--builds','--build',build,'--limit','5','--json'],{env,encoding:'utf8',timeout:45000,maxBuffer:256000});
  if(result.status!==0)throw Error('Apple observation failed');
  const json=JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))),data=json.builds;
  const url=new URL(data.links.self);
  if(url.origin!=='https://api.appstoreconnect.apple.com'||url.pathname!=='/v1/builds'||url.searchParams.get('filter[app]')!=='6754395814'||url.searchParams.get('filter[version]')!==build||!Array.isArray(data.data)||!Number.isSafeInteger(data.meta?.paging?.total))throw Error('Unbound Apple observation');
  storeState=data.data.length||data.meta.paging.total?'present':'absent';
 }catch{}
 try{if(runnerState==='idle'&&processes())runnerState='active';}catch{runnerState='unknown';}
 let externalCompletion;
 if(runnerState==='idle'&&storeState==='present'){
  try{
   const observed=spawnSync(process.execPath,[path.join(__dirname,'pipeline-external-ios-receipt.cjs')],{input:JSON.stringify({job,version,build}),env:process.env,encoding:'utf8',timeout:55000,maxBuffer:16000});
   if(observed.status===0){const value=JSON.parse(observed.stdout);if(value){externalCompletion=value;preparationState='present';unsignedReceipt=undefined;}}
  }catch{}
 }
 // Check again after provider observations; an active owner always retains quarantine.
 try{if(runnerState==='idle'&&processes()){runnerState='active';externalCompletion=undefined;}}catch{runnerState='unknown';externalCompletion=undefined;}
 return {targetJobId:job.targetJobId,expectedUpdatedAt:job.expectedUpdatedAt,checkedAt:Date.now(),runnerState,devices:[],resource:{resourceId:'testflight',sha:job.sha,version,build,preparationState,storeState,...(preparationState==='unsigned'?unsignedReceipt:{}),...(externalCompletion?{externalCompletion}:{})}};
}
module.exports={inspect,emptyMobilePreparation};
if(require.main===module){
 (async()=>{try{
  const raw=fs.readFileSync(0,'utf8');if(Buffer.byteLength(raw)>16000)throw Error('Inspection input exceeds limit');
  const config=JSON.parse(fs.readFileSync(process.env.AGLIT_PIPELINE_RUNNER_CONFIG,'utf8'));
  console.log(JSON.stringify(await inspect(config,JSON.parse(raw))));
 }catch{console.error('Read-only resource inspection failed; ownership remains quarantined');process.exitCode=1;}})();
}
