'use strict';
// Local unsigned compilation; the existing release exporter owns all signing.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const output=process.argv[2],benchmark=process.argv[3]==='--compile-only';
if(process.argv.length!==(benchmark?4:3)||!path.isAbsolute(output||''))throw Error('Invalid local compiler arguments');
const authorize=()=>benchmark?require('./ios-cli-cloud-scope.cjs').authorizeCliBenchmark(output):require('./pipeline-release-authorize.cjs').authorizePipelineRelease();
(async()=>{
 const authorization=await authorize(),source=process.env.AGLIT_DEPLOY_SOURCE_REVISION;
 if(authorization.resume)throw Error('Retained cloud releases must use their original admitted recovery path');
 const runId=benchmark?authorization.scope.runId:process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
 if(process.platform!=='darwin'||!/^[a-f0-9-]{36}$/.test(runId||'')||!/^[a-f0-9]{40}$/.test(source||'')||execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==source)throw Error('Local compiler source is not bound');
 const native=path.join(output,'native');fs.mkdirSync(native,{mode:0o700});
 const cacheRoot=process.env.AGLIT_DEPLOY_WORK_DIR;
 if(!path.isAbsolute(cacheRoot||''))throw Error('Persistent local compiler cache root is required');
 const startedAt=Date.now();
 const checkout=require('./mobile-release-checkout.cjs').prepareMobileReleaseCheckout('testflight',root,source,cacheRoot);
 const compilerRoot=checkout.root,appRoot=path.join(compilerRoot,'packages/mobile-app');
 const cache=require('./pipeline-build-cache.cjs').buildCacheEnvironment(cacheRoot,compilerRoot,output);
 const env={...Object.fromEntries(Object.entries(process.env).filter(([key])=>['HOME','PATH','TMPDIR','TMP','TEMP','LANG','LC_ALL','DEVELOPER_DIR'].includes(key))),...cache,USE_CCACHE:'1',CI:'1',EXPO_NO_DOTENV:'1',EXPO_PUBLIC_GOOGLE_LOGIN_IOS_CLIENT_ID:'457287340016-t3q5764gajh0ra0rs3psj9tosltjpn92.apps.googleusercontent.com',AGLIT_DEPLOY_SOURCE_REVISION:source,AGLIT_IOS_BUILD_RUN_ID:runId};
 try{
 if(checkout.needsInstall){
  const args=['install','--frozen-lockfile','--os',process.platform,'--cpu',process.arch,'--filter','@aglit-ai/mobile-app...'];
  const offline=spawnSync('pnpm',[...args,'--offline'],{cwd:compilerRoot,env,encoding:'utf8',timeout:600000,maxBuffer:4000000});
  if(offline.status!==0){
   if(!/ERR_PNPM_NO_OFFLINE_(?:TARBALL|META)/.test((offline.stdout||'')+(offline.stderr||'')))throw Error('Frozen mobile dependency installation failed; preserve the release checkout');
   execFileSync('pnpm',[...args,'--prefer-offline','--network-concurrency','4'],{cwd:compilerRoot,env,stdio:'inherit',timeout:600000});
  }
  checkout.installed();
 }else console.log('Reusing verified installed mobile dependency closure');
 if(checkout.needsGeneration){execFileSync('pnpm',['--filter','@aglit-ai/types','run','generate:interfaces'],{cwd:compilerRoot,env,stdio:'inherit',timeout:180000});checkout.generated();}
 const files={},hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
 const names=execFileSync('git',['ls-tree','-rz','--name-only',source,'--','packages/mobile-app','packages/types','packages/public-api-client','packages/crypto','packages/shared-ui','scripts/sync','scripts/dev','scripts/music','scripts/install','scripts/deploy','patches','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc'],{cwd:root,maxBuffer:4000000}).toString().split('\0').filter(name=>name&&!/(?:^|\/)(?:build|dist|generated|node_modules|Pods)(?:\/|$)/.test(name)&&!name.endsWith('.easignore')&&name!=='packages/types/schema/api.openapi.yaml');
 for(const name of names){
  const file=path.join(compilerRoot,name);if(!fs.existsSync(file)||!fs.lstatSync(file).isFile())continue;
  if(/(?:^|\/)(?:\.env[^/]*|credentials\.json|secrets)(?:\/|$)|\.(?:p8|p12|keystore|mobileprovision)$/.test(name))throw Error('Private material is forbidden in compiler inputs');
  const bytes=fs.readFileSync(file);
  if(!bytes.equals(execFileSync('git',['show',source+':'+name],{cwd:root,maxBuffer:16000000})))throw Error('Local compiler input changed: '+name);
  files[name]=hash(bytes);
 }
 const app=JSON.parse(fs.readFileSync(path.join(appRoot,'app.json'))).expo;
 const recipe={source,version:app.version,build:String(app.ios.buildNumber),prefix:'8DVJD3J343',compiler:'local-xcode',runId,files};
 const recipeFile=path.join(native,'source-recipe.json');fs.writeFileSync(recipeFile,JSON.stringify(recipe)+'\n',{flag:'wx',mode:0o600});
 await authorize();
 execFileSync(process.execPath,['packages/mobile-app/scripts/build-unsigned-ios.cjs','--local',recipeFile,path.join(native,'unpacked')],{cwd:compilerRoot,env,stdio:'inherit',timeout:7200000});
 await authorize();
 const proof=JSON.parse(fs.readFileSync(path.join(native,'unpacked/provenance.json')));
 if(proof.source!==source||proof.runId!==runId||proof.compiler!=='local-xcode'||JSON.stringify(proof.files)!==JSON.stringify(files))throw Error('Local native provenance mismatch');
 const completedAt=Date.now();
 fs.writeFileSync(path.join(native,'compile-completed.json'),JSON.stringify({source,runId,version:recipe.version,build:recipe.build,compiler:'local-xcode',compilerRoot,startedAt,completedAt,elapsedMs:completedAt-startedAt,proofSha256:hash(fs.readFileSync(path.join(native,'unpacked/provenance.json'))),purpose:benchmark?'unsigned-cache-measurement':'release'})+'\n',{flag:'wx',mode:0o600});
 }finally{checkout.checkpoint();}
 if(benchmark){console.log('Local unsigned measurement complete; no signing or Store operation performed');return;}
 execFileSync(process.execPath,['packages/mobile-app/scripts/deploy-ios.js','--build-only','--skip-version-bump','--skip-git','--import-unsigned-archive',path.join(native,'unpacked/AglitAI.xcarchive'),'--output-dir',path.join(output,'ios')],{cwd:root,env:{...process.env,AGLIT_IOS_USE_ASC_XCODEBUILD_AUTH:'1'},stdio:'inherit'});
})().catch(error=>{console.error(error.message);process.exitCode=1;});
