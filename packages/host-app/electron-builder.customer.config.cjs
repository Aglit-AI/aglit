"use strict";
// The signed host owns native VM setup/display only. The VM receives a separate
// immutable native baseline and verifies compiled Git application generations.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),{createPublicKey}=require('node:crypto');
const repo=path.resolve(__dirname,'../..');
const {createRequire}=require('node:module'),controllerRequire=createRequire(path.join(repo,'packages/host-app/package.json'));
const {admit,read,hash,verifyAsar}=require('../../scripts/deploy/customer-controller-package.cjs');
const {validate}=require('../../scripts/deploy/package-customer-mac.cjs');
const {measure}=require('../../scripts/deploy/release-timings.cjs');
const {assertPublicHostBytes}=require('../../scripts/deploy/host-release-privacy.cjs');
const {oauthProxyLibraryRelease,checkOAuthProxyExecutable}=require('../host-setup-shared/src/contracts/oauth-proxy-release.cjs');
const entrySchema=require('../../scripts/deploy/customer-controller-entry.schema.json');
const restoreSchema=require('../../scripts/deploy/customer-controller-restore.schema.json');
const {admitCustomerMacBundledGuest,assertHostTreeBudget,hasBundledGuest,resource:guestArchiveResource}=require('../../scripts/deploy/customer-mac-bundled-guest.cjs');
const defaults={mac:{icon:path.join(repo,'assets/icons/icon.icns'),target:[{target:'dmg',arch:['arm64']},{target:'zip',arch:['arm64']}],category:'public.app-category.productivity'},win:{icon:path.join(repo,'assets/icons/icon.ico')}};
if(process.platform!=='darwin'||process.arch!=='arm64'||process.env.NODE_ENV!=='production'||
 ['SKIP_CODE_SIGNING','APPLE_SKIP_NOTARIZE','AGLIT_MANAGED_PLAIN_FILES','AGLIT_DESKTOP_DIST_SOURCE'].some(k=>(process.env[k]||'').trim())||
 (process.env.CSC_IDENTITY_AUTO_DISCOVERY||'').trim().toLowerCase()==='false')throw Error('Signed native Apple-silicon controller packaging required');
const input=name=>{const value=process.env[name];if(typeof value!=='string'||!path.isAbsolute(value)||path.resolve(value)!==value)throw Error('Absolute reviewed controller input required: '+name);return value;};
const entryPath=input('AGLIT_CUSTOMER_ENTRY_MANIFEST'),baselineInput=process.env.AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST,exclusionsInput=process.env.AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS;
const entryBytes=read(entryPath,16384),entryValue=JSON.parse(entryBytes),managed=Object.hasOwn(entryValue,'buildFlavor'),vendor=entryValue.kind==='aglit-customer-controller-entry-v2',entry=validate(managed?require('../../scripts/deploy/managed-controller-entry.schema.json'):vendor?require('../../scripts/deploy/customer-controller-entry-v2.schema.json'):entrySchema,entryValue);
if(vendor?process.env.AGLIT_CUSTOMER_SETUP_SOURCE!=='official-vendor-image'||['AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST','AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST','AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE'].some(key=>Object.hasOwn(process.env,key)):Object.hasOwn(process.env,'AGLIT_CUSTOMER_SETUP_SOURCE')||Object.hasOwn(process.env,'AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST'))throw Error('Exact customer setup source and resources required');
const baselinePath=managed?null:input('AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST'),exclusionsPath=managed?null:input('AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS');
const oauthDirectory=managed?null:input('AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY');
if(managed&&([baselineInput,exclusionsInput,process.env.AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST,process.env.AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST,process.env.AGLIT_CUSTOMER_GUEST_RELEASE_TRUST].some(Boolean)||Object.hasOwn(process.env,'AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE')))throw Error('Managed existing-VM artifact cannot contain fresh setup resources');
const controller=admit(input('AGLIT_CUSTOMER_CONTROLLER_BUILD'),entry.sourceCommit,repo);
const appIcon=require('../../scripts/deploy/customer-macos-app-icon.cjs').admitMacAppIcon(repo,entry.sourceCommit);
const releaseVersion=process.env.AGLIT_PACKAGE_RELEASE_VERSION||require('./package.json').version;
if(!/^\d+\.\d+\.\d+$/.test(releaseVersion)||releaseVersion.split('.').some(part=>Number(part)>65535)||entry.version!==releaseVersion||controller.manifest.version!==entry.version)throw Error('Controller release source/version differ');
const baselineBytes=managed?null:read(baselinePath,16384);
const trustPath=process.env.AGLIT_CUSTOMER_GUEST_RELEASE_TRUST?input('AGLIT_CUSTOMER_GUEST_RELEASE_TRUST'):null;
const trustBytes=trustPath?read(trustPath,16384):null;
if(trustBytes)require(path.join(controller.app,'controller/baseline-admission.cjs')).parseCustomerGuestReleaseTrust(JSON.parse(trustBytes));
const trustResources=trustPath?[{from:trustPath,to:'customer-guest-release-trust.json'}]:[];

const baseline=managed?null:require(path.join(controller.app,'controller/baseline-admission.cjs')).parseCustomerGuestBaseline(JSON.parse(baselineBytes));
const vendorBootstrap=vendor?require('../../scripts/deploy/customer-mac-vendor-bootstrap.cjs').admitCustomerMacVendorBootstrap(input('AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST')):null;
if(vendorBootstrap)process.once('exit',()=>vendorBootstrap.close());
const guestArchive=Object.hasOwn(process.env,'AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE')?admitCustomerMacBundledGuest(input('AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE'),baseline):null;
if(guestArchive)process.once('exit',()=>guestArchive.close());
const exclusionsBytes=managed?null:read(exclusionsPath,262144),exclusions=managed?null:JSON.parse(exclusionsBytes);
if(!managed){
if(!exclusions||Object.keys(exclusions).sort().join(',')!=='kind,publicKeys'||exclusions.kind!=='aglit-fleet-public-key-exclusions-v1'||
 !Array.isArray(exclusions.publicKeys)||exclusions.publicKeys.length<1||exclusions.publicKeys.length>100||new Set(exclusions.publicKeys).size!==exclusions.publicKeys.length)throw Error('Actual public fleet exclusions required');
for(const key of exclusions.publicKeys)if(typeof key!=='string'||!key.startsWith('-----BEGIN PUBLIC KEY-----')||key.length>16384||createPublicKey(key).asymmetricKeyType!=='rsa')throw Error('Public RSA exclusions only');
}
const {admitCustomerMacFactoryBundle,hasHardenedCodeDirectory,customerMacPublisherRequirement}=require('../../scripts/deploy/customer-mac-factory-bundle.cjs');
const parsers=require(path.join(controller.app,'controller/factory-admission.cjs'));
const factory=managed||vendor?null:admitCustomerMacFactoryBundle(input('AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST'),entry.sourceCommit,parsers);
const restoreManifest=managed?null:input('AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST'),restoreBytes=managed?null:read(restoreManifest,16384),restore=managed?null:validate(restoreSchema,JSON.parse(restoreBytes));
const restorePath=managed?null:path.join(path.dirname(restoreManifest),'customer-restore-image');
function prefix(bytes){if(bytes.length<32||bytes.readUInt32LE(0)!==0xfeedfacf||bytes.readUInt32LE(4)!==16777228||bytes.readUInt32LE(8)!==0||bytes.readUInt32LE(12)!==2)throw Error('Reviewed arm64 restore code required');
 const count=bytes.readUInt32LE(16),length=bytes.readUInt32LE(20),normalized=Buffer.from(bytes);let cursor=32,signature,linkedit=false;
 if(!count||count>128||length>1048576||32+length>bytes.length)throw Error('Restore load commands invalid');
 for(let i=0;i<count;i++){if(cursor+8>32+length)throw Error('Restore load commands invalid');const cmd=bytes.readUInt32LE(cursor),size=bytes.readUInt32LE(cursor+4);if(size<8||size%8||cursor+size>32+length)throw Error('Restore command invalid');
  if(cmd===0x1d){if(signature!==undefined||size!==16)throw Error('Unique restore signature required');signature=bytes.readUInt32LE(cursor+8);const n=bytes.readUInt32LE(cursor+12);if(signature<32+length||signature+n!==bytes.length||n<12)throw Error('Restore signature boundary invalid');normalized.writeUInt32LE(0,cursor+12);}
  if(cmd===0x19&&bytes.subarray(cursor+8,cursor+24).equals(Buffer.from('__LINKEDIT\0\0\0\0\0\0'))){if(linkedit||size!==72)throw Error('Unique restore linkedit required');linkedit=true;normalized.writeBigUInt64LE(0n,cursor+32);normalized.writeBigUInt64LE(0n,cursor+48);}cursor+=size;}
 if(cursor!==32+length||signature===undefined||!linkedit||hash(normalized.subarray(0,signature))!==restore.codePrefixSha256)throw Error('Original compiled restore code differs');}
const command=(program,args,timeout=30000)=>{try{return execFileSync(program,args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout,maxBuffer:262144});}catch{throw Error('Controller native signature admission failed');}};
function verifyOAuth(directory,signed=false,source=false){
 const root=fs.lstatSync(directory);
 if(!root.isDirectory()||root.isSymbolicLink()||root.uid!==process.getuid()||(root.mode&0o022)||fs.realpathSync(directory)!==directory)throw Error('Original OAuth helper resource directory required');
 const executable=path.join(directory,'cli-proxy-api'),admission=checkOAuthProxyExecutable(read(executable,268435456),'darwin-arm64');
 if(source&&admission!=='vendor')throw Error('Original vendor OAuth helper input required');
 if(hash(read(path.join(directory,'LICENSE'),65536))!==oauthProxyLibraryRelease.licenseSha256)throw Error('Pinned OAuth library license required');
 if(signed||admission==='publisher-required')command('/usr/bin/codesign',['--verify','--strict','--all-architectures','-R',oauthProxyLibraryRelease.macPublisherRequirement,executable]);
}
function verifyRestore(file){const bytes=read(file,1048576);if(bytes.length!==restore.bytes||hash(bytes)!==restore.sha256)throw Error('Actual signed restore bytes differ');prefix(bytes);
 command('/usr/bin/codesign',['--verify','--strict','--all-architectures','-R',customerMacPublisherRequirement,file]);
 // codesign display writes stderr even on success; use spawnSync without exposing it.
 const metadata=require('node:child_process').spawnSync('/usr/bin/codesign',['--display','--verbose=4',file],{encoding:'utf8',timeout:30000,maxBuffer:262144});
 if(metadata.status!==0||!hasHardenedCodeDirectory(metadata.stderr))throw Error('Hardened original restore helper required');
 const plist=command('/usr/bin/codesign',['--display','--entitlements',':-',file]);
 let entitlements;try{entitlements=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:plist,encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:10000}));}catch{throw Error('Restore entitlement admission failed');}
 if(Object.keys(entitlements).join(',')!=='com.apple.security.virtualization'||entitlements['com.apple.security.virtualization']!==true)throw Error('Exact restore virtualization entitlement required');
}
if(!managed)verifyRestore(restorePath);
const output=input('AGLIT_CUSTOMER_OUTPUT_DIR'),relative=path.relative(repo,output);
if((!relative.startsWith('release'+path.sep+'customer-')||relative.startsWith('..'))&&!require('../../scripts/deploy/package-output-allocation.cjs').assertCustomerOutput(output,repo)||fs.existsSync(output))throw Error('New isolated customer release output required');
const cliBootstrap=managed?null:require('../../scripts/deploy/prepare-mini-computer-cli.cjs').prepareHostCliBootstrap(repo);
const cliResources=(cliBootstrap?.resources??[]).map(row=>({...row,bytes:read(row.from,64*1024**2)}));
const verifyCliInputs=()=>{for(const r of cliResources)if(!read(r.from,64*1024**2).equals(r.bytes))throw Error('Host CLI bootstrap input changed');};
const verifyCliCopied=root=>{for(const r of cliResources)if(!read(path.join(root,r.to),64*1024**2).equals(r.bytes))throw Error('Copied Host CLI bootstrap differs');};
const verifyInputs=()=>{verifyCliInputs();controller.verify();appIcon.verify();guestArchive?.verify();for(const resource of updateResources)if(!read(resource.from,262144).equals(resource.bytes))throw Error('Native update installer input changed');factory?.assertSource();vendorBootstrap?.assertSource();if(trustPath&&!read(trustPath,16384).equals(trustBytes))throw Error('Public guest trust input changed');if(!read(entryPath,16384).equals(entryBytes)||!managed&&(!read(baselinePath,16384).equals(baselineBytes)||!read(exclusionsPath,262144).equals(exclusionsBytes)||!read(restoreManifest,16384).equals(restoreBytes)))throw Error('Reviewed public package inputs changed');if(!managed)verifyRestore(restorePath);};
const updateResources=['install-shared-host-controller.sh'].map(name=>{const from=path.join(repo,'scripts/deploy',name),bytes=read(from,262144);if(!bytes.equals(execFileSync('git',['-C',repo,'show',entry.sourceCommit+':scripts/deploy/'+name],{stdio:['ignore','pipe','ignore'],maxBuffer:262144})))throw Error('Native update installer differs from frozen source');assertPublicHostBytes(bytes);return{from,to:'host-update/'+name,bytes};});
const resources=context=>path.join(context.appOutDir,context.packager.appInfo.productFilename+'.app','Contents/Resources');
// Input custody may be private. Only the copied public resources become readable
// by every local owner before the app is signed and installed under /Applications.
const publicResourceModes=(root,normalize=false)=>{
 const rows=[['customer-host-entry.json',0o644],...cliResources.map(r=>[r.to,0o644]),...(!managed?[
  ['cli-proxy-api/cli-proxy-api',0o755],['cli-proxy-api/LICENSE',0o644],
  ['customer-guest-baseline.json',0o644],['customer-fleet-public-keys.json',0o644],['customer-restore-image',0o755],
  ...(vendor?[['customer-vendor-bootstrap',0o755],['customer-vendor-bootstrap.json',0o644]]:[]),
  ...(trustPath?[['customer-guest-release-trust.json',0o644]]:[]),...(guestArchive?[[guestArchiveResource,0o644]]:[])]:[])];
 for(const [leaf,mode]of rows){const file=path.join(root,leaf),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const before=fs.fstatSync(fd,{bigint:true});
   if(!before.isFile()||before.nlink!==1n||before.uid!==BigInt(process.getuid())||fs.realpathSync(file)!==file)throw Error('Original copied public resource required');
   const named=fs.lstatSync(file,{bigint:true});if(named.dev!==before.dev||named.ino!==before.ino)throw Error('Copied public resource changed');
   if(normalize)fs.fchmodSync(fd,mode);
   const after=fs.fstatSync(fd,{bigint:true}),current=fs.lstatSync(file,{bigint:true});
   if(after.dev!==before.dev||after.ino!==before.ino||after.size!==before.size||after.nlink!==1n||after.uid!==before.uid||after.mtimeNs!==before.mtimeNs||
      (after.mode&0o7777n)!==BigInt(mode)||current.dev!==after.dev||current.ino!==after.ino||current.mode!==after.mode)throw Error('Public app resource permissions differ');
  }finally{fs.closeSync(fd);}}
};
const verifyCopied=root=>{verifyCliCopied(root);require('../../scripts/deploy/macos-app-display-name.cjs').assertMacAppHelperLookup(path.dirname(path.dirname(root)));appIcon.verifyCopied(path.dirname(path.dirname(root)));publicResourceModes(root);if(oauthDirectory){verifyOAuth(oauthDirectory,false,true);verifyOAuth(path.join(root,'cli-proxy-api'));}for(const resource of updateResources)if(!read(path.join(root,resource.to),262144).equals(resource.bytes))throw Error('Packaged native update installer differs');if(managed){if(hasBundledGuest(root))throw Error('Managed existing-VM package contains a guest archive');for(const leaf of ['customer-mac-factory.json','customer-tart-channel','customer-mac-vnc-client','customer-guest-desktop-observer','customer-tart-lifetime','customer-restore-image','customer-vendor-bootstrap','customer-vendor-bootstrap.json','customer-guest-baseline.json','customer-fleet-public-keys.json','customer-guest-release-trust.json','customer-cli-bootstrap.zip','customer-cli-bootstrap.json',guestArchiveResource])if(fs.existsSync(path.join(root,leaf)))throw Error('Managed existing-VM package contains fresh setup resources');}if(!managed){factory?.verifyCopied(root);vendorBootstrap?.verifyCopied(root);if(vendor&&fs.existsSync(path.join(root,'customer-mac-factory.json'))||!vendor&&['customer-vendor-bootstrap','customer-vendor-bootstrap.json'].some(leaf=>fs.existsSync(path.join(root,leaf))))throw Error('Customer setup modes cannot mix resources');verifyRestore(path.join(root,'customer-restore-image'));if(guestArchive){guestArchive.verifyCopied(path.join(root,guestArchiveResource));assertHostTreeBudget(path.dirname(path.dirname(root)));}else if(hasBundledGuest(root))throw Error('Unbound bundled guest runtime archive');}
 for(const [name,bytes]of [['customer-host-entry.json',entryBytes],...(!managed?[['customer-guest-baseline.json',baselineBytes],['customer-fleet-public-keys.json',exclusionsBytes]]:[]),...(trustBytes?[['customer-guest-release-trust.json',trustBytes]]:[])]){const copied=read(path.join(root,name),262144);if(!copied.equals(bytes))throw Error('Packaged public controller resource differs');assertPublicHostBytes(copied);}
 verifyAsar(path.join(root,'app.asar'),controller,controllerRequire('@electron/asar'));};
module.exports={appId:'ai.aglit.desktop',productName:'Aglit AI',executableName:'Aglit AI',copyright:defaults.copyright,forceCodeSigning:true,asar:true,asarUnpack:[],
 extraMetadata:{version:entry.version},directories:{app:controller.app,output},files:['!node_modules{,/**/*}',{from:controller.app,to:'.',filter:controller.manifest.files.map(row=>row.path)}],
 mac:{icon:defaults.mac.icon,target:defaults.mac.target,category:defaults.mac.category,hardenedRuntime:true,gatekeeperAssess:false,notarize:false,
  entitlements:path.join(__dirname,'resources/entitlements.customer-controller.plist'),entitlementsInherit:path.join(__dirname,'resources/entitlements.customer-controller.plist'),
  extendInfo:{CFBundleName:'Aglit AI',CFBundleDisplayName:'Aglit AI',CFBundleDevelopmentRegion:'en',LSUIElement:false,NSLocalNetworkUsageDescription:'Aglit connects to your mini computer on this Mac.'},
  sign:async options=>{if(!options||options.platform!=='darwin'||typeof options.app!=='string'||!path.isAbsolute(options.app))throw Error('Complete controller signing options required');
   const root=path.join(fs.realpathSync(options.app),'Contents/Resources');verifyInputs();verifyCopied(root);const inherited=managed?options.ignore:(vendor?vendorBootstrap:factory).signingIgnore(root,options.ignore),fixed=path.join(root,'customer-restore-image');
   const builder=createRequire(controllerRequire.resolve('electron-builder/package.json'));
   const keychain=require('../../scripts/deploy/macos-signing-keychain.cjs').prepareManagedMacSigningKeychain();
   await measure('app-sign',()=>builder('app-builder-lib/out/codeSign/macCodeSign').sign({...options,...(keychain?{keychain}:{}),...(managed?{}:{preEmbedProvisioningProfile:false,ignore:file=>path.resolve(file)===fixed||inherited(file)})}));verifyCopied(root);}},
 beforePack:async context=>{if(context.packager.appInfo.version!==entry.version||context.packager.appInfo.productName!=='Aglit AI'||context.packager.appInfo.productFilename!=='Aglit AI')throw Error('Packaged Host version differs');verifyInputs();await appIcon.verifyResolved(context.packager);if(oauthDirectory)verifyOAuth(oauthDirectory,false,true);},afterPack:async context=>{verifyInputs();const root=resources(context);require('../../scripts/deploy/macos-app-display-name.cjs').localizeMacAppDisplayName(path.dirname(path.dirname(root)));publicResourceModes(root,true);verifyCopied(root);},
 afterSign:async context=>{const root=resources(context);verifyCopied(root);if(oauthDirectory)verifyOAuth(path.join(root,'cli-proxy-api'),true);const profile=process.env.APPLE_NOTARY_PROFILE;
  if(typeof profile!=='string'||! /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(profile))throw Error('Existing public Keychain notary profile required');
  const appPath=path.dirname(path.dirname(root)),notary=controllerRequire('@electron/notarize');if(typeof notary.notarize!=='function')throw Error('Pinned notarization helper unavailable');
  require('../../scripts/deploy/macos-signing-keychain.cjs').prepareManagedMacSigningKeychain();
  await measure('app-notarize',()=>notary.notarize({appPath,tool:'notarytool',keychainProfile:profile}));command('/usr/bin/xcrun',['stapler','validate',appPath]);command('/usr/sbin/spctl',['--assess','--type','execute',appPath],120000);verifyCopied(root);},
 extraResources:[...cliResources.map(({from,to})=>({from,to})),...(oauthDirectory?['cli-proxy-api','LICENSE'].map(name=>({from:path.join(oauthDirectory,name),to:'cli-proxy-api/'+name})):[]),...updateResources.map(({from,to})=>({from,to})),...(factory?.resources??[]),...(vendorBootstrap?.resources??[]),...(guestArchive?[{from:guestArchive.file,to:guestArchiveResource}]:[]),...trustResources,{from:entryPath,to:'customer-host-entry.json'},...(!managed?[{from:baselinePath,to:'customer-guest-baseline.json'},
  {from:restorePath,to:'customer-restore-image'},{from:exclusionsPath,to:'customer-fleet-public-keys.json'}]:[]),
  {from:path.join(__dirname,'resources/PrivacyInfo.xcprivacy'),to:'PrivacyInfo.xcprivacy'}]};
