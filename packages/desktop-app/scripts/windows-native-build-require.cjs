'use strict';
const path=require('node:path');
const {createRequire}=require('node:module');
const {desktopPath}=require('../../../scripts/deploy/store-controller-toolchain.cjs');

function windowsNativeBuildRequire(root,packageName='desktop-app'){
 if(!['desktop-app','host-app','desktop-store-controller'].includes(packageName))throw Error('Original Windows build tool package required');
 return createRequire(path.join(root,packageName==='desktop-store-controller'?desktopPath:'packages/'+packageName,'package.json'));
}

module.exports={windowsNativeBuildRequire};
