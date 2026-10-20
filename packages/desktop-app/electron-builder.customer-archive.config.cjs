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
const verifyInputs=()=>{outputAdmission.assertCurrent();native.frozen(source);git.assertCurrent();fleet.assertCurrent();const staged=native.held(fleetPath,262144);try{if(!staged.bytes.equals(fleet.bytes))throw Error('Public guest exclusions changed');staged.assertCurrent();}finally{staged.close();}};
const app=context=>path.join(context.appOutDir,context.packager.appInfo.productFilename+'.app');
const before=require('./scripts/before-pack.js'),after=require('./scripts/after-pack.js');
const {sealMacNativeProvenance}=require('./scripts/utils/seal-mac-native-provenance');
const desktopRequire=createRequire(path.join(__dirname,'package.json'));
const builderRequire=createRequire(desktopRequire.resolve('electron-builder/package.json'));
if(desktopRequire('electron-builder/package.json').version!=='26.15.3'||builderRequire('app-builder-lib/package.json').version!=='26.15.3')throw Error('Lock-pinned native Mac builder required');
const signing=builderRequire('app-builder-lib/out/codeSign/macCodeSign');
const signingRequire=createRequire(builderRequire.resolve('app-builder-lib/out/codeSign/macCodeSign'));
if(signingRequire('@electron/osx-sign/package.json').version!=='1.3.3'||typeof signing.sign!=='function')throw Error('Reviewed osx-sign function-ignore API required');
module.exports={...config,extraMetadata:{...(config.extraMetadata||{}),author:'Aglit AI'},forceCodeSigning:true,extraResources:[...(config.extraResources||[]),{from:fleetPath,to:'customer-fleet-public-keys.json'}],mac:{...config.mac,target:[{target:'zip',arch:['arm64']}],sign:async options=>{
 if(!options||options.platform!=='darwin'||typeof options.app!=='string'||!path.isAbsolute(options.app))throw Error('Actual native guest App signing options required');
 verifyInputs();native.verifyCopiedGit(options.app,expected);native.verifyCopiedFleet(options.app);
 await signing.sign({...options,ignore:native.signingIgnore(native.resources(options.app),options.ignore)});
 native.verifyCopiedGit(options.app,expected);native.verifyCopiedFleet(options.app);verifyInputs();
}},beforePack:async context=>{verifyInputs();await before(context);verifyInputs();},afterPack:async context=>{verifyInputs();await after(context);native.verifyCopiedGit(app(context),expected);native.verifyCopiedFleet(app(context));verifyInputs();},afterSign:async context=>{
 verifyInputs();native.verifyCopiedGit(app(context),expected);
 // Bind final capture-helper bytes and re-seal only the outer App. This guest
 // baseline never submits notarytool; the separate host controller does that.
 sealMacNativeProvenance(app(context),path.join(__dirname,'entitlements.mac.plist'),process.env.CSC_KEYCHAIN);
 native.verifyCopiedGit(app(context),expected);native.buildArchiveInfo(app(context),source);verifyInputs();
}};
