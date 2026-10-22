using System;using System.IO;using System.Security.AccessControl;using System.Security.Principal;
internal static class ProfileAcl {
 [STAThread] static int Main(string[] args){try{
  if(args.Length!=1||!Path.IsPathRooted(args[0]))return 1;
  var item=new DirectoryInfo(args[0]);if(!item.Exists||(item.Attributes&FileAttributes.ReparsePoint)!=0)return 1;
  using(var identity=WindowsIdentity.GetCurrent()){
   var sid=identity.User.Value;var acl=Directory.GetAccessControl(args[0]);
   if(!acl.AreAccessRulesProtected||((SecurityIdentifier)acl.GetOwner(typeof(SecurityIdentifier))).Value!=sid)return 1;
   foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))){
    var who=rule.IdentityReference.Value;if(rule.AccessControlType!=AccessControlType.Allow||(who!=sid&&who!="S-1-5-18"))return 1;
   }
   Console.Write("private");return 0;
  }
 }catch{return 1;}}
}
