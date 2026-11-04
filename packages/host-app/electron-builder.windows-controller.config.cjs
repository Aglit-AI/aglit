'use strict';
require('../../scripts/dev/windows-build-scheduling.cjs').enableWindowsBuildScheduling();
const {assertPublicHostBytes}=require('../../scripts/deploy/host-release-privacy.cjs');
// Thin Windows controller; independently admitted guest archives stay outside the host.
const fs=require('node:fs'),path=require('node:path'),{createPublicKey}=require('node:crypto'),{createRequire}=require('node:module');
const repo=path.resolve(__dirname,'../..'),own=createRequire(path.join(repo,'packages/host-app/package.json'));
const {admit,read,hash,verifyAsar}=require('../../scripts/deploy/customer-controller-windows-package.cjs');
const {admitWindowsDirectory,createPrivateWindowsChild}=require('../../scripts/deploy/customer-controller-windows-custody.cjs');
const {validate}=require('../../scripts/deploy/package-customer-mac.cjs'),entrySchema=require('../../scripts/deploy/customer-controller-entry.schema.json');
const defaults={mac:{icon:path.join(repo,'assets/icons/icon.icns'),target:[{target:'dmg',arch:['arm64']},{target:'zip',arch:['arm64']}],category:'public.app-category.productivity'},win:{icon:path.join(repo,'assets/icons/icon.ico')}};
const {parseWindowsPublisher,admitWindowsSignature}=require('../../scripts/deploy/customer-windows-signature.cjs');
const {releaseInputs,assertReleaseInputCoverage}=require('../../scripts/deploy/package-release-inputs.cjs');
if(process.platform!=='win32'||process.arch!=='x64'||process.env.NODE_ENV!=='production')throw Error('Native Windows controller build required');
const storeMode=process.env.AGLIT_CUSTOMER_WINDOWS_STORE_MODE;
if(storeMode!==undefined&&!['store','local-test'].includes(storeMode))throw Error('Explicit Store package mode required');
if(['AGLIT_CUSTOMER_SETUP_SOURCE','AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST'].some(key=>Object.hasOwn(process.env,key)))throw Error('Mac vendor-image resources cannot enter a Windows artifact');
const signed=process.env.AGLIT_CUSTOMER_WINDOWS_SIGNED==='1';
if(process.env.AGLIT_CUSTOMER_WINDOWS_SIGNED&&!['0','1'].includes(process.env.AGLIT_CUSTOMER_WINDOWS_SIGNED))throw Error('Explicit Windows signing mode required');
const unsignedManagedPolicy=process.env.AGLIT_CUSTOMER_WINDOWS_ALLOW_UNSIGNED_MANAGED;
if(unsignedManagedPolicy!==undefined&&!['0','1'].includes(unsignedManagedPolicy))throw Error('Explicit internal Windows unsigned policy required');
const allowUnsignedManaged=unsignedManagedPolicy==='1';
if(signed&&allowUnsignedManaged)throw Error('Signed Windows release cannot select unsigned policy');
const publisher=signed?parseWindowsPublisher({subject:process.env.AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT,certificateThumbprint:process.env.AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT}):undefined;
const signingNames=['CSC_LINK','WIN_CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_KEY_PASSWORD','WIN_CERT_SUBJECT','WIN_CERT_SHA1','WIN_CERTIFICATE_SUBJECT','WIN_CERTIFICATE_SHA1','AGLIT_WIN_CERT_SUBJECT','AGLIT_WIN_CERT_SHA1'];
if(['AGLIT_MANAGED_PLAIN_FILES','AGLIT_DESKTOP_DIST_SOURCE'].some(name=>Boolean(process.env[name])))throw Error('Isolated Windows controller packaging required');
if(!signed&&(process.env.CSC_IDENTITY_AUTO_DISCOVERY!=='false'||signingNames.some(name=>Boolean(process.env[name]))||process.env.AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT||process.env.AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT))throw Error('Explicit isolated unsigned Windows controller build required');
let signedAppExecutable;
let signtoolOptions={signingHashAlgorithms:['sha256']};
if(signed){
 if(process.env.AGLIT_FORCE_WIN_SIGN!=='1'||['CSC_LINK','WIN_CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_KEY_PASSWORD'].some(name=>Boolean(process.env[name])))throw Error('Existing native Windows signer required');
 const thumb=process.env.WIN_CERT_SHA1||process.env.WIN_CERTIFICATE_SHA1||process.env.AGLIT_WIN_CERT_SHA1;
 if(typeof thumb!=='string'||thumb.toUpperCase()!==publisher.certificateThumbprint)throw Error('Existing certificate-store signer must match the reviewed publisher pin');
 signtoolOptions.certificateSha1=publisher.certificateThumbprint;
}
const input=name=>{const value=process.env[name];if(typeof value!=='string'||!path.isAbsolute(value)||path.resolve(value).toLowerCase()!==value.toLowerCase())throw Error('Absolute reviewed Windows controller input required: '+name);return value;};
const entryPath=input('AGLIT_CUSTOMER_ENTRY_MANIFEST'),entryBytes=read(entryPath,16384),entryValue=JSON.parse(entryBytes),managed=Object.hasOwn(entryValue,'buildFlavor'),entry=validate(managed?require('../../scripts/deploy/managed-controller-entry.schema.json'):entrySchema,entryValue);
if(managed&&!signed&&!allowUnsignedManaged||!managed&&allowUnsignedManaged)throw Error('Managed existing-VM artifact requires exact native signer or explicit internal policy');
if(managed&&process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL!==undefined)throw Error('Managed Windows archive compression cannot be overridden');
const controller=admit(input('AGLIT_CUSTOMER_CONTROLLER_BUILD'),entry.sourceCommit,repo);
const releaseVersion=process.env.AGLIT_PACKAGE_RELEASE_VERSION||require('./package.json').version;
if(!/^\d+\.\d+\.\d+$/.test(releaseVersion)||releaseVersion.split('.').some(part=>Number(part)>65535)||entry.version!==releaseVersion||controller.manifest.version!==entry.version)throw Error('Controller release source/version differ');
if(managed&&[process.env.AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST,process.env.AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE,process.env.AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS,process.env.AGLIT_CUSTOMER_GUEST_RELEASE_TRUST,process.env.AGLIT_CUSTOMER_WINDOWS_OPENVMM_ASSETS,process.env.AGLIT_CUSTOMER_WINDOWS_CODEX_MSIX,process.env.AGLIT_CUSTOMER_WINDOWS_TRANSPORT_NODE].some(Boolean))throw Error('Managed existing-VM artifact cannot contain fresh setup resources');
const baselinePath=managed?null:input('AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST'),baselineBytes=managed?null:read(baselinePath,3*1024**2);
const baseline=managed?null:require(path.join(controller.app,'controller/baseline-admission.cjs')).parseCustomerWindowsGuestBaseline(JSON.parse(baselineBytes));
if(!managed&&baseline.fastGitUpdates!==false)throw Error('Unqualified Windows Git updates denied');
const trustPath=process.env.AGLIT_CUSTOMER_GUEST_RELEASE_TRUST?input('AGLIT_CUSTOMER_GUEST_RELEASE_TRUST'):null;
const trustBytes=trustPath?read(trustPath,16384):null;
if(trustBytes)require(path.join(controller.app,'controller/baseline-admission.cjs')).parseCustomerGuestReleaseTrust(JSON.parse(trustBytes));

// Guest release bytes are acquired separately under private native custody; never bundled in the host.
const exclusionsPath=managed?null:input('AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS'),exclusionsBytes=managed?null:read(exclusionsPath,262144),exclusions=managed?null:JSON.parse(exclusionsBytes);
if(!managed){
if(!exclusions||Object.keys(exclusions).sort().join(',')!=='kind,publicKeys'||exclusions.kind!=='aglit-fleet-public-key-exclusions-v1'||!Array.isArray(exclusions.publicKeys)||exclusions.publicKeys.length<1||exclusions.publicKeys.length>100||new Set(exclusions.publicKeys).size!==exclusions.publicKeys.length)throw Error('Actual public fleet exclusions required');
for(const key of exclusions.publicKeys)if(typeof key!=='string'||key.length>16384||!/^-----BEGIN PUBLIC KEY-----\r?\n(?:[A-Za-z0-9+/]{1,64}\r?\n)*[A-Za-z0-9+/]{1,64}={0,2}\r?\n-----END PUBLIC KEY-----(?:\r?\n)?$/.test(key)||createPublicKey(key).asymmetricKeyType!=='rsa')throw Error('Public RSA exclusions required');
}
const templates=managed?[]:[['customer-windows-unattended.xml','bdef4f93602f321f73d8b956663ce124d6f2cd19b20cc524f01569d654a187aa'],['customer-windows-postinstall.cmd','6d0a0fd90aa6582d63ecc6a3549ce595a44c125ebef1b2e32348ba6fd90553c9']].map(([name,sha256])=>{const from=path.join(__dirname,'electron',name),bytes=read(from,65536);if(hash(bytes)!==sha256)throw Error('Reviewed Windows guest template changed');return{name,from,bytes};});
const output=input('AGLIT_CUSTOMER_OUTPUT_DIR'),relative=path.relative(repo,output);
if(!relative.startsWith('release'+path.sep+'customer-')||relative.startsWith('..')||fs.existsSync(output))throw Error('New task-owned Windows controller output required');
const releaseRoot=path.join(repo,'release');if(path.dirname(output)!==releaseRoot)throw Error('Exact Windows controller release root required');
if(fs.existsSync(releaseRoot))admitWindowsDirectory(releaseRoot,false);else createPrivateWindowsChild(repo,releaseRoot);
const updateNames=['install-shared-host-controller.ps1','current-customer-host-preservation.ps1'];
assertReleaseInputCoverage(releaseInputs('host-app','win',relative=>JSON.parse(fs.readFileSync(path.join(repo,relative),'utf8'))),[
 ...updateNames.map(name=>'scripts/deploy/'+name),
 'scripts/tools/aglit-codex-signed-proxy.js',
 ...(!managed?['scripts/deploy/customer-windows-codex-resource.cjs','packages/host-setup-shared/src/contracts/customer-windows-codex-release.json','packages/host-setup-shared/src/contracts/customer-windows-codex-release.schema.json']:[]),
 ...(!managed?['packages/host-app/scripts/build-windows-openvmm-assets.cjs','packages/host-app/scripts/windows-openvmm-pins.cjs','packages/host-app/native/openvmm-vsock-proxy.cs','packages/host-app/native/openvmm-vsock-relay.cs','packages/host-app/schema/windows-openvmm-assets.schema.json']:[]),
 ...templates.map(row=>'packages/host-app/electron/'+row.name),
]);
const updateResources=updateNames.map(name=>{const from=path.join(repo,'scripts/deploy',name),bytes=read(from,262144);if(!bytes.equals(require('node:child_process').execFileSync('git',['-C',repo,'show',entry.sourceCommit+':scripts/deploy/'+name],{stdio:['ignore','pipe','ignore'],maxBuffer:262144})))throw Error('Native update installer differs from frozen source');assertPublicHostBytes(bytes);return['host-update/'+name,from,bytes];});
// Only full setup artifacts can prepare/restore a native VBox employee. The descriptor
// admits fixed public code, never a fleet identity, credential or ready claim.
const managedResources=[];
if(!managed){
 const signerPath=path.join(repo,'scripts/tools/aglit-codex-signed-proxy.js'),signerBytes=read(signerPath,4*1024**2);
 if(!signerBytes.equals(require('node:child_process').execFileSync('git',['-C',repo,'show',entry.sourceCommit+':scripts/tools/aglit-codex-signed-proxy.js'],{stdio:['ignore','pipe','ignore'],maxBuffer:4*1024**2})))throw Error('Managed signer differs from frozen public source');
 assertPublicHostBytes(signerBytes);
 const descriptor=validate(require('./schema/managed-windows-assets.schema.json'),{kind:'aglit-managed-windows-vbox-assets-v1',sourceCommit:entry.sourceCommit,restoreSelectorVersion:1,prepareSelectorVersion:1,signer:{path:'managed-windows/aglit-codex-signed-proxy.js',sha256:hash(signerBytes),bytes:signerBytes.length}});
 const descriptorBytes=Buffer.from(JSON.stringify(descriptor)+'\n'),compileRoot=path.dirname(controller.app);
 admitWindowsDirectory(compileRoot,false);
 const descriptorPath=path.join(compileRoot,'managed-windows-assets-'+hash(descriptorBytes)+'.json');
 try{fs.writeFileSync(descriptorPath,descriptorBytes,{flag:'wx',mode:0o600});}catch(error){if(error.code!=='EEXIST'||!read(descriptorPath,16384).equals(descriptorBytes))throw error;}
 managedResources.push(['managed-windows-assets.json',descriptorPath,descriptorBytes],[descriptor.signer.path,signerPath,signerBytes]);
}
const billingResources=[];
if(storeMode){
 const storeResources=process.env.AGLIT_CUSTOMER_WINDOWS_STORE_RESOURCES;
 if(typeof storeResources!=='string'||!/^release\/windows-store-[a-f0-9-]{36}\/resources$/.test(path.relative(repo,storeResources).split(path.sep).join('/')))throw Error('Original Store billing build required');
 const directory=path.join(path.dirname(storeResources),'native-billing'),file=path.join(directory,'AglitStoreBilling.exe');
 const proof=JSON.parse(read(path.join(directory,'billing-build.json'),16384)),bytes=read(file,2*1024**2);
 if(proof.kind!=='aglit-windows-store-billing-build-v1'||proof.sourceCommit!==entry.sourceCommit||proof.executable!==file||proof.sha256!==hash(bytes)||proof.bytes!==bytes.length||proof.storeSigned!==false)throw Error('Original native billing bytes required');
 for(const name of ['packages/host-app/native/windows-store-billing.cpp','packages/host-app/native/windows-store-billing.manifest',...require('./scripts/run-windows-native-compiler.cjs').sourceNames]){
  const source=read(path.join(repo,name),1048576),frozen=require('node:child_process').execFileSync('git',['-C',repo,'show',entry.sourceCommit+':'+name],{windowsHide:true,maxBuffer:1048576});
  if(!source.equals(frozen)||!proof.inputs.some(input=>input.path===name&&input.sha256===hash(source)))throw Error('Original native billing source required');
 }
 billingResources.push(['store-billing/AglitStoreBilling.exe',file,bytes]);
}
const openVmmResources=[],pinnedVendorResourceBytes=new Map();
if(!managed){
 for(const name of ['packages/host-app/scripts/build-windows-openvmm-assets.cjs','packages/host-app/scripts/windows-openvmm-pins.cjs','packages/host-app/schema/windows-openvmm-assets.schema.json']){
  const bytes=read(path.join(repo,name),1048576),frozen=require('node:child_process').execFileSync('git',['-C',repo,'show',entry.sourceCommit+':'+name],{windowsHide:true,maxBuffer:1048576});
  if(!bytes.equals(frozen))throw Error('Frozen native OpenVMM producer source required');
 }
 const descriptorPath=input('AGLIT_CUSTOMER_WINDOWS_OPENVMM_ASSETS'),descriptor=JSON.parse(read(descriptorPath,16384));
 const valid=new(require('ajv/dist/2020').default)({strict:true}).compile(require('./schema/windows-openvmm-assets.schema.json'));
 if(!valid(descriptor))throw Error('Closed pinned OpenVMM build inputs required');
 const sourceRoot=path.dirname(descriptorPath),pins=require('./scripts/windows-openvmm-pins.cjs');
 admitWindowsDirectory(sourceRoot,true);
 const sources=Object.fromEntries(Object.keys(pins.files).map(name=>[name,path.join(sourceRoot,descriptor.files[name].path)]));
 // Reuse only independently pinned upstream bytes. Compile the first-party
 // helpers again from this Host's frozen source instead of trusting a receipt.
 const nativeOutput=path.join(path.dirname(controller.app),'openvmm-'+require('node:crypto').randomUUID());
 const installed=require('./scripts/build-windows-openvmm-assets.cjs').buildWindowsOpenVmmAssets({root:repo,output:nativeOutput,sourceCommit:entry.sourceCommit,sources,notices:path.join(sourceRoot,descriptor.files.notices.path)});
 const installedPath=path.join(nativeOutput,'windows-openvmm-assets.json');
 openVmmResources.push(['windows-openvmm-assets.json',installedPath,read(installedPath,16384)]);
 for(const [name,row] of Object.entries(installed.files)){
  const from=path.join(nativeOutput,row.path),bytes=read(from,128*1024**2);
  if(bytes.length!==row.bytes||hash(bytes)!==row.sha256)throw Error('Actual native OpenVMM output changed');
  openVmmResources.push([row.path,from,bytes]);
  // Only these exact byte-proven upstream resources may retain public vendor
  // contacts/build metadata. First-party helpers and all descriptors are scanned.
  if(['engine','firmware','diskTool','stateTool','sshArchive','ssh','sftp','keygen','crypto','notices'].includes(name))pinnedVendorResourceBytes.set(row.path,bytes);
 }
}
// The signed public installer is ~1GB. Keep it outside in-memory resource
// tuples and stream native held-file hashes for admission and copied-byte checks.
const codexResource=managed?null:require('../../scripts/deploy/customer-windows-codex-resource.cjs').admit({root:repo,source:entry.sourceCommit,file:input('AGLIT_CUSTOMER_WINDOWS_CODEX_MSIX')});
const transportResources=[];
if(!managed){
 const pinName='packages/host-setup-shared/src/contracts/customer-windows-host-transport.json';
 const pinBytes=read(path.join(repo,pinName),16384),frozen=require('node:child_process').execFileSync('git',['-C',repo,'show',entry.sourceCommit+':'+pinName],{windowsHide:true,maxBuffer:16384});
 if(!pinBytes.equals(frozen))throw Error('Frozen Host transport contract required');
 const pin=JSON.parse(pinBytes).node;
 const file=input('AGLIT_CUSTOMER_WINDOWS_TRANSPORT_NODE'),bytes=read(file,128*1024**2);
 if(bytes.length!==pin.bytes||hash(bytes)!==pin.sha256)throw Error('Frozen Host transport bytes required');
 transportResources.push(['windows-host-transport/node.exe',file,bytes]);pinnedVendorResourceBytes.set('windows-host-transport/node.exe',bytes);
}
const oauthResources=managed?null:require('../desktop-app/scripts/utils/customer-oauth-proxy-resources.cjs').admitOAuthProxyResources(process.env.AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY);
if(oauthResources)process.once('exit',oauthResources.close);
const oauthPublicResources=(oauthResources?.extraResources??[]).map(({to,from})=>{const bytes=read(from,128*1024**2);pinnedVendorResourceBytes.set(to,bytes);return[to,from,bytes];});
const cliBootstrap=managed?null:require('../../scripts/deploy/prepare-mini-computer-cli.cjs').prepareHostCliBootstrap(repo);
const cliResources=(cliBootstrap?.resources??[]).map(({from,to})=>[to,from,read(from,64*1024**2)]);
const publicResources=[...cliResources,...oauthPublicResources,...transportResources,[controller.manifest.windowsProfileAcl.path,controller.profileAclFile,controller.profileAclBytes],...openVmmResources,...billingResources,...updateResources,...managedResources,['customer-host-entry.json',entryPath,entryBytes],...(!managed?[['customer-windows-guest-baseline.json',baselinePath,baselineBytes],['customer-fleet-public-keys.json',exclusionsPath,exclusionsBytes]]:[]),...templates.map(v=>[v.name,v.from,v.bytes]),...(trustPath?[['customer-guest-release-trust.json',trustPath,trustBytes]]:[])];
const resourceLimit=name=>name==='customer-cli-bootstrap.zip'?64*1024**2:(name.startsWith('windows-openvmm/')||name.startsWith('windows-host-transport/')||name.startsWith('cli-proxy-api/'))?128*1024**2:4*1024**2;
const verifyInputs=()=>{oauthResources?.verifyInputs();controller.verify();codexResource?.verify();for(const [name,file,bytes] of publicResources)if(!read(file,resourceLimit(name)).equals(bytes))throw Error('Windows controller public input changed: '+name);};
const preparedElevateHelpers=new Map();
const verifyElevateHelper=(root,expected)=>{const file=path.join(root,'elevate.exe'),bytes=read(file,4*1024**2);
 if(expected&&!bytes.equals(expected))throw Error('Prepared Windows elevation helper changed');
 assertPublicHostBytes(bytes);if(signed)admitWindowsSignature(file,publisher);
 if(!read(file,4*1024**2).equals(bytes))throw Error('Windows elevation helper changed during admission');return bytes;};
const prepareElevateHelper=async context=>{
 if(!Array.isArray(context.targets))throw Error('Windows packaging targets are required');
 for(const target of context.targets.filter(target=>['nsis','nsis-web','portable'].includes(target.name))){
  const helper=target.packageHelper?.elevateHelper;
  if(target.packager!==context.packager||!helper||typeof helper.copy!=='function'||!(helper.copied instanceof Map))throw Error('Pinned NSIS elevation helper is required');
  // Reuse the real target's cached copy/sign promise before ZIP can snapshot it.
  const preparation=helper.copy(context.appOutDir,target);await preparation;
  // Framework/options may skip the copy. Existence alone never admits an extra.
  if(helper.copied.get(context.appOutDir)!==preparation)continue;
  const root=path.join(context.appOutDir,'resources'),previous=preparedElevateHelpers.get(root);
  preparedElevateHelpers.set(root,{bytes:verifyElevateHelper(root,previous?.bytes),helper,preparation,appOutDir:context.appOutDir});
 }
};
const verifyCopied=root=>{oauthResources?.verifyCopied(root);if(codexResource)codexResource.verify(path.join(root,codexResource.resourceName));for(const [name,,bytes]of publicResources){const copied=read(path.join(root,name),resourceLimit(name));if(!copied.equals(bytes))throw Error('Copied Windows controller resource differs: '+name);if(!cliBootstrap?.verifiedResource(name,copied)&&!pinnedVendorResourceBytes.get(name)?.equals(copied))assertPublicHostBytes(copied);}
 if(!managed){
  const expected=openVmmResources.filter(([name])=>name.startsWith('windows-openvmm/')).map(([name])=>name.slice('windows-openvmm/'.length)).sort();
  const nativeRoot=path.join(root,'windows-openvmm'),actual=fs.readdirSync(nativeRoot).flatMap(name=>name==='openssh'?fs.readdirSync(path.join(nativeRoot,name)).map(child=>name+'/'+child):[name]).sort();
  if(actual.join(',')!==expected.join(','))throw Error('Closed native OpenVMM resources required');
 }
 if(!managed&&fs.readdirSync(path.join(root,'windows-host-transport')).join(',')!=='node.exe')throw Error('Closed Host transport resources required');
 if(storeMode&&fs.readdirSync(path.join(root,'store-billing')).join(',')!=='AglitStoreBilling.exe')throw Error('Closed native Store billing resources required');
 const nativeRoot=path.join(root,'host-update');if(fs.readdirSync(nativeRoot).sort().join(',')!==updateNames.slice().sort().join(','))throw Error('Closed native update installer resources required');
 if(!managed&&fs.readdirSync(path.join(root,'managed-windows')).join(',')!=='aglit-codex-signed-proxy.js')throw Error('Closed managed public signer resources required');
 const elevation=preparedElevateHelpers.get(root);if(elevation){if(elevation.helper.copied.get(elevation.appOutDir)!==elevation.preparation)throw Error('Original elevation helper preparation changed');verifyElevateHelper(root,elevation.bytes);}
 const actual=fs.readdirSync(root).sort(),allowed=[...new Set(['app.asar',...(elevation?['elevate.exe']:[]),...(codexResource?[codexResource.resourceName]:[]),...publicResources.map(v=>v[0].split('/')[0])])].sort();if(actual.join(',')!==allowed.join(','))throw Error('Windows host contains guest/runtime resources');
 verifyAsar(path.join(root,'app.asar'),controller,own('@electron/asar'));};
// pnpm's hoisted layout keeps Electron above this workspace. Bind the exact
// installed version to the frozen Host importer rather than a package range.
const electronVersion=own('electron/package.json').version,electronPins=own('yaml').parseAllDocuments(read(path.join(repo,'pnpm-lock.yaml'),16*1024**2).toString('utf8')).map(document=>{if(document.errors.length)throw Error('Frozen Host dependency lock required');return document.toJS()?.importers?.['packages/host-app']?.devDependencies?.electron?.version;}).filter(value=>value!==undefined);
if(!/^\d+\.\d+\.\d+$/.test(electronVersion)||electronPins.length!==1||typeof electronPins[0]!=='string'||electronVersion!==electronPins[0].split('(')[0])throw Error('Frozen installed Host Electron version required');
module.exports={appId:'ai.aglit.desktop',productName:'Aglit Mini Computer',executableName:'Aglit AI',copyright:defaults.copyright,forceCodeSigning:signed,asar:true,asarUnpack:[],npmRebuild:false,electronVersion,
 // Copy managed archives without compression's per-worker memory allocation.
 ...(managed?{compression:'store'}:{}),
 extraMetadata:{version:entry.version},directories:{app:controller.app,output},files:['!node_modules{,/**/*}',{from:controller.app,to:'.',filter:controller.manifest.files.map(v=>v.path)}],
 win:{icon:defaults.win.icon,signAndEditExecutable:true,signExecutable:signed,requestedExecutionLevel:require('./scripts/windows-host-execution.cjs').requestedExecutionLevel,signtoolOptions,target:[{target:'nsis',arch:['x64']},{target:'zip',arch:['x64']}],artifactName:managed?'Aglit.Managed-${version}-windows-x64.${ext}':'Aglit.Customer-${version}-windows-x64.${ext}'},
 nsis:{shortcutName:'Aglit Mini Computer',uninstallDisplayName:'Aglit Mini Computer',include:path.join(__dirname,'resources/installer.nsh'),oneClick:true,perMachine:false,allowElevation:false,allowToChangeInstallationDirectory:false,runAfterFinish:true},
 beforePack:async context=>{if(context.packager.appInfo.version!==entry.version||context.packager.appInfo.productName!=='Aglit Mini Computer'||context.packager.appInfo.productFilename!=='Aglit AI')throw Error('Packaged Host version differs');verifyInputs();},afterPack:async context=>{if(context.electronPlatformName!=='win32'||context.arch!==1)throw Error('Windows x64 controller target required');verifyInputs();await require('../../scripts/deploy/windows-app-branding.cjs').brandUnsignedWindowsApp(context,own);await prepareElevateHelper(context);verifyCopied(path.join(context.appOutDir,'resources'));},
 afterSign:async context=>{verifyCopied(path.join(context.appOutDir,'resources'));if(signed){const file=path.join(context.appOutDir,'Aglit AI.exe');admitWindowsSignature(file,publisher);signedAppExecutable=file;}},
 afterAllArtifactBuild:async()=>{verifyInputs();if(signed&&!signedAppExecutable)throw Error('Actual host signature proof required before installer manifest');if(storeMode)return [];return [await require('../../scripts/deploy/write-customer-windows-manifest.cjs').writeCustomerWindowsInstallerManifest({output,sourceCommit:entry.sourceCommit,version:entry.version,publisher,...(managed?{buildFlavor:'managed-existing-vm',allowUnsignedWindows:allowUnsignedManaged}:{}),...(signed?{appExecutable:signedAppExecutable}:{})})];},
 extraResources:[...publicResources.map(([to,from])=>({from,to})),...(codexResource?[{from:codexResource.file,to:codexResource.resourceName}]:[])]};
