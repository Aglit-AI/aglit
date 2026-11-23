'use strict';
// Unattended deploy credentials stay in private files outside source and payloads.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(v);
function fail(code){throw Object.assign(Error('Private deploy secrets file unavailable or invalid; credential contents withheld.'),{code});}
function acl(file,create=false){
 if(process.platform!=='win32')return;
 const script=`$ErrorActionPreference='Stop'; $p=$env:AGLIT_SECRET_ACL_PATH; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; if($env:AGLIT_SECRET_ACL_CREATE -eq '1'){$a=(Get-Item -LiteralPath $p).GetAccessControl([Security.AccessControl.AccessControlSections]'Access,Owner'); $owner=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;if($owner -ne $sid.Value -and $owner -ne 'S-1-5-32-544'){exit 2};$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false); foreach($r in @($a.Access)){$a.RemoveAccessRuleSpecific($r)}; $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow')); (Get-Item -LiteralPath $p).SetAccessControl($a)}; $a=(Get-Item -LiteralPath $p).GetAccessControl([Security.AccessControl.AccessControlSections]'Access,Owner'); if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){exit 2}; foreach($r in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Value -ne $sid.Value){exit 3}}`;
 const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{env:{...process.env,PSModulePath:path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/Modules'),AGLIT_SECRET_ACL_PATH:file,AGLIT_SECRET_ACL_CREATE:create?'1':'0'},windowsHide:true,stdio:'ignore',timeout:15000});
 if(result.error||result.status!==0)fail('DEPLOYER_FILE_PERMISSIONS');
}
function checked(file,directory=false){
 const s=fs.lstatSync(file);if(s.isSymbolicLink()||(directory?!s.isDirectory():!s.isFile()))fail('DEPLOYER_FILE_TYPE');
 if(process.platform!=='win32'&&(s.uid!==process.getuid()||(s.mode&0o077)!==0))fail('DEPLOYER_FILE_PERMISSIONS');
 acl(file);return s;
}
// A runner can have a Staging Drive binding alongside its normal deploy store.
const storeContext = new (require('node:async_hooks').AsyncLocalStorage)();
function withStoreDirectory(directory, run) {
 return storeContext.run(directory, run);
}
function storeDirectory() {
 return storeContext.getStore() || process.env.AGLIT_DEPLOY_SECRETS_DIR || path.join(os.homedir(), '.aglit-ai', 'deploy', 'secrets');
}
function assertOutsideSyncedDrive(directory) {
 const roots = ['', '-dev', '-staging'].flatMap(suffix => [
  path.join(os.homedir(), 'aglit-ai' + suffix), path.join(os.homedir(), '.aglit-ai', 'drive' + suffix),
 ]);
 for (const root of roots) {
  const relative = path.relative(root.toLowerCase(), path.resolve(directory).toLowerCase());
  if (!relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
   fail('DEPLOYER_FILE_IN_SYNC');
  }
 }
}
function assertPrivateDestination(target) {
 assertOutsideSyncedDrive(target);
 if(!path.isAbsolute(target)||path.normalize(target)!==target)fail('DEPLOYER_FILE_LOCATION');
 for(let at=target;;at=path.dirname(at)){
  if(fs.existsSync(path.join(at,'.git')))fail('DEPLOYER_FILE_IN_SOURCE');
  if(fs.existsSync(at)&&fs.lstatSync(at).isSymbolicLink())fail('DEPLOYER_FILE_LOCATION');
  if(path.dirname(at)===at)break;
 }
}
function location(project,name,create){
 const directory = storeDirectory();
 assertPrivateDestination(directory);
 if(create){fs.mkdirSync(directory,{recursive:true,mode:0o700});acl(directory,true);}
 checked(directory,true);const scope=path.join(directory,project);
 if(create&&!fs.existsSync(scope)){fs.mkdirSync(scope,{mode:0o700});acl(scope,true);}
 checked(scope,true);return path.join(scope,name+'.json');
}
function read(file){
 const before=checked(file);if(before.nlink!==1||before.size>2*1024**2)fail('DEPLOYER_FILE_INVALID');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{const held=fs.fstatSync(fd);if(held.ino!==before.ino||held.dev!==before.dev)fail('DEPLOYER_FILE_CHANGED');const raw=fs.readFileSync(fd);let record;try{record=JSON.parse(raw)}catch{fail('DEPLOYER_FILE_INVALID')};
 if(!record||Object.keys(record).sort().join(',')!=='generation,payloadBase64,updatedAt,version'||record.version!==1||!valid(record.generation)||typeof record.updatedAt!=='string'||typeof record.payloadBase64!=='string')fail('DEPLOYER_FILE_INVALID');
 const bytes=Buffer.from(record.payloadBase64,'base64');if(bytes.length>1024**2||bytes.toString('base64')!==record.payloadBase64)fail('DEPLOYER_FILE_INVALID');return {record,bytes};
 }finally{fs.closeSync(fd);}
}
function operation(action,name,{project='peak-tide-473203-f4',value}={}){
 if(!valid(project)||!valid(name)||!['read','write','describe'].includes(action)||action==='write'&&(!Buffer.isBuffer(value)||value.length>1024**2))fail('DEPLOYER_FILE_REQUEST');
 let file;try{file=location(project,name,action==='write')}catch(e){if(e.code==='ENOENT')fail('DEPLOYER_SECRET_NOT_FOUND');throw e;}
 if(action==='write'){
 const lock=file+'.lock';let fd;try{fd=fs.openSync(lock,'wx',0o600);acl(lock,true);if(fs.existsSync(file))read(file);
 const record={version:1,generation:crypto.randomUUID().replaceAll('-',''),updatedAt:new Date().toISOString(),payloadBase64:value.toString('base64')};
 const temp=file+'.'+record.generation;fs.writeFileSync(temp,JSON.stringify(record)+'\n',{flag:'wx',mode:0o600});acl(temp,true);fs.renameSync(temp,file);
 }finally{if(fd!==undefined){fs.closeSync(fd);fs.unlinkSync(lock)}}
 }
 let saved;try{saved=read(file)}catch(e){if(e.code==='ENOENT')fail('DEPLOYER_SECRET_NOT_FOUND');throw e;}
 const {record,bytes}=saved;return {version:1,generation:record.generation,parts:1,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),updatedAt:record.updatedAt,...(action==='read'?{payloadBase64:record.payloadBase64}:{})};
}
function withProjectLock(project, name, run) {
 assertOutsideSyncedDrive(storeDirectory());
 const lock = location(project, name, true) + '.lock';
 const fd = fs.openSync(lock, 'wx', 0o600);
 try {
  return run();
 } finally {
  fs.closeSync(fd);
  fs.unlinkSync(lock);
 }
}

function writePrivateFile(file, contents) {
 const fd = fs.openSync(file, 'wx', 0o600);
 try {
  acl(file, true);
  fs.writeFileSync(fd, contents);
 } catch (error) {
  fs.closeSync(fd);
  fs.unlinkSync(file);
  throw error;
 }
 fs.closeSync(fd);
}

function withPrivateFile(project, name, contents, run) {
 assertOutsideSyncedDrive(storeDirectory());
 const directory = fs.mkdtempSync(location(project, 'native-input-', true) + '-');
 const file = path.join(directory, name);
 const remove = () => fs.rmSync(directory, { recursive: true, force: true });
 let result;
 try {
  acl(directory, true);
  writePrivateFile(file, contents);
  result = run(file);
  if (result && typeof result.then === 'function') return Promise.resolve(result).finally(remove);
 } catch (error) {
  remove();
  throw error;
 }
 remove();
 return result;
}

// Raw native consumers can restore an exact bound file under a private
// operator directory. A retry may confirm the same file, never replace it.
function materializePrivateFile(file, contents) {
 assertPrivateDestination(file);
 const directory = path.dirname(file);
 checked(directory, true);
 if (fs.realpathSync(directory) !== directory) fail('DEPLOYER_FILE_LOCATION');

 const temporary = path.join(directory, '.aglit-deploy-' + crypto.randomUUID() + '.tmp');
 writePrivateFile(temporary, contents);
 try {
  try {
   fs.linkSync(temporary, file);
  } catch (error) {
   if (error.code !== 'EEXIST') throw error;
   const stat = checked(file);
   if (stat.nlink !== 1 || stat.size !== contents.length) fail('DEPLOYER_FILE_CONFLICT');
   const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
   try {
    const held = fs.fstatSync(fd);
    if (held.ino !== stat.ino || held.dev !== stat.dev || held.size !== stat.size) fail('DEPLOYER_FILE_CHANGED');
    const existing = Buffer.alloc(contents.length);
    try {
     if (fs.readSync(fd, existing, 0, existing.length) !== existing.length ||
         !crypto.timingSafeEqual(existing, contents) || fs.fstatSync(fd).ctimeMs !== held.ctimeMs) {
      fail('DEPLOYER_FILE_CONFLICT');
     }
    } finally {
     existing.fill(0);
    }
   } finally {
    fs.closeSync(fd);
   }
  }
 } finally {
  fs.unlinkSync(temporary);
 }
}

module.exports={operation, assertPrivateDestination, storeDirectory, withStoreDirectory, assertOutsideSyncedDrive, withProjectLock, withPrivateFile, materializePrivateFile};
