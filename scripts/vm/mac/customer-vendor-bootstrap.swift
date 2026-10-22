import Foundation
import CryptoKit
import Darwin
import Security
import OpenDirectory

func request(_ data: Data) throws -> [String: String] {
    let value = try stringMap(data)
    try require(Set(value.keys) == ["kind", "installationId", "hostBinding", "vmId", "imageDigest", "expectedMac", "expectedSerial", "hostPublicKey", "password"])
    try require(value["kind"] == "aglit-customer-vendor-bootstrap-input-v1" &&
        matches(value["installationId"]!, "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$") &&
        matches(value["hostBinding"]!, "^customer-mac:[0-9a-f]{64}$") &&
        matches(value["vmId"]!, "^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$") &&
        matches(value["imageDigest"]!, "^[0-9a-f]{64}$") &&
        matches(value["expectedMac"]!, "^[0-9a-f]{2}(:[0-9a-f]{2}){5}$") &&
        matches(value["expectedSerial"]!, "^[A-Za-z0-9]{8,32}$") &&
        matches(value["password"]!, "^[A-Za-z0-9_-]{43,128}$") && value["password"] != "admin")
    try publicKey(value["hostPublicKey"]!)
    return value
}
func publicKey(_ text: String) throws {
    try require(matches(text, "^ssh-ed25519 [A-Za-z0-9+/]{68}$"))
    let encoded = String(text.dropFirst(12)); guard let bytes = Data(base64Encoded: encoded) else { throw EnrollmentRejected.guardFailed }
    let prefix = Data([0, 0, 0, 11]) + Data("ssh-ed25519".utf8) + Data([0, 0, 0, 32])
    try require(bytes.count == 51 && bytes.prefix(prefix.count) == prefix && bytes.base64EncodedString() == encoded)
}
func admin() throws -> (ODRecord, String) {
    guard let user = getpwnam("admin") else { throw EnrollmentRejected.guardFailed }
    try require(user.pointee.pw_uid == 501 && user.pointee.pw_gid == 20 && !accountHome.isEmpty &&
        String(cString: user.pointee.pw_dir) == accountHome)
    let held = try directory(accountHome); defer { close(held) }
    let node = try ODNode(session: ODSession.default(), type: UInt32(kODNodeTypeLocalNodes))
    let record = try node.record(withRecordType: kODRecordTypeUsers, name: "admin", attributes: [kODAttributeTypeUniqueID, kODAttributeTypeGUID, kODAttributeTypeNFSHomeDirectory])
    try require(try record.values(forAttribute: kODAttributeTypeUniqueID) as? [String] == ["501"] &&
        record.values(forAttribute: kODAttributeTypeNFSHomeDirectory) as? [String] == [accountHome])
    let guid = try record.values(forAttribute: kODAttributeTypeGUID) as? [String]
    try require(guid?.count == 1 && UUID(uuidString: guid![0]) != nil)
    let groups = try node.record(withRecordType: kODRecordTypeGroups, name: "admin", attributes: [kODAttributeTypePrimaryGroupID, kODAttributeTypeGroupMembers])
    try require(try groups.values(forAttribute: kODAttributeTypePrimaryGroupID) as? [String] == ["80"])
    let members = try groups.values(forAttribute: kODAttributeTypeGroupMembers) as? [String]
    try require(members?.filter { $0.lowercased() == guid![0].lowercased() }.count == 1)
    // The SDK imports BOOL+NSError membership as throwing Void on some versions;
    // keep its native verdict plus the explicit directory membership above.
    try groups.isMemberRecord(record)
    return (record, guid![0].lowercased())
}
func volumeOwner(_ guid: String) throws {
    // Correlate the existing native directory GUID with an explicit APFS owner
    // verdict. Mere crypto-user presence or a successful login is insufficient.
    let lines = try command("/usr/sbin/diskutil", ["apfs", "listUsers", "/"]).1.components(separatedBy: .newlines)
    let starts = lines.indices.filter { matches(lines[$0], "^\\s*\\+-- " + guid + "\\s*$") || matches(lines[$0], "^\\s*\\+-- " + guid.uppercased() + "\\s*$") }
    try require(starts.count == 1)
    var type = false, owner = false
    for line in lines.dropFirst(starts[0] + 1).prefix(8) {
        if matches(line, "^\\s*\\+-- [0-9A-Fa-f-]+") { break }
        if matches(line, "^\\s*(?:\\|\\s*)?Type:\\s+Local Open Directory User\\s*$") { type = true }
        if matches(line, "^\\s*(?:\\|\\s*)?Volume Owner:\\s+Yes\\s*$") { owner = true }
    }
    try require(type && owner)
}
func keychain(_ result: OSStatus) throws { nativeStatus = result; try require(result == errSecSuccess); nativeStatus = nil }
// Apple's own security set-keychain-password implementation uses this native
// Security.framework entry point. It is absent from public Swift SDK imports.
// Resolve that exact Apple image/symbol before mutation; never fall back to
// command-line passwords or reset/delete the existing login keychain.
final class KeychainPasswordCapability {
    typealias Change = @convention(c) (SecKeychain?, UInt32, UnsafeRawPointer?, UInt32, UnsafeRawPointer?) -> OSStatus
    let image: UnsafeMutableRawPointer
    let change: Change
    init() throws {
        guard let image = dlopen("/System/Library/Frameworks/Security.framework/Security", RTLD_NOW | RTLD_LOCAL | RTLD_FIRST) else { throw EnrollmentRejected.guardFailed }
        guard let symbol = dlsym(image, "SecKeychainChangePassword") else { dlclose(image); throw EnrollmentRejected.guardFailed }
        self.image = image; self.change = unsafeBitCast(symbol, to: Change.self)
    }
    deinit { dlclose(image) }
}
func loginKeychain(_ password: String = "admin") throws -> SecKeychain {
    let path = accountHome + "/Library/Keychains/login.keychain-db"
    _ = try metadata(path, owner: 501, maximum: 64 * 1024 * 1024)
    try keychain(SecKeychainSetUserInteractionAllowed(false))
    var value: SecKeychain?; try keychain(SecKeychainOpen(path, &value)); try require(value != nil)
    try keychain(SecKeychainLock(value!))
    var old = Data(password.utf8); defer { old.resetBytes(in: old.startIndex..<old.endIndex) }
    try keychain(old.withUnsafeBytes { SecKeychainUnlock(value!, UInt32(old.count), $0.baseAddress, true) })
    return value!
}
let passwordXor: [UInt8] = [0x7d, 0x89, 0x52, 0x23, 0xd2, 0xbc, 0xdd, 0xea, 0xa3, 0xb9, 0x1f]
func decodedAutoLogin(_ data: Data) throws -> Data {
    try require(!data.isEmpty && data.count <= 1024 && data.count % 12 == 0)
    var bytes = data.enumerated().map { $0.element ^ passwordXor[$0.offset % passwordXor.count] }
    defer { bytes.withUnsafeMutableBytes { _ = memset($0.baseAddress, 0, $0.count) } }
    guard let end = bytes.firstIndex(of: 0) else { throw EnrollmentRejected.guardFailed }
    return Data(bytes.prefix(end))
}
func nativeAutoLogin(_ password: String = "admin") throws -> Stamp {
    let data = try readFile("/Library/Preferences/com.apple.loginwindow.plist")
    let value = try PropertyListSerialization.propertyList(from: data, options: [], format: nil) as? [String: Any]
    try require(value?["autoLoginUser"] as? String == "admin")
    var encoded = try readFile("/private/etc/kcpassword", maximum: 1024)
    defer { encoded.resetBytes(in: encoded.startIndex..<encoded.endIndex) }
    var decoded = try decodedAutoLogin(encoded); defer { decoded.resetBytes(in: decoded.startIndex..<decoded.endIndex) }
    try require(decoded == Data(password.utf8))
    return try metadata("/private/etc/kcpassword", owner: 0, maximum: 1024)
}
// The vendor's auto-login user is retained with its freshly rotated credential.
// A saved screen-lock bit would otherwise cold-boot this headless guest to a
// locked loginwindow even though the auto-login credential passed readback.
func prepareHeadlessAutoLogin() throws {
    let file = "/Library/Preferences/com.apple.loginwindow.plist"
    let before = try metadata(file, owner: 0, maximum: 16384)
    let data = try readFile(file)
    guard var value = try PropertyListSerialization.propertyList(from: data, options: [], format: nil) as? [String: Any],
          value["autoLoginUser"] as? String == "admin" else { throw EnrollmentRejected.guardFailed }
    if let locked = value["autoLoginUserScreenLocked"] {
        try require(locked is NSNumber)
        if (locked as? NSNumber)?.boolValue == true {
            value["autoLoginUserScreenLocked"] = false
            let next = try PropertyListSerialization.data(fromPropertyList: value, format: .xml, options: 0)
            try writeFile(file, bytes: next, mode: before.mode & 0o777, replace: before)
        }
    }
    let verified = try PropertyListSerialization.propertyList(from: readFile(file), options: [], format: nil) as? [String: Any]
    try require(verified?["autoLoginUser"] as? String == "admin" &&
        (verified?["autoLoginUserScreenLocked"] as? NSNumber)?.boolValue != true)
}
func rotateAutoLogin(_ password: String, before: Stamp) throws {
    var plain = Array(password.utf8); plain.append(0)
    while plain.count % 12 != 0 { plain.append(0) }
    defer { plain.withUnsafeMutableBytes { _ = memset($0.baseAddress, 0, $0.count) } }
    var encoded = Data(plain.enumerated().map { $0.element ^ passwordXor[$0.offset % passwordXor.count] })
    defer { encoded.resetBytes(in: encoded.startIndex..<encoded.endIndex) }
    try writeFile("/private/etc/kcpassword", bytes: encoded, replace: before)
    var reread = try readFile("/private/etc/kcpassword", maximum: 1024)
    defer { reread.resetBytes(in: reread.startIndex..<reread.endIndex) }
    var decoded = try decodedAutoLogin(reread); defer { decoded.resetBytes(in: decoded.startIndex..<decoded.endIndex) }
    try require(decoded == Data(password.utf8))
}
func privateSsh(_ hostPublicKey: String, resume: Bool = false) throws -> (String, String) {
    let ssh = accountHome + "/.ssh"; var st = stat()
    if lstat(ssh, &st) != 0 { try require(errno == ENOENT); try createDirectory(ssh, owner: 501) }
    let held = try directory(ssh); defer { close(held) }; try require(fchmod(held, 0o700) == 0)
    let authorized = ssh + "/authorized_keys"; var before: Stamp?
    if lstat(authorized, &st) == 0 { before = try metadata(authorized, owner: 501, maximum: 1048576) }
    else { try require(errno == ENOENT) }
    if resume { try require(try readFile(authorized, owner: 501) == Data((hostPublicKey + "\n").utf8)) }
    else { try writeFile(authorized, bytes: Data((hostPublicKey + "\n").utf8), owner: 501, replace: before) }
    let key = stateRoot + "/ssh_host_ed25519_key"
    if !resume { _ = try command("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]) }
    let keyInfo = try metadata(key, owner: 0, maximum: 16384); try require(keyInfo.mode & 0o777 == 0o600)
    let line = String(decoding: try readFile(key + ".pub"), as: UTF8.self).split(whereSeparator: { $0 == " " || $0 == "\n" })
    try require(line.count >= 2); let publicPart = String(line[0]) + " " + String(line[1]); try publicKey(publicPart)
    // OpenSSH includes the key comment in -y output on current macOS.
    // Compare the algorithm and encoded key, as with the companion public file.
    let derived = try command("/usr/bin/ssh-keygen", ["-y", "-f", key]).1.split(whereSeparator: { $0 == " " || $0 == "\n" })
    try require(derived.count >= 2 && String(derived[0]) + " " + String(derived[1]) == publicPart)
    let configuration = "HostKey " + key + "\nAllowUsers admin\nAuthenticationMethods publickey\nPubkeyAuthentication yes\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\nPermitUserEnvironment no\nPermitUserRC no\nAllowAgentForwarding no\nX11Forwarding no\nPort 22\nSubsystem sftp /usr/libexec/sftp-server\n"
    let config = stateRoot + "/sshd_config"; try writeFile(config, bytes: Data(configuration.utf8))
    _ = try command("/usr/sbin/sshd", ["-t", "-f", config])
    let effective = try command("/usr/sbin/sshd", ["-T", "-f", config]).1.components(separatedBy: .newlines)
    for line in ["passwordauthentication no", "kbdinteractiveauthentication no", "permitrootlogin no", "pubkeyauthentication yes", "allowusers admin", "hostkey " + key] { try require(effective.filter { $0 == line }.count == 1) }
    let label = "ai.aglit.customer-vendor-ssh"
    let plist = try PropertyListSerialization.data(fromPropertyList: ["Label": label,
        "ProgramArguments": ["/usr/sbin/sshd", "-D", "-e", "-f", config], "UserName": "root", "RunAtLoad": true,
        "KeepAlive": true, "WorkingDirectory": "/", "Umask": 63, "EnvironmentVariables": publicEnvironment], format: .xml, options: 0)
    let service = "/Library/LaunchDaemons/" + label + ".plist"; try writeFile(service, bytes: plist, mode: 0o644)
    _ = try command("/bin/launchctl", ["bootstrap", "system", service])
    _ = try command("/bin/launchctl", ["print", "system/" + label])
    let bytes = Data(base64Encoded: String(line[1]))!
    return (publicPart, "SHA256:" + Data(SHA256.hash(data: bytes)).base64EncodedString().replacingOccurrences(of: "=", with: ""))
}

func serviceDisabled(_ report: String, _ label: String) -> Bool {
    matches(report, "(?m)^\\s*\"" + label.replacingOccurrences(of: ".", with: "\\.") + "\"\\s*=>\\s*(?:true|disabled)\\s*$")
}
// A failed security step may resume only the same native pending request.
// Credentials are checked again under the lock. A completed rotation resumes
// only its exact pre-SSH checkpoint and never runs credential changes again.
func verifyPending(_ expected: [String: String], rotated: Bool = false) throws {
    var st = stat(); try require(lstat(stateRoot, &st) == 0 && st.st_mode & S_IFMT == S_IFDIR &&
        st.st_uid == 0 && st.st_gid == 0 && st.st_mode & 0o777 == 0o700)
    let held = try directory(stateRoot); defer { close(held) }
    let files: Set<String> = rotated ? ["pending.json", "ssh_host_ed25519_key", "ssh_host_ed25519_key.pub"] : ["pending.json"]
    try require(Set(try FileManager.default.contentsOfDirectory(atPath: stateRoot)) == files)
    let bytes = try readFile(stateRoot + "/pending.json", maximum: 8192)
    guard let pending = try JSONSerialization.jsonObject(with: bytes) as? [String: String] else { throw EnrollmentRejected.guardFailed }
    try require(pending == expected && JSONSerialization.data(withJSONObject: pending, options: [.sortedKeys]) == bytes)
}
func lockPending() throws -> Int32 {
    let file = stateRoot + "/pending.json", before = try metadata(file, owner: 0, maximum: 8192)
    try require(before.mode & 0o777 == 0o600 && before.gid == 0)
    let parent = try directory(stateRoot); defer { close(parent) }
    let fd = openat(parent, "pending.json", O_RDONLY | O_NOFOLLOW | O_CLOEXEC); try require(fd >= 0)
    do {
        var st = stat(); try require(fstat(fd, &st) == 0 && Stamp(st) == before && flock(fd, LOCK_EX | LOCK_NB) == 0)
        try require(metadata(file, owner: 0, maximum: 8192) == before)
        return fd
    } catch { close(fd); throw error }
}

// Complete an interrupted SSH setup only after verifying the already rotated
// account, keychain and auto-login credential. Never rotate them a second time.
func verifyRotatedCredentials(_ record: ODRecord, _ hostPublicKey: String) throws {
    var encoded = try readFile("/private/etc/kcpassword", maximum: 1024)
    defer { encoded.resetBytes(in: encoded.startIndex..<encoded.endIndex) }
    var decoded = try decodedAutoLogin(encoded)
    defer { decoded.resetBytes(in: decoded.startIndex..<decoded.endIndex) }
    guard let password = String(data: decoded, encoding: .utf8) else { throw EnrollmentRejected.guardFailed }
    try require(matches(password, "^[A-Za-z0-9_-]{43}$"))
    try record.verifyPassword(password); try record.authenticationAllowed()
    _ = try loginKeychain(password); _ = try nativeAutoLogin(password)
    try prepareHeadlessAutoLogin()
    try require(try readFile(accountHome + "/.ssh/authorized_keys", owner: 501) == Data((hostPublicKey + "\n").utf8))
    try require(try command("/usr/sbin/spctl", ["--status"]).1 == "assessments enabled")
    let disabled = try command("/bin/launchctl", ["print-disabled", "system"]).1
    for label in ["com.apple.screensharing", "com.openssh.sshd"] {
        try require(serviceDisabled(disabled, label))
        try require(try command("/bin/launchctl", ["print", "system/" + label], allowFailure: true).0 != 0)
    }
}

func publishReceipt(_ pending: [String: String], _ identity: (mac: String, serial: String, uuid: String), _ guid: String, _ trust: (String, String)) throws {
    try require(try machineIdentity() == identity)
    phase = "receipt"
    var receipt: [String: Any] = pending
    receipt["kind"] = "aglit-customer-vendor-bootstrap-receipt-v1"; receipt["state"] = "enrolled"
    receipt["actualMac"] = identity.mac; receipt["actualSerial"] = identity.serial; receipt["actualGuestUuid"] = identity.uuid
    receipt["guestUser"] = "admin"; receipt["guestUid"] = 501; receipt["guestGeneratedUid"] = guid
    receipt["sshHostPublicKey"] = trust.0; receipt["sshHostFingerprint"] = trust.1
    for field in ["adminPasswordRotated", "adminPasswordVerified", "adminVolumeOwnerVerified", "loginKeychainPasswordRotated", "autoLoginCredentialRotated", "sshHostKeyRegenerated", "sshPasswordAuthenticationDisabled", "gatekeeperEnabled", "screenSharingDisabled"] { receipt[field] = true }
    for field in ["runtimeReady", "modelAccountsCopied", "nativePermissionsVerified"] { receipt[field] = false }
    let output = try JSONSerialization.data(withJSONObject: receipt, options: [.sortedKeys]); try require(output.count <= 8192)
    try writeFile(stateRoot + "/receipt.json", bytes: output)
    FileHandle.standardOutput.write(output); FileHandle.standardOutput.write(Data([10]))
}

@main struct VendorBootstrap {
    static func main() {
        umask(0o077)
        do {
            try signedSelf(); phase = "machine-identity"; let identity = try machineIdentity()
            phase = "private-input"; var data = try privateInput(); defer { data.resetBytes(in: data.startIndex..<data.endIndex) }
            phase = "input"; var input = try request(data); defer { input["password"] = nil }
            phase = "input-identity"; try require(identity.mac == input["expectedMac"] && identity.serial == input["expectedSerial"])
            phase = "existing-admin"; let (record, guid) = try admin(); try volumeOwner(guid)
            try absent(accountHome + "/Library/Application Support/Aglit Customer Guest")
            try absent("/private/var/db/aglit-customer-factory")
            let pending = input.filter { $0.key != "password" }
            var keyState = stat()
            let rotated = lstat(stateRoot + "/ssh_host_ed25519_key", &keyState) == 0
            if rotated {
                phase = "resume-preflight"
                let held = try lockPending(); defer { close(held) }
                try verifyPending(pending, rotated: true)
                try verifyRotatedCredentials(record, input["hostPublicKey"]!)
                phase = "ssh-trust"; let trust = try privateSsh(input["hostPublicKey"]!, resume: true)
                try publishReceipt(pending, identity, guid, trust)
                return
            }
            try record.verifyPassword("admin")
            phase = "keychain-preflight"; let changePassword = try KeychainPasswordCapability(); var login = try loginKeychain()
            phase = "autologin-preflight"; var autoLoginBefore = try nativeAutoLogin()
            phase = "pending"
            var existing = stat()
            if lstat(stateRoot, &existing) != 0 {
                try require(errno == ENOENT); try createDirectory(stateRoot)
                try writeFile(stateRoot + "/pending.json", bytes: JSONSerialization.data(withJSONObject: pending, options: [.sortedKeys]))
            }
            let pendingLock = try lockPending(); defer { close(pendingLock) }
            try verifyPending(pending)
            phase = "resume-preflight"
            try record.verifyPassword("admin"); login = try loginKeychain(); autoLoginBefore = try nativeAutoLogin()
            // These commands affect only this freshly downloaded private guest.
            // Native vendor defaults are measured and restored before app install.
            phase = "guest-security"
            _ = try command("/usr/sbin/spctl", ["--global-enable"])
            try require(try command("/usr/sbin/spctl", ["--status"]).1 == "assessments enabled")
            for label in ["com.apple.screensharing", "com.openssh.sshd"] {
                _ = try command("/bin/launchctl", ["disable", "system/" + label])
                _ = try command("/bin/launchctl", ["bootout", "system/" + label], allowFailure: true)
                try require(try command("/bin/launchctl", ["print", "system/" + label], allowFailure: true).0 != 0)
            }
            let disabled = try command("/bin/launchctl", ["print-disabled", "system"]).1
            for label in ["com.apple.screensharing", "com.openssh.sshd"] { try require(serviceDisabled(disabled, label)) }
            phase = "credential-rotation"
            let password = input["password"]!
            var old = Data("admin".utf8), fresh = Data(password.utf8)
            defer { old.resetBytes(in: old.startIndex..<old.endIndex); fresh.resetBytes(in: fresh.startIndex..<fresh.endIndex) }
            try keychain(SecKeychainLock(login))
            try keychain(old.withUnsafeBytes { oldBytes in fresh.withUnsafeBytes { newBytes in
                changePassword.change(login, UInt32(old.count), oldBytes.baseAddress, UInt32(fresh.count), newBytes.baseAddress)
            } })
            try keychain(SecKeychainLock(login))
            try keychain(fresh.withUnsafeBytes { SecKeychainUnlock(login, UInt32(fresh.count), $0.baseAddress, true) })
            try record.changePassword("admin", toPassword: password); try record.synchronize(); try record.verifyPassword(password); try record.authenticationAllowed()
            try rotateAutoLogin(password, before: autoLoginBefore)
            try prepareHeadlessAutoLogin()
            let (afterRecord, afterGuid) = try admin(); try require(afterGuid == guid); try afterRecord.verifyPassword(password); try volumeOwner(guid)
            phase = "ssh-trust"; let (hostKey, fingerprint) = try privateSsh(input["hostPublicKey"]!)
            try publishReceipt(pending, identity, guid, (hostKey, fingerprint))
        } catch {
            let fixed: [String: Any] = ["kind": "aglit-customer-vendor-bootstrap-failed-v1", "phase": phase,
                "nativeStatus": nativeStatus.map { $0 as Any } ?? NSNull(), "runtimeReady": false]
            if let bytes = try? JSONSerialization.data(withJSONObject: fixed, options: [.sortedKeys]) { FileHandle.standardError.write(bytes); FileHandle.standardError.write(Data([10])) }
            exit(1)
        }
    }
}
