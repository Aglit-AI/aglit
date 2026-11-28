import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
import {customerWindowsHiddenGuestTaskPrelude} from './customer-windows-hidden-guest-task';
import {customerWindowsHostTransport} from '../../desktop-app/electron/customer-windows-host-transport';
import {inspectCustomerCliBootstrapTree} from '../../host-setup-shared/src/contracts/customer-cli-bootstrap-tree.cjs';
import {control} from '../../cli/src/control.cjs';

// Guestcontrol can copy a public capsule with the elevated token's default
// Administrators owner. Repair that one admitted file while its native handle
// excludes replacement/writes; never broaden the private-file reader.
const publicCopy=String.raw`
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Runtime.InteropServices;using System.Security.AccessControl;using System.Security.Principal;using System.Security.Cryptography;using Microsoft.Win32.SafeHandles;
public static class AglitPublicBootstrapCopy {
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string name,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 [DllImport("advapi32.dll")] static extern uint GetSecurityInfo(SafeFileHandle handle,uint type,uint flags,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DllImport("advapi32.dll")] static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
 [DllImport("advapi32.dll")] static extern uint SetSecurityInfo(SafeFileHandle handle,uint type,uint flags,IntPtr owner,IntPtr group,IntPtr dacl,IntPtr sacl);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
 public static void Verify(string file,string sid,long size,string sha) {
  using(SafeFileHandle h=CreateFile(file,0xA0081,1,IntPtr.Zero,3,0x200000,IntPtr.Zero)) {
   Info info;if(h.IsInvalid||!GetFileInformationByHandle(h,out info)||info.Links!=1||(info.Attributes&0x410)!=0||(((long)info.HighSize<<32)|info.LowSize)!=size||size<1||size>64*1024*1024)throw new InvalidOperationException("Original public bootstrap copy required");
   IntPtr owner,group,dacl,sacl,descriptor;if(GetSecurityInfo(h,1,5,out owner,out group,out dacl,out sacl,out descriptor)!=0||descriptor==IntPtr.Zero)throw new InvalidOperationException("Bootstrap copy custody unavailable");
   string original;
   try{uint length=GetSecurityDescriptorLength(descriptor);if(length<20||length>65536)throw new InvalidOperationException("Bounded bootstrap copy custody required");byte[] b=new byte[length];Marshal.Copy(descriptor,b,0,(int)length);var security=new RawSecurityDescriptor(b,0);original=security.Owner==null?null:security.Owner.Value;
    if((original!=sid&&original!="S-1-5-32-544")||security.DiscretionaryAcl==null)throw new InvalidOperationException("Original public bootstrap copy owner required");
    bool user=false,system=false;foreach(GenericAce entry in security.DiscretionaryAcl){var ace=entry as CommonAce;if(ace==null||ace.AceQualifier!=AceQualifier.AccessAllowed||(ace.AceFlags&AceFlags.InheritOnly)!=0||(ace.SecurityIdentifier.Value!=sid&&ace.SecurityIdentifier.Value!="S-1-5-18")||ace.AccessMask!=(int)FileSystemRights.FullControl)throw new InvalidOperationException("Private public bootstrap copy required");if(ace.SecurityIdentifier.Value==sid)user=true;else system=true;}
    if(!user||!system)throw new InvalidOperationException("Original guest and SYSTEM custody required");
   }finally{LocalFree(descriptor);}
   using(var stream=new FileStream(h,FileAccess.Read)) {
    using(var hash=SHA256.Create()){if(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant()!=sha)throw new InvalidOperationException("Original bootstrap copy checksum required");}
    if(original!=sid){var identity=new SecurityIdentifier(sid);byte[] bytes=new byte[identity.BinaryLength];identity.GetBinaryForm(bytes,0);var pinned=GCHandle.Alloc(bytes,GCHandleType.Pinned);try{if(SetSecurityInfo(h,1,1,pinned.AddrOfPinnedObject(),IntPtr.Zero,IntPtr.Zero,IntPtr.Zero)!=0)throw new InvalidOperationException("Bootstrap copy ownership repair failed");}finally{pinned.Free();}}
   }
  }
 }
}
'@
`;

const owner=customerWindowsPrivateFilePrelude+publicCopy+String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'descriptor,owner'){throw 'Closed original CLI bootstrap request required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$computer=Get-CimInstance Win32_ComputerSystem
if(!($computer.Model -ceq 'VirtualBox' -or ($computer.Model -ceq 'Virtual Machine' -and $computer.Manufacturer -ceq 'Microsoft Corporation')) -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId -or $sid -cne $r.owner.guestSid){throw 'Original enrolled guest required'}
$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $root 'profile'
$marker=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($marker,$sid,$true)
$original=Get-Content -LiteralPath $marker -Raw|ConvertFrom-Json
if((@($original.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'enrollmentRevision,guestHardwareId,guestSid,hostBinding,installationId,kind,vmId' -or $original.kind -cne 'customer-windows-local-guest-owner-v1'){throw 'Closed original guest owner required'}
if((@($r.owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne (@($original.PSObject.Properties.Name|Sort-Object)-join ',')){throw 'Closed original guest enrollment required'}
foreach($name in $original.PSObject.Properties.Name){if($original.$name -cne $r.owner.$name){throw 'Guest enrollment changed'}}
$ownerSha=(Get-FileHash -LiteralPath $marker -Algorithm SHA256).Hash.ToLowerInvariant()
$d=$r.descriptor
if((@($d.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'archiveBytes,archiveSha256,cliVersion,expandedBytes,fileCount,kind,protocol,treeSha256' -or $d.kind -cne 'aglit-customer-cli-bootstrap-v1' -or $d.protocol -ne 1 -or $d.archiveSha256 -cnotmatch '^[a-f0-9]{64}$' -or $d.treeSha256 -cnotmatch '^[a-f0-9]{64}$' -or $d.archiveBytes -lt 1 -or $d.archiveBytes -gt 64MB -or $d.expandedBytes -lt 1 -or $d.expandedBytes -gt 128MB -or $d.fileCount -lt 1 -or $d.fileCount -gt 15000){throw 'Closed CLI bootstrap descriptor required'}
$transport=Join-Path $root 'host-transport-v1';$node=Join-Path $transport 'node.exe'
[AglitPrivateGuestFile]::Verify($node,$sid,$true)
if((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant() -cne '${customerWindowsHostTransport.sha256}'){throw 'Original Host transport required'}
$directory=Join-Path $transport 'cli-bootstrap'
function PrivateDirectory($path){
 if(!(Test-Path -LiteralPath $path)){
  $acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));$acl.SetAccessRuleProtection($true,$false)
  foreach($who in @($sid,'S-1-5-18')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
  [void][IO.Directory]::CreateDirectory($path,$acl)
 }
 $item=Get-Item -LiteralPath $path -Force;$acl=Get-Acl -LiteralPath $path
 if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$acl.AreAccessRulesProtected){throw 'Private bootstrap directory required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private bootstrap directory required'}}
}
PrivateDirectory $directory
$archive=Join-Path $directory ($d.archiveSha256+'.zip');$generation=Join-Path $directory $d.archiveSha256
`;

export const customerWindowsCliBootstrapPlan=owner+String.raw`
$present=Test-Path -LiteralPath $archive
if($present){[AglitPublicBootstrapCopy]::Verify($archive,$sid,$d.archiveBytes,$d.archiveSha256);[AglitPrivateGuestFile]::Verify($archive,$sid,$true)}
@{path=$archive;present=[bool]$present}|ConvertTo-Json -Compress
`;

const treeProgram=Buffer.from(`process.stdout.write(JSON.stringify((${inspectCustomerCliBootstrapTree.toString()})(process.argv[1])))`).toString('base64');
const statusProgram=Buffer.from(`const fs=require('node:fs'),net=require('node:net'),crypto=require('node:crypto');(${control.toString()})(process.argv[1],'status').then(status=>process.stdout.write(JSON.stringify(status))).catch(()=>{process.exitCode=1});`).toString('base64');

export const customerWindowsCliBootstrapInstall=owner+customerWindowsHiddenGuestTaskPrelude+String.raw`
[AglitPublicBootstrapCopy]::Verify($archive,$sid,$d.archiveBytes,$d.archiveSha256)
[AglitPrivateGuestFile]::Verify($archive,$sid,$true)
if((Get-Item -LiteralPath $archive).Length -ne $d.archiveBytes){throw 'Original bootstrap archive required'}
if(!(Test-Path -LiteralPath $generation)){
 $incoming=Join-Path $directory ('incoming-'+[guid]::NewGuid().ToString('N'));PrivateDirectory $incoming
 $stream=[IO.File]::Open($archive,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 try{
  $hash=[Security.Cryptography.SHA256]::Create()
  try{if(([BitConverter]::ToString($hash.ComputeHash($stream))).Replace('-','').ToLowerInvariant() -cne $d.archiveSha256){throw 'Bootstrap archive checksum differs'}}finally{$hash.Dispose()}
  $stream.Position=0;Add-Type -AssemblyName System.IO.Compression
  $zip=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read,$true)
  try{
   $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$total=0L
   foreach($entry in $zip.Entries){
    $name=$entry.FullName
    if(!$name -or $name.Length -gt 1024 -or $name -match '[\\:\x00-\x1f\x7f<>"|?*]' -or $name -notmatch '^(mini-computer-cli/|node_modules/npm/)' -or !$seen.Add($name)){throw 'Unsafe bootstrap archive entry'}
    foreach($part in $name.Split('/')){if(!$part -or $part -in @('.','..') -or $part -match '[. ]$' -or $part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)'){throw 'Canonical bootstrap archive entry required'}}
    $mode=($entry.ExternalAttributes -shr 16)-band 61440
    if($mode -ne 32768 -or $entry.Length -lt 0 -or ($total+=$entry.Length) -gt $d.expandedBytes -or $seen.Count -gt $d.fileCount){throw 'Bounded regular bootstrap archive required'}
    $target=Join-Path $incoming $name.Replace('/','\');$long='\\?\'+$target
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($long))
    $input=$entry.Open();$output=[IO.File]::Open($long,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try{$input.CopyTo($output);$output.Flush($true)}finally{$output.Dispose();$input.Dispose()}
    $acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));$acl.SetAccessRuleProtection($true,$false)
    foreach($who in @($sid,'S-1-5-18')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),'FullControl','Allow'))}
    [IO.File]::SetAccessControl($long,$acl)
   }
   if($total -ne $d.expandedBytes -or $seen.Count -ne $d.fileCount){throw 'Incomplete bootstrap archive'}
  }finally{$zip.Dispose()}
 }finally{$stream.Dispose()}
 $proof=& $node -e "eval(Buffer.from('${treeProgram}','base64').toString())" $incoming
 if($LASTEXITCODE -ne 0){throw 'Bootstrap inventory unavailable'};$proof=$proof|ConvertFrom-Json
 if($proof.treeSha256 -cne $d.treeSha256 -or $proof.fileCount -ne $d.fileCount -or $proof.expandedBytes -ne $d.expandedBytes){throw 'Bootstrap inventory differs'}
 $copiedNode=Join-Path $incoming 'node.exe';[IO.File]::Copy($node,$copiedNode,$false)
 $nodeAcl=Get-Acl -LiteralPath $copiedNode;$nodeAcl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));Set-Acl -LiteralPath $copiedNode -AclObject $nodeAcl
 if((Get-FileHash -LiteralPath $copiedNode -Algorithm SHA256).Hash.ToLowerInvariant() -cne '${customerWindowsHostTransport.sha256}'){throw 'Copied Host transport differs'}
 [IO.Directory]::Move($incoming,$generation)
}
$proof=& $node -e "eval(Buffer.from('${treeProgram}','base64').toString())" $generation
if($LASTEXITCODE -ne 0 -or ($proof|ConvertFrom-Json).treeSha256 -cne $d.treeSha256){throw 'Installed bootstrap inventory differs'}
$cliNode=Join-Path $generation 'node.exe';[AglitPrivateGuestFile]::Verify($cliNode,$sid,$true)
if((Get-FileHash -LiteralPath $cliNode -Algorithm SHA256).Hash.ToLowerInvariant() -cne '${customerWindowsHostTransport.sha256}'){throw 'Original CLI transport required'}
$launcher=Join-Path $generation 'run-cli.cmd'
function CliLauncherLines{return @('@echo off','set "NODE_OPTIONS="','set "NODE_PATH="','set "ELECTRON_RUN_AS_NODE="','"%~dp0node.exe" "%~dp0mini-computer-cli\bin\aglit-mini-computer.cjs" run --channel latest --accept-unsigned-windows --json')}
$lines=CliLauncherLines
if(Test-Path -LiteralPath $launcher){
 [AglitPrivateGuestFile]::Verify($launcher,$sid,$true)
 if(((Get-Content -LiteralPath $launcher)-join '\n') -cne ($lines-join '\n')){throw 'Existing CLI launcher preserved'}
}else{
 [IO.File]::WriteAllLines($launcher,$lines,[Text.Encoding]::ASCII)
 $acl=Get-Acl -LiteralPath $launcher;$acl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));Set-Acl -LiteralPath $launcher -AclObject $acl
}
$log=Join-Path $profile 'cli-bootstrap.log'
if(!(Test-Path -LiteralPath $log)){[IO.File]::WriteAllBytes($log,[byte[]]@());$acl=Get-Acl -LiteralPath $log;$acl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));Set-Acl -LiteralPath $log -AclObject $acl}
$hidden=GetHiddenGuestTaskAction $launcher $log $root
$taskName='Aglit Mini Computer CLI '+$original.installationId
$arguments=$hidden.Arguments
function OwnsLimitedTask($candidate){
 $account=$candidate.Principal.UserId
 try{$taskSid=if($account -match '^S-1-'){[Security.Principal.SecurityIdentifier]::new($account).Value}else{([Security.Principal.NTAccount]::new($account)).Translate([Security.Principal.SecurityIdentifier]).Value}}catch{return $false}
 return $taskSid -ceq $sid -and $candidate.Principal.LogonType -eq 'Interactive' -and $candidate.Principal.RunLevel -eq 'Limited' -and @($candidate.Actions).Count -eq 1 -and $candidate.Actions[0].WorkingDirectory -ceq $root
}
# Retire only the exact original v6 startup definition. Disabling its next start
# preserves any current Desktop and its work; the CLI refuses to overlap it.
$legacyName='Aglit Mini Computer '+$original.installationId
$legacyTask=Get-ScheduledTask -TaskName $legacyName -ErrorAction SilentlyContinue
if($legacyTask){
 $legacyLauncher=Join-Path $root 'start-local-guest-v6.cmd';[AglitPrivateGuestFile]::Verify($legacyLauncher,$sid,$false)
 if((Get-Item -LiteralPath $legacyLauncher).Length -gt 16384){throw 'Bounded original legacy launcher required'}
 $exe=Join-Path $root 'application\Aglit AI.exe'
 $legacyLines=@('@echo off','set "AGLIT_LOCAL_GUEST=1"',('set "AGLIT_USER_DATA_PATH='+$profile+'"'),('set "AGLIT_ELECTRON_USER_DATA_PATH='+$profile+'"'),('set "AGLIT_SDK_IPC_DIR='+$profile+'\ipc"'),('set "AGLIT_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"'),('set "AGLIT_API_SDK_IPC_CONFIG_PATH='+$profile+'\ipc\sdk-ipc.json"'),'set "ELECTRON_ENABLE_LOGGING=1"','set "ELECTRON_ENABLE_STACK_DUMPING=1"','set "AGLIT_DISABLE_BACKGROUND_THROTTLING="',('"'+$exe+'" --aglit-runtime-supervisor --enable-logging --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion,DirectXCapturer'))
 $legacyHidden=GetHiddenGuestTaskAction $legacyLauncher (Join-Path $profile 'desktop-startup.log') $root
 if(!(OwnsLimitedTask $legacyTask) -or $legacyTask.Actions[0].Execute -cne $legacyHidden.Execute -or $legacyTask.Actions[0].Arguments -cne $legacyHidden.Arguments -or ((Get-Content -LiteralPath $legacyLauncher)-join '\n') -cne ($legacyLines-join '\n')){throw 'Unknown existing Desktop startup preserved'}
}
$task=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if($task){
 if(!(OwnsLimitedTask $task) -or $task.Actions[0].Execute -cne $hidden.Execute){throw 'Existing CLI startup task preserved'}
 if($task.Actions[0].Arguments -cne $arguments){
  # A newer Host may carry a newer capsule. Admit the exact prior immutable
  # launcher, then update only the next action; never Stop the running task.
  if($task.Actions[0].Arguments -cnotmatch '^-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ([A-Za-z0-9+/=]+)$'){throw 'Existing CLI startup task preserved'}
  $program=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1]))
  $matches=[regex]::Matches($program,'([a-f0-9]{64})\\run-cli\.cmd')
  if($matches.Count -ne 1){throw 'Original CLI launcher generation required'}
  $previousGeneration=Join-Path $directory $matches[0].Groups[1].Value;if(!(Test-Path -LiteralPath $previousGeneration)){throw 'Original CLI launcher generation missing'};PrivateDirectory $previousGeneration
  $previousLauncher=Join-Path $previousGeneration 'run-cli.cmd';[AglitPrivateGuestFile]::Verify($previousLauncher,$sid,$true)
  if((Get-Item -LiteralPath $previousLauncher).Length -gt 16384 -or ((Get-Content -LiteralPath $previousLauncher)-join '\n') -cne ((CliLauncherLines)-join '\n')){throw 'Original CLI launcher preserved'}
  $previousHidden=GetHiddenGuestTaskAction $previousLauncher $log $root
  if($task.Actions[0].Arguments -cne $previousHidden.Arguments){throw 'Original CLI startup definition preserved'}
  $action=New-ScheduledTaskAction -Execute $hidden.Execute -Argument $arguments -WorkingDirectory $root
  Set-ScheduledTask -TaskName $taskName -Action $action|Out-Null
 }
}else{
 $action=New-ScheduledTaskAction -Execute $hidden.Execute -Argument $arguments -WorkingDirectory $root
 $principal=New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited
 $trigger=New-ScheduledTaskTrigger -AtLogOn -User $sid
 Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Trigger $trigger|Out-Null
}
$startedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();$restarted=(!$task -or $task.State -ne 'Running')
if($restarted){Start-ScheduledTask -TaskName $taskName}
$stateFile=Join-Path $root 'cli-bootstrap-state.json';$deadline=[DateTime]::UtcNow.AddMinutes(30)
do{
 if(Test-Path -LiteralPath $stateFile){
  [AglitPrivateGuestFile]::Verify($stateFile,$sid,$true)
  if((Get-Item -LiteralPath $stateFile).Length -gt 16384){throw 'Bounded CLI state required'}
  $stateStream=[IO.File]::Open($stateFile,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
  $reader=[IO.StreamReader]::new($stateStream,[Text.Encoding]::UTF8)
  try{$state=$reader.ReadToEnd()|ConvertFrom-Json}finally{$reader.Dispose()}
  if($state.kind -cne 'aglit-mini-computer-cli-state-v1' -or $state.ownerSha256 -cne $ownerSha){throw 'CLI enrollment changed'}
  if($state.state -ceq 'failed' -and (!$restarted -or $state.updatedAt -ge $startedAt)){throw ('CLI bootstrap failed: '+$state.reason)}
  if($state.state -ceq 'ready'){
   if($state.bootstrapVersion -ne 1 -or $state.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or $state.version -cnotmatch '^\d+\.\d+\.\d+$'){throw 'Compatible CLI Desktop required'}
   $sdk=Join-Path $profile 'ipc\sdk-ipc.json';if(!(Test-Path -LiteralPath $sdk)){Start-Sleep -Seconds 1;continue};[AglitPrivateGuestFile]::Verify($sdk,$sid,$true)
   $native=& $node -e "eval(Buffer.from('${statusProgram}','base64').toString())" $sdk
   if($LASTEXITCODE -eq 0){
    $live=$native|ConvertFrom-Json
    if($live.running -eq $true -and $live.miniComputerOwnerSha256 -ceq $ownerSha -and $live.bootstrapVersion -eq 1 -and $live.sourceCommit -ceq $state.sourceCommit -and $live.version -ceq $state.version){
     if($legacyTask -and $legacyTask.Settings.Enabled){Disable-ScheduledTask -TaskName $legacyName|Out-Null}
     @{state='installed';sourceCommit=$live.sourceCommit;version=$live.version;nativeRuntimeHandoff='unverified'}|ConvertTo-Json -Compress;exit
    }
   }
  }
 }
 Start-Sleep -Seconds 1
}while([DateTime]::UtcNow -lt $deadline)
throw 'CLI Desktop setup remains pending; inspect the original startup task before retrying'
`;
