'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const names=['controller/main.cjs','controller/setup-preload.cjs','renderer/setup.js','renderer/setup.css','renderer/index.html'];
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function atomic(file,bytes){const temp=file+'.'+crypto.randomUUID(),fd=fs.openSync(temp,'wx',0o600);try{try{fs.writeFileSync(fd,bytes)}finally{fs.closeSync(fd)}fs.renameSync(temp,file)}finally{if(fs.existsSync(temp))fs.unlinkSync(temp)}}
async function compileHostSource(root,output,{watch=false}={}){
 const host=path.join(root,'packages/host-app'),tooling=path.join(host,'.dev/tooling/node_modules');
 const importerPath=require('../../../scripts/deploy/store-controller-toolchain.cjs').toolchainPath();
 const resolve=name=>require.resolve(name,{paths:[path.join(root,importerPath),tooling]});
 const esbuild=require(resolve('esbuild')),postcss=require(resolve('postcss')),tailwind=require(resolve('tailwindcss'));
 // Resolve shared imports through this Host's admitted dependency installation,
 // rather than requiring another workspace's node_modules on a lean runner.
 const dependencyRoot=name=>{
  const file=fs.realpathSync(resolve(name+'/package.json')),relative=path.relative(root,file).split(path.sep).join('/');
  if(!relative||relative.startsWith('..')||path.isAbsolute(relative)||!relative.includes('node_modules/'))throw Error('Own Host dependency installation required');
  const importer=name==='unique-names-generator'?'packages/host-setup-shared':importerPath;
  const section=fs.readFileSync(path.join(root,'pnpm-lock.yaml'),'utf8').split('  '+importer+':\n')[1]?.split(/\n  [^ ]/)[0];
  const lines=section?.split('\n'),at=lines?.indexOf('      '+name+':');
  const version=at>=0?lines.slice(at+1,at+5).find(line=>line.startsWith('        version: '))?.slice(17).split('(')[0]:undefined;
  if(!version||JSON.parse(fs.readFileSync(file,'utf8')).version!==version)throw Error('Exact Host importer dependency required');
  return path.dirname(file);
 };

 for(const dir of [output,path.join(output,'controller'),path.join(output,'renderer')]){fs.mkdirSync(dir,{recursive:true,mode:0o700});const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(dir)!==dir)throw Error('Private Host compilation directory required');}
 const publish=()=>{if(!names.every(name=>fs.existsSync(path.join(output,name))))return;atomic(path.join(output,'ready.json'),JSON.stringify({kind:'aglit-host-source-files-v1',files:names.map(name=>{const bytes=fs.readFileSync(path.join(output,name));return{path:name,bytes:bytes.length,sha256:hash(bytes)}})}));};
 const alias={'@aglit-ai/types':path.join(root,'packages/types/src/provider-types.ts'),'@aglit-ai/host-setup-shared/oauth-proxy-release':path.join(root,'packages/host-setup-shared/src/contracts/oauth-proxy-release.cjs'),bufferutil:path.join(root,'packages/desktop-app/store-controller/customer-ws-native-disabled.ts'),'utf-8-validate':path.join(root,'packages/desktop-app/store-controller/customer-ws-native-disabled.ts')};
 for(const name of ['account-model-default','customer-oauth-account','customer-mac-store-engine'])alias['@aglit-ai/host-setup-shared/contracts/'+name]=path.join(root,'packages/host-setup-shared/src/contracts',name+'.ts');
 for(const name of ['protobufjs','ws','unique-names-generator'])alias[name]=dependencyRoot(name);
 for(const name of ['codex-model-catalog','response-tools'])alias['@aglit-ai/runtime-api/provider/'+name]=path.join(root,'packages/runtime-api/provider',name+'.cjs');
 const styles=[path.join(root,'packages/desktop-app/store-controller/setup.css'),path.join(root,'packages/host-setup-shared/src/ui/product-introduction.css')];
 const define={__AGLIT_SOURCE_HOST_UI__:'true',__AGLIT_WINDOWS_PROFILE_ACL_NATIVE__:'undefined',__AGLIT_PHYSICAL_PIPELINE_RESOURCES__:'undefined'};
 const install=(renderer)=>({name:'publish-host-source',setup(build){build.onEnd(async result=>{if(result.errors.length)return;try{
  for(const file of result.outputFiles)atomic(file.path,file.contents);
  if(renderer){const content=Object.keys(result.metafile.inputs).filter(name=>!name.includes('node_modules/')).map(name=>({raw:fs.readFileSync(path.resolve(root,name),'utf8'),extension:'tsx'}));
   const css=await postcss([tailwind({content,theme:{extend:{}},plugins:[]})]).process(styles.map(style=>fs.readFileSync(style,'utf8')).join('\n'),{from:styles[0],map:false});atomic(path.join(output,'renderer/setup.css'),css.css);
   atomic(path.join(output,'renderer/index.html'),'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aglit Host</title><link rel="stylesheet" href="/setup.css"><script defer src="/setup.js"></script></head><body><div id="root"></div></body></html>');
  }
  publish();console.info(JSON.stringify({kind:'aglit-host-source-compiled-v1',component:renderer?'renderer':'controller'}));
 }catch(error){return{errors:[{text:error.message}]}}});}});
 const common={absWorkingDir:root,bundle:true,write:false,metafile:true,alias,nodePaths:[tooling],loader:{'.ps1':'text','.cs':'text','.py':'text','.sh':'text'},logLevel:'warning'};
 const browserAlias={...alias};for(const name of ['react','react-dom'])browserAlias[name]=path.dirname(fs.realpathSync(resolve(name+'/package.json')));
 const node=await esbuild.context({...common,entryPoints:{main:path.join(root,'packages/desktop-app/electron/customer-vm-controller-main.ts'),'setup-preload':path.join(root,'packages/desktop-app/store-controller/preload.ts')},outdir:path.join(output,'controller'),outExtension:{'.js':'.cjs'},platform:'node',format:'cjs',target:'node22',external:['electron','original-fs'],define,plugins:[install(false)]});
 let renderer,styleWatchers=[];
 try{renderer=await esbuild.context({...common,entryPoints:{setup:path.join(root,'packages/desktop-app/store-controller/setup-renderer.tsx')},outdir:path.join(output,'renderer'),platform:'browser',format:'iife',target:'es2022',jsx:'automatic',alias:browserAlias,define:{__AGLIT_SOURCE_HOST_UI__:'true','process.env.NODE_ENV':'"development"'},plugins:[install(true)]});
  // Watch starts its own initial build. Await the shared rebuild promises before
  // opening Host, so it never admits outputs while that initial write is active.
  if(watch){await node.watch();await renderer.watch();}
  await Promise.all([node.rebuild(),renderer.rebuild()]);
  if(watch)styleWatchers=styles.map(style=>fs.watch(style,()=>void renderer.rebuild().catch(()=>{})));
  return{close:async()=>{for(const watcher of styleWatchers)watcher.close();await renderer.dispose();await node.dispose();esbuild.stop();}};
 }catch(error){await renderer?.dispose();await node.dispose();esbuild.stop();throw error;}
}
module.exports={compileHostSource,atomic};
