"use strict";
const fs=require('node:fs'),path=require('node:path');

/** Coordinate generation selection with the existing profile watcher. This is
 * not remote/device authorization; all native receipt checks still apply. */
function holdSourceSelectionOwner(root,sourceRoot){
 const file=path.join(root,'source-watch.json');
 function read(){
  let stat;try{stat=fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>8192||
     process.platform!=='win32'&&(stat.uid!==process.getuid()||stat.mode&0o077))
   throw Error('Private original source watcher required');
  const owner=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!Number.isSafeInteger(owner.pid)||owner.pid<=0||typeof owner.id!=='string'||owner.source!==sourceRoot)
   throw Error('Original source watcher identity differs');
  try{process.kill(owner.pid,0);}catch(error){if(error.code==='ESRCH')return null;throw error;}
  return owner;
 }
 const initial=read();
 const assertCurrent=()=>{
  const current=read();
  if(initial&&(!current||current.id!==initial.id||current.pid!==initial.pid))
   throw Error('Source watcher changed during preparation; selected generation preserved');
  if(current&&current.pid!==process.ppid)
   throw Error('Existing source watcher owns generation selection; use its update path');
 };
 assertCurrent();
 return {assertCurrent};
}
module.exports={holdSourceSelectionOwner};
