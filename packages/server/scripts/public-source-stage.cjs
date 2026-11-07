const fs=require('node:fs'),path=require('node:path');
const {builtinModules}=require('node:module');
const esbuild=require('esbuild');
const {publicSourceContent,isPrivateIdentitySource}=require('./public-source-content.cjs');
const emptyData={
 'managed-device-registry.json':[],
 'hosted-sites.json':[],
 'release-operators.json':[],
 'team-device-roster.json':{companies:[],workspaces:[],workspaceIdByVanityToken:{}},
 'registered-device-catalog.json':{devices:[],runtimeRegistrations:[]},
};
function privateData(file){const normalized=file.split(path.sep).join('/');return normalized.includes('/pipeline-app/data/');}
function publicInput(file,root){const relative=path.relative(root,file).split(path.sep).join('/');return !relative.startsWith('../')&&!path.isAbsolute(relative)&&(!relative.startsWith('node_modules/')||relative.startsWith('node_modules/@aglit-ai/'));}
async function stagePublicSource(root,pkg,temporary,aliases,define,entry=path.join(pkg,'src/worker.ts')){
 const resolvedBare=new Map();
 const plugin={name:'enterprise-public-source',setup(build){
  build.onLoad({filter:/\.ts$/},args=>isPrivateIdentitySource(args.path)?{contents:publicSourceContent(args.path,fs.readFileSync(args.path)),loader:'ts'}:undefined);
  build.onResolve({filter:/.*/},args=>{if(args.path.startsWith('.')||path.isAbsolute(args.path)){const file=path.resolve(args.resolveDir,args.path),normalized=file.split(path.sep).join('/'),parts=normalized.split('/');if(normalized.includes('/pipeline-app/workspaces/')||parts.some(part=>part==='.env'||part.startsWith('.env.')||part==='.npmrc')||['.pem','.key','.p12','.pfx'].includes(path.extname(file)))throw Error('Private source import forbidden');}});
  build.onResolve({filter:/\.json$/},args=>{
   const file=path.resolve(args.resolveDir,args.path);
   if(!privateData(file))return;
   if(!Object.hasOwn(emptyData,path.basename(file)))throw Error('Unknown private deployment data import: '+path.basename(file));
   return {path:file,namespace:'private-managed-data'};
  });
  build.onLoad({filter:/.*/,namespace:'private-managed-data'},args=>({contents:JSON.stringify(emptyData[path.basename(args.path)]),loader:'json'}));
  build.onResolve({filter:/^@aglit-ai\//},async args=>{
   if(args.pluginData?.enterpriseResolve)return;
   const resolved=await build.resolve(args.path,{resolveDir:args.resolveDir,kind:args.kind,pluginData:{enterpriseResolve:true}});
   if(resolved.errors.length)throw Error('Workspace dependency unavailable');
   if(privateData(resolved.path)){if(!Object.hasOwn(emptyData,path.basename(resolved.path)))throw Error('Unknown private deployment data import');return {path:resolved.path,namespace:'private-managed-data'};}
   resolvedBare.set(args.path,resolved.path);
   return {path:resolved.path,namespace:resolved.namespace,external:resolved.external,sideEffects:resolved.sideEffects};
  });
 }};
 const metadata=await esbuild.build({entryPoints:[entry],absWorkingDir:root,bundle:true,write:false,metafile:true,platform:'browser',format:'esm',target:'es2022',conditions:['workerd','worker','browser'],external:[...builtinModules.flatMap(name=>[name,'node:'+name]),'cloudflare:*'],alias:aliases,define,plugins:[plugin],logLevel:'silent'});
 const stage=path.join(temporary,'public-source');fs.mkdirSync(stage,{mode:0o700});
 fs.symlinkSync(path.join(root,'node_modules'),path.join(stage,'node_modules'),'dir');
 const destination=file=>{
  const relative=path.relative(root,file);
  return relative.startsWith('node_modules'+path.sep+'@aglit-ai'+path.sep)
   ?path.join(stage,'workspace-modules',relative.slice(('node_modules'+path.sep).length))
   :path.join(stage,relative);
 };
 const copied=new Set();
 function copy(file){
  const normalized=file.split(path.sep).join('/'),parts=normalized.split('/');if(normalized.includes('/pipeline-app/workspaces/')||parts.some(part=>part==='.env'||part.startsWith('.env.')||part==='.npmrc')||['.pem','.key','.p12','.pfx'].includes(path.extname(file)))throw Error('Private source input forbidden: '+path.relative(root,file));
  if(copied.has(file))return;copied.add(file);
  if(!publicInput(file,root))return;
  const target=destination(file);if(!target.startsWith(stage+path.sep))throw Error('Source outside public staging root');
  fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
  if(privateData(file))fs.writeFileSync(target,JSON.stringify(emptyData[path.basename(file)]));
  else if(isPrivateIdentitySource(file))fs.writeFileSync(target,publicSourceContent(file,fs.readFileSync(file)));
  else fs.copyFileSync(file,target);
 }
 for(const input of Object.keys(metadata.metafile.inputs)){
  const file=input.startsWith('private-managed-data:')?input.slice('private-managed-data:'.length):path.resolve(root,input);
  if(!publicInput(file,root))continue;
  copy(file);
  let directory=path.dirname(file);
  while(directory.startsWith(root+path.sep)){
   const manifest=path.join(directory,'package.json');if(fs.existsSync(manifest))copy(manifest);
   const parent=path.dirname(directory);if(parent===directory)break;directory=parent;
  }
 }
 const mapped={};
 for(const [name,file]of Object.entries(aliases))mapped[name]=publicInput(file,root)?destination(file):file;
 for(const [name,file]of resolvedBare)if(publicInput(file,root))mapped[name]=destination(file);
 return {main:destination(entry),alias:mapped,stage};
}
module.exports={stagePublicSource};
