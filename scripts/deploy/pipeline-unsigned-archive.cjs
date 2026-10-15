'use strict';
// Read-only admission of an exact retained cloud artifact. Never signs, uploads,
// edits the original archive, or treats a cloud compile as a Store release.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const {buildWorkspace}=require('./pipeline-build-workspace.cjs');
function regular(file,limit=Infinity){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(file)!==file||s.size>limit)throw Error('Unsafe retained artifact');return s;}
function json(file,limit=2000000){regular(file,limit);return JSON.parse(fs.readFileSync(file,'utf8'));}
function fileHash(file){regular(file);const hash=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buffer=Buffer.alloc(65536);try{let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,n));return hash.digest('hex');}finally{fs.closeSync(fd);}}
function directory(dir){const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(dir)!==dir)throw Error('Unsafe retained directory');}
function inspectUnsignedArchive(config,binding){
 const {targetJobId,source,version,build}=binding;
 if(!/^[a-f0-9-]{36}$/.test(targetJobId)||!/^[a-f0-9]{40}$/.test(source)||!/^\d+\.\d+\.\d+$/.test(version)||!/^\d+$/.test(build)||!path.isAbsolute(config.artifactDirectory))throw Error('Invalid unsigned archive binding');
 const output=path.join(config.artifactDirectory,'jobs',targetJobId,'outputs'),cloud=path.join(output,'cloud');
 directory(output);directory(cloud);
 if(fs.readdirSync(output).join(',')!=='cloud'||fs.readdirSync(cloud).sort().join(',')!=='build.json,download.json,native-archive.tar.gz,submission-started.json,unpacked')throw Error('An export or unknown retained output prevents resume');
 const receipt=json(path.join(cloud,'build.json'),2048),download=json(path.join(cloud,'download.json'),2048),submission=json(path.join(cloud,'submission-started.json'),2048);
 if(!/^[a-f0-9-]{36}$/.test(receipt.id)||receipt.source!==source||receipt.version!==version||String(receipt.build)!==build||download.id!==receipt.id||download.source!==source||! /^[a-f0-9]{64}$/.test(download.sha256)||!Number.isSafeInteger(download.size)||submission.source!==source||submission.jobId!==targetJobId||!Number.isSafeInteger(submission.startedAt))throw Error('Unsigned archive receipts disagree');
 const archiveFile=path.join(cloud,'native-archive.tar.gz'),stat=regular(archiveFile,3000000000);
 if(stat.size!==download.size||fileHash(archiveFile)!==download.sha256||binding.archiveSha256&&binding.archiveSha256!==download.sha256||binding.cloudBuildId&&binding.cloudBuildId!==receipt.id)throw Error('Retained cloud artifact digest mismatch');
 const unpack=path.join(cloud,'unpacked');directory(unpack);
 const proof=json(path.join(unpack,'provenance.json'));
 const sourceRoot=buildWorkspace(config,targetJobId).source;directory(sourceRoot);
 if(execFileSync('git',['rev-parse','HEAD'],{cwd:sourceRoot,encoding:'utf8',timeout:10000}).trim()!==source)throw Error('Original source unavailable');
 const recipe=json(path.join(sourceRoot,'packages/mobile-app/.eas/unsigned-release.json'));
 if(proof.source!==source||proof.version!==version||String(proof.build)!==build||proof.prefix!=='8DVJD3J343'||proof.cloudBuildId!==receipt.id||JSON.stringify(recipe.files)!==JSON.stringify(proof.files)||recipe.source!==source||recipe.version!==version||String(recipe.build)!==build||recipe.prefix!==proof.prefix||!proof.files||Object.keys(proof.files).length<10)throw Error('Unsigned archive source proof mismatch');
 for(const [name,hash] of Object.entries(proof.files)){
  if(!/^[a-f0-9]{64}$/.test(String(hash))||/[\r\n\0]/.test(name)||name.startsWith('/')||name.split('/').includes('..')||!name.startsWith('packages/')&&!name.startsWith('scripts/')&&!['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc'].includes(name))throw Error('Unsafe original input');
 }
 const inputs=Object.entries(proof.files);
 const objects=execFileSync('git',['cat-file','--batch'],{cwd:config.repo,input:inputs.map(([name])=>source+':'+name+'\n').join(''),timeout:20000,maxBuffer:128000000});
 let offset=0;
 for(const [,hash] of inputs){
  const end=objects.indexOf(10,offset),header=objects.subarray(offset,end).toString().match(/^[a-f0-9]{40} blob (\d+)$/);
  if(end<offset||!header)throw Error('Original Git input unavailable');
  const size=Number(header[1]);offset=end+1;
  if(size>16000000||offset+size>=objects.length||objects[offset+size]!==10||crypto.createHash('sha256').update(objects.subarray(offset,offset+size)).digest('hex')!==hash)throw Error('Original input proof differs from frozen Git');
  offset+=size+1;
 }
 if(offset!==objects.length)throw Error('Unexpected original Git input');
 const archive=path.join(unpack,'AglitAI.xcarchive');directory(archive);
 const application=path.join(archive,'Products/Applications/AglitAI.app');directory(application);
 const info=JSON.parse(execFileSync('plutil',['-convert','json','-o','-',path.join(application,'Info.plist')],{encoding:'utf8',timeout:10000}));
 if(info.CFBundleIdentifier!=='ai.aglit.mobile'||String(info.CFBundleVersion)!==build||info.CFBundleShortVersionString!==version||typeof info.CFBundleExecutable!=='string'||path.basename(info.CFBundleExecutable)!==info.CFBundleExecutable||fs.existsSync(path.join(application,'_CodeSignature'))||fileHash(path.join(application,info.CFBundleExecutable))!==proof.binarySha256)throw Error('Retained unsigned application mismatch');
 const env={...Object.fromEntries(Object.entries(process.env).filter(([key])=>['HOME','PATH','TMPDIR','TMP','TEMP','LANG','LC_ALL','EXPO_TOKEN'].includes(key))),CI:'1',EXPO_NO_DOTENV:'1'};
 const observed=spawnSync('npm',['exec','--yes','--package=eas-cli@24.4.1','--','eas','build:view',receipt.id,'--json'],{cwd:path.join(sourceRoot,'packages/mobile-app'),env,encoding:'utf8',timeout:30000,maxBuffer:1000000});
 if(observed.status!==0)throw Error('Existing cloud build observation unavailable');
 const b=JSON.parse(observed.stdout),app=json(path.join(sourceRoot,'packages/mobile-app/app.json'));
 if(b.id!==receipt.id||b.status!=='FINISHED'||b.platform!=='IOS'||b.buildProfile!=='fido-unsigned'||(b.project?.id||b.app?.id)!==app.expo.extra.eas.projectId||b.appIdentifier!=='ai.aglit.mobile'||b.isForIosSimulator!==false||b.gitCommitHash!==source||!(b.artifacts?.buildUrl||b.artifacts?.applicationArchiveUrl))throw Error('Original cloud build is not a finished unsigned artifact');
 return {archiveFile,proof,archiveSha256:download.sha256,cloudBuildId:receipt.id,size:stat.size};
}
module.exports={inspectUnsignedArchive,fileHash};
