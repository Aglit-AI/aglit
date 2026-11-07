'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function need(value){if(!value)throw Error('Offline original development source relocation required');}
function owned(file){const st=fs.lstatSync(file);need(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=16384&&fs.realpathSync(file)===file);
 if(process.platform==='win32')return require('../deploy/customer-controller-windows-custody.cjs').heldPrivateWindowsBytes(file,16384);
 need(st.uid===process.getuid()&&!(st.mode&0o077));return fs.readFileSync(file);}
// Explicit operator recovery, never automatic source discovery. Retain every
// identity-bearing field and the original receipt; only its source path moves.
function relocateSource({file,previous,receipt,from}){
 need(path.isAbsolute(from)&&path.resolve(from)===from&&previous.sourceRoot===from&&from!==receipt.sourceRoot);
 need(Object.keys(previous).sort().join(',')==='executable,kind,ports,profile,root,sha256,sourceRoot');
 need(previous.kind==='aglit-computer-use-development-v1');
 for(const key of ['kind','root','profile','executable','sha256','ports'])need(JSON.stringify(previous[key])===JSON.stringify(receipt[key]));
 need(file===path.join(receipt.root,'installation.json')&&receipt.profile===path.join(receipt.root,'profile'));
 for(const dir of [receipt.root,receipt.profile,receipt.sourceRoot]){const st=fs.lstatSync(dir);need(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync(dir)===dir);if(process.getuid)need(st.uid===process.getuid());}
 need(crypto.createHash('sha256').update(fs.readFileSync(receipt.executable)).digest('hex')===previous.sha256);
 const watcher=path.join(receipt.root,'source-watch.json');let watcherBytes;
 if(fs.existsSync(watcher)){watcherBytes=owned(watcher);const owner=JSON.parse(watcherBytes);need(owner.source===from&&Number.isSafeInteger(owner.pid)&&owner.pid>0);
  try{process.kill(owner.pid,0);throw Error('Existing source watcher must stop before relocation');}catch(error){if(error.code!=='ESRCH')throw error;}}
 // Native process ownership is identified by the existing SDK endpoint's PID.
 const ipc=path.join(receipt.profile,'ipc/sdk-ipc.json');
 if(fs.existsSync(ipc)){const config=JSON.parse(owned(ipc)),match=/sdk-([a-z0-9]+)-/.exec(path.basename(config.endpoint||''));
  if(!match){
   // Older source hosts used this fixed socket. Normal shutdown removes it;
   // a present socket keeps relocation closed even if no PID can be inferred.
   need(process.platform==='darwin'&&config.version===1&&config.endpoint===path.join(receipt.profile,'ipc/sdk.sock')&&!fs.existsSync(config.endpoint));
  }else{const pid=parseInt(match[1],36);need(Number.isSafeInteger(pid)&&pid>0);
   try{process.kill(pid,0);throw Error('Existing native process must stop before relocation');}catch(error){if(error.code!=='ESRCH')throw error;}}}
 const bytes=owned(file);need(JSON.stringify(JSON.parse(bytes))===JSON.stringify(previous));
 const backup=file+'.source-'+crypto.createHash('sha256').update(bytes).digest('hex')+'.bak';
 if(fs.existsSync(backup))need(owned(backup).equals(bytes));else fs.writeFileSync(backup,bytes,{flag:'wx',mode:0o600});
 if(watcherBytes){const backupWatcher=backup+'.watcher';if(!fs.existsSync(backupWatcher))fs.writeFileSync(backupWatcher,watcherBytes,{flag:'wx',mode:0o600});need(owned(watcher).equals(watcherBytes));fs.unlinkSync(watcher);}
 const temp=file+'.'+crypto.randomUUID();
 try{fs.writeFileSync(temp,JSON.stringify(receipt),{flag:'wx',mode:0o600});need(owned(file).equals(bytes));fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
module.exports={relocateSource};
