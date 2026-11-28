/** Windows inbox virtual-disk API: no Hyper-V installation or disk attachment.
 * The caller supplies only the disk admitted by original native custody. */
export const customerWindowsVhdxGrowth = String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'disk,expected,targetBytes'){throw 'Closed VHDX operation required'}
if($r.targetBytes -isnot [long] -and $r.targetBytes -isnot [int]){throw 'Integer disk capacity required'}
if($r.targetBytes -ne 0 -and ($r.targetBytes -lt 64000000000 -or $r.targetBytes -gt 1024000000000 -or $r.targetBytes%1000000000)){throw 'Bounded disk capacity required'}
if($r.targetBytes -ne 0 -and ((@($r.expected.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,identifier' -or $r.expected.identifier -cnotmatch '^[a-f0-9-]{36}$' -or $r.expected.bytes -le 0)){throw 'Original disk expectation required'}
for($p=$r.disk;$p;$p=Split-Path -Parent $p){if((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical original disk required'}}
$item=Get-Item -LiteralPath $r.disk -Force
if($item.PSIsContainer -or $item.LinkType -eq 'HardLink' -or $item.Name -cne 'system.vhdx'){throw 'Single original VHDX required'}
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class AglitOriginalVhdx {
 [StructLayout(LayoutKind.Sequential)] public struct Storage { public uint Device; public Guid Vendor; }
 [StructLayout(LayoutKind.Sequential)] public struct Open { public uint Version; public uint Depth; }
 [StructLayout(LayoutKind.Explicit, Size=16)] public struct Expand { [FieldOffset(0)] public uint Version; [FieldOffset(8)] public ulong Size; }
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("virtdisk.dll",CharSet=CharSet.Unicode)] static extern uint OpenVirtualDisk(ref Storage type,string path,uint access,uint flags,ref Open parameters,out SafeFileHandle handle);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("virtdisk.dll")] static extern uint GetVirtualDiskInformation(SafeFileHandle handle,ref uint size,IntPtr info,out uint used);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
 [DllImport("virtdisk.dll")] static extern uint ExpandVirtualDisk(SafeFileHandle handle,uint flags,ref Expand parameters,IntPtr overlapped);
 static void Check(uint code) { if(code!=0) throw new Win32Exception((int)code); }
 static byte[] Info(SafeFileHandle handle,int version) {
  uint size=128,used; IntPtr p=Marshal.AllocHGlobal((int)size);
  try { for(int i=0;i<size;i++) Marshal.WriteByte(p,i,0); Marshal.WriteInt32(p,version); Check(GetVirtualDiskInformation(handle,ref size,p,out used)); byte[] bytes=new byte[size]; Marshal.Copy(p,bytes,0,(int)size); return bytes; }
  finally { Marshal.FreeHGlobal(p); }
 }
 public static string Inspect(string path,ulong target,ulong expectedBytes,string expectedIdentifier) {
  var storage=new Storage { Device=3,Vendor=new Guid("ec984aec-a0f9-47e9-901f-71415a66345b") }; var open=new Open { Version=1,Depth=target==0?0u:1u }; SafeFileHandle handle;
  Check(OpenVirtualDisk(ref storage,path,0x80000u|(target==0?0u:0x200000u),0,ref open,out handle));
  using(handle) {
   ulong before=BitConverter.ToUInt64(Info(handle,1),8); byte[] id=Info(handle,2); byte[] guid=new byte[16]; Array.Copy(id,8,guid,0,16); string identifier=new Guid(guid).ToString();
   // Provider subtype 3 is dynamic; differencing and fixed disks stay unavailable.
   if(BitConverter.ToUInt32(Info(handle,7),8)!=3) throw new InvalidOperationException("Original dynamic disk required");
   if(target!=0) {
    if(before!=expectedBytes || identifier!=expectedIdentifier) throw new InvalidOperationException("Original disk changed before expansion");
    if(target<=before) throw new InvalidOperationException("Grow only");
    var expand=new Expand { Version=1,Size=target }; Check(ExpandVirtualDisk(handle,0,ref expand,IntPtr.Zero));
   }
   ulong after=BitConverter.ToUInt64(Info(handle,1),8); byte[] afterId=Info(handle,2);
   for(int i=8;i<24;i++) if(id[i]!=afterId[i]) throw new InvalidOperationException("Disk identity changed");
   if(target!=0 && after!=target) throw new InvalidOperationException("Disk expansion unconfirmed");
   return "{\"bytes\":"+after+",\"identifier\":\""+identifier+"\"}";
  }
 }
}
'@
if($r.targetBytes -ne 0 -and ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($r.disk))).AvailableFreeSpace -lt 8000000000){throw 'Free host storage required'}
[Console]::Write([AglitOriginalVhdx]::Inspect($r.disk,[uint64]$r.targetBytes,[uint64]$r.expected.bytes,[string]$r.expected.identifier))
`;
