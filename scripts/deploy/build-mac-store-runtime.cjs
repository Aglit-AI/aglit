'use strict';
// Compile the source-owned MAS engine. StoreKit is excluded in this release.
// This never installs,
// launches, signs, submits or publishes an app, and never downloads a VM engine.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process'),{createRequire,Module}=require('node:module');
const {performance}=require('node:perf_hooks');
const repo=path.resolve(__dirname,'../..');
const {toolchainPath}=require('./store-controller-toolchain.cjs');
const {read,hash}=require('./customer-controller-package.cjs');
const guest=require('./customer-mac-store-guest-archive.cjs');
const {admitCustomerMacVendorBootstrap,resource:guestExecutable}=require('./customer-mac-vendor-bootstrap.cjs');
const archive=require('../../packages/host-setup-shared/src/contracts/customer-mac-store-guest-archive.cjs');
const contractPath='packages/host-setup-shared/src/contracts/customer-mac-store-engine.ts';
const baselineContractPath='packages/host-setup-shared/src/contracts/customer-guest-baseline-contract.ts';
const catalogPath='packages/host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.json';
const catalog=require('../../packages/host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.cjs');
const engineSourcePath='packages/desktop-app/native/mac-store-vm-engine.swift';
const entrySchemaPath='scripts/deploy/customer-controller-mac-store-entry.schema.json',entryName='customer-host-entry.json';
const {validate}=require('./package-customer-mac.cjs');
const sourcePaths=[
  'scripts/deploy/build-mac-store-runtime.cjs','scripts/deploy/macos-app-display-name.cjs',entrySchemaPath,
  'scripts/deploy/mac-app-store-artifact.cjs',
  'scripts/deploy/package-customer-mac.cjs','scripts/deploy/customer-host-entry.schema.json',
  'scripts/deploy/customer-installer-manifest.schema.json','scripts/deploy/customer-controller-entry.schema.json',
  'packages/desktop-app/electron-builder.mac-store.config.cjs',
  ...['','-inherit','-engine'].map(s=>'packages/desktop-app/resources/entitlements.mac-store'+s+'.plist'),
  engineSourcePath,contractPath,
  'packages/host-setup-shared/src/contracts/customer-mac-store-engine.schema.json',baselineContractPath,catalogPath,
  'packages/host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.cjs',
  'packages/host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.d.cts',
  'packages/host-setup-shared/src/contracts/customer-mac-store-guest-archive.cjs','scripts/deploy/customer-mac-store-guest-archive.cjs',
  'packages/host-setup-shared/src/contracts/customer-development-guest-baseline.ts',
  'packages/host-setup-shared/src/contracts/customer-development-guest-baseline.schema.json',
  'packages/desktop-app/electron/customer-development-guest-baseline.ts',
  'packages/desktop-app/resources/PrivacyInfo.mac-store.xcprivacy',
  'scripts/deploy/customer-mac-store-development-guest.cjs',
];
const imageCatalogPaths=['json','cjs','d.cts'].map(ext=>'packages/host-setup-shared/src/contracts/customer-mac-vendor-image-catalog.'+ext);
sourcePaths.push(...imageCatalogPaths);
const nativeNames=['store-vm-engine'];
const engineDescriptor='store-vm-engine.json';
const resourceNames = desktop => [engineDescriptor, desktop ? guestExecutable : guest.archiveName, guest.descriptorName];
const desktopBuildKind='aglit-desktop-mac-runtime-build-v1';
const desktopEngineKind='aglit-desktop-mac-engine-package-v1';
function parseEngine(value,parser,desktop){
  if(!desktop)return parser.parseMacStoreEnginePackage(value);
  if(value?.kind!==desktopEngineKind||value.bundleIdentifier!=='ai.aglit.desktop')failure();
  return parser.parseMacStoreEnginePackage({...value,kind:'aglit-mac-store-engine-package-v1',bundleIdentifier:'ai.aglit.mobile'});
}
function entryBytes(sourceCommit,version){
  const schema=JSON.parse(read(path.join(repo,entrySchemaPath),16384)),entry=Object.fromEntries(Object.entries(schema.properties).filter(([,rule])=>Object.hasOwn(rule,'const')).map(([key,rule])=>[key,rule.const]));
  return Buffer.from(JSON.stringify(validate(schema,{...entry,sourceCommit,version}))+'\n');
}
const failure=()=>{throw Error('Frozen source-owned Mac Store runtime required');};
const git=args=>execFileSync('/usr/bin/git',['--no-optional-locks','-C',repo,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'}}).trim();
function clean(source){if(!/^[a-f0-9]{40}$/.test(source)||git(['rev-parse','HEAD'])!==source||git(['status','--porcelain','--untracked-files=no']))failure();}
function pins(source){return sourcePaths.map(relative=>{
  const bytes=read(path.join(repo,relative)),frozen=execFileSync('/usr/bin/git',['-C',repo,'show',source+':'+relative],{stdio:['ignore','pipe','pipe'],maxBuffer:33554432});
  if(!bytes.equals(frozen))failure();return {path:relative,sha256:hash(bytes)};
});}
function contract(desktop){
  const packagePath=desktop?'packages/desktop-app':toolchainPath();
  const own=createRequire(path.join(repo,packagePath,'package.json'));
  const relative=path.relative(repo,fs.realpathSync(own.resolve('esbuild')));
  if(process.env.NODE_PATH||relative.startsWith('..')||path.isAbsolute(relative)||!relative.split(path.sep).includes('node_modules')||own('esbuild/package.json').version!=='0.23.1')failure();
  const result=own('esbuild').buildSync({stdin:{contents:'export * from '+JSON.stringify(path.join(repo,contractPath))+';export {parseCustomerGuestBaseline} from '+JSON.stringify(path.join(repo,baselineContractPath))+';',resolveDir:repo,loader:'ts'},bundle:true,platform:'node',format:'cjs',write:false,logLevel:'silent'});
  const value=new Module(path.join(repo,contractPath),module);value.filename=path.join(repo,contractPath);value.paths=Module._nodeModulePaths(repo);
  value._compile(result.outputFiles[0].text,value.filename);return value.exports;
}
// Pipeline checkouts can be blob-filtered partial clones that hold only the file
// versions they checked out. The history guards below read every prior catalog
// version with lazy fetch disabled, so first fetch exactly the missing historical
// blobs from the promisor remote. Git verifies each object against its id, so the
// guards still compare the committed bytes.
function backfillHistory(source){
  const run=(args,input)=>execFileSync('/usr/bin/git',['--no-optional-locks','-C',repo,...args],{encoding:'utf8',input,stdio:['pipe','pipe','pipe'],maxBuffer:1048576,timeout:120000,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'}});
  const missing=new Set();
  for(const relative of [catalogPath,imageCatalogPaths[0]]){
    for(const commit of run(['log','--full-history','--format=%H','--max-count=257',source,'--',relative]).trim().split('\n').filter(Boolean)){
      let blob;try{blob=run(['rev-parse','--verify','--quiet',commit+':'+relative]).trim();}catch{continue;}
      try{run(['cat-file','-e',blob]);}catch{missing.add(blob);}
    }
  }
  if(!missing.size)return;
  let remote;try{remote=run(['config','--get-regexp','^remote\\..*\\.promisor$']).trim().split('\n').find(line=>/ true$/.test(line))?.split(' ')[0].replace(/^remote\.|\.promisor$/g,'');}catch{}
  if(!remote)failure();
  run(['-c','fetch.negotiationAlgorithm=noop','fetch',remote,'--no-tags','--no-write-fetch-head','--recurse-submodules=no','--filter=blob:none','--stdin'],[...missing].join('\n')+'\n');
  for(const blob of missing)run(['cat-file','-e',blob]);
}
// Build-time only: the installed controller never invokes Git or this history guard.
function assertCatalogHistory(source,parseBaseline){
  clean(source);const deadline=performance.now()+30000;
  const historyRead=(args,maximum)=>{if(performance.now()>deadline)failure();const value=execFileSync('/usr/bin/git',['--no-optional-locks','-C',repo,...args],{stdio:['ignore','pipe','pipe'],maxBuffer:maximum,timeout:5000,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'}});if(performance.now()>deadline)failure();return value;};
  if(historyRead(['rev-parse','--is-shallow-repository'],4096).toString('utf8').trim()!=='false')failure();
  const show=commit=>historyRead(['show',commit+':'+catalogPath],262144);
  const bytes=read(path.join(repo,catalogPath),262144),frozen=show(source);
  if(!bytes.equals(frozen))failure();
  const current=catalog.parseCatalog(JSON.parse(bytes),parseBaseline);
  const history=historyRead(['log','--full-history','--format=%H','--max-count=257',source,'--',catalogPath],32768).toString('utf8').trim().split('\n').filter(Boolean);
  if(!history.length||history.length>256)failure();
  for(const commit of history){
    const prior=catalog.parseCatalog(JSON.parse(show(commit)),parseBaseline);
    if(prior.baselines.some(value=>!catalog.includesBaseline(current,value)))failure();
  }
  clean(source);return current;
}
// Catalog entries are allocation identities. A future default change may add
// another image, but cannot silently rewrite or remove a retained VM's source.
function assertImageCatalogHistory(source){
  const relative=imageCatalogPaths[0],parser=require('../../packages/host-setup-shared/src/contracts/customer-mac-vendor-image-catalog.cjs');
  const current=parser.parseCustomerMacVendorImageCatalog(JSON.parse(read(path.join(repo,relative),65536)));
  const history=execFileSync('/usr/bin/git',['--no-optional-locks','-C',repo,'log','--full-history','--format=%H','--max-count=257',source,'--',relative],{encoding:'utf8',maxBuffer:32768,timeout:5000}).trim().split('\n').filter(Boolean);
  if(!history.length||history.length>256)failure();
  const deadline=performance.now()+30000;
  for(const commit of history){
    if(performance.now()>deadline)failure();
    const prior=parser.parseCustomerMacVendorImageCatalog(JSON.parse(execFileSync('/usr/bin/git',['--no-optional-locks','-C',repo,'show',commit+':'+relative],{maxBuffer:65536,timeout:5000})));
    for(const image of prior.images){const admitted=current.images.find(row=>row.digest===image.digest);if(!admitted||Object.keys(image).some(key=>admitted[key]!==image[key]))failure();}
  }
  clean(source);return current;
}
function prefix(bytes,parser){
  // The engine parser normalizes LC_CODE_SIGNATURE and __LINKEDIT across Apple
  // re-signing. Apply that same algorithm to the two fixed arm64 library types.
  const type=bytes.length>=16?bytes.readUInt32LE(12):0;
  if(![2,6,8].includes(type))failure();const executable=Buffer.from(bytes);executable.writeUInt32LE(2,12);
  return {machType:type,...parser.macStoreEngineCodePrefix(executable)};
}
function privateDirectory(directory){const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o022)||fs.realpathSync(directory)!==directory)failure();}
function write(file,bytes,mode=0o600){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,mode);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
async function build(options,desktop=false){
  if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).sort().join(',')!=='guestManifestPath,nodeHeaders,output,version'||
    process.platform!=='darwin'||process.arch!=='arm64'||typeof options.version!=='string'||!/^\d+\.\d+\.\d+$/.test(options.version)||options.version.split('.').some(n=>Number(n)>65535))failure();
  const {output,nodeHeaders,version,guestManifestPath}=options;
  for(const file of [output,nodeHeaders,guestManifestPath])if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||/[\x00-\x1f\x7f]/.test(file))failure();
  if(fs.existsSync(output))failure();privateDirectory(path.dirname(output));
  const sourceCommit=git(['rev-parse','HEAD']);clean(sourceCommit);const sourceInputs=pins(sourceCommit),parser=contract(desktop);
  const dataNames=desktop?resourceNames(true):[...resourceNames(false),entryName];backfillHistory(sourceCommit);assertCatalogHistory(sourceCommit,parser.parseCustomerGuestBaseline);assertImageCatalogHistory(sourceCommit);
  // Admit the original signed guest source before creating outputs or compiling.
  // Sparse/missing or changed source must fail before spending native build work.
  const guestSource=admitCustomerMacVendorBootstrap(guestManifestPath);
  let prepared;
  try{
    guestSource.assertSource();
    fs.mkdirSync(output,{mode:0o700});
    const imageCatalog=require('../../packages/host-setup-shared/src/contracts/customer-mac-vendor-image-catalog.cjs');
    const swiftCatalog=path.join(output,'vendor-image-catalog.swift');
    const swiftEntries=imageCatalog.customerMacVendorImages.map(image=>'VendorImage('+['digest','manifestBytes','compressedBytes','diskBytes','diskFileBytes','layerCount','configLayerBytes','diskFormat','minHostMajor'].map(key=>key+':'+JSON.stringify(image[key])).join(',')+')');
    write(swiftCatalog,Buffer.from('let compiledVendorImages: [VendorImage] = ['+swiftEntries.join(',')+']\n'));
    execFileSync('/usr/bin/xcrun',['swiftc','-parse-as-library','-swift-version','5','-target','arm64-apple-macos14.0','-O',
      ...(desktop?['-D','AGLIT_DIRECT_DESKTOP_VM']:[]),'-framework','AppKit','-framework','Virtualization','-framework','Security',path.join(repo,engineSourcePath),swiftCatalog,'-o',path.join(output,'store-vm-engine')],{stdio:'inherit'});
    const engine=parser.macStoreEngineCodePrefix(read(path.join(output,'store-vm-engine'),8*1024**2));
    const descriptor=parser.parseMacStoreEnginePackage({kind:'aglit-mac-store-engine-package-v1',sourceCommit,version,bundleIdentifier:'ai.aglit.mobile',teamIdentifier:'JXF6MR68Q8',codePrefixBytes:engine.bytes,codePrefixSha256:engine.sha256});
    const packagedDescriptor=desktop?{...descriptor,kind:desktopEngineKind,bundleIdentifier:'ai.aglit.desktop'}:descriptor;
    write(path.join(output,engineDescriptor),Buffer.from(JSON.stringify(packagedDescriptor)+'\n'));
    if(!desktop)write(path.join(output,entryName),entryBytes(sourceCommit,version));
    prepared=guest.prepare({manifestPath:guestManifestPath,output:path.join(output,'guest')});
    for(const resource of prepared.resources){
      if(!desktop || resource.to !== guest.archiveName)write(path.join(output,resource.to),read(resource.from,2*1024**2));
    }
    if(desktop){
      const binary=guestSource.resources.find(({to})=>to===guestExecutable);
      if(!binary)failure();
      write(path.join(output,guestExecutable),read(binary.from,1048576));
      guestSource.assertSource();
    }
    const nativeFiles=nativeNames.map(name=>({path:name,...prefix(read(path.join(output,name),8*1024**2),parser)}));
    const dataFiles=dataNames.map(name=>{const bytes=read(path.join(output,name),2*1024**2);return {path:name,bytes:bytes.length,sha256:hash(bytes)};});
    prepared.assertSource();clean(sourceCommit);if(JSON.stringify(sourceInputs)!==JSON.stringify(pins(sourceCommit)))failure();
    const manifest={kind:desktop?desktopBuildKind:'aglit-mac-store-runtime-build-v1',sourceCommit,version,guestManifestPath,sourceInputs,nativeFiles,dataFiles};
    const manifestPath=path.join(output,'runtime-build.json');write(manifestPath,Buffer.from(JSON.stringify(manifest)+'\n'));
    return {manifestPath,...(desktop?{}:{entryManifestPath:path.join(output,entryName)}),sourceCommit,version};
  }finally{prepared?.close();guestSource.close();}
}
function admit(manifestPath,sourceCommit,desktop=false){
  const dataNames=desktop?resourceNames(true):[...resourceNames(false),entryName];
  if(typeof manifestPath!=='string'||!path.isAbsolute(manifestPath)||path.resolve(manifestPath)!==manifestPath)failure();
  const bytes=read(manifestPath,65536),value=JSON.parse(bytes),root=path.dirname(manifestPath);privateDirectory(root);
  if(!value||Object.keys(value).sort().join(',')!=='dataFiles,guestManifestPath,kind,nativeFiles,sourceCommit,sourceInputs,version'||value.kind!==(desktop?desktopBuildKind:'aglit-mac-store-runtime-build-v1')||value.sourceCommit!==sourceCommit||
    !Array.isArray(value.nativeFiles)||value.nativeFiles.length!==nativeNames.length||!Array.isArray(value.dataFiles)||value.dataFiles.length!==dataNames.length||JSON.stringify(value.sourceInputs)!==JSON.stringify(pins(sourceCommit)))failure();
  const parser=contract(desktop);backfillHistory(sourceCommit);assertCatalogHistory(sourceCommit,parser.parseCustomerGuestBaseline);assertImageCatalogHistory(sourceCommit);
  const source=admitCustomerMacVendorBootstrap(value.guestManifestPath);
  const verifyCopied=directory=>{
    for(const [index,name] of nativeNames.entries())if(value.nativeFiles[index]?.path!==name||JSON.stringify(value.nativeFiles[index])!==JSON.stringify({path:name,...prefix(read(path.join(directory,name),8*1024**2),parser)}))failure();
    for(const [index,name] of dataNames.entries()){const held=read(path.join(directory,name),2*1024**2);if(!value.dataFiles[index]||Object.keys(value.dataFiles[index]).sort().join(',')!=='bytes,path,sha256'||value.dataFiles[index].path!==name||value.dataFiles[index].bytes!==held.length||value.dataFiles[index].sha256!==hash(held))failure();}
    if(!desktop&&!read(path.join(directory,entryName),16384).equals(entryBytes(sourceCommit,value.version)))failure();
    const descriptor=parseEngine(JSON.parse(read(path.join(directory,engineDescriptor),8192)),parser,desktop);
    const native=prefix(read(path.join(directory,'store-vm-engine'),8*1024**2),parser);
    if(descriptor.sourceCommit!==sourceCommit||descriptor.version!==value.version||descriptor.codePrefixBytes!==native.bytes||descriptor.codePrefixSha256!==native.sha256)failure();
    const guestDescriptor=JSON.parse(read(path.join(directory,guest.descriptorName),65536));
    if(JSON.stringify(guestDescriptor.nativeManifest)!==JSON.stringify(source.manifest))failure();
    const expected={bytes:source.manifest.bytes,sha256:source.manifest.sha256};
    const transport=desktop?archive.createMacStoreGuestArchive(read(path.join(directory,guestExecutable),1048576),expected)
      :read(path.join(directory,guest.archiveName),1048832);
    const proof=archive.verifyMacStoreGuestArchive(transport,expected);
    if(proof.archiveBytes!==guestDescriptor.archiveBytes||proof.archiveSha256!==guestDescriptor.archiveSha256)failure();source.assertSource();
  };
  const verify=()=>{clean(sourceCommit);if(!read(manifestPath,65536).equals(bytes)||JSON.stringify(value.sourceInputs)!==JSON.stringify(pins(sourceCommit)))failure();verifyCopied(root);};
  try{verify();}catch(error){source.close();throw error;}
  return {manifest:value,...(desktop?{}:{entryManifestPath:path.join(root,entryName)}),resources:[...nativeNames,...resourceNames(desktop)].map(name=>({from:path.join(root,name),to:name})),verify,verifyCopied,close:()=>source.close()};
}
if(require.main===module){
  const args=process.argv.slice(2),desktop=args[0]==='--desktop',names=['--output','--node-headers','--version','--guest-manifest'];
  if(desktop)args.shift();
  if(args.length!==8||names.some((name,index)=>args[index*2]!==name))throw Error('Usage: build-mac-store-runtime.cjs [--desktop] --output <new-absolute-directory> --node-headers <existing-include-directory> --version <version> --guest-manifest <signed-manifest>');
  build({output:args[1],nodeHeaders:args[3],version:args[5],guestManifestPath:args[7]},desktop).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error('Mac Store runtime build is unconfirmed; preserve owned outputs.\nCause: '+String(error?.message||error).slice(0,600));process.exitCode=1;});
}
module.exports={build,admit,admitDesktop:(file,source)=>admit(file,source,true),assertCatalogHistory,assertImageCatalogHistory};
