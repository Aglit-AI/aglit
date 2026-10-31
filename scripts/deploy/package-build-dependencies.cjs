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
 if(process.platform==='darwin'&&manifest.name==='@aglit-ai/desktop-app'&&relative===path.join('packages','desktop-app')&&/^[a-f0-9]{40}$/.test(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT||'')){
  const checked=spawnSync(process.execPath,[path.join(__dirname,'npm-desktop-runtime-release.cjs'),'--publisher-ready'],{cwd:root,stdio:'pipe',shell:false,env:process.env});
  if(checked.error||checked.status!==0)throw Error('Company npm publisher unavailable; dependency preparation has not started.');
 }
 const pnpm=nativePackageManager('pnpm');
 // pnpm's frozen shared-lockfile install restores unrelated workspace/root
 // dependencies despite --filter. Model builds need only their native protocol
 // package and their own tools. Keep workspace overrides/patches available while
 // selecting only those original importers; --ignore-workspace discards them
 // and makes the frozen lockfile fail its configuration check.
 const model=manifest.name==='@aglit-ai/model-proxy-service'&&relative===path.join('packages','model-proxy-service');
 const mobile=process.platform==='darwin'&&manifest.name==='@aglit-ai/mobile-app'&&relative==='packages/mobile-app'&&/^[a-f0-9]{40}$/.test(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT||'');
 const desktop=manifest.name==='@aglit-ai/desktop-app'&&relative===path.join('packages','desktop-app');
 const windowsDesktop=process.platform==='win32'&&desktop;
 const sharedDirectory=path.join(root,'packages/host-setup-shared');
 const cli=manifest.name==='@aglit-ai/cli'&&relative===path.join('packages','cli');
 const directories=model||mobile||cli?[pkg]:[root];
 if(cli)for(const section of ['dependencies','devDependencies','optionalDependencies','peerDependencies'])for(const version of Object.values(manifest[section]||{})){
  if(/^(?:workspace|file|link|portal):/.test(String(version)))throw Error('New CLI workspace dependency requires an explicit install scope');
 }
 if(model){
  const shared=JSON.parse(fs.readFileSync(path.join(sharedDirectory,'package.json'),'utf8'));
  if(fs.realpathSync(sharedDirectory)!==sharedDirectory||shared.name!=='@aglit-ai/host-setup-shared'||manifest.dependencies?.['@aglit-ai/host-setup-shared']!=='workspace:*')throw Error('Original model native dependency scope required');
  for(const [index,m]of [shared,manifest].entries())for(const section of ['dependencies','devDependencies','optionalDependencies','peerDependencies'])for(const [name,version]of Object.entries(m[section]||{})){
   if(/^(?:workspace|file|link|portal):/.test(String(version))&&!(index===1&&name==='@aglit-ai/host-setup-shared'&&version==='workspace:*'))throw Error('New model workspace dependency requires an explicit install scope');
  }
 }
 for(const cwd of directories){
  const installArgs=[
   // Desktop bundles model-proxy source through relative imports. Prepare that
   // build-only workspace closure without adding it to packaged production deps.
    'install',...(cli?['--workspace-packages','packages/cli','--filter',manifest.name+'...','--node-linker=isolated']:model?['--workspace-packages','packages/host-setup-shared','--workspace-packages','packages/model-proxy-service','--filter',manifest.name+'...','--node-linker=isolated']:['--filter',manifest.name+'...',...(desktop?['--filter','@aglit-ai/model-proxy-service...']:[])]),'--frozen-lockfile','--ignore-scripts',...(windowsDesktop?['--node-linker=isolated','--package-import-method=copy']:[]),...(process.platform==='darwin'?['--package-import-method=clone']:[])];
  // The mobile predicate above already requires Darwin and admitted normal CD.
  // Other platforms and direct/manual installs retain their original command.
  const nativeStore=process.platform==='darwin'&&['packages/desktop-app','packages/public-api','packages/web-app','packages/model-proxy-service'].includes(relative)&&/^[a-f0-9]{40}$/.test(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT||'');
  const command=mobile?[process.execPath,path.join(root,'scripts/deploy/native-pnpm-store.cjs'),'--mobile-scope']:nativeStore?
    [process.execPath,path.join(root,'scripts/deploy/native-pnpm-store.cjs'),'--install',...installArgs]:[pnpm.executable,...pnpm.args,...installArgs];
  const args=[path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','package-build-dependencies','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',...command];
  const result=spawnSync(process.execPath,args,{cwd,stdio:'inherit',shell:false,env:process.env});
  if(result.error||result.status!==0)throw Object.assign(Error('Package dependency preparation failed; preserve the command output.'),
   {exitCode:result.status===75?75:1});
 }
}
module.exports={ensurePackageDependencies};
if(require.main===module){
 try{if(process.argv.length!==2)throw Error('Run dependency preparation from the package directory without arguments.');ensurePackageDependencies(process.cwd());}
 catch(error){
  // Preserve the child's terminal capacity frame. The outer native runner still
  // validates that frame and confirms command closure before waiting.
  if(error.exitCode!==75)console.error(error.message);
  process.exitCode=error.exitCode===75?75:1;
 }
}