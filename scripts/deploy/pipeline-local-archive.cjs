'use strict';
// Read-only admission of retained, unsigned local Xcode output.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {buildWorkspace}=require('./pipeline-build-workspace.cjs');
const {pipelineRoot}=require('./pipeline-build-lane.cjs');
const {fileHash}=require('./pipeline-unsigned-archive.cjs');
function directory(p,privateMode=false){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(p)!==p||s.uid!==process.getuid()||privateMode&&(s.mode&0o077))throw Error('Unsafe local archive directory');}
function json(p,limit=2000000){const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(p)!==p||s.uid!==process.getuid()||s.size>limit)throw Error('Unsafe local archive receipt');return JSON.parse(fs.readFileSync(p,'utf8'));}
function archiveDigest(root){
 directory(root);const hash=crypto.createHash('sha256');let count=0,bytes=0;
 const visit=(dir,depth)=>{
  if(depth>32)throw Error('Local archive depth exceeded');
  for(const name of fs.readdirSync(dir).sort()){
   if(/[\r\n\0]/.test(name)||++count>50000)throw Error('Unsafe local archive entry');
   const p=path.join(dir,name),rel=path.relative(root,p),s=fs.lstatSync(p);
   if(s.uid!==process.getuid())throw Error('Local archive owner changed');
   if(s.isSymbolicLink()){
    const target=fs.readlinkSync(p),resolved=path.resolve(path.dirname(p),target);
    if(path.isAbsolute(target)||resolved!==root&&!resolved.startsWith(root+path.sep)||!fs.realpathSync(p).startsWith(root+path.sep))throw Error('Local archive link escaped');
    hash.update(JSON.stringify([rel,'link',target])+'\n');
   }else if(s.isDirectory()){directory(p);hash.update(JSON.stringify([rel,'directory',s.mode&0o777])+'\n');visit(p,depth+1);}
   else if(s.isFile()){
    if((bytes+=s.size)>3000000000)throw Error('Local archive size exceeded');
    const digest=fileHash(p),after=fs.lstatSync(p);
    if(after.ino!==s.ino||after.size!==s.size||after.mtimeMs!==s.mtimeMs||after.mode!==s.mode)throw Error('Local archive changed while reading');
    hash.update(JSON.stringify([rel,'file',s.mode&0o777,s.size,digest])+'\n');
   }else throw Error('Unsupported local archive entry');
  }
 };
 visit(root,0);return hash.digest('hex');
}
function inspectLocalArchive(config,binding){
 const {targetJobId,source,version,build}=binding;
 if(!/^[a-f0-9-]{36}$/.test(targetJobId)||!/^[a-f0-9]{40}$/.test(source)||!/^\d+\.\d+\.\d+$/.test(version)||!/^\d+$/.test(build)||!path.isAbsolute(config.artifactDirectory))throw Error('Invalid local archive binding');
 const workspace=buildWorkspace(config,targetJobId),output=workspace.outputs,native=path.join(output,'native'),unpack=path.join(native,'unpacked');
 directory(workspace.root,true);directory(output,true);directory(native,true);directory(unpack);
 // Any signing/export/upload output remains quarantined; only compilation is resumable.
 if(fs.readdirSync(workspace.root).some(n=>!['outputs','source-provenance.json','release-authorization.json'].includes(n))||fs.readdirSync(output).some(n=>!['native','build-timings.jsonl'].includes(n))||fs.readdirSync(native).some(n=>!['source-recipe.json','unpacked','compile-completed.json','generated-source-checkpoint'].includes(n))||fs.readdirSync(unpack).sort().join(',')!=='AglitAI.xcarchive,provenance.json')throw Error('Unknown local output prevents resume');
 const provenance=json(path.join(workspace.root,'source-provenance.json'),32768),sourceRoot=provenance.sourceRoot;
 const relative=typeof sourceRoot==='string'?path.relative(path.join(pipelineRoot(config),'mobile/ios'),sourceRoot).split(path.sep):[];
 if(provenance.version!==1||provenance.jobId!==targetJobId||provenance.sourceCommit!==source||relative.length!==2||relative[1]!=='source'||!/^darwin-arm64-node[1-9][0-9]*$/.test(relative[0]))throw Error('Unbound local source lane');
 directory(sourceRoot);directory(path.join(sourceRoot,'.git'));
 execFileSync('git',['diff','--quiet','HEAD'],{cwd:sourceRoot,timeout:10000});
 if(execFileSync('git',['rev-parse',source+'^{tree}'],{cwd:config.repo,encoding:'utf8',timeout:10000}).trim()!==provenance.sourceTree)throw Error('Local source tree mismatch');
 const owner=json(path.join(path.dirname(sourceRoot),'source-owner.json'),32768);
 if(!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,sourceRoot,owner))throw Error('Local source lane owner changed');
 const lock=path.join(path.dirname(sourceRoot),'.build-lock');
 if(fs.existsSync(lock)){
  const active=json(path.join(lock,'owner.json'),32768);
  if(!binding.activeJobId||active.jobId!==binding.activeJobId||!Number.isSafeInteger(active.pid))throw Error('Local source lane is occupied');
  process.kill(active.pid,0);
 }
 const recipe=json(path.join(native,'source-recipe.json')),proof=json(path.join(unpack,'provenance.json'));
 if(recipe.source!==source||recipe.runId!==targetJobId||recipe.version!==version||String(recipe.build)!==build||recipe.prefix!=='8DVJD3J343'||recipe.compiler!=='local-xcode'||proof.source!==source||proof.runId!==targetJobId||proof.version!==version||String(proof.build)!==build||proof.prefix!==recipe.prefix||proof.compiler!=='local-xcode'||proof.archiveMethod!=='device-product-assembly'||JSON.stringify(recipe.files)!==JSON.stringify(proof.files)||!proof.files||Object.keys(proof.files).length<10)throw Error('Local native provenance mismatch');
 const checkpoint=path.join(native,'generated-source-checkpoint');
 if(fs.existsSync(checkpoint)){
  directory(checkpoint,true);const receipt=json(path.join(checkpoint,'receipt.json'),32768);
  if(receipt.source!==source||receipt.runId!==targetJobId||!receipt.files)throw Error('Generated source checkpoint mismatch');
  const allowed=['packages/mobile-app/ios/AglitAI.xcodeproj/project.pbxproj','packages/mobile-app/ios/AglitAI/Info.plist'];
  for(const [name,value] of Object.entries(receipt.files))if(!allowed.includes(name)||value.originalSha256!==proof.files[name]||value.generatedSha256!==null&&fileHash(path.join(checkpoint,name))!==value.generatedSha256)throw Error('Generated source checkpoint changed');
 }
 const inputs=Object.entries(proof.files);
 for(const [name,digest] of inputs)if(!/^[a-f0-9]{64}$/.test(String(digest))||/[\r\n\0]/.test(name)||name.startsWith('/')||name.split('/').includes('..')||!name.startsWith('packages/')&&!name.startsWith('scripts/')&&!name.startsWith('patches/')&&!['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','.npmrc'].includes(name))throw Error('Unsafe original local input');
 const objects=execFileSync('git',['cat-file','--batch'],{cwd:config.repo,input:inputs.map(([name])=>source+':'+name+'\n').join(''),timeout:20000,maxBuffer:128000000});let offset=0;
 for(const [,digest] of inputs){
  const end=objects.indexOf(10,offset),header=objects.subarray(offset,end).toString().match(/^[a-f0-9]{40} blob (\d+)$/);
  if(end<offset||!header)throw Error('Original local Git input unavailable');
  const size=Number(header[1]);offset=end+1;
  if(size>16000000||offset+size>=objects.length||objects[offset+size]!==10||crypto.createHash('sha256').update(objects.subarray(offset,offset+size)).digest('hex')!==digest)throw Error('Local input differs from frozen Git');offset+=size+1;
 }
 if(offset!==objects.length)throw Error('Unexpected original local Git input');
 const archive=path.join(unpack,'AglitAI.xcarchive'),application=path.join(archive,'Products/Applications/AglitAI.app');directory(application);
 const info=JSON.parse(execFileSync('plutil',['-convert','json','-o','-',path.join(application,'Info.plist')],{encoding:'utf8',timeout:10000}));
 if(info.CFBundleIdentifier!=='ai.aglit.mobile'||String(info.CFBundleVersion)!==build||info.CFBundleShortVersionString!==version||typeof info.CFBundleExecutable!=='string'||path.basename(info.CFBundleExecutable)!==info.CFBundleExecutable||fs.existsSync(path.join(application,'_CodeSignature'))||fileHash(path.join(application,info.CFBundleExecutable))!==proof.binarySha256)throw Error('Local unsigned application mismatch');
 const archiveSha256=archiveDigest(archive);
 if(binding.archiveSha256&&binding.archiveSha256!==archiveSha256)throw Error('Local archive changed since inspection');
 return {archive,archiveSha256,proof,sourceRoot,compiler:'local-xcode'};
}
module.exports={inspectLocalArchive,archiveDigest};
