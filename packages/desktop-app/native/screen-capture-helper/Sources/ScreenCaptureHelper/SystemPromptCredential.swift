import Foundation
import OpenDirectory

// Fixed enrolled-guest credential source. The password stays in private native
// pipes and memory; it never enters a tool result, command argument or log.
func enrolledSystemPromptPassword() throws -> String {
    let unavailable = NSError(domain: "AglitSystemPrompt", code: 1,
        userInfo: [NSLocalizedDescriptionKey: "Enrolled guest system credential unavailable"])
    guard getuid() == 501, let guestHome = NSHomeDirectoryForUser("admin"),
          URL(fileURLWithPath: guestHome).pathComponents == ["/", "Users", "admin"] else { throw unavailable }
    let script = #"""
import json,os,plistlib,pwd,stat,subprocess,sys
def require(value):
 if not value: raise RuntimeError('enrolled guest unavailable')
require(os.getuid()==0 and os.environ.get('SUDO_UID')=='501')
require(stat.S_ISFIFO(os.fstat(1).st_mode))
account=pwd.getpwnam('admin')
require(account.pw_uid==501 and account.pw_dir.split('/')==['','Users','admin'])
guest_home=account.pw_dir
def read(path,uid,limit,private=True):
 parts=path.strip('/').split('/'); fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY)
 try:
  current=''
  for part in parts[:-1]:
   current+='/'+part
   child=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
   os.close(fd);fd=child;s=os.fstat(fd)
   owner=501 if current==guest_home or current.startswith(guest_home+'/') else 0
   require(s.st_uid==owner and s.st_mode&0o022==0)
  child=os.open(parts[-1],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
  try:
   before=os.fstat(child)
   require(stat.S_ISREG(before.st_mode) and before.st_uid==uid and before.st_nlink==1 and 0<before.st_size<=limit)
   require(before.st_mode&0o777==0o600 if private else before.st_mode&0o022==0)
   data=os.read(child,limit+1);after=os.fstat(child)
   require(len(data)==before.st_size and (before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns,before.st_ctime_ns)==(after.st_dev,after.st_ino,after.st_size,after.st_mtime_ns,after.st_ctime_ns))
   return data
  finally: os.close(child)
 finally: os.close(fd)
require(subprocess.check_output(['/usr/sbin/sysctl','-n','hw.model'],timeout=3).decode().strip().startswith('VirtualMac'))
owner=json.loads(read(os.path.join(guest_home,'Library/Application Support/Aglit Customer Guest/profile/native-local-owner.json'),501,4096))
receipt=json.loads(read('/private/var/db/aglit-customer-vendor/receipt.json',0,8192))
require(owner.get('kind')=='customer-local-guest-owner-v1' and owner.get('guestUid')==501)
require(receipt.get('kind')=='aglit-customer-vendor-bootstrap-receipt-v1' and receipt.get('state')=='enrolled' and receipt.get('guestUser')=='admin' and receipt.get('guestUid')==501)
require(all(owner.get(k) and owner[k]==receipt.get(k) for k in ['installationId','hostBinding','vmId']))
require(all(receipt.get(k) is True for k in ['adminPasswordRotated','adminPasswordVerified','autoLoginCredentialRotated']))
identity=plistlib.loads(subprocess.check_output(['/usr/sbin/ioreg','-a','-r','-d','1','-c','IOPlatformExpertDevice'],timeout=3))
require(len(identity)==1 and str(identity[0].get('IOPlatformUUID','')).lower()==str(receipt.get('actualGuestUuid','')).lower())
login=plistlib.loads(read('/Library/Preferences/com.apple.loginwindow.plist',0,65536,False))
require(login.get('autoLoginUser')=='admin')
encoded=read('/private/etc/kcpassword',0,1024)
require(len(encoded)%12==0)
key=bytes([0x7d,0x89,0x52,0x23,0xd2,0xbc,0xdd,0xea,0xa3,0xb9,0x1f])
decoded=bytearray(v^key[i%len(key)] for i,v in enumerate(encoded))
try:
 require(0 in decoded)
 password=decoded[:decoded.index(0)]
 require(len(password)==43 and all(v in b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-' for v in password))
 sys.stdout.buffer.write(password);sys.stdout.buffer.flush()
finally:
 decoded[:]=bytes(len(decoded))
"""#
    let child = Process(), output = Pipe()
    child.executableURL = URL(fileURLWithPath: "/usr/bin/sudo")
    child.arguments = ["-n", "/usr/bin/python3", "-I", "-B", "-c", script]
    child.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": guestHome]
    child.standardInput = FileHandle.nullDevice
    child.standardOutput = output
    child.standardError = FileHandle.nullDevice
    let timeout = DispatchWorkItem { if child.isRunning { child.terminate() } }
    do { try child.run() } catch { throw unavailable }
    DispatchQueue.global().asyncAfter(deadline: .now() + 10, execute: timeout)
    defer { timeout.cancel(); try? output.fileHandleForReading.close() }
    var bytes = output.fileHandleForReading.readDataToEndOfFile()
    defer { bytes.resetBytes(in: bytes.startIndex..<bytes.endIndex) }
    child.waitUntilExit()
    guard child.terminationStatus == 0, bytes.count == 43,
          let password = String(data: bytes, encoding: .utf8) else { throw unavailable }
    do {
        let node = try ODNode(session: ODSession.default(), type: UInt32(kODNodeTypeLocalNodes))
        let account = try node.record(withRecordType: kODRecordTypeUsers, name: "admin", attributes: [kODAttributeTypeUniqueID])
        let values = try account.values(forAttribute: kODAttributeTypeUniqueID) as? [String]
        guard values == ["501"] else { throw unavailable }
        try account.verifyPassword(password)
    } catch { throw unavailable }
    return password
}
