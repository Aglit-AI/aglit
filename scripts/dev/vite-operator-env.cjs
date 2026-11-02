'use strict';
// Vite 8's canonical parser/expander, with only its filesystem boundary replaced.
// The ordinary CLI/dev path continues through Vite's own loadEnv unchanged.
const path=require('node:path');
const {createRequire}=require('node:module');
const {parseEnv}=require('node:util');
const {operatorConfigurationRoots,readOperatorFile}=require('../deploy/pipeline-operator-config.cjs');
function prefixesFor(value,allowEmptyPrefix){
 const prefixes=Array.isArray(value)?value:[value];
 if(prefixes.some(prefix=>typeof prefix!=='string'||!allowEmptyPrefix&&prefix===''))throw Error('Explicit nonempty public Vite environment prefixes required');
 return prefixes;
}
function context(packageRoot,mode){
 if(process.env.AGLIT_PIPELINE_SOURCE_COMMIT===undefined)return null;
 if(typeof mode!=='string'||mode==='local'||/[\\/\0]/.test(mode))throw Error('Invalid pipeline Vite mode');
 const sourceRoot=path.resolve(packageRoot,'../..'),packagePath=path.relative(sourceRoot,packageRoot).split(path.sep).join('/');
 const roots=operatorConfigurationRoots({sourceRoot,packagePath});
 const names=['.env','.env.local','.env.'+mode,'.env.'+mode+'.local'];
 const parsed=Object.fromEntries(names.flatMap(name=>{
  const bytes=readOperatorFile(path.join(roots.operatorPackageRoot,name),{bound:true,maximumBytes:262144});
  return bytes?Object.entries(parseEnv(bytes.toString('utf8'))):[];
 }));
 // Match Vite's side effects before expansion. Private values stay in this
 // process; only the final explicit prefixes enter the browser configuration.
 if(parsed.NODE_ENV&&process.env.VITE_USER_NODE_ENV===undefined)process.env.VITE_USER_NODE_ENV=parsed.NODE_ENV;
 if(parsed.BROWSER&&process.env.BROWSER===undefined)process.env.BROWSER=parsed.BROWSER;
 if(parsed.BROWSER_ARGS&&process.env.BROWSER_ARGS===undefined)process.env.BROWSER_ARGS=parsed.BROWSER_ARGS;
 return parsed;
}
function resolve(parsed,mode,loadEnv,prefixes,packageRoot){
 const runtimeRequire=createRequire(path.join(packageRoot,'package.json'));
 if(typeof loadEnv!=='function')throw Error('Canonical Vite loadEnv required');
 // Use the real dotenv-expand implementation, including reverse references,
 // escaped dollars, defaults and ambient precedence. No substitute grammar.
 const expanded={...parsed};runtimeRequire('dotenv-expand').expand({parsed:expanded,processEnv:{...process.env}});
 const result=Object.fromEntries(Object.entries(expanded).filter(([key])=>prefixes.some(prefix=>key.startsWith(prefix))));
 // Vite owns Task environment integration and the final ambient override.
 // Passing false prevents it reopening private original files by pathname.
 return {...result,...loadEnv(mode,false,prefixes)};
}
function loadOperatorViteEnvironment({packageRoot,mode,loadEnv,prefixes='VITE_',allowEmptyPrefix=false}){
 const parsed=context(packageRoot,mode);if(parsed===null)return null;
 return resolve(parsed,mode,loadEnv,prefixesFor(prefixes,allowEmptyPrefix),packageRoot);
}
function createOperatorViteEnvironmentPlugin({packageRoot,mode,loadEnv}){
 const parsed=context(packageRoot,mode);if(parsed===null)return null;
 return {name:'aglit-pipeline-operator-environment',enforce:'pre',configResolved(config){
  const prefixes=prefixesFor(config.envPrefix??'VITE_',false);
  const loaded=resolve(parsed,mode,loadEnv,prefixes,packageRoot);
  // Vite always assigns these built-ins after user environment values.
  for(const [key,value] of Object.entries(loaded))if(!['BASE_URL','MODE','DEV','PROD'].includes(key))config.env[key]=value;
 }};
}
module.exports={loadOperatorViteEnvironment,createOperatorViteEnvironmentPlugin};
