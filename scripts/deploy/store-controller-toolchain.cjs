'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {createRequire}=require('node:module');
const {execFileSync}=require('node:child_process');

const legacyPath='packages/host-app';
const desktopPath='packages/desktop-app/store-controller';

function toolchainPath(){
 const requested=process.env.AGLIT_STORE_CONTROLLER_TOOLCHAIN;
 if(requested==='desktop')return desktopPath;
 if(requested==='legacy')return legacyPath;
 return fs.existsSync(path.resolve(__dirname,'../..',legacyPath,'package.json'))?legacyPath:desktopPath;
}

function hasFrozenManifest(root,source,file){
 if(typeof root!=='string'||!path.isAbsolute(root)||path.resolve(root)!==root||!/^[a-f0-9]{40}$/.test(source))
  throw Error('Exact source commit required for controller toolchain');
 const env={...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'};
 for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE'])delete env[key];
 const entry=execFileSync('git',['-C',root,'ls-tree',source,'--',file],{encoding:'utf8',stdio:['ignore','pipe','ignore'],windowsHide:true,timeout:15000,maxBuffer:4096,env}).trim();
 if(!entry)return false;
 if(!/^100644 blob [a-f0-9]{40}\t/.test(entry)||entry.split('\t')[1]!==file)throw Error('Exact frozen controller manifest required');
 return true;
}

function frozenToolchainPath(root,source){
 return hasFrozenManifest(root,source,desktopPath+'/package.json')?desktopPath:legacyPath;
}

function frozenPackageCommandPath(root,source){
 if(hasFrozenManifest(root,source,legacyPath+'/package.json'))return legacyPath;
 if(hasFrozenManifest(root,source,desktopPath+'/package.json'))return desktopPath;
 throw Error('Frozen controller command manifest unavailable');
}

function toolchainRequire(root,packagePath=toolchainPath()){
 if(![legacyPath,desktopPath].includes(packagePath))throw Error('Unknown controller toolchain');
 return createRequire(path.join(root,packagePath,'package.json'));
}

module.exports={legacyPath,desktopPath,toolchainPath,frozenToolchainPath,frozenPackageCommandPath,toolchainRequire};
