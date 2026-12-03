'use strict';
// Cooperative source ownership only; this lease grants no runtime admission.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..'),windows=process.platform==='win32';
const custody=windows?require('../deploy/customer-controller-windows-custody.cjs'):null;
const ownerEnv='AGLIT_DEVELOPMENT_SOURCE_OWNER';
const base=path.join(root,'packages/desktop-app/.dev'),lock=path.join(base,'source-preparation'),databaseFile=path.join(lock,'owner.sqlite');
const stamp=s=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
function directory(file){
 if(windows){if(!fs.existsSync(file))custody.createPrivateWindowsDirectory(file);custody.admitWindowsDirectory(file,true);return}
 try{fs.mkdirSync(file,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
 const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(file)!==file)throw Error('Private source preparation directory required');
}
let localOwner;

function canonicalSourceRoot() {
 if(!windows)return root;
 const canonical = fs.realpathSync.native(root);
 // Aglit mounts private project shares on a drive letter. Windows resolves
 // that letter to the UNC share even when no path component is a link.
 const projectShare = /^\\\\127\.0\.0\.1\\[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\?$/i;
 return projectShare.test(canonical) ? canonical : root;
}
function acquireSourcePreparationLease(preparing=false){
 if(localOwner){if(preparing)throw Error('Source consumers already own this checkout');localOwner.references++;return localOwner.handle()}
 directory(base);directory(lock);
 if(fs.readdirSync(lock).some(name=>!['owner.sqlite','owner.sqlite-journal'].includes(name)))throw Error('Unknown source preparation directory entries');
 // The private parent supplies the native inherited DACL at exclusive creation.
 try{fs.closeSync(fs.openSync(databaseFile,'wx',0o600))}catch(error){if(error.code!=='EEXIST')throw error}
 if(windows)custody.admitWindowsSourceLeaseFile(databaseFile);
 const before=fs.lstatSync(databaseFile);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>65536||fs.realpathSync.native(databaseFile).toLowerCase()!==databaseFile.toLowerCase()||(!windows&&(before.uid!==process.getuid()||(before.mode&0o077))))throw Error('Private source preparation database required');
 let DatabaseSync;try{({DatabaseSync}=require('node:sqlite'))}catch{throw Error('Shared source development requires Node 22.23 or newer with built-in SQLite; no dependency installation is needed')}
 const db=new DatabaseSync(databaseFile,{timeout:0});
 const requestedPreparation=preparing;
 let token=process.env[ownerEnv],owns=false,closed=false,setEnvironment=!token;
 const schema='CREATE TABLE source_owner (id INTEGER PRIMARY KEY CHECK (id=1), token TEXT NOT NULL)';
 const checkSchema=()=>{const tables=db.prepare("SELECT name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();if(tables.length!==1||tables[0].name!=='source_owner'||tables[0].sql!==schema)throw Error('Original source preparation schema required')};
 try{
  if(!preparing){
   db.exec('BEGIN');
   const exists=db.prepare("SELECT name FROM sqlite_master WHERE name='source_owner'").get();
   if(exists){checkSchema();const current=db.prepare('SELECT token FROM source_owner WHERE id=1').get();if(!current||typeof current.token!=='string'||!/^[a-f0-9-]{36}$/.test(current.token)||(token&&current.token!==token))throw Error('Original source preparation owner changed');token=current.token}
   else{db.exec('ROLLBACK');if(token)throw Error('Original source owner is missing');preparing=true}
  }
  if(preparing){
   if(token)throw Error('Source consumers already own this checkout');
   // OS-held SQLite locks refuse all live compiler readers. Crashes release
   // locks; stale rows are harmless and never require deleting an owner file.
   db.exec('BEGIN EXCLUSIVE');
   const tables=db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
   if(!tables.length)db.exec(schema);else checkSchema();
   token=crypto.randomUUID();db.prepare('INSERT OR REPLACE INTO source_owner(id,token) VALUES(1,?)').run(token);owns=true;
  }
 const current=fs.lstatSync(databaseFile);
  if(current.dev!==before.dev||current.ino!==before.ino||current.nlink!==1||fs.realpathSync.native(databaseFile).toLowerCase()!==databaseFile.toLowerCase())throw Error('Source preparation database changed');
 }catch(error){db.close();throw Error('Source preparation could not acquire this checkout. Preserve its active or uncertain source/build owners. '+(error.code==='ERR_UNKNOWN_BUILTIN_MODULE'?'Node with built-in SQLite is required.':''))}
 const release=()=>{if(closed)return;closed=true;try{db.close()}finally{if(setEnvironment&&process.env[ownerEnv]===token)delete process.env[ownerEnv];localOwner=undefined;process.removeListener('exit',release)}};
 localOwner={references:1,handle(){let released=false;return{close(){if(released)return;released=true;if(--localOwner.references===0)release()},publish(){
  if(!preparing)return;if(!owns)throw Error('Exclusive source preparation required');
  db.exec('COMMIT; BEGIN');const row=db.prepare('SELECT token FROM source_owner WHERE id=1').get();
  if(row?.token!==token)throw Error('Source preparation owner changed during publication');
  preparing=false;process.env[ownerEnv]=token;
 }}}};
 if(!preparing)process.env[ownerEnv]=token;
 process.once('exit',release);const result=localOwner.handle();if(!requestedPreparation&&preparing){try{result.publish()}catch(error){result.close();throw error}}return result;
}
function detachPosix(file){
 const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.getuid()||(before.mode&0o7022)||before.nlink<2||before.size>128*1024**2||fs.realpathSync(file)!==file)throw Error('Owned linked source required');
 const parent=path.dirname(file),parentFd=fs.openSync(parent,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW),parentBefore=fs.fstatSync(parentFd);
 const temporary=path.join(parent,'.aglit-source-'+crypto.randomUUID()+'.tmp');let input,output,created;
 try{
  if(!parentBefore.isDirectory()||parentBefore.uid!==process.getuid()||(parentBefore.mode&0o022)||fs.realpathSync(parent)!==parent)throw Error('Owned source parent required');
  input=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  if(stamp(fs.fstatSync(input))!==stamp(before))throw Error('Source changed before copying');
  output=fs.openSync(temporary,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_RDWR|fs.constants.O_NOFOLLOW,0o600);created=fs.fstatSync(output);
  const buffer=Buffer.alloc(65536),digest=crypto.createHash('sha256');let total=0;
  while(true){const count=fs.readSync(input,buffer,0,buffer.length,null);if(!count)break;total+=count;if(total>before.size)throw Error('Source grew while copying');digest.update(buffer.subarray(0,count));let written=0;while(written<count)written+=fs.writeSync(output,buffer,written,count-written)}
  fs.fchownSync(output,before.uid,before.gid);fs.fchmodSync(output,before.mode&0o777);fs.fsyncSync(output);
  const copied=crypto.createHash('sha256');let offset=0,count;while((count=fs.readSync(output,buffer,0,buffer.length,offset))>0){offset+=count;copied.update(buffer.subarray(0,count))}if(offset!==before.size||copied.digest('hex')!==digest.digest('hex'))throw Error('Source copy bytes changed');
  if(total!==before.size||stamp(fs.fstatSync(input))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before)||fs.realpathSync(file)!==file)throw Error('Source changed while copying');
  const parentNow=fs.lstatSync(parent);if(parentNow.dev!==parentBefore.dev||parentNow.ino!==parentBefore.ino||parentNow.uid!==parentBefore.uid||parentNow.mode!==parentBefore.mode||fs.fstatSync(parentFd).ino!==parentBefore.ino)throw Error('Source parent changed');
  fs.renameSync(temporary,file);
  const after=fs.lstatSync(file);if(after.dev!==created.dev||after.ino!==created.ino||after.nlink!==1||after.size!==before.size||after.uid!==before.uid||after.gid!==before.gid||after.mode!==before.mode)throw Error('Private source publication changed');
 }finally{if(output!==undefined)fs.closeSync(output);if(input!==undefined)fs.closeSync(input);fs.closeSync(parentFd);try{const current=fs.lstatSync(temporary);if(created&&current.dev===created.dev&&current.ino===created.ino)fs.unlinkSync(temporary)}catch(e){if(e.code!=='ENOENT')throw e}}
}
function prepareDevelopmentSourceFiles(){
 const selected=require('../../packages/desktop-app/scripts/customer-development-source-files.cjs').selectedDevelopmentSourceFiles();let total=0,linked=false;
 const canonicalRoot=canonicalSourceRoot();
 // Read only the declared closure; a warm single-link checkout joins a reader
 // lease without displacing an existing watcher or taking an exclusive lock.
 for(const relative of selected){const file=path.join(root,relative),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>128*1024**2||(total+=s.size)>512*1024**2||fs.realpathSync.native(file).toLowerCase()!==path.join(canonicalRoot,relative).toLowerCase())throw Error('Bounded canonical development source required');if(s.nlink>1)linked=true}
 const lease=acquireSourcePreparationLease(linked);
 try{
  const linkedFiles=[];
  for(const relative of selected){const file=path.join(root,relative),s=fs.lstatSync(file);if(s.nlink===1)continue;if(!linked)throw Error('Linked source appeared during preparation; preserve the current source owner');linkedFiles.push(file)}
  if(windows){for(let i=0;i<linkedFiles.length;i+=128)custody.privatizeWindowsSourceFiles(linkedFiles.slice(i,i+128))}
  else for(const file of linkedFiles)detachPosix(file);
  const detached=linkedFiles.length;
  lease.publish();console.info('[dev] Prepared declared source custody ('+detached+' linked files privatized).');return lease;
 }catch(error){lease.close();throw error}
}
module.exports={acquireSourcePreparationLease,canonicalSourceRoot,prepareDevelopmentSourceFiles};
