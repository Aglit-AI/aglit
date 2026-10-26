'use strict';
// A separate MAS package. Do not load the Developer ID/DMG configuration: its
// updater, Tart resources, notarization and provisioning rules do not apply.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
const repo=path.resolve(__dirname,'../..'),taskRequire=createRequire(path.join(__dirname,'package.json'));
const resolveOwn=name=>{const file=fs.realpathSync(taskRequire.resolve(name)),relative=path.relative(repo,file);if(relative.startsWith('..')||path.isAbsolute(relative)||!relative.split(path.sep).includes('node_modules'))throw Error('Own task MAS dependency installation required');return file;};
const own=name=>{resolveOwn(name);return taskRequire(name);};own.resolve=resolveOwn;
const {admit,read,verifyAsar}=require('../../scripts/deploy/customer-controller-package.cjs');
const {validate}=require('../../scripts/deploy/package-customer-mac.cjs');
const {localizeMacAppDisplayName,assertMacAppHelperLookup}=require('../../scripts/deploy/macos-app-display-name.cjs');
const {assertPublicHostBytes}=require('../../scripts/deploy/host-release-privacy.cjs');
const {oauthProxyLibraryRelease,checkOAuthProxyExecutable}=require('../host-setup-shared/src/contracts/oauth-proxy-release.cjs');
const mode=process.env.AGLIT_MAC_STORE_MODE||'development',team='JXF6MR68Q8',bundle='ai.aglit.desktop.store';
// A development number is not an App Store upload reservation. Distribution
// publication separately requires the canonical upload intent for this sequence.
const buildNumber=process.env.AGLIT_MAC_STORE_BUILD_NUMBER;
if(typeof buildNumber!=='string'||! /^[1-9][0-9]{0,3}$/.test(buildNumber))throw Error('Explicit Apple-valid MAS build number required');
if(process.env.NODE_PATH||process.platform!=='darwin'||process.arch!=='arm64'||process.env.NODE_ENV!=='production'||!['development','distribution'].includes(mode)||
  ['CSC_LINK','CSC_KEY_PASSWORD','SKIP_CODE_SIGNING','APPLE_SKIP_NOTARIZE'].some(key=>process.env[key])||process.env.CSC_IDENTITY_AUTO_DISCOVERY==='false')throw Error('Keychain-signed native MAS packaging required');
if(own('electron-builder/package.json').version!=='26.15.3')throw Error('Pinned MAS builder required');
const input=name=>{const value=process.env[name];if(typeof value!=='string'||!path.isAbsolute(value)||path.resolve(value)!==value)throw Error('Absolute reviewed MAS input required: '+name);return value;};
const entryPath=input('AGLIT_CUSTOMER_ENTRY_MANIFEST'),entryBytes=read(entryPath,16384);
const entry=validate(require('../../scripts/deploy/customer-controller-mac-store-entry.schema.json'),JSON.parse(entryBytes));
const controller=admit(input('AGLIT_CUSTOMER_CONTROLLER_BUILD'),entry.sourceCommit,repo);
if(controller.manifest.version!==entry.version)throw Error('Frozen MAS controller version differs');
const runtime=require('../../scripts/deploy/build-mac-store-runtime.cjs').admit(input('AGLIT_MAC_STORE_RUNTIME_MANIFEST'),entry.sourceCommit);
if(!entryBytes.equals(read(runtime.entryManifestPath,16384)))throw Error('One exact source-generated MAS entry required');
if(runtime.manifest.version!==entry.version)throw Error('Frozen MAS engine version differs');
process.once('exit',()=>runtime.close());
const icon=require('../../scripts/deploy/customer-macos-app-icon.cjs').admitMacAppIcon(repo,entry.sourceCommit);
const profile=input('AGLIT_MAC_STORE_PROFILE'),profileBytes=read(profile,1048576);
const decoded=execFileSync('/usr/bin/security',['cms','-D','-i',profile],{stdio:['ignore','pipe','pipe'],maxBuffer:2097152});
const profileInfo=JSON.parse(execFileSync('/usr/bin/python3',['-c',
  'import sys,plistlib,json,hashlib,datetime;p=plistlib.loads(sys.stdin.buffer.read());print(json.dumps({"team":p.get("TeamIdentifier"),"app":p.get("Entitlements",{}).get("com.apple.application-identifier"),"expires":p["ExpirationDate"].replace(tzinfo=datetime.timezone.utc).timestamp(),"devices":bool(p.get("ProvisionedDevices")),"certificates":[hashlib.sha1(x).hexdigest().upper() for x in p.get("DeveloperCertificates",[])]}))'],{input:decoded,stdio:['pipe','pipe','pipe'],maxBuffer:16384}));
if(JSON.stringify(profileInfo.team)!==JSON.stringify([team])||profileInfo.app!==team+'.'+bundle||profileInfo.expires*1000<=Date.now()||
  profileInfo.devices!==(mode==='development')||profileInfo.certificates.length!==1||! /^[A-F0-9]{40}$/.test(profileInfo.certificates[0]))throw Error('Exact current-team MAS provisioning profile required');
const identity=profileInfo.certificates[0];
function admitInstaller(sha1){
  if(typeof sha1!=='string'||! /^[A-F0-9]{40}$/.test(sha1))throw Error('Exact approved MAS installer identity required');
  const name='3rd Party Mac Developer Installer',valid=execFileSync('/usr/bin/security',['find-identity','-v'],{stdio:['ignore','pipe','pipe'],maxBuffer:65536}).toString('utf8');
  const candidates=[...new Set(valid.split('\n').filter(line=>line.includes('\"'+name+': ')&&line.endsWith('('+team+')\"')).map(line=>/([A-F0-9]{40}) \"/.exec(line)?.[1]))];
  if(candidates.length!==1||candidates[0]!==sha1)throw Error('One exact valid current-team MAS installer key required');
  const pem=execFileSync('/usr/bin/security',['find-certificate','-a','-c',name,'-p'],{stdio:['ignore','pipe','pipe'],maxBuffer:262144}).toString('utf8');
  const certificates=[...new Map((pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)||[]).map(text=>new crypto.X509Certificate(text)).filter(cert=>cert.fingerprint.replaceAll(':','')===sha1).map(cert=>[cert.fingerprint256,cert])).values()];
  if(certificates.length!==1)throw Error('Exact MAS installer certificate required');
  const cert=certificates[0],subject=Object.fromEntries(cert.subject.split('\n').map(line=>{const at=line.indexOf('=');return[line.slice(0,at),line.slice(at+1)];}));
  if(subject.OU!==team||!subject.CN?.startsWith(name+': ')||!subject.CN.endsWith('('+team+')')||Date.parse(cert.validTo)<=Date.now())throw Error('Current-team MAS installer certificate required');
  return Object.freeze({sha1,sha256:cert.fingerprint256.replaceAll(':',''),name:subject.CN});
}
const installer=mode==='distribution'?admitInstaller(process.env.AGLIT_MAC_STORE_INSTALLER_IDENTITY):null;
const identities=execFileSync('/usr/bin/security',['find-identity','-v','-p','codesigning'],{stdio:['ignore','pipe','pipe'],maxBuffer:65536}).toString('utf8');
if(!identities.includes(identity))throw Error('Provisioned MAS signing identity is absent from this Keychain');
const output=input('AGLIT_CUSTOMER_OUTPUT_DIR'),parent=fs.lstatSync(path.dirname(output));
if(fs.existsSync(output)||!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid()||(parent.mode&0o077)||fs.realpathSync(path.dirname(output))!==path.dirname(output))throw Error('New private task-owned MAS output required');
const publicInputs=[
  ['customer-host-entry.json',entryPath,entryBytes],
  ['customer-guest-baseline.json',input('AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST')],
  ['customer-fleet-public-keys.json',input('AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS')],
  ...(process.env.AGLIT_CUSTOMER_GUEST_RELEASE_TRUST?[['customer-guest-release-trust.json',input('AGLIT_CUSTOMER_GUEST_RELEASE_TRUST')]]:[]),
  ['PrivacyInfo.xcprivacy',path.join(__dirname,'resources/PrivacyInfo.xcprivacy')],
].map(([to,from,bytes])=>({to,from,bytes:bytes||read(from,262144)}));
for(const resource of publicInputs)assertPublicHostBytes(resource.bytes);
const baseline=require(path.join(controller.app,'controller/baseline-admission.cjs'));
const currentBaseline=baseline.parseCustomerGuestBaseline(JSON.parse(publicInputs.find(row=>row.to==='customer-guest-baseline.json').bytes));
const developmentGuestDirectory=process.env.AGLIT_MAC_STORE_DEVELOPMENT_GUEST_RESOURCES;
const developmentGuest=developmentGuestDirectory===undefined?null:require('../../scripts/deploy/customer-mac-store-development-guest.cjs').admit(input('AGLIT_MAC_STORE_DEVELOPMENT_GUEST_RESOURCES'),mode);
if(developmentGuest)process.once('exit',()=>developmentGuest.close());
const catalog=require('../host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.cjs');
const admittedCatalog=catalog.parseCatalog(require('../host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.json'),baseline.parseCustomerGuestBaseline);
if(!catalog.includesBaseline(admittedCatalog,currentBaseline))throw Error('Current MAS guest baseline must be retained in its source-owned catalog');
const trust=publicInputs.find(row=>row.to==='customer-guest-release-trust.json');
if(trust)baseline.parseCustomerGuestReleaseTrust(JSON.parse(trust.bytes));
const fleet=JSON.parse(publicInputs.find(row=>row.to==='customer-fleet-public-keys.json').bytes);
if(!fleet||Object.keys(fleet).sort().join(',')!=='kind,publicKeys'||fleet.kind!=='aglit-fleet-public-key-exclusions-v1'||!Array.isArray(fleet.publicKeys)||fleet.publicKeys.length<1||fleet.publicKeys.length>100||new Set(fleet.publicKeys).size!==fleet.publicKeys.length)throw Error('Public fleet exclusions required');
for(const key of fleet.publicKeys)if(typeof key!=='string'||key.length>16384||crypto.createPublicKey(key).asymmetricKeyType!=='rsa')throw Error('Public RSA exclusions required');
const oauth=input('AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY'),oauthExecutable=path.join(oauth,'cli-proxy-api'),oauthLicense=path.join(oauth,'LICENSE');
const oauthBytes=read(oauthExecutable,268435456),licenseBytes=read(oauthLicense,65536);
if(checkOAuthProxyExecutable(oauthBytes,'darwin-arm64')!=='vendor'||crypto.createHash('sha256').update(licenseBytes).digest('hex')!==oauthProxyLibraryRelease.licenseSha256)throw Error('Pinned public OAuth library required');
const oauthResources=[{from:oauthExecutable,to:'cli-proxy-api/cli-proxy-api'},{from:oauthLicense,to:'cli-proxy-api/LICENSE'}];
const entitlements=path.join(__dirname,'resources/entitlements.mac-store.plist'),inherit=path.join(__dirname,'resources/entitlements.mac-store-inherit.plist'),engine=path.join(__dirname,'resources/entitlements.mac-store-engine.plist');
const command=(args)=>execFileSync('/usr/bin/codesign',args,{stdio:['ignore','pipe','pipe'],maxBuffer:262144});
const assertInputs=()=>{controller.verify();runtime.verify();icon.verify();developmentGuest?.verify();if(!read(profile,1048576).equals(profileBytes)||!read(oauthExecutable,268435456).equals(oauthBytes)||!read(oauthLicense,65536).equals(licenseBytes))throw Error('Original MAS inputs changed');for(const resource of publicInputs)if(!read(resource.from,262144).equals(resource.bytes))throw Error('Original public MAS resource changed');};
function verifyVersions(appPath){
  const info=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',path.join(appPath,'Contents/Info.plist')],{stdio:['ignore','pipe','pipe'],maxBuffer:1048576}));
  if(info.CFBundleVersion!==buildNumber||info.CFBundleShortVersionString!==entry.version)throw Error('MAS native marketing/build versions differ from frozen inputs');
}
const resources=context=>path.join(context.appOutDir,context.packager.appInfo.productFilename+'.app','Contents/Resources');
function copied(root){
  runtime.verifyCopied(root);for(const resource of publicInputs)if(!read(path.join(root,resource.to),262144).equals(resource.bytes))throw Error('Copied public MAS resource differs');
  developmentGuest?.verifyCopied(root);
  if(!read(path.join(root,'cli-proxy-api/LICENSE'),65536).equals(licenseBytes)||!['vendor','publisher-required'].includes(checkOAuthProxyExecutable(read(path.join(root,'cli-proxy-api/cli-proxy-api'),268435456),'darwin-arm64')))throw Error('Copied MAS OAuth library differs');
  for(const name of ['customer-tart-channel','customer-tart-lifetime','customer-mac-vnc-client','customer-restore-image','customer-vendor-bootstrap','host-update','app-update.yml'])if(fs.existsSync(path.join(root,name)))throw Error('Non-MAS runtime resource in Store package');
  verifyAsar(path.join(root,'app.asar'),controller,own('@electron/asar'));
}
// Builder reuses this qualifier for its separate Installer lookup; the custom
// app signer below always uses the exact profile certificate fingerprint.
const signing={identity:mode==='distribution'?team:identity,provisioningProfile:profile,entitlements,entitlementsInherit:inherit,preAutoEntitlements:false,hardenedRuntime:false,gatekeeperAssess:false,notarize:false,
  sign:async options=>{
    if(options.platform!=='mas'||!path.isAbsolute(options.app))throw Error('Actual MAS signing context required');
    const root=path.join(fs.realpathSync(options.app),'Contents/Resources');assertInputs();copied(root);
    const builder=createRequire(own.resolve('electron-builder/package.json'));
    const signingRequire=createRequire(builder.resolve('app-builder-lib/package.json'));
    if(signingRequire('@electron/osx-sign/package.json').version!=='1.3.3')throw Error('Pinned MAS signer required');
    const osxSign=signingRequire('@electron/osx-sign');
    await osxSign.signAsync({...options,identity,platform:'mas',type:mode,version:'43.4.1',provisioningProfile:profile,preAutoEntitlements:false,entitlements,entitlementsInherit:inherit,
      optionsForFile:file=>({entitlements:path.resolve(file)===path.join(root,'store-vm-engine')?engine:path.resolve(file)===path.resolve(options.app)?entitlements:inherit,
        hardenedRuntime:false,...(mode==='development'?{timestamp:'none'}:{}),
        ...(path.resolve(file)===path.join(root,'store-vm-engine')?{additionalArguments:['--identifier',bundle+'.vm-engine']}:
          path.resolve(file)===path.join(root,'cli-proxy-api/cli-proxy-api')?{additionalArguments:['--identifier',bundle+'.oauth-library']}:{})})});
    copied(root);
  }};
module.exports={appId:bundle,productName:'Aglit',executableName:'Aglit',buildVersion:buildNumber,electronVersion:'43.4.1',forceCodeSigning:true,asar:true,asarUnpack:[],publish:null,
  extraMetadata:{version:entry.version},directories:{app:controller.app,output},files:[{from:controller.app,to:'.',filter:controller.manifest.files.map(row=>row.path)}],
  mac:{target:[{target:mode==='development'?'mas-dev':'mas',arch:['arm64']}],category:'public.app-category.productivity',icon:path.join(repo,'assets/icons/icon.icns'),minimumSystemVersion:'14.0',bundleVersion:buildNumber,bundleShortVersion:entry.version,
    extendInfo:{CFBundleName:'Aglit Mini Computer',CFBundleDisplayName:'Aglit Mini Computer',CFBundleDevelopmentRegion:'en',ElectronTeamID:team,LSUIElement:false}},
  mas:{...signing,type:'distribution'},masDev:{...signing,type:'development',timestamp:'none'},
  beforeBuild:async options=>{
    if(options.appDir!==controller.app||options.electronVersion!=='43.4.1'||options.platform?.nodeName!=='darwin'||options.arch!=='arm64')throw Error('Admitted thin MAS controller build required');
    assertInputs();return false; // Native resources and the dependency-free controller are already source-admitted.
  },
  beforePack:async context=>{assertInputs();if(context.packager.appInfo.version!==entry.version||context.packager.appInfo.productName!=='Aglit'||context.packager.appInfo.buildVersion!==buildNumber)throw Error('MAS app metadata differs');await icon.verifyResolved(context.packager);},
  afterPack:async context=>{
    const root=resources(context);for(const resource of [...runtime.resources,...publicInputs,...oauthResources,...(developmentGuest?.resources??[])])fs.chmodSync(path.join(root,resource.to),resource.to==='store-vm-engine'||resource.to==='cli-proxy-api/cli-proxy-api'?0o755:0o644);
    assertInputs();copied(root);
    const appPath=path.resolve(root,'../..');verifyVersions(appPath);assertMacAppHelperLookup(appPath,'mac-app-store');localizeMacAppDisplayName(appPath,'mac-app-store');
  },
  afterSign:async context=>{
    const root=resources(context),appPath=path.resolve(root,'../..');assertInputs();copied(root);verifyVersions(appPath);
    command(['--verify','--deep','--strict','-R','=anchor apple generic and identifier "'+bundle+'" and certificate leaf[subject.OU] = "'+team+'"',appPath]);
    if(developmentGuest)command(['--verify','--strict','-R','=anchor apple generic and identifier "'+bundle+'" and certificate leaf[subject.OU] = "'+team+'" and certificate leaf[field.1.2.840.113635.100.6.1.2] exists',appPath]);
    command(['--verify','--strict','-R','=anchor apple generic and identifier "'+bundle+'.vm-engine" and certificate leaf[subject.OU] = "'+team+'"',path.join(root,'store-vm-engine')]);
    command(['--verify','--strict','-R','=anchor apple generic and identifier "'+bundle+'.oauth-library" and certificate leaf[subject.OU] = "'+team+'"',path.join(root,'cli-proxy-api/cli-proxy-api')]);
    if(!read(path.join(appPath,'Contents/embedded.provisionprofile'),1048576).equals(profileBytes))throw Error('Embedded MAS provisioning differs');
    icon.verifyCopied(appPath);
  },
  artifactBuildCompleted:async event=>{
    if(mode!=='distribution'||!event.file?.endsWith('.pkg'))return;
    const file=event.file,relative=path.relative(output,file),before=fs.lstatSync(file),stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.mode,s.uid,s.nlink].join(':');
    if(relative.startsWith('..')||path.isAbsolute(relative)||!before.isFile()||before.isSymbolicLink()||before.uid!==process.getuid()||before.nlink!==1||(before.mode&0o022)||fs.realpathSync(file)!==file)throw Error('Owned MAS installer package required');
    const report=execFileSync('/usr/sbin/pkgutil',['--check-signature',file],{stdio:['ignore','pipe','pipe'],maxBuffer:65536,env:{...process.env,LC_ALL:'C',LANG:'C'}}).toString('utf8');
    const leaf=/^\s*1\.\s+([^\n]+)$/m.exec(report)?.[1].trim(),fingerprint=/SHA256 Fingerprint:\s*((?:[A-Fa-f0-9]{2}[: \t\r\n]*){32})/.exec(report)?.[1].replace(/[^A-Fa-f0-9]/g,'').toUpperCase();
    if(!report.includes('Status: signed by a developer certificate issued by Apple for distribution')||leaf!==installer.name||fingerprint!==installer.sha256||stamp(fs.lstatSync(file))!==stamp(before))throw Error('MAS package does not match the exact approved installer identity');
  },
  extraResources:[...runtime.resources,...publicInputs.map(({from,to})=>({from,to})),...oauthResources,...(developmentGuest?.resources??[])]};
