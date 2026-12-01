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
 [DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFileNative(string name,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
 static SafeFileHandle CreateFile(string file,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template){return CreateFileNative(NativePath(file),access,share,security,creation,flags,template);}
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
  if(Path.GetFullPath(root)!=root||Path.GetFullPath(file)!=file||!file.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)||bytes<0||bytes>8589934592L||sha256==null||!System.Text.RegularExpressions.Regex.IsMatch(sha256,"^[a-f0-9]{64}$"))throw new InvalidOperationException("Pinned original baseline path required");
  var parents=new System.Collections.Generic.List<SafeFileHandle>();
  try{string at=root;var parent=Held(at,0xA0080,true);parents.Add(parent);CheckedOwner(parent,sid,true);
   string relative=Path.GetDirectoryName(file).Substring(root.Length);foreach(string part in relative.Split(new char[]{'\\'},StringSplitOptions.RemoveEmptyEntries)){at=Path.Combine(at,part);parent=Held(at,0xA0080,true);parents.Add(parent);CheckedOwner(parent,sid,false);}
   using(SafeFileHandle handle=Held(file,0x800A0080,false)){
    CheckedOwner(handle,sid,false);Info before;if(!GetFileInformationByHandle(handle,out before)||(((long)before.HighSize<<32)|before.LowSize)!=bytes)throw new InvalidOperationException("Pinned original baseline size required actual "+(((long)before.HighSize<<32)|before.LowSize)+" expected "+bytes);
    using(var stream=new FileStream(handle,FileAccess.Read)){using(var hash=System.Security.Cryptography.SHA256.Create()){if(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant()!=sha256)throw new InvalidOperationException("Pinned original baseline checksum required");}
     foreach(var directory in parents)SetGuestOwner(directory,sid);SetGuestOwner(handle,sid);
     Info after;if(!GetFileInformationByHandle(handle,out after)||before.Volume!=after.Volume||before.HighIndex!=after.HighIndex||before.LowIndex!=after.LowIndex||before.HighSize!=after.HighSize||before.LowSize!=after.LowSize||before.Written.dwHighDateTime!=after.Written.dwHighDateTime||before.Written.dwLowDateTime!=after.Written.dwLowDateTime)throw new InvalidOperationException("Pinned original baseline changed");
    }
   }
  }finally{foreach(var handle in parents)handle.Dispose();}
 }


 [StructLayout(LayoutKind.Sequential)] struct PrivateAttributes {public int Length;public IntPtr Descriptor;[MarshalAs(UnmanagedType.Bool)]public bool Inherit;}
 [DllImport("kernel32.dll",EntryPoint="CreateDirectoryW",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool MakeDirectory(string name,ref PrivateAttributes attributes);
 [DllImport("kernel32.dll",EntryPoint="CreateFileW",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle MakeFile(string name,uint access,uint share,ref PrivateAttributes attributes,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",EntryPoint="GetFileAttributesW",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint Attributes(string name);
 [DllImport("kernel32.dll",EntryPoint="MoveFileW",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool MoveDirectory(string source,string target);
 static string NativePath(string file){if(file==null||file.Length<3||!((file[0]>='A'&&file[0]<='Z')||(file[0]>='a'&&file[0]<='z'))||file[1]!=':'||file[2]!='\\'||file.Length>32760||file.IndexOf('/')>=0||file.StartsWith(@"\\?\",StringComparison.Ordinal))throw new InvalidOperationException("Canonical guest path required");foreach(string part in file.Substring(3).Split(new char[]{'\\'})){if(part.Length==0||part=="."||part==".."||part.EndsWith(".")||part.EndsWith(" ")||part.IndexOfAny(new char[]{':','<','>','"','|','?','*'})>=0)throw new InvalidOperationException("Canonical guest path required");}return @"\\?\"+file;}
 static byte[] PrivateSecurity(string sid,bool directory){FileSystemSecurity security=directory?(FileSystemSecurity)new DirectorySecurity():new FileSecurity();var user=new System.Security.Principal.SecurityIdentifier(sid);security.SetOwner(user);security.SetAccessRuleProtection(true,false);foreach(string who in new string[]{sid,"S-1-5-18"})security.AddAccessRule(new FileSystemAccessRule(new System.Security.Principal.SecurityIdentifier(who),FileSystemRights.FullControl,directory?InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit:InheritanceFlags.None,PropagationFlags.None,AccessControlType.Allow));return security.GetSecurityDescriptorBinaryForm();}
 public static void CreatePrivateDirectory(string file,string sid){
  string native=NativePath(file);uint attributes=Attributes(native);
  if(attributes==0xffffffff){int error=Marshal.GetLastWin32Error();if(error!=2&&error!=3)throw new InvalidOperationException("Private source directory unavailable");using(var parent=Held(file.Substring(0,file.LastIndexOf('\\')),0x20080,true)){CheckedOwner(parent,sid,true);byte[] bytes=PrivateSecurity(sid,true);GCHandle pin=GCHandle.Alloc(bytes,GCHandleType.Pinned);try{var security=new PrivateAttributes{Length=Marshal.SizeOf(typeof(PrivateAttributes)),Descriptor=pin.AddrOfPinnedObject(),Inherit=false};if(!MakeDirectory(native,ref security))throw new InvalidOperationException("Private source directory creation failed");}finally{pin.Free();}}}
  using(var handle=Held(file,0x20080,true)){CheckedOwner(handle,sid,true);}
 }
 public static void WritePrivate(string file,string sid,byte[] bytes){
  if(bytes==null||bytes.Length>134217728)throw new InvalidOperationException("Bounded private source bytes required");using(var parent=Held(file.Substring(0,file.LastIndexOf('\\')),0x20080,true)){CheckedOwner(parent,sid,true);byte[] descriptor=PrivateSecurity(sid,false);GCHandle pin=GCHandle.Alloc(descriptor,GCHandleType.Pinned);
  try{var security=new PrivateAttributes{Length=Marshal.SizeOf(typeof(PrivateAttributes)),Descriptor=pin.AddrOfPinnedObject(),Inherit=false};using(var handle=MakeFile(NativePath(file),0xC0020080,0,ref security,1,0x80200000,IntPtr.Zero)){if(handle.IsInvalid)throw new InvalidOperationException("New private source file required");if(CheckedOwner(handle,sid,true)!=sid)throw new InvalidOperationException("Private source owner required");using(var stream=new FileStream(handle,FileAccess.ReadWrite)){stream.Write(bytes,0,bytes.Length);stream.Flush(true);}}}finally{pin.Free();}
  Verify(file,sid,false);}
 }
 public static byte[] ReadPrivate(string file,string sid,long maximum){
  if(maximum<1||maximum>134217728)throw new InvalidOperationException("Bounded private source bytes required");using(var handle=Held(file,0x80020080,false)){if(CheckedOwner(handle,sid,false)!=sid)throw new InvalidOperationException("Private native guest file required");using(var stream=new FileStream(handle,FileAccess.Read)){if(stream.Length<0||stream.Length>maximum)throw new InvalidOperationException("Bounded source bytes required");byte[] bytes=new byte[(int)stream.Length];int at=0;while(at<bytes.Length){int count=stream.Read(bytes,at,bytes.Length-at);if(count<=0)throw new InvalidOperationException("Complete source bytes required");at+=count;}if(stream.ReadByte()!=-1)throw new InvalidOperationException("Source bytes changed");return bytes;}}
 }
 public static bool Exists(string file){uint attributes=Attributes(NativePath(file));if(attributes!=0xffffffff)return true;int error=Marshal.GetLastWin32Error();if(error==2||error==3)return false;throw new InvalidOperationException("Original source path unavailable");}
 public static void MovePrivateDirectory(string source,string target,string sid){
  string parent=source.Substring(0,source.LastIndexOf('\\'));if(parent!=target.Substring(0,target.LastIndexOf('\\')))throw new InvalidOperationException("Original generation parent required");
  using(var root=Held(parent,0x20080,true)){CheckedOwner(root,sid,true);using(var proof=Held(source,0x20080,true)){CheckedOwner(proof,sid,true);}if(Exists(target)||!MoveDirectory(NativePath(source),NativePath(target)))throw new InvalidOperationException("New immutable source generation required");using(var proof=Held(target,0x20080,true)){CheckedOwner(proof,sid,true);}}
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
