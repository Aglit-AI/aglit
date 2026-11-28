'use strict';
const path=require('node:path');
const {createRequire}=require('node:module');

const legacyPath='packages/host-app';
const desktopPath='packages/desktop-app/store-controller';

function toolchainPath(){
 return process.env.AGLIT_STORE_CONTROLLER_TOOLCHAIN==='desktop'?desktopPath:legacyPath;
}

function toolchainRequire(root){
 return createRequire(path.join(root,toolchainPath(),'package.json'));
}

module.exports={legacyPath,desktopPath,toolchainPath,toolchainRequire};
