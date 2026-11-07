'use strict';
// Local development producer; no preconfigured device identity is packaged.
const path=require('node:path'),fs=require('node:fs'),{createRequire}=require('node:module');
const producer=require('./local-packaged-customer-guest.cjs');
const state=producer.readState(process.env.AGLIT_LOCAL_PACKAGED_GUEST_BUILD_STATE),root=path.resolve(__dirname,'../../..'),desktop=path.join(root,'packages/desktop-app');
const native=require('../../../scripts/deploy/customer-mac-native-guest.cjs'),location=producer.paths(state.input);
if(process.env.NODE_ENV!=='production'||process.env.AGLIT_GITHUB_RELEASE!=='1'||process.env.AGLIT_GITHUB_RELEASE_PACKAGE!=='desktop-app'||process.env.AGLIT_RELEASE_DIR!==location.output||process.env.APPLE_SKIP_NOTARIZE!=='1'||process.env.AGLIT_BUNDLE_RUNTIME_PYTHON!=='0'||['SKIP_CODE_SIGNING','AGLIT_FAST_PACK','AGLIT_MANAGED_PLAIN_FILES'].some(key=>process.env[key]))throw Error('Local signed production-entry guest required');
const config=require(path.join(desktop,'electron-builder.config.cjs'));
const own=createRequire(path.join(desktop,'package.json')),builder=createRequire(own.resolve('electron-builder/package.json'));
const signing=builder('app-builder-lib/out/codeSign/macCodeSign');
const before=typeof config.beforePack==='function'?config.beforePack:require(path.resolve(desktop,config.beforePack));
const after=typeof config.afterPack==='function'?config.afterPack:require(path.resolve(desktop,config.afterPack));
const signed=typeof config.afterSign==='function'?config.afterSign:require(path.resolve(desktop,config.afterSign));
const verify=()=>{producer.frozen(state.sourceCommit);};
const app=context=>path.join(context.appOutDir,context.packager.appInfo.productFilename+'.app');
// Match the signed Mac deploy path: Python is supplied through its runtime asset
// channel. Ignore an earlier local attempt's generated standalone resource too.
const resources=(config.extraResources||[]).filter(resource=>resource?.to!=='python-standalone');
module.exports={...config,forceCodeSigning:true,extraResources:resources,
 mac:{...config.mac,identity:'Aglit AI, Inc. (8DVJD3J343)',target:[{target:'dir',arch:['arm64']}],sign:async options=>{
  verify();
  await signing.sign({...options,preEmbedProvisioningProfile:false,ignore:options.ignore});
  verify();
 }},beforePack:async context=>{verify();await before(context);verify();},afterPack:async context=>{verify();await after(context);verify();},
 afterSign:async context=>{await signed(context);require(path.join(desktop,'scripts/utils/seal-mac-native-provenance')).sealMacNativeProvenance(app(context),path.join(desktop,'entitlements.mac.plist'),process.env.CSC_KEYCHAIN);producer.appInfo(app(context),state.sourceCommit);verify();}};
