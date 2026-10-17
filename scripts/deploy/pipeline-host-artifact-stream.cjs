'use strict';
// A runner-owned child writes only these admitted bytes into an exclusive file.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const schema=require('./pipeline-host-artifact-source.schema.json').$defs.output;
const diskBudget=require('./pipeline-disk-budget.cjs');
function createArtifactOutput(value){
 const need=ok=>{if(!ok)throw Error('Bounded private host artifact output required');};
 need(process.platform==='darwin'&&value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===schema.required.slice().sort().join(','));
 need(typeof value.path==='string'&&value.path.length<=4096&&path.isAbsolute(value.path)&&path.resolve(value.path)===value.path&&Number.isSafeInteger(value.size)&&value.size>=1&&Number.isSafeInteger(value.maximum)&&value.size<=value.maximum&&value.maximum<=8*1024**3&&typeof value.sha256==='string'&&/^[a-f0-9]{64}$/.test(value.sha256)&&Number.isSafeInteger(value.minimumFreeBytes)&&value.minimumFreeBytes>=diskBudget.RUNNING_RESERVE_BYTES&&Number.isSafeInteger(value.minimumFreeBytes+value.size));
 const parent=path.dirname(value.path),st=fs.lstatSync(parent);need(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync(parent)===parent&&!(st.mode&0o077)&&st.uid===process.getuid());
 const budgetConfig={stateDirectory:parent,artifactDirectory:parent,releasePipelineDirectory:parent,minimumBuildFreeBytes:value.minimumFreeBytes};
 diskBudget.assertBuildCapacity(budgetConfig,{minimum:value.minimumFreeBytes+value.size});
 const fd=fs.openSync(value.path,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600),hash=crypto.createHash('sha256');
 let size=0,failed=false,closed=false,cancelChild=()=>{},stopWatch=()=>{};
 const abort=()=>{failed=true;try{stopWatch();}catch{/* Cleanup must remain non-throwing. */}if(!closed){closed=true;try{fs.closeSync(fd);}catch{/* No secondary exception may escape a child close handler. */}}};
 try{stopWatch=diskBudget.watch(budgetConfig,()=>{failed=true;cancelChild();});}catch(error){abort();throw error;}
 return{
  onPressure(callback){need(typeof callback==='function');cancelChild=callback;if(failed)cancelChild();},
  write(bytes){
   if(closed||failed||!Buffer.isBuffer(bytes)||size+bytes.length>value.size){failed=true;return false;}
   try{const disk=fs.statfsSync(parent),free=disk.bavail*disk.bsize;if(!Number.isSafeInteger(free)||free-bytes.length<value.minimumFreeBytes){failed=true;return false;}let offset=0;while(offset<bytes.length){const count=fs.writeSync(fd,bytes,offset,bytes.length-offset);if(count<1)throw Error('Incomplete artifact write');offset+=count;}size+=bytes.length;hash.update(bytes);return true;}catch{failed=true;return false;}
  },
  finish(success){
   if(closed)return false;
   try{if(!success||failed||size!==value.size||hash.digest('hex')!==value.sha256)return false;fs.fsyncSync(fd);return true;}catch{return false;}finally{abort();}
  },
  abort,
 };
}
module.exports={createArtifactOutput};
