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
function installNativeSourceModuleLoader(sourceRoot){
 if(!path.isAbsolute(sourceRoot)||fs.realpathSync(sourceRoot)!==sourceRoot)
  throw Error('Canonical native source root required');
 const installedAt=clock(),metrics={modules:0,readMs:0,rewriteMs:0,transformMs:0,evaluateMs:0};
 const loads=[],slowModules=[];
 let report;
 const snapshot=()=>({...Object.fromEntries(Object.entries({...metrics,compilerDependencyMs,elapsedMs:clock()-installedAt}).map(([key,value])=>[key,Math.round(value)])),
  slowModules:slowModules.map(value=>({module:value.module,evaluateMs:Math.round(value.evaluateMs)}))});
 const scheduleReport=()=>{
  if(report||process.type!=='browser')return;
  report=setTimeout(()=>{report=undefined;console.info('[NativeSourceLoader]',JSON.stringify(snapshot()));},250);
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
module.exports={rewriteWorkspaceDynamicImports,installNativeSourceModuleLoader};
