'use strict';
// A separate MAS package. Do not load the Developer ID/DMG configuration: its
// updater, Tart resources, notarization and provisioning rules do not apply.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
const {toolchainRequire}=require('../../scripts/deploy/store-controller-toolchain.cjs');
const repo=path.resolve(__dirname,'../..'),taskRequire=toolchainRequire(repo);
const resolveOwn=name=>{const file=fs.realpathSync(taskRequire.resolve(name)),relative=path.relative(repo,file);if(relative.startsWith('..')||path.isAbsolute(relative)||!relative.split(path.sep).includes('node_modules'))throw Error('Own task MAS dependency installation required');return file;};
const own=name=>{resolveOwn(name);return taskRequire(name);};own.resolve=resolveOwn;
const {admit,read,verifyAsar}=require('../../scripts/deploy/customer-controller-package.cjs');
const {validate}=require('../../scripts/deploy/package-customer-mac.cjs');
const {localizeMacAppDisplayName,assertMacAppHelperLookup}=require('../../scripts/deploy/macos-app-display-name.cjs');
const {assertPublicHostBytes}=require('../../scripts/deploy/host-release-privacy.cjs');
const {oauthProxyLibraryRelease,checkOAuthProxyExecutable}=require('../host-setup-shared/src/contracts/oauth-proxy-release.cjs');
const {preparePublicPayload,assertPublicPayload}=require('./scripts/mac-store-public-payload.cjs');
const mode=process.env.AGLIT_MAC_STORE_MODE||'development',team='JXF6MR68Q8',bundle='ai.aglit.mobile';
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
const {admitInstallerIdentity,verifyPackage}=require('../../scripts/deploy/mac-app-store-artifact.cjs');
const installer=mode==='distribution'?admitInstallerIdentity(process.env.AGLIT_MAC_STORE_INSTALLER_IDENTITY):null;
const identities=execFileSync('/usr/bin/security',['find-identity','-v','-p','codesigning',...(process.env.CSC_KEYCHAIN?[process.env.CSC_KEYCHAIN]:[])],{stdio:['ignore','pipe','pipe'],maxBuffer:65536}).toString('utf8');
if(!identities.includes(identity))throw Error('Provisioned MAS signing identity is absent from this Keychain');
const output=input('AGLIT_CUSTOMER_OUTPUT_DIR'),parent=fs.lstatSync(path.dirname(output));
if(fs.existsSync(output)||!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid()||(parent.mode&0o077)||fs.realpathSync(path.dirname(output))!==path.dirname(output))throw Error('New private task-owned MAS output required');
const cliBootstrap=require('../../scripts/deploy/prepare-mini-computer-cli.cjs').prepareHostCliBootstrap(repo);
const publicResourceLimit=name=>name==='customer-cli-bootstrap.zip'?64*1024**2:262144;
const publicInputs=[
  ...cliBootstrap.resources.map(({to,from})=>[to,from]),
  ['customer-host-entry.json',entryPath,entryBytes],
  ['customer-guest-baseline.json',input('AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST')],
  ...(process.env.AGLIT_CUSTOMER_GUEST_RELEASE_TRUST?[['customer-guest-release-trust.json',input('AGLIT_CUSTOMER_GUEST_RELEASE_TRUST')]]:[]),
  ['PrivacyInfo.xcprivacy',path.join(__dirname,'resources/PrivacyInfo.mac-store.xcprivacy')],
].map(([to,from,bytes])=>({to,from,bytes:bytes||read(from,publicResourceLimit(to))}));
for(const resource of publicInputs)if(!cliBootstrap.verifiedResource(resource.to,resource.bytes))assertPublicHostBytes(resource.bytes);
const baseline=require(path.join(controller.app,'controller/baseline-admission.cjs'));
const currentBaseline=baseline.parseCustomerGuestBaseline(JSON.parse(publicInputs.find(row=>row.to==='customer-guest-baseline.json').bytes));
const developmentGuestDirectory=process.env.AGLIT_MAC_STORE_DEVELOPMENT_GUEST_RESOURCES;
const developmentGuest=developmentGuestDirectory===undefined?null:require('../../scripts/deploy/customer-mac-store-development-guest.cjs').admit(input('AGLIT_MAC_STORE_DEVELOPMENT_GUEST_RESOURCES'),mode);
if(developmentGuest)process.once('exit',()=>developmentGuest.close());
const developmentDesktopDirectory=process.env.AGLIT_MAC_STORE_DEVELOPMENT_DESKTOP_RUNTIME_RESOURCES;
const developmentDesktop=developmentDesktopDirectory===undefined?null:require('../../scripts/deploy/customer-mac-store-development-desktop.cjs').admit(input('AGLIT_MAC_STORE_DEVELOPMENT_DESKTOP_RUNTIME_RESOURCES'),mode);
if(developmentDesktop)process.once('exit',()=>developmentDesktop.close());
const catalog=require('../host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.cjs');
const admittedCatalog=catalog.parseCatalog(require('../host-setup-shared/src/contracts/customer-mac-store-baseline-catalog.json'),baseline.parseCustomerGuestBaseline);
if(!catalog.includesBaseline(admittedCatalog,currentBaseline))throw Error('Current MAS guest baseline must be retained in its source-owned catalog');
const trust=publicInputs.find(row=>row.to==='customer-guest-release-trust.json');
if(trust)baseline.parseCustomerGuestReleaseTrust(JSON.parse(trust.bytes));
const oauth=input('AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY'),oauthExecutable=path.join(oauth,'cli-proxy-api'),oauthLicense=path.join(oauth,'LICENSE');
const oauthBytes=read(oauthExecutable,268435456),licenseBytes=read(oauthLicense,65536);
if(checkOAuthProxyExecutable(oauthBytes,'darwin-arm64')!=='vendor'||crypto.createHash('sha256').update(licenseBytes).digest('hex')!==oauthProxyLibraryRelease.licenseSha256)throw Error('Pinned public OAuth library required');
const oauthResources=[{from:oauthExecutable,to:'cli-proxy-api/cli-proxy-api'},{from:oauthLicense,to:'cli-proxy-api/LICENSE'}];
const entitlements=path.join(__dirname,'resources/entitlements.mac-store.plist'),inherit=path.join(__dirname,'resources/entitlements.mac-store-inherit.plist'),engine=path.join(__dirname,'resources/entitlements.mac-store-engine.plist');
const command=(args)=>execFileSync('/usr/bin/codesign',args,{stdio:['ignore','pipe','pipe'],maxBuffer:262144});
const assertInputs=()=>{controller.verify();runtime.verify();icon.verify();developmentGuest?.verify();developmentDesktop?.verify();if(!read(profile,1048576).equals(profileBytes)||!read(oauthExecutable,268435456).equals(oauthBytes)||!read(oauthLicense,65536).equals(licenseBytes))throw Error('Original MAS inputs changed');for(const resource of publicInputs)if(!read(resource.from,publicResourceLimit(resource.to)).equals(resource.bytes))throw Error('Original public MAS resource changed');};
function verifyVersions(appPath){
  const info=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',path.join(appPath,'Contents/Info.plist')],{stdio:['ignore','pipe','pipe'],maxBuffer:1048576}));
  if(info.CFBundleVersion!==buildNumber||info.CFBundleShortVersionString!==entry.version)throw Error('MAS native marketing/build versions differ from frozen inputs');
}
const resources=context=>path.join(context.appOutDir,context.packager.appInfo.productFilename+'.app','Contents/Resources');
function copied(root){
  runtime.verifyCopied(root);for(const resource of publicInputs)if(!read(path.join(root,resource.to),publicResourceLimit(resource.to)).equals(resource.bytes))throw Error('Copied public MAS resource differs');
  developmentGuest?.verifyCopied(root);developmentDesktop?.verifyCopied(root);
  if(!read(path.join(root,'cli-proxy-api/LICENSE'),65536).equals(licenseBytes)||!['vendor','publisher-required'].includes(checkOAuthProxyExecutable(read(path.join(root,'cli-proxy-api/cli-proxy-api'),268435456),'darwin-arm64')))throw Error('Copied MAS OAuth library differs');
  for(const name of ['customer-tart-channel','customer-tart-lifetime','customer-mac-vnc-client','customer-restore-image','customer-vendor-bootstrap','host-update','app-update.yml'])if(fs.existsSync(path.join(root,name)))throw Error('Non-MAS runtime resource in Store package');
  verifyAsar(path.join(root,'app.asar'),controller,own('@electron/asar'));
}
// Builder reuses this qualifier for its separate Installer lookup; the custom
// app signer below always uses the exact profile certificate fingerprint.
const signing={identity:mode==='distribution'?team:identity,provisioningProfile:profile,entitlements,entitlementsInherit:inherit,preAutoEntitlements:false,hardenedRuntime:false,gatekeeperAssess:false,notarize:false,
  sign:async options=>{
    if(options.platform!=='mas'||options.app!==path.join(output,mode==='development'?'mas-dev-arm64':'mas-arm64','Aglit.app'))throw Error('Actual MAS signing context required');
    const root=path.join(fs.realpathSync(options.app),'Contents/Resources');assertInputs();copied(root);
    const builder=createRequire(own.resolve('electron-builder/package.json'));
    const signingRequire=createRequire(builder.resolve('app-builder-lib/package.json'));
    if(signingRequire('@electron/osx-sign/package.json').version!=='1.3.3')throw Error('Pinned MAS signer required');
    const osxSign=signingRequire('@electron/osx-sign');
    preparePublicPayload(options.app,profileBytes);
    if(mode==='distribution')require('../../scripts/deploy/mac-store-unlock-existing.cjs').unlockExisting(process.env.CSC_KEYCHAIN||options.keychain);
    const previousMask=process.umask(0o022);
    try{
    // The Electron framework signature seals these Chromium data resources.
    // osx-sign's binary-file heuristic would request a timestamp for each one.
    // The pinned signer follows the framework's Current and Resources symlinks.
    const frameworkResources=fs.realpathSync(path.join(options.app,'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources'));
    const electronData=/^(?:[A-Za-z0-9_-]+\.lproj\/locale\.pak|chrome_(?:100|200)_percent\.pak|resources\.pak|icudtl\.dat|MainMenu\.nib|v8_context_snapshot\.arm64\.bin)$/;
    const inheritedIgnores=[].concat(options.ignore || []);
    const ignore=file=>electronData.test(path.relative(frameworkResources,fs.realpathSync(file))) ||
      inheritedIgnores.some(rule=>typeof rule==='function'?rule(file):file.match(rule));
    const signApp=()=>osxSign.signAsync({...options,ignore,keychain:process.env.CSC_KEYCHAIN||options.keychain,identity,platform:'mas',type:mode,version:'43.4.1',provisioningProfile:profile,preAutoEntitlements:false,entitlements,entitlementsInherit:inherit,
      optionsForFile:file=>({entitlements:path.resolve(file)===path.join(root,'store-vm-engine')?engine:path.resolve(file)===path.resolve(options.app)?entitlements:inherit,
        hardenedRuntime:false,...(mode==='development'?{timestamp:'none'}:{}),
        ...(path.resolve(file)===path.join(root,'store-vm-engine')?{additionalArguments:['--identifier',bundle+'.vm-engine']}:
          path.resolve(file)===path.join(root,'cli-proxy-api/cli-proxy-api')?{additionalArguments:['--identifier',bundle+'.oauth-library']}:{})})});
    try {
      await signApp();
    } catch (error) {
      // A lost timestamp response can leave nested files signed. The pinned
      // signer uses --force and the final package still requires verification.
      if(mode!=='distribution'||!String(error.stderr||error.message).includes('A timestamp was expected but was not found.'))throw error;
      assertInputs();
      copied(root);
      console.warn('Retrying Mac Store app signing after a missing Apple timestamp');
      await signApp();
    }
    }finally{process.umask(previousMask);}
    assertPublicPayload(options.app);
    copied(root);
  }};
module.exports={appId:bundle,productName:'Aglit',executableName:'Aglit',buildVersion:buildNumber,electronVersion:'43.4.1',artifactName:'Aglit-${version}-${arch}.${ext}',forceCodeSigning:true,asar:true,asarUnpack:[],publish:null,
  extraMetadata:{version:entry.version},directories:{app:controller.app,output},files:[{from:controller.app,to:'.',filter:controller.manifest.files.map(row=>row.path)}],
  mac:{target:[{target:mode==='development'?'mas-dev':'mas',arch:['arm64']}],category:'public.app-category.productivity',icon:path.join(repo,'assets/icons/icon.icns'),minimumSystemVersion:'14.0',bundleVersion:buildNumber,bundleShortVersion:entry.version,
    extendInfo:{CFBundleName:'Aglit',CFBundleDisplayName:'Aglit',CFBundleDevelopmentRegion:'en',ElectronTeamID:team,LSUIElement:false,ITSAppUsesNonExemptEncryption:false,
      // Guest SSH to the user's own mini computer on the private vmnet; macOS denies it (EHOSTUNREACH) without this prompt text.
      NSLocalNetworkUsageDescription:'Aglit connects to your mini computer on this Mac.'}},
  mas:{...signing,type:'distribution'},masDev:{...signing,type:'development',timestamp:'none'},
  beforeBuild:async options=>{
    if(options.appDir!==controller.app||options.electronVersion!=='43.4.1'||options.platform?.nodeName!=='darwin'||options.arch!=='arm64')throw Error('Admitted thin MAS controller build required');
    assertInputs();return false; // Native resources and the dependency-free controller are already source-admitted.
  },
  beforePack:async context=>{assertInputs();if(context.packager.appInfo.version!==entry.version||context.packager.appInfo.productName!=='Aglit'||context.packager.appInfo.buildVersion!==buildNumber)throw Error('MAS app metadata differs');await icon.verifyResolved(context.packager);},
  afterPack:async context=>{
    const root=resources(context);for(const resource of [...runtime.resources,...publicInputs,...oauthResources,...(developmentGuest?.resources??[]),...(developmentDesktop?.resources??[])])fs.chmodSync(path.join(root,resource.to),resource.to==='store-vm-engine'||resource.to==='cli-proxy-api/cli-proxy-api'?0o755:0o644);
    assertInputs();copied(root);
    const appPath=path.resolve(root,'../..');verifyVersions(appPath);assertMacAppHelperLookup(appPath,'mac-app-store');localizeMacAppDisplayName(appPath,'mac-app-store');
  },
  afterSign:async context=>{
    const root=resources(context),appPath=path.resolve(root,'../..');assertInputs();copied(root);verifyVersions(appPath);
    command(['--verify','--deep','--strict','-R','=anchor apple generic and identifier "'+bundle+'" and certificate leaf[subject.OU] = "'+team+'"',appPath]);
    const signedEntitlements=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-','-'],{
      input:command(['--display','--entitlements',':-',appPath]),stdio:['pipe','pipe','pipe'],maxBuffer:262144}));
    if(signedEntitlements['com.apple.security.device.usb']!==true)throw Error('Sandbox Host USB entitlement required');
    if(developmentGuest)command(['--verify','--strict','-R','=anchor apple generic and identifier "'+bundle+'" and certificate leaf[subject.OU] = "'+team+'" and certificate leaf[field.1.2.840.113635.100.6.1.2] exists',appPath]);
    command(['--verify','--strict','-R','=anchor apple generic and identifier "'+bundle+'.vm-engine" and certificate leaf[subject.OU] = "'+team+'"',path.join(root,'store-vm-engine')]);
    command(['--verify','--strict','-R','=anchor apple generic and identifier "'+bundle+'.oauth-library" and certificate leaf[subject.OU] = "'+team+'"',path.join(root,'cli-proxy-api/cli-proxy-api')]);
    if(!read(path.join(appPath,'Contents/embedded.provisionprofile'),1048576).equals(profileBytes))throw Error('Embedded MAS provisioning differs');
    icon.verifyCopied(appPath);
    if(mode==='distribution')require('../../scripts/deploy/mac-store-unlock-existing.cjs').unlockExisting(process.env.CSC_KEYCHAIN);
  },
  artifactBuildCompleted:async event=>{
    if(mode!=='distribution'||!event.file?.endsWith('.pkg'))return;
    const relative=path.relative(output,event.file);
    if(relative.startsWith('..')||path.isAbsolute(relative))throw Error('Owned MAS installer package required');
    verifyPackage(event.file,installer);
  },
  extraResources:[...runtime.resources,...publicInputs.map(({from,to})=>({from,to})),...oauthResources,...(developmentGuest?.resources??[]),...(developmentDesktop?.resources??[])]};
