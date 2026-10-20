'use strict';
// Read-only native occurrence evidence. No commands, environments or user data
// leave the probe; missing access is uncertainty, never process absence.
const {spawnSync}=require('node:child_process');
const program=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules'
Import-Module 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\CimCmdlets\CimCmdlets.psd1' -ErrorAction Stop
$raw=[Console]::In.ReadToEnd();if($raw.Length-gt16384){throw 'Bounded native occurrence input required'};$r=$raw|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join',')-cne'mode,pid,requesterPid,roots'-or$r.mode-cnotin@('identity','verifier','absence')-or$r.requesterPid-isnot[int]-or$r.requesterPid-lt2){throw 'Closed native occurrence request required'}
$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5
if($self.ParentProcessId-ne$r.requesterPid){throw 'Original requesting process required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$requester=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.requesterPid) -OperationTimeoutSec 5
if((Invoke-CimMethod -InputObject $requester -MethodName GetOwnerSid).Sid-cne$sid){throw 'Original native user required'}
function Hash([string]$text){$h=[Security.Cryptography.SHA256]::Create();try{return([BitConverter]::ToString($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($text)))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
if($r.mode-cin@('identity','verifier')){
 if($r.pid-isnot[int]-or$r.pid-lt1-or$r.roots.Count-ne0){throw 'Exact native occurrence required'}
 $first=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.pid) -OperationTimeoutSec 5
 if(!$first-or!$first.CommandLine-or(Invoke-CimMethod -InputObject $first -MethodName GetOwnerSid).Sid-cne$sid){throw 'Native occurrence unavailable'}
 $birth=$first.CreationDate.ToUniversalTime().ToString('o');$commandHash=Hash ([string]$first.CommandLine)
 $binary=$null;if($r.mode-ceq'verifier'){$file=Get-Item -LiteralPath $first.ExecutablePath -Force;if($file.PSIsContainer-or($file.Attributes-band[IO.FileAttributes]::ReparsePoint)-or$file.Length-lt1-or$file.Length-gt268435456){throw 'Actual native verifier executable required'};$binary=(Get-FileHash -LiteralPath $first.ExecutablePath -Algorithm SHA256).Hash.ToLowerInvariant()}
 $second=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.pid) -OperationTimeoutSec 5
 if(!$second-or$second.CreationDate.ToUniversalTime().ToString('o')-cne$birth-or(Hash ([string]$second.CommandLine))-cne$commandHash){throw 'Native occurrence changed'}
 $proof=@{pid=[int]$first.ProcessId;birth=$birth;commandSha256=$commandHash;occurrenceId=$null;closed=$false};if($binary){$proof.executableSha256=$binary};$proof|ConvertTo-Json -Compress
}else{
 if($r.pid-ne0-or$r.roots-isnot[array]-or$r.roots.Count-lt1-or$r.roots.Count-gt4){throw 'Bounded original job scope required'}
 foreach($root in $r.roots){if($root-isnot[string]-or$root.Length-lt16-or$root.Length-gt4096-or$root-match'[\x00-\x1f\x7f]'){throw 'Exact original job scope required'}}
 $rows=@(Get-CimInstance Win32_Process -OperationTimeoutSec 5);if($rows.Count-gt4096){throw 'Bounded native process observation required'}
 foreach($p in $rows){if($p.ProcessId-eq$PID-or$p.ProcessId-eq$r.requesterPid){continue};if(!$p.CommandLine){if((Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid -ErrorAction SilentlyContinue).Sid-ceq$sid){throw 'Owned process command unavailable'};continue};foreach($root in $r.roots){if(([string]$p.CommandLine).IndexOf($root,[StringComparison]::OrdinalIgnoreCase)-ge0){throw 'Original job process remains active'}}}
 @{absent=$true}|ConvertTo-Json -Compress
}`;
function probe(value){
 if(process.platform!=='win32')throw Error('Native Windows occurrence required');
 const request={...value,requesterPid:process.pid};
 const result=spawnSync(String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],{input:JSON.stringify(request),encoding:'utf8',timeout:45000,maxBuffer:16384,windowsHide:true,env:{SystemRoot:String.raw`C:\Windows`,WINDIR:String.raw`C:\Windows`,PATH:String.raw`C:\Windows\System32`,TEMP:process.env.TEMP,TMP:process.env.TMP}});
 if(result.error||result.status!==0)throw Error('Native Windows resource occurrence unavailable');
 return JSON.parse(result.stdout);
}
function identity(pid){
 if(!Number.isSafeInteger(pid)||pid<1)throw Error('Exact resource process required');
 const value=probe({mode:'identity',pid,roots:[]});
 if(Object.keys(value).sort().join(',')!=='birth,closed,commandSha256,occurrenceId,pid'||value.pid!==pid||typeof value.birth!=='string'||value.birth.length>128||!/^[a-f0-9]{64}$/.test(value.commandSha256)||value.occurrenceId!==null||value.closed!==false)throw Error('Closed native resource occurrence required');
 return value;
}
function jobProcessesAbsent(roots){const value=probe({mode:'absence',pid:0,roots});return Object.keys(value).join(',')==='absent'&&value.absent===true;}
function verifierIdentity(pid){const v=probe({mode:'verifier',pid,roots:[]});if(v.pid!==pid||typeof v.birth!=='string'||!/^[a-f0-9]{64}$/.test(v.executableSha256))throw Error('Actual native verifier identity unavailable');return{nativePid:pid,nativeBirthDigest:require('node:crypto').createHash('sha256').update(v.birth).digest('hex'),executableSha256:v.executableSha256};}
module.exports={identity,jobProcessesAbsent,verifierIdentity};
