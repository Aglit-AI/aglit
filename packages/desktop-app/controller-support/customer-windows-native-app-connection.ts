/** Guest-local health observation only. A metadata path cannot prove that a
 * native service belongs to the admitted vendor package or original user. */
export const customerWindowsNativeAppConnection=String.raw`
if(-not ('AglitNativeAppPipeIdentity' -as [type])){
 Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class AglitNativeAppPipeIdentity {
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true)] static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint pid);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",EntryPoint="QueryFullProcessImageNameW",CharSet=CharSet.Unicode,ExactSpelling=true)] static extern bool QueryFullProcessImageName(IntPtr process,uint flags,StringBuilder image,ref uint length);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("advapi32.dll",ExactSpelling=true)] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("advapi32.dll",ExactSpelling=true)] static extern bool GetTokenInformation(IntPtr token,int kind,IntPtr buffer,uint size,out uint written);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true)] static extern bool ProcessIdToSessionId(uint pid,out uint session);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true)] static extern uint WTSGetActiveConsoleSessionId();
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("kernel32.dll",ExactSpelling=true)] static extern bool CloseHandle(IntPtr handle);
 public static bool Matches(NamedPipeClientStream pipe,string packageRoot,string sid) {
  uint pid,session;if(!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid)||pid==0||!ProcessIdToSessionId(pid,out session)||session==0||session!=WTSGetActiveConsoleSessionId())return false;
  IntPtr process=OpenProcess(0x1000,false,pid);if(process==IntPtr.Zero)return false;
  try {
   StringBuilder image=new StringBuilder(32768);uint length=32768;
   if(!QueryFullProcessImageName(process,0,image,ref length)||length==0||length>=32768)return false;
   string root=Path.GetFullPath(packageRoot).TrimEnd(Path.DirectorySeparatorChar)+Path.DirectorySeparatorChar;
   if(!Path.GetFullPath(image.ToString()).StartsWith(root,StringComparison.OrdinalIgnoreCase))return false;
   IntPtr token;if(!OpenProcessToken(process,8,out token))return false;
   try{
    uint size;GetTokenInformation(token,1,IntPtr.Zero,0,out size);if(size< IntPtr.Size||size>4096)return false;
    IntPtr user=Marshal.AllocHGlobal((int)size);
    try{uint written;if(!GetTokenInformation(token,1,user,size,out written)||written>size||new SecurityIdentifier(Marshal.ReadIntPtr(user)).Value!=sid)return false;}
    finally{Marshal.FreeHGlobal(user);}
   }
   finally{CloseHandle(token);}
   uint current;return pipe.IsConnected&&GetNamedPipeServerProcessId(pipe.SafePipeHandle,out current)&&current==pid;
  }finally{CloseHandle(process);}
 }
}
'@
}
function Test-AglitNativeComputerConnection($configuration,$packageRoot,$originalSid){
 if(!(Test-Path -LiteralPath $configuration -PathType Leaf)){return $false}
 $item=Get-Item -LiteralPath $configuration -Force
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1 -or $item.Length -gt 65536){throw 'Bounded native app configuration required'}
 $config=Get-Content -LiteralPath $configuration -Raw|ConvertFrom-Json
 $endpoint=[string]$config.mcpServers.cua_repl.env.SKY_CUA_NATIVE_PIPE_DIRECTORY
 $prefix='\\.\pipe\'
 if(!$endpoint.StartsWith($prefix,[StringComparison]::Ordinal)){return $false}
 $name=$endpoint.Substring($prefix.Length)
 if($name -cnotmatch '^codex-computer-use-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$'){return $false}
 $pipe=New-Object IO.Pipes.NamedPipeClientStream('.', $name, [IO.Pipes.PipeDirection]::InOut)
 try{$pipe.Connect(250);return [AglitNativeAppPipeIdentity]::Matches($pipe,$packageRoot,$originalSid)}
 catch [TimeoutException]{return $false}catch [IO.IOException]{return $false}
 finally{$pipe.Dispose()}
}
`;
