'use strict';
// Bootstrap only the reviewed YAML parser, outside both source dependency roots.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {createRequire}=require('node:module');
const root=path.resolve(__dirname,'../../..');
const version='2.9.1';
const integrity='sha512-3NxN8+78OdzbT7C/WjGsyfPAtJaN3FNDsWxv7Y7mcDsT/oOmgW8BpyQQFFBnvZE3j9Y2Sdz1ULFLezL7Eb2yFw==';
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const fail=()=>{throw Error('Frozen Mac Host YAML bootstrap is unavailable or changed');};
const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
function directory(file){
 const s=fs.lstatSync(file);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(file)!==file)fail();
}
function bytes(file,maximum=32*1024**2,privateFile=false){
 const before=fs.lstatSync(file,{bigint:true});
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.uid!==BigInt(process.getuid())||(before.mode&(privateFile?0o077n:0o022n))||before.size<1n||before.size>BigInt(maximum)||fs.realpathSync(file)!==file)fail();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const value=Buffer.alloc(Number(before.size)+1);let at=0;
  while(at<value.length){const count=fs.readSync(fd,value,at,value.length-at,at);if(!count)break;at+=count;}
  if(at!==Number(before.size)||stamp(before)!==stamp(fs.fstatSync(fd,{bigint:true}))||stamp(before)!==stamp(fs.lstatSync(file,{bigint:true})))fail();
  return value.subarray(0,at);
 }finally{fs.closeSync(fd);}
}
function git(directory,args){
 return execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false',...args],{cwd:directory,encoding:undefined,stdio:['ignore','pipe','ignore'],timeout:30000,maxBuffer:32*1024**2,
  env:{PATH:process.env.PATH,HOME:process.env.HOME,GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0'}});
}
function frozen(directory,revision,name){
 const value=bytes(path.join(directory,name));
 if(!value.equals(git(directory,['show',revision+':'+name])))fail();
 return value;
}
function parserEnvironment(environment){
 const env={};
 const names=new Set(['PATH','HOME','TMPDIR','TEMP','TMP','LANG','LC_ALL','USER','LOGNAME','SystemRoot','WINDIR','COMSPEC','USERPROFILE','LOCALAPPDATA','APPDATA',
  'XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME','XDG_STATE_HOME','NPM_CONFIG_USERCONFIG','NPM_CONFIG_GLOBALCONFIG','NPM_CONFIG_CACHE',
  'npm_config_manage_package_manager_versions','CI','AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_PIPELINE_RESOURCE_JOB_ID','AGLIT_PIPELINE_RUNNER_CONFIG','AGLIT_BUILD_MAX_PROCS','AGLIT_WORKTREE_MAINTENANCE_DEADLINE_MS',
  'AGLIT_DEPLOY_COMMITTED_SOURCE','AGLIT_DEPLOY_STARTUP_CLEANUP_DONE']);
 for(const [key,value]of Object.entries(environment))if(names.has(key)||/^(?:AGLIT_HEAVY_DEPLOY_|AGLIT_LOW_RESOURCE_|AGLIT_DEPLOY_SOURCE_)/.test(key))env[key]=value;
 return env;
}
function frozenSeedLock(sourceLock,seedLock,packageManager){
 // pnpm 12 freezes its own manager graph in the first YAML document. Reuse
 // those exact committed bytes before the separately frozen parser graph.
 const text=sourceLock.toString('utf8'),seed=seedLock.toString('utf8');
 const split=text.indexOf('\n---\n',4),managerVersion=packageManager.replace(/^pnpm@/,'');
 if(!Buffer.from(text).equals(sourceLock)||!Buffer.from(seed).equals(seedLock)||
  !/^pnpm@\d+\.\d+\.\d+$/.test(packageManager)||!text.startsWith('---\n')||split<0||
  text.indexOf('\n---\n',split+1)!==-1||!seed.startsWith("lockfileVersion: '9.0'\n")||/^---\s*$/m.test(seed))fail();
 const manager=sourceLock.subarray(0,Buffer.byteLength(text.slice(0,split+1)));
 const prefix="---\nlockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    configDependencies: {}\n    packageManagerDependencies:\n      pnpm:\n        specifier: "+managerVersion+'\n        version: '+managerVersion+'\n\npackages:\n';
 if(!manager.toString('utf8').startsWith(prefix))fail();
 return Buffer.concat([manager,Buffer.from('---\n'),seedLock]);
}
async function provision({source,revision,tools,store=path.join(tools,'store'),environment,queued,packageManager}){
 if(process.platform!=='darwin'||process.arch!=='arm64'||!path.isAbsolute(source)||fs.realpathSync(source)!==source||!/^[a-f0-9]{40}$/.test(revision)||typeof queued!=='function')fail();
 directory(tools);
 if(git(source,['rev-parse','HEAD']).toString().trim()!==revision)fail();
 const sourcePackage=frozen(source,revision,'package.json'),sourceLock=frozen(source,revision,'pnpm-lock.yaml'),manifest=JSON.parse(sourcePackage);
 const bootstrapRevision=git(root,['rev-parse','HEAD']).toString().trim();
 const packageBytes=frozen(root,bootstrapRevision,'packages/desktop-app/scripts/host-yaml-package.json');
 const lockBytes=frozen(root,bootstrapRevision,'packages/desktop-app/scripts/host-yaml-pnpm-lock.yaml');
 const bootstrap=JSON.parse(packageBytes);
 if(manifest.devDependencies?.yaml!==version||bootstrap.name!=='aglit-package-cd-host-yaml'||bootstrap.private!==true||bootstrap.packageManager!==manifest.packageManager||
  Object.keys(bootstrap).sort().join(',')!=='dependencies,name,packageManager,private,version'||JSON.stringify(bootstrap.dependencies)!==JSON.stringify({yaml:version}))fail();
 const projectLock=frozenSeedLock(sourceLock,lockBytes,manifest.packageManager);
 // Frozen source checks above establish each caller. Cache only the parser's
 // actual dependency inputs, so a new source path/commit cannot create a copy.
 const inputs={version:3,kind:'package-cd-host-yaml-v3',packageSha256:digest(packageBytes),lockSha256:digest(lockBytes),projectLockSha256:digest(projectLock)};
 const owner=Buffer.from(JSON.stringify(inputs)+'\n'),project=path.join(tools,'yaml-'+digest(owner));
 const files=new Map([['.inputs.json',owner],['package.json',packageBytes],['pnpm-lock.yaml',projectLock],
  ['.npmrc',Buffer.from('registry=https://registry.npmjs.org/\nnode-linker=isolated\nenable-pre-post-scripts=false\nignore-scripts=true\nignore-pnpmfile=true\nmanage-package-manager-versions=false\n')]]);
 let created=false;
 try{fs.mkdirSync(project,{mode:0o700});created=true;}catch(error){if(error.code!=='EEXIST')throw error;}
 directory(project);
 const allowed=new Set([...files.keys(),'node_modules']);
 if(fs.readdirSync(project).some(name=>!allowed.has(name)))fail();
 // An existing namespace without its exact prior intent is unknown, including
 // a crash before that intent was written. Preserve it instead of adopting it.
 if(!created&&!bytes(path.join(project,'.inputs.json'),1024**2,true).equals(owner))fail();
 for(const [name,value]of files){
  const file=path.join(project,name);
  try{
   const fd=fs.openSync(file,'wx',0o600);
   try{fs.writeFileSync(fd,value);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }catch(error){if(error.code!=='EEXIST')throw error;}
  if(!bytes(file,1024**2,true).equals(value))fail();
 }
 const verify=()=>{
  directory(tools);directory(project);
  if(fs.readdirSync(project).some(name=>!allowed.has(name))||git(source,['rev-parse','HEAD']).toString().trim()!==revision||
   !frozen(source,revision,'package.json').equals(sourcePackage)||!frozen(source,revision,'pnpm-lock.yaml').equals(sourceLock)||
   git(root,['rev-parse','HEAD']).toString().trim()!==bootstrapRevision||
   !frozen(root,bootstrapRevision,'packages/desktop-app/scripts/host-yaml-package.json').equals(packageBytes)||
   !frozen(root,bootstrapRevision,'packages/desktop-app/scripts/host-yaml-pnpm-lock.yaml').equals(lockBytes))fail();
  for(const [name,value]of files)if(!bytes(path.join(project,name),1024**2,true).equals(value))fail();
  try{
   const modules=path.join(project,'node_modules'),s=fs.lstatSync(modules);
   if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o022)||fs.realpathSync(modules)!==modules)fail();
  }catch(error){if(error.code!=='ENOENT')throw error;}
 };
 verify();
 await queued(project,[packageManager.executable,...packageManager.args,'install','--ignore-workspace','--frozen-lockfile','--ignore-scripts','--ignore-pnpmfile','--prod=true','--node-linker=isolated',
  '--package-import-method=clone','--store-dir',store,'--reporter','append-only'],parserEnvironment(environment));
 verify();
 const own=createRequire(path.join(project,'package.json')),packageFile=fs.realpathSync(own.resolve('yaml/package.json')),entry=fs.realpathSync(own.resolve('yaml'));
 if(!packageFile.startsWith(project+path.sep)||!entry.startsWith(project+path.sep)||JSON.parse(bytes(packageFile,65536)).version!==version||JSON.parse(bytes(packageFile,65536)).name!=='yaml')fail();
 bytes(entry,1024**2);
 const yaml=own('yaml'),documents=yaml.parseAllDocuments(sourceLock.toString('utf8'),{uniqueKeys:true});
 if(!documents.length||documents.length>2||documents.some(doc=>doc.errors.length))fail();
 const lock=documents.at(-1).toJS({maxAliasCount:0}),pin=lock?.importers?.['.']?.devDependencies?.yaml;
 if(lock?.lockfileVersion!=='9.0'||pin?.specifier!==version||pin?.version!==version||lock?.packages?.['yaml@'+version]?.resolution?.integrity!==integrity||
  !lock.snapshots?.['yaml@'+version]||Object.keys(lock.snapshots['yaml@'+version]).length!==0)fail();
 verify();
 return project;
}
module.exports={provision};
