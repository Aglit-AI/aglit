#!/usr/bin/env node
'use strict';
// Operator entrypoint. Existing native administrator authorization is the
// privilege boundary; no password reader, self-elevation or task grants.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const contract=require('../../packages/host-setup-shared/src/contracts/customer-qualification-maintenance.schema.json');
function validate(value,rule){
 if(rule.$ref)return validate(value,contract.$defs[rule.$ref.split('/').pop()]);
 if(rule.oneOf){let matches=0;for(const choice of rule.oneOf)try{validate(value,choice);matches++;}catch{}if(matches!==1)throw Error('Closed maintenance union required');return;}
 if(Object.hasOwn(rule,'const')&&value!==rule.const||rule.enum&&!rule.enum.includes(value))throw Error('Closed maintenance value required');
 const type=value===null?'null':Array.isArray(value)?'array':Number.isSafeInteger(value)?'integer':typeof value;
 if(rule.type&&!(Array.isArray(rule.type)?rule.type:[rule.type]).includes(type))throw Error('Closed maintenance type required');
 if(type==='integer'&&(rule.minimum!==undefined&&value<rule.minimum||rule.maximum!==undefined&&value>rule.maximum))throw Error('Bounded maintenance number required');
 if(type==='string'&&(rule.pattern&&!new RegExp(rule.pattern).test(value)||rule.minLength&&value.length<rule.minLength||rule.maxLength&&value.length>rule.maxLength))throw Error('Closed maintenance string required');
 if(type==='object'){if(!value||rule.required?.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!Object.hasOwn(rule.properties,k)))throw Error('Unknown or missing maintenance field');for(const[k,v]of Object.entries(value))validate(v,rule.properties[k]);}
}
const bootstrap=String.raw`
import base64, hashlib, json, os, pathlib, stat, subprocess, sys
assert os.geteuid()==0
source=base64.b64decode(sys.argv[1],validate=True)
request=base64.b64decode(sys.argv[2],validate=True)
assert 0<len(source)<=262144 and len(request)<=16384
digest=hashlib.sha256(source).hexdigest()
root=pathlib.Path('/Library/Application Support/Aglit AI/customer-qualification-maintenance')
for target in [pathlib.Path('/Library/Application Support/Aglit AI'),root,root/'helpers']:
 if not target.exists():
  os.mkdir(target,0o755)
 for parent in [target,*target.parents]:
  s=os.lstat(parent)
  assert stat.S_ISDIR(s.st_mode) and not stat.S_ISLNK(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022
file=root/'helpers'/(digest+'.py')
if not os.path.lexists(file):
 fd=os.open(file,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o555)
 try:
  with os.fdopen(fd,'wb') as stream:
   stream.write(source);stream.flush();os.fsync(stream.fileno())
 except BaseException:
  raise
 fd=os.open(file.parent,os.O_RDONLY|os.O_NOFOLLOW)
 try:os.fsync(fd)
 finally:os.close(fd)
s=os.lstat(file)
assert stat.S_ISREG(s.st_mode) and not stat.S_ISLNK(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o222 and s.st_size==len(source)
fd=os.open(file,os.O_RDONLY|os.O_NOFOLLOW)
try:
 actual=os.read(fd,262145);after=os.fstat(fd);current=os.lstat(file)
 stamp=lambda v:(v.st_dev,v.st_ino,v.st_size,v.st_mtime_ns,v.st_ctime_ns,v.st_mode,v.st_uid,v.st_nlink)
 assert actual==source and stamp(s)==stamp(after)==stamp(current)
finally:os.close(fd)
result=subprocess.run(['/usr/bin/python3','-I','-S',str(file)],input=request,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env={'PATH':'/usr/bin:/bin:/usr/sbin:/sbin','LC_ALL':'C'},timeout=180)
assert result.returncode==0 and len(result.stdout)<=65536
sys.stdout.buffer.write(result.stdout)
`;
function shellQuote(value){return "'"+value.replaceAll("'","'\\''")+"'";}
function authorize(request){
 if(process.platform!=='darwin'||process.getuid?.()===0||!Buffer.isBuffer(request)||request.length>16384)throw Error('Interactive native macOS operator authorization required');
 const parsed=JSON.parse(request.toString('utf8'));validate(parsed,contract.$defs.request);
 if(parsed.platform!=='mac'||parsed.candidate.resourceId!=='customer-download-mac'||!Object.hasOwn(parsed.owner,'uid'))throw Error('Native Mac maintenance request required');
 const file=path.join(__dirname,'customer-qualification-maintenance-mac.py'),before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>262144||before.uid!==process.getuid()||before.mode&0o022||fs.realpathSync(file)!==file)throw Error('Reviewed private maintenance source required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let source;
 try{
  source=fs.readFileSync(fd);const stamp=s=>[s.dev,s.ino,s.size,s.uid,s.mode,s.nlink,s.mtimeMs,s.ctimeMs].join(':');
  if(stamp(before)!==stamp(fs.fstatSync(fd))||stamp(before)!==stamp(fs.lstatSync(file)))throw Error('Maintenance source changed');
 }finally{fs.closeSync(fd);}
 if(crypto.createHash('sha256').update(source).digest('hex')!==contract['x-aglit-maintenance-helper-sources']?.mac)throw Error('Reviewed maintenance helper source pin differs');
 // Both payloads are captured before the human authorization. Root verifies
 // those same bytes through a held file before invoking the fixed helper.
 const command=['/usr/bin/python3','-I','-S','-c',bootstrap,source.toString('base64'),request.toString('base64')].map(shellQuote).join(' ');
 const script='do shell script '+JSON.stringify(command)+' with administrator privileges';
 const result=spawnSync('/usr/bin/osascript',['-l','AppleScript','-e',script],{encoding:'utf8',timeout:240000,maxBuffer:131072,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C'}});
 if(result.error||result.status!==0)throw Error('Native administrator authorization declined or maintenance unavailable; checkpoints preserved');
 const value=JSON.parse(result.stdout);
 if(value.kind!=='aglit-customer-qualification-maintenance-receipt-v1')throw Error('Closed native maintenance receipt required');
 return{receipt:value,helperSourceSha256:crypto.createHash('sha256').update(source).digest('hex')};
}

// Fixed original Windows transport. SSH supplies an existing elevated native
// token; the Limited Pipeline coordinator remains separate and unchanged.
const windowsBootstrap=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent();$sid=$identity.User.Value
$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if($sid -cne 'S-1-5-21-1778931381-4266543411-850914771-1001' -or !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID -ine '89a8789a-a446-7914-ad3d-d843ae4e4089'){throw 'Original existing native administrator authorization required'}
$compressed=[Convert]::FromBase64String($packet.helper);if($compressed.Length -lt 1 -or $compressed.Length -gt 65536){throw 'Bounded reviewed source required'}
$memory=[IO.MemoryStream]::new($compressed);$gzip=[IO.Compression.GZipStream]::new($memory,[IO.Compression.CompressionMode]::Decompress);$out=[IO.MemoryStream]::new()
try{$buffer=New-Object byte[] 4096;while(($n=$gzip.Read($buffer,0,$buffer.Length)) -gt 0){$out.Write($buffer,0,$n);if($out.Length -gt 262144){throw 'Bounded reviewed source required'}};$source=$out.ToArray()}finally{$gzip.Dispose();$memory.Dispose();$out.Dispose()}
$request=[Convert]::FromBase64String($packet.request)
if($source.Length -lt 1 -or $source.Length -gt 262144 -or $request.Length -lt 1 -or $request.Length -gt 16384){throw 'Bounded reviewed source and request required'}
$sha=[Security.Cryptography.SHA256]::Create();try{$digest=([BitConverter]::ToString($sha.ComputeHash($source))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
if($digest -cne $packet.sha256){throw 'Exact reviewed helper required'}
$text=[Text.UTF8Encoding]::new($false,$true).GetString($source);$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseInput($text,[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'Exact native maintenance source required'}
$types=@($ast.FindAll({param($a)$a -is [Management.Automation.Language.CommandAst] -and $a.GetCommandName() -ceq 'Add-Type' -and $a.CommandElements.Count -eq 3},$true))
if($types.Count -ne 1){throw 'Exact native custody implementation required'}
Add-Type -TypeDefinition $types[0].CommandElements[2].Value
$base=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller'
$root=Join-Path $base 'customer-qualification-maintenance';$helpers=Join-Path $root 'helpers'
foreach($p in @($base,$root,$helpers)){
 if(![IO.Directory]::Exists($p)){[AglitQualificationCustody]::NewAdminDirectory($p,$sid,($p -eq $root))}
 $null=[AglitQualificationCustody]::Read($p,$true,$sid,([int](2+[int]($p -eq $root))),1)
}
$file=Join-Path $helpers ($digest+'.ps1')
$parents=[AglitQualificationCustody+Chain]::new($file,$sid)
try{
 if(![IO.File]::Exists($file)){
  [AglitQualificationCustody]::Absent($file,$sid)
  $stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try{$stream.Write($source,0,$source.Length);$stream.Flush($true)}finally{$stream.Dispose()}
  $acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'));$acl.SetAccessRuleProtection($true,$false)
  foreach($who in @('S-1-5-32-544','S-1-5-18')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow))}
  [IO.File]::SetAccessControl($file,$acl)
 }
 $held=[AglitQualificationCustody]::Read($file,$false,$sid,2,262144)
 if($held.sha256 -cne $digest -or $held.bytes -ne $source.Length){throw 'Protected reviewed helper differs'};$parents.Current()
 $start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
 $start.Arguments='-NoLogo -NoProfile -NonInteractive -File "'+$file+'"';$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 $child=[Diagnostics.Process]::Start($start)
 try{$child.StandardInput.BaseStream.Write($request,0,$request.Length);$child.StandardInput.Close();$output=$child.StandardOutput.ReadToEnd();$errorOutput=$child.StandardError.ReadToEnd();$child.WaitForExit();if($child.ExitCode -ne 0 -or $output.Length -gt 65536 -or $errorOutput.Length -gt 4096){throw 'Native fixed maintenance held; preserve original custody'};[Console]::Out.Write($output)}finally{$child.Dispose()}
 $parents.Current()
}finally{$parents.Dispose();[Array]::Clear($request,0,$request.Length)}
`;
function authorizeOriginalWindows(request){
 if(!['darwin','win32'].includes(process.platform)||!Buffer.isBuffer(request)||request.length<1||request.length>16384)throw Error('Original Windows operator request required');
 if(process.platform==='win32')require('../../packages/pipeline-app/src/original-windows-launch-context.cjs').assertOriginalWindowsLimitedHost();
 const parsed=JSON.parse(request.toString('utf8'));validate(parsed,contract.$defs.request);
 if(parsed.platform!=='win'||parsed.candidate.resourceId!=='customer-download-win'||parsed.original.deviceId!=='ecc0ab8810cb1ebf'||parsed.owner.sid!=='S-1-5-21-1778931381-4266543411-850914771-1001'||parsed.owner.hostBinding.toLowerCase()!=='89a8789a-a446-7914-ad3d-d843ae4e4089')throw Error('Original Windows native binding required');
 const file=path.join(__dirname,'customer-qualification-maintenance-windows.ps1'),before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>262144||process.platform==='darwin'&&(before.uid!==process.getuid()||before.mode&0o022)||fs.realpathSync(file)!==file)throw Error('Reviewed private maintenance source required');
 const nativeSource=process.platform==='win32'?require('./customer-controller-windows-custody.cjs').admitWindowsArtifactFiles([file])[0]:null;
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let source;
 try{source=fs.readFileSync(fd);const stamp=v=>[v.dev,v.ino,v.size,v.uid,v.mode,v.nlink,v.mtimeMs,v.ctimeMs].join(':');if(stamp(before)!==stamp(fs.fstatSync(fd))||stamp(before)!==stamp(fs.lstatSync(file)))throw Error('Reviewed source changed');}finally{fs.closeSync(fd);}
 const sha256=crypto.createHash('sha256').update(source).digest('hex');
 if(nativeSource){const after=require('./customer-controller-windows-custody.cjs').admitWindowsArtifactFiles([file])[0];if(nativeSource.sha256!==sha256||nativeSource.bytes!==source.length||JSON.stringify(nativeSource)!==JSON.stringify(after))throw Error('Reviewed native source changed');}
 if(sha256!==contract['x-aglit-maintenance-helper-sources'].win)throw Error('Reviewed native helper source pin differs');
 const packet=JSON.stringify({program:windowsBootstrap,helper:require('node:zlib').gzipSync(source).toString('base64'),request:request.toString('base64'),sha256});
 // Keep the Windows native command line below cmd.exe's limit. The fixed
 // maintained operator program and source travel in one bounded stdin packet.
 const reader=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$length=[int][Console]::In.ReadLine();if($length -lt 1 -or $length -gt 500000){throw 'Bounded fixed maintenance packet required'};$buffer=New-Object char[] $length;$at=0;while($at -lt $length){$n=[Console]::In.Read($buffer,$at,[Math]::Min(4096,$length-$at));if($n -lt 1){throw 'Complete fixed packet required'};$at+=$n};$packet=(-join $buffer)|ConvertFrom-Json;. ([ScriptBlock]::Create($packet.program))`;
 const command='powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(reader,'utf16le').toString('base64');
 const ssh=process.platform==='win32'?path.win32.join('C:/Windows','System32/OpenSSH/ssh.exe'):'/usr/bin/ssh';
 let nativeSsh;
 if(process.platform==='win32'){
  // A fixed filename is not native custody. Unknown OS ownership/link layouts
  // remain held by the existing strict reader; never weaken it for this route.
  try{nativeSsh=require('./customer-controller-windows-custody.cjs').admitWindowsArtifactFiles([ssh])[0];}
  catch{throw Error('Original Windows native SSH custody unavailable; preserve the request without new access grants');}
 }
 const admission=String.raw`$ErrorActionPreference='Stop';$i=[Security.Principal.WindowsIdentity]::GetCurrent();$p=[Security.Principal.WindowsPrincipal]::new($i);if($i.User.Value -cne 'S-1-5-21-1778931381-4266543411-850914771-1001' -or !$p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID -ine '89a8789a-a446-7914-ad3d-d843ae4e4089'){throw 'Original native authorization required'};[Console]::Write('original-windows-native-operator-v1')`;
 // The existing client occurrence must prove key+known-host admission before
 // sending a modifying helper. A Mac credential or Pipeline DPAPI is no proof.
 const probe=spawnSync(ssh,['-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=10','allen@aglit.ai','powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(admission,'utf16le').toString('base64')],{maxBuffer:16384});
 if(probe.error||probe.status!==0||probe.stdout.toString('utf8')!=='original-windows-native-operator-v1')throw Error('Existing original Windows SSH credential or known-host admission unavailable; preserve the request without installing credentials');
 if(nativeSsh&&JSON.stringify(nativeSsh)!==JSON.stringify(require('./customer-controller-windows-custody.cjs').admitWindowsArtifactFiles([ssh])[0]))throw Error('Original native SSH occurrence changed');
 const result=spawnSync(ssh,['-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=10','allen@aglit.ai',command],{input:Buffer.from(packet.length+'\n'+packet),maxBuffer:131072});
 if(result.error||result.status!==0)throw Error('Original Windows native maintenance held; preserve existing state and inspect the owned operation');
 if(nativeSsh&&JSON.stringify(nativeSsh)!==JSON.stringify(require('./customer-controller-windows-custody.cjs').admitWindowsArtifactFiles([ssh])[0]))throw Error('Original native SSH occurrence changed');
 const value=JSON.parse(result.stdout.toString('utf8'));validate(value,contract.$defs.receipt);
 if(value.scopeId!==parsed.scopeId||value.platform!=='win'||value.owner.sid!==parsed.owner.sid||value.owner.hostBinding.toLowerCase()!==parsed.owner.hostBinding.toLowerCase()||value.helperSourceSha256!==sha256)throw Error('Original native maintenance response differs');
 return{receipt:value,helperSourceSha256:sha256};
}
module.exports={authorize,authorizeOriginalWindows};
if(require.main===module){
 try{const args=process.argv.slice(2);if(args.length>1||args.length===1&&args[0]!=='--original-windows')throw Error('Fixed operator mode required');const bytes=Buffer.alloc(16385);let count=0,n;while(count<bytes.length&&(n=fs.readSync(0,bytes,count,bytes.length-count,null))>0)count+=n;const value=(args.length?authorizeOriginalWindows:authorize)(bytes.subarray(0,count));console.log(JSON.stringify(value));}
 catch{console.error('Native administrative customer maintenance unavailable; original state preserved.');process.exitCode=1;}
}
