param(
 [Parameter(Mandatory=$true)][string]$Root,
 [Parameter(Mandatory=$true)][string[]]$Sources,
 [switch]$Apply
)
$ErrorActionPreference='Stop'
if($Sources.Count -gt 4 -or !$Sources.Count){throw 'Bounded original sources required'}
$Root=[IO.Path]::GetFullPath($Root)
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
function PrivatePath($file){
 $item=Get-Item -LiteralPath $file -Force
 if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Original archive path required'}
 $acl=Get-Acl -LiteralPath $file
 if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original archive owner required'}
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
  if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private original archive required'}
 }
}
if((Split-Path $Root -Leaf) -cne 'development-application-v1'){throw 'Original development artifact root required'}
PrivatePath $Root
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;
public static class AglitDevelopmentArchiveRetirement {
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created,Accessed,Written;public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle file,out Info info);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle file,int kind,ref int data,uint size);
 public static void Run(string path,long bytes,string sha,bool apply){
  using(var handle=CreateFile(path,0x80010000,0,IntPtr.Zero,3,0x00200000,IntPtr.Zero)){
   Info before;if(handle.IsInvalid||!GetFileInformationByHandle(handle,out before)||before.Links!=1||(before.Attributes&0x410)!=0||(((long)before.SizeHigh<<32)|before.SizeLow)!=bytes)throw new IOException("Original exclusive archive required");
   using(var stream=new FileStream(handle,FileAccess.Read)){
    using(var hash=SHA256.Create()){var actual=BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant();if(actual!=sha)throw new IOException("Original archive digest required");}
    Info after;if(!GetFileInformationByHandle(handle,out after)||after.IndexHigh!=before.IndexHigh||after.IndexLow!=before.IndexLow||after.SizeHigh!=before.SizeHigh||after.SizeLow!=before.SizeLow||after.Links!=1)throw new IOException("Archive changed");
    if(apply){int remove=1;if(!SetFileInformationByHandle(handle,4,ref remove,4))throw new IOException("Original archive retirement unavailable");}
   }
  }
 }
}
'@
$pointer=Join-Path $Root 'current.json';PrivatePath $pointer
# Deny writes and replacement of the selection for the whole retirement.
$selection=[IO.File]::Open($pointer,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
 $reader=[IO.StreamReader]::new($selection);$current=$reader.ReadToEnd()|ConvertFrom-Json
 if($current.kind -cne 'aglit-local-development-build-v1' -or $current.sourceCommit -cnotmatch '^[a-f0-9]{40}$'){throw 'Original selected build required'}
 foreach($source in $Sources){
  if($source -cnotmatch '^[a-f0-9]{40}$' -or $source -ceq $current.sourceCommit){throw 'Selected archive is protected'}
  $build=Join-Path (Join-Path $Root 'builds') $source;PrivatePath $build
  $descriptor=Join-Path $build 'baseline.json';PrivatePath $descriptor
  if((Get-Item -LiteralPath $descriptor).Length -gt 3MB){throw 'Bounded original descriptor required'}
  $baseline=Get-Content -LiteralPath $descriptor -Raw|ConvertFrom-Json
  if($baseline.kind -cne 'aglit-development-windows-guest-v1' -or $baseline.sourceCommit -cne $source -or $baseline.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $baseline.bytes -lt 65536 -or $baseline.bytes -gt 8GB){throw 'Original archive pins required'}
  $archive=Join-Path $build 'application.zip';PrivatePath $archive
  # Retain baseline.json: prior-source update admission uses its exact file pins,
  # while only the selected archive is an installation input.
  $intent=Join-Path $Root ('archive-retirement-'+[guid]::NewGuid().ToString()+'.json')
  $record=@{kind='aglit-development-archive-retirement-v1';source=$source;selected=$current.sourceCommit;bytes=$baseline.bytes;apply=[bool]$Apply;state='intent';freeBefore=(Get-PSDrive -Name $Root.Substring(0,1)).Free}
  if($Apply){[IO.File]::WriteAllText($intent,($record|ConvertTo-Json -Compress))}
  [AglitDevelopmentArchiveRetirement]::Run($archive,[long]$baseline.bytes,[string]$baseline.sha256,[bool]$Apply)
  $record.state=if($Apply){if(Test-Path -LiteralPath $archive){throw 'Archive retirement remains unconfirmed'};'removed'}else{'would-remove'}
  $record.freeAfter=(Get-PSDrive -Name $Root.Substring(0,1)).Free
  if($Apply){[IO.File]::WriteAllText($intent,($record|ConvertTo-Json -Compress))}
  $record|ConvertTo-Json -Compress
 }
}finally{$selection.Dispose()}
