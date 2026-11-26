'use strict';
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');
const unavailable=()=>Error('Original account credential unavailable');
async function windowsAccountCustody(home,file){
 const script=String.raw`$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trusted=@($sid,'S-1-5-18','S-1-5-32-544')
$sandbox=$null
try {
 $group=[Security.Principal.NTAccount]::new([Environment]::MachineName,'CodexSandboxUsers')
 $sandbox=$group.Translate([Security.Principal.SecurityIdentifier]).Value
} catch {}
foreach($p in @($r.home,$r.file)) {
 $item=Get-Item -LiteralPath $p -Force
 if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical native account required'}
 $acl=Get-Acl -LiteralPath $p
 $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
 if(($p -eq $r.file -and $owner -ne $sid) -or ($p -eq $r.home -and $owner -notin $trusted)){throw 'Original account owner required'}
 foreach($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
  if($ace.AccessControlType -ne 'Allow'){continue}
  $who=$ace.IdentityReference.Value
  if($who -in $trusted){continue}
  # Codex's existing Windows sandbox group may read its owner's login, but
  # must not be able to replace it, change its ACL or take ownership.
  if($sandbox -and $who -eq $sandbox -and (([long]$ace.FileSystemRights -band 0xD0116) -eq 0)){continue}
  throw 'Private native account ACL required'
 }
}
[Console]::Write('private')`;
 const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
 await new Promise((resolve,reject)=>{
  const child=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
   {windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PSModulePath:path.join(path.dirname(powershell),'Modules')}});
  let settled=false,output='',errorBytes=0;
  const finish=error=>{
   if(settled)return;settled=true;clearTimeout(timer);
   if(error){child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();child.kill();reject(unavailable());}
   else resolve();
  };
  // A synchronous spawn can remain in libuv after its child exits. Keep the
  // deadline on the app's event loop and do not await inherited pipe closure.
  const timer=setTimeout(()=>finish(true),10000);
  child.once('error',()=>finish(true));
  child.stdin.on('error',()=>finish(true));
  child.stdout.on('error',()=>finish(true));
  child.stderr.on('error',()=>finish(true));
  child.stdout.on('data',chunk=>{output+=chunk.toString('utf8');if(output.length>4096)finish(true);});
  child.stderr.on('data',chunk=>{errorBytes+=chunk.length;if(errorBytes>4096)finish(true);});
  child.once('close',(code,signal)=>finish(code!==0||Boolean(signal)||output!=='private'));
  child.stdin.end(JSON.stringify({home,file}));
 });
}
/** Read the original OS user's account in place. No credential copying, ACL
 * mutation, login, refresh or fallback to a different account is performed.
 * The file is the provider's own login file: auth.json, or Claude's .credentials.json. */
async function readComputerUseAccountCredential(home,name){
 const file=path.join(home,name==='.credentials.json'?'.credentials.json':'auth.json');
 const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
 if(!path.isAbsolute(home)||!same(fs.realpathSync(home),home)||!same(fs.realpathSync(file),file))throw unavailable();
 const parent=fs.lstatSync(home),named=fs.lstatSync(file);
 if(!parent.isDirectory()||parent.isSymbolicLink()||!named.isFile()||named.isSymbolicLink()||named.nlink!==1||named.size<1||named.size>1048576)throw unavailable();
 if(process.platform==='win32')await windowsAccountCustody(home,file);
 else if(parent.uid!==process.getuid()||parent.mode&0o022||named.uid!==process.getuid()||named.mode&0o077)throw unavailable();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let bytes;
 try{
  const before=fs.fstatSync(fd);
  if(before.dev!==named.dev||before.ino!==named.ino||before.size!==named.size)throw unavailable();
  bytes=fs.readFileSync(fd);const after=fs.fstatSync(fd),current=fs.lstatSync(file),directory=fs.lstatSync(home);
  if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||current.dev!==before.dev||current.ino!==before.ino||current.nlink!==1||directory.dev!==parent.dev||directory.ino!==parent.ino)throw unavailable();
  if(process.platform==='win32')await windowsAccountCustody(home,file);
  else if(current.uid!==process.getuid()||current.mode&0o077||directory.uid!==process.getuid()||directory.mode&0o022)throw unavailable();
  return bytes;
 }catch(error){bytes?.fill(0);throw error;}finally{fs.closeSync(fd);}
}
/** Rotate only the unchanged original private file after the native owner refreshes it. */
async function rotateComputerUseAccountCredential(home,expected,replacement){
 if(!Buffer.isBuffer(expected)||!Buffer.isBuffer(replacement)||!replacement.length||replacement.length>1048576)throw unavailable();
 const current=await readComputerUseAccountCredential(home),file=path.join(home,'auth.json');
 let temporary;
 try{
  if(!current.equals(expected))throw unavailable();
  const before=fs.lstatSync(file),parent=fs.lstatSync(home);
  temporary=path.join(home,'.aglit-refresh-'+require('node:crypto').randomUUID());
  fs.writeFileSync(temporary,replacement,{flag:'wx',mode:before.mode&0o777});
  if(process.platform==='win32')await windowsAccountCustody(home,temporary);
  const latest=fs.lstatSync(file),directory=fs.lstatSync(home);
  if(latest.dev!==before.dev||latest.ino!==before.ino||latest.mtimeMs!==before.mtimeMs||latest.ctimeMs!==before.ctimeMs||directory.dev!==parent.dev||directory.ino!==parent.ino||!fs.readFileSync(file).equals(expected))throw unavailable();
  fs.renameSync(temporary,file);temporary=undefined;
 }finally{current.fill(0);if(temporary&&fs.existsSync(temporary))fs.unlinkSync(temporary);}
}
module.exports={readComputerUseAccountCredential,rotateComputerUseAccountCredential};
