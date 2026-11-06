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

 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle handle,System.Text.StringBuilder name,uint length,uint flags);
 [DllImport("advapi32.dll",SetLastError=true)] static extern uint SetSecurityInfo(SafeFileHandle handle,uint type,uint flags,IntPtr owner,IntPtr group,IntPtr dacl,IntPtr sacl);
 static string CheckedOwner(SafeFileHandle handle,string sid,bool root) {
  IntPtr owner,group,dacl,sacl,descriptor;if(GetSecurityInfo(handle,1,5,out owner,out group,out dacl,out sacl,out descriptor)!=0||descriptor==IntPtr.Zero)throw new InvalidOperationException("Native guest file ACL unavailable");
  try{uint size=GetSecurityDescriptorLength(descriptor);if(size<20||size>65536)throw new InvalidOperationException("Bounded guest file ACL required");byte[] bytes=new byte[size];Marshal.Copy(descriptor,bytes,0,(int)size);RawSecurityDescriptor security=new RawSecurityDescriptor(bytes,0);
   if(security.Owner==null||security.DiscretionaryAcl==null||(root&&(security.Owner.Value!=sid||(security.ControlFlags&ControlFlags.DiscretionaryAclProtected)==0))||(!root&&security.Owner.Value!=sid&&security.Owner.Value!="S-1-5-32-544"))throw new InvalidOperationException("Private native guest file required");
   bool user=false,system=false;foreach(GenericAce entry in security.DiscretionaryAcl){CommonAce ace=entry as CommonAce;if(ace==null||ace.AceQualifier!=AceQualifier.AccessAllowed||(ace.AceFlags&AceFlags.InheritOnly)!=0||(ace.SecurityIdentifier.Value!=sid&&ace.SecurityIdentifier.Value!="S-1-5-18")||ace.AccessMask!=(int)FileSystemRights.FullControl)throw new InvalidOperationException("Private guest file access required");if(ace.SecurityIdentifier.Value==sid)user=true;else system=true;}
   if(!user||!system)throw new InvalidOperationException("Native guest and system custody required");return security.Owner.Value;
  }finally{LocalFree(descriptor);}
 }
 static SafeFileHandle Held(string file,uint access,bool directory) {
  SafeFileHandle handle=CreateFile(file,access,1,IntPtr.Zero,3,0x200000u|(directory?0x2000000u:0u),IntPtr.Zero);
  try{Info info;if(handle.IsInvalid||!GetFileInformationByHandle(handle,out info)||(info.Attributes&0x400)!=0||((info.Attributes&0x10)!=0)!=directory||(!directory&&info.Links!=1))throw new InvalidOperationException("Single canonical guest file required");
   var final=new System.Text.StringBuilder(4096);uint count=GetFinalPathNameByHandle(handle,final,4096,0);if(count==0||count>=4096||!String.Equals(final.ToString(),@"\\?\"+file,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException("Single canonical guest file required");return handle;
  }catch{handle.Dispose();throw;}
 }
 static void SetGuestOwner(SafeFileHandle handle,string sid) {
  if(CheckedOwner(handle,sid,false)=="S-1-5-32-544"){var identity=new System.Security.Principal.SecurityIdentifier(sid);byte[] binary=new byte[identity.BinaryLength];identity.GetBinaryForm(binary,0);GCHandle pin=GCHandle.Alloc(binary,GCHandleType.Pinned);try{if(SetSecurityInfo(handle,1,1,pin.AddrOfPinnedObject(),IntPtr.Zero,IntPtr.Zero,IntPtr.Zero)!=0)throw new InvalidOperationException("Original baseline owner repair failed");}finally{pin.Free();}}
  if(CheckedOwner(handle,sid,false)!=sid)throw new InvalidOperationException("Private native guest file required");
 }
 // Only exact public baseline bytes in their original private installation may
 // migrate the elevated creator's Administrators owner. No ACE is broadened.
 public static void RepairBaselineOwner(string root,string file,string sid,long bytes,string sha256) {
  if(Path.GetFullPath(root)!=root||Path.GetFullPath(file)!=file||!file.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)||bytes<0||bytes>8589934592L||sha256==null||!System.Text.RegularExpressions.Regex.IsMatch(sha256,"^[a-f0-9]{64}$"))throw new InvalidOperationException("Pinned original baseline required");
  var parents=new System.Collections.Generic.List<SafeFileHandle>();
  try{string at=root;var parent=Held(at,0xA0080,true);parents.Add(parent);CheckedOwner(parent,sid,true);
   string relative=Path.GetDirectoryName(file).Substring(root.Length);foreach(string part in relative.Split(new char[]{'\\'},StringSplitOptions.RemoveEmptyEntries)){at=Path.Combine(at,part);parent=Held(at,0xA0080,true);parents.Add(parent);CheckedOwner(parent,sid,false);}
   using(SafeFileHandle handle=Held(file,0x800A0080,false)){
    CheckedOwner(handle,sid,false);Info before;if(!GetFileInformationByHandle(handle,out before)||(((long)before.HighSize<<32)|before.LowSize)!=bytes)throw new InvalidOperationException("Pinned original baseline required");
    using(var stream=new FileStream(handle,FileAccess.Read)){using(var hash=System.Security.Cryptography.SHA256.Create()){if(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant()!=sha256)throw new InvalidOperationException("Pinned original baseline required");}
     foreach(var directory in parents)SetGuestOwner(directory,sid);SetGuestOwner(handle,sid);
     Info after;if(!GetFileInformationByHandle(handle,out after)||before.Volume!=after.Volume||before.HighIndex!=after.HighIndex||before.LowIndex!=after.LowIndex||before.HighSize!=after.HighSize||before.LowSize!=after.LowSize||before.Written.dwHighDateTime!=after.Written.dwHighDateTime||before.Written.dwLowDateTime!=after.Written.dwLowDateTime)throw new InvalidOperationException("Pinned original baseline changed");
    }
   }
  }finally{foreach(var handle in parents)handle.Dispose();}
 }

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
