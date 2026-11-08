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
function profileSourceStartup(sourceRoot){
 if(process.type!=='browser')return null;
 let session,deadline,closed=false;
 const stop=()=>{
  if(closed)return;closed=true;clearTimeout(deadline);
  try{session.post('Profiler.stop',(error,result)=>{
   try{
    if(error||!result?.profile)return;
    const nodes=new Map(result.profile.nodes.map(node=>[node.id,node.callFrame])),times=new Map();
    for(let i=0;i<(result.profile.samples||[]).length;i++){
     const frame=nodes.get(result.profile.samples[i]);if(!frame)continue;
     let url=frame.url||'',label='(native)';
     if(url.startsWith('file://')){try{url=require('node:url').fileURLToPath(url);}catch{url='';}}
     const relative=url?path.relative(sourceRoot,url):'';
     if(url.startsWith('node:'))label=url;
     else if(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative))label=relative.split(path.sep).join('/');
     else if(url.includes('node_modules'))label=url.replace(/\\/g,'/').split('/node_modules/').pop();
     else if(url)label='(external script)';
     const name=(frame.functionName||'(anonymous)').replace(/[^A-Za-z0-9_$ .<>()[\]-]/g,'').slice(0,80),key=name+' '+label.slice(0,180);
     times.set(key,(times.get(key)||0)+(result.profile.timeDeltas?.[i]||0));
    }
    console.info('[NativeSourceLoader CPU]',JSON.stringify([...times].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([frame,microseconds])=>({frame,ms:Math.round(microseconds/1000)}))));
   }finally{try{session.disconnect();}catch{}}
  });}catch{try{session?.disconnect();}catch{}}
 };
 try{
  // This connection remains inside this process. It opens no inspector port.
  session=new (require('node:inspector').Session)();session.connect();
  session.post('Profiler.enable');session.post('Profiler.start',error=>{if(error)stop();});
  deadline=setTimeout(stop,30000);deadline.unref();
  process.once('exit',()=>{clearTimeout(deadline);try{session.disconnect();}catch{}});
  return {stop};
 }catch{try{session?.disconnect();}catch{}return null;}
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
function installNativeSourceModuleLoader(sourceRoot,{nativeResolve}={}){
 if(!path.isAbsolute(sourceRoot)||fs.realpathSync(sourceRoot)!==sourceRoot)
  throw Error('Canonical native source root required');
 const installedAt=clock(),metrics={modules:0,readMs:0,rewriteMs:0,transformMs:0,evaluateMs:0};
 const startupProfile=profileSourceStartup(sourceRoot);
 const packageResolution=installWorkspacePackageResolution(sourceRoot,nativeResolve);
 const loads=[],slowModules=[];
 let report;
 const snapshot=()=>({...Object.fromEntries(Object.entries({...metrics,packageLookupShortcuts:packageResolution?.shortcuts||0,compilerDependencyMs,elapsedMs:clock()-installedAt}).map(([key,value])=>[key,Math.round(value)])),
  slowModules:slowModules.map(value=>({module:value.module,evaluateMs:Math.round(value.evaluateMs)}))});
 const scheduleReport=()=>{
  if(report||process.type!=='browser')return;
  report=setTimeout(()=>{report=undefined;startupProfile?.stop();console.info('[NativeSourceLoader]',JSON.stringify(snapshot()));},250);
  report.unref();
 };
 Object.defineProperty(process,Symbol.for('aglit.native-source-loader-performance.v1'),{value:Object.freeze({snapshot}),configurable:true});
 for(const extension of ['.ts','.tsx']){
  const previous=require.extensions[extension];
  require.extensions[extension]=(module,filename)=>{
   const relative=path.relative(sourceRoot,filename);
   if(relative.startsWith('..')||path.isAbsolute(relative)||relative.split(path.sep).includes('node_modules')){
    if(!previous)throw Error('Source module outside the registered workspace');
    return previous(module,filename);
   }
   const frame={started:clock(),childrenMs:0,compilerMs:0};loads.push(frame);
   try{
    let phase=clock();
    const input=fs.readFileSync(filename,'utf8');let duration=clock()-phase;metrics.readMs+=duration;frame.compilerMs+=duration;
    phase=clock();const source=rewriteWorkspaceDynamicImports(input,filename);duration=clock()-phase;metrics.rewriteMs+=duration;frame.compilerMs+=duration;
    phase=clock();const result=esbuild.transformSync(source,{loader:extension==='.tsx'?'tsx':'ts',
     sourcefile:filename,format:'cjs',platform:'node',target:'node20',sourcemap:'inline',
     tsconfigRaw:{compilerOptions:{experimentalDecorators:true,esModuleInterop:true}},logLevel:'silent'});
    duration=clock()-phase;metrics.transformMs+=duration;frame.compilerMs+=duration;metrics.modules++;
    module._compile(result.code,filename);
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
module.exports={rewriteWorkspaceDynamicImports,installNativeSourceModuleLoader,installWorkspacePackageResolution};
