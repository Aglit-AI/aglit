'use strict';
const path=require('node:path');
const {createRequire}=require('node:module');

function windowsNativeBuildRequire(root,packageName='desktop-app'){
 if(!['desktop-app','host-app'].includes(packageName))throw Error('Original Windows build tool package required');
 return createRequire(path.join(root,'packages',packageName,'package.json'));
}

module.exports={windowsNativeBuildRequire};
