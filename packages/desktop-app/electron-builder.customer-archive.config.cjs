'use strict';
// Archive-only native guest packaging. No retired Git update feed is selected.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {createRequire}=require('node:module');
const native=require('../../scripts/deploy/customer-mac-native-guest.cjs');
const config=require('./electron-builder.config.cjs');
native.original();
if(process.env.NODE_ENV!=='production'||process.env.AGLIT_GITHUB_RELEASE!=='1'||process.env.AGLIT_GITHUB_RELEASE_PACKAGE!=='desktop-app'||['SKIP_CODE_SIGNING','APPLE_SKIP_NOTARIZE','AGLIT_MANAGED_PLAIN_FILES','AGLIT_DESKTOP_DIST_SOURCE','AGLIT_FAST_PACK'].some(name=>(process.env[name]||'').trim())||(process.env.CSC_IDENTITY_AUTO_DISCOVERY||'').trim().toLowerCase()==='false'||(process.env.AGLIT_BUNDLE_RUNTIME_TOOLS||'').trim()==='0')throw Error('Full signed native Mac guest baseline required');
const source=process.env.AGLIT_DEPLOY_SOURCE_COMMIT;
native.frozen(source);
const output=config.directories?.output;
if(typeof output!=='string'||!path.isAbsolute(output)||!/^release\/customer-native-guest-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(path.relative(native.repo,output))||fs.existsSync(output))throw Error('New isolated native guest release output required');
if(process.env.AGLIT_CUSTOMER_RUNTIME_PUBLIC_ENROLLMENT||process.env.AGLIT_RUNTIME_RELEASE_FEED_URL)throw Error('Archive-only guest build cannot select a retired Git enrollment');
const gitRoot=path.join(__dirname,'dist-electron/runtime/git'),git=native.portable(gitRoot,process.env.AGLIT_CUSTOMER_NATIVE_GIT_MANIFEST_SHA256);
const expected=process.env.AGLIT_CUSTOMER_NATIVE_GIT_MANIFEST_SHA256;
const fleet=native.publicFleet(),fleetParent=path.join(__dirname,'.cache');
const outputAdmission=require('../../scripts/deploy/customer-native-output-admission.cjs').admit({repo:native.repo,output,sourceCommit:source});
process.once('exit',outputAdmission.close);
if(!fs.existsSync(fleetParent))fs.mkdirSync(fleetParent,{mode:0o700});native.directory(fleetParent);
const fleetStage=path.join(fleetParent,'customer-guest-public-fleet-'+randomUUID());fs.mkdirSync(fleetStage,{mode:0o700});
const fleetPath=path.join(fleetStage,'customer-fleet-public-keys.json');fs.writeFileSync(fleetPath,fleet.bytes,{flag:'wx',mode:0o400});
const verifyInputs=()=>{outputAdmission.assertCurrent();native.frozen(source);git.assertCurrent();fleet.assertCurrent();fseventsOriginal.assertCurrent();fseventsInput.assertCurrent();const staged=native.held(fleetPath,262144);try{if(!staged.bytes.equals(fleet.bytes))throw Error('Public guest exclusions changed');staged.assertCurrent();}finally{staged.close();}};
const app=context=>path.join(context.appOutDir,context.packager.appInfo.productFilename+'.app');
const before=require('./scripts/before-pack.js'),after=require('./scripts/after-pack.js');
const {sealMacNativeProvenance}=require('./scripts/utils/seal-mac-native-provenance');
const desktopRequire=createRequire(path.join(__dirname,'package.json'));
const builderRequire=createRequire(desktopRequire.resolve('electron-builder/package.json'));
if(desktopRequire('electron-builder/package.json').version!=='26.15.3'||builderRequire('app-builder-lib/package.json').version!=='26.15.3')throw Error('Lock-pinned native Mac builder required');
const signing=builderRequire('app-builder-lib/out/codeSign/macCodeSign');
const signingRequire=createRequire(builderRequire.resolve('app-builder-lib/out/codeSign/macCodeSign'));
if(signingRequire('@electron/osx-sign/package.json').version!=='1.3.3'||typeof signing.sign!=='function')throw Error('Reviewed osx-sign function-ignore API required');
// Prepare the one universal dependency as an ARM64 input before ASAR exists.
const {copyNativeBuildInput}=require('./scripts/utils/native-build-input-copy.cjs');
let fseventsPackage;
try{fseventsPackage=path.dirname(desktopRequire.resolve('fsevents/package.json'));}catch{
 fseventsPackage=path.join(native.repo,'node_modules/.pnpm/fsevents@2.3.3/node_modules/fsevents');
}
if(!fseventsPackage.startsWith(native.repo+path.sep)||fs.realpathSync(fseventsPackage)!==fseventsPackage)throw Error('Task-local frozen fsevents package required');
native.directory(fseventsPackage);
const fseventsMetadata=native.held(path.join(fseventsPackage,'package.json'),65536);
try{const value=JSON.parse(fseventsMetadata.bytes);if(value.name!=='fsevents'||value.version!=='2.3.3')throw Error('Frozen native dependency required');fseventsMetadata.assertCurrent();}finally{fseventsMetadata.close();}
const fseventsOriginal=native.held(path.join(fseventsPackage,'fsevents.node'),262144);
const sha=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');
if(fseventsOriginal.bytes.length!==163626||sha(fseventsOriginal.bytes)!=='40f2f51199e4f5fc46fa6b985fb3461bb63e6cd86c62bfa9bcee45ed4438d5fb')throw Error('Exact public universal dependency required');
const armBytes=fseventsOriginal.bytes.subarray(98304);
if(armBytes.length!==65322||sha(armBytes)!=='60ecfd7939025ecf4228a83ffa27d9fc671469a8749075cf0fad10f276ffb651')throw Error('Exact public ARM64 dependency slice required');
const fseventsStage=path.join(fleetStage,'fsevents');
if(!copyNativeBuildInput(fseventsPackage,fseventsStage,'package'))throw Error('Native dependency clone required');
const fseventsBinary=path.join(fseventsStage,'fsevents.node'),thinned=path.join(fleetStage,'fsevents-arm64.node');
native.command('/usr/bin/lipo',['-thin','arm64',fseventsBinary,'-output',thinned]);
const fseventsThin=native.held(thinned,262144);
try{if(!fseventsThin.bytes.equals(armBytes))throw Error('Native ARM64 projection changed public bytes');fseventsThin.assertCurrent();}finally{fseventsThin.close();}
fseventsOriginal.assertCurrent();fs.renameSync(thinned,fseventsBinary);
const fseventsInput=native.held(fseventsBinary,262144);
const unusedTargetRoots=[
 'node_modules/onnxruntime-node/bin/napi-v3/darwin/x64',
 'node_modules/@qwen-code/qwen-code/vendor/ripgrep/x64-darwin'];
// Keep exclusions in the first string set: later mappings normalize ahead of it.
const files=[...config.files],firstMapping=files.findIndex(entry=>typeof entry!=='string');
files.splice(firstMapping<0?files.length:firstMapping,0,
 '!**/node_modules/fsevents{,/**}',...unusedTargetRoots.map(root=>'!**/'+root+'{,/**}'));
files.push({from:fseventsStage,to:'node_modules/fsevents',filter:['**/*']});
const verifyCopiedFsevents=appPath=>{
 const resources=native.resources(appPath);
 const entries=builderRequire('@electron/asar').listPackage(path.join(resources,'app.asar'));
 for(const root of unusedTargetRoots){
  if(fs.existsSync(path.join(resources,'app.asar.unpacked',root))||entries.some(entry=>{const name=entry.replace(/^\/+/, '');return name===root||name.startsWith(root+'/');}))throw Error('Non-target native dependency was packaged');
 }
 const file=native.held(path.join(resources,'app.asar.unpacked/node_modules/fsevents/fsevents.node'),262144);
 try{if(!file.bytes.equals(armBytes))throw Error('Actual packaged ARM64 dependency required');file.assertCurrent();}finally{file.close();}
};
module.exports={...config,files,extraMetadata:{...(config.extraMetadata||{}),author:'Aglit AI'},forceCodeSigning:true,extraResources:[...(config.extraResources||[]),{from:fleetPath,to:'customer-fleet-public-keys.json'}],mac:{...config.mac,target:[{target:'zip',arch:['arm64']}],sign:async options=>{
 if(!options||options.platform!=='darwin'||typeof options.app!=='string'||!path.isAbsolute(options.app))throw Error('Actual native guest App signing options required');
 verifyInputs();native.verifyCopiedGit(options.app,expected);native.verifyCopiedFleet(options.app);
 // Match the canonical Developer ID signer: no automatic profile scan is needed.
 await signing.sign({...options,...(options.platform==='darwin'&&!options.provisioningProfile?{preEmbedProvisioningProfile:false}:{}),ignore:native.signingIgnore(native.resources(options.app),options.ignore)});
 native.verifyCopiedGit(options.app,expected);native.verifyCopiedFleet(options.app);verifyInputs();
}},beforePack:async context=>{verifyInputs();await before(context);verifyInputs();},afterPack:async context=>{verifyInputs();await after(context);native.verifyCopiedGit(app(context),expected);native.verifyCopiedFleet(app(context));verifyCopiedFsevents(app(context));verifyInputs();},afterSign:async context=>{
 verifyInputs();native.verifyCopiedGit(app(context),expected);
 // Bind final capture-helper bytes and re-seal only the outer App. This guest
 // baseline never submits notarytool; the separate host controller does that.
 sealMacNativeProvenance(app(context),path.join(__dirname,'entitlements.mac.plist'),process.env.CSC_KEYCHAIN);
 native.verifyCopiedGit(app(context),expected);native.buildArchiveInfo(app(context),source);verifyInputs();
}};
