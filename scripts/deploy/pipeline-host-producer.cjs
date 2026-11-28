'use strict';
// Imported parsers/cache helpers remain available to retained release inspection.
if (require.main === module) {
 console.error('Legacy host producer CLI is retired. Use pnpm --filter @aglit-ai/host-app run build:managed or run build, then the corresponding deploy command.');
 process.exit(1);
}
// Pipeline uses the native host compiler/signing pipeline with an explicit artifact flavor.
// No inferred factory qualification receipt or installation/publication here.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const schema=require('./pipeline-host-producer.schema.json');
const {parseWindowsPublisher}=require('./customer-windows-signature.cjs');
const inputs={
 mac:['AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST','AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST'],
 win:['AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE'],
};
const optionalMacInputs=['AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE'];
const vendorMacInputs=inputs.mac.map(key=>key==='AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST'?'AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST':key);
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function closed(value,keys){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==keys.slice().sort().join(','))throw Error('Unknown or missing host producer inputs');}
function parse(value){
 if(!value||!inputs[value.platform])throw Error('Native host producer platform required');
 closed(value,[...schema.required,...(Object.hasOwn(value,'buildFlavor')?['buildFlavor']:[]),...(Object.hasOwn(value,'setupSource')?['setupSource']:[]),...(value.platform==='mac'?['publisherIdentity','notaryProfile']:Object.hasOwn(value,'windowsPublisher')?['windowsPublisher']:[])]);
 if(value.kind!==schema.properties.kind.const||typeof value.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(value.sourceCommit)||!Array.isArray(value.deviceIds)||!value.deviceIds.length||value.deviceIds.length>32||new Set(value.deviceIds).size!==value.deviceIds.length||value.deviceIds.some(id=>typeof id!=='string'||!/^[a-f0-9]{16}$/.test(id)))throw Error('Explicit host producer source/targets required');
 if(Object.hasOwn(value,'buildFlavor')&&value.buildFlavor!=='managed-existing-vm')throw Error('Unknown managed host build flavor');
 if(Object.hasOwn(value,'setupSource')&&(value.setupSource!=='official-vendor-image'||value.platform!=='mac'||Object.hasOwn(value,'buildFlavor')))throw Error('Official vendor setup is only supported for a full Mac customer Host');
 closed(value.inputs,value.buildFlavor==='managed-existing-vm'?[]:[...(value.setupSource?vendorMacInputs:inputs[value.platform]),...(value.platform==='mac'?optionalMacInputs.filter(key=>Object.hasOwn(value.inputs,key)):[])]);
 for(const input of Object.values(value.inputs)){
  closed(input,['path','sha256']);
  if(typeof input.path!=='string'||!path.isAbsolute(input.path)||path.resolve(input.path)!==input.path||/[\r\n]/.test(input.path)||typeof input.sha256!=='string'||!/^[a-f0-9]{64}$/.test(input.sha256))throw Error('Pinned canonical public host producer input required');
 }
 if(value.platform==='mac'&&(typeof value.publisherIdentity!=='string'||!/^Developer ID Application: [^\r\n]+ \([A-Z0-9]{10}\)$/.test(value.publisherIdentity)||typeof value.notaryProfile!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.notaryProfile)))throw Error('Existing publisher and Keychain profile required');
 if(value.platform==='win'&&Object.hasOwn(value,'windowsPublisher'))parseWindowsPublisher(value.windowsPublisher);
 return value;
}
function select(config,job,registered,platform){
 if(!Array.isArray(config.hostControllerProducers)||config.hostControllerProducers.length>100)throw Error('Ordinary host producer inputs are not configured');
 const candidates=config.hostControllerProducers.map(parse);
 const matches=candidates.filter(v=>v.sourceCommit===job.sha&&v.platform===platform&&Array.isArray(job.deviceIds)&&job.deviceIds.length&&job.deviceIds.every(id=>v.deviceIds.includes(id)&&registered[id]?.connection&&registered[id].platform===platform));
 if(matches.length!==1||job.action!=='build'||job.deploymentTarget!=='host-controller'||job.resetPermissions===true)throw Error('One native host producer bound to the exact source and original targets required');
 if(platform==='win'&&!matches[0].windowsPublisher&&config.allowUnsignedWindows!==true)throw Error('Existing explicit unsigned Windows policy required');
 return matches[0];
}
async function beginInputScope(producer){
 return require('./package-output-use.cjs').beginOwnedPaths(Object.values(producer.inputs).flatMap(input=>[input.path,path.dirname(input.path)]),'pipeline-host-native-input');
}
async function admitInputs(producer,{scope}={}){
 const owned=!scope;if(owned)scope=await beginInputScope(producer);
 try{
 await scope.add(Object.values(producer.inputs).flatMap(input=>[input.path,path.dirname(input.path)]));
 for(const [name,input]of Object.entries(producer.inputs)){
  const before=fs.lstatSync(input.path),maximum=name.endsWith('_ARCHIVE')?32*1024**3:3*1024**2;
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>maximum||fs.realpathSync(input.path)!==input.path||(process.getuid&&(before.uid!==process.getuid()||(before.mode&0o022))))throw Error('Protected regular public producer input required');
  const fd=fs.openSync(input.path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
   const digest=crypto.createHash('sha256');for await(const bytes of fs.createReadStream(input.path,{fd,autoClose:false}))digest.update(bytes);
   const stamp=s=>[s.dev,s.ino,s.size,s.mode,s.nlink,s.mtimeMs,s.ctimeMs].join(':');
   if(digest.digest('hex')!==input.sha256||stamp(before)!==stamp(fs.fstatSync(fd))||stamp(before)!==stamp(fs.lstatSync(input.path)))throw Error('Pinned public host producer input changed');
  }finally{fs.closeSync(fd);}
 }
 // Full customer manifests pin sibling native resources. A cache hit must
 // verify their actual bytes too, even though it does not run a new packager.
 const read=require('./customer-controller-package.cjs').read;
 const sibling=(manifest,leaf,expected,size)=>{if(!Number.isSafeInteger(size)||size<1||size>1048576||typeof expected!=='string'||!/^[a-f0-9]{64}$/.test(expected))throw Error('Pinned host resource required');const file=path.join(path.dirname(manifest),leaf),st=fs.lstatSync(file);if(process.getuid&&(st.uid!==process.getuid()||(st.mode&0o022)))throw Error('Protected native resource required');const bytes=read(file,1048576);if(bytes.length!==size||hash(bytes)!==expected)throw Error('Actual native host resource changed');};
 const factory=producer.inputs.AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST;
 if(factory){const value=require('./package-customer-mac.cjs').validate(require('./customer-mac-factory-bundle.schema.json'),JSON.parse(read(factory.path,65536)));for(const [leaf,digest,size]of [['customer-mac-factory.json','catalogSha256','catalogBytes'],['customer-tart-channel','transportHelperSha256','transportHelperBytes'],['customer-mac-vnc-client','vncHelperSha256','vncHelperBytes'],['customer-guest-desktop-observer','observerSha256','observerBytes'],['customer-tart-lifetime','lifetimeHelperSha256','lifetimeHelperBytes']])sibling(factory.path,leaf,value[digest],value[size]);}
 const restore=producer.inputs.AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST;
 if(restore){const value=require('./package-customer-mac.cjs').validate(require('./customer-controller-restore.schema.json'),JSON.parse(read(restore.path,16384)));sibling(restore.path,'customer-restore-image',value.sha256,value.bytes);}
 const vendor=producer.inputs.AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST;
 if(vendor)require('./customer-mac-vendor-bootstrap.cjs').admitCustomerMacVendorBootstrap(vendor.path).close();
 }finally{if(owned)await scope.close();}
}
async function produce({producer,job,source,workspace,run,authorize,log,allowUnsignedWindows=false,dependencyRoot,inputScope}){
 parse(producer);
 // The runner keeps this borrowed scope through native group closure and
 // publication of the resulting authoritative reference. Direct callers must
 // keep their own scope until their equivalent terminal boundary.
 if(!inputScope||typeof inputScope.add!=='function')throw Error('Original Host input read scope required');
 // The protected runner passes this policy separately; producer metadata cannot opt in.
 if(typeof allowUnsignedWindows!=='boolean'||producer.platform==='win'&&!producer.windowsPublisher&&allowUnsignedWindows!==true)throw Error('Existing explicit unsigned Windows policy required');
 await admitInputs(producer,{scope:inputScope});await authorize();
 const git=args=>require('node:child_process').execFileSync('git',['-C',source,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:30000}).trim();
 if(git(['rev-parse','HEAD'])!==job.sha||git(['status','--porcelain','--untracked-files=no']))throw Error('Clean exact host source required before cache admission');
 if([...new Set([...inputs.mac,...vendorMacInputs,...optionalMacInputs,...inputs.win,'AGLIT_CUSTOMER_GUEST_RELEASE_TRUST'])].some(key=>process.env[key]&&!Object.hasOwn(producer.inputs,key))||Object.hasOwn(process.env,'AGLIT_CUSTOMER_SETUP_SOURCE')&&process.env.AGLIT_CUSTOMER_SETUP_SOURCE!==producer.setupSource)throw Error('Unbound inherited host resource input denied');
 if(['SKIP_CODE_SIGNING','APPLE_SKIP_NOTARIZE','AGLIT_MANAGED_PLAIN_FILES','AGLIT_DESKTOP_DIST_SOURCE'].some(key=>(process.env[key]||'').trim()))throw Error('Host cache cannot bypass native signing policy');
 if(producer.sourceCommit!==job.sha||producer.platform!==(process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null))throw Error('Native frozen host producer required');
 const startedAt=Date.now();
 const signed=producer.platform==='mac'||Boolean(producer.windowsPublisher);
 const cache=signed?require('./pipeline-host-cache.cjs'):null;
 const recipeSha256=job.hostProducerAdmission?require('./pipeline-host-producer-admission.cjs').parseReference(job.hostProducerAdmission).recipeSha256:undefined;
 const hostIdentity=cache?await cache.identity({source,producer,recipeSha256,dependencyRoot}):null;
 if(cache){const reused=await cache.load({workspace,identity:hostIdentity,producer,job,source});if(reused){await admitInputs(producer,{scope:inputScope});await authorize();if(git(['rev-parse','HEAD'])!==job.sha||git(['status','--porcelain','--untracked-files=no']))throw Error('Frozen host source changed during cache admission');log(JSON.stringify({hostProducerCache:{jobId:job.id,state:'verified-signed-hit',requestedSourceCommit:job.sha,artifactSourceCommit:reused.receipt.artifactSourceCommit,hostInputSha256:hostIdentity.sha256,finishedAt:Date.now()}}));return reused.binding;}}
 const controller=path.join(source,'packages/host-app/.build/customer-controller-'+job.id),output=path.join(source,'release/customer-'+job.id);
 const managed=producer.buildFlavor==='managed-existing-vm';
 const {desktopPath,frozenToolchainPath,toolchainRequire}=require('./store-controller-toolchain.cjs');
 const packagePath=frozenToolchainPath(source,job.sha);
 const entrySchema=require(managed?'./managed-controller-entry.schema.json':producer.setupSource?'./customer-controller-entry-v2.schema.json':'./customer-controller-entry.schema.json'),version=require('./package-release-version.cjs').packageVersion(source,'host-app',job.sha);
 const entry=Object.fromEntries(Object.entries(entrySchema.properties).map(([key,rule])=>[key,key==='sourceCommit'?job.sha:key==='version'?version:rule.const]));
 require('./package-customer-mac.cjs').validate(entrySchema,entry);
 const entryPath=path.join(workspace.root,'customer-controller-entry.json');fs.writeFileSync(entryPath,JSON.stringify(entry),{flag:'wx',mode:0o600});
 const env={NODE_ENV:'production',AGLIT_STORE_CONTROLLER_TOOLCHAIN:packagePath===desktopPath?'desktop':'legacy',AGLIT_LOW_RESOURCE_SERIALIZE:'1',AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT:'0',AGLIT_LOW_RESOURCE_NICE:'19',AGLIT_CUSTOMER_ENTRY_MANIFEST:entryPath,AGLIT_CUSTOMER_CONTROLLER_BUILD:path.join(controller,'customer-controller-build.json'),AGLIT_CUSTOMER_OUTPUT_DIR:output,AGLIT_CUSTOMER_WINDOWS_ALLOW_UNSIGNED_MANAGED:managed&&producer.platform==='win'&&!producer.windowsPublisher&&allowUnsignedWindows===true?'1':'0',...Object.fromEntries(Object.entries(producer.inputs).map(([key,value])=>[key,value.path]))};
 if(producer.setupSource)env.AGLIT_CUSTOMER_SETUP_SOURCE=producer.setupSource;
 // The ordinary builder itself rejects signing bypasses inherited by a runner.
 if(producer.platform==='mac'){env.CSC_NAME=producer.publisherIdentity.slice('Developer ID Application: '.length);env.APPLE_NOTARY_PROFILE=producer.notaryProfile;}
 else if(producer.windowsPublisher){env.CSC_IDENTITY_AUTO_DISCOVERY='false';env.AGLIT_CUSTOMER_WINDOWS_SIGNED='1';env.AGLIT_FORCE_WIN_SIGN='1';env.AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT=producer.windowsPublisher.subject;env.AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT=producer.windowsPublisher.certificateThumbprint;}
 else{env.CSC_IDENTITY_AUTO_DISCOVERY='false';env.AGLIT_CUSTOMER_WINDOWS_SIGNED='0';env.AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT='';env.AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT='';}
 const queued=async args=>{
  await authorize();
  await run(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-host-'+job.id,'--wait-ms','7200000','--',process.execPath,'scripts/dev/low-resource-run.js','--',process.execPath,...args],{cwd:source,env});
 };
 const controllerBuild='packages/desktop-app/scripts/build-store-controller.cjs';
 await queued([fs.existsSync(path.join(source,controllerBuild))?controllerBuild:'packages/host-app/scripts/build.cjs',controller]);
 if(!managed){
  env.AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY=path.join(workspace.root,'oauth-proxy');
  await queued(['scripts/dev/stage-oauth-proxy.mjs',env.AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY]);
 }
 const compiledAt=Date.now();await admitInputs(producer,{scope:inputScope});
 const own=toolchainRequire(source,packagePath);
 const builder=own.resolve('electron-builder/cli.js');
 // Parallel Windows packages must not share extraction/signing scratch files.
 if(producer.platform==='win'){
  await authorize();
  const packagingTemp=path.join(workspace.root,'host-package-temp');
  require('./pipeline-windows-private.cjs').createExclusiveDirectory(packagingTemp);
  env.TEMP=packagingTemp;env.TMP=packagingTemp;
 }
 // A listener can outlive the keychain unlock from a previous job. Prepare the
 // existing keys immediately before native packaging in this same SSH session;
 // the canonical helper keeps credentials on stdin and preserves key ACLs.
 if(producer.platform==='mac'){
  await authorize();
  const keychain=require(path.join(source,'packages/desktop-app/scripts/utils/managed-macos-signing-keychain.js')).prepareManagedMacSigningKeychain({log,warn:log});
  if(keychain)env.CSC_KEYCHAIN=keychain;
 }
 const config=producer.platform==='mac'?'electron-builder.customer.config.cjs':'electron-builder.windows-controller.config.cjs';
 const desktopConfig=path.join(source,'packages/desktop-app',config);
 const builderConfig=fs.existsSync(desktopConfig)?desktopConfig:path.join(source,'packages/host-app',config);
 await queued([builder,'--publish','never','--projectDir',path.join(source,packagePath),'--config',builderConfig,...(producer.platform==='mac'?['--mac','--arm64','--dir']:['--win','--x64'])]);
 const packagedAt=Date.now();
 if(producer.platform==='mac'){
  await queued(['scripts/deploy/package-customer-mac.cjs','--app',path.join(output,'mac-arm64/Aglit AI.app'),'--output',path.join(workspace.outputs,'customer-mac'),'--version',version,'--source',job.sha,'--identity',producer.publisherIdentity,'--notary-profile',producer.notaryProfile]);
 }
 await admitInputs(producer,{scope:inputScope});await authorize();
 const directory=producer.platform==='mac'?path.join(workspace.outputs,'customer-mac'):output;
 const manifestPath=path.join(directory,producer.platform==='mac'?'customer-installer.json':'customer-installer-windows.json'),bytes=fs.readFileSync(manifestPath),manifest=JSON.parse(bytes);
 if(typeof manifest.fileName!=='string'||path.basename(manifest.fileName)!==manifest.fileName||manifest.sourceCommit!==job.sha)throw Error('Ordinary host producer output differs from job');
 log(JSON.stringify({hostProducerTiming:{jobId:job.id,startedAt,compiledAt,packagedAt,finishedAt:Date.now(),installerBytes:manifest.size}}));
 const binding={kind:'aglit-pipeline-host-controller-update-v1',releaseId:job.id,sourceCommit:job.sha,deviceIds:producer.deviceIds,...(managed?{buildFlavor:'managed-existing-vm'}:{}),installers:{[producer.platform]:{manifestPath,manifestSha256:hash(bytes),installerPath:path.join(directory,manifest.fileName),...(producer.windowsPublisher?{windowsPublisher:producer.windowsPublisher}:{})}}};
 if(cache){await authorize();if((await cache.identity({source,producer,recipeSha256,dependencyRoot})).sha256!==hostIdentity.sha256)throw Error('Host inputs changed during production');return (await cache.store({workspace,identity:hostIdentity,producer,job,binding,source,controller})).binding;}
 return binding;
}
module.exports={parse,select,beginInputScope,admitInputs,produce};
