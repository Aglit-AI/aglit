'use strict';
// Signed artifacts are reused only under equivalent frozen host inputs. No
// source manifest, signed entry, installer or notary ticket is rewritten.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {execFile, spawn, spawnSync} = require('node:child_process');
const executeFile=require('node:util').promisify(execFile);
const {createRequire} = require('node:module');
const schema = require('./pipeline-host-cache.schema.json');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function closed(value, keys) {
 if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== [...keys].sort().join(',')) throw Error('Closed signed host cache record required');
}
function directory(root) {
 for(let p=root;;p=path.dirname(p)) {
  if(fs.existsSync(p)) {const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Canonical signed host cache path required');}
  if(p===path.dirname(p))break;
 }
 fs.mkdirSync(root,{recursive:true,mode:0o700});const s=fs.lstatSync(root);
 if(process.getuid&&(s.uid!==process.getuid()||(s.mode&0o077)))throw Error('Private signed host cache required');
}
function bytes(file, maximum=1048576) {
 const before=fs.lstatSync(file),stamp=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.nlink,s.mtimeMs,s.ctimeMs].join(':');
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>maximum||fs.realpathSync(file)!==file||(process.getuid&&(before.uid!==process.getuid()||(before.mode&0o077))))throw Error('Protected host cache metadata required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const value=fs.readFileSync(fd);if(stamp(before)!==stamp(fs.fstatSync(fd))||stamp(before)!==stamp(fs.lstatSync(file)))throw Error('Host cache record changed');return value;}finally{fs.closeSync(fd);}
}
async function frozenBatch(source, commit, names) {
 if(names.some(name=>/[\r\n]/.test(name)))throw Error('Canonical frozen host paths required');
 const output=await new Promise((resolve,reject)=>{
  const child=spawn('git',['-C',source,'cat-file','--batch'],{stdio:['pipe','pipe','ignore']});
  const chunks=[];let size=0,failure,killTimer;
  // A failed read must retain its caller's lane until the actual native reader
  // closes. Sending a signal alone is not process-close evidence.
  const fail=error=>{
   if(failure)return;failure=error;
   try{child.kill('SIGTERM');}catch{/* The close event remains authoritative. */}
   if(child.pid)killTimer=setTimeout(()=>{try{child.kill('SIGKILL');}catch{}},5000);
  };
  const timer=setTimeout(()=>fail(Error('Frozen host batch timed out')),120000);
  child.on('error',()=>fail(Error('Frozen host batch unavailable')));
  child.stdin.on('error',()=>fail(Error('Frozen host batch input failed')));
  child.stdout.on('data',chunk=>{if(failure)return;size+=chunk.length;if(size>128*1024**2)fail(Error('Frozen host closure exceeds byte bound'));else chunks.push(chunk);});
  child.on('close',code=>{
   clearTimeout(timer);clearTimeout(killTimer);
   if(failure||code!==0)reject(failure||Error('Frozen host batch failed'));else resolve(Buffer.concat(chunks));
  });
  child.stdin.end(names.map(name=>commit+':'+name+'\n').join(''));
 });
 const files=new Map();let offset=0;
 for(const name of names){
  const end=output.indexOf(10,offset),header=end<0?null:/^[a-f0-9]{40} blob ([0-9]+)$/.exec(output.subarray(offset,end).toString('ascii'));
  const size=header?Number(header[1]):-1;
  if(!Number.isSafeInteger(size)||size<0||size>32*1024**2||end+1+size>=output.length||output[end+1+size]!==10)throw Error('Exact frozen host blob required');
  files.set(name,output.subarray(end+1,end+1+size));offset=end+size+2;
 }
 if(offset!==output.length)throw Error('Unexpected frozen host batch output');
 return files;
}
function dependencyIdentity(lock, yaml, packagePath='packages/host-app') {
 const documents=yaml.parseAllDocuments(lock,{uniqueKeys:true});
 if(!documents.length||documents.length>2||documents.some(document=>document.errors.length))throw Error('Known frozen host lock documents required');
 const value=documents.at(-1).toJS({maxAliasCount:0}),environment=documents.length===2?documents[0].toJS({maxAliasCount:0}):null;
 if(environment&&(environment.lockfileVersion!=='9.0'||!environment.importers||!environment.packages||!environment.snapshots))throw Error('Known frozen package-manager environment required');
 if(value?.lockfileVersion!=='9.0'||!value.importers||!value.packages||!value.snapshots)throw Error('Known frozen host dependency lock required');
 const selected={...(environment?{environment}:{}),lockfileVersion:value.lockfileVersion,settings:value.settings??{},overrides:value.overrides??{},patchedDependencies:{},importers:{},packages:{},snapshots:{}};
 const pending=[packagePath,'packages/host-setup-shared'],queue=[];
 const admittedWorkspaces={'@aglit-ai/host-setup-shared':'packages/host-setup-shared','@aglit-ai/cli':'packages/cli'};
 const add=(name,version)=>{
  if(typeof version!=='string'||version.startsWith('link:')||version.startsWith('file:')||version.startsWith('workspace:'))throw Error('Unresolved host dependency denied');
  if(version.startsWith('npm:')){const split=version.lastIndexOf('@');name=version.slice(4,split);version=version.slice(split+1);}
  queue.push(name+'@'+version);
 };
 for(const name of pending){
  const importer=value.importers[name];if(!importer)throw Error('Host importer missing');selected.importers[name]=importer;
  for(const section of ['dependencies','devDependencies','optionalDependencies'])for(const [key,row]of Object.entries(importer[section]??{})){
   if(typeof row.version==='string'&&row.version.startsWith('link:')){
    const directory=admittedWorkspaces[key];
    if(!directory||row.specifier!=='workspace:*'||row.version!=='link:'+path.posix.relative(name,directory))throw Error('Unresolved host workspace link denied');
    if(!pending.includes(directory))pending.push(directory);
   }else add(key,row.version);
  }
 }
 while(queue.length){const key=queue.shift();if(Object.hasOwn(selected.snapshots,key))continue;if(Object.keys(selected.snapshots).length>=3000)throw Error('Host dependency closure exceeds bound');
  const snapshot=value.snapshots[key],base=key.split('(')[0],pkg=value.packages[base];if(!snapshot||!pkg)throw Error('Complete host dependency closure required');selected.snapshots[key]=snapshot;selected.packages[base]=pkg;for(const [name,pin]of Object.entries(value.patchedDependencies??{}))if(base===name||base.startsWith(name+'('))selected.patchedDependencies[name]=pin;
  for(const section of ['dependencies','optionalDependencies'])for(const [name,version]of Object.entries(snapshot[section]??{}))add(name,version);
 }
 const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
 return digest(JSON.stringify(stable(selected)));
}
async function identity({source,producer,recipeSha256,dependencyRoot}) {
 if(recipeSha256!==undefined&&(typeof recipeSha256!=='string'||!/^[a-f0-9]{64}$/.test(recipeSha256)))throw Error('Stable frozen host recipe policy digest required');
 const commit=producer.sourceCommit;
 const {desktopPath,frozenToolchainPath}=require('./store-controller-toolchain.cjs');
 const packagePath=frozenToolchainPath(source,commit),desktop=packagePath===desktopPath;
 // Public Worker OpenAPI declarations are erased and are not host compiler or
 // managed viewer-policy inputs. Keep the three actual runtime/viewer schemas,
 // remaining types source and native/package/signing inputs in this identity.
 const roots=['packages/desktop-app/scripts/utils/build-info-fingerprint.js','packages/pipeline-app/scripts/package-cd-build-current.cjs','packages/pipeline-app/scripts/package-cd-capacity-status.cjs','packages/pipeline-app/scripts/package-cd-dispatcher.cjs','packages/pipeline-app/scripts/package-cd-storage.cjs','packages/pipeline-app/src/package-cd-report.cjs','packages/host-app','packages/host-setup-shared','packages/types/schema','packages/types/src','scripts/deploy','scripts/vm/mac/customer-factory-qualification',...(producer.setupSource?['scripts/vm/mac/customer-vendor-bootstrap.schema.json','scripts/vm/mac/customer-vendor-bootstrap-native.swift','scripts/vm/mac/customer-vendor-bootstrap.swift']:[]),'scripts/sync/sync-runtime-api.js','scripts/sync/boolean-schema-type.js','scripts/sync/write-file-if-changed.js','scripts/dev/low-resource-run.js','scripts/dev/cpu-work-capacity.js','scripts/dev/task-worktree-profile.json','assets/icons/icon.icns','assets/icons/icon.ico','package.json','pnpm-workspace.yaml','.npmrc','patches'];
 if(desktop)roots.push(
  'packages/desktop-app/store-controller',
  'packages/desktop-app/controller-support',
  'packages/desktop-app/electron',
  'packages/desktop-app/native',
  'packages/desktop-app/schema',
  'packages/desktop-app/electron-builder.customer.config.cjs',
  'packages/desktop-app/electron-builder.windows-controller.config.cjs',
  'packages/desktop-app/scripts/build-store-controller.cjs',
  'packages/desktop-app/scripts/compile-store-controller.cjs',
  'packages/desktop-app/scripts/generate-managed-viewer-policy.mjs',
  'packages/desktop-app/scripts/windows-native-build-require.cjs',
  'packages/desktop-app/scripts/windows-host-execution.cjs',
  'packages/desktop-app/scripts/build-windows-profile-acl.cjs',
  'packages/desktop-app/scripts/build-windows-openvmm-assets.cjs',
  'packages/desktop-app/scripts/windows-openvmm-pins.cjs',
  'packages/desktop-app/scripts/run-windows-native-compiler.cjs',
  'packages/desktop-app/scripts/run-windows-native-compiler.ps1',
  'packages/desktop-app/scripts/utils/customer-oauth-proxy-resources.cjs',
  'packages/desktop-app/windows-store-identity.json',
  'packages/desktop-app/resources/entitlements.customer-controller.plist',
  'packages/desktop-app/resources/PrivacyInfo.mac-store.xcprivacy',
  'packages/desktop-app/resources/customer-windows-unattended.xml',
  'packages/desktop-app/resources/customer-windows-postinstall.cmd',
  'packages/desktop-app/resources/installer.nsh',
 );
 const names=(await executeFile('git',['-C',source,'ls-tree','-r','--name-only',commit,'--',...roots],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:30000,maxBuffer:2*1024**2})).stdout.trim().split('\n').filter(Boolean).filter(name=>!name.startsWith('scripts/deploy/')||desktop&&['store-controller-toolchain.cjs','prepare-mini-computer-cli.cjs','pipeline-host-dependencies.cjs','controller-output-layout.cjs'].includes(path.basename(name))||/^(?:customer-|managed-controller|managed-host|package-customer|package-output-|package-(?:build-receipt|receipt-files)\.cjs$|pipeline-(?:build-workspace|build-lane|output-volume)\.(?:cjs|py)$|pipeline-runner-endpoint\.cjs$|write-customer|pipeline-host-(?:producer|cache)|with-heavy-deploy-lease|heavy-deploy-lease)/.test(path.basename(name))).filter(name=>!name.startsWith('patches/')||/app-builder-lib/.test(name)).filter(name=>!/^packages\/types\/(?:schema\/public-api\.openapi\.yaml|src\/generated\/public-api-types\.ts)$/.test(name)).sort();
 if(!names.length||names.length>4096)throw Error('Bounded frozen host source closure required');
 const frozen=await frozenBatch(source,commit,[...names,'pnpm-lock.yaml']);
 const files=[];for(const name of names){files.push([name,digest(frozen.get(name))]);if(files.length%32===0)await new Promise(resolve=>setImmediate(resolve));}
 const lock=frozen.get('pnpm-lock.yaml').toString('utf8');
 // Use the same provisioned, pinned build parser as the host dependency planner.
 // UI packages removed from the thin host never supply build-tool dependencies.
 if(!path.isAbsolute(dependencyRoot??'')||fs.realpathSync(dependencyRoot)!==dependencyRoot)throw Error('Canonical provisioned runner dependency root required');
 const own=createRequire(path.join(dependencyRoot,'package.json')),parser=fs.realpathSync(own.resolve('yaml/package.json'));
 const pin=JSON.parse(frozen.get('package.json').toString('utf8')).devDependencies?.yaml;
 if(!parser.startsWith(dependencyRoot+path.sep)||!/^\d+\.\d+\.\d+$/.test(pin??'')||JSON.parse(fs.readFileSync(parser,'utf8')).version!==pin)throw Error('Exact frozen YAML parser must be provisioned in the runner runtime');
 const yaml=own('yaml');
 const toolchain={compilerInputCustody:'private-single-link-copy-v1',node:process.version,nodeSha256:digest(await fs.promises.readFile(process.execPath)),platform:process.platform,arch:process.arch,osRelease:require('node:os').release()};
 if(process.platform==='darwin')toolchain.osBuild=(await executeFile('/usr/bin/sw_vers',['-buildVersion'],{encoding:'utf8',timeout:10000,maxBuffer:4096})).stdout.trim();
 if(process.platform==='darwin')toolchain.xcode=(await executeFile('/usr/bin/xcodebuild',['-version'],{encoding:'utf8',timeout:15000,maxBuffer:65536})).stdout.trim();
 const sourceIdentity=producer.setupSource?{files,...(recipeSha256?{recipeSha256}:{}),setupSource:producer.setupSource}:recipeSha256===undefined?files:{files,recipeSha256};
 const value={sourceSha256:digest(JSON.stringify(sourceIdentity)),dependencySha256:dependencyIdentity(lock,yaml,packagePath),toolchainSha256:digest(JSON.stringify(toolchain)),platform:producer.platform,arch:process.arch,buildFlavor:producer.buildFlavor??'customer-full',inputs:Object.entries(producer.inputs).map(([key,input])=>[key,input.sha256]).sort((a,b)=>a[0].localeCompare(b[0])),publisher:producer.platform==='mac'?producer.publisherIdentity:producer.windowsPublisher?JSON.stringify(producer.windowsPublisher):'unsigned'};
 return {value,sha256:digest(JSON.stringify(value))};
}
function parse(value) {
 closed(value,schema.required);closed(value.identity,schema.properties.identity.required);
 if(value.kind!==schema.properties.kind.const||!/^[a-f0-9]{64}$/.test(value.hostInputSha256)||!/^[a-f0-9]{40}$/.test(value.artifactSourceCommit)||!ID.test(value.producerJobId)||!Number.isSafeInteger(value.createdAt)||value.createdAt<1||!['mac','win'].includes(value.platform)||!['customer-full','managed-existing-vm'].includes(value.buildFlavor)||value.identity.platform!==value.platform||value.identity.buildFlavor!==value.buildFlavor||digest(JSON.stringify(value.identity))!==value.hostInputSha256)throw Error('Signed host cache provenance mismatch');
 for(const key of ['sourceSha256','dependencySha256','toolchainSha256'])if(!/^[a-f0-9]{64}$/.test(value.identity[key]))throw Error('Pinned host identity required');
 if(!['arm64','x64'].includes(value.identity.arch)||typeof value.identity.publisher!=='string'||value.identity.publisher.length<1||value.identity.publisher.length>2048||!Array.isArray(value.identity.inputs)||value.identity.inputs.length>6||value.identity.inputs.some(row=>!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!/^[a-f0-9]{64}$/.test(row[1])))throw Error('Closed host input identity required');
 if(!Array.isArray(value.compilerDependencies)||!value.compilerDependencies.length||value.compilerDependencies.length>2000)throw Error('Actual compiled dependency closure required');
 const seen=new Set();for(const row of value.compilerDependencies){closed(row,['path','sha256']);if(typeof row.path!=='string'||row.path.length>512||row.path.startsWith('/')||row.path.split('/').some(p=>!p||p==='.'||p==='..')||!row.path.includes('node_modules/')||seen.has(row.path)||! /^[a-f0-9]{64}$/.test(row.sha256))throw Error('Exact compiler dependency bytes required');seen.add(row.path);}
 const binding={kind:'aglit-pipeline-host-controller-update-v1',releaseId:value.producerJobId,sourceCommit:value.artifactSourceCommit,deviceIds:['0000000000000000'],...(value.buildFlavor==='managed-existing-vm'?{buildFlavor:value.buildFlavor}:{}),installers:{[value.platform]:value.installer}};
 require('./pipeline-host-controller-update.cjs').parseHostControllerUpdate(binding);
 if(value.installer.artifactSourceCommit!==value.artifactSourceCommit||value.installer.hostInputSha256!==value.hostInputSha256)throw Error('Cache installer identity mismatch');
 return value;
}
function nativeAdmission(artifact,producer) {
 if(artifact.manifest.signed!==true)throw Error('Only signed host artifacts may be cached');
 if(producer.platform==='win')return require('./customer-windows-signature.cjs').admitWindowsSignature(artifact.installer,producer.windowsPublisher,false);
 const team=/\(([A-Z0-9]{10})\)$/.exec(producer.publisherIdentity)?.[1];if(!team||artifact.manifest.notarized!==true)throw Error('Notarized host publisher required');
 const command=(file,args)=>{const started=Date.now(),r=spawnSync(file,args,{encoding:'utf8',timeout:120000,maxBuffer:262144});if(r.error||r.status!==0){const stage=file==='/usr/bin/codesign'?(args.includes('--display')?'publisher-metadata':'publisher-signature'):file==='/usr/bin/xcrun'?'stapled-ticket':'gatekeeper';throw Error('Cached host native admission failed '+JSON.stringify({stage,status:r.status,signal:r.signal,code:['ENOENT','EACCES','ETIMEDOUT','ENOBUFS'].includes(r.error?.code)?r.error.code:r.error?'subprocess-error':null,elapsedMs:Date.now()-started}));}return r;};
 command('/usr/bin/codesign',['--verify','--strict','-R','=anchor apple generic and certificate leaf[subject.OU] = "'+team+'"',artifact.installer]);
 const signature=command('/usr/bin/codesign',['--display','--verbose=4',artifact.installer]);
 if(!signature.stderr.split('\n').includes('Authority='+producer.publisherIdentity))throw Error('Cached host publisher differs');
 command('/usr/bin/xcrun',['stapler','validate',artifact.installer]);
 const assessed=command('/usr/sbin/spctl',['--assess','--type','open','--context','context:primary-signature','--verbose=2',artifact.installer]);
 if(!assessed.stderr.includes('source=Notarized Developer ID'))throw Error('Cached host Gatekeeper notary ticket required');
 artifact.assertUnchanged();
}
function root(workspace){const value=path.join(workspace.cache,'host-signed-v1');directory(value);return value;}
async function load({workspace,identity:expected,producer,job,source}) {
 const cache=root(workspace),entry=path.join(cache,expected.sha256),file=path.join(entry,'receipt.json');
 if(!fs.existsSync(file)){if(fs.existsSync(entry))throw Error('Incomplete signed host cache entry retained; inspect original production');return null;}directory(entry);const receipt=parse(JSON.parse(bytes(file)));
 if(receipt.hostInputSha256!==expected.sha256||JSON.stringify(receipt.identity)!==JSON.stringify(expected.value))throw Error('Cached host inputs differ from current frozen source');
 for(const row of receipt.compilerDependencies){const file=path.join(source,row.path);if(!fs.realpathSync(file).startsWith(source+path.sep)||digest(require('./customer-controller-package.cjs').read(file))!==row.sha256)throw Error('Current compiled dependency bytes differ from cached artifact');}
 const canonical=path.join(entry,receipt.platform),item=receipt.installer;
 if(path.dirname(item.installerPath)!==canonical||path.dirname(item.manifestPath)!==canonical)throw Error('Cached artifact escaped immutable entry');
 const binding={kind:'aglit-pipeline-host-controller-update-v1',releaseId:job.id,sourceCommit:job.sha,deviceIds:producer.deviceIds,...(producer.buildFlavor?{buildFlavor:producer.buildFlavor}:{}),installers:{[producer.platform]:item}};
 const admitted=await require('./pipeline-host-controller-update.cjs').admitHostControllerInstaller(binding,producer.platform,false);nativeAdmission(admitted,producer);
 return {binding,receipt,admitted};
}
async function store({workspace,identity:expected,producer,job,binding,source,controller}) {
 const host=require('./pipeline-host-controller-update.cjs');const admitted=await host.admitHostControllerInstaller(binding,producer.platform,false);nativeAdmission(admitted,producer);
 const cache=root(workspace),entry=path.join(cache,expected.sha256);if(fs.existsSync(entry))return load({workspace,identity:expected,producer,job,source});
 const inventory=fs.readdirSync(cache,{withFileTypes:true});if(inventory.length>=256)throw Error('Signed host cache inventory bound reached; preserve existing entries');
 let total=0;for(const dir of inventory){if(!dir.isDirectory()||!/^[a-f0-9]{64}$/.test(dir.name))throw Error('Unknown host cache entry; preserve');const value=parse(JSON.parse(bytes(path.join(cache,dir.name,'receipt.json'))));total+=JSON.parse(bytes(value.installer.manifestPath,16384)).size;}
 if(total+admitted.manifest.size>64*1024**3)throw Error('Signed host cache byte budget reached; preserve active releases');
 const available=fs.statfsSync(cache);if(available.bavail*available.bsize<admitted.manifest.size+2*1024**3)throw Error('Disk headroom required before immutable host cache copy');
 directory(entry);const target=path.join(entry,producer.platform);directory(target);
 const installerPath=path.join(target,admitted.manifest.fileName),manifestPath=path.join(target,path.basename(admitted.manifestPath));
 admitted.assertUnchanged();await fs.promises.copyFile(admitted.installer,installerPath,fs.constants.COPYFILE_EXCL);fs.chmodSync(installerPath,0o600);admitted.assertUnchanged();fs.writeFileSync(manifestPath,admitted.manifestBytes,{flag:'wx',mode:0o600});
 const compilerManifest=require('./customer-controller-package.cjs').parse(JSON.parse(require('./customer-controller-package.cjs').read(path.join(controller,'customer-controller-build.json'),1048576)));
 if(compilerManifest.sourceCommit!==job.sha)throw Error('Exact compiler source required for cache provenance');
 const compilerDependencies=compilerManifest.sourceInputs.filter(row=>row.path.includes('node_modules/'));
 const installer={...binding.installers[producer.platform],installerPath,manifestPath,artifactSourceCommit:admitted.manifest.sourceCommit,hostInputSha256:expected.sha256};
 const receipt=parse({kind:'aglit-signed-host-cache-v1',hostInputSha256:expected.sha256,artifactSourceCommit:admitted.manifest.sourceCommit,producerJobId:job.id,createdAt:Date.now(),platform:producer.platform,buildFlavor:producer.buildFlavor??'customer-full',installer,identity:expected.value,compilerDependencies});
 const verification={...binding,installers:{[producer.platform]:installer}};nativeAdmission(await host.admitHostControllerInstaller(verification,producer.platform,false),producer);
 fs.writeFileSync(path.join(entry,'receipt.json'),JSON.stringify(receipt),{flag:'wx',mode:0o600});return {binding:verification,receipt};
}
module.exports={identity,dependencyIdentity,load,store,parse,nativeAdmission};
