'use strict';
// Explicit opt-in producer. Existing Desktop and MAS producers retain their identities.
const {descriptor}=require('./shared/desktop-environment.cjs');
const identity=descriptor(process.env.AGLIT_DESKTOP_ENVIRONMENT);
if(process.env.AGLIT_GITHUB_RELEASE==='1'||process.env.AGLIT_MAC_STORE_MODE)throw Error('Environment Desktop producer cannot publish or replace a Store release');
const base=require('./electron-builder.config.cjs');
module.exports={...base,appId:identity.appId,productName:identity.productName,executableName:identity.productName,
 artifactName:'Aglit.'+identity.environment+'-${version}-${os}-${arch}.${ext}',
 directories:{...(base.directories||{}),output:require('node:path').join(require('node:os').homedir(),'.aglit-ai/pipelines/desktop-environments',identity.environment)},
 nsis:{...(base.nsis||{}),shortcutName:identity.productName,uninstallDisplayName:identity.productName,include:'build/installer.environment.nsh'},
 protocols:[{name:identity.productName,schemes:[identity.scheme]}],
 extraMetadata:{...(base.extraMetadata||{}),aglitDesktopEnvironment:identity},
 mac:{...(base.mac||{}),helperBundleId:identity.appId+'.helper',extendInfo:{...(base.mac?.extendInfo||{}),CFBundleName:identity.productName,CFBundleDisplayName:identity.productName}}};
