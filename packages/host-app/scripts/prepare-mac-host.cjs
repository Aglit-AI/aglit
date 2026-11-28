#!/usr/bin/env node
'use strict';
// Explicit, one-time preparation for source development. Reuse the native
// producer's frozen Host-only graph; filtered workspace installs are too broad.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const {createRequire}=require('node:module');
const root=path.resolve(__dirname,'../../..');
const nativePnpm=require('../../../scripts/deploy/bootstrap-host-mac-pnpm.cjs');
function directory(file){fs.mkdirSync(file,{recursive:true,mode:0o700});const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(file)!==file)throw Error('Private Host development tools directory required');}
function queued(directory,args,env){return new Promise((resolve,reject)=>{
 const child=spawn(process.execPath,[path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','host-source-development-tools','--wait-ms','60000','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',...args],{cwd:directory,env,stdio:'inherit',detached:true});
 let expired=false,kill;
 const stop=()=>{expired=true;try{process.kill(-child.pid,'SIGTERM')}catch{}kill??=setTimeout(()=>{try{process.kill(-child.pid,'SIGKILL')}catch{}},5000);};
 for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.once(signal,stop);
 const deadline=setTimeout(stop,900000);
 const settled=()=>{clearTimeout(deadline);clearTimeout(kill);for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.removeListener(signal,stop);};
 child.once('error',error=>{settled();reject(error)});
 child.once('close',(code,signal)=>{settled();code===0&&!signal&&!expired?resolve():reject(Error('Host development dependency preparation did not finish; preserve its output and retry after resolving the reported cause'));});
});}
async function main(){
 if(process.argv.length!==2||process.platform!=='darwin'||process.arch!=='arm64')throw Error('Run prepare-mac-host.cjs without arguments on the original Apple silicon development Mac');
 const revision=execFileSync('/usr/bin/git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8',timeout:30000}).trim();
 const state=path.join(root,'packages/host-app/.dev');directory(state);
 const tools=nativePnpm.toolsDirectory(state);directory(tools);
 const env=nativePnpm.resourceEnvironment(process.env);
 Object.assign(env,{PATH:path.dirname(process.execPath)+path.delimiter+(env.PATH||'/usr/bin:/bin:/usr/sbin:/sbin'),CI:'1',npm_config_manage_package_manager_versions:'false',AGLIT_LOW_RESOURCE_SERIALIZE:'1',AGLIT_LOW_RESOURCE_NICE:'19'});
 for(const name of ['config','cache','data','state','npm-cache'])directory(path.join(tools,name));
 for(const name of ['user.npmrc','global.npmrc']){const file=path.join(tools,name);try{fs.writeFileSync(file,'',{flag:'wx',mode:0o600})}catch(error){if(error.code!=='EEXIST')throw error;}const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077)||s.size!==0)throw Error('Original empty Host development package configuration required');}
 Object.assign(env,{XDG_CONFIG_HOME:path.join(tools,'config'),XDG_CACHE_HOME:path.join(tools,'cache'),XDG_DATA_HOME:path.join(tools,'data'),XDG_STATE_HOME:path.join(tools,'state'),NPM_CONFIG_USERCONFIG:path.join(tools,'user.npmrc'),NPM_CONFIG_GLOBALCONFIG:path.join(tools,'global.npmrc'),NPM_CONFIG_CACHE:path.join(tools,'npm-cache')});
 const store=path.join(tools,'shared/package-store');
 const release=await require('../../../scripts/deploy/pipeline-package-store.cjs').acquireStore({store,jobId:'host-source-development:'+revision,wait:false});
 try{
  await queued(tools,[process.execPath,path.join(root,'scripts/deploy/bootstrap-host-mac-pnpm.cjs'),'--source',root,'--revision',revision,'--tools',tools],env);
  const manager=nativePnpm.select(tools);
  const dependencyRoot=await require('../../desktop-app/scripts/cd-native-yaml.cjs').provision({source:root,revision,tools,store,environment:env,queued,packageManager:manager});
  const {desktopPath,frozenToolchainPath}=require('../../../scripts/deploy/store-controller-toolchain.cjs');
  const plan=require('../../../scripts/deploy/pipeline-host-dependencies.cjs').planHostDependencies(root,revision,dependencyRoot,undefined,{desktopStore:frozenToolchainPath(root,revision)===desktopPath});plan.prepare();
  const marker=path.join(tools,'host-source-dependencies.json'),expected={kind:'aglit-host-source-dependencies-v1',fingerprint:plan.fingerprint};
  let cacheHit=false;
  try{const s=fs.lstatSync(marker);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077)||s.size>1024)throw Error('Original Host dependency completion record required');cacheHit=JSON.stringify(JSON.parse(fs.readFileSync(marker,'utf8')))===JSON.stringify(expected);}catch(error){if(error.code!=='ENOENT')throw error;}
  if(!cacheHit)await queued(plan.directory,[manager.executable,...manager.args,'install','--prod=false','--frozen-lockfile','--ignore-scripts','--node-linker=isolated','--package-import-method=clone','--os','darwin','--cpu','arm64','--store-dir',store,'--reporter','append-only'],env);
  plan.verify();plan.link();plan.verifyLink();
  const own=createRequire(path.join(plan.directory,'package.json'));for(const name of ['esbuild','postcss','tailwindcss','react','react-dom','ajv','protobufjs','ws'])own.resolve(name);
  if(!cacheHit){const temporary=marker+'.'+crypto.randomUUID();try{fs.writeFileSync(temporary,JSON.stringify(expected)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,marker)}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}}
  console.info(JSON.stringify({kind:'aglit-host-source-dependencies-ready-v1',fingerprint:plan.fingerprint,cacheHit,electronRuntimeDownloaded:false,source:revision}));
 }finally{await release();}
}
module.exports={main};
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
