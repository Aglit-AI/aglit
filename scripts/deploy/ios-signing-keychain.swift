import Foundation
import Security
import CryptoKit
umask(0o077)
func require(_ s: OSStatus,_ stage: String) { if s != 0 {print("\(stage): OSStatus \(s)");exit(1)} }
require(SecKeychainSetUserInteractionAllowed(false),"disable interactive keychain prompts")
let input=FileHandle.standardInput.readDataToEndOfFile()
guard input.count<1048576,let r=try? JSONSerialization.jsonObject(with:input) as? [String:String],Set(r.keys)==Set(["keychainPath","keychainPassword","pkcs12Base64","pkcs12Password","certificateSha256"]),let archive=Data(base64Encoded:r["pkcs12Base64"]!) else {exit(2)}
let chainPath=NSHomeDirectory()+"/Library/Keychains/aglit-ios-distribution-JXF6MR68Q8.keychain-db"
guard r["keychainPath"]==chainPath else {exit(3)}
let creating = !FileManager.default.fileExists(atPath:chainPath)
var before:CFArray?
require(SecKeychainCopySearchList(&before),"search list snapshot")
var chain:SecKeychain?
let password=Data(r["keychainPassword"]!.utf8)
if creating {
require(password.withUnsafeBytes { SecKeychainCreate(chainPath,UInt32(password.count),$0.baseAddress,false,nil,&chain) },"create dedicated keychain")
} else {
require(SecKeychainOpen(chainPath,&chain),"open dedicated keychain")
require(password.withUnsafeBytes { SecKeychainUnlock(chain!,UInt32(password.count),$0.baseAddress,true) },"unlock dedicated keychain")
}
var identity: SecIdentity
if creating {
var trusted:SecTrustedApplication?
require(SecTrustedApplicationCreateFromPath("/usr/bin/codesign",&trusted),"trusted codesign")
var access:SecAccess?
require(SecAccessCreate("Aglit iOS distribution signing" as CFString,[trusted!] as CFArray,&access),"scoped access")
let partitions=try PropertyListSerialization.data(fromPropertyList:["Partitions":["apple-tool:"]],format:.xml,options:0).map{String(format:"%02x",$0)}.joined()
var partition:SecACL?
require(SecACLCreateWithSimpleContents(access!,nil,partitions as CFString,SecKeychainPromptSelector(),&partition),"partition ACL")
require(SecACLUpdateAuthorizations(partition!,["ACLAuthorizationPartitionID"] as CFArray),"partition authorization")
var imported:CFArray?
require(SecPKCS12Import(archive as CFData,[kSecImportExportPassphrase:r["pkcs12Password"]!,kSecImportExportKeychain:chain!,kSecImportExportAccess:access!] as CFDictionary,&imported),"import existing distribution identity")
guard let rows=imported as? [[String:Any]],rows.count==1,let raw=rows[0][kSecImportItemIdentity as String] else {exit(4)}
identity=raw as! SecIdentity
} else {
var result:CFTypeRef?
require(SecItemCopyMatching([kSecClass:kSecClassIdentity,kSecMatchSearchList:[chain!],kSecMatchLimit:kSecMatchLimitAll,kSecReturnRef:true] as CFDictionary,&result),"existing identity")
guard let identities=result as? [SecIdentity],identities.count==1 else {exit(7)}
identity=identities[0]
}
var cert:SecCertificate?
require(SecIdentityCopyCertificate(identity,&cert),"certificate check")
let digest=SHA256.hash(data:SecCertificateCopyData(cert!) as Data).map{String(format:"%02x",$0)}.joined()
guard digest==r["certificateSha256"]!.replacingOccurrences(of:":",with:"").lowercased() else {print("certificate fingerprint mismatch");exit(5)}
var after:CFArray?
require(SecKeychainCopySearchList(&after),"search list verification")
if !(before! as NSArray).isEqual(to:after! as! [Any]) {print("search list changed; preserve and inspect");exit(6)}
var key:SecKey?,access:SecAccess?,list:CFArray?
require(SecIdentityCopyPrivateKey(identity,&key),"key reference")
require(SecKeychainItemCopyAccess(unsafeBitCast(key!,to:SecKeychainItem.self),&access),"key access")
require(SecAccessCopyACLList(access!,&list),"key ACL list")
var signingAllowed=false
for acl in list as! [SecACL] {
 let authorizations=SecACLCopyAuthorizations(acl) as! [String]
 if !authorizations.contains("ACLAuthorizationSign") {continue}
 var apps:CFArray?,label:CFString?,selector=SecKeychainPromptSelector()
 require(SecACLCopyContents(acl,&apps,&label,&selector),"signing ACL")
 guard let trusted=apps as? [SecTrustedApplication],trusted.count==1 else {exit(8)}
 var data:CFData?
 require(SecTrustedApplicationCopyData(trusted[0],&data),"trusted signer")
 guard String(data:data! as Data,encoding:.utf8)?.trimmingCharacters(in:.controlCharacters)=="/usr/bin/codesign" else {exit(9)}
 signingAllowed=true
}
guard signingAllowed else {exit(10)}
print("Existing distribution identity verified in dedicated codesign keychain; login keychain and search list preserved")
