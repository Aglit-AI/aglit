'use strict';
// Derive a host-only install project; never ask pnpm's filtered installer to
// materialize the desktop workspace root. Original Git inputs remain unchanged.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {createRequire}=require('node:module');
const {legacyPath,desktopPath}=require('./store-controller-toolchain.cjs');
const shortWindows=process.platform==='win32'&&process.arch==='x64'&&process.versions.node.split('.')[0]==='24';
const PREVIOUS_PROTOCOL=shortWindows?'aglit-host-dependencies-v5-win-short32-copy':'aglit-host-dependencies-v3-copy';
const PROTOCOL=shortWindows?'aglit-host-dependencies-v6-win-source-workspaces-copy':'aglit-host-dependencies-v4-source-workspaces-copy';
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const sections=['dependencies','devDependencies','optionalDependencies','peerDependencies'];
function sourceWorkspaces(host,frozen){
 const allowedWorkspaces=new Map([['@aglit-ai/host-setup-shared','packages/host-setup-shared'],['@aglit-ai/cli','packages/cli']]);
 const workspaces=[];
 // These two packages are source inputs to the Host compiler/bootstrap. Their
 // registry dependencies belong to this isolated install, while their authored
 // manifests and resolved workspace links remain frozen in its input receipt.
 for(const section of sections){
  if(!host[section])continue;host[section]={...host[section]};
  for(const [name,pin]of Object.entries(host[section])){
   if(typeof pin!=='string'||! /^(?:workspace:|link:|file:)/.test(pin))continue;
   const directory=allowedWorkspaces.get(name);
   if(section!=='devDependencies'||pin!=='workspace:*'||!directory)throw Error('Unapproved Host source workspace dependency');
   const manifest=JSON.parse(frozen(directory+'/package.json',1024**2));
   if(manifest.name!==name)throw Error('Exact Host source workspace identity required');
   for(const lifecycle of ['preinstall','install','postinstall','prepare','prepublish','pnpm:devPreinstall'])if(manifest.scripts?.[lifecycle])throw Error('Source workspace lifecycle requires explicit projection support');
   for(const key of sections)for(const value of Object.values(manifest[key]??{}))if(typeof value!=='string'||/^(?:workspace:|link:|file:)/.test(value))throw Error('Source workspace requires independently locked registry dependencies');
   workspaces.push({name,directory,section,pin,manifest});delete host[section][name];
  }
 }
 return workspaces;
}
function projectSourceWorkspaces(host,hostImporter,sharedRows,lock,workspaces,packagePath){
 const importer={...hostImporter,dependencies:{...hostImporter.dependencies,...sharedRows}};
 for(const section of ['devDependencies','optionalDependencies'])if(importer[section])importer[section]={...importer[section]};
 for(const workspace of workspaces){
  const linked=hostImporter[workspace.section]?.[workspace.name],expected='link:'+path.posix.relative(packagePath,workspace.directory);
  if(!linked||Object.keys(linked).sort().join(',')!=='specifier,version'||linked.specifier!==workspace.pin||linked.version!==expected)throw Error('Exact frozen Host workspace link required');
  const original=lock.importers[workspace.directory];if(!original)throw Error('Frozen source workspace importer unavailable');
  for(const section of ['dependencies','devDependencies','optionalDependencies'])for(const [name,row]of Object.entries(original[section]??{})){
   const pin=workspace.manifest[section]?.[name]??(section==='dependencies'?workspace.manifest.peerDependencies?.[name]:undefined);
   if(pin===undefined||row.specifier!==pin||typeof row.version!=='string'||/^(?:workspace:|link:|file:)/.test(row.version))throw Error('Closed frozen source workspace importer required');
  }
  delete importer[workspace.section][workspace.name];
  for(const section of ['dependencies','devDependencies','optionalDependencies'])for(const [name,pin]of Object.entries(workspace.manifest[section]??{})){
   const row=original[section]?.[name];
   if(!row||row.specifier!==pin||typeof row.version!=='string'||/^(?:workspace:|link:|file:)/.test(row.version))throw Error('Exact frozen source workspace registry row required');
   const existing=sections.filter(key=>host[key]?.[name]!==undefined);
   if(existing.length){
    // Each original range is validated against its own frozen importer. The
    // projected install can share the dependency if its full resolution agrees.
    if(existing.some(key=>importer[key]?.[name]?.specifier!==host[key][name]||importer[key][name].version!==row.version))throw Error('Conflicting Host source workspace dependency');
   }else{
    const target=section==='optionalDependencies'?'optionalDependencies':'devDependencies';
    (host[target]??={})[name]=pin;(importer[target]??={})[name]=row;
   }
  }
  for(const [name,pin]of Object.entries(workspace.manifest.peerDependencies??{})){
   const providers=sections.filter(section=>host[section]?.[name]===pin&&importer[section]?.[name]);
   if(providers.length!==1)throw Error('Explicit compatible Host workspace peer required');
   const row=original.dependencies?.[name]??original.devDependencies?.[name];
   if(row&&(row.specifier!==pin||JSON.stringify(row)!==JSON.stringify(importer[providers[0]][name])))throw Error('Frozen Host workspace peer resolution differs');
  }
  workspace.importer=original;
 }
 return importer;
}
function assertRegistryWorkspaces(host,source,frozen){
 const names=new Set(Object.keys(host.dependencies??{}).concat(Object.keys(host.devDependencies??{}),Object.keys(host.optionalDependencies??{}),Object.keys(host.peerDependencies??{})));
 const manifests=fs.readdirSync(path.join(source,'packages'),{withFileTypes:true}).filter(e=>e.isDirectory()).map(e=>'packages/'+e.name+'/package.json');
 manifests.push('packages/sdk/typescript/package.json');
 for(const name of manifests){if(name==='packages/host-app/package.json'||!fs.existsSync(path.join(source,name)))continue;const pkg=JSON.parse(frozen(name,1024**2));if(names.has(pkg.name))throw Error('Host dependency on a local workspace requires explicit projection support');}
}
function planHostDependencies(source,revision,dependencyRoot,lane,{desktopStore=false}={}){
 const packagePath=desktopStore?desktopPath:legacyPath;
 if(!/^[a-f0-9]{40}$/.test(revision)||!path.isAbsolute(source)||fs.realpathSync(source)!==source)throw Error('Canonical frozen host source required');
 const files=new Map();
 const frozen=(name,maximum=32*1024**2)=>{
  const file=path.join(source,name),s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1||s.size>maximum||fs.realpathSync(file)!==file)throw Error('Canonical frozen dependency input required');
  const bytes=fs.readFileSync(file),expected=execFileSync('git',['-C',source,'show',revision+':'+name],{stdio:['ignore','pipe','ignore'],maxBuffer:maximum,timeout:30000});
  if(!bytes.equals(expected))throw Error('Host dependency input differs from frozen Git');return bytes;
 };
 const root=JSON.parse(frozen('package.json',1024**2)),originalHost=JSON.parse(frozen(packagePath+'/package.json',1024**2)),shared=JSON.parse(frozen('packages/host-setup-shared/package.json',1024**2));
 if(shared.name!=='@aglit-ai/host-setup-shared')throw Error('Exact shared Host setup package required');
 const sharedDependencies=shared.dependencies??{};
 for(const [name,pin]of Object.entries(sharedDependencies)){if(typeof pin!=='string'||/^(?:workspace:|link:|file:)/.test(pin)||originalHost.dependencies?.[name]!==undefined&&originalHost.dependencies[name]!==pin)throw Error('Compatible locked shared Host dependencies required');}
 const host={...originalHost,dependencies:{...originalHost.dependencies,...sharedDependencies}};
 const workspaces=sourceWorkspaces(host,frozen);
 if(!path.isAbsolute(dependencyRoot??'')||fs.realpathSync(dependencyRoot)!==dependencyRoot)throw Error('Canonical provisioned runner dependency root required');
 const own=createRequire(path.join(dependencyRoot,'package.json')),parser=own.resolve('yaml/package.json'),realParser=fs.realpathSync(parser);
 if(!realParser.startsWith(dependencyRoot+path.sep)||JSON.parse(fs.readFileSync(realParser)).version!==root.devDependencies?.yaml||!/^\d+\.\d+\.\d+$/.test(root.devDependencies?.yaml??''))throw Error('Exact frozen YAML parser must be provisioned in the runner runtime');
 const yaml=own('yaml');
 const docs=bytes=>{const values=yaml.parseAllDocuments(bytes.toString('utf8'),{uniqueKeys:true});if(!values.length||values.some(d=>d.errors.length))throw Error('Valid unique-key host dependency YAML required');return values.map(d=>d.toJS({maxAliasCount:0}));};
 if(host.name!==(desktopStore?'@aglit-ai/desktop-store-controller':'@aglit-ai/host-app')||!root.packageManager||!/^pnpm@\d+\.\d+\.\d+(?:\+sha(?:224|256|384|512)\.[a-f0-9]+)?$/.test(root.packageManager))throw Error('Exact host package and package-manager pin required');
 for(const section of sections)for(const pin of Object.values(host[section]??{}))
  if(typeof pin!=='string'||/^(?:workspace:|link:|file:)/.test(pin))throw Error('Host-only installer requires independently locked registry dependencies');
 for(const name of ['preinstall','install','postinstall','prepare','prepublish','pnpm:devPreinstall'])if(host.scripts?.[name]||root.scripts?.[name])throw Error('Host lifecycle script requires explicit projection support');
 for(const name of ['.pnpmfile.cjs','.pnpmfile.js','pnpmfile.cjs'])if(fs.existsSync(path.join(source,name)))throw Error('Host-only dependency projection requires explicit pnpmfile support');
 const policies=docs(frozen('pnpm-workspace.yaml',1024**2));
 if(policies.length!==1||!policies[0]||typeof policies[0]!=='object'||Array.isArray(policies[0]))throw Error('One frozen workspace policy required');
 const policy=policies[0];
 if(policy.pnpmfile||policy.globalPnpmfile||policy.configDependencies)throw Error('Host dependency policy hook requires explicit projection support');
 const locks=docs(frozen('pnpm-lock.yaml'));
 if(locks.length<1||locks.length>2||locks.some(l=>!l||l.lockfileVersion!=='9.0'||!l.importers||!l.packages||!l.snapshots))throw Error('Known frozen lockfile documents required');
 const lock=locks.at(-1),hostImporter=lock.importers[packagePath],sharedImporter=lock.importers['packages/host-setup-shared'];
 if(!hostImporter||!sharedImporter)throw Error('Frozen host and shared setup importers required');
 const sharedRows={};for(const [name,pin]of Object.entries(sharedDependencies)){const row=sharedImporter.dependencies?.[name];if(!row||row.specifier!==pin||hostImporter.dependencies?.[name]&&JSON.stringify(hostImporter.dependencies[name])!==JSON.stringify(row))throw Error('Exact shared setup lock row required');sharedRows[name]=row;}
 const importer=projectSourceWorkspaces(host,hostImporter,sharedRows,lock,workspaces,packagePath);
 if(workspaces.length)files.set('source-workspaces.json',Buffer.from(JSON.stringify({kind:'aglit-host-source-workspaces-v1',packages:workspaces})+'\n'));
 assertRegistryWorkspaces(host,source,frozen);
 for(const section of ['dependencies','devDependencies','optionalDependencies'])for(const row of Object.values(importer[section]??{}))
  if(typeof row?.version!=='string'||/^(?:workspace:|link:|file:)/.test(row.version))throw Error('Resolved registry host importer required');
 // Follow the frozen graph, including optional platform packages and resolved
 // peer contexts. Never resolve a new version or substitute an unlocked node.
 const snapshots={},packages={},queue=[];
 const add=(name,version)=>{
  if(typeof version!=='string'||/^(?:workspace:|link:|file:)/.test(version))throw Error('Registry-only frozen host graph required');
  const key=Object.hasOwn(lock.snapshots,name+'@'+version)?name+'@'+version:version;
  if(!Object.hasOwn(lock.snapshots,key))throw Error('Frozen host dependency snapshot is unavailable');
  if(!Object.hasOwn(snapshots,key)){snapshots[key]=lock.snapshots[key];queue.push(key);}
 };
 for(const section of ['dependencies','devDependencies','optionalDependencies'])for(const [name,row]of Object.entries(importer[section]??{}))add(name,row.version);
 for(let i=0;i<queue.length;i++){
  if(queue.length>10000)throw Error('Bounded host dependency closure required');
  const key=queue[i],base=key.split('(')[0],entry=lock.packages[base];
  if(!entry||typeof entry.resolution?.integrity!=='string')throw Error('Frozen registry host package integrity required');
  packages[base]=entry;
  for(const section of ['dependencies','optionalDependencies'])for(const [name,version]of Object.entries(snapshots[key][section]??{}))add(name,version);
 }
 const selectedPatches={},selectedPolicyPatches={};
 for(const [key,pin]of Object.entries(lock.patchedDependencies??{})){
  const expected=typeof pin==='string'?pin:pin?.hash;
  if(!/^[a-f0-9]{64}$/.test(expected??''))throw Error('Known frozen patch hash required');
  const at=key.lastIndexOf('@'),name=at>0?key.slice(0,at):key,version=at>0?key.slice(at+1):null;
  const used=queue.some(snapshot=>{
   const base=snapshot.split('(')[0],split=base.lastIndexOf('@');
   return base.slice(0,split)===name&&(!version||base.slice(split+1)===version)&&snapshot.includes('(patch_hash='+expected+')');
  });
  if(used){selectedPatches[key]=pin;selectedPolicyPatches[key]=policy.patchedDependencies?.[key];}
 }
 for(const key of queue)for(const match of key.matchAll(/\(patch_hash=([a-f0-9]{64})\)/g)){
  const base=key.split('(')[0],split=base.lastIndexOf('@');
  if(!Object.entries(selectedPatches).some(([patch,pin])=>{
   const at=patch.lastIndexOf('@'),name=at>0?patch.slice(0,at):patch,version=at>0?patch.slice(at+1):null;
   return base.slice(0,split)===name&&(!version||base.slice(split+1)===version)&&(typeof pin==='string'?pin:pin.hash)===match[1];
  }))throw Error('Reachable host patch requires explicit projection support');
 }
 // The original patch policy is validated below even for omitted packages.
 // Only unreachable patch declarations leave the derived install policy.
 const projected={...lock,importers:{'.':importer},packages,snapshots,patchedDependencies:selectedPatches};
 files.set('package.json',Buffer.from(JSON.stringify({...host,packageManager:root.packageManager})+'\n'));
 // All non-patch policy remains identical. Reachable patch declarations and
 // package/snapshot entries remain exact copies of the frozen original graph.
 files.set('pnpm-workspace.yaml',Buffer.from(yaml.stringify({...policy,packages:[],patchedDependencies:selectedPolicyPatches})));
 files.set('pnpm-lock.yaml',Buffer.from(locks.slice(0,-1).concat(projected).map(l=>'---\n'+yaml.stringify(l)).join('')));
 files.set('.npmrc',frozen('.npmrc',1024**2));
 for(const [key,pin]of Object.entries(lock.patchedDependencies??{})){
  const name=policy.patchedDependencies?.[key];
  if(typeof name!=='string'||!/^patches\/[A-Za-z0-9@._+/-]+\.patch$/.test(name)||name.split('/').some(p=>p==='..'||p==='.'||!p))throw Error('Canonical repository patch path required');
  const bytes=frozen(name),expected=typeof pin==='string'?pin:pin?.hash;
  if(!/^[a-f0-9]{64}$/.test(expected??'')||digest(bytes)!==expected||typeof pin==='object'&&pin.path!==name)throw Error('Exact frozen native patch integrity required');
  if(Object.hasOwn(selectedPatches,key))files.set(name,bytes);
 }
 if(Object.keys(policy.patchedDependencies??{}).some(key=>!Object.hasOwn(lock.patchedDependencies??{},key)))throw Error('Unresolved frozen patch policy denied');
 // Frozen Git verification above binds every input to this job's revision.
 // The reusable install belongs to those bytes, not to a particular commit.
 const identity=JSON.stringify({protocol:PROTOCOL,files:[...files].map(([name,bytes])=>[name,digest(bytes)])});
 const owner=Buffer.from(identity+'\n');
 const projects=path.join(source,shortWindows?'node_modules/h':'node_modules/.pipeline-host-projects');
 // Keep NSIS template includes below MAX_PATH; the complete owner bytes still
 // bind this shortened directory and reject any digest-prefix collision.
 const directory=path.join(projects,shortWindows?digest(owner).slice(0,32):digest(owner));
 if(shortWindows)for(const key of Object.keys(packages)){
  const match=/^(@esbuild\/win32-x64|@cloudflare\/workerd-windows-64)@(\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?)$/.exec(key);
  if(!match)continue;
  const executable=path.join(directory,'node_modules/.pnpm',key.replace('/','+'),'node_modules',match[1],match[1]==='@esbuild/win32-x64'?'esbuild.exe':'bin/workerd.exe');
  if(executable.length>=260)throw Error('Frozen Windows host executable path exceeds CreateProcess limit; preserve source and use the short native host lane');
 }
 const ownedDirectory=dir=>{
  if(!fs.existsSync(dir)){if(process.platform==='win32')require('./pipeline-windows-private.cjs').createExclusiveDirectory(dir);else fs.mkdirSync(dir,{mode:0o700});}
  const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(dir)!==dir||process.getuid&&(s.uid!==process.getuid()||(s.mode&0o077)))throw Error('Private owned host dependency directory required');
 };
 const same=(file,bytes)=>{const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size!==bytes.length||process.getuid&&(s.uid!==process.getuid()||(s.mode&0o077))||!fs.readFileSync(file).equals(bytes))throw Error('Host dependency projection changed; preserve original');};
 const sameOwner=()=>{
  const file=path.join(directory,'.inputs.json'),s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1||s.size>1024**2||process.getuid&&(s.uid!==process.getuid()||(s.mode&0o077)))throw Error('Protected host dependency inputs required');
  const bytes=fs.readFileSync(file);if(bytes.equals(owner))return;
  // Preserve an existing v2 receipt in place when its complete input list is
  // identical. Unknown records or changed projections never authorize reuse.
  const previous=JSON.parse(bytes);
  if(!previous||Object.keys(previous).sort().join(',')!=='files,protocol,source'||! /^[a-f0-9]{40}$/.test(previous.source)||JSON.stringify({protocol:previous.protocol,files:previous.files})!==identity)throw Error('Host dependency projection changed; preserve original');
 };
 const verify=()=>{
  ownedDirectory(directory);
  const allowed=new Set(['.inputs.json',...Array.from(files.keys(),name=>name.split('/')[0]),'node_modules']);
  if(fs.readdirSync(directory).some(name=>!allowed.has(name)))throw Error('Unknown host dependency project input; preserve original');
  sameOwner();for(const [name,bytes]of files)same(path.join(directory,name),bytes);
 };
 let projectionOwner;
 const prepare=()=>{
  const modules=path.join(source,'node_modules');ownedDirectory(modules);
  if(fs.readdirSync(modules).some(name=>!['.pipeline-host','.pipeline-host-projects',...(shortWindows?['h']:[])].includes(name)))throw Error('Host dependency root contains another installation; preserve original');
  // A changed frozen graph gets its own install. Retain the previous projection
  // and its pnpm store; identical bytes continue to select the same project.
  ownedDirectory(projects);
  if(fs.existsSync(directory))sameOwner();
  else if(lane)projectionOwner=require('./pipeline-host-projection-lifecycle.cjs').createProjection({sourceRoot:source,projectionRoot:directory,revision,lane,inputs:owner});
  else{ownedDirectory(directory);fs.writeFileSync(path.join(directory,'.inputs.json'),owner,{flag:'wx',mode:0o600});}
  for(const [name,bytes]of files){const file=path.join(directory,name);let parent=directory;for(const dir of name.split('/').slice(0,-1)){parent=path.join(parent,dir);ownedDirectory(parent);}if(fs.existsSync(file))same(file,bytes);else fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});}
  verify();
 };
 const verifyLink=()=>{const file=path.join(source,packagePath,'node_modules');if(!fs.lstatSync(file).isSymbolicLink()||fs.realpathSync(file)!==path.join(directory,'node_modules'))throw Error('Canonical host dependency link required');};
 const link=()=>require('./pipeline-host-projection-lifecycle.cjs').withSelection(source,directory,()=>{
  if(projectionOwner)require('./pipeline-host-projection-lifecycle.cjs').markSelected(projectionOwner);
  verify();const target=path.join(directory,'node_modules'),file=path.join(source,packagePath,'node_modules');
  if(!fs.statSync(target).isDirectory()||fs.realpathSync(target)!==target)throw Error('Canonical projected host modules required');
  try{const s=fs.lstatSync(file);if(!s.isSymbolicLink())throw Error('Original host modules preserved');
   const previous=fs.realpathSync(file);
   if(previous!==target){
    const oldDirectory=path.dirname(previous),legacy=path.join(source,'node_modules/.pipeline-host');
    if(path.basename(previous)!=='node_modules'||oldDirectory!==legacy&&!(path.dirname(oldDirectory)===projects&&/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/.test(path.basename(oldDirectory))))throw Error('Original host modules preserved');
    ownedDirectory(oldDirectory);
    const receipt=path.join(oldDirectory,'.inputs.json'),stat=fs.lstatSync(receipt);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>1024**2||process.getuid&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Protected previous host dependency inputs required');
    const bytes=fs.readFileSync(receipt),record=JSON.parse(bytes);
    if(!['aglit-host-dependencies-v2',...(shortWindows?['aglit-host-dependencies-v4-win-short-copy']:[]),PREVIOUS_PROTOCOL,PROTOCOL].includes(record.protocol)||!['files,protocol','files,protocol,source'].includes(Object.keys(record).sort().join(','))||record.source!==undefined&&!/^[a-f0-9]{40}$/.test(record.source)||!Array.isArray(record.files)||record.files.length<4||record.files.length>64||oldDirectory!==legacy&&(shortWindows&&[PREVIOUS_PROTOCOL,PROTOCOL].includes(record.protocol)?digest(bytes).slice(0,32):digest(bytes))!==path.basename(oldDirectory))throw Error('Original host dependency receipt preserved');
    for(const row of record.files){
     if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!row[0]||path.isAbsolute(row[0])||row[0].split('/').some(p=>!p||p==='.'||p==='..')||!/^[a-f0-9]{64}$/.test(row[1]))throw Error('Original host dependency receipt preserved');
     const oldFile=path.join(oldDirectory,row[0]),oldStat=fs.lstatSync(oldFile);
     if(!oldStat.isFile()||oldStat.isSymbolicLink()||oldStat.nlink!==1||oldStat.size>32*1024**2||fs.realpathSync(oldFile)!==oldFile||process.getuid&&(oldStat.uid!==process.getuid()||(oldStat.mode&0o077))||digest(fs.readFileSync(oldFile))!==row[1])throw Error('Original host dependency projection preserved');
    }
    const temporary=file+'.'+crypto.randomUUID()+'.tmp';fs.symlinkSync(target,temporary,process.platform==='win32'?'junction':'dir');
    try{
     if(!fs.lstatSync(file).isSymbolicLink()||fs.realpathSync(file)!==previous)throw Error('Original host modules changed');
     // Windows cannot replace an existing junction with rename. Its target is
     // retained and restored on a failed selection; never remove an install.
     if(process.platform==='win32')fs.unlinkSync(file);
     try{fs.renameSync(temporary,file);}catch(error){if(process.platform==='win32'&&!fs.existsSync(file))fs.symlinkSync(previous,file,'junction');throw error;}
    }finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
   }
  }
  catch(error){if(error.code!=='ENOENT')throw error;fs.symlinkSync(target,file,process.platform==='win32'?'junction':'dir');}
 });
 return {protocol:PROTOCOL,directory,modules:path.join(directory,'node_modules/.modules.yaml'),fingerprint:digest(owner),prepare,verify,verifyLink,link,owner:()=>projectionOwner};
}
module.exports={planHostDependencies};
