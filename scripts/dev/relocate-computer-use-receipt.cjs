'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function need(ok){if(!ok)throw Error('Original source receipt relocation required; preserve original receipt and profile');}
// These closed source receipts and move markers contain paths/hashes, never credentials.
function readOwned(file,privacy=false){
 const st=fs.lstatSync(file);need(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size>0&&st.size<=16384&&fs.realpathSync.native(file)===file);
 if(process.platform==='win32'){const custody=require('../deploy/customer-controller-windows-custody.cjs');return privacy?custody.heldPrivateWindowsBytes(file,16384):custody.heldBytes(file,16384);}
 need(st.uid===process.getuid()&&!(st.mode&(privacy?0o077:0o022)));return fs.readFileSync(file);
}
function migrationTarget(oldSource,newSource){
 for(let candidate=oldSource;;candidate=path.dirname(candidate)){
  try{const st=fs.lstatSync(candidate);if(st.isFile()){
   const marker=JSON.parse(readOwned(candidate,false));need(Object.keys(marker).sort().join(',')==='kind,target'&&marker.kind==='aglit-folder-sync-moved-v1'&&path.isAbsolute(marker.target));
   const suffix=path.relative(marker.target,newSource);need(suffix&&!suffix.startsWith('..')&&!path.isAbsolute(suffix));
   need(fs.realpathSync.native(marker.target)===marker.target);return candidate;
  }}catch(error){if(!['ENOENT','ENOTDIR'].includes(error.code))throw error;}
  if(path.dirname(candidate)===candidate)break;
 }
 throw Error('Original legacy sync move marker required');
}
function relocateReceipt({file,previous,receipt,from}){
 need(typeof from==='string'&&path.isAbsolute(from)&&path.resolve(from)===from&&from===previous.sourceRoot&&from!==receipt.sourceRoot);
 need(Object.keys(previous).sort().join(',')==='executable,kind,ports,profile,root,sha256,sourceRoot');
 need(previous.kind==='aglit-computer-use-development-v1');
 for(const key of ['kind','root','profile','executable','sha256','ports'])need(JSON.stringify(previous[key])===JSON.stringify(receipt[key]));
 need(path.dirname(file)===receipt.root&&file===path.join(receipt.root,'installation.json')&&receipt.profile===path.join(receipt.root,'profile'));
 for(const dir of [receipt.root,receipt.profile,receipt.sourceRoot]){const st=fs.lstatSync(dir);need(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync.native(dir)===dir);if(process.getuid)need(st.uid===process.getuid());}
 need(crypto.createHash('sha256').update(fs.readFileSync(receipt.executable)).digest('hex')===previous.sha256);
 const legacy=migrationTarget(from,receipt.sourceRoot),bytes=readOwned(file);need(JSON.stringify(JSON.parse(bytes))===JSON.stringify(previous));
 const digest=crypto.createHash('sha256').update(bytes).digest('hex'),backup=path.join(receipt.root,'installation.source-relocation-'+digest+'.json');
 if(fs.existsSync(backup))need(readOwned(backup).equals(bytes));else fs.writeFileSync(backup,bytes,{flag:'wx',mode:0o600});
 const temp=path.join(receipt.root,'.source-relocation-'+crypto.randomUUID());
 try{fs.writeFileSync(temp,JSON.stringify(receipt),{flag:'wx',mode:0o600});need(readOwned(file).equals(bytes));fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
 return {kind:'aglit-source-receipt-relocated-v1',backup,legacy,sourceRoot:receipt.sourceRoot,profilePreserved:true};
}
module.exports={relocateReceipt,migrationTarget};
