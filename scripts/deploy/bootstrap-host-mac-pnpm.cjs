'use strict';
// A public native tool owned by this Host target, never a global Corepack pin.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const version='12.6.0',packageName='@pnpm/exe.darwin-arm64';
const url='https://registry.npmjs.org/@pnpm/exe.darwin-arm64/-/exe.darwin-arm64-12.6.0.tgz';
const archiveBytes=21755915,archiveSha256='d109f1b2c56dac94978a6ad7bcdbe18809d1f43980f15ceeaef2875b468c0b78';
const integrity='rafpVkjzugKBMxSvGQd5wK1x5eOTkD/+lcJIFHeQhvd+BJ8kDisOOvwhQDrpGd4vd2Fx+hhW0P2Ptt638OlhFg==';
const executableBytes=42650992,executableSha256='3a4b2674fc12ff655113b32ea58ef25d83fff48fc9bb217789a50de316a822d4';
const fail=()=>{throw Error('Frozen Mac Host native package manager is unavailable or changed');};
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const stamp=s=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
const directoryStamp=s=>[s.dev,s.ino,s.uid,s.gid,s.mode].join(':');
function directory(file,create=false){
 if(create){try{fs.mkdirSync(file,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}}
 const before=fs.lstatSync(file,{bigint:true});
 if(!before.isDirectory()||before.isSymbolicLink()||before.uid!==BigInt(process.getuid())||(before.mode&0o077n)||fs.realpathSync(file)!==file)fail();
 return()=>{if(directoryStamp(fs.lstatSync(file,{bigint:true}))!==directoryStamp(before)||fs.realpathSync(file)!==file)fail();};
}
function read(file,maximum){
 const before=fs.lstatSync(file,{bigint:true});
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.uid!==BigInt(process.getuid())||(before.mode&0o022n)||before.size<1n||before.size>BigInt(maximum)||fs.realpathSync(file)!==file)fail();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const value=Buffer.alloc(Number(before.size)+1);let at=0;
  while(at<value.length){const n=fs.readSync(fd,value,at,value.length-at,at);if(!n)break;at+=n;}
  if(at!==Number(before.size)||stamp(before)!==stamp(fs.fstatSync(fd,{bigint:true}))||stamp(before)!==stamp(fs.lstatSync(file,{bigint:true})))fail();
  return value.subarray(0,at);
 }finally{fs.closeSync(fd);}
}
function syncDirectory(file){const fd=fs.openSync(file,fs.constants.O_RDONLY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function exclusive(file,value,mode=0o600){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,mode);try{fs.writeFileSync(fd,value);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}syncDirectory(path.dirname(file));}
const intent=Buffer.from(JSON.stringify({kind:'aglit-host-mac-native-pnpm-v1',packageName,version,archiveBytes,archiveSha256,integrity:'sha512-'+integrity,executableBytes,executableSha256})+'\n');
function layout(tools){return{root:path.join(tools,'native-pnpm-'+version),archive:path.join(tools,'native-pnpm-'+version,'package.tgz'),bin:path.join(tools,'native-pnpm-'+version,'bin'),executable:path.join(tools,'native-pnpm-'+version,'bin/pnpm')};}
function select(tools){
 if(process.platform!=='darwin'||process.arch!=='arm64'||!path.isAbsolute(tools)||path.resolve(tools)!==tools)fail();
 const l=layout(tools),checks=[directory(tools),directory(l.root),directory(l.bin)];
 if(fs.readdirSync(l.root).sort().join(',')!=='bin,intent.json,package.tgz'||fs.readdirSync(l.bin).join(',')!=='pnpm'||!read(path.join(l.root,'intent.json'),16384).equals(intent))fail();
 const archive=read(l.archive,archiveBytes),executable=read(l.executable,executableBytes);
 if(archive.length!==archiveBytes||hash(archive)!==archiveSha256||crypto.createHash('sha512').update(archive).digest('base64')!==integrity||executable.length!==executableBytes||hash(executable)!==executableSha256||(fs.lstatSync(l.executable).mode&0o777)!==0o500)fail();
 for(const check of checks)check();return{executable:l.executable,args:[]};
}
function resourceEnvironment(environment){
 const names=new Set(['PATH','HOME','TMPDIR','TEMP','TMP','LANG','LC_ALL','USER','LOGNAME','CI','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME','XDG_STATE_HOME','NPM_CONFIG_USERCONFIG','NPM_CONFIG_GLOBALCONFIG','NPM_CONFIG_CACHE','npm_config_manage_package_manager_versions','AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_PACKAGE_CD_SOURCE_ADMISSION','AGLIT_PIPELINE_RESOURCE_JOB_ID','AGLIT_PIPELINE_RUNNER_CONFIG','AGLIT_BUILD_MAX_PROCS','AGLIT_WORKTREE_MAINTENANCE_DEADLINE_MS','AGLIT_DEPLOY_COMMITTED_SOURCE','AGLIT_DEPLOY_STARTUP_CLEANUP_DONE']);
 return Object.fromEntries(Object.entries(environment).filter(([key])=>names.has(key)||/^(?:AGLIT_HEAVY_DEPLOY_|AGLIT_LOW_RESOURCE_|AGLIT_DEPLOY_SOURCE_)/.test(key)));
}
// One Host target/ABI namespace, independent of source path or revision. Frozen
// legacy callers retain their original path and are never moved or adopted.
function toolsDirectory(stateDirectory){
 if(typeof stateDirectory!=='string'||!path.isAbsolute(stateDirectory)||path.resolve(stateDirectory)!==stateDirectory)fail();
 return path.join(stateDirectory,'host-mac-tools',hash('host-mac-tools-v2:host-mac:'+process.platform+'-'+process.arch+'-node'+process.versions.modules));
}
async function prepare(source,revision,tools){
 if(process.platform!=='darwin'||process.arch!=='arm64'||!path.isAbsolute(source)||path.resolve(source)!==source||fs.realpathSync(source)!==source||!/^[a-f0-9]{40}$/.test(revision)||!path.isAbsolute(tools)||path.resolve(tools)!==tools||path.basename(path.dirname(tools))!=='host-mac-tools'||(path.basename(tools)!==hash(source)&&tools!==toolsDirectory(path.dirname(path.dirname(tools)))))fail();
 const git=args=>execFileSync('git',['--no-optional-locks','-C',source,...args],{encoding:'utf8',timeout:30000,maxBuffer:1048576,stdio:['ignore','pipe','ignore'],env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}});
 const frozen=(relative,maximum)=>{const value=read(path.join(source,relative),maximum);if(!value.equals(Buffer.from(git(['show',revision+':'+relative]))))fail();return value;};
 const checkSource=()=>{if(git(['rev-parse','HEAD']).trim()!==revision||JSON.parse(frozen('package.json',1048576)).packageManager!=='pnpm@'+version||!frozen('scripts/deploy/bootstrap-host-mac-pnpm.cjs',1048576).equals(read(__filename,1048576)))fail();};
 checkSource();const checkTools=directory(tools),l=layout(tools);let created=false;
 try{fs.mkdirSync(l.root,{mode:0o700});created=true;}catch(error){if(error.code!=='EEXIST')throw error;}
 const checkRoot=directory(l.root);
 if(created)exclusive(path.join(l.root,'intent.json'),intent);
 else if(!read(path.join(l.root,'intent.json'),16384).equals(intent))fail();
 if(fs.readdirSync(l.root).some(name=>!['intent.json','package.tgz','bin'].includes(name)))fail();
 if(!fs.existsSync(l.archive)){
  const temporary=path.join(l.root,'package.tgz.partial'),fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);let count=0;
  try{
   const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(120000)});
   if(!response.ok||response.url!==url||response.headers.get('content-length')!==String(archiveBytes)||!response.body)fail();
   for await(const part of response.body){count+=part.length;if(count>archiveBytes)fail();let at=0;while(at<part.length){const n=fs.writeSync(fd,part,at);if(n<1)fail();at+=n;}}
   if(count!==archiveBytes)fail();fs.fsyncSync(fd);
  }finally{fs.closeSync(fd);}
  const value=read(temporary,archiveBytes);if(value.length!==archiveBytes||hash(value)!==archiveSha256||crypto.createHash('sha512').update(value).digest('base64')!==integrity)fail();
  checkSource();checkTools();checkRoot();fs.linkSync(temporary,l.archive);fs.unlinkSync(temporary);syncDirectory(l.root);
 }
 const archive=read(l.archive,archiveBytes);if(archive.length!==archiveBytes||hash(archive)!==archiveSha256||crypto.createHash('sha512').update(archive).digest('base64')!==integrity)fail();
 directory(l.bin,true);
 if(fs.readdirSync(l.bin).some(name=>name!=='pnpm'))fail();
 if(!fs.existsSync(l.executable)){
  const native=(args,maximum)=>execFileSync('/usr/bin/tar',args,{encoding:undefined,timeout:30000,maxBuffer:maximum,stdio:['ignore','pipe','ignore']});
  const members=native(['-tzf',l.archive],16384).toString('utf8').trim().split('\n').sort();
  if(members.join(',')!==['package/LICENSE','package/THIRD-PARTY-NOTICES.md','package/package.json','package/pnpm'].sort().join(','))fail();
  const binary=native(['-xzOf',l.archive,'package/pnpm'],executableBytes+1);
  if(binary.length!==executableBytes||hash(binary)!==executableSha256)fail();
  checkSource();checkTools();checkRoot();exclusive(l.executable,binary,0o500);
 }
 const selected=select(tools);if(execFileSync(selected.executable,['--version'],{encoding:'utf8',timeout:30000,maxBuffer:4096,stdio:['ignore','pipe','ignore']}).trim()!==version)fail();
 checkSource();checkTools();checkRoot();select(tools);
}
if(require.main===module){const a=process.argv.slice(2);if(a.length!==6||a[0]!=='--source'||a[2]!=='--revision'||a[4]!=='--tools')process.exitCode=1;else prepare(a[1],a[3],a[5]).catch(()=>{console.error('Frozen Mac Host native package manager preparation stopped; preserve its private resources.');process.exitCode=1;});}
module.exports={select,resourceEnvironment,toolsDirectory};
