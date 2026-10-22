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
 // pnpm's frozen shared-lockfile install restores unrelated workspace/root
 // dependencies despite --filter. Model builds need only their native protocol
 // package and their own tools; install those original importers explicitly.
 const model=manifest.name==='@aglit-ai/model-proxy-service'&&relative==='packages/model-proxy-service';
 const windowsDesktop=process.platform==='win32'&&manifest.name==='@aglit-ai/desktop-app'&&relative===path.join('packages','desktop-app');
 const directories=model?[path.join(root,'packages/host-setup-shared'),pkg]:[root];
 if(model){
  const shared=JSON.parse(fs.readFileSync(path.join(directories[0],'package.json'),'utf8'));
  if(fs.realpathSync(directories[0])!==directories[0]||shared.name!=='@aglit-ai/host-setup-shared'||manifest.dependencies?.['@aglit-ai/host-setup-shared']!=='workspace:*')throw Error('Original model native dependency scope required');
  for(const [index,m]of [shared,manifest].entries())for(const section of ['dependencies','devDependencies','optionalDependencies','peerDependencies'])for(const [name,version]of Object.entries(m[section]||{})){
   if(/^(?:workspace|file|link|portal):/.test(String(version))&&!(index===1&&name==='@aglit-ai/host-setup-shared'&&version==='workspace:*'))throw Error('New model workspace dependency requires an explicit install scope');
  }
 }
 for(const cwd of directories){
  const args=[path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','package-build-dependencies','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',pnpm.executable,...pnpm.args,
   'install',...(model?['--ignore-workspace','--lockfile-dir',root]:['--filter',manifest.name+'...']),'--frozen-lockfile','--ignore-scripts',...(windowsDesktop?['--node-linker=isolated','--package-import-method=copy']:[]),...(process.platform==='darwin'?['--package-import-method=clone']:[])];
  const result=spawnSync(process.execPath,args,{cwd,stdio:'inherit',shell:false,env:process.env});
  if(result.error||result.status!==0)throw Error('Package dependency preparation failed; preserve the command output.');
 }
}
module.exports={ensurePackageDependencies};
if(require.main===module){
 try{if(process.argv.length!==2)throw Error('Run dependency preparation from the package directory without arguments.');ensurePackageDependencies(process.cwd());}
 catch(error){console.error(error.message);process.exitCode=1;}
}
