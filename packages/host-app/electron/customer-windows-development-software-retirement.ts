import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
import {customerWindowsDevelopmentGuestOwner} from './customer-windows-development-software';

/** Retire only pinned obsolete programs; preserve profiles and selected software. */
export const customerWindowsDevelopmentSoftwareRetirement=customerWindowsPrivateFilePrelude+customerWindowsDevelopmentGuestOwner+String.raw` 
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'apply,candidate,currentBuildInfo,nextSource,owner' -or $r.apply -isnot [bool] -or $r.nextSource -cnotmatch '^[a-f0-9]{40}$'){throw 'Closed preserved-software retirement required'}
$copyFile=Join-Path $profile 'application-copy.json'
if(!(Test-Path -LiteralPath $copyFile)){if($null -ne $r.candidate){throw 'Completed current application required'};@{kind='aglit-development-preserved-software-v1';state='inventory';currentSource=$null;pairs=@()}|ConvertTo-Json -Compress;exit}
[AglitPrivateGuestFile]::Verify($copyFile,$sid.Value,$false)
$copyStream=[IO.File]::Open($copyFile,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
 $copy=[IO.StreamReader]::new($copyStream).ReadToEnd()|ConvertFrom-Json
 if($copy.kind -cne 'customer-windows-application-copy-v1' -or $copy.installationId -cne $marker.installationId -or $copy.vmId -cne $marker.vmId -or $copy.guestSid -cne $sid.Value -or $copy.sourceCommit -cnotmatch '^[a-f0-9]{40}$'){throw 'Original installed software receipt required'}
 $entries=@(Get-ChildItem -LiteralPath $parent -Directory -Force|Where-Object {$_.Name -cmatch '^application-preserved-[a-f0-9]{40}-[a-f0-9]{40}$'}|Sort-Object CreationTimeUtc -Descending)
 if($entries.Count -gt 64){throw 'Bounded original preserved software required'}
 $pairs=@();foreach($entry in $entries){$parts=$entry.Name.Split('-');$source=$parts[2];$next=$parts[3];if($entry.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Original preserved application required'};$pairs+=@{sourceCommit=$source;nextSource=$next;protected=($source -ceq $copy.sourceCommit -or $source -ceq $r.nextSource)}}
 if($null -eq $r.candidate){@{kind='aglit-development-preserved-software-v1';state='inventory';currentSource=$copy.sourceCommit;pairs=$pairs}|ConvertTo-Json -Compress -Depth 4;exit}
 $application=Join-Path $parent 'application'
 $buildFile=Join-Path $application 'resources\app.asar.unpacked\dist-electron\desktop-app\build-info.json'
 $cursor=$application;foreach($part in @('resources','app.asar.unpacked','dist-electron','desktop-app','build-info.json')){$cursor=Join-Path $cursor $part;$item=Get-Item -LiteralPath $cursor -Force;if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical current software required'}}
 $expected=$r.currentBuildInfo
 if((@($expected.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,sha256' -or $expected.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $expected.bytes -lt 1 -or $expected.bytes -gt 1MB -or $item.PSIsContainer -or $item.LinkType -eq 'HardLink' -or $item.Length -ne $expected.bytes -or (Get-FileHash -LiteralPath $buildFile -Algorithm SHA256).Hash.ToLowerInvariant() -cne $expected.sha256){throw 'Pinned current program metadata required'}
 $build=Get-Content -LiteralPath $buildFile -Raw|ConvertFrom-Json
 if($build.gitCommit -cne $copy.sourceCommit -or $build.version -cne $copy.version -or $build.dirty -isnot [bool] -or $build.dirty){throw 'Completed current application required'}

 $p=$r.candidate
 if((@($p.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'files,manifestSha256,nextSource,sourceCommit,version' -or $p.sourceCommit -cnotmatch '^[a-f0-9]{40}$' -or $p.nextSource -cnotmatch '^[a-f0-9]{40}$' -or $p.manifestSha256 -cnotmatch '^[a-f0-9]{64}$' -or $p.version -cnotmatch '^\d+\.\d+\.\d+$' -or @($p.files).Count -lt 13 -or @($p.files).Count -gt 20000){throw 'Pinned preserved software required'}
 $pair=@($pairs|Where-Object {$_.sourceCommit -ceq $p.sourceCommit -and $_.nextSource -ceq $p.nextSource})
 if($pair.Count -ne 1 -or $pair[0].protected){throw 'Selected software preserved'}
 $root=Join-Path $parent ('application-preserved-'+$p.sourceCommit+'-'+$p.nextSource)
 if([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($root)) -cne $parent){throw 'Original software path required'}
 $oldRecord=Join-Path $profile ('application-copy-preserved-'+$p.sourceCommit+'-'+$p.nextSource+'.json')
 [AglitPrivateGuestFile]::Verify($oldRecord,$sid.Value,$false)
 $recordStream=[IO.File]::Open($oldRecord,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 try{
  $record=[IO.StreamReader]::new($recordStream).ReadToEnd()|ConvertFrom-Json
  if($record.kind -cne $copy.kind -or $record.installationId -cne $marker.installationId -or $record.vmId -cne $marker.vmId -or $record.guestSid -cne $sid.Value -or $record.sourceCommit -cne $p.sourceCommit -or $record.version -cne $p.version -or $record.manifestSha256 -cne $p.manifestSha256){throw 'Original preserved copy binding required'}
  $rootItem=Get-Item -LiteralPath $root -Force;$rootAcl=Get-Acl -LiteralPath $root
  if(!$rootItem.PSIsContainer -or ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $rootAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Original private program required'}
  foreach($rule in $rootAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Foreign software access preserved'}}
  foreach($ledger in @(Get-ChildItem -LiteralPath $profile -File -Filter 'development-software-retirement-*.json')){if($ledger.Length -gt 8192){throw 'Bounded retirement evidence required'};$prior=Get-Content -LiteralPath $ledger.FullName -Raw|ConvertFrom-Json;if($prior.sourceCommit -ceq $p.sourceCommit -and $prior.nextSource -ceq $p.nextSource -and $prior.state -cne 'removed'){throw 'Original incomplete retirement preserved'}}
  Add-Type -TypeDefinition @'
using System;using System.IO;using System.Runtime.InteropServices;using System.Security.Cryptography;using Microsoft.Win32.SafeHandles;
public sealed class AglitSoftwareFile : IDisposable {
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string p,uint a,uint s,IntPtr x,uint d,uint f,IntPtr t);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle h,int c,ref int d,uint n);

 public sealed class Entry {public string FullName;public string Name;public uint Attributes;public bool IsDirectory {get{return (Attributes&0x10)!=0;}}public string Extension {get{return Path.GetExtension(Name);}}}
 [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct FindData {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint SizeHigh,SizeLow,Reserved0,Reserved1;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)]public string Name;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=14)]public string Alternate;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern IntPtr FindFirstFile(string p,out FindData d);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool FindNextFile(IntPtr h,out FindData d);
 [DllImport("kernel32.dll",SetLastError=true)]static extern bool FindClose(IntPtr h);
 static string LongPath(string p){return p.StartsWith(@"\\?\",StringComparison.Ordinal)?p:@"\\?\"+p;}
 public static Entry[] Entries(string p){FindData d;var h=FindFirstFile(LongPath(p)+@"\*",out d);if(h==new IntPtr(-1)){int code=Marshal.GetLastWin32Error();if(code==2)return new Entry[0];throw new IOException("Native directory inventory unavailable "+code);}var rows=new System.Collections.Generic.List<Entry>();try{for(;;){if(d.Name!="."&&d.Name!=".."){if(rows.Count>=20000||(d.Attributes&0x400)!=0)throw new IOException("Bounded original directory required");rows.Add(new Entry{FullName=p+@"\"+d.Name,Name=d.Name,Attributes=d.Attributes});}if(!FindNextFile(h,out d)){if(Marshal.GetLastWin32Error()!=18)throw new IOException("Native directory enumeration incomplete");break;}}return rows.ToArray();}finally{FindClose(h);}}
 SafeFileHandle handle;FileStream stream;Info before;bool isDirectory;
 AglitSoftwareFile(string p,bool directory,bool delete){isDirectory=directory;handle=CreateFile(LongPath(p),(delete?0x10000u:0u)|0x80u|(directory?0u:0x80000000u),directory?3u:0u,IntPtr.Zero,3,0x00200000u|(directory?0x02000000u:0u),IntPtr.Zero);if(handle.IsInvalid||!GetFileInformationByHandle(handle,out before)||(before.Attributes&0x400)!=0||(!directory&&before.Links!=1)||(((before.Attributes&0x10)!=0)!=directory))throw new IOException("Original native program object required");}
 public static AglitSoftwareFile Directory(string p,bool delete){return new AglitSoftwareFile(p,true,delete);}
 public static AglitSoftwareFile File(string p,long bytes,string sha){var f=new AglitSoftwareFile(p,false,true);try{if((((long)f.before.SizeHigh<<32)|f.before.SizeLow)!=bytes)throw new IOException("Program size changed");f.stream=new FileStream(f.handle,FileAccess.Read);using(var h=SHA256.Create()){if(BitConverter.ToString(h.ComputeHash(f.stream)).Replace("-","").ToLowerInvariant()!=sha)throw new IOException("Program digest changed");}return f;}catch{f.Dispose();throw;}}
 public void Delete(){Info after;if(!GetFileInformationByHandle(handle,out after)||after.IndexHigh!=before.IndexHigh||after.IndexLow!=before.IndexLow||after.Volume!=before.Volume||after.Links!=before.Links||(after.Attributes&0x400)!=0||(!isDirectory&&(after.SizeHigh!=before.SizeHigh||after.SizeLow!=before.SizeLow)))throw new IOException("Program object changed");int value=1;if(!SetFileInformationByHandle(handle,4,ref value,4))throw new IOException("Native program retirement unavailable");}
 public void Dispose(){if(stream!=null)stream.Dispose();if(handle!=null)handle.Dispose();}
}
'@
  $held=[Collections.Generic.List[object]]::new();$deletions=[Collections.Generic.List[object]]::new();$files=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase);$directories=[Collections.Generic.List[object]]::new();$executables=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  try{
   $currentRoot=[AglitSoftwareFile]::Directory($application,$false);$held.Add($currentRoot)
   $pending=[Collections.Generic.Stack[string]]::new();$pending.Push($root)
   while($pending.Count){$directory=$pending.Pop();if($directories.Count -gt 10000){throw 'Bounded program directories required'};$dirHandle=[AglitSoftwareFile]::Directory($directory,$true);$held.Add($dirHandle);$directories.Add(@{path=$directory;handle=$dirHandle});foreach($entry in @([AglitSoftwareFile]::Entries($directory))){if($entry.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Program links preserved'};if($entry.IsDirectory){$pending.Push($entry.FullName)}else{$relative=$entry.FullName.Substring($root.Length+1).Replace('\','/');if($files.ContainsKey($relative) -or $files.Count -ge 20000){throw 'Bounded unique program files required'};$files.Add($relative,$entry)}}}
   if($files.Count -ne @($p.files).Count){throw 'Unrecorded program contents preserved'}
   $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase);$total=0L
   foreach($row in @($p.files)){if((@($row.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,path,sha256' -or $row.path -isnot [string] -or ($row.path.Contains([char]92) -or $row.path -match '[:\x00-\x1f\x7f<>"|?*]') -or !$seen.Add($row.path) -or $row.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $row.bytes -lt 0 -or $row.bytes -gt 8GB -or !$files.ContainsKey($row.path)){throw 'Exact pinned program files required'};foreach($part in $row.path.Split('/')){if(!$part -or $part -in @('.','..') -or $part -match '[. ]$'){throw 'Canonical program files required'}};$total+=[long]$row.bytes;if($total -gt 16GB){throw 'Bounded program bytes required'};$entry=$files[$row.path];$fileHandle=[AglitSoftwareFile]::File($entry.FullName,[long]$row.bytes,[string]$row.sha256);$held.Add($fileHandle);$deletions.Add(@{path=$entry.FullName;handle=$fileHandle});if($entry.Extension -ieq '.exe'){[void]$executables.Add($entry.Name)}}
   function Assert-Unreferenced {
    foreach($process in @(Get-CimInstance Win32_Process -ErrorAction Stop)){if(($process.ExecutablePath -and $process.ExecutablePath.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)) -or ($process.CommandLine -and $process.CommandLine.IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0) -or (!$process.ExecutablePath -and !$process.CommandLine -and $executables.Contains($process.Name))){throw 'Referenced or unknown program process preserved'}}
    foreach($service in @(Get-CimInstance Win32_Service -ErrorAction Stop)){if($service.PathName -and $service.PathName.IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0){throw 'Service program preserved'}}
    foreach($task in @(Get-ScheduledTask -ErrorAction Stop)){foreach($action in @($task.Actions)){if(([string]$action.Execute).IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0 -or ([string]$action.Arguments).IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0){throw 'Scheduled program preserved'}}}
   }
   Assert-Unreferenced
   if((Get-FileHash -LiteralPath $buildFile -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.currentBuildInfo.sha256){throw 'Current program metadata changed'}
   $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($parent));$before=$drive.AvailableFreeSpace
   if(!$r.apply){@{kind='aglit-development-preserved-software-v1';state='eligible';sourceCommit=$p.sourceCommit;nextSource=$p.nextSource;files=$files.Count;bytes=$total;freeBefore=$before;freeAfter=$before}|ConvertTo-Json -Compress;exit}
   $ledger=Join-Path $profile ('development-software-retirement-'+[guid]::NewGuid().ToString()+'.json');$result=@{kind='aglit-development-preserved-software-v1';state='intent';sourceCommit=$p.sourceCommit;nextSource=$p.nextSource;manifestSha256=$p.manifestSha256;files=$files.Count;bytes=$total;freeBefore=$before}
   [IO.File]::WriteAllText($ledger,($result|ConvertTo-Json -Compress))
   Assert-Unreferenced
   foreach($entry in $deletions){$entry.handle.Delete();$entry.handle.Dispose();if(Test-Path -LiteralPath $entry.path){throw 'Program file removal unconfirmed'}}
   foreach($entry in @($directories|Sort-Object {$_.path.Length} -Descending)){$entry.handle.Delete();$entry.handle.Dispose();if(Test-Path -LiteralPath $entry.path){throw 'Program directory removal unconfirmed'}}
   $result.state='removed';$result.freeAfter=$drive.AvailableFreeSpace;[IO.File]::WriteAllText($ledger,($result|ConvertTo-Json -Compress));$result|ConvertTo-Json -Compress
  }finally{foreach($entry in $held){$entry.Dispose()}}
 }finally{$recordStream.Dispose()}
}finally{$copyStream.Dispose()}
`;
