#!/usr/bin/env node
'use strict';
// Public build tooling only. No keychain/private signing/account operation.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{execFileSync,spawn,spawnSync}=require('node:child_process');
const repo=path.resolve(__dirname,'../..'),schema=require('./customer-mac-portable-git-build.schema.json');
const supervision=require('../vm/mac/customer-factory-qualification/build-supervision.cjs');
const VERSION='2.56.0',SOURCE_URL='https://www.kernel.org/pub/software/scm/git/git-2.56.0.tar.gz';
const SOURCE_SHA='826817fd3671b8565586d6d49f688298de8354ab11db829c02720e5c74b9b39f',SOURCE_BYTES=12765691;
const HARDWARE='189CC2C9-A6A2-5CFA-9C9F-BE253C611F74',REPOSITORY='https://github.com/octocat/Hello-World.git';
const NATIVE=['bin/git','libexec/git-core/git-remote-http','libexec/git-core/git-remote-https'];
let failureStage='producer-input-path';
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const need=value=>{if(!value)throw Error('Portable Git original public build custody denied');};
const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
function held(file,max=134217728){const before=fs.lstatSync(file);need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.uid===501&&!(before.mode&0o022)&&before.size>0&&before.size<=max&&fs.realpathSync(file)===file);const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{need(stamp(fs.fstatSync(fd))===stamp(before));const bytes=fs.readFileSync(fd);const stable=()=>need(stamp(fs.fstatSync(fd))===stamp(before)&&stamp(fs.lstatSync(file))===stamp(before));stable();return{bytes,stable,close:()=>fs.closeSync(fd)};}catch(e){fs.closeSync(fd);throw e;}}
function directory(file){const st=fs.lstatSync(file);need(st.isDirectory()&&!st.isSymbolicLink()&&st.uid===501&&!(st.mode&0o022)&&fs.realpathSync(file)===file);}
function command(program,args,env,cwd){return execFileSync(program,args,{env,cwd,stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:1048576}).toString().trim();}
const metadataEnv=()=>({PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C',LC_ALL:'C',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_OPTIONAL_LOCKS:'0'});
function original(){need(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()===501&&process.geteuid()===501&&os.userInfo().homedir==='/Users/admin');const env=metadataEnv();need(command('/usr/sbin/sysctl',['-n','hw.model'],env)==='VirtualMac2,1');const text=command('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],env);need(text.match(/"IOPlatformUUID"\s*=\s*"([^"\r\n]+)"/)?.[1]===HARDWARE);}
function input(file){const h=held(file,65536);try{const v=JSON.parse(h.bytes);need(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...schema.required].sort().join(','));for(const [name,r] of Object.entries(schema.properties)){const x=v[name];need(typeof x==='string'&&(!r.const||x===r.const)&&(!r.enum||r.enum.includes(x))&&(!r.pattern||new RegExp(r.pattern).test(x))&&(!r.maxLength||x.length<=r.maxLength));}need(path.resolve(v.sourceArchive)===v.sourceArchive);const central=path.join(os.userInfo().homedir,'.aglit-ai/purgeable-artifacts');directory(central);const sourceDir=path.dirname(v.sourceArchive);need(path.dirname(sourceDir)===central&&/^customer-portable-git-source-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(path.basename(sourceDir)));directory(sourceDir);const output=path.join(central,'customer-portable-git-build-'+v.outputId);return{v,h,output};}catch(e){h.close();throw e;}}
function frozen(source){need(command('/usr/bin/git',['-C',repo,'rev-parse','HEAD'],metadataEnv())===source&&!command('/usr/bin/git',['-C',repo,'status','--porcelain','--untracked-files=no'],metadataEnv()));}
function prefix(bytes){need(bytes.length>=32&&bytes.readUInt32LE(0)===0xfeedfacf&&bytes.readUInt32LE(4)===0x100000c&&bytes.readUInt32LE(8)===0&&bytes.readUInt32LE(12)===2);const count=bytes.readUInt32LE(16),length=bytes.readUInt32LE(20);need(count>0&&count<=256&&length<=1048576&&32+length<bytes.length);const normalized=Buffer.from(bytes);let at=32,end=bytes.length,signature=false;for(let i=0;i<count;i++){need(at+8<=32+length);const cmd=bytes.readUInt32LE(at),size=bytes.readUInt32LE(at+4);need(size>=8&&size%8===0&&at+size<=32+length);if(cmd===0x1d){need(!signature&&size===16);signature=true;end=bytes.readUInt32LE(at+8);need(end>=32+length&&end+bytes.readUInt32LE(at+12)===bytes.length);normalized.fill(0,at+8,at+16);}if(cmd===0x19&&bytes.subarray(at+8,at+24).toString().replace(/\0.*$/,'')==='__LINKEDIT'){need(size>=72);normalized.fill(0,at+32,at+40);normalized.fill(0,at+48,at+56);}at+=size;}need(at===32+length);return sha(normalized.subarray(0,end));}
function noEntitlements(bytes){const count=bytes.readUInt32LE(16);let at=32,offset,size;for(let i=0;i<count;i++){if(bytes.readUInt32LE(at)===0x1d){offset=bytes.readUInt32LE(at+8);size=bytes.readUInt32LE(at+12);}at+=bytes.readUInt32LE(at+4);}need(Number.isInteger(offset)&&size>=12);const blob=bytes.subarray(offset,offset+size);need(blob.readUInt32BE(0)===0xfade0cc0);const length=blob.readUInt32BE(4),slots=blob.readUInt32BE(8);need(length<=size&&slots>0&&slots<=64&&12+slots*8<=length);for(let i=0;i<slots;i++)need(![5,7].includes(blob.readUInt32BE(12+i*8)));}
function systemLibraries(file){const lines=command('/usr/bin/otool',['-L',file],metadataEnv()).split('\n');need(lines.shift()===file+':');const libraries=lines.map(line=>/^\s+([^\s]+) \(compatibility version [^\r\n]+\)$/.exec(line)?.[1]);need(libraries.length>0&&libraries.every(name=>typeof name==='string'&&(name.startsWith('/usr/lib/')||name.startsWith('/System/Library/Frameworks/'))&&!name.includes('/../')));return libraries;}
function publisher(file,bytes){noEntitlements(bytes);command('/usr/bin/codesign',['--verify','--strict','--all-architectures','-R','anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',file],metadataEnv());const result=spawnSync('/usr/bin/codesign',['-d','--verbose=4',file],{env:metadataEnv(),encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:65536});need(result.status===0&&!result.error);const detail=result.stderr;const flags=/^CodeDirectory [^\r\n]*flags=0x([a-f0-9]+)[^\r\n]*$/m.exec(detail);need(flags&&(Number.parseInt(flags[1],16)&0x10000)!==0&&/^TeamIdentifier=8DVJD3J343$/m.test(detail)&&/^Timestamp=(?!none$)[^\r\n]+$/m.test(detail));systemLibraries(file);}
const extract=String.raw`import os,sys,tarfile,pathlib
root=pathlib.Path(sys.argv[2]);count=total=0;seen=set()
# The upstream top-level Makefile includes gitweb/Makefile even when building
# only git and git-remote-http. Keep its source; no gitweb target is selected.
skip={'t','Documentation','RelNotes','subprojects','contrib','git-gui','gitk-git','po','perl','.github','ci'}
with tarfile.open(sys.argv[1],'r:gz') as archive:
 for member in archive.getmembers():
  count+=1;total+=member.size
  if count>30000 or total>536870912:raise ValueError('source budget')
  name=member.name.rstrip('/');parts=name.split('/')
  if parts[0]!='git-2.56.0' or any(not p or p in ('.','..') or '\\' in p or any(ord(c)<32 or ord(c)==127 for c in p) for p in parts):raise ValueError('source path')
  if name in seen:raise ValueError('source duplicate')
  seen.add(name)
  if len(parts)>1 and parts[1] in skip:continue
  target=root.joinpath(*parts)
  if member.isdir():target.mkdir(parents=True,exist_ok=True,mode=0o700)
  elif member.isfile():
   target.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
   source=archive.extractfile(member)
   with target.open('xb') as dest:
    size=0
    while True:
     chunk=source.read(65536)
     if not chunk:break
     size+=len(chunk)
     if size>member.size:raise ValueError('source size')
     dest.write(chunk)
    if size!=member.size:raise ValueError('source size')
   target.chmod(0o700 if member.mode&0o111 else 0o600)
  else:raise ValueError('source special file')
`;
async function owned(program,args,env,cwd,log){await new Promise((resolve,reject)=>{const child=spawn(program,args,{cwd,env,stdio:['ignore',log,log],detached:false});let over=false;const timer=setInterval(()=>{if(fs.fstatSync(log).size>16777216&&!over){over=true;if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');}},250);child.once('error',error=>{clearInterval(timer);reject(error);});child.once('close',code=>{clearInterval(timer);code===0&&!over?resolve():reject(Error('Owned public native compilation failed'));});});}
function payloadFiles(payload){const names=[];const visit=(dir,base='')=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const name=base+e.name,file=path.join(dir,e.name);need(!e.isSymbolicLink());if(e.isDirectory()){directory(file);visit(file,name+'/');}else{need(e.isFile());names.push(name);}}};visit(payload);return names.sort();}
function publicEnv(home,execPath){return{...metadataEnv(),HOME:home,XDG_CONFIG_HOME:home,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_EXEC_PATH:execPath,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'};}
async function run(file,worker=false){failureStage='producer-input-path';const central=path.join(os.userInfo().homedir,'.aglit-ai/purgeable-artifacts');need(typeof file==='string'&&path.basename(file)==='input.json'&&path.dirname(path.dirname(file))===central&&/^customer-portable-git-input-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(path.basename(path.dirname(file))));if(worker){failureStage='worker-owner-channel';await supervision.assertOwnedWorker({repo,entry:__filename,input:file});}failureStage='original-native-device';original();directory(path.dirname(file));failureStage='closed-build-input';const state=input(file);let archive;try{failureStage='source-archive-custody';archive=held(state.v.sourceArchive,SOURCE_BYTES);need(archive.bytes.length===SOURCE_BYTES&&sha(archive.bytes)===SOURCE_SHA);failureStage='frozen-source';frozen(state.v.toolingSourceCommit);if(!worker){failureStage='parent-owned-supervisor';supervision.admitCanonicalQueues(repo);return await supervision.runOwnedWorker({repo,entry:__filename,input:file,deadlineMs:2700000});}
 const {v,output}=state,payload=path.join(output,'git'),receiptFile=path.join(output,'compile-receipt.json');
 if(v.phase==='compile'){
  failureStage='compile-output';need(!fs.existsSync(output));fs.mkdirSync(output,{mode:0o700});process.umask(0o077);const home=path.join(output,'home');fs.mkdirSync(home,{mode:0o700});
  fs.writeFileSync(path.join(output,'upstream-source.tar.gz'),archive.bytes,{flag:'wx',mode:0o400});
  const log=fs.openSync(path.join(output,'compile.log'),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);let sdk,compiler;
  try{const env=publicEnv(home,path.join(payload,'libexec/git-core'));failureStage='compile-extract';await owned('/usr/bin/python3',['-c',extract,path.join(output,'upstream-source.tar.gz'),output],env,output,log);failureStage='compile-toolchain';
   compiler=command('/usr/bin/xcrun',['--find','clang'],metadataEnv());sdk=command('/usr/bin/xcrun',['--sdk','macosx','--show-sdk-path'],metadataEnv());need(compiler==='/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang'&&sdk==='/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX26.2.sdk');
   const source=path.join(output,'git-'+VERSION),flags=['-j1','CC='+compiler,'CFLAGS=-O2 -isysroot '+sdk+' -arch arm64 -mmacosx-version-min=13.0','LDFLAGS=-isysroot '+sdk+' -arch arm64 -mmacosx-version-min=13.0','prefix=/aglit-portable-git','RUNTIME_PREFIX=YesPlease','NO_HOMEBREW=YesPlease','NO_FINK=YesPlease','NO_DARWIN_PORTS=YesPlease','NO_GETTEXT=YesPlease','NO_TCLTK=YesPlease','NO_PERL=YesPlease','NO_PYTHON=YesPlease','NO_RUST=YesPlease','NO_EXPAT=YesPlease','NO_OPENSSL=YesPlease','CURL_LDFLAGS=-lcurl','CURL_CFLAGS=-I'+sdk+'/usr/include','git','git-remote-http'];
   failureStage='compile-make';await owned('/usr/bin/make',flags,env,source,log);failureStage='compile-receipt';fs.mkdirSync(payload,{mode:0o700});for(const d of ['bin','libexec','libexec/git-core'])fs.mkdirSync(path.join(payload,d),{mode:0o700});
   for(const name of NATIVE){const binary=held(path.join(source,name==='bin/git'?'git':'git-remote-http'));try{prefix(binary.bytes);fs.writeFileSync(path.join(payload,name),binary.bytes,{flag:'wx',mode:0o500});}finally{binary.close();}}
   const license=held(path.join(source,'COPYING'),65536);try{fs.writeFileSync(path.join(payload,'COPYING'),license.bytes,{flag:'wx',mode:0o400});}finally{license.close();}
   const files=NATIVE.map(name=>{const binary=held(path.join(payload,name));try{return{path:name,bytes:binary.bytes.length,sha256:sha(binary.bytes),codePrefixSha256:prefix(binary.bytes),systemLibraries:systemLibraries(path.join(payload,name))};}finally{binary.close();}});
   const receipt={kind:'aglit-customer-mac-portable-git-build-receipt-v1',phase:'compiled',toolingSourceCommit:v.toolingSourceCommit,outputId:v.outputId,sourceUrl:SOURCE_URL,sourceSha256:SOURCE_SHA,sdkVersion:'26.2',compiler,flags,files};
   frozen(v.toolingSourceCommit);archive.stable();state.h.stable();fs.writeFileSync(receiptFile,JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o400});return receipt;
  }finally{fs.closeSync(log);}
 }
 failureStage='signed-qualification';directory(output);directory(payload);const receipt=held(receiptFile,65536);try{const compiled=JSON.parse(receipt.bytes);need(compiled&&Object.keys(compiled).sort().join(',')==='compiler,files,flags,kind,outputId,phase,sdkVersion,sourceSha256,sourceUrl,toolingSourceCommit'&&compiled.kind==='aglit-customer-mac-portable-git-build-receipt-v1'&&compiled.phase==='compiled'&&compiled.toolingSourceCommit===v.toolingSourceCommit&&compiled.outputId===v.outputId&&compiled.sourceUrl===SOURCE_URL&&compiled.sourceSha256===SOURCE_SHA&&compiled.sdkVersion==='26.2'&&Array.isArray(compiled.files)&&compiled.files.length===3);for(const row of compiled.files)need(row&&Object.keys(row).sort().join(',')==='bytes,codePrefixSha256,path,sha256,systemLibraries'&&NATIVE.includes(row.path)&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<=134217728&&/^[a-f0-9]{64}$/.test(row.sha256)&&/^[a-f0-9]{64}$/.test(row.codePrefixSha256)&&Array.isArray(row.systemLibraries));need(payloadFiles(payload).join(',')===[...NATIVE,'COPYING'].sort().join(','));
  const native=[],holders=[];try{for(const name of NATIVE){const record=compiled.files.find(x=>x.path===name);need(record&&/^[a-f0-9]{64}$/.test(record.codePrefixSha256));const binary=held(path.join(payload,name));holders.push(binary);const originalBinary=held(path.join(output,'git-'+VERSION,name==='bin/git'?'git':'git-remote-http'));try{need(originalBinary.bytes.length===record.bytes&&sha(originalBinary.bytes)===record.sha256&&prefix(originalBinary.bytes)===record.codePrefixSha256);}finally{originalBinary.close();}need(prefix(binary.bytes)===record.codePrefixSha256);publisher(path.join(payload,name),binary.bytes);native.push({path:name,bytes:binary.bytes.length,sha256:sha(binary.bytes)});binary.stable();}
  const license=held(path.join(payload,'COPYING'),65536),originalLicense=held(path.join(output,'git-'+VERSION,'COPYING'),65536);try{need(license.bytes.equals(originalLicense.bytes));native.push({path:'COPYING',bytes:license.bytes.length,sha256:sha(license.bytes)});}finally{originalLicense.close();license.close();}need(native.reduce((total,row)=>total+row.bytes,0)<=134217728);
  // Canonical reviewed244a qualifier owns real heads, bare init, depth fetch,
  // commit readback and final manifest creation. No provisional passed record.
  const {qualifyPortableGit}=require('../../packages/desktop-app/scripts/qualify-portable-runtime-git.cjs');
  const qualified=await qualifyPortableGit({arch:'arm64',caPath:null,execPath:'libexec/git-core',gitPath:'bin/git',httpsRepository:REPOSITORY,platform:'darwin',provenance:{sourceUrl:SOURCE_URL,sourceSha256:SOURCE_SHA,licensePath:'COPYING'},root:payload});
  let manifest;try{manifest=held(path.join(payload,'portable-git.json'),524288);need(qualified.httpsQualified===true&&qualified.gitVersion==='git version '+VERSION&&sha(manifest.bytes)===qualified.runtimeGitManifestSha256);for(const binary of holders)binary.stable();receipt.stable();archive.stable();state.h.stable();frozen(v.toolingSourceCommit);need(payloadFiles(payload).join(',')===[...NATIVE,'COPYING','portable-git.json'].sort().join(','));manifest.stable();
   return{kind:'aglit-customer-mac-portable-git-build-receipt-v1',phase:'qualified',toolingSourceCommit:v.toolingSourceCommit,outputId:v.outputId,manifestSha256:qualified.runtimeGitManifestSha256,files:native};
  }catch(error){if(manifest){manifest.stable();fs.unlinkSync(path.join(payload,'portable-git.json'));}throw error;}finally{manifest?.close();}
  }finally{for(const binary of holders)binary.close();}
 }finally{receipt.close();}
 }finally{archive?.close();state.h.close();}}
module.exports={run};if(require.main===module){const args=process.argv.slice(2);const worker=args.length===5&&args[4]==='--worker';need((args.length===4||worker)&&args[0]==='--input'&&args[2]==='--build'&&args[3]==='--confirm-native-portable-git-build');void run(args[1],worker).then(async value=>{if(worker)await supervision.sendWorkerResult(value);else console.log(JSON.stringify(value));}).catch(async error=>{await supervision.reportBuildFailure(error,failureStage,worker?'worker':'parent');console.error('Original public Git build/qualification did not complete; owned artifacts preserved');process.exitCode=1;});}
