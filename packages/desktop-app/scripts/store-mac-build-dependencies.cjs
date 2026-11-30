'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {toolchainPath,desktopPath}=require('../../../scripts/deploy/store-controller-toolchain.cjs');
// Guarded private-file reader; moved here with the npmrc check in 7ee6912de1 but never imported.
const {bytes}=require('./cd-native-inputs.cjs');

const fail=()=>{throw Error('Mac Store build dependencies are unavailable or changed');};

async function dependencies({source,revision,stateDirectory,run,environment}){
 const planner=require('../../../scripts/deploy/pipeline-host-dependencies.cjs');
 const state=fs.lstatSync(stateDirectory);
 if(!state.isDirectory()||state.isSymbolicLink()||state.uid!==process.getuid()||(state.mode&0o022)||fs.realpathSync(stateDirectory)!==stateDirectory)fail();
 const nativePnpm=require('../../../scripts/deploy/bootstrap-host-mac-pnpm.cjs');
 const base=path.join(stateDirectory,'host-mac-tools'),tools=nativePnpm.toolsDirectory(stateDirectory);
 for(const directory of [base,tools]){
  fs.mkdirSync(directory,{recursive:true,mode:0o700});const st=fs.lstatSync(directory);
  if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)||fs.realpathSync(directory)!==directory)fail();
 }
 // Reuse the original native store lock. Keep it until the package's owned
 // build closes, so a successor cannot mutate tools still used by that build.
 const store=path.join(tools,'shared','package-store');
 const close=await require('../../../scripts/deploy/pipeline-package-store.cjs').acquireStore({store,jobId:'host-mac:'+revision,wait:false});
 let complete=false;
 try{
 const env={...environment};
 for(const key of Object.keys(env))if(/^(?:npm_config_|PNPM_|XDG_|electron_)/i.test(key))delete env[key];
 for(const name of ['config','cache','data','state','electron-cache','builder-cache','npm-cache']){
  const file=path.join(tools,name);fs.mkdirSync(file,{recursive:true,mode:0o700});const s=fs.lstatSync(file);
  if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(file)!==file)fail();
 }
 for(const name of ['user.npmrc','global.npmrc']){const file=path.join(tools,name);try{fs.writeFileSync(file,'',{flag:'wx',mode:0o600});}catch(error){if(error.code!=='EEXIST')throw error;}if(bytes(file,1,0).length!==0)fail();}
 Object.assign(env,{XDG_CONFIG_HOME:path.join(tools,'config'),XDG_CACHE_HOME:path.join(tools,'cache'),XDG_DATA_HOME:path.join(tools,'data'),XDG_STATE_HOME:path.join(tools,'state'),NPM_CONFIG_USERCONFIG:path.join(tools,'user.npmrc'),NPM_CONFIG_GLOBALCONFIG:path.join(tools,'global.npmrc'),NPM_CONFIG_CACHE:path.join(tools,'npm-cache'),npm_config_manage_package_manager_versions:'false',CI:'1',AGLIT_LOW_RESOURCE_NICE:'19'});
 let pm;
 const queued=(directory,args,childEnv)=>{if(pm)nativePnpm.select(tools);return run(process.execPath,[path.join(source,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','package-cd-host-mac','--',process.execPath,path.join(source,'scripts/dev/low-resource-run.js'),'--',...args],{cwd:directory,env:childEnv,stdio:'inherit',shell:false});};
 await queued(tools,[process.execPath,path.join(source,'scripts/deploy/bootstrap-host-mac-pnpm.cjs'),'--source',source,'--revision',revision,'--tools',tools],nativePnpm.resourceEnvironment(env));
 pm=nativePnpm.select(tools);env.PATH=path.dirname(pm.executable)+path.delimiter+(env.PATH||'');
 const version=execFileSync(pm.executable,[...pm.args,'--version'],{cwd:tools,env,encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:20000}).trim();
 if(JSON.parse(fs.readFileSync(path.join(source,'package.json'))).packageManager!=='pnpm@'+version)fail();
 // Selected controllers contain source only. Provision the sole parser into
 // protected state before deriving the frozen Host graph; never borrow modules.
 const dependencyRoot=await require('./cd-native-yaml.cjs').provision({source,revision,tools,store,environment:env,queued,packageManager:pm});
 const plan=planner.planHostDependencies(source,revision,dependencyRoot,undefined,{desktopStore:toolchainPath()===desktopPath});plan.prepare();
 await queued(plan.directory,[pm.executable,...pm.args,'install','--prod=false','--frozen-lockfile','--ignore-scripts','--node-linker=isolated','--package-import-method=clone','--os','darwin','--cpu','arm64','--store-dir',store,'--reporter','append-only'],env);
 plan.verify();plan.link();plan.verifyLink();
 const electron=fs.realpathSync(path.join(plan.directory,'node_modules/electron'));
 if(!electron.startsWith(source+path.sep+'node_modules'+path.sep))fail();
 // The sole explicit runtime resource step uses the pinned package's shipped
 // checksums. It does not run package lifecycle hooks or launch Electron.
 await queued(source,[process.execPath,path.join(electron,'install.js')],{...env,electron_config_cache:path.join(tools,'electron-cache'),ELECTRON_INSTALL_PLATFORM:'darwin',ELECTRON_INSTALL_ARCH:'arm64'});
 plan.verify();plan.verifyLink();
 complete=true;
 return{environment:{...env,electron_config_cache:path.join(tools,'electron-cache'),ELECTRON_BUILDER_CACHE:path.join(tools,'builder-cache')},verify(){nativePnpm.select(tools);},close};
 }finally{if(!complete)close();}
}
module.exports={dependencies};
