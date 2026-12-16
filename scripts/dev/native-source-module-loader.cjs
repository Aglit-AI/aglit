"use strict";
const fs=require('node:fs'),path=require('node:path');
const clock=()=>Number(process.hrtime.bigint())/1e6;
const compilerStarted=clock();
const ts=require('typescript'),esbuild=require('esbuild');
const compilerDependencyMs=clock()-compilerStarted;

/** Workspace modules have one CommonJS identity in the native source host.
 * Preserve lazy evaluation without Node's separate ESM/CJS namespace caches.
 * Genuine external ESM packages and explicit .mjs/.mts imports stay native. */
function rewriteWorkspaceDynamicImports(source,filename){
 // No dynamic import can be present without this token. Avoid a second
 // TypeScript parse for the numerous small, require-only workspace modules.
 if(!source.includes('import'))return source;
 const tree=ts.createSourceFile(filename,source,ts.ScriptTarget.Latest,true,
  filename.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
 const edits=[];
 function visit(node){
  if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword&&
     node.arguments.length===1&&ts.isStringLiteral(node.arguments[0])){
   const name=node.arguments[0].text;
   if((name.startsWith('./')||name.startsWith('../')||name.startsWith('@api/'))&&
      !/[?#]/.test(name)&&! /\.m(?:js|ts)$/.test(name)){
    edits.push([node.getStart(tree),node.end,
      'Promise.resolve().then(() => require('+JSON.stringify(name)+'))']);
    return;
   }
  }
  ts.forEachChild(node,visit);
 }
 visit(tree);
 for(const [start,end,text]of edits.sort((a,b)=>b[0]-a[0]))source=source.slice(0,start)+text+source.slice(end);
 return source;
}
function profileSourceStartup(sourceRoot,windowName='startup',labelRoot=sourceRoot){
 if(process.type!=='browser'||!['startup','scan'].includes(windowName))return null;
 let session,deadline,closed=false,resolveCompleted;
 const completed=new Promise(resolve=>{resolveCompleted=resolve;});
 const disconnect=()=>{try{session?.disconnect();}catch{}resolveCompleted();};
 const stop=()=>{
  if(closed)return;closed=true;clearTimeout(deadline);
  try{session.post('Profiler.stop',(error,result)=>{
   try{
    if(error||!result?.profile)return;
    const nodes=new Map(result.profile.nodes.map(node=>[node.id,node.callFrame])),times=new Map();
    // A startup aggregate can combine work before and after a chat was sent.
    // Retain only slow frames per second and the nearest workspace caller.
    const parents=new Map(),buckets=new Map();
    const scan=windowName==='scan';
    if(scan)for(const node of result.profile.nodes)for(const child of node.children||[])parents.set(child,node.id);
    const startedAt=Math.round(Date.now()-(result.profile.endTime-result.profile.startTime)/1000);
    let elapsed=0;
    const formatFrame=frame=>{
     let url=frame.url||'',label='(native)';
     if(url.startsWith('file://')){try{url=require('node:url').fileURLToPath(url);}catch{url='';}}
     const relative=url?path.relative(labelRoot,url):'';
     if(url.startsWith('node:'))label=url;
     else if(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative))label=relative.split(path.sep).join('/');
     else if(url.includes('node_modules'))label=url.replace(/\\/g,'/').split('/node_modules/').pop();
     else if(url)label='(external script)';
     const name=(frame.functionName||'(anonymous)').replace(/[^A-Za-z0-9_$ .<>()[\]-]/g,'').slice(0,80),key=name+' '+label.slice(0,180);
     return key;
    };
    const labels=new Map([...nodes].map(([id,frame])=>[id,formatFrame(frame)]));
    for(let i=0;i<(result.profile.samples||[]).length;i++){
     const id=result.profile.samples[i],key=labels.get(id),us=result.profile.timeDeltas?.[i]||0;
     elapsed+=us;
     if(!key)continue;
     times.set(key,(times.get(key)||0)+us);
     if(!scan||key.startsWith('(idle) '))continue;
     const second=Math.floor(elapsed/1e6);
     let bucket=buckets.get(second);
     if(!bucket){bucket=new Map();buckets.set(second,bucket);}
     let caller=parents.get(id),label=key;
     while(caller){
      const parent=labels.get(caller);
      if(parent&&/ (?:packages|scripts)\//.test(parent)){label+=' <- '+parent;break;}
      caller=parents.get(caller);
     }
     bucket.set(label,(bucket.get(label)||0)+us);
    }
    const slowSeconds=scan?[...buckets].flatMap(([second,frames])=>
     [...frames].filter(([,us])=>us>=100000).sort((a,b)=>b[1]-a[1]).slice(0,3)
      .map(([frame,us])=>({at:startedAt+second*1000,frame,ms:Math.round(us/1000)}))):undefined;
    const summary=[...times].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([frame,microseconds])=>({frame,ms:Math.round(microseconds/1000)}));
    console.info('[NativeSourceLoader CPU]',JSON.stringify(summary));
    // The normal logger filters info output. Keep this existing closed summary,
    // without raw samples, in the original Dev profile's existing performance log.
    void (async()=>{
     let handle;
     try{
      const receipt=require(path.join(sourceRoot,'packages/desktop-app/shared/computer-use-development.cjs')).readComputerUseDevelopment();
      if(!receipt||receipt.sourceRoot!==sourceRoot)return;
      const directory=path.join(receipt.profile,'logs'),file=path.join(directory,'perf.log');
      for(const entry of [receipt.profile,directory]){const s=await fs.promises.lstat(entry);
       if(!s.isDirectory()||s.isSymbolicLink()||await fs.promises.realpath(entry)!==entry||process.platform!=='win32'&&(s.uid!==process.getuid()||s.mode&0o022))return;}
      const before=await fs.promises.lstat(file);
      if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>64*1024*1024||process.platform!=='win32'&&(before.uid!==process.getuid()||before.mode&0o022))return;
      handle=await fs.promises.open(file,fs.constants.O_WRONLY|fs.constants.O_APPEND|(fs.constants.O_NOFOLLOW||0));
      const held=await handle.stat(),current=await fs.promises.lstat(file);
      if(current.isSymbolicLink()||held.dev!==before.dev||held.ino!==before.ino||current.dev!==held.dev||current.ino!==held.ino||held.nlink!==1)return;
      const loader=process[Symbol.for('aglit.native-source-loader-performance.v1')]?.snapshot?.();
      await handle.write(JSON.stringify({event:'NativeSourceLoaderCpu',window:windowName,preparedModules:loader?.preparedModules,modules:loader?.modules,observedAt:Date.now(),pid:process.pid,frames:summary,slowSeconds})+'\n');
     }catch{/* Diagnostics must never delay or fail native startup. */}
     finally{try{await handle?.close();}catch{}}
    })();
   }finally{disconnect();}
  });}catch{disconnect();}
 };
 try{
  // This connection remains inside this process. It opens no inspector port.
  session=new (require('node:inspector').Session)();session.connect();
  session.post('Profiler.enable');
  if(windowName==='scan')session.post('Profiler.setSamplingInterval',{interval:4000});
  session.post('Profiler.start',error=>{if(error){closed=true;clearTimeout(deadline);disconnect();}});
  if(!closed){
   deadline=setTimeout(stop,windowName==='scan'?65000:30000);deadline.unref();
   process.once('exit',()=>{clearTimeout(deadline);disconnect();});
  }
  return {stop,completed};
 }catch{disconnect();return null;}
}
function requestSourceScanProfile(sourceRoot,startupProfile,labelRoot=sourceRoot){
 const once=Symbol.for('aglit.native-source-scan-profile.v1');
 if(process[once]||process.env.AGLIT_AUTO_PROFILE==='1'||process.type!=='browser'||process.env.NODE_ENV!=='development'||process.env.AGLIT_DEV_SOURCE_ROOT!==sourceRoot)return;
 const admitted=()=>{
  try{const receipt=require(path.join(sourceRoot,'packages/desktop-app/shared/computer-use-development.cjs')).readComputerUseDevelopment();return receipt?.sourceRoot===sourceRoot;}catch{return false;}
 };
 if(!admitted())return;
 Object.defineProperty(process,once,{value:true});
 // The existing startup inspector must disconnect before the one extra window.
 void Promise.resolve(startupProfile?.completed).then(()=>{
  if(process.env.AGLIT_AUTO_PROFILE!=='1'&&admitted())profileSourceStartup(sourceRoot,'scan',labelRoot);
 }).catch(()=>{});
}
function installWorkspacePackageResolution(sourceRoot,nativeResolve){
 if(typeof nativeResolve!=='function')return null;
 const Module=require('node:module'),tsxResolve=Module._resolveFilename;
 if(tsxResolve===nativeResolve)return null;
 let baseUrl,aliases;
 try{
  const configFile=path.join(sourceRoot,'packages/desktop-app/api/tsconfig.json');
  if(process.env.TSX_TSCONFIG_PATH!==configFile)return null;
  const read=ts.readConfigFile(configFile,ts.sys.readFile),options=read.config?.compilerOptions;
  // Own paths override inherited paths. An unknown configuration retains TSX.
  if(read.error||typeof options?.baseUrl!=='string'||!options.paths||
     typeof options.paths!=='object'||Array.isArray(options.paths))return null;
  const keys=Object.keys(options.paths);
  if(!keys.length||keys.some(key=>key.split('*').length>2||!Array.isArray(options.paths[key])))return null;
  aliases=keys.map(key=>{const [prefix,suffix]=key.split('*');return request=>suffix===undefined?request===key:request.startsWith(prefix)&&request.endsWith(suffix);});
  baseUrl=path.resolve(path.dirname(configFile),options.baseUrl);
  const relative=path.relative(sourceRoot,baseUrl);
  if(relative.startsWith('..')||path.isAbsolute(relative))return null;
 }catch{return null;}
 const metrics={shortcuts:0};
 Module._resolveFilename=function(request,parent,isMain,options){
  const filename=parent?.filename,relative=typeof filename==='string'?path.relative(sourceRoot,filename):'..';
  if(typeof request==='string'&&!request.startsWith('.')&&!request.startsWith('#')&&
     !request.includes('?')&&!request.includes(':')&&!path.isAbsolute(request)&&
     !/\.[cm]?[jt]sx?$/.test(request)&&!options?.paths&&
     !relative.startsWith('..')&&!path.isAbsolute(relative)&&!filename.includes('?')&&!relative.split(path.sep).includes('node_modules')&&
     !aliases.some(matches=>matches(request))){
   let names;
   try{names=fs.readdirSync(baseUrl);}catch{return tsxResolve.call(this,request,parent,isMain,options);}
   const first=request.split('/')[0].toLowerCase();
   // Read the actual directory on EVERY lookup. New baseUrl modules, including
   // TS/JS siblings and scoped directories, immediately retain TSX precedence.
   if(!names.some(name=>{const value=name.toLowerCase();return value===first||value.startsWith(first+'.');})){
    try{const resolved=nativeResolve.call(this,request,parent,isMain,options);metrics.shortcuts++;return resolved;}
    catch{ /* TSX may resolve a TS sibling or a special package export. */ }
   }
  }
  return tsxResolve.call(this,request,parent,isMain,options);
 };
 return metrics;
}

function transformOptions(filename){
 return {loader:filename.endsWith('.tsx')?'tsx':'ts',
  sourcefile:filename,format:'cjs',platform:'node',target:'node20',sourcemap:'inline',
  tsconfigRaw:{compilerOptions:{experimentalDecorators:true,esModuleInterop:true}},logLevel:'silent'};
}
// Generation-local, optional optimization for Windows source Dev. Keep the live
// source read and module identity: edits and compiler changes must miss immediately.
const archiveName='source-transforms.json',maxArchiveBytes=64*1024*1024;
function transformKey(filename,input){
 return require('node:crypto').createHash('sha256').update(filename).update('\0').update(input).digest('hex');
}
function compilerKey(){
 return transformKey(ts.version+'|'+esbuild.version,fs.readFileSync(__filename));
}
function usePreparedModules(directory){
 return process.platform==='win32'&&process.env.NODE_ENV==='development'&&
  process.env.AGLIT_DEV_SOURCE_API==='1'&&!!directory&&path.isAbsolute(directory);
}
async function prepareSourceTransforms(inputs,sourceRoot,directory){
 if(!usePreparedModules(directory)||!process.env.AGLIT_DEV_SOURCE_INPUTS_FILE)return;
 const modules=Object.create(null),queue=inputs.values(),zlib=require('node:zlib');
 let bytes=0;
 const compile=async()=>{
  for(const entry of queue){
   if(bytes>=maxArchiveBytes)return;
   if(!/\.tsx?$/.test(entry)||entry.endsWith('.d.ts'))continue;
   const filename=path.resolve(sourceRoot,entry),relative=path.relative(sourceRoot,filename);
   if(relative.startsWith('..')||path.isAbsolute(relative)||relative.split(path.sep).includes('node_modules'))continue;
   try{
    const input=await fs.promises.readFile(filename,'utf8');
    const source=rewriteWorkspaceDynamicImports(input,filename);
    const result=await esbuild.transform(source,transformOptions(filename));
    const data=zlib.deflateSync(result.code,{level:1}).toString('base64');
    if(bytes+data.length+80>maxArchiveBytes)continue;
    modules[transformKey(filename,input)]=data;
    bytes+=data.length+80;
   }catch{/* The ordinary loader remains responsible for any source error. */}
  }
 };
 await Promise.all(Array.from({length:6},compile));
 if(!bytes)return;
 const contents=JSON.stringify({version:compilerKey(),modules});
 if(contents.length<=maxArchiveBytes)
  await fs.promises.writeFile(path.join(directory,archiveName),contents,{flag:'wx',mode:0o600});
}
function readSourceTransforms(directory){
 if(!usePreparedModules(directory))return null;
 try{
  const file=path.join(directory,archiveName),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>maxArchiveBytes)return null;
  const archive=JSON.parse(fs.readFileSync(file,'utf8'));
  return archive.version===compilerKey()?archive.modules:null;
 }catch{return null;}
}
function takePreparedCode(modules,filename,input){
 if(!modules)return;
 const key=transformKey(filename,input),data=modules[key];
 if(typeof data!=='string')return;
 delete modules[key];
 try{return require('node:zlib').inflateSync(Buffer.from(data,'base64'),{maxOutputLength:32*1024*1024}).toString('utf8');}
 catch{return undefined;}
}
// sourceRoot is the profile's canonical checkout (its receipt identity).
// moduleRoot is the tree this generation was compiled from: the checkout, or
// the profile's committed-source snapshot when Dev fell back to committed
// source. Its modules need the same compiler options as the checkout's.
function installNativeSourceModuleLoader(sourceRoot,{nativeResolve,moduleRoot=sourceRoot,outputDirectory}={}){
 if(!path.isAbsolute(sourceRoot)||fs.realpathSync(sourceRoot)!==sourceRoot)
  throw Error('Canonical native source root required');
 if(!path.isAbsolute(moduleRoot)||fs.realpathSync(moduleRoot)!==moduleRoot)
  throw Error('Canonical native module root required');
 const roots=[...new Set([moduleRoot,sourceRoot])];
 const prepared=readSourceTransforms(outputDirectory);
 const installedAt=clock(),metrics={modules:0,preparedModules:0,readMs:0,rewriteMs:0,transformMs:0,evaluateMs:0};
 const startupProfile=profileSourceStartup(sourceRoot,'startup',moduleRoot);
 const packageResolution=installWorkspacePackageResolution(moduleRoot,nativeResolve);
 const loads=[],slowModules=[];
 let report;
 const snapshot=()=>({...Object.fromEntries(Object.entries({...metrics,packageLookupShortcuts:packageResolution?.shortcuts||0,compilerDependencyMs,elapsedMs:clock()-installedAt}).map(([key,value])=>[key,Math.round(value)])),
  slowModules:slowModules.map(value=>({module:value.module,evaluateMs:Math.round(value.evaluateMs)}))});
 const scheduleReport=()=>{
  if(report||process.type!=='browser')return;
  report=setTimeout(()=>{
   report=undefined;startupProfile?.stop();
   // On a slow Windows Dev launch the first chat is often admitted only
   // after the startup profile closes. Sample this window once, in process.
   if(process.platform==='win32'&&clock()-installedAt>=3000)
    requestSourceScanProfile(sourceRoot,startupProfile,moduleRoot);
   console.info('[NativeSourceLoader]',JSON.stringify(snapshot()));
  },250);
  report.unref();
 };
 Object.defineProperty(process,Symbol.for('aglit.native-source-loader-performance.v1'),{value:Object.freeze({snapshot,profileScan:()=>requestSourceScanProfile(sourceRoot,startupProfile,moduleRoot)}),configurable:true});
 for(const extension of ['.ts','.tsx']){
  const previous=require.extensions[extension];
  require.extensions[extension]=(module,filename)=>{
   const inside=root=>{const value=path.relative(root,filename);return value.startsWith('..')||path.isAbsolute(value)?null:value;};
   const relative=roots.map(inside).find(value=>value!==null)??'..';
   if(relative.startsWith('..')||path.isAbsolute(relative)||relative.split(path.sep).includes('node_modules')){
    if(!previous)throw Error('Source module outside the registered workspace');
    return previous(module,filename);
   }
   const frame={started:clock(),childrenMs:0,compilerMs:0};loads.push(frame);
   try{
    let phase=clock();
    const input=fs.readFileSync(filename,'utf8');let duration=clock()-phase;metrics.readMs+=duration;frame.compilerMs+=duration;
    phase=clock();
    let code=takePreparedCode(prepared,filename,input);
    if(code===undefined){
     const source=rewriteWorkspaceDynamicImports(input,filename);
     duration=clock()-phase;metrics.rewriteMs+=duration;frame.compilerMs+=duration;
     phase=clock();code=esbuild.transformSync(source,transformOptions(filename)).code;
    }else metrics.preparedModules++;
    duration=clock()-phase;metrics.transformMs+=duration;frame.compilerMs+=duration;metrics.modules++;
    module._compile(code,filename);
   }finally{
    const duration=clock()-frame.started,evaluateMs=Math.max(0,duration-frame.childrenMs-frame.compilerMs);
    metrics.evaluateMs+=evaluateMs;loads.pop();
    if(loads.length)loads[loads.length-1].childrenMs+=duration;
    slowModules.push({module:relative.split(path.sep).join('/'),evaluateMs});
    slowModules.sort((a,b)=>b.evaluateMs-a.evaluateMs);if(slowModules.length>6)slowModules.length=6;
    scheduleReport();
   }
  };
 }
}
module.exports={prepareSourceTransforms,rewriteWorkspaceDynamicImports,installNativeSourceModuleLoader,installWorkspacePackageResolution};
