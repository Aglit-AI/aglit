'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const compileOnly=process.argv[3]==='--compile-only';
if(process.argv.length!==(compileOnly?4:3))throw Error('Unknown unsigned compiler arguments');
const pipelineAuthorize=require('./pipeline-release-authorize.cjs').authorizePipelineRelease;
const authorizePipelineRelease=()=>compileOnly
 ?require('./ios-cli-cloud-scope.cjs').authorizeCliBenchmark(process.argv[2]):process.env.AGLIT_IOS_CLI_CLOUD_SCOPE
 ?require('./ios-cli-cloud-scope.cjs').authorizeCliCloud(process.argv[2]):pipelineAuthorize();
const root=path.resolve(__dirname,'../..'),appRoot=path.join(root,'packages/mobile-app'),output=process.argv[2];
const sha=process.env.AGLIT_DEPLOY_SOURCE_REVISION;
const cliScope=compileOnly?require('./ios-cli-cloud-scope.cjs').authorizeCliBenchmark(output).scope:process.env.AGLIT_IOS_CLI_CLOUD_SCOPE?require('./ios-cli-cloud-scope.cjs').authorizeCliCloud(output).scope:null;
const jobId=cliScope?cliScope.runId:process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
function fileHash(file){const hash=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65536);try{let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,n));return hash.digest('hex');}finally{fs.closeSync(fd);}}
function save(file,value){fs.writeFileSync(file,JSON.stringify(value)+'\n',{mode:0o600,flag:'wx'});}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
 if(!path.isAbsolute(output)||!/^[a-f0-9]{40}$/.test(sha)||!/^[a-f0-9-]{36}$/.test(jobId)||execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==sha)throw Error('Cloud release source is not bound');
 const app=JSON.parse(fs.readFileSync(path.join(appRoot,'app.json'))),pkg=JSON.parse(fs.readFileSync(path.join(appRoot,'package.json'))),eas=JSON.parse(fs.readFileSync(path.join(appRoot,'eas.json')));
 const profile=eas.build['fido-unsigned'];
 if(profile.ios.withoutCredentials!==true||profile.ios.simulator!==false||profile.autoIncrement!==false||profile.ios.config!=='fido-unsigned.yml'||profile.extends)throw Error('Unsigned-only cloud profile is required');
 // Older installed runner profiles omit this newly tracked root file. Materialize
 // only its frozen bytes in this owned source, without changing runner tooling.
 if(!fs.existsSync(path.join(root,'.easignore')))execFileSync('git',['checkout','--ignore-skip-worktree-bits','--','.easignore'],{cwd:root});
 if(!fs.existsSync(path.join(root,'scripts/install/ensure-pnpm.js')))execFileSync('git',['sparse-checkout','add','/scripts/install/'],{cwd:root});
 const ignore=fs.readFileSync(path.join(root,'.easignore'));
 if(!ignore.equals(execFileSync('git',['show',sha+':.easignore'],{cwd:root})))throw Error('Cloud ignore policy differs from frozen source');
 const cloud=path.join(output,'cloud');fs.mkdirSync(cloud,{mode:0o700});
 const authorization=await authorizePipelineRelease();
 const resume=authorization?.resume;
 let recipe,buildId,tarSha;
 const archiveFile=path.join(cloud,'native-archive.tar.gz');
 if(resume){
  if(resume.version!==pkg.version||String(resume.build)!==String(app.expo.ios.buildNumber))throw Error('Retained native version differs from selected release');
  execFileSync('git',['merge-base','--is-ancestor',resume.source,sha],{cwd:root});
  // New signing tooling may differ, but never label a different native app as
  // containing new code. The native source remains explicit in every receipt.
  execFileSync('git',['diff','--quiet',resume.source,sha,'--','packages/mobile-app',':(exclude)packages/mobile-app/scripts/deploy-ios.js'],{cwd:root});
  const admitted=require('./pipeline-unsigned-archive.cjs').inspectUnsignedArchive(authorization,{...resume,targetJobId:resume.archiveOwnerJobId||resume.targetJobId});
  recipe={source:admitted.proof.source,version:admitted.proof.version,build:admitted.proof.build,prefix:admitted.proof.prefix,files:admitted.proof.files};
  buildId=admitted.cloudBuildId;tarSha=admitted.archiveSha256;
  await authorizePipelineRelease();
  save(path.join(cloud,'resume-started.json'),{jobId,...resume,startedAt:Date.now()});
  fs.copyFileSync(admitted.archiveFile,archiveFile,fs.constants.COPYFILE_EXCL);
  if(fileHash(archiveFile)!==tarSha)throw Error('Retained artifact copy changed');
  save(path.join(cloud,'download.json'),{id:buildId,source:recipe.source,sha256:tarSha,size:admitted.size});
  save(path.join(cloud,'build.json'),{id:buildId,source:recipe.source,version:recipe.version,build:recipe.build});
  console.log('Exact admitted unsigned archive retained for local signing; no cloud build created');
 }else{
 const files={};
 const names=execFileSync('git',['ls-tree','-rz','--name-only',sha,'--','packages/mobile-app','packages/types','packages/public-api-client','packages/crypto','scripts/sync','scripts/dev','scripts/music','scripts/install','scripts/deploy/build-stage.cjs','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc'],{cwd:root,maxBuffer:4000000}).toString().split('\0').filter(name=>name&&!/(?:^|\/)(?:build|dist|generated|node_modules|Pods)(?:\/|$)/.test(name)&&!name.endsWith('.easignore')&&name!=='packages/types/schema/api.openapi.yaml');
 for(const name of names){
  const file=path.join(root,name);if(!fs.existsSync(file)||!fs.lstatSync(file).isFile())continue;
  if(/(?:^|\/)(?:\.env[^/]*|credentials\.json|secrets)(?:\/|$)|\.(?:p8|p12|keystore|mobileprovision)$/.test(name))throw Error('Private source material cannot enter the cloud compiler');
  const bytes=fs.readFileSync(file),frozen=execFileSync('git',['show',sha+':'+name],{cwd:root,maxBuffer:16000000});
  if(!bytes.equals(frozen))throw Error('Cloud input differs from frozen source: '+name);
  files[name]=digest(bytes);
 }
 recipe={source:sha,version:pkg.version,build:String(app.expo.ios.buildNumber),prefix:'8DVJD3J343',files};
 if(recipe.version!==app.expo.version||app.expo.ios.bundleIdentifier!=='ai.aglit.mobile')throw Error('Mobile release metadata mismatch');
 save(path.join(appRoot,'.eas/unsigned-release.json'),recipe);
 const env={...Object.fromEntries(Object.entries(process.env).filter(([key])=>['HOME','PATH','TMPDIR','TMP','TEMP','LANG','LC_ALL','EXPO_TOKEN'].includes(key))),CI:'1',EXPO_NO_DOTENV:'1'};
 const cli=args=>{
  const r=spawnSync('npm',['exec','--yes','--package=eas-cli@24.4.1','--','eas',...args],{cwd:appRoot,env,encoding:'utf8',timeout:120000,maxBuffer:4000000});
  if(r.status!==0){fs.writeFileSync(path.join(cloud,'cli-diagnostic.txt'),r.stderr||'Cloud CLI failed',{mode:0o600});throw Error('Cloud CLI failed; private diagnostic retained');}
  try{return JSON.parse(r.stdout);}catch{throw Error('Cloud response could not be bound');}
 };
 await authorizePipelineRelease();
 save(path.join(cloud,'submission-started.json'),{source:sha,...(cliScope?{executionKind:compileOnly?'operator-cli-benchmark':'operator-cli',runId:jobId}:{jobId}),startedAt:Date.now()});
 const result=cli(['build','--platform','ios','--profile','fido-unsigned','--non-interactive','--json','--no-wait']);
 let build=Array.isArray(result)?result[0]:result;
 const validate=b=>{
  if(!/^[a-f0-9-]{36}$/.test(b.id)||b.platform!=='IOS'||b.buildProfile!=='fido-unsigned'||(b.project?.id||b.app?.id)!==app.expo.extra.eas.projectId||b.appIdentifier!=='ai.aglit.mobile'||b.isForIosSimulator!==false||b.gitCommitHash!==sha)throw Error('Cloud build provenance mismatch');
 };
 validate(build);buildId=build.id;save(path.join(cloud,'build.json'),{id:buildId,source:sha,version:recipe.version,build:recipe.build});
 console.log(JSON.stringify({cloudBuildId:buildId,source:sha,status:build.status,signing:'local-only'}));
 const signal=process.env.AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH;
 if(signal){fs.writeFileSync(signal+'.'+process.pid,'Unsigned cloud compilation pending\n');fs.renameSync(signal+'.'+process.pid,signal);}
 const deadline=Date.now()+7200000;
 while(build.status!=='FINISHED'){
  if(['ERRORED','CANCELED'].includes(build.status)||Date.now()>deadline)throw Error('Unsigned cloud build did not finish; preserve its existing request');
  await sleep(30000);await authorizePipelineRelease();
  build=cli(['build:view',buildId,'--json']);validate(build);
 }
 save(path.join(cloud,'cloud-timing.json'),{source:sha,buildId,createdAt:build.createdAt,startedAt:build.startedAt,completedAt:build.completedAt,metrics:build.metrics});
 const download=async(url,redirects=0)=>{
  const u=new URL(url);if(u.protocol!=='https:'||!(['expo.dev','expo.io','storage.googleapis.com'].includes(u.hostname)||u.hostname.endsWith('.expo.dev')||u.hostname.endsWith('.eascdn.net'))||redirects>5)throw Error('Untrusted cloud artifact location');
  const response=await fetch(u,{redirect:'manual',signal:AbortSignal.timeout(120000)});
  if(response.status>=300&&response.status<400)return download(new URL(response.headers.get('location'),u).href,redirects+1);
  if(!response.ok)throw Error('Cloud artifact download unavailable');return response;
 };
 await authorizePipelineRelease();
 const response=await download(build.artifacts?.buildUrl||build.artifacts?.applicationArchiveUrl);
 const fd=fs.openSync(archiveFile,'wx',0o600);let size=0;
 try{for await(const chunk of response.body){size+=chunk.length;if(size>3000000000)throw Error('Unsigned artifact exceeds admission limit');fs.writeSync(fd,chunk);}}finally{fs.closeSync(fd);}
 tarSha=fileHash(archiveFile);save(path.join(cloud,'download.json'),{id:buildId,source:sha,sha256:tarSha,size});
 }
 const unpack=path.join(cloud,'unpacked');fs.mkdirSync(unpack,{mode:0o700});
 const extract=`import tarfile,posixpath,sys\nfrom pathlib import PurePosixPath\nwith tarfile.open(sys.argv[1]) as t:\n for m in t.getmembers():\n  p=PurePosixPath(m.name)\n  if p.is_absolute() or '..' in p.parts or not p.parts or p.parts[0] not in ('AglitAI.xcarchive','provenance.json') or m.islnk() or not (m.isfile() or m.isdir() or m.issym()): raise ValueError('Unsafe unsigned archive member')\n  if m.issym():\n   target=posixpath.normpath(posixpath.join(posixpath.dirname(m.name),m.linkname))\n   if m.linkname.startswith('/') or not target.startswith('AglitAI.xcarchive/'): raise ValueError('Unsafe archive link')\n t.extractall(sys.argv[2],filter='data')\n`;
 execFileSync('python3',['-c',extract,archiveFile,unpack],{timeout:120000,stdio:'ignore'});
 const proof=JSON.parse(fs.readFileSync(path.join(unpack,'provenance.json')));
 if(proof.source!==recipe.source||proof.version!==recipe.version||proof.build!==recipe.build||proof.prefix!==recipe.prefix||JSON.stringify(proof.files)!==JSON.stringify(recipe.files)||proof.cloudBuildId!==buildId)throw Error('Unsigned archive source receipt mismatch');
 const archive=path.join(unpack,'AglitAI.xcarchive'),application=path.join(archive,'Products/Applications/AglitAI.app');
 const info=JSON.parse(execFileSync('plutil',['-convert','json','-o','-',path.join(application,'Info.plist')],{encoding:'utf8'}));
 if(info.CFBundleIdentifier!=='ai.aglit.mobile'||String(info.CFBundleVersion)!==recipe.build||info.CFBundleShortVersionString!==recipe.version||fs.existsSync(path.join(application,'_CodeSignature'))||digest(fs.readFileSync(path.join(application,info.CFBundleExecutable)))!==proof.binarySha256)throw Error('Unsigned application admission failed');
 await authorizePipelineRelease();
 if(compileOnly){
  if(fileHash(archiveFile)!==tarSha)throw Error('Unsigned measurement artifact changed');
  save(path.join(cloud,'benchmark-completed.json'),{source:recipe.source,version:recipe.version,build:recipe.build,cloudBuildId:buildId,nativeArchiveSha256:tarSha,completedAt:Date.now(),purpose:'unsigned-cache-measurement'});
  console.log('Unsigned cache measurement complete; no local signing or Store operation performed');
  return;
 }
 const resultExport=spawnSync(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-ios-export-'+jobId,'--wait-ms','7200000','--',process.execPath,'packages/mobile-app/scripts/deploy-ios.js','--build-only','--skip-version-bump','--skip-git','--import-unsigned-archive',archive,'--output-dir',path.join(output,'ios')],{cwd:root,env:{...process.env,AGLIT_IOS_USE_ASC_XCODEBUILD_AUTH:'1',...(cliScope?{AGLIT_IOS_CLI_CLOUD_SCOPE:process.env.AGLIT_IOS_CLI_CLOUD_SCOPE}:{})},stdio:'inherit'});
 if(resultExport.status!==0)throw Error('Local signed export failed; retain the admitted unsigned archive');
 if(fileHash(archiveFile)!==tarSha)throw Error('Unsigned archive changed after admission');
 console.log('Cloud source and unsigned artifact verified; local signing/export completed');
})().catch(()=>{console.error('Cloud-assisted iOS release stopped; preserve existing job, source and artifacts for inspection');process.exitCode=1;});
