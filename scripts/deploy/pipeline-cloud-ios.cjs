'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
if(process.argv.length!==3)throw Error('Retained iOS recovery requires one exact output directory');
const authorizePipelineRelease=require('./pipeline-release-authorize.cjs').authorizePipelineRelease;
const root=path.resolve(__dirname,'../..'),appRoot=path.join(root,'packages/mobile-app'),output=process.argv[2];
const sha=process.env.AGLIT_DEPLOY_SOURCE_REVISION;
const jobId=process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
function fileHash(file){const hash=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65536);try{let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,n));return hash.digest('hex');}finally{fs.closeSync(fd);}}
function save(file,value){fs.writeFileSync(file,JSON.stringify(value)+'\n',{mode:0o600,flag:'wx'});}
(async()=>{
 if(!path.isAbsolute(output)||!/^[a-f0-9]{40}$/.test(sha)||!/^[a-f0-9-]{36}$/.test(jobId)||execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==sha)throw Error('Cloud release source is not bound');
 const authorization=await authorizePipelineRelease();
 const resume=authorization?.resume;
 if(!resume)throw Error('New EAS builds are retired; use the local iOS compiler');
 const app=JSON.parse(fs.readFileSync(path.join(appRoot,'app.json'))),pkg=JSON.parse(fs.readFileSync(path.join(appRoot,'package.json')));
 const cloud=path.join(output,'cloud');fs.mkdirSync(cloud,{mode:0o700});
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
 const resultExport=spawnSync(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-ios-export-'+jobId,'--wait-ms','7200000','--',process.execPath,'packages/mobile-app/scripts/deploy-ios.js','--build-only','--skip-version-bump','--skip-git','--import-unsigned-archive',archive,'--output-dir',path.join(output,'ios')],{cwd:root,env:{...process.env,AGLIT_IOS_USE_ASC_XCODEBUILD_AUTH:'1'},stdio:'inherit'});
 if(resultExport.status!==0)throw Error('Local signed export failed; retain the admitted unsigned archive');
 if(fileHash(archiveFile)!==tarSha)throw Error('Unsigned archive changed after admission');
 console.log('Cloud source and unsigned artifact verified; local signing/export completed');
})().catch(()=>{console.error('Cloud-assisted iOS release stopped; preserve existing job, source and artifacts for inspection');process.exitCode=1;});
