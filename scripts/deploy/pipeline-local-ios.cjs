'use strict';
// Local unsigned compilation; the existing release exporter owns all signing.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync,spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const root=path.resolve(__dirname,'../..'),appRoot=path.join(root,'packages/mobile-app');
const output=process.argv[2],compileOnly=process.argv[3]==='--compile-only',benchmark=compileOnly&&!process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
if(process.argv.length!==(compileOnly?4:3)||!path.isAbsolute(output||''))throw Error('Invalid local compiler arguments');
const authorize=()=>benchmark?require('./ios-cli-cloud-scope.cjs').authorizeCliBenchmark(output):require('./pipeline-release-authorize.cjs').authorizePipelineRelease();
function measureCompiler(args,env){
 const result={cacheBackend:'ccache',hits:0,misses:0};
 return new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,args,{cwd:root,env,stdio:['ignore','pipe','inherit'],timeout:7200000});
  child.stdout.pipe(process.stdout,{end:false});
  createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
   if(line==='Using native Xcode compilation cache')result.cacheBackend='xcode-cas';
   if(line==='Cache hit')result.hits++;
   if(line==='Cache miss')result.misses++;
  });
  child.once('error',reject);
  child.once('close',(code,signal)=>{
   if(code===0)resolve(result);
   else reject(Error('Local unsigned compiler failed ('+(signal||code)+')'));
  });
 });
}
(async()=>{
 const authorization=await authorize(),source=process.env.AGLIT_DEPLOY_SOURCE_REVISION;
 if(compileOnly&&!benchmark&&authorization?.compileOnly!==true)throw Error('Compilation-only Pipeline authorization required');
 if(!compileOnly&&authorization?.compileOnly===true)throw Error('Compilation-only authorization cannot export a release');
 if(authorization.resume)throw Error('Retained cloud releases must use their original admitted recovery path');
 const runId=benchmark?authorization.scope.runId:process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
 if(process.platform!=='darwin'||!/^[a-f0-9-]{36}$/.test(runId||'')||!/^[a-f0-9]{40}$/.test(source||'')||execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==source)throw Error('Local compiler source is not bound');
 const shared=path.join(root,'packages/desktop-app/shared');
 if(!fs.existsSync(shared)||!fs.lstatSync(shared).isDirectory()||fs.lstatSync(shared).isSymbolicLink())throw Error('Required Metro shared source is missing from selected checkout');
 const native=path.join(output,'native');fs.mkdirSync(native,{mode:0o700});
 const cacheRoot=process.env.AGLIT_DEPLOY_WORK_DIR;
 if(!path.isAbsolute(cacheRoot||''))throw Error('Persistent local compiler cache root is required');
 const cache=require('./pipeline-build-cache.cjs').buildCacheEnvironment(cacheRoot,root,output);
 const admissionStartedAt=Date.now();
 const files={},hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
 const names=execFileSync('git',['ls-tree','-rz','--name-only',source,'--','packages/mobile-app','ee/packages/team-mobile','packages/types','packages/public-api-client','packages/crypto','packages/shared-ui','packages/desktop-app/shared','scripts/sync','scripts/dev','scripts/install','scripts/deploy','patches','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc'],{cwd:root,maxBuffer:4000000}).toString().split('\0').filter(name=>name&&!/(?:^|\/)(?:build|dist|generated|node_modules|Pods)(?:\/|$)/.test(name)&&!name.endsWith('.easignore')&&name!=='packages/types/schema/api.openapi.yaml');
 for(const name of names){
  const file=path.join(root,name);if(!fs.existsSync(file)||!fs.lstatSync(file).isFile()){if(name.startsWith('packages/desktop-app/shared/'))throw Error('Required Metro shared input missing: '+name);continue;}
  if(/(?:^|\/)(?:\.env[^/]*|credentials\.json|secrets)(?:\/|$)|\.(?:p8|p12|keystore|mobileprovision)$/.test(name))throw Error('Private material is forbidden in compiler inputs');
  const bytes=fs.readFileSync(file);
  files[name]=hash(bytes);
 }
 require('./pipeline-verify-source-inputs.cjs').verifyCommittedInputs({root,source,files:Object.keys(files)});
 console.log(JSON.stringify({pipelineSourceAdmission:{runId,files:Object.keys(files).length,elapsedMs:Date.now()-admissionStartedAt}}));
 const app=JSON.parse(fs.readFileSync(path.join(appRoot,'app.json'))).expo;
 const compiledResources=require('./ios-compiled-resources.cjs').readCompiledResources(root,source);
 const recipe={...(compiledResources?{compiledResources}:{}),source,version:app.version,build:String(app.ios.buildNumber),prefix:'8DVJD3J343',compiler:'local-xcode',runId,files};
 const recipeFile=path.join(native,'source-recipe.json');fs.writeFileSync(recipeFile,JSON.stringify(recipe)+'\n',{flag:'wx',mode:0o600});
 const env={...Object.fromEntries(Object.entries(process.env).filter(([key])=>['HOME','PATH','TMPDIR','TMP','TEMP','LANG','LC_ALL','DEVELOPER_DIR','AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT','GOMAXPROCS','RAYON_NUM_THREADS','UV_THREADPOOL_SIZE'].includes(key))),...cache,USE_CCACHE:'1',CI:'1',EXPO_NO_DOTENV:'1',EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID:'457287340016-t3q5764gajh0ra0rs3psj9tosltjpn92.apps.googleusercontent.com',AGLIT_DEPLOY_SOURCE_REVISION:source,AGLIT_IOS_BUILD_RUN_ID:runId};
 const startedAt=Date.now();await authorize();
 const restore=benchmark?()=>{}:require('./pipeline-ios-generated-source.cjs').preserveGeneratedSource({root,source,runId,native,files});
 let failure;
 try{
 const compilerArgs=['packages/mobile-app/scripts/build-unsigned-ios.cjs','--local',recipeFile,path.join(native,'unpacked')];
 const measurement=compileOnly?await measureCompiler(compilerArgs,env):null;
 if(!compileOnly)execFileSync(process.execPath,compilerArgs,{cwd:root,env,stdio:'inherit',timeout:7200000});
 const proof=JSON.parse(fs.readFileSync(path.join(native,'unpacked/provenance.json')));
 if(proof.source!==source||proof.runId!==runId||proof.compiler!=='local-xcode'||JSON.stringify(proof.files)!==JSON.stringify(files))throw Error('Local native provenance mismatch');
 const completedAt=Date.now();
 fs.writeFileSync(path.join(native,'compile-completed.json'),JSON.stringify({source,runId,version:recipe.version,build:recipe.build,compiler:'local-xcode',startedAt,completedAt,elapsedMs:completedAt-startedAt,proofSha256:hash(fs.readFileSync(path.join(native,'unpacked/provenance.json'))),purpose:compileOnly?'unsigned-cache-measurement':'release'})+'\n',{flag:'wx',mode:0o600});
 await authorize();
 if(compileOnly){
  let counters=measurement;
  if(measurement.cacheBackend==='ccache'){
   const raw=execFileSync('ccache',['--print-stats'],{cwd:root,env,encoding:'utf8'});
   const stats=Object.fromEntries(raw.trim().split('\n').map(line=>line.trim().split(/\s+/)).filter(parts=>parts.length===2).map(([key,value])=>[key,Number(value)]));
   const directHits=stats.direct_cache_hit,preprocessedHits=stats.preprocessed_cache_hit,misses=stats.cache_miss;
   if([directHits,preprocessedHits,misses].some(n=>!Number.isSafeInteger(n)||n<0))throw Error('Invalid native cache counters');
   counters={cacheBackend:'ccache',directHits,preprocessedHits,misses,cacheableCalls:directHits+preprocessedHits+misses};
  }
  fs.writeFileSync(path.join(output,'cache-measurement.json'),JSON.stringify({source,runId,elapsedMs:completedAt-startedAt,...counters,compiler:'local-xcode',signed:false,uploaded:false})+'\n',{flag:'wx',mode:0o600});
  console.log('Local unsigned measurement complete; no signing or Store operation performed');return;
 }
 execFileSync(process.execPath,['packages/mobile-app/scripts/deploy-ios.js','--build-only','--skip-version-bump','--skip-git','--import-unsigned-archive',path.join(native,'unpacked/AglitAI.xcarchive'),'--output-dir',path.join(output,'ios')],{cwd:root,env:{...process.env,AGLIT_IOS_USE_ASC_XCODEBUILD_AUTH:'1'},stdio:'inherit'});
 }catch(error){failure=error;throw error;}finally{try{restore();}catch(error){if(!failure)throw error;console.error('Generated source cleanup could not verify custody; source and checkpoints preserved');}}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
