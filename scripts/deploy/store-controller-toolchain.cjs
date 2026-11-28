'use strict';
const path=require('node:path');
const {createRequire}=require('node:module');
const {execFileSync}=require('node:child_process');

const legacyPath='packages/host-app';
const desktopPath='packages/desktop-app/store-controller';

function toolchainPath(){
 return process.env.AGLIT_STORE_CONTROLLER_TOOLCHAIN==='desktop'?desktopPath:legacyPath;
}

function frozenToolchainPath(root,source){
 if(!/^[a-f0-9]{40}$/.test(source))throw Error('Exact source commit required for Store toolchain');
 const file=desktopPath+'/package.json';
 const entry=execFileSync('git',['-C',root,'ls-tree',source,'--',file],{encoding:'utf8',stdio:['ignore','pipe','ignore'],windowsHide:true,timeout:15000,maxBuffer:4096,env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'}}).trim();
 if(!entry)return legacyPath;
 if(!/^100644 blob [a-f0-9]{40}\t/.test(entry)||entry.split('\t')[1]!==file)throw Error('Exact frozen Store toolchain manifest required');
 return desktopPath;
}

function toolchainRequire(root,packagePath=toolchainPath()){
 if(![legacyPath,desktopPath].includes(packagePath))throw Error('Unknown controller toolchain');
 return createRequire(path.join(root,packagePath,'package.json'));
}

module.exports={legacyPath,desktopPath,toolchainPath,frozenToolchainPath,toolchainRequire};
