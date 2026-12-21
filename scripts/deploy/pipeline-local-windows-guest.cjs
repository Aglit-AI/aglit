'use strict';
// Original Eglit only, using its existing administrator-enrolled guest SSH pins.
// This is the same read-only broker bootstrap used by the native host.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {readHeld,admitWindowsFiles,boundedChild}=require('./pipeline-windows-runtime-publisher.cjs');
const {windowsPath}=require('./pipeline-windows-runtime-publisher.cjs');
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const brokerClient=String.raw`
$brokerRoot='C:\ProgramData\Aglit AI Host Controller\managed\vm-inspection-broker'
$brokerHelper=Join-Path $brokerRoot 'broker.ps1';$brokerPlan=Join-Path $brokerRoot 'plan.json'
if(!(Test-Path -LiteralPath $brokerHelper) -or !(Test-Path -LiteralPath $brokerPlan)){throw 'Original VM inspection broker administrator setup required'}
$brokerHolds=[Collections.Generic.List[IO.FileStream]]::new()
try{
 foreach($brokerPath in @($brokerRoot,$brokerPlan,$brokerHelper)){
  for($brokerAt=$brokerPath;$brokerAt;$brokerAt=Split-Path -Parent $brokerAt){$brokerItem=Get-Item -LiteralPath $brokerAt -Force;if($brokerItem.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical native broker required'}}
  $brokerAcl=Get-Acl -LiteralPath $brokerPath
  if(!$brokerAcl.AreAccessRulesProtected -or $brokerAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')){throw 'Administrator-owned inspection broker required'}
  $brokerAllowed=if($brokerPath -ceq $brokerRoot){0x1200a9L}else{0x120089L}
  foreach($brokerAce in $brokerAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($brokerAce.AccessControlType -ne 'Allow' -or $brokerAce.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18',$sid) -or ($brokerAce.IdentityReference.Value -eq $sid -and (([long]$brokerAce.FileSystemRights -band (0xffffffffL -bxor $brokerAllowed)) -ne 0))){throw 'Runtime read-only inspection broker required'}}
 }
 $brokerPlanStream=[IO.File]::Open($brokerPlan,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);$brokerHolds.Add($brokerPlanStream)
 if($brokerPlanStream.Length -lt 1 -or $brokerPlanStream.Length -gt 16384){throw 'Bounded original inspection plan required'}
 $brokerPlanBytes=New-Object byte[] ([int]$brokerPlanStream.Length);$brokerOffset=0
 while($brokerOffset -lt $brokerPlanBytes.Length){$brokerRead=$brokerPlanStream.Read($brokerPlanBytes,$brokerOffset,$brokerPlanBytes.Length-$brokerOffset);if($brokerRead -lt 1){throw 'Complete broker plan required'};$brokerOffset+=$brokerRead}
 $brokerPlanValue=[Text.Encoding]::UTF8.GetString($brokerPlanBytes)|ConvertFrom-Json
 if($brokerPlanValue.runtimeSid -cne $sid -or $brokerPlanValue.hostBinding -cne $record.hostBinding -or $brokerPlanValue.vmId -cne $record.vmId -or $brokerPlanValue.deviceId -cne $record.deviceId -or $brokerPlanValue.helperSha256 -isnot [string] -or $brokerPlanValue.helperSha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact original inspection broker required'}
 $brokerSourceStream=[IO.File]::Open($brokerHelper,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);$brokerHolds.Add($brokerSourceStream)
 if($brokerSourceStream.Length -lt 1 -or $brokerSourceStream.Length -gt 65536){throw 'Bounded original inspection helper required'}
 $brokerSha=[Security.Cryptography.SHA256]::Create()
 try{
  $brokerSourceSha=([BitConverter]::ToString($brokerSha.ComputeHash($brokerSourceStream))).Replace('-','').ToLowerInvariant()
  $brokerPlanSha=([BitConverter]::ToString($brokerSha.ComputeHash($brokerPlanBytes))).Replace('-','').ToLowerInvariant()
 }finally{$brokerSha.Dispose()}
 if($brokerSourceSha -cne $brokerPlanValue.helperSha256){throw 'Installed immutable inspection helper required'}
 # Both files remain held without write/delete sharing during execution. The
 # helper also checks native single-link identity and the actual kernel peer.
 $brokerSourceStream.Position=0;$brokerMemory=[IO.MemoryStream]::new();try{$brokerSourceStream.CopyTo($brokerMemory);$brokerFrozenSource=$brokerMemory.ToArray()}finally{$brokerMemory.Dispose()}
 $brokerRaw=& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($brokerFrozenSource))) -Mode Inspect -PlanFile $brokerPlan -PlanSha256 $brokerPlanSha -FrozenSourcePath $brokerHelper
 if(!$? -or @($brokerRaw).Count -ne 1 -or $brokerRaw -isnot [string] -or [Text.Encoding]::UTF8.GetByteCount($brokerRaw) -gt 4096){throw 'Original broker inspection unavailable'}
 $broker=$brokerRaw|ConvertFrom-Json
 if($broker.enrollmentSha256 -cne (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -or $broker.hostBinding -cne $record.hostBinding -or $broker.runtimeSid -cne $sid -or $broker.vmId -cne $record.vmId -or $broker.vmName -cne $record.vmName -or $broker.deviceId -cne $record.deviceId){throw 'Original broker inspection scope changed'}
 $broker
}finally{foreach($brokerHeld in $brokerHolds){$brokerHeld.Dispose()}}
`;
const inspect=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules'
Import-Module 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\CimCmdlets\CimCmdlets.psd1' -ErrorAction Stop
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'deviceFingerprint,deviceId,physicalHost,requesterPid,vmName'){throw 'Closed original local guest scope required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if($sid -cne 'S-1-5-21-1778931381-4266543411-850914771-1001' -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne '89a8789a-a446-7914-ad3d-d843ae4e4089' -or (Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)).ParentProcessId -ne $r.requesterPid){throw 'Original Limited native Eglit process required'}
$file='C:\ProgramData\Aglit AI Host Controller\managed\host-vm-enrollment.json'
foreach($at in @((Split-Path -Parent (Split-Path -Parent $file)),(Split-Path -Parent $file),$file)){
 $st=Get-Item -LiteralPath $at -Force;$acl=Get-Acl -LiteralPath $at
 if(($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')){throw 'Original administrator enrollment required'}
 foreach($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($ace.AccessControlType -ne 'Allow' -or $ace.IdentityReference.Value -notin @('S-1-5-32-544','S-1-5-18',$sid) -or ($ace.IdentityReference.Value -eq $sid -and ([int]$ace.FileSystemRights -band 0xD0116))){throw 'Protected original enrollment required'}}
}
$fd=[IO.File]::Open($file,'Open','Read','Read')
try{
 if($fd.Length -lt 1 -or $fd.Length -gt 32768){throw 'Bounded original enrollment required'}
 $memory=[IO.MemoryStream]::new();try{$fd.CopyTo($memory);$bytes=$memory.ToArray()}finally{$memory.Dispose()}
 $record=[Text.Encoding]::UTF8.GetString($bytes)|ConvertFrom-Json
 if((@($record.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'deviceId,hostBinding,kind,originalHostDns,publicKeyFingerprint,registrySha256,runtimeSid,transport,vmId,vmName' -or $record.kind -cne 'aglit-managed-windows-hyperv-enrollment-v1' -or $record.deviceId -cne 'ecc0ab8810cb1ebf' -or $r.deviceId -cne $record.deviceId -or $record.runtimeSid -cne $sid -or $record.vmId -cne '5eb1bdb1-aa98-4a45-ae82-45bbb9dc0691' -or $record.originalHostDns -cnotmatch '^allens-windows\.[a-z0-9-]+\.ts\.net$' -or $r.physicalHost -cne $record.originalHostDns -or $r.vmName -cne $record.vmName -or $r.deviceFingerprint -cne $record.publicKeyFingerprint){throw 'Exact original enrolled guest required'}
 $b=& { __BROKER__ }
 if($b.power -cne 'running' -or $b.guestAddresses -cnotcontains $record.transport.guestAddress){throw 'Original running VM address required'}
 $t=$record.transport
 if((@($t.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'devicePublicKey,guestAddress,guestHardwareId,guestNodePath,guestNodeSha256,guestSid,kind,sshHostKeyAlias,sshIdentityFile,sshIdentitySha256,sshKnownHostsFile,sshKnownHostsSha256,sshUser' -or $t.kind -cne 'existing-pinned-ssh-v1'){throw 'Existing enrolled SSH transport required'}
 [pscustomobject]@{enrollment=$record;enrollmentSha256=(Get-FileHash $file -Algorithm SHA256).Hash.ToLowerInvariant()}|ConvertTo-Json -Depth 5 -Compress
}finally{$fd.Dispose()}
`.replace('__BROKER__',()=>brokerClient);
const env=()=>{const value={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'};for(const k of ['TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','ProgramData'])if(process.env[k])value[k]=windowsPath(process.env[k]);return value;};
function sshArgs(scope,command){
 const t=scope.enrollment.transport;
 // Exactly the host app's pinned OpenSSH policy; never load a user config,
 // substitute a system known-hosts file, use an agent, or fall back to passwords.
 const known='UserKnownHostsFile="'+t.sshKnownHostsFile.replace(/\\/g,'/').replace(/%/g,'%%')+'"';
 return ['-F','NUL','-T','-i',t.sshIdentityFile,'-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o',known,'-o','GlobalKnownHostsFile=NUL','-o','HostKeyAlias='+t.sshHostKeyAlias,'-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-o','ProxyCommand=none','-o','ProxyJump=none','-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no','-o','ConnectTimeout=10','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2',t.sshUser+'@'+t.guestAddress,command];
}
const guestPrelude=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules'
$s=__SCOPE__|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $s.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $s.guestHardwareId){throw 'Original guest native identity differs'}
$n=$s.guestNodePath
$nodeItem=Get-Item -LiteralPath $n -Force;if($nodeItem.PSIsContainer -or ($nodeItem.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Original admitted guest Node required'}
if((Get-FileHash -LiteralPath $n -Algorithm SHA256).Hash.ToLowerInvariant() -cne $s.guestNodeSha256){throw 'Original enrolled guest Node differs'}
for($at=Split-Path -Parent $n;$at;$at=Split-Path -Parent $at){$d=Get-Item -LiteralPath $at -Force;if(!$d.PSIsContainer -or ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical enrolled guest path required'}}
function PrivateGuestFile([string]$file,[int]$limit){
 $item=Get-Item -LiteralPath $file -Force;$acl=Get-Acl -LiteralPath $file
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1 -or $item.Length -gt $limit -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original private guest resource required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){throw 'Original private guest resource required'}}
 for($at=Split-Path -Parent $file;$at;$at=Split-Path -Parent $at){$dir=Get-Item -LiteralPath $at -Force;if(!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical original guest resource required'}}
}
$profile=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI'
PrivateGuestFile (Join-Path $profile 'app-rsa-key.pem') 16384
PrivateGuestFile (Join-Path $profile 'ipc\sdk-ipc.json') 16384
function ReadFrame([int]$n){
 if($n -lt 1 -or $n -gt 178956972){throw 'Input bound exceeded'}
 $v=New-Object byte[] $n;$at=0;$stream=[Console]::OpenStandardInput()
 try{while($at -lt $n){$k=$stream.Read($v,$at,$n-$at);if($k -lt 1){throw 'Truncated input'};$at+=$k};return ,$v}
 catch{[Array]::Clear($v,0,$v.Length);throw}finally{$stream.Dispose()}
}
`;
function guestCommand(scope,body){
 const t=scope.enrollment.transport,publicScope={guestSid:t.guestSid,guestHardwareId:t.guestHardwareId,guestNodePath:t.guestNodePath,guestNodeSha256:t.guestNodeSha256};
 // JSON is a single-quoted PowerShell data literal, with every apostrophe and
 // non-ASCII code unit encoded as JSON unicode escape before quoting. Neither
 // ASCII nor smart quote characters can become PowerShell syntax.
 const literal="'"+JSON.stringify(publicScope).replace(/[\u0080-\uffff']/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))+"'";
 const script=guestPrelude.replace('__SCOPE__',()=>literal)+body;
 // Carry only the fixed reviewed bootstrap plus closed public scope in argv.
 // Compression keeps the native cmd.exe boundary below 7900 characters; code
 // and runtime archive still travel separately on encrypted SSH stdin.
 if(Buffer.byteLength(script)>16384)throw Error('Bounded original guest bootstrap required');
 const packed=require('node:zlib').gzipSync(Buffer.from(script),{level:9}).toString('base64');
 const bootstrap="$r=[IO.StreamReader]::new([IO.Compression.GZipStream]::new([IO.MemoryStream]::new([Convert]::FromBase64String('"+packed+"')),[IO.Compression.CompressionMode]::Decompress));try{&([ScriptBlock]::Create($r.ReadToEnd()))}finally{$r.Dispose()}";
 const command='powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(bootstrap,'utf16le').toString('base64');
 if(command.length>7900)throw Error('Original local guest bootstrap exceeds native bound');return command;
}
async function captureLocalWindowsGuest(deviceId,device){
 if(process.platform!=='win32'||process.arch!=='x64'||deviceId!=='ecc0ab8810cb1ebf'||device.platform!=='win'||device.connection?.transport!=='hyper-v'||device.connection.physicalHost!==require('../lib/tailnet.cjs').tailnetHost('allens-windows'))throw Error('Original local Windows guest required');
 const request={deviceId,deviceFingerprint:device.deviceIdentity.publicKeyFingerprint,physicalHost:device.connection.physicalHost,vmName:device.connection.vmName,requesterPid:process.pid};
 const raw=await boundedChild('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(inspect,'utf16le').toString('base64')],{input:JSON.stringify(request),env:env(),timeout:45000,maximum:32768});
 const result=JSON.parse(raw),e=result.enrollment,t=e?.transport;
 if(!e||e.deviceId!==deviceId||e.originalHostDns!==request.physicalHost||e.publicKeyFingerprint!==request.deviceFingerprint||t?.kind!=='existing-pinned-ssh-v1'||typeof t.sshUser!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(t.sshUser)||typeof t.sshHostKeyAlias!=='string'||!/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(t.sshHostKeyAlias)||typeof t.guestAddress!=='string'||require('node:net').isIP(t.guestAddress)!==4||!/^S-1-5-21-(\d+-){3}\d+$/.test(t.guestSid)||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(t.guestHardwareId)||![t.sshIdentitySha256,t.sshKnownHostsSha256,t.guestNodeSha256,result.enrollmentSha256].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)))throw Error('Closed original local SSH transport required');
 for(const value of [t.sshIdentityFile,t.sshKnownHostsFile,t.guestNodePath])windowsPath(value);
 if(path.win32.basename(t.guestNodePath).toLowerCase()!=='node.exe'||[t.sshIdentityFile,t.sshKnownHostsFile].some(v=>/["$\x00-\x1f]/.test(v)))throw Error('Literal original guest SSH files required');
 const key=crypto.createPublicKey(t.devicePublicKey);if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails?.modulusLength<2048||hash(key.export({type:'spki',format:'der'}))!==request.deviceFingerprint)throw Error('Original enrolled guest public identity required');
 const rows=[];try{
  rows.push(readHeld(t.sshIdentityFile,65536));rows.push(readHeld(t.sshKnownHostsFile,65536));await admitWindowsFiles(rows);
  if(rows[0].digest!==t.sshIdentitySha256||rows[1].digest!==t.sshKnownHostsSha256)throw Error('Original enrolled SSH bytes changed');
  const executable='C:\\Windows\\System32\\OpenSSH\\ssh.exe',st=fs.lstatSync(executable);if(!st.isFile()||st.isSymbolicLink()||fs.realpathSync(executable).toLowerCase()!==executable.toLowerCase())throw Error('Existing canonical native OpenSSH required');
  return {enrollment:e,enrollmentSha256:result.enrollmentSha256,executable,assert(){for(const row of rows)row.assert();if(hash(fs.readFileSync('C:\\ProgramData\\Aglit AI Host Controller\\managed\\host-vm-enrollment.json'))!==result.enrollmentSha256)throw Error('Original local guest enrollment changed');},close(){for(const row of rows){row.bytes.fill(0);fs.closeSync(row.fd);}}};
 }catch(error){for(const row of rows){row.bytes.fill(0);fs.closeSync(row.fd);}throw error;}
}
async function executeLocalWindowsGuest(scope,script,run,{timeout=45000}={}){
 scope.assert();if(typeof script!=='string'||Buffer.byteLength(script)>128000)throw Error('Bounded original guest control required');
 if(![45000,180000,240000].includes(timeout))throw Error('Closed original guest execution deadline required');
 const body=String.raw`
$frame=ReadFrame __LENGTH__;try{$code=[Text.UTF8Encoding]::new($false,$true).GetString($frame)}finally{[Array]::Clear($frame,0,$frame.Length)}
$i=[Diagnostics.ProcessStartInfo]::new();$i.FileName=$n;$i.Arguments='-';$i.UseShellExecute=$false;$i.CreateNoWindow=$true;$i.RedirectStandardInput=$true;$i.RedirectStandardOutput=$true;$i.RedirectStandardError=$true
$i.EnvironmentVariables.Clear()
foreach($name in @('SystemRoot','WINDIR','TEMP','TMP','APPDATA','LOCALAPPDATA','USERPROFILE')){if([Environment]::GetEnvironmentVariable($name)){$i.EnvironmentVariables[$name]=[Environment]::GetEnvironmentVariable($name)}}
$i.EnvironmentVariables['APPDATA']=[Environment]::GetFolderPath('ApplicationData')
$c=[Diagnostics.Process]::new();$c.StartInfo=$i;$started=$false
try{if(!$c.Start()){throw 'Original guest control unavailable'};$started=$true;$o=$c.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput());$e=$c.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError());$u=[Text.Encoding]::UTF8.GetBytes($code);try{$c.StandardInput.BaseStream.Write($u,0,$u.Length);$c.StandardInput.BaseStream.Flush();$c.StandardInput.BaseStream.Close()}finally{[Array]::Clear($u,0,$u.Length)};if(!$c.WaitForExit(__WAIT__)){throw 'Original guest control deadline'};$null=$o.GetAwaiter().GetResult();$null=$e.GetAwaiter().GetResult();exit $c.ExitCode}
finally{if($started -and !$c.HasExited){$c.Kill();$c.WaitForExit(5000)|Out-Null};$c.Dispose()}
`.replace('__WAIT__',()=>String(timeout-7000)).replace('__LENGTH__',()=>String(Buffer.byteLength(script)));
 const text=await run(scope.executable,sshArgs(scope,guestCommand(scope,body)),{capture:true,input:script,env:env(),timeout});scope.assert();return text;
}
async function transferLocalWindowsRuntime(scope,job,run){
 if(typeof job.id!=='string'||!/^[a-f0-9-]{36}$/.test(job.id)||!job.runtimeArtifact||!/^[a-f0-9]{64}$/.test(job.runtimeArtifact.sha256))throw Error('Exact admitted runtime transfer required');
 const file=job.runtimeArtifact.archive,st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>128*1024**2)throw Error('Bounded admitted original runtime required');
 const fd=fs.openSync(file,'r');let bytes;try{bytes=fs.readFileSync(fd);if(hash(bytes)!==job.runtimeArtifact.sha256||stamp(fs.fstatSync(fd))!==stamp(st)||stamp(fs.lstatSync(file))!==stamp(st))throw Error('Original runtime archive changed');scope.assert();
  const body=String.raw`
$j='__JOB__';$h='__SHA__'
$root=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit AI'
foreach($d in @($root,(Join-Path $root 'deploy'),(Join-Path $root 'deploy\pipeline-incoming'))){
 if(!(Test-Path -LiteralPath $d)){$a=[Security.AccessControl.DirectorySecurity]::new();$a.SetSecurityDescriptorSddlForm(('O:'+$sid+'D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;'+$sid+')'));[IO.Directory]::CreateDirectory($d,$a)|Out-Null}
 for($at=$d;$at;$at=Split-Path -Parent $at){if((Get-Item -LiteralPath $at -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Runtime path changed'}}
 $a=Get-Acl -LiteralPath $d;if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Runtime owner changed'}
 foreach($r in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($r.AccessControlType -ne 'Allow' -or $r.IdentityReference.Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){throw 'Runtime ACL changed'}}
}
$file=Join-Path $root ('deploy\pipeline-incoming\'+$j+'.runtime.gz');if(Test-Path -LiteralPath $file){throw 'Existing transfer'};$frame=ReadFrame __TRANSFER_LENGTH__;try{$v=[Text.UTF8Encoding]::new($false,$true).GetString($frame)}finally{[Array]::Clear($frame,0,$frame.Length)}
$b=[Convert]::FromBase64String($v);try{if(!$b.Length -or $b.Length -gt 134217728){throw 'Transfer size'};$q=[Security.Cryptography.SHA256]::Create();try{if(([BitConverter]::ToString($q.ComputeHash($b))).Replace('-','').ToLowerInvariant() -cne $h){throw 'Archive hash'}}finally{$q.Dispose()};$f=[IO.File]::Open($file,'CreateNew','Write','None');try{$f.Write($b,0,$b.Length);$f.Flush($true)}finally{$f.Dispose()}}finally{[Array]::Clear($b,0,$b.Length)}
[pscustomobject]@{jobId=$j;archive=$file;sha256=$h}|ConvertTo-Json -Compress
`.replaceAll('__JOB__',job.id).replaceAll('__SHA__',job.runtimeArtifact.sha256).replace('__TRANSFER_LENGTH__',()=>String(Math.ceil(bytes.length/3)*4));
  const raw=await run(scope.executable,sshArgs(scope,guestCommand(scope,body)),{capture:true,input:bytes.toString('base64'),runtimeTransfer:true,env:env(),timeout:240000}),result=JSON.parse(raw);
  if(Object.keys(result).sort().join(',')!=='archive,jobId,sha256'||result.jobId!==job.id||result.sha256!==job.runtimeArtifact.sha256||typeof result.archive!=='string'||!/^C:\\Users\\[^\\\r\n]+\\AppData\\Roaming\\Aglit AI\\deploy\\pipeline-incoming\\[a-f0-9-]{36}\.runtime\.gz$/.test(result.archive))throw Error('Original runtime transfer receipt differs');if(stamp(fs.fstatSync(fd))!==stamp(st)||stamp(fs.lstatSync(file))!==stamp(st))throw Error('Original runtime archive changed');scope.assert();return result.archive;
 }finally{bytes?.fill(0);fs.closeSync(fd);}
}
module.exports={captureLocalWindowsGuest,executeLocalWindowsGuest,transferLocalWindowsRuntime};
