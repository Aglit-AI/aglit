'use strict';
// The package command owns its authored native inputs, including a retained
// sparse checkout created before the vendor setup source was introduced.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const leaves=Object.freeze(['customer-vendor-bootstrap.schema.json','customer-vendor-consumer.schema.json','customer-vendor-bootstrap-native.swift','customer-vendor-bootstrap.swift'].map(name=>'scripts/vm/mac/'+name));
function materializeNativeSource(source,revision){
 const fail=()=>{throw Error('Exact authored Host native source closure is required');};
 if(typeof source!=='string'||!path.isAbsolute(source)||path.resolve(source)!==source||fs.realpathSync(source)!==source||!/^[a-f0-9]{40}$/.test(revision||''))fail();
 const environment={...process.env,GIT_TERMINAL_PROMPT:'0'};
 for(const key of Object.keys(environment))if(key.startsWith('GIT_')&&key!=='GIT_TERMINAL_PROMPT')delete environment[key];
 const git=(args,input)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-C',source,...args],{encoding:'utf8',stdio:[input===undefined?'ignore':'pipe','pipe','pipe'],timeout:30000,maxBuffer:1048576,...(input===undefined?{}:{input}),env:environment}).trim();
 if(git(['rev-parse','--show-toplevel'])!==source||git(['rev-parse','HEAD'])!==revision)fail();
 const missing=[];
 for(const leaf of leaves){
  const tree=git(['ls-tree',revision,'--',leaf]),match=/^100644 blob ([a-f0-9]{40})\t(.+)$/.exec(tree);
  if(!match||match[2]!==leaf||git(['ls-files','--stage','--',leaf])!=='100644 '+match[1]+' 0\t'+leaf)fail();
  const file=path.join(source,leaf);
  for(let parent=path.dirname(file);parent!==path.dirname(source);parent=path.dirname(parent)){
   try{const stat=fs.lstatSync(parent);if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(parent)!==parent||process.getuid&&(stat.uid!==process.getuid()||stat.mode&0o022))fail();}
   catch(error){if(error.code!=='ENOENT')throw error;}
   if(parent===source)break;
  }
  let stat;try{stat=fs.lstatSync(file);}catch(error){if(error.code!=='ENOENT')throw error;}
  if(stat){if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||git(['hash-object','--no-filters','--',file])!==match[1])fail();}
  else{if(git(['ls-files','-v','--',leaf])!=='S '+leaf)fail();missing.push(leaf);}
 }
 if(missing.length){
  if(git(['config','--bool','core.sparseCheckout'])!=='true'||git(['config','--bool','core.sparseCheckoutCone'])!=='false')fail();
  git(['sparse-checkout','add','--stdin'],missing.map(leaf=>'/'+leaf).join('\n')+'\n');
 }
 if(git(['rev-parse','HEAD'])!==revision)fail();
 for(const leaf of leaves){const file=path.join(source,leaf),stat=fs.lstatSync(file),match=/^100644 blob ([a-f0-9]{40})\t/.exec(git(['ls-tree',revision,'--',leaf]));if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||!match||git(['hash-object','--no-filters','--',file])!==match[1])fail();}
}
module.exports={materializeNativeSource};
