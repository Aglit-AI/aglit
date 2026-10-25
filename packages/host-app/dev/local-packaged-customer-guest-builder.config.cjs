'use strict';
// Local development producer only; the production Agle-only config is unchanged.
const path=require('node:path'),fs=require('node:fs'),{createRequire}=require('node:module');
const producer=require('./local-packaged-customer-guest.cjs');
const state=producer.readState(process.env.AGLIT_LOCAL_PACKAGED_GUEST_BUILD_STATE),root=path.resolve(__dirname,'../../..'),desktop=path.join(root,'packages/desktop-app');
const native=require('../../../scripts/deploy/customer-mac-native-guest.cjs'),location=producer.paths(state.input);
if(process.env.NODE_ENV!=='production'||process.env.AGLIT_GITHUB_RELEASE!=='1'||process.env.AGLIT_GITHUB_RELEASE_PACKAGE!=='desktop-app'||process.env.AGLIT_RELEASE_DIR!==location.output||['SKIP_CODE_SIGNING','APPLE_SKIP_NOTARIZE','AGLIT_FAST_PACK','AGLIT_MANAGED_PLAIN_FILES'].some(key=>process.env[key]))throw Error('Local signed production-entry guest required');
const config=require(path.join(desktop,'electron-builder.config.cjs'));
const own=createRequire(path.join(desktop,'package.json')),builder=createRequire(own.resolve('electron-builder/package.json'));
const signing=builder('app-builder-lib/out/codeSign/macCodeSign');
const before=typeof config.beforePack==='function'?config.beforePack:require(path.resolve(desktop,config.beforePack));
const after=typeof config.afterPack==='function'?config.afterPack:require(path.resolve(desktop,config.afterPack));
const signed=typeof config.afterSign==='function'?config.afterSign:require(path.resolve(desktop,config.afterSign));
const gitRoot=path.join(desktop,'dist-electron/runtime/git'),git=native.portable(gitRoot,state.gitManifestSha256),fleet=native.publicFleet();
const verify=()=>{producer.frozen(state.sourceCommit);git.assertCurrent();fleet.assertCurrent();if(!fs.readFileSync(location.fleet).equals(fleet.bytes))throw Error('Original public fleet exclusions required');};
const app=context=>path.join(context.appOutDir,context.packager.appInfo.productFilename+'.app');
process.once('exit',()=>{git.close();fleet.close();});
module.exports={...config,forceCodeSigning:true,extraResources:[...(config.extraResources||[]),{from:location.fleet,to:'customer-fleet-public-keys.json'}],
 mac:{...config.mac,identity:'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)',target:[{target:'dir',arch:['arm64']}],sign:async options=>{
  verify();native.verifyCopiedGit(options.app,state.gitManifestSha256);native.verifyCopiedFleet(options.app);
  await signing.sign({...options,preEmbedProvisioningProfile:false,ignore:native.signingIgnore(native.resources(options.app),options.ignore)});
  native.verifyCopiedGit(options.app,state.gitManifestSha256);verify();
 }},beforePack:async context=>{verify();await before(context);verify();},afterPack:async context=>{verify();await after(context);native.verifyCopiedGit(app(context),state.gitManifestSha256);native.verifyCopiedFleet(app(context));verify();},
 afterSign:async context=>{await signed(context);require(path.join(desktop,'scripts/utils/seal-mac-native-provenance')).sealMacNativeProvenance(app(context),path.join(desktop,'entitlements.mac.plist'),process.env.CSC_KEYCHAIN);native.buildArchiveInfo(app(context),state.sourceCommit);verify();}};
