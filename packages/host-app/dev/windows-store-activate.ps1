$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'arguments,aumid'){throw 'Closed native activation required'}
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
[ComImport,Guid("2e941141-7f97-4756-ba1d-9decde894a3d"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IActivation {
 [PreserveSig]int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)]string id,[MarshalAs(UnmanagedType.LPWStr)]string args,uint options,out uint pid);
}
[ComImport,Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")]class ActivationManager{}
public static class AglitSourceActivation {
 public static uint Start(string id,string args){var manager=(IActivation)new ActivationManager();try{uint pid;Marshal.ThrowExceptionForHR(manager.ActivateApplication(id,args,2,out pid));return pid;}finally{Marshal.ReleaseComObject(manager);}}
}
'@
$process=[AglitSourceActivation]::Start($r.aumid,$r.arguments)
@{pid=$process}|ConvertTo-Json -Compress
