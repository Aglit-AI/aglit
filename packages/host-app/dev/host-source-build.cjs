const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const pending=new Map();
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
async function buildHostSource(root,sourceId,signal,sourceInput){
 signal?.throwIfAborted();
 if(process.platform!=='darwin'||process.env.NODE_ENV!=='development'||!/^[a-f0-9]{64}$/.test(sourceId))throw Error('Physical Mac source development required');
 if(!sourceInput||!/^[a-f0-9]{40}$/.test(sourceInput.baseCommit)||!Array.isArray(sourceInput.paths)||sourceInput.paths.length<1||sourceInput.paths.length>10000)throw Error('Explicit original development source closure required');
 const key=root+':'+sourceId;if(pending.has(key))return pending.get(key);
 const build=(async()=>{
  const packageDir=path.join(root,'packages/desktop-app'),relative='packages/desktop-app/dist-dev-electron/host-builds/'+sourceId;
  const output=path.join(root,relative),marker=path.join(output,'host-build-complete.json');
  if(fs.existsSync(marker)){
   const st=fs.lstatSync(marker),value=JSON.parse(fs.readFileSync(marker,'utf8'));
   if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||st.nlink!==1||value.sourceId!==sourceId||value.arch!==process.arch||value.platform!==process.platform)throw Error('Original host build required');
   const files=readFiles(root,relative);
   if(JSON.stringify(fileManifest(root,files))!==JSON.stringify(value.files))throw Error('Completed physical-host compilation changed');
   return{relative,files,sourceManifest:JSON.parse(fs.readFileSync(path.join(output,'source-manifest.json'),'utf8'))};
  }
  fs.mkdirSync(output,{recursive:true,mode:0o700});
  const pnpm=path.join(root,'packages/host-app/.dev/pnpm');
  if(!fs.existsSync(pnpm)){
   const response=await fetch('https://registry.npmjs.org/@pnpm/exe.darwin-arm64/-/exe.darwin-arm64-12.6.0.tgz',{redirect:'error',signal});
   if(!response.ok||!response.body)throw Error('Official development package manager unavailable');
   const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>21755915)throw Error('Official development package manager exceeded its bound');chunks.push(chunk);}
   const archive=Buffer.concat(chunks);if(digest(archive)!=='d109f1b2c56dac94978a6ad7bcdbe18809d1f43980f15ceeaef2875b468c0b78')throw Error('Official development package manager changed');
   const staged=path.join(root,'packages/host-app/.dev/pnpm-download-'+crypto.randomUUID()+'.tgz');
   fs.writeFileSync(staged,archive,{flag:'wx',mode:0o600});
   try{const binary=cp.execFileSync('/usr/bin/tar',['-xzOf',staged,'package/pnpm'],{maxBuffer:42650993});
    if(digest(binary)!=='3a4b2674fc12ff655113b32ea58ef25d83fff48fc9bb217789a50de316a822d4')throw Error('Official development package manager changed');
    fs.writeFileSync(pnpm,binary,{flag:'wx',mode:0o700});
   }finally{fs.unlinkSync(staged);}
  }
  const pnpmStat=fs.lstatSync(pnpm);if(!pnpmStat.isFile()||pnpmStat.isSymbolicLink()||pnpmStat.uid!==process.getuid()||pnpmStat.nlink!==1||(pnpmStat.mode&0o022))throw Error('Private reviewed package manager required');
  if(digest(fs.readFileSync(pnpm))!=='3a4b2674fc12ff655113b32ea58ef25d83fff48fc9bb217789a50de316a822d4')throw Error('Reviewed development pnpm required');
  const env={...process.env,ELECTRON_RUN_AS_NODE:'1',NODE_ENV:'development',AGLIT_LOCAL_GUEST:'1',AGLIT_API_SDK_USE_XPC:'0',CSC_NAME:'-',
   // Match run-dev-electron: ordinary dev bundles transpile; strict checking is explicit.
   AGLIT_SKIP_ELECTRON_TYPE_CHECK:process.env.AGLIT_DEV_STRICT_ELECTRON_TSC==='1'?'0':'1',
   AGLIT_DEV_SOURCE_MANIFEST:path.join(output,'source-manifest.json'),
   AGLIT_ELECTRON_DIST_DIR:output,PATH:path.dirname(pnpm)+path.delimiter+(process.env.PATH||'/usr/bin:/bin'),npm_config_manage_package_manager_versions:'false'};
  const fd=fs.openSync(path.join(root,'packages/host-app/.dev/host-source-build.log'),'a',0o600);
  const run=(exe,args,cwd=packageDir)=>new Promise((resolve,reject)=>{
   const child=cp.spawn(exe,args,{cwd,env,signal,stdio:['ignore',fd,fd]});child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error('Physical-host source compilation failed')));
  });
  try{
   console.info(JSON.stringify({kind:'aglit-development-host-build-v1',phase:'dependencies'}));
   // The root has the same package name; admit only this directory's closure.
   await run(pnpm,['install','--filter','{./packages/desktop-app}...','--frozen-lockfile','--ignore-scripts','--package-import-method=clone'],root);
   // Interfaces are generated from canonical schemas in a fresh sparse checkout.
   // Invoke that preparation explicitly, without the unrelated branding prebuild.
   await run(pnpm,['--filter','@aglit-ai/types','run','generate:interfaces'],root);
   const compile=async(name,project='tsconfig.json')=>{const directory=path.join(root,'packages',name);await run(process.execPath,[require.resolve('typescript/bin/tsc',{paths:[directory]}),'-p',project],directory);};
   await compile('types');
   await compile('crypto');await compile('crypto','tsconfig.esm.json');
   await run(process.execPath,[path.join(root,'packages/crypto/scripts/write-esm-package.cjs')],path.join(root,'packages/crypto'));
   await compile('public-api-client');
   // Reuse canonical SDK schema/resource assembly without production obfuscation.
   await run(process.execPath,[path.join(root,'packages/sdk/scripts/build-production.js'),'--skip-obfuscation'],path.join(root,'packages/sdk'));
   const sourceManifest={kind:'aglit-local-development-source-v1',baseCommit:sourceInput.baseCommit,files:sourceInput.paths.map(name=>{
    if(typeof name!=='string'||name.startsWith('/')||name.includes('\\')||name.split('/').some(part=>!part||part==='..'||part==='.git'||part==='node_modules'||/^\.env(?:\.|$)/.test(part)))throw Error('Public development source path required');
    const file=path.join(root,name),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||st.nlink!==1||st.size>128*1024**2)throw Error('Regular source input required');
    const bytes=fs.readFileSync(file);return{path:name,bytes:bytes.length,sha256:digest(bytes)};
   })};
   const sourceFile=env.AGLIT_DEV_SOURCE_MANIFEST,sourceBytes=Buffer.from(JSON.stringify(sourceManifest));
   if(fs.existsSync(sourceFile)){const st=fs.lstatSync(sourceFile);if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)||!fs.readFileSync(sourceFile).equals(sourceBytes))throw Error('Original host source manifest changed');}
   else fs.writeFileSync(sourceFile,sourceBytes,{flag:'wx',mode:0o600});
   console.info(JSON.stringify({kind:'aglit-development-host-build-v1',phase:'runtime'}));
   for(const script of ['build-electron-main.js','build-mcp-stdio-server.js','sync-runtime-scripts.js'])await run(process.execPath,[path.join(packageDir,'scripts',script)]);
   signal?.throwIfAborted();
   fs.writeFileSync(marker,JSON.stringify({sourceId,arch:process.arch,platform:process.platform,files:fileManifest(root,readFiles(root,relative))}),{flag:'wx',mode:0o600});
  }finally{fs.closeSync(fd);}
  return{relative,files:readFiles(root,relative),sourceManifest:JSON.parse(fs.readFileSync(path.join(output,'source-manifest.json'),'utf8'))};
 })();pending.set(key,build);
 try{return await build;}finally{pending.delete(key);}
}
function readFiles(root,relative){
 const files=[];
 const walk=directory=>{for(const entry of fs.readdirSync(path.join(root,directory),{withFileTypes:true})){
  const name=directory+'/'+entry.name,st=fs.lstatSync(path.join(root,name));
  if(st.isSymbolicLink())throw Error('Regular compiled development resources required');
  if(st.isDirectory()){walk(name);continue;}
  if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1)throw Error('Owned compiled development resources required');
  if(!entry.name.endsWith('.map')&&entry.name!=='host-build-complete.json')files.push(name);
 }};
 for(const directory of [relative,'packages/types/dist','packages/crypto/dist','packages/public-api-client/dist','packages/sdk/dist'])walk(directory);
 return files.sort();
}
function fileManifest(root,files){return files.map(file=>({path:file,sha256:digest(fs.readFileSync(path.join(root,file)))}));}
module.exports={buildHostSource};
