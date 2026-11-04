import Foundation
import Security
import CryptoKit
umask(0o077)
func require(_ status:OSStatus,_ stage:String){if status != 0{print("\(stage): OSStatus \(status)");exit(1)}}
require(SecKeychainSetUserInteractionAllowed(false),"unattended signing policy")
let input=FileHandle.standardInput.readDataToEndOfFile()
guard input.count<1048576,let r=try? JSONSerialization.jsonObject(with:input) as? [String:Any],Set(r.keys)==Set(["keychainPath","keychainPassword","identities"]),let password=r["keychainPassword"] as? String,!password.isEmpty,let rows=r["identities"] as? [[String:String]],rows.count==2,Set(rows.compactMap{$0["role"]})==Set(["app","installer"]) else{exit(2)}
let chainPath=NSHomeDirectory()+"/Library/Keychains/aglit-mac-store-JXF6MR68Q8-native.keychain-db"
guard r["keychainPath"] as? String==chainPath else{exit(3)}
for row in rows{guard Set(row.keys)==Set(["role","pkcs12Base64","pkcs12Password","certificateSha256"]),Data(base64Encoded:row["pkcs12Base64"]!) != nil else{exit(4)}}
var before:CFArray?
require(SecKeychainCopySearchList(&before),"search list snapshot")
var chain:SecKeychain?
let credential=Data(password.utf8)
if FileManager.default.fileExists(atPath:chainPath){
 let attributes=try FileManager.default.attributesOfItem(atPath:chainPath)
 guard (attributes[.type] as? FileAttributeType) == .typeRegular,(attributes[.ownerAccountID] as? NSNumber)?.uint32Value==getuid(),((attributes[.posixPermissions] as? NSNumber)?.intValue ?? 0)&0o077==0 else{exit(5)}
 require(SecKeychainOpen(chainPath,&chain),"open dedicated Store keychain")
 require(credential.withUnsafeBytes{SecKeychainUnlock(chain!,UInt32(credential.count),$0.baseAddress,true)},"unlock dedicated Store keychain")
}else{
 require(credential.withUnsafeBytes{SecKeychainCreate(chainPath,UInt32(credential.count),$0.baseAddress,false,nil,&chain)},"create dedicated Store keychain")
}
func identities()->[String:SecIdentity]{
 var result:CFTypeRef?
 let status=SecItemCopyMatching([kSecClass:kSecClassIdentity,kSecMatchSearchList:[chain!],kSecMatchLimit:kSecMatchLimitAll,kSecReturnRef:true] as CFDictionary,&result)
 if status==errSecItemNotFound{return [:]};require(status,"read Store identities")
 var output=[String:SecIdentity]()
 for identity in result as! [SecIdentity]{var certificate:SecCertificate?;require(SecIdentityCopyCertificate(identity,&certificate),"read identity certificate");let digest=SHA256.hash(data:SecCertificateCopyData(certificate!) as Data).map{String(format:"%02x",$0)}.joined();guard output[digest]==nil else{exit(6)};output[digest]=identity}
 return output
}
let pins=Set(rows.map{$0["certificateSha256"]!})
var current=identities()
guard Set(current.keys).isSubset(of:pins) else{exit(7)}
for row in rows where current[row["certificateSha256"]!]==nil{
 let archivePath=NSHomeDirectory()+"/.aglit-ai/pipelines/signing/mac-store/"+UUID().uuidString+".p12"
 guard FileManager.default.createFile(atPath:archivePath,contents:Data(base64Encoded:row["pkcs12Base64"]!),attributes:[.posixPermissions:0o600]) else{exit(17)}
 defer{try? FileManager.default.removeItem(atPath:archivePath)}
 func quote(_ value:String)->String{"\""+value.replacingOccurrences(of:"\\",with:"\\\\").replacingOccurrences(of:"\"",with:"\\\"")+"\""}
 let trusted=row["role"]=="app" ? " -T /usr/bin/codesign" : " -T /usr/bin/productbuild -T /usr/bin/productsign"
 let command="import "+quote(archivePath)+" -k "+quote(chainPath)+" -P "+quote(row["pkcs12Password"]!)+trusted+"\n"
 let child=Process(),pipe=Pipe(),output=Pipe();child.executableURL=URL(fileURLWithPath:"/usr/bin/security");child.arguments=["-i"];child.standardInput=pipe;child.standardOutput=output;child.standardError=output
 try child.run();pipe.fileHandleForWriting.write(Data(command.utf8));try pipe.fileHandleForWriting.close();let bytes=output.fileHandleForReading.readDataToEndOfFile();child.waitUntilExit()
 guard child.terminationStatus==0,!String(decoding:bytes,as:UTF8.self).contains("SecKeychainItemImport:") else{print("native identity import failed");exit(18)}
 current=identities()
}
guard Set(current.keys)==pins else{exit(9)}
for row in rows{
 let expected=row["role"]=="app" ? Set(["/usr/bin/codesign"]) : Set(["/usr/bin/productbuild","/usr/bin/productsign"])
 var key:SecKey?,access:SecAccess?,list:CFArray?
 require(SecIdentityCopyPrivateKey(current[row["certificateSha256"]!]!,&key),"private signing key")
 require(SecKeychainItemCopyAccess(unsafeBitCast(key!,to:SecKeychainItem.self),&access),"signing key access")
 require(SecAccessCopyACLList(access!,&list),"signing key ACL list")
 var signingAllowed=false
 for acl in list as! [SecACL]{
  if !(SecACLCopyAuthorizations(acl) as! [String]).contains("ACLAuthorizationSign"){continue}
  var apps:CFArray?,label:CFString?,selector=SecKeychainPromptSelector()
  require(SecACLCopyContents(acl,&apps,&label,&selector),"signing ACL")
  guard let trusted=apps as? [SecTrustedApplication] else{exit(10)}
  var actual=Set<String>()
  for app in trusted{var data:CFData?;require(SecTrustedApplicationCopyData(app,&data),"trusted signer path");guard let path=String(data:data! as Data,encoding:.utf8)?.trimmingCharacters(in:.controlCharacters) else{exit(11)};actual.insert(path)}
  guard actual==expected else{exit(12)};signingAllowed=true
 }
 guard signingAllowed else{exit(13)}
}
var after:CFArray?
require(SecKeychainCopySearchList(&after),"search list verification")
guard (before! as NSArray).isEqual(to:after! as! [Any]) else{exit(14)}
print("Mac Store app and installer identities verified; login keychain and search list preserved")
