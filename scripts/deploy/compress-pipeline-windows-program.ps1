param([Parameter(Mandatory=$true)][string]$Program,[Parameter(Mandatory=$true)][string]$Inspector,[Parameter(Mandatory=$true)][string]$Evidence,[switch]$DryRun)
$ErrorActionPreference='Stop'
# Maintenance reads the original physical kernel identity; it does not claim
# the separate nonadmin Scheduled Task execution/admission role.
if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne 'S-1-5-21-1778931381-4266543411-850914771-1001' -or
    (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne '89a8789a-a446-7914-ad3d-d843ae4e4089') {throw 'Original physical Pipeline maintenance owner required.'}
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class PipelineProgramCompressionV1 {
 [StructLayout(LayoutKind.Sequential)] public struct Info {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle h,System.Text.StringBuilder p,uint length,uint flags);
 public static void AssertPath(FileStream s,string expected){var b=new System.Text.StringBuilder(32768);uint n=GetFinalPathNameByHandle(s.SafeFileHandle,b,32768,0);if(n==0||n>=32768||!b.ToString().StartsWith(@"\\?\")||!String.Equals(b.ToString().Substring(4),Path.GetFullPath(expected),StringComparison.OrdinalIgnoreCase))throw new IOException("Original native program path changed");}
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool DeviceIoControl(SafeFileHandle h,uint code,ref ushort input,uint length,IntPtr output,uint outputLength,out uint returned,IntPtr overlapped);
 public static Info Identity(FileStream s){Info i;if(!GetFileInformationByHandle(s.SafeFileHandle,out i)||i.Links!=1||(i.Attributes&0x4410)!=0||i.SizeHigh!=0||i.SizeLow<33554432||i.SizeLow>1073741824)throw new IOException("Ordinary single-link native program required");return i;}
 public static string Hash(FileStream s){s.Position=0;using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(s)).Replace("-","").ToLowerInvariant();}
 public static void Compress(FileStream s){ushort format=1;uint returned;if(!DeviceIoControl(s.SafeFileHandle,0x9c040,ref format,2,IntPtr.Zero,0,out returned,IntPtr.Zero))throw new IOException("Classic NTFS compression failed");s.Flush(true);}
 public static bool Same(Info a,Info b,bool compressed){return a.Volume==b.Volume&&a.IndexHigh==b.IndexHigh&&a.IndexLow==b.IndexLow&&a.SizeHigh==b.SizeHigh&&a.SizeLow==b.SizeLow&&a.Creation.dwHighDateTime==b.Creation.dwHighDateTime&&a.Creation.dwLowDateTime==b.Creation.dwLowDateTime&&a.Write.dwHighDateTime==b.Write.dwHighDateTime&&a.Write.dwLowDateTime==b.Write.dwLowDateTime&&b.Links==1&&b.Attributes==(compressed?(a.Attributes|0x800):a.Attributes);}
}
'@
if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($Program)).DriveFormat -cne 'NTFS') {throw 'NTFS required.'}
# Pin the selected file before native use inspection, then require the same
# object/content on the exclusive handle used for the storage change.
$beforeProbe=[IO.File]::Open($Program,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{[PipelineProgramCompressionV1]::AssertPath($beforeProbe,$Program);$original=[PipelineProgramCompressionV1]::Identity($beforeProbe);$originalHash=[PipelineProgramCompressionV1]::Hash($beforeProbe)}finally{$beforeProbe.Dispose()}
$inspection=& $Inspector -Candidate $Program -ProgramArchiveOnly | ConvertFrom-Json
if ($inspection.complete -ne $true -or $inspection.scope -cne 'program-archive') {throw 'Original native program reference inspection failed.'}
$stream=[IO.File]::Open($Program,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
 [PipelineProgramCompressionV1]::AssertPath($stream,$Program)
 $identity=[PipelineProgramCompressionV1]::Identity($stream)
 $hash=[PipelineProgramCompressionV1]::Hash($stream)
 if(-not [PipelineProgramCompressionV1]::Same($original,$identity,$false) -or $hash -cne $originalHash){throw 'Original program changed during native inspection.'}
 if ($identity.Attributes -band 0x800) {throw 'Program already compressed; preserve prior evidence.'}
 $before=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($Program)).AvailableFreeSpace
 $intent=[ordered]@{kind='pipeline-program-compression-intent-v1';program=$Program;sha256=$hash;identity=$identity;beforeFreeBytes=$before;at=[DateTime]::UtcNow.ToString('o')}
 if($DryRun){$intent|ConvertTo-Json -Depth 5 -Compress;return}
 $bytes=[Text.Encoding]::UTF8.GetBytes(($intent|ConvertTo-Json -Depth 5 -Compress))
 $out=[IO.File]::Open($Evidence,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$out.Write($bytes,0,$bytes.Length);$out.Flush($true)}finally{$out.Dispose()}
 [PipelineProgramCompressionV1]::Compress($stream)
 $after=[PipelineProgramCompressionV1]::Identity($stream)
 if(-not [PipelineProgramCompressionV1]::Same($identity,$after,$true) -or [PipelineProgramCompressionV1]::Hash($stream) -cne $hash){throw 'Original native program identity/content changed; preserve intent.'}
 $receipt=[ordered]@{kind='pipeline-program-compression-completed-v1';program=$Program;sha256=$hash;identity=$after;beforeFreeBytes=$before;afterFreeBytes=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($Program)).AvailableFreeSpace;at=[DateTime]::UtcNow.ToString('o')}
 $bytes=[Text.Encoding]::UTF8.GetBytes(($receipt|ConvertTo-Json -Depth 5 -Compress));$out=[IO.File]::Open(($Evidence+'.receipt.json'),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$out.Write($bytes,0,$bytes.Length);$out.Flush($true)}finally{$out.Dispose()}
 $receipt|ConvertTo-Json -Depth 5 -Compress
}finally{$stream.Dispose()}
