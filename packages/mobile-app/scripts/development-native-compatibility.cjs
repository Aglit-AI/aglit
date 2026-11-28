'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const header='x-aglit-native-compatibility';
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const excluded=new Set(['Pods','build','node_modules','target','__pycache__','xcuserdata','.git','.expo']);
const recipes=['start-development-client.cjs','prepare-development-client.cjs','patch-development-bundle.cjs','configure-development-bundle.cjs','development-native-compatibility.cjs','templates/development-scene-lifecycle.swift','templates/development-bundle-connection.swift'].map(name=>'packages/mobile-app/scripts/'+name);
function compatibility(root,{sourceRef=null}={}){
 root=fs.realpathSync(root);
 const args=[path.join(root,'scripts/mobile/release-native-inputs.py'),'--source-inputs-only'];
 if(sourceRef!==null){if(!/^[a-f0-9]{40}$/.test(sourceRef))throw Error('Exact native source revision required');args.push('--source-ref',sourceRef);}
 const inventory=JSON.parse(execFileSync('python3',args,{cwd:root,encoding:'utf8',timeout:15000,maxBuffer:1024*1024}));
 if(inventory.version!==1||!inventory.inputs||Object.keys(inventory.inputs).length>256)throw Error('Official native source inventory required');
 const ignored=name=>name.split('/').some(part=>excluded.has(part)||part.startsWith('.'));
 let ios=[];
 if(sourceRef){ios=execFileSync('git',['ls-tree','-r','-z','--name-only',sourceRef,'--','packages/mobile-app/ios'],{cwd:root,encoding:'utf8',timeout:10000,maxBuffer:1024*1024}).split('\0').filter(name=>name&&!ignored(name));}
 else{
  const walk=relative=>{for(const entry of fs.readdirSync(path.join(root,relative),{withFileTypes:true})){const name=relative+'/'+entry.name;if(ignored(name))continue;if(entry.isDirectory())walk(name);else if(entry.isFile())ios.push(name);else throw Error('Original authored native files required');if(ios.length>2000)throw Error('Bounded native source closure required');}};
  walk('packages/mobile-app/ios');
 }
 if(!ios.length||ios.length>2000)throw Error('Authored iOS source closure required');
 const inputs={...inventory.inputs},generation={};
 const names=[...new Set([...Object.keys(inputs),...ios,...recipes,'packages/mobile-app/package.json','pnpm-lock.yaml'])].sort();
 for(const name of names){
  if(name.startsWith('/')||name.split('/').includes('..'))throw Error('Relative native source required');
  let bytes;
  if(sourceRef)bytes=execFileSync('git',['show',sourceRef+':'+name],{cwd:root,timeout:10000,maxBuffer:24*1024*1024});
  else{
   const file=path.join(root,name),before=fs.lstatSync(file,{bigint:true});
   if(!before.isFile()||before.isSymbolicLink()||before.size>24n*1024n*1024n)throw Error('Original bounded native input required');
   bytes=fs.readFileSync(file);const after=fs.lstatSync(file,{bigint:true});
   if(['dev','ino','size','mtimeNs','ctimeNs'].some(key=>before[key]!==after[key]))throw Error('Native source changed during proof');
   generation[name]=['dev','ino','size','mtimeNs','ctimeNs'].map(key=>after[key].toString());
  }
  const digest=sha(bytes);if(inputs[name]&&inputs[name]!==digest)throw Error('Official native input changed during proof');inputs[name]=digest;
 }
 const ordered=Object.fromEntries(Object.keys(inputs).sort().map(name=>[name,inputs[name]]));
 return {version:1,fingerprint:sha(JSON.stringify({version:1,platform:'ios',inputs:ordered})),inputs:ordered,generation:sourceRef?null:sha(JSON.stringify(generation))};
}
function servedFingerprint(proof,root){
 const receiptPath=process.env.AGLIT_METRO_NATIVE_LAYER_RECEIPT;
 if(!receiptPath)return proof.fingerprint;
 const stat=fs.lstatSync(receiptPath);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||stat.size>131072)throw Error('Owned native layer receipt required');
 const receipt=JSON.parse(fs.readFileSync(receiptPath,'utf8'));
 if(receipt.version!==1||receipt.kind!=='aglit-reviewed-native-layer-v1'||receipt.sourceRoot!==fs.realpathSync(root)||!/^[a-f0-9]{40}$/.test(receipt.nativeRef))throw Error('Bound native layer receipt required');
 const fingerprint=inputs=>sha(JSON.stringify({version:1,platform:'ios',inputs:Object.fromEntries(Object.keys(inputs).sort().map(name=>[name,inputs[name]]))}));
 if(!receipt.compiledInputs||!receipt.observedInputs||!Array.isArray(receipt.reviewedChanges)||receipt.reviewedChanges.length>8)throw Error('Complete reviewed native layer required');
 const names=Object.keys(proof.inputs).sort();
 // The source proof defines the complete closure. The receipt must cover
 // every input on both sides even when a signed cohort adds native files.
 if(JSON.stringify(names)!==JSON.stringify(Object.keys(receipt.compiledInputs).sort())||JSON.stringify(names)!==JSON.stringify(Object.keys(receipt.observedInputs).sort()))throw Error('Exact native closure required');
 if(names.some(name=>! /^[a-f0-9]{64}$/.test(receipt.compiledInputs[name])||proof.inputs[name]!==receipt.observedInputs[name]))throw Error('Unreviewed native source change');
 const changed=names.filter(name=>receipt.compiledInputs[name]!==receipt.observedInputs[name]);
 if(JSON.stringify(changed)!==JSON.stringify([...receipt.reviewedChanges].sort())||fingerprint(receipt.compiledInputs)!==receipt.compiledFingerprint||fingerprint(receipt.observedInputs)!==proof.fingerprint)throw Error('Native layer provenance mismatch');
 return receipt.compiledFingerprint;
}
function installServerProof(server,root,servingPaths=[]){
 if(!server||typeof server.prependListener!=='function')throw Error('Actual Metro HTTP server required');
 const bindings=[...new Set([root,...servingPaths])].map(original=>{const resolved=fs.realpathSync(original),stat=fs.statSync(resolved);if(!stat.isDirectory())throw Error('Actual Metro source directories required');return {original,resolved,dev:stat.dev,ino:stat.ino};});
 const originalBindings=()=>bindings.every(binding=>{try{const resolved=fs.realpathSync(binding.original),stat=fs.statSync(resolved);return resolved===binding.resolved&&stat.dev===binding.dev&&stat.ino===binding.ino;}catch{return false;}});
 server.prependListener('request',(request,response)=>{
  if(request.method!=='GET')return;
  let before;try{if(!originalBindings())return;before=compatibility(root);}catch{return;}
  // Signed iOS Dev clients revalidate by ETag. Metro validates its graph
  // with an exact Last-Modified date, so use a weak tag for that same date.
  const bundle=request.url?.split('?')[0].endsWith('.bundle');
  const tag=bundle&&typeof request.headers['if-none-match']==='string'?
   /^W\/"aglit-metro-(\d{1,10})"$/.exec(request.headers['if-none-match']):null;
  if(tag&&!request.headers['if-modified-since']){
   request.headers['if-modified-since']=new Date(Number(tag[1])*1000).toUTCString();
   delete request.headers['if-none-match'];
  }
  const writeHead=response.writeHead;
  response.writeHead=function(...args){
   try{
    const after=compatibility(root);
    if(originalBindings()&&after.fingerprint===before.fingerprint&&after.generation===before.generation){
     this.setHeader(header,servedFingerprint(after,root));
     if(bundle&&(args[0]===200||args[0]===304)&&!this.hasHeader('etag')){
      const modified=this.getHeader('last-modified')??(args[0]===304?request.headers['if-modified-since']:undefined);
      const timestamp=typeof modified==='string'?Date.parse(modified):NaN;
      if(Number.isFinite(timestamp))this.setHeader('etag','W/"aglit-metro-'+Math.floor(timestamp/1000)+'"');
     }
    }
   }catch{}
   return writeHead.apply(this,args);
  };
 });
}
module.exports={compatibility,installServerProof,header,servedFingerprint};
