# Read-only verifier for the current native VBox custody captured by the signed Host.
# The caller holds these exact files through installation; it never enrolls or changes a VM.
function Assert-CurrentCustomerPreservation($proof) {
 if(!$proof -or (@($proof.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'configurationSha256,diskFileId,guestSha256,kind,owner,ownerSha256,powerState,resourceJournalSha256' -or $proof.kind -cne 'aglit-current-customer-update-preservation-v1'){throw 'Actual current customer preservation required'}
 foreach($digest in @($proof.configurationSha256,$proof.guestSha256,$proof.ownerSha256)){if($digest -isnot [string] -or $digest -cnotmatch '^[a-f0-9]{64}$'){throw 'Exact native preservation digests required'}}
 if($proof.resourceJournalSha256 -ne $null -and ($proof.resourceJournalSha256 -isnot [string] -or $proof.resourceJournalSha256 -cnotmatch '^[a-f0-9]{64}$')){throw 'Original resource journal digest required'}
 $owner=$proof.owner;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $uuid='^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
 if(!$owner -or (@($owner.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'hostBinding,imageSha256,installationId,kind,phase,sid,vmId' -or $owner.kind -cne 'customer-windows-guest-v1' -or $owner.sid -cne $sid -or $owner.phase -cne 'setup' -or $owner.vmId -cnotmatch $uuid -or $owner.installationId -cnotmatch $uuid -or $owner.imageSha256 -cnotmatch '^[a-f0-9]{64}$' -or $proof.diskFileId -isnot [string] -or $proof.diskFileId -cnotmatch '^[0-9]{1,20}$' -or $proof.powerState -notin @('running','poweroff','saved','paused')){throw 'Closed original native customer custody required'}
 $hardware=[string](Get-CimInstance Win32_ComputerSystemProduct).UUID
 if(!$hardware -or $hardware -eq '00000000-0000-0000-0000-000000000000'){throw 'Actual physical hardware required'}
 $sha=[Security.Cryptography.SHA256]::Create()
 try{$binding='customer-windows:'+([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($hardware.ToLowerInvariant())))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
 if($owner.hostBinding -cne $binding){throw 'Original native physical host required'}
 $profile=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host'
 $root=Join-Path $profile 'customer-windows-guests-v1';$machine=Join-Path $root ('machines\aglit-'+$owner.vmId)
 $current=Join-Path $root 'current.json';$journal=Join-Path $root 'resources.json';$config=Join-Path $machine ('aglit-'+$owner.vmId+'.vbox');$disk=Join-Path $machine 'system.vdi'
 foreach($entry in @($profile,$root,(Join-Path $root 'engine'),(Join-Path $root 'machines'),$machine,$current,$config,$disk)){
  for($at=$entry;$at;$at=Split-Path -Parent $at){$item=Get-Item -LiteralPath $at -Force;if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical current native custody required'}}
  $acl=Get-Acl -LiteralPath $entry
  if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original native SID custody required'}
  foreach($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($ace.AccessControlType -ne 'Allow' -or $ace.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native custody required'}}
 }
 if((Get-Item -LiteralPath $current).Length -gt 4096 -or (Get-FileHash -LiteralPath $current -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proof.ownerSha256 -or (Get-Item -LiteralPath $config).Length -gt 2097152 -or (Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proof.configurationSha256){throw 'Original native owner/configuration changed'}
 if($proof.resourceJournalSha256 -eq $null){if(Test-Path -LiteralPath $journal){throw 'Resource transaction appeared during update'}}
 else{
  $item=Get-Item -LiteralPath $journal -Force
  if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 8192 -or (Get-FileHash -LiteralPath $journal -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proof.resourceJournalSha256 -or (Get-Content -LiteralPath $journal -Raw|ConvertFrom-Json).state -cne 'settled'){throw 'Original resource transaction remains unresolved or changed'}
 }
 if(-not ('AglitCurrentCustomerFile' -as [type])){
  Add-Type -TypeDefinition @'
using System; using System.IO; using System.Text; using System.Diagnostics; using System.Threading.Tasks; using System.ComponentModel; using System.Runtime.InteropServices; using Microsoft.Win32.SafeHandles;
public static class AglitCurrentCustomerFile {
 [StructLayout(LayoutKind.Sequential)] struct Info { public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written; public uint Volume,SizeHigh,SizeLow,Links,IdHigh,IdLow; }
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 [StructLayout(LayoutKind.Sequential)] struct Attributes {public uint Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreatePrivateFile(string file,uint access,uint share,ref Attributes security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text,uint version,out IntPtr descriptor,out uint size);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)] [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr pointer);
 // Same explicit owner/protected SID+SYSTEM DACL and CREATE_NEW primitive as
 // build custody. Default token ownership can otherwise be Administrators.
 public static FileStream CreatePrivate(string file,string sid) {
  if(System.Security.Principal.WindowsIdentity.GetCurrent().User.Value!=sid)throw new InvalidOperationException();
  IntPtr descriptor;uint size;if(!ConvertStringSecurityDescriptorToSecurityDescriptor("O:"+sid+"D:P(A;OICI;FA;;;"+sid+")(A;OICI;FA;;;SY)",1,out descriptor,out size))throw new Win32Exception(Marshal.GetLastWin32Error());
  SafeFileHandle handle=null;try {
   var security=new Attributes{Length=(uint)Marshal.SizeOf(typeof(Attributes)),Descriptor=descriptor,Inherit=false};
   handle=CreatePrivateFile(file,0xc0020000,0,ref security,1,0x2200000,IntPtr.Zero);
   Info info;if(handle.IsInvalid||!GetFileInformationByHandle(handle,out info))throw new Win32Exception(Marshal.GetLastWin32Error());
   if(info.Links!=1||(info.Attributes&0x410)!=0||info.SizeHigh!=0||info.SizeLow!=0)throw new InvalidOperationException();
   var stream=new FileStream(handle,FileAccess.Write,4096,false);handle=null;return stream;
  } finally {if(handle!=null)handle.Dispose();LocalFree(descriptor);}
 }
 // Fixed read-only VBox query. Bound bytes while collecting, then admit only
 // the same successfully exited occurrence with both pipes fully at EOF.
 static async Task<byte[]> ReadBounded(Stream stream,int maximum){using(var bytes=new MemoryStream()){byte[] buffer=new byte[4096];while(true){int count=await stream.ReadAsync(buffer,0,buffer.Length).ConfigureAwait(false);if(count==0)return bytes.ToArray();if(bytes.Length+count>maximum)throw new InvalidOperationException("Native VM inspector output limit");bytes.Write(buffer,0,count);}}}
 public static string Inspect(string file,string vmId,string engine){
  if(file!=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"Oracle\VirtualBox\VBoxManage.exe")||!System.Text.RegularExpressions.Regex.IsMatch(vmId,@"\A[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\z"))throw new InvalidOperationException("Fixed native VM inspector required");
  using(var process=new Process()){bool started=false;int pid=0;long birth=0;Task<byte[]> output=null,error=null;var deadline=Stopwatch.StartNew();
   process.StartInfo=new ProcessStartInfo(file,"showvminfo "+vmId+" --machinereadable"){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
   process.StartInfo.EnvironmentVariables["VBOX_USER_HOME"]=engine;
   try{if(!process.Start())throw new InvalidOperationException("Native VM inspector unavailable");started=true;pid=process.Id;birth=process.StartTime.ToUniversalTime().Ticks;
    output=ReadBounded(process.StandardOutput.BaseStream,65536);error=ReadBounded(process.StandardError.BaseStream,4096);
    int remaining=Math.Max(0,10000-(int)deadline.ElapsedMilliseconds);if(remaining==0||!process.WaitForExit(remaining))throw new InvalidOperationException("Native VM inspection timed out");
    remaining=Math.Max(0,10000-(int)deadline.ElapsedMilliseconds);if(remaining==0||!Task.WaitAll(new Task[]{output,error},remaining)||process.Id!=pid||process.StartTime.ToUniversalTime().Ticks!=birth||!process.HasExited||process.ExitCode!=0||error.Result.Length!=0||output.Result.Length==0)throw new InvalidOperationException("Native VM inspector not successfully closed");
    return new UTF8Encoding(false,true).GetString(output.Result);
   }finally{if(started&&!process.HasExited){if(process.Id!=pid||process.StartTime.ToUniversalTime().Ticks!=birth)throw new InvalidOperationException("Native VM inspector occurrence changed");process.Kill();if(!process.WaitForExit(5000))throw new InvalidOperationException("Owned native VM inspector closure not observed");}if(output!=null&&error!=null){try{Task.WaitAll(new Task[]{output,error},1000);}catch{}}}
  }
 }
 public static string Id(SafeFileHandle handle) { Info info;if(!GetFileInformationByHandle(handle,out info))throw new Win32Exception(Marshal.GetLastWin32Error());if(info.Links!=1)throw new Exception("Single native file required");return (((ulong)info.IdHigh<<32)|info.IdLow).ToString(System.Globalization.CultureInfo.InvariantCulture); }
}
'@
 }
 $files=@($current,$config,$disk);if($proof.resourceJournalSha256){$files+=@($journal)}
 foreach($entry in $files){
  $sharing=if($entry -ceq $disk){[IO.FileShare]::ReadWrite}else{[IO.FileShare]::Read}
  $held=[IO.File]::Open($entry,[IO.FileMode]::Open,[IO.FileAccess]::Read,$sharing)
  try{$id=[AglitCurrentCustomerFile]::Id($held.SafeFileHandle);if($entry -ceq $disk -and $id -cne $proof.diskFileId){throw 'Original native disk occurrence changed'}}catch{$held.Dispose();throw}
  $currentHolds.Add($held)
 }
 $vbox=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Oracle\VirtualBox\VBoxManage.exe'
 $signature=Get-AuthenticodeSignature -LiteralPath $vbox
 if(((Get-Item -LiteralPath $vbox -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or $signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or $signature.SignerCertificate.Subject -notmatch '(^|,\s*)O=(Oracle Corporation|"Oracle America, Inc\.")(,|$)'){throw 'Existing signed native VM inspector required'}
 $raw=[AglitCurrentCustomerFile]::Inspect($vbox,$owner.vmId,(Join-Path $root 'engine'))
 $fields=@{}
 foreach($line in ($raw -split '\r?\n')){if($line -cmatch '^(UUID|CfgFile|VMState)=(".*")$'){if($fields.ContainsKey($Matches[1])){throw 'Duplicate native VM scope'};$fields[$Matches[1]]=$Matches[2]|ConvertFrom-Json}}
 if($fields.UUID -cne $owner.vmId -or $fields.CfgFile -ine $config -or $fields.VMState -cne $proof.powerState){throw 'Original native VM/configuration/power changed'}
 if((Get-FileHash -LiteralPath $current -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proof.ownerSha256 -or (Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proof.configurationSha256){throw 'Current native custody changed during inspection'}
}

# Stamp only a completed verified installation; failure retains the previous receipt.
function Write-CurrentCustomerPackageProvenance($installation,[string]$executable,[string]$entry,[string]$manifest) {
 $profile=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Aglit Customer Host'
 $destination=Join-Path $profile 'package-installation-receipt.json'
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 function PrivateProvenance($file) {
  $item=Get-Item -LiteralPath $file -Force
  if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or (!$item.PSIsContainer -and $item.Length -gt 16384)){throw 'Original private package provenance required'}
  if(!$item.PSIsContainer){$held=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite);try{$null=[AglitCurrentCustomerFile]::Id($held.SafeFileHandle)}finally{$held.Dispose()}}
  $acl=Get-Acl -LiteralPath $file
  if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original native provenance owner required'}
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native provenance required'}}
 }
 PrivateProvenance $profile
 if(Test-Path -LiteralPath $destination){PrivateProvenance $destination}
 $record=[ordered]@{kind='aglit-customer-host-package-provenance-v1';installation=$installation;entrySha256=(Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash.ToLowerInvariant();executableSha256=(Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash.ToLowerInvariant();manifestSha256=(Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash.ToLowerInvariant();completedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
 $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($record|ConvertTo-Json -Depth 6 -Compress)+[Environment]::NewLine)
 $temporary=Join-Path $profile ('package-installation-receipt-'+[Guid]::NewGuid().ToString()+'.tmp')
 try{
  $stream=[AglitCurrentCustomerFile]::CreatePrivate($temporary,$sid)
  try{$null=[AglitCurrentCustomerFile]::Id($stream.SafeFileHandle);$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
  PrivateProvenance $temporary
  Assert-CurrentCustomerPreservation $currentProof
  if(Test-Path -LiteralPath $destination){PrivateProvenance $destination;[IO.File]::Replace($temporary,$destination,$null)}else{[IO.File]::Move($temporary,$destination)}
 }finally{if(Test-Path -LiteralPath $temporary){Remove-Item -LiteralPath $temporary -Force};[Array]::Clear($bytes,0,$bytes.Length)}
}
