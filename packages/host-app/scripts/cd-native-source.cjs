'use strict';
// The package command owns its authored native inputs, including a retained
// sparse checkout created before the vendor setup source was introduced.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const leaves=Object.freeze(['customer-vendor-bootstrap.schema.json','customer-vendor-consumer.schema.json','customer-vendor-bootstrap-native.swift','customer-vendor-bootstrap.swift'].map(name=>'scripts/vm/mac/'+name));
function materializeNativeSource(source,revision,macAppStore=false){
 const fail=()=>{throw Error('Exact authored Host native source closure is required');};
 if(typeof source!=='string'||!path.isAbsolute(source)||path.resolve(source)!==source||fs.realpathSync(source)!==source||!/^[a-f0-9]{40}$/.test(revision||'')||typeof macAppStore!=='boolean')fail();
 const environment={...process.env,GIT_TERMINAL_PROMPT:'0'};
 for(const key of Object.keys(environment))if(key.startsWith('GIT_')&&key!=='GIT_TERMINAL_PROMPT')delete environment[key];
 const git=(args,input,timeout=30000)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-C',source,...args],{encoding:'utf8',stdio:[input===undefined?'ignore':'pipe','pipe','pipe'],timeout,maxBuffer:1048576,...(input===undefined?{}:{input}),env:environment}).trim();
 if(git(['rev-parse','--show-toplevel'])!==source||git(['rev-parse','HEAD'])!==revision)fail();
 const inputs=macAppStore?[...leaves,'packages/desktop-app/native/mac-store-vm-engine.swift']:leaves;
 const missing=[];
 for(const leaf of inputs){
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
 for(const leaf of inputs){const file=path.join(source,leaf),stat=fs.lstatSync(file),match=/^100644 blob ([a-f0-9]{40})\t/.exec(git(['ls-tree',revision,'--',leaf]));if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||!match||git(['hash-object','--no-filters','--',file])!==match[1])fail();}
 if(macAppStore)hydrateMacStoreCatalogs(revision,git);
}
function hydrateMacStoreCatalogs(revision,git){
 let stage='origin';const started=process.hrtime.bigint();
 const read=args=>{const remaining=60000-Number((process.hrtime.bigint()-started)/1000000n);if(remaining<=0)throw Error();return git(args,undefined,Math.min(5000,remaining));};
 try{
  const origin=read(['remote','get-url','origin']);if(!origin)throw Error();
  let promisors;try{promisors=read(['config','--bool','--get-regexp','^remote\\..*\\.promisor$']).split('\n');}catch(error){if(error.status!==1)throw error;promisors=[];}
  if(new Set(promisors).size!==promisors.length||promisors.some(row=>{const match=/^remote\.([^\s]+)\.promisor (true|false)$/.exec(row);return !match||match[2]==='true'&&match[1]!=='origin';}))throw Error();
  stage='history';if(read(['rev-parse','--is-shallow-repository'])!=='false')throw Error();
  for(const [name,maximum]of [['customer-mac-store-baseline-catalog.json',262144],['customer-mac-vendor-image-catalog.json',65536]]){
   const file='packages/host-setup-shared/src/contracts/'+name;
   const history=read(['log','--full-history','--format=%H','--max-count=257',revision,'--',file]).split('\n');
   if(!history.length||history.length>256||new Set(history).size!==history.length||history.some(value=>!/^[a-f0-9]{40}$/.test(value)))throw Error();
   stage='blob';for(const commit of history){
    const match=/^100644 blob ([a-f0-9]{40})\t(.+)$/.exec(read(['ls-tree',commit,'--',file]));if(!match||match[2]!==file)throw Error();
    const size=read(['cat-file','-s',match[1]]);if(!/^[1-9][0-9]{0,8}$/.test(size)||Number(size)>maximum)throw Error();
    read(['show',commit+':'+file]);
   }
   stage='history';
  }
  stage='stability';if(read(['rev-parse','HEAD'])!==revision||read(['remote','get-url','origin'])!==origin)throw Error();
 }catch{throw Error('Mac App Store catalog history preparation failed ('+stage+'); preserve source and check original Git access before compiling.');}
}
module.exports={materializeNativeSource};
