'use strict';
// Explicit opt-in producer. Existing Desktop and MAS producers retain their identities.
const path=require('node:path');
const {descriptor}=require('./shared/desktop-environment.cjs');
const identity=descriptor(process.env.AGLIT_DESKTOP_ENVIRONMENT);
if(process.env.AGLIT_MAC_STORE_MODE)throw Error('Environment Desktop cannot replace a Store release');
const nativeRelease=process.env.AGLIT_GITHUB_RELEASE==='1';
if(nativeRelease&&process.env.AGLIT_GITHUB_RELEASE_PACKAGE!=='desktop-app')throw Error('Scoped native release requires Desktop custody');
const base=require('./electron-builder.config.cjs');
if(nativeRelease&&(!require('node:path').isAbsolute(process.env.AGLIT_RELEASE_DIR||'')||!base.directories?.output||base.directories.output!==process.env.AGLIT_RELEASE_DIR))throw Error('Original scoped native output reservation required');
const icon=path.resolve(__dirname,'../../assets/icons/icon-'+identity.environment);
module.exports={...base,appId:identity.appId,productName:identity.productName,executableName:identity.productName,
 artifactName:'Aglit.'+identity.environment+'-${version}-${os}-${arch}.${ext}',
 directories:{...(base.directories||{}),output:nativeRelease?process.env.AGLIT_RELEASE_DIR:require('node:path').join(require('node:os').homedir(),'.aglit-ai/pipelines/desktop-environments',identity.environment)},
 nsis:{...(base.nsis||{}),shortcutName:identity.productName,uninstallDisplayName:identity.productName,include:'build/installer.environment.nsh'},
 protocols:[{name:identity.productName,schemes:[identity.scheme]}],
 extraMetadata:{...(base.extraMetadata||{}),aglitDesktopEnvironment:identity},
 win:{...(base.win||{}),icon:icon+'.ico'},
 mac:{...(base.mac||{}),icon:icon+'.icns',helperBundleId:identity.appId+'.helper',extendInfo:{...(base.mac?.extendInfo||{}),CFBundleName:identity.productName,CFBundleDisplayName:identity.productName}}};
