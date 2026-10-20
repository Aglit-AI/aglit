'use strict';
// Package build commands own dependency preparation; the pipeline runs scripts.
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {nativePackageManager}=require('./native-package-manager.cjs');
function ensurePackageDependencies(directory){
 const root=path.resolve(__dirname,'../..'),pkg=path.resolve(directory),relative=path.relative(root,pkg);
 if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||fs.realpathSync(pkg)!==pkg||fs.realpathSync(root)!==root)throw Error('Original workspace package directory required');
 const manifest=JSON.parse(fs.readFileSync(path.join(pkg,'package.json'),'utf8'));
 if(typeof manifest.name!=='string'||!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(manifest.name))throw Error('Named workspace package required');
 const pnpm=nativePackageManager('pnpm');
 const args=[path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','package-build-dependencies','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',pnpm.executable,...pnpm.args,
  'install','--filter',manifest.name+'...','--frozen-lockfile','--ignore-scripts',...(process.platform==='darwin'?['--package-import-method=clone']:[])];
 const result=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit',shell:false,env:process.env});
 if(result.error||result.status!==0)throw Error('Package dependency preparation failed; preserve the command output.');
}
module.exports={ensurePackageDependencies};
if(require.main===module){
 try{if(process.argv.length!==2)throw Error('Run dependency preparation from the package directory without arguments.');ensurePackageDependencies(process.cwd());}
 catch(error){console.error(error.message);process.exitCode=1;}
}
