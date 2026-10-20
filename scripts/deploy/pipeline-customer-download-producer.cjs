'use strict';
// Protected references only. This surface cannot select a command, credential,
// public destination, signer, readiness override or another physical host.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const admission=require('./pipeline-host-producer-admission.cjs');
const schema=require('./pipeline-customer-download-producer.schema.json');
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
function platformFor(resource){return resource==='customer-download-mac'?'mac':resource==='customer-download-win'?'win':null;}
function nativePlatform(){return process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;}
function references(config){
 const values=config.customerDownloadProducers??[];
 if(!Array.isArray(values)||values.length>2)throw Error('Bounded customer download producer references required');
 for(const value of values){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==schema.items.required.slice().sort().join(',')||value.kind!==schema.items.properties.kind.const||!['mac','win'].includes(value.platform)||value.storage!=='r2'||typeof value.recipeId!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(value.recipeId)||typeof value.qualificationDirectory!=='string'||value.qualificationDirectory.length>4096||!path.isAbsolute(value.qualificationDirectory)||path.resolve(value.qualificationDirectory)!==value.qualificationDirectory||/[\x00-\x1f\x7f]/.test(value.qualificationDirectory))throw Error('Closed protected customer download reference required');
 }
 if(new Set(values.map(v=>v.platform)).size!==values.length)throw Error('One customer download producer per native platform required');
 return values;
}
function recipeFor(config,platform){
 const profile=references(config).find(p=>p.platform===platform);if(!profile)return null;
 const recipes=config.hostControllerProducerRecipes;
 if(!Array.isArray(recipes)||recipes.length>20)throw Error('Existing protected native host recipes required');
 const matches=recipes.map(admission.parseRecipe).filter(p=>p.recipeId===profile.recipeId);
 if(matches.length!==1||matches[0].platform!==platform||matches[0].buildFlavor!==undefined)throw Error('One full customer host recipe required; managed VM artifacts cannot be public downloads');
 return{profile,recipe:matches[0]};
}
function usesContinuousVersion(config,platform){return platform==='mac'&&recipeFor(config,platform)?.recipe.setupSource==='official-vendor-image';}
function select(config,platform,sourceCommit,sourceTree,versionString){
 if(!['mac','win'].includes(platform)||![sourceCommit,sourceTree].every(s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s))||typeof versionString!=='string'||!/^\d+\.\d+\.\d+$/.test(versionString))throw Error('Exact native customer source/version required');
 const selected=recipeFor(config,platform);if(!selected)return null;
 const {profile,recipe}=selected,reference=admission.reference(recipe,sourceCommit,sourceTree);admission.assertRecipePolicy(config,reference);
 if(platform==='mac'&&recipe.publisherIdentity!=='Developer ID Application: Aglit AI, Inc. (8DVJD3J343)')throw Error('Existing customer package publisher identity differs from the protected recipe');
 if(platform==='win'&&!recipe.windowsPublisher&&config.allowUnsignedWindows!==true)throw Error('Existing explicit Windows publication policy required');
 if(platform==='win'&&recipe.windowsPublisher)throw Error('The existing R2 customer Windows publisher supports only the explicitly admitted unsigned policy');
 // The fresh-vendor customer artifact uses the same frozen-source version as
 // normal Package CD. Historical factory/Windows selections keep v1 semantics.
 if(platform==='mac'&&recipe.setupSource==='official-vendor-image')versionString=require('./package-release-version.cjs').packageVersion(config.repo||path.resolve(__dirname,'../..'),'host-app',sourceCommit,true);
 const {kind,recipeId,policyRevision,repository,branch,...fields}=recipe;
 const producer=require('./pipeline-host-producer.cjs').parse({...fields,kind:'aglit-pipeline-host-producer-v1',sourceCommit});
 const inputSha256=sha(canonical({recipe,sourceCommit,sourceTree,versionString,storage:profile.storage}));
 return{profile,producer,reference,inputSha256,summary:{platform,sourceCommit,inputSha256,versionString,storage:profile.storage,observedAt:Date.now()}};
}
function adapterAvailable(root=path.resolve(__dirname,'../..')){
 // The final installer producer is a source-owned fixed module, never a hook
 // selected by config. Missing native evidence support stays unconnected.
 const file=path.join(root,'scripts/deploy/pipeline-customer-download-acceptance.cjs');
 try{const stat=fs.lstatSync(file);return stat.isFile()&&!stat.isSymbolicLink()&&fs.realpathSync(file)===file;}catch{return false;}
}
module.exports={platformFor,nativePlatform,references,select,usesContinuousVersion,adapterAvailable,canonical,sha};
