'use strict';
// Explicit opt-in producer. Existing Desktop and MAS producers retain their identities.
const {descriptor}=require('./shared/desktop-environment.cjs');
const identity=descriptor(process.env.AGLIT_DESKTOP_ENVIRONMENT);
if(process.env.AGLIT_GITHUB_RELEASE==='1'||process.env.AGLIT_MAC_STORE_MODE)throw Error('Environment Desktop producer cannot publish or replace a Store release');
const base=require('./electron-builder.config.cjs');
module.exports={...base,appId:identity.appId,productName:identity.productName,
 helperBundleId:identity.appId+'.helper',
 protocols:[{name:identity.productName,schemes:[identity.scheme]}],
 extraMetadata:{...(base.extraMetadata||{}),aglitDesktopEnvironment:identity},
 mac:{...(base.mac||{}),extendInfo:{...(base.mac?.extendInfo||{}),CFBundleName:identity.productName,CFBundleDisplayName:identity.productName}}};
