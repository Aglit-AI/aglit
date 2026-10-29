'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,execFile}=require('node:child_process');

// Native-only filesystem admission shared by dependency staging and the OAuth
// worker. Unix mode bits are not Windows ownership or credential protection.
const windowsScript=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$item=Get-Item -LiteralPath $r.path -Force
if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical OAuth path required'}
if($r.create){
 $acl=New-Object Security.AccessControl.DirectorySecurity
 $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
 }
 Set-Acl -LiteralPath $r.path -AclObject $acl
}
$acl=Get-Acl -LiteralPath $r.path
$owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
$trusted=@($sid.Value,'S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
if(($r.private -and $owner -ne $sid.Value) -or (!$r.private -and $owner -notin $trusted)){throw 'Native OAuth owner required'}
$writes=[Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
 if($rule.AccessControlType -ne 'Allow'){if($r.private){throw 'OAuth ACL unavailable'}else{continue}}
 if($r.private){if($rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private OAuth access required'}}
 elseif($rule.IdentityReference.Value -notin $trusted -and ($rule.FileSystemRights -band $writes)){throw 'Protected OAuth executable required'}
}
[Console]::Write('owned')
`;
function entry(file,directory){
 if(!path.isAbsolute(file)||path.resolve(file)!==file)throw Error('Canonical OAuth path required');
 const st=fs.lstatSync(file),real=fs.realpathSync(file);
 if(st.isSymbolicLink()||(directory?!st.isDirectory():!st.isFile()||st.nlink!==1)||
    (process.platform==='win32'?real.toLowerCase()!==file.toLowerCase():real!==file))throw Error('Canonical OAuth path required');
 return st;
}
function windows(file,privateEntry,create=false){
 if(!/^[A-Za-z]:\\[^\r\n]+$/.test(process.env.SystemRoot??''))throw Error('Native Windows system directory required');
 const env={};for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
 env.PATH=path.win32.join(process.env.SystemRoot,'System32');
 let result;try{result=execFileSync(path.win32.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
  ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',windowsScript],
  {input:JSON.stringify({path:file,private:privateEntry,create}),encoding:'utf8',env,windowsHide:true,timeout:10000,maxBuffer:1024,stdio:['pipe','pipe','ignore']});
 }catch{throw Error('Native OAuth ownership unavailable');}
 if(result.trim()!=='owned')throw Error('Native OAuth ownership unavailable');
}
function assertDirectory(file,privateEntry=true){
 const st=entry(file,true);
 if(process.platform==='win32')windows(file,privateEntry);
 else if(st.uid!==process.getuid?.()||(st.mode&(privateEntry?0o077:0o022)))throw Error('Owned OAuth directory required');
 return st;
}
function assertFile(file,privateEntry=true){
 const st=entry(file,false);
 if(process.platform==='win32')windows(file,privateEntry);
 else if(![...(privateEntry?[]:[0]),process.getuid?.()].includes(st.uid)||(st.mode&(privateEntry?0o077:0o022)))throw Error('Owned OAuth file required');
 return st;
}
function createPrivateDirectory(file){
 fs.mkdirSync(file,{mode:0o700});
 if(process.platform==='win32')windows(file,true,true);
 return assertDirectory(file);
}
async function windowsAsync(file,privateEntry,create=false){
 if(!/^[A-Za-z]:\\[^\r\n]+$/.test(process.env.SystemRoot??''))throw Error('Native Windows system directory required');
 const env={};for(const name of ['SystemRoot','WINDIR','TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
 env.PATH=path.win32.join(process.env.SystemRoot,'System32');
 await new Promise((resolve,reject)=>{
  const child=execFile(path.win32.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
   ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',windowsScript],
   {encoding:'utf8',env,windowsHide:true,timeout:10000,maxBuffer:1024},(error,output)=>error||output.trim()!=='owned'?reject(Error('Native OAuth ownership unavailable')):resolve());
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({path:file,private:privateEntry,create}));
 });
}
async function assertDirectoryAsync(file,privateEntry=true){
 if(process.platform!=='win32')return assertDirectory(file,privateEntry);
 const st=entry(file,true);await windowsAsync(file,privateEntry);return st;
}
async function assertFileAsync(file,privateEntry=true){
 if(process.platform!=='win32')return assertFile(file,privateEntry);
 const st=entry(file,false);await windowsAsync(file,privateEntry);return st;
}
async function createPrivateDirectoryAsync(file){
 if(process.platform!=='win32')return createPrivateDirectory(file);
 fs.mkdirSync(file);await windowsAsync(file,true,true);return assertDirectoryAsync(file);
}
module.exports={assertDirectory,assertFile,createPrivateDirectory,assertDirectoryAsync,assertFileAsync,createPrivateDirectoryAsync};
