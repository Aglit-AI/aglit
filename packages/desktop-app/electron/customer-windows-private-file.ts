/** Guest-only handle proof. This compiles a fixed public interop type, reads no credentials. */
export const customerWindowsPrivateFilePrelude=String.raw`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using Microsoft.Win32.SafeHandles;
public static class AglitPrivateGuestFile {
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint Attributes;public System.Runtime.InteropServices.ComTypes.FILETIME Created;public System.Runtime.InteropServices.ComTypes.FILETIME Accessed;public System.Runtime.InteropServices.ComTypes.FILETIME Written;public uint Volume;public uint HighSize;public uint LowSize;public uint Links;public uint HighIndex;public uint LowIndex;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string name,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
 [DllImport("advapi32.dll")] static extern uint GetSecurityInfo(SafeFileHandle handle,uint type,uint flags,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DllImport("advapi32.dll")] static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
 public static void Verify(string file,string sid,bool allowInherited) {
  using(SafeFileHandle handle=CreateFile(file,0x20080,7,IntPtr.Zero,3,0x200000,IntPtr.Zero)) {
   Info info;if(handle.IsInvalid||!GetFileInformationByHandle(handle,out info)||info.Links!=1||(info.Attributes&0x410)!=0)throw new InvalidOperationException("Single canonical guest file required");
   IntPtr owner,group,dacl,sacl,descriptor;uint status=GetSecurityInfo(handle,1,5,out owner,out group,out dacl,out sacl,out descriptor);if(status!=0||descriptor==IntPtr.Zero)throw new InvalidOperationException("Native guest file ACL unavailable");
   try{uint size=GetSecurityDescriptorLength(descriptor);if(size<20||size>65536)throw new InvalidOperationException("Bounded guest file ACL required");byte[] bytes=new byte[size];Marshal.Copy(descriptor,bytes,0,(int)size);RawSecurityDescriptor security=new RawSecurityDescriptor(bytes,0);
    if(security.Owner==null||security.Owner.Value!=sid||security.DiscretionaryAcl==null||(!allowInherited&&(security.ControlFlags&ControlFlags.DiscretionaryAclProtected)==0))throw new InvalidOperationException("Private native guest file required");
    bool user=false,system=false;foreach(GenericAce entry in security.DiscretionaryAcl){CommonAce ace=entry as CommonAce;if(ace==null||ace.AceQualifier!=AceQualifier.AccessAllowed||(ace.AceFlags&AceFlags.InheritOnly)!=0||(ace.SecurityIdentifier.Value!=sid&&ace.SecurityIdentifier.Value!="S-1-5-18")||ace.AccessMask!=(int)FileSystemRights.FullControl)throw new InvalidOperationException("Private guest file access required");if(ace.SecurityIdentifier.Value==sid)user=true;else system=true;}
    if(!user||!system)throw new InvalidOperationException("Native guest and system custody required");
   }finally{LocalFree(descriptor);}
  }
 }
}
'@
`;
