// Owned public Virtualization.framework engine. No Tart code or private VZ APIs.
import AppKit
import CryptoKit
import Darwin
import Foundation
import Security
import Virtualization

enum EngineFailure: String, Error {
    case input = "MAS_VM_INPUT_INVALID", context = "MAS_VM_CONTEXT_REQUIRED"
    case custody = "MAS_VM_CUSTODY_REQUIRED", configuration = "MAS_VM_CONFIGURATION_INVALID"
    case start = "MAS_VM_START_FAILED", suspend = "MAS_VM_SUSPEND_FAILED"
    case storage = "MAS_VM_STORAGE_REQUIRED"
}
func require(_ condition: Bool, _ error: EngineFailure = .input) throws {
    if !condition { throw error }
}
func matches(_ value: String, _ pattern: String) -> Bool { value.range(of: pattern, options: .regularExpression) != nil }
func digest(_ bytes: Data) -> String { SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() }
// A detached (launch-v2) engine outlives the Desktop that started it, so its
// stdout may be a closed pipe: write with POSIX write and ignore EPIPE.
// Attached Desktop watchers on the control socket receive the same events.
var engineWatchers: [Int32] = []
var lastEnginePhase = "starting"
func writeAll(_ fd: Int32, _ data: Data) -> Bool {
    data.withUnsafeBytes { raw in
        var offset = 0
        while offset < raw.count {
            let n = Darwin.write(fd,raw.baseAddress!.advanced(by:offset),raw.count - offset)
            if n < 0 && errno == EINTR { continue }
            if n <= 0 { return false }
            offset += n
        }
        return true
    }
}
func engineEvent(_ phase: String, _ code: EngineFailure? = nil) -> Data? {
    var value: [String: Any] = ["kind":"aglit-mac-store-engine-event-v1","phase":phase,"pid":getpid()]
    if let code { value["code"] = code.rawValue }
    return (try? JSONSerialization.data(withJSONObject:value,options:[.sortedKeys])).map { $0 + Data([10]) }
}
func emit(_ phase: String, _ code: EngineFailure? = nil) {
    guard let line = engineEvent(phase,code) else { return }
    if phase != "view-ready" && phase != "view-unavailable" { lastEnginePhase = phase }
    _ = writeAll(STDOUT_FILENO,line)
    engineWatchers = engineWatchers.filter { fd in if writeAll(fd,line) { return true }; close(fd); return false }
}
// Recovery notes go to a private append-only log inside the VM directory.
// stdout carries only the event contract and any stderr byte is a contract
// violation for the Electron owner, so neither stream is used for diagnostics.
func note(_ directory: String, _ message: String) {
    let fd = open(directory + "/engine-recovery.log",O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW,0o600)
    guard fd >= 0 else { return }; defer { close(fd) }
    let line = Data((ISO8601DateFormatter().string(from:Date()) + " " + message + "\n").utf8)
    _ = line.withUnsafeBytes { write(fd,$0.baseAddress,line.count) }
}
// Reuses the repository's flat-string native-frame parser. Unknown and decoded
// duplicate keys are rejected before any native identity or filesystem access.
func frame(_ data: Data, keys: Set<String>) throws -> [String: String] {
    try require(!data.isEmpty && data.count <= 8192)
    let bytes = [UInt8](data); var at = 0; var result: [String:String] = [:]
    func space() { while at < bytes.count && [9,10,13,32].contains(bytes[at]) { at += 1 } }
    func string() throws -> String {
        try require(at < bytes.count && bytes[at] == 34); let start = at; at += 1; var escaped = false
        while at < bytes.count {
            let byte = bytes[at]; at += 1
            if byte == 34 && !escaped {
                guard let text = try JSONSerialization.jsonObject(with:Data(bytes[start..<at]),options:[.fragmentsAllowed]) as? String else { throw EngineFailure.input }
                return text
            }
            try require(byte >= 32); escaped = byte == 92 && !escaped
        }
        throw EngineFailure.input
    }
    space(); try require(at < bytes.count && bytes[at] == 123); at += 1
    while true {
        space(); let key = try string(); space()
        try require(keys.contains(key) && result[key] == nil && at < bytes.count && bytes[at] == 58); at += 1
        space(); result[key] = try string(); space(); try require(at < bytes.count)
        let next = bytes[at]; at += 1
        if next == 125 { break }; try require(next == 44)
    }
    space(); try require(at == bytes.count && Set(result.keys) == keys); return result
}
func input() throws -> Data {
    var data = Data(); let deadline = Date().addingTimeInterval(5)
    while Date() < deadline {
        var poller = pollfd(fd:STDIN_FILENO,events:Int16(POLLIN),revents:0)
        let ready = poll(&poller,1,100); if ready < 0 && errno == EINTR { continue }
        try require(ready >= 0 && poller.revents & Int16(POLLERR | POLLNVAL) == 0)
        if ready == 0 { continue }
        var byte: UInt8 = 0; let count = Darwin.read(STDIN_FILENO,&byte,1)
        try require(count == 1)
        if byte == 10 { return data }; data.append(byte); try require(data.count <= 8192)
    }
    throw EngineFailure.input
}
func requirement(_ identifier: String) throws -> SecRequirement {
    // Apple re-signs App Store and TestFlight distributions with distinct leaf
    // markers. Signed app/team entitlements remain authoritative; ad-hoc
    // copies and a caller-supplied identifier never qualify.
    let text = "anchor apple generic and identifier \"\(identifier)\" and entitlement[\"com.apple.developer.team-identifier\"] = \"JXF6MR68Q8\" and entitlement[\"com.apple.application-identifier\"] = \"JXF6MR68Q8.ai.aglit.mobile\" and entitlement[\"com.apple.security.app-sandbox\"] exists and (certificate leaf[field.1.2.840.113635.100.6.1.9] exists or certificate leaf[field.1.2.840.113635.100.6.1.25.1] exists or certificate leaf[subject.OU] = \"JXF6MR68Q8\")"
    var result: SecRequirement?; try require(SecRequirementCreateWithString(text as CFString,[],&result) == errSecSuccess,.context)
    guard let result else { throw EngineFailure.context }; return result
}
#if AGLIT_DIRECT_DESKTOP_VM
private let vmHelperIdentifier = "ai.aglit.desktop.vm-engine"
private let vmParentIdentifier = "ai.aglit.desktop"
private let vmHelperEntitlements = ["com.apple.security.virtualization"]
#else
private let vmHelperIdentifier = "ai.aglit.mobile.vm-engine"
private let vmParentIdentifier = "ai.aglit.mobile"
private let vmHelperEntitlements = ["com.apple.security.app-sandbox","com.apple.security.inherit","com.apple.security.virtualization"]
#endif
func directDesktopRequirement(_ identifier: String) throws -> SecRequirement {
    let text = "anchor apple generic and identifier \"\(identifier)\" and certificate leaf[subject.OU] = \"JXF6MR68Q8\" and (certificate leaf[field.1.2.840.113635.100.6.1.13] exists or certificate leaf[field.1.2.840.113635.100.6.1.2] exists)"
    var result: SecRequirement?; try require(SecRequirementCreateWithString(text as CFString,[],&result) == errSecSuccess,.context)
    guard let result else { throw EngineFailure.context }; return result
}
func helperContext() throws {
    var code: SecCode?, rule: SecRequirement?, staticCode: SecStaticCode?, information: CFDictionary?
    try require(SecCodeCopySelf([],&code) == errSecSuccess,.context)
    guard let code else { throw EngineFailure.context }
#if AGLIT_LOCAL_DESKTOP_VM
    let text = "identifier \"\(vmHelperIdentifier)\""
    try require(SecRequirementCreateWithString(text as CFString,[],&rule) == errSecSuccess,.context)
#elseif AGLIT_DIRECT_DESKTOP_VM
    rule = try directDesktopRequirement(vmHelperIdentifier)
#else
    let text = "anchor apple generic and identifier \"\(vmHelperIdentifier)\" and (certificate leaf[field.1.2.840.113635.100.6.1.9] exists or certificate leaf[field.1.2.840.113635.100.6.1.25.1] exists or certificate leaf[subject.OU] = \"JXF6MR68Q8\")"
    try require(SecRequirementCreateWithString(text as CFString,[],&rule) == errSecSuccess,.context)
#endif
    guard let rule else { throw EngineFailure.context }
    try require(SecCodeCheckValidity(code,[],rule) == errSecSuccess && SecCodeCopyStaticCode(code,[],&staticCode) == errSecSuccess,.context)
    guard let staticCode else { throw EngineFailure.context }
    try require(SecCodeCopySigningInformation(staticCode,SecCSFlags(rawValue:kSecCSSigningInformation),&information) == errSecSuccess,.context)
    guard let values = information as? [String:Any], let entitlements = values[kSecCodeInfoEntitlementsDict as String] as? [String:Any] else { throw EngineFailure.context }
    for key in vmHelperEntitlements {
        try require(signedBoolean(entitlements[key]),.context)
    }
}
func signedBoolean(_ value: Any?) -> Bool {
    guard let number = value as? NSNumber else { return false }
    return CFGetTypeID(number) == CFBooleanGetTypeID() && number.boolValue
}
func parentContext() throws {
    try helperContext()
    let pid = getppid(); try require(pid > 1,.context)
#if AGLIT_LOCAL_DESKTOP_VM
    try require(ProcessInfo.processInfo.environment["AGLIT_LOCAL_DESKTOP_VM"] == "1" && getppid() == pid,.context)
#else
    var code: SecCode?; try require(SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:pid] as CFDictionary,[],&code) == errSecSuccess,.context)
    guard let code else { throw EngineFailure.context }
#if AGLIT_DIRECT_DESKTOP_VM
    let productionRule = try directDesktopRequirement(vmParentIdentifier)
    let stagingRule = try directDesktopRequirement("ai.aglit.desktop.staging")
    let validParent = SecCodeCheckValidity(code,[],productionRule) == errSecSuccess ||
        SecCodeCheckValidity(code,[],stagingRule) == errSecSuccess
    try require(validParent && getppid() == pid,.context)
#else
    try require(SecCodeCheckValidity(code,[],try requirement(vmParentIdentifier)) == errSecSuccess && getppid() == pid,.context)
    var staticCode: SecStaticCode?, information: CFDictionary?
    try require(SecCodeCopyStaticCode(code,[],&staticCode) == errSecSuccess,.context)
    guard let staticCode else { throw EngineFailure.context }
    try require(SecCodeCopySigningInformation(staticCode,SecCSFlags(rawValue:kSecCSSigningInformation),&information) == errSecSuccess,.context)
    guard let values = information as? [String:Any],
          let entitlements = values[kSecCodeInfoEntitlementsDict as String] as? [String:Any],
          signedBoolean(entitlements["com.apple.security.app-sandbox"]) else { throw EngineFailure.context }
    try require(getppid() == pid,.context)
#endif
#endif
}
// Only the genuine Apple Development parent may publish JS generations in the
// already configured read-only bootstrap share. Distribution custody is unchanged.
func developmentParentContext() throws -> Bool {
    try parentContext()
#if AGLIT_DIRECT_DESKTOP_VM
    return false
#else
    let pid = getppid(); var code: SecCode?, rule: SecRequirement?
    try require(SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:pid] as CFDictionary,[],&code) == errSecSuccess,.context)
    guard let code else { throw EngineFailure.context }
    let text = "anchor apple generic and identifier \"ai.aglit.mobile\" and certificate leaf[field.1.2.840.113635.100.6.1.2] exists and certificate leaf[subject.OU] = \"JXF6MR68Q8\""
    try require(SecRequirementCreateWithString(text as CFString,[],&rule) == errSecSuccess,.context)
    guard let rule else { throw EngineFailure.context }
    let allowed = SecCodeCheckValidity(code,[],rule) == errSecSuccess
    try require(getppid() == pid,.context)
    return allowed
#endif
}
// An inherited sandbox does not redirect Foundation's home directory: it can
// still return the physical account home. Derive the already-authorized parent
// app's fixed container from the OS account, never HOME or a request path.
func customerVmRoot() throws -> String {
    guard let account = getpwuid(getuid()), let directory = account.pointee.pw_dir else { throw EngineFailure.custody }
    let home = String(cString:directory)
    try require(home.hasPrefix("/") && URL(fileURLWithPath:home).resolvingSymlinksInPath().path == home,.custody)
#if AGLIT_LOCAL_DESKTOP_VM
    let owned = URL(fileURLWithPath:home).appendingPathComponent("Library/Application Support/Aglit Desktop Dev Virtual Machines").path
    var info = stat()
    try require(lstat(owned,&info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == getuid() && info.st_mode & 0o077 == 0 && URL(fileURLWithPath:owned).resolvingSymlinksInPath().path == owned,.custody)
    return owned
#elseif AGLIT_DIRECT_DESKTOP_VM
    let owned = URL(fileURLWithPath:home).appendingPathComponent("Library/Application Support/Aglit Desktop Virtual Machines").path
    var info = stat()
    try require(lstat(owned,&info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == getuid() && info.st_mode & 0o077 == 0 && URL(fileURLWithPath:owned).resolvingSymlinksInPath().path == owned,.custody)
    return owned
#else
    let container = URL(fileURLWithPath:home).appendingPathComponent("Library/Containers/ai.aglit.mobile/Data").path
    var info = stat()
    try require(lstat(container,&info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == getuid() && info.st_mode & 0o022 == 0 && URL(fileURLWithPath:container).resolvingSymlinksInPath().path == container,.custody)
    return URL(fileURLWithPath:container).appendingPathComponent("Library/Application Support/Aglit Customer Host/store-native-vms").path
#endif
}
struct Held {
    let path: String, fd: Int32, original: stat; let mask: mode_t
    init(_ path: String, writable: Bool = false, maximum: Int64, publicGuestWorker: Bool = false) throws {
        self.path = path; self.mask = publicGuestWorker ? 0o022 : 0o077; var before = stat()
        try require(lstat(path,&before) == 0 && before.st_mode & S_IFMT == S_IFREG && before.st_uid == getuid() && before.st_nlink == 1 && before.st_mode & (publicGuestWorker ? 0o022 : 0o077) == 0 && before.st_size >= 0 && before.st_size <= maximum,.custody)
        let fd = open(path,(writable ? O_RDWR : O_RDONLY) | O_NOFOLLOW | O_NONBLOCK)
        try require(fd >= 0,.custody); self.fd = fd; original = before
        do { try stable() } catch { close(fd); throw error }
    }
    func stable() throws {
        var held = stat(), named = stat()
        try require(fstat(fd,&held) == 0 && lstat(path,&named) == 0 && held.st_dev == original.st_dev && held.st_ino == original.st_ino && named.st_dev == original.st_dev && named.st_ino == original.st_ino && held.st_uid == getuid() && held.st_nlink == 1 && held.st_mode & mask == 0 && named.st_mode & S_IFMT == S_IFREG,.custody)
    }
    func unchanged() throws {
        try stable(); var after = stat()
        try require(fstat(fd,&after) == 0 && after.st_size == original.st_size && after.st_mtimespec.tv_sec == original.st_mtimespec.tv_sec && after.st_mtimespec.tv_nsec == original.st_mtimespec.tv_nsec && after.st_ctimespec.tv_sec == original.st_ctimespec.tv_sec && after.st_ctimespec.tv_nsec == original.st_ctimespec.tv_nsec,.custody)
    }
    func bytes(maximum: Int) throws -> Data {
        try require(original.st_size <= maximum,.custody); var data = Data(count:Int(original.st_size)); var offset = 0
        while offset < data.count {
            let remaining = data.count - offset
            let count = data.withUnsafeMutableBytes { pread(fd,$0.baseAddress!.advanced(by:offset),remaining,off_t(offset)) }
            try require(count > 0,.custody); offset += count
        }
        try stable(); var after = stat(); try require(fstat(fd,&after) == 0 && after.st_size == original.st_size && after.st_mtimespec.tv_sec == original.st_mtimespec.tv_sec && after.st_mtimespec.tv_nsec == original.st_mtimespec.tv_nsec && after.st_ctimespec.tv_sec == original.st_ctimespec.tv_sec && after.st_ctimespec.tv_nsec == original.st_ctimespec.tv_nsec,.custody)
        return data
    }
}
func streamDigest(_ file: Held) throws -> String {
    var hash = SHA256(); var offset: off_t = 0; var buffer = [UInt8](repeating:0,count:65536)
    while offset < file.original.st_size {
        let count = pread(file.fd,&buffer,min(buffer.count,Int(file.original.st_size-offset)),offset)
        try require(count > 0,.custody); hash.update(data:Data(buffer.prefix(count))); offset += off_t(count)
    }
    try file.unchanged(); return hash.finalize().map { String(format:"%02x",$0) }.joined()
}
// Public local-kernel peer credentials, not a claimed PID or renderer role.
func peerPid(_ fd: Int32) throws -> pid_t {
    var pid: pid_t = 0, uid: uid_t = 0, gid: gid_t = 0; var size = socklen_t(MemoryLayout<pid_t>.size)
    try require(getsockopt(fd,SOL_LOCAL,LOCAL_PEERPID,&pid,&size) == 0 && size == MemoryLayout<pid_t>.size && pid > 1 && getpeereid(fd,&uid,&gid) == 0 && uid == getuid(),.context); return pid
}
func processParent(_ pid: pid_t) throws -> pid_t {
    var info = proc_bsdinfo(); let length = Int32(MemoryLayout<proc_bsdinfo>.size)
    try require(proc_pidinfo(pid,PROC_PIDTBSDINFO,0,&info,length) == length && info.pbi_uid == getuid(),.context); return pid_t(info.pbi_ppid)
}
func sameEngine(_ pid: pid_t) throws {
    var peer: SecCode?, own: SecCode?; var peerInfo: CFDictionary?, ownInfo: CFDictionary?
    try require(SecCodeCopySelf([],&own) == errSecSuccess && SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:pid] as CFDictionary,[],&peer) == errSecSuccess,.context)
    guard let peer, let own else { throw EngineFailure.context }
    var peerStatic: SecStaticCode?, ownStatic: SecStaticCode?
    try require(SecCodeCopyStaticCode(peer,[],&peerStatic) == errSecSuccess && SecCodeCopyStaticCode(own,[],&ownStatic) == errSecSuccess,.context)
    guard let peerStatic, let ownStatic else { throw EngineFailure.context }
    let flags = SecCSFlags(rawValue:kSecCSSigningInformation)
    try require(SecCodeCopySigningInformation(peerStatic,flags,&peerInfo) == errSecSuccess && SecCodeCopySigningInformation(ownStatic,flags,&ownInfo) == errSecSuccess,.context)
    guard let theirs = (peerInfo as? [String:Any])?[kSecCodeInfoUnique as String] as? Data,
          let ours = (ownInfo as? [String:Any])?[kSecCodeInfoUnique as String] as? Data else { throw EngineFailure.context }
    try require(!ours.isEmpty && ours == theirs,.context)
}
/// A validly signed Production or Staging Aglit Desktop process (any version).
/// A detached engine accepts its controller and relay parent by signature,
/// because the Desktop that launched it may have quit, updated or relaunched.
func validDesktop(_ pid: pid_t) -> Bool {
#if AGLIT_LOCAL_DESKTOP_VM
    return false
#elseif AGLIT_DIRECT_DESKTOP_VM
    var code: SecCode?
    guard pid > 1, SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:pid] as CFDictionary,[],&code) == errSecSuccess, let code,
          let production = try? directDesktopRequirement(vmParentIdentifier), let staging = try? directDesktopRequirement("ai.aglit.desktop.staging") else { return false }
    return SecCodeCheckValidity(code,[],production) == errSecSuccess || SecCodeCheckValidity(code,[],staging) == errSecSuccess
#else
    return false
#endif
}
func unixAddress(_ name: String) -> sockaddr_un {
    var value = sockaddr_un(); value.sun_family = sa_family_t(AF_UNIX); value.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    withUnsafeMutableBytes(of:&value.sun_path) { $0.copyBytes(from:Array(name.utf8)+[0]) }; return value
}
func agentAddress() -> sockaddr_un {
    var value = sockaddr_un(); value.sun_family = sa_family_t(AF_UNIX); value.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    withUnsafeMutableBytes(of:&value.sun_path) { $0.copyBytes(from:Array("agent.sock".utf8)+[0]) }; return value
}
func readFrame(_ fd: Int32) throws -> Data {
    let deadline = Date().addingTimeInterval(5); var data = Data()
    while Date() < deadline {
        var waiting = pollfd(fd:fd,events:Int16(POLLIN),revents:0); let ready = poll(&waiting,1,100)
        if ready < 0 && errno == EINTR { continue }; try require(ready >= 0 && waiting.revents & Int16(POLLERR | POLLNVAL) == 0)
        if ready == 0 { continue }; var byte: UInt8 = 0; try require(read(fd,&byte,1) == 1)
        if byte == 10 { return data }; data.append(byte); try require(data.count <= 8192)
    }
    throw EngineFailure.input
}
func relay(_ left: Int32, _ right: Int32) {
    var waiting = [pollfd(fd:left,events:Int16(POLLIN),revents:0),pollfd(fd:right,events:Int16(POLLIN),revents:0)]
    var buffer = [UInt8](repeating:0,count:16384); defer { buffer.withUnsafeMutableBytes { _ = memset($0.baseAddress,0,$0.count) } }
    var count = 0
    while count <= 4 * 1024 * 1024 {
        let ready = poll(&waiting,2,1000); if ready < 0 && errno == EINTR { continue }; if ready < 0 { return }; if ready == 0 { continue }
        for index in 0..<2 where waiting[index].revents != 0 {
            if waiting[index].revents & Int16(POLLERR | POLLNVAL) != 0 { return }
            let n = read(waiting[index].fd,&buffer,buffer.count); if n <= 0 { return }; count += n
            var offset = 0
            while offset < n { let written = buffer.withUnsafeBytes { send(waiting[1-index].fd,$0.baseAddress!.advanced(by:offset),n-offset,0) }; if written < 0 && errno == EINTR { continue }; if written <= 0 { return }; offset += written }
        }
    }
}
func relayStdio(_ remote: Int32, parent: pid_t) throws {
    let deadline = Date().addingTimeInterval(180); var inputOpen = true
    var buffer = [UInt8](repeating:0,count:16384); defer { buffer.withUnsafeMutableBytes { _ = memset($0.baseAddress,0,$0.count) } }
    var total = 0
    while Date() < deadline {
        try require(getppid() == parent,.context)
        var waiting = [pollfd(fd:inputOpen ? STDIN_FILENO : -1,events:Int16(POLLIN),revents:0),pollfd(fd:remote,events:Int16(POLLIN),revents:0)]
        let result = poll(&waiting,2,250); if result < 0 && errno == EINTR { continue }; try require(result >= 0,.custody)
        for index in 0..<2 where waiting[index].revents != 0 {
            try require(waiting[index].revents & Int16(POLLERR | POLLNVAL) == 0,.custody)
            let count = read(waiting[index].fd,&buffer,buffer.count); try require(count >= 0,.custody)
            if count == 0 { if index == 1 { return }; inputOpen = false; _ = shutdown(remote,SHUT_WR); continue }
            total += count; try require(total <= 4 * 1024 * 1024,.custody)
            var offset = 0
            while offset < count {
                let written = buffer.withUnsafeBytes { Darwin.write(index == 0 ? remote : STDOUT_FILENO,$0.baseAddress!.advanced(by:offset),count-offset) }
                if written < 0 && errno == EINTR { continue }; try require(written > 0,.custody); offset += written
            }
        }
    }
    throw EngineFailure.custody
}
func connectAgent(_ request: [String:String]) throws {
    try parentContext()
    guard let expected = Int32(request["enginePid"]!), expected > 1 else { throw EngineFailure.input }
    let directory = request["vmDirectory"]!
    let root = try customerVmRoot()
    try require(directory == root + "/" + request["vmId"]! && URL(fileURLWithPath:directory).resolvingSymlinksInPath().path == directory && FileManager.default.changeCurrentDirectoryPath(directory),.custody)
    var socketBefore = stat(); try require(lstat("agent.sock",&socketBefore) == 0 && socketBefore.st_mode & S_IFMT == S_IFSOCK && socketBefore.st_uid == getuid() && socketBefore.st_mode & 0o077 == 0,.custody)
    let fd = socket(AF_UNIX,SOCK_STREAM,0); try require(fd >= 0,.custody); defer { close(fd) }
    var address = agentAddress(); let result = withUnsafePointer(to:&address) { $0.withMemoryRebound(to:sockaddr.self,capacity:1) { Darwin.connect(fd,$0,socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    let engineParent = try processParent(expected)
    try require(result == 0 && peerPid(fd) == expected && (engineParent == getppid() || engineParent == 1),.context); try sameEngine(expected)
    var info = stat(); try require(fstat(3,&info) == 0 && info.st_mode & S_IFMT == S_IFSOCK && peerPid(3) == getppid(),.context)
    var value = request; value.removeValue(forKey:"vmDirectory"); value.removeValue(forKey:"enginePid"); value["kind"] = "aglit-mac-store-agent-relay-v1"
    let bytes = try JSONSerialization.data(withJSONObject:value,options:[.sortedKeys]) + Data([10])
    try bytes.withUnsafeBytes { try require(write(fd,$0.baseAddress,bytes.count) == bytes.count,.custody) }
    var socketAfter = stat(); try require(lstat("agent.sock",&socketAfter) == 0 && socketAfter.st_dev == socketBefore.st_dev && socketAfter.st_ino == socketBefore.st_ino && socketAfter.st_uid == getuid() && socketAfter.st_mode & 0o077 == 0,.custody)
    let receipt: [String:Any] = ["kind":"aglit-mac-store-peer-connected-v1","helperPid":getpid(),"parentPid":getppid(),"peerPid":expected,"guardianPid":expected,"uid":getuid(),"socketDev":String(socketBefore.st_dev),"socketIno":String(socketBefore.st_ino)]
    let admission = try JSONSerialization.data(withJSONObject:receipt,options:[.sortedKeys])
    try admission.withUnsafeBytes { try require(write(3,$0.baseAddress,admission.count) == admission.count,.custody) }; close(3)
    try relayStdio(fd,parent:getppid())
}
/// Desktop's attach channel to a detached engine. Node cannot bind or connect
/// the long absolute socket path, so this short-lived copy of the same engine
/// connects relatively and relays the control stream to its Desktop parent.
func controlEngine(_ request: [String:String]) throws {
    try parentContext(); let parent = getppid()
    guard let expected = Int32(request["enginePid"]!), expected > 1, ["status","watch","view","suspend"].contains(request["action"]!) else { throw EngineFailure.input }
    let directory = request["vmDirectory"]!
    let root = try customerVmRoot()
    try require(directory == root + "/" + request["vmId"]! && URL(fileURLWithPath:directory).resolvingSymlinksInPath().path == directory && FileManager.default.changeCurrentDirectoryPath(directory),.custody)
    var socketInfo = stat(); try require(lstat("engine-control.sock",&socketInfo) == 0 && socketInfo.st_mode & S_IFMT == S_IFSOCK && socketInfo.st_uid == getuid() && socketInfo.st_mode & 0o077 == 0,.custody)
    let fd = socket(AF_UNIX,SOCK_STREAM,0); try require(fd >= 0,.custody); defer { close(fd) }
    var address = unixAddress("engine-control.sock"); let result = withUnsafePointer(to:&address) { $0.withMemoryRebound(to:sockaddr.self,capacity:1) { Darwin.connect(fd,$0,socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    try require(result == 0 && peerPid(fd) == expected,.context); try sameEngine(expected)
    let bytes = try JSONSerialization.data(withJSONObject:["kind":"aglit-mac-store-engine-control-v2","nonce":request["nonce"]!,"action":request["action"]!],options:[.sortedKeys]) + Data([10])
    try require(writeAll(fd,bytes),.custody)
    // Relay engine events until the engine closes the stream, the Desktop
    // closes stdin, or the Desktop exits. Nothing here can stop the VM.
    var buffer = [UInt8](repeating:0,count:4096)
    while getppid() == parent {
        var waiting = [pollfd(fd:STDIN_FILENO,events:Int16(POLLIN),revents:0),pollfd(fd:fd,events:Int16(POLLIN),revents:0)]
        let ready = poll(&waiting,2,500); if ready < 0 && errno == EINTR { continue }; try require(ready >= 0,.custody)
        if waiting[0].revents != 0 { let n = read(STDIN_FILENO,&buffer,buffer.count); if n <= 0 { return } }
        if waiting[1].revents != 0 {
            let n = read(fd,&buffer,buffer.count); if n <= 0 { return }
            try require(writeAll(STDOUT_FILENO,Data(buffer[0..<n])),.custody)
        }
    }
}
func verifyOAuthLibrary() throws {
    try parentContext()
    var parent: SecCode?, parentStatic: SecStaticCode?, location: CFURL?
    try require(SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:getppid()] as CFDictionary,[],&parent) == errSecSuccess,.context)
    guard let parent else { throw EngineFailure.context }
    try require(SecCodeCopyStaticCode(parent,[],&parentStatic) == errSecSuccess,.context)
    guard let parentStatic else { throw EngineFailure.context }
    try require(SecCodeCopyPath(parentStatic,[],&location) == errSecSuccess,.context)
    guard let location else { throw EngineFailure.context }
    let url = (location as URL).appendingPathComponent("Contents/Resources/cli-proxy-api/cli-proxy-api")
    try require(url.resolvingSymlinksInPath().path == url.path,.custody)
    var before = stat(); try require(lstat(url.path,&before) == 0 && before.st_mode & S_IFMT == S_IFREG && before.st_nlink == 1 && [uid_t(0),getuid()].contains(before.st_uid) && before.st_mode & 0o022 == 0 && before.st_size > 0 && before.st_size <= 268_435_456,.custody)
    var code: SecStaticCode?, rule: SecRequirement?, information: CFDictionary?
    let text = "anchor apple generic and identifier \"ai.aglit.mobile.oauth-library\" and (certificate leaf[field.1.2.840.113635.100.6.1.9] exists or certificate leaf[field.1.2.840.113635.100.6.1.25.1] exists or certificate leaf[subject.OU] = \"JXF6MR68Q8\")"
    try require(SecStaticCodeCreateWithPath(url as CFURL,[],&code) == errSecSuccess && SecRequirementCreateWithString(text as CFString,[],&rule) == errSecSuccess,.context)
    guard let code,let rule else { throw EngineFailure.context }
    try require(SecStaticCodeCheckValidity(code,[],rule) == errSecSuccess && SecCodeCopySigningInformation(code,SecCSFlags(rawValue:kSecCSSigningInformation),&information) == errSecSuccess,.context)
    guard let values=information as? [String:Any],let entitlements=values[kSecCodeInfoEntitlementsDict as String] as? [String:Any],signedBoolean(entitlements["com.apple.security.app-sandbox"]),signedBoolean(entitlements["com.apple.security.inherit"]) else { throw EngineFailure.context }
    var after = stat(); try require(lstat(url.path,&after) == 0 && before.st_dev == after.st_dev && before.st_ino == after.st_ino && before.st_size == after.st_size && before.st_uid == after.st_uid && before.st_mode == after.st_mode && before.st_nlink == after.st_nlink && before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec && before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec && before.st_ctimespec.tv_sec == after.st_ctimespec.tv_sec && before.st_ctimespec.tv_nsec == after.st_ctimespec.tv_nsec,.custody)
    emit("oauth-library-ready")
}

// Imports only the already-pinned public OCI image into this app's new private
// VM namespace. Blob names, offsets and formats come from the exact manifest;
// neither an archive member path nor a caller-supplied output leaf is accepted.
// Generated alongside this source by the frozen build from the reviewed image
// catalog. Callers select an admitted digest, never a disk format or output path.
struct VendorImage {
    let digest: String
    let manifestBytes: Int
    let compressedBytes: Int64
    let diskBytes: Int64
    let diskFileBytes: Int64
    let layerCount: Int
    let configLayerBytes: Int
    let diskFormat: String
    let minHostMajor: Int
}
let legacyImageDigest = "4aaa751fa7538902d73c767f27a066fc87e83f183069da4e4b5022863abd4c77"
func vendorImage(_ digest: String?) throws -> VendorImage {
    guard let image = compiledVendorImages.first(where: { $0.digest == digest }) else { throw EngineFailure.configuration }
    try require(ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= image.minHostMajor,.configuration)
    return image
}
func imageCapacity(_ request:[String:String]) throws {
    try parentContext(); let image = try vendorImage(request["imageDigest"])
    guard let vmId = request["vmId"], let directory = request["vmDirectory"] else { throw EngineFailure.input }
    let root = try customerVmRoot()
    try require(matches(vmId,"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$") && directory == root + "/" + vmId,.custody)
    var info = stat(); try require(lstat(directory,&info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == getuid() && info.st_mode & 0o077 == 0 && URL(fileURLWithPath:directory).resolvingSymlinksInPath().path == directory,.custody)
    guard let capacity = try URL(fileURLWithPath:directory).resourceValues(forKeys:[.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage, capacity >= 0, capacity <= 9_007_199_254_740_991 else { throw EngineFailure.configuration }
    // ASIF virtual capacity is not its imported physical payload. Raw images
    // already have diskFileBytes == diskBytes; both retain the same reserve.
    let value:[String:Any] = ["kind":"aglit-mac-store-image-capacity-v1","pid":getpid(),"importantUsageBytes":capacity,"requiredBytes":image.diskFileBytes + image.compressedBytes + 10_000_000_000,"imageDigest":image.digest]
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:value,options:[.sortedKeys]) + Data([10]))
}

func fileCustodyStamp(_ value: stat) -> String {
    let modified = Int64(value.st_mtimespec.tv_sec) * 1_000_000_000 + Int64(value.st_mtimespec.tv_nsec)
    let changed = Int64(value.st_ctimespec.tv_sec) * 1_000_000_000 + Int64(value.st_ctimespec.tv_nsec)
    return [String(value.st_dev),String(value.st_ino),String(value.st_size),String(value.st_uid),String(value.st_gid),String(value.st_mode),String(value.st_nlink),String(modified),String(changed)].joined(separator:":")
}
func recoverFailedImport(_ request: [String:String]) throws {
    try parentContext(); let parent = getppid(); let image = try vendorImage(request["imageDigest"])
    guard let vmId = request["vmId"], let directory = request["vmDirectory"], let witnessHash = request["closedWitnessSha256"] else { throw EngineFailure.input }
    let root = try customerVmRoot()
    try require(matches(vmId,"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$") && matches(witnessHash,"^[a-f0-9]{64}$") && directory == root + "/" + vmId,.custody)
    var info = stat(); try require(lstat(directory,&info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == getuid() && info.st_mode & 0o077 == 0 && URL(fileURLWithPath:directory).resolvingSymlinksInPath().path == directory,.custody)
    var missing = stat(); try require(lstat(directory + "/configuration.json",&missing) != 0 && errno == ENOENT,.custody)
    let witness = try Held(directory + "/image-import-closed.json",maximum:8192), attempt = try Held(directory + "/image-import-attempt.json",maximum:8192)
    defer { close(witness.fd); close(attempt.fd) }
    let bytes = try witness.bytes(maximum:8192), intent = try attempt.bytes(maximum:8192)
    try require(digest(bytes) == witnessHash,.custody)
    guard let value = try JSONSerialization.jsonObject(with:bytes) as? [String:Any], Set(value.keys) == ["kind","vmId","pid","code","signal","passed","spawnError","stderrBytes","childClosed","directoryIdentity","attemptSha256","configurationPresent","failedFiles"], value["kind"] as? String == "aglit-mac-store-image-import-closed-v1", value["vmId"] as? String == vmId, let pid = value["pid"] as? NSNumber, CFGetTypeID(pid) != CFBooleanGetTypeID(), pid.int64Value > 1, pid.int64Value <= Int64(Int32.max), pid.doubleValue == Double(pid.int32Value), let files = value["failedFiles"] as? [String:String], Set(files.keys).isSubset(of:["disk.img","nvram.bin"]), value["attemptSha256"] as? String == digest(intent), value["directoryIdentity"] as? String == [String(info.st_dev),String(info.st_ino),String(info.st_uid),String(info.st_gid),String(info.st_mode)].joined(separator:":") else { throw EngineFailure.custody }
    try require(try JSONSerialization.data(withJSONObject:value,options:[.sortedKeys,.withoutEscapingSlashes]) + Data([10]) == bytes,.custody)
    guard let stderrCount = value["stderrBytes"] as? NSNumber, CFGetTypeID(stderrCount) != CFBooleanGetTypeID(), stderrCount.doubleValue >= 0, stderrCount.doubleValue == Double(stderrCount.int64Value) else { throw EngineFailure.custody }
    if !(value["code"] is NSNull) { guard let code = value["code"] as? NSNumber, CFGetTypeID(code) != CFBooleanGetTypeID(), code.int64Value >= 0, code.int64Value <= 255, code.doubleValue == Double(code.int64Value) else { throw EngineFailure.custody } }
    if !(value["signal"] is NSNull) { guard let signal = value["signal"] as? String, matches(signal,"^SIG[A-Z]{2,10}$") else { throw EngineFailure.custody } }
    func falseBoolean(_ key:String) -> Bool { guard let n = value[key] as? NSNumber else { return false }; return CFGetTypeID(n) == CFBooleanGetTypeID() && !n.boolValue }
    try require(signedBoolean(value["childClosed"]) && falseBoolean("passed") && falseBoolean("spawnError") && falseBoolean("configurationPresent"),.custody)
    try require(kill(pid.int32Value,0) != 0 && errno == ESRCH,.custody)
    let intentData = intent.last == 10 ? intent.dropLast() : intent
    let originalIntent: [String:String]
    if let legacy = try? frame(intentData,keys:["kind","vmId"]), legacy["kind"] == "aglit-mac-store-image-import-attempt-v1" {
        try require(image.digest == legacyImageDigest,.custody); originalIntent = legacy
    } else {
        originalIntent = try frame(intentData,keys:["kind","vmId","imageDigest"])
        try require(originalIntent["kind"] == "aglit-mac-store-image-import-attempt-v2" && originalIntent["imageDigest"] == image.digest,.custody)
    }
    try require(originalIntent["vmId"] == vmId,.custody)
    let names = try Set(FileManager.default.contentsOfDirectory(atPath:directory))
    try require(names.isSubset(of:["source","bootstrap","disk.img","nvram.bin","image-import-attempt.json","image-import-closed.json","image-import-recovery","image-import-recovery-attempt.json"]) && names.intersection(["disk.img","nvram.bin"]) == Set(files.keys),.custody)
    var held: [Held] = []; defer { for file in held { close(file.fd) } }
    for leaf in files.keys.sorted() {
        let file = try Held(directory + "/" + leaf,writable:true,maximum:leaf == "disk.img" ? image.diskFileBytes : 134_217_728)
        held.append(file); try require(fileCustodyStamp(file.original) == files[leaf] && flock(file.fd,LOCK_EX | LOCK_NB) == 0,.custody)
    }
    // Tiny exclusive history preserves both original attempts. A partial outcome
    // stays held; it is never treated as permission for another cleanup loop.
    let history = directory + "/image-import-recovery"
    if mkdir(history,0o700) != 0 { try require(errno == EEXIST,.custody) }
    var historyInfo = stat(); try require(lstat(history,&historyInfo) == 0 && historyInfo.st_mode & S_IFMT == S_IFDIR && historyInfo.st_uid == getuid() && historyInfo.st_mode & 0o077 == 0,.custody)
    let output = history + "/" + witnessHash; try require(mkdir(output,0o700) == 0,.custody)
    func write(_ leaf:String,_ data:Data) throws {
        let fd = open(output + "/" + leaf,O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW,0o600); try require(fd >= 0,.custody); defer { close(fd) }
        try data.withUnsafeBytes { raw in try require(Darwin.write(fd,raw.baseAddress,raw.count) == raw.count,.custody) }; try require(fsync(fd) == 0,.custody)
    }
    try write("attempt.json",intent); try write("closed.json",bytes)
    try parentContext(); try require(getppid() == parent,.context); try witness.unchanged(); try attempt.unchanged()
    try require(lstat(directory + "/configuration.json",&missing) != 0 && errno == ENOENT,.custody)
    var currentDirectory = stat(); try require(lstat(directory,&currentDirectory) == 0 && currentDirectory.st_dev == info.st_dev && currentDirectory.st_ino == info.st_ino && currentDirectory.st_uid == info.st_uid && currentDirectory.st_mode == info.st_mode,.custody)
    for file in held { try file.unchanged() }
    for file in held { try require(unlink(file.path) == 0,.custody) }
    try write("recovered.json",try JSONSerialization.data(withJSONObject:["kind":"aglit-mac-store-image-recovered-v1","vmId":vmId,"closedWitnessSha256":witnessHash],options:[.sortedKeys]))
    emit("image-recovered")
}

// Read one immutable OCI layer from the original parent. The exact size and
// both hashes still come from the separately admitted manifest.
func readStreamedImageLayer(_ count: Int) throws -> Data {
    var data = Data(count:count)
    try data.withUnsafeMutableBytes { (buffer:UnsafeMutableRawBufferPointer) in
        var offset = 0
        while offset < count {
            let received = Darwin.read(STDIN_FILENO,buffer.baseAddress!.advanced(by:offset),count - offset)
            if received < 0 && errno == EINTR { continue }
            try require(received > 0,.input)
            offset += received
        }
    }
    return data
}

func importVendorImage(_ request: [String:String], streamed: Bool) throws {
    try parentContext(); let image = try vendorImage(request["imageDigest"])
    guard let vmId = request["vmId"], let directory = request["vmDirectory"] else { throw EngineFailure.input }
    let root = try customerVmRoot()
    try require(directory == root + "/" + vmId && matches(vmId,"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"),.custody)
    var info = stat(); try require(URL(fileURLWithPath:directory).resolvingSymlinksInPath().path == directory && lstat(directory,&info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == getuid() && info.st_mode & 0o077 == 0,.custody)
#if AGLIT_DIRECT_DESKTOP_VM
    guard let cpuCount = Int(request["cpuCount"] ?? ""), let memoryBytes = UInt64(request["memoryBytes"] ?? ""),
          (VZVirtualMachineConfiguration.minimumAllowedCPUCount...VZVirtualMachineConfiguration.maximumAllowedCPUCount).contains(cpuCount),
          (VZVirtualMachineConfiguration.minimumAllowedMemorySize...VZVirtualMachineConfiguration.maximumAllowedMemorySize).contains(memoryBytes),
          cpuCount >= 2 && cpuCount <= 64 && memoryBytes >= 4_294_967_296 && memoryBytes <= 137_438_953_472 else { throw EngineFailure.configuration }
#else
    let cpuCount = 2, memoryBytes: UInt64 = 4_294_967_296
#endif
    let source = directory + "/source"
    var sourceInfo = stat(); try require(URL(fileURLWithPath:source).resolvingSymlinksInPath().path == source && lstat(source,&sourceInfo) == 0 && sourceInfo.st_mode & S_IFMT == S_IFDIR && sourceInfo.st_uid == getuid() && sourceInfo.st_mode & 0o077 == 0,.custody)
    let originalParent = getppid()
    func live() throws {
        try require(getppid() == originalParent,.context)
        var current = stat(), control = pollfd(fd:STDIN_FILENO,events:streamed ? 0 : Int16(POLLIN),revents:0)
        try require(lstat(directory,&current) == 0 && current.st_dev == info.st_dev && current.st_ino == info.st_ino && current.st_uid == getuid() && current.st_mode & 0o077 == 0,.custody)
        try require(poll(&control,1,0) >= 0 && control.revents == 0,.input)
    }
    let manifest = try Held(source + "/manifest.json",maximum:Int64(image.manifestBytes)); defer { close(manifest.fd) }
    let bytes = try manifest.bytes(maximum:image.manifestBytes)
    try require(bytes.count == image.manifestBytes && digest(bytes) == image.digest,.configuration)
    guard let value = try JSONSerialization.jsonObject(with:bytes) as? [String:Any], let layers = value["layers"] as? [[String:Any]], layers.count == image.layerCount else { throw EngineFailure.configuration }
    let capacity = try URL(fileURLWithPath:directory).resourceValues(forKeys:[.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage
    try require((capacity ?? 0) >= image.diskFileBytes + 10_000_000_000,.storage)
    for leaf in ["configuration.json","state.json","state.vzvmsave"] {
        var missing = stat(); try require(lstat(directory + "/" + leaf,&missing) != 0 && errno == ENOENT,.custody)
    }
    let diskPath = directory + "/disk.img", disk = open(diskPath,O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW,0o600)
    try require(disk >= 0,.custody); defer { close(disk) }
    try require(flock(disk,LOCK_EX | LOCK_NB) == 0,.custody)
    var offset: Int64 = 0; var hardware: String?; var totalCompressed: Int64 = 0
    func writeNew(_ leaf: String, _ data: Data) throws {
        let fd = open(directory + "/" + leaf,O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW,0o600)
        try require(fd >= 0,.custody); defer { close(fd) }
        try data.withUnsafeBytes { raw in
            var at = 0
            while at < raw.count { let count = Darwin.write(fd,raw.baseAddress!.advanced(by:at),raw.count-at); if count < 0 && errno == EINTR { continue }; try require(count > 0,.custody); at += count }
        }
        try require(fsync(fd) == 0,.custody)
    }
    for (index, layer) in layers.enumerated() {
        // Foundation LZ4 buffers are autoreleased; drain each layer before the next.
        try autoreleasepool {
            try live()
            guard let expected = layer["digest"] as? String, matches(expected,"^sha256:[a-f0-9]{64}$"), let count = layer["size"] as? NSNumber, CFGetTypeID(count) != CFBooleanGetTypeID(), count.int64Value > 0, count.int64Value <= 536_870_912, let type = layer["mediaType"] as? String else { throw EngineFailure.configuration }
            let blob = streamed ? nil : try Held(source + "/" + String(expected.dropFirst(7)) + ".blob",maximum:count.int64Value)
            defer { if let blob { close(blob.fd) } }
            let compressed = try blob?.bytes(maximum:count.intValue) ?? readStreamedImageLayer(count.intValue)
            try require(compressed.count == count.intValue && digest(compressed) == String(expected.dropFirst(7)),.custody); totalCompressed += count.int64Value
            if index == 0 {
                try require(type == "application/vnd.cirruslabs.tart.config.v1" && compressed.count == image.configLayerBytes,.configuration)
                guard let config = try JSONSerialization.jsonObject(with:compressed) as? [String:Any], let model = config["hardwareModel"] as? String, let data = Data(base64Encoded:model), VZMacHardwareModel(dataRepresentation:data)?.isSupported == true else { throw EngineFailure.configuration }; try require((config["diskFormat"] as? String ?? "raw") == image.diskFormat,.configuration); hardware = model
            } else if index == layers.count - 1 {
                try require(type == "application/vnd.cirruslabs.tart.nvram.v1" && compressed.count <= 134_217_728,.configuration); try writeNew("nvram.bin",compressed)
            } else {
                guard type == "application/vnd.cirruslabs.tart.disk.v2", let annotations = layer["annotations"] as? [String:String], let text = annotations["org.cirruslabs.tart.uncompressed-size"], matches(text,"^[1-9][0-9]{0,9}$"), let size = Int(text), size <= 536_870_912, let hash = annotations["org.cirruslabs.tart.uncompressed-content-digest"], matches(hash,"^sha256:[a-f0-9]{64}$") else { throw EngineFailure.configuration }
                // Foundation's public Apple LZ4 framing decoder; the compressed
                // bytes are authenticated above before any decompression occurs.
                let data = try (compressed as NSData).decompressed(using:.lz4) as Data
                try require(data.count == size && digest(data) == String(hash.dropFirst(7)) && offset + Int64(size) <= image.diskFileBytes,.custody)
                try data.withUnsafeBytes { raw in
                    var at = 0
                    while at < raw.count { let count = pwrite(disk,raw.baseAddress!.advanced(by:at),raw.count-at,off_t(offset + Int64(at))); if count < 0 && errno == EINTR { continue }; try require(count > 0,.custody); at += count }
                }; offset += Int64(size)
            }
            try blob?.unchanged(); try manifest.unchanged(); try live()
        }
    }
    if streamed { try require(try readStreamedImageLayer(1) == Data([10]),.input) }
    try live()
    try require(offset == image.diskFileBytes && totalCompressed == image.compressedBytes && fsync(disk) == 0,.configuration)
    guard let hardware else { throw EngineFailure.configuration }
    var random = [UInt8](repeating:0,count:5); try require(SecRandomCopyBytes(kSecRandomDefault,random.count,&random) == errSecSuccess,.configuration)
    let mac = ([UInt8(2)] + random).map { String(format:"%02x",$0) }.joined(separator:":")
#if AGLIT_DIRECT_DESKTOP_VM
    let displayWidth = 1920, displayHeight = 1080
#else
    let displayWidth = 1024, displayHeight = 768
#endif
    let configuration: [String:Any] = ["kind":"aglit-mac-store-vm-configuration-v2","imageDigest":image.digest,"vmId":vmId,"hardwareModel":hardware,"machineIdentifier":VZMacMachineIdentifier().dataRepresentation.base64EncodedString(),"macAddress":mac,"cpuCount":cpuCount,"memoryBytes":memoryBytes,"displayWidth":displayWidth,"displayHeight":displayHeight,"bootstrapArchiveSha256":request["bootstrapArchiveSha256"]!]
    try writeNew("configuration.json",JSONSerialization.data(withJSONObject:configuration,options:[.sortedKeys,.withoutEscapingSlashes]))
    emit("image-ready")
}

#if AGLIT_DIRECT_DESKTOP_VM
func inspectDesktopVM(_ request: [String:String]) throws {
    try parentContext()
    guard let vmId = request["vmId"], let directory = request["vmDirectory"], let expected = request["configurationSha256"] else { throw EngineFailure.input }
    let root = try customerVmRoot()
    try require(directory == root + "/" + vmId && matches(vmId,"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"),.custody)
    var info = stat()
    try require(lstat(directory,&info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == getuid() && info.st_mode & 0o077 == 0 && URL(fileURLWithPath:directory).resolvingSymlinksInPath().path == directory,.custody)
    let config = try Held(directory + "/configuration.json",maximum:16_384)
    defer { close(config.fd) }
    try require(flock(config.fd,LOCK_EX | LOCK_NB) == 0,.custody)
    let data = try config.bytes(maximum:16_384)
    try require(digest(data) == expected,.configuration)
    let disk = try Held(directory + "/disk.img",maximum:Int64.max)
    defer { close(disk.fd) }
    try require(flock(disk.fd,LOCK_EX | LOCK_NB) == 0 && disk.original.st_size > 0,.custody)
    try config.stable(); try disk.stable()
    emit("stopped")
}
#endif

final class Engine: NSObject, NSApplicationDelegate, VZVirtualMachineDelegate {
    var vm: VZVirtualMachine?; var held: [Held] = []; var directory = ""; var nonce = ""; var suspending = false
    var displayWindow: NSWindow?
    var listener: Int32 = -1; var listenerStamp: stat?; var listenerSource: DispatchSourceRead?; var signals: [DispatchSourceSignal] = []
    var configurationDigest = ""; var vmId = ""; var control = Data(); var parent: pid_t = 0; var parentTimer: Timer?
    // launch-v2: the VM keeps running when its Desktop quits, updates or crashes.
    // It stops only on an explicit control request, a guest shutdown or SIGTERM.
    var detached = false; var controlListener: Int32 = -1; var controlStamp: stat?; var controlSource: DispatchSourceRead?
    func launch(_ request: [String:String]) throws {
        try parentContext(); parent = getppid(); nonce = request["nonce"]!; detached = request["kind"] == "aglit-mac-store-engine-launch-v2"
        if detached { signal(SIGPIPE,SIG_IGN); try require(validDesktop(parent),.context) }
        directory = request["vmDirectory"]!; vmId = request["vmId"]!; configurationDigest = request["configurationSha256"]!
        let root = try customerVmRoot()
        try require(directory == root + "/" + request["vmId"]! && URL(fileURLWithPath:directory).resolvingSymlinksInPath().path == directory,.custody)
        var info = stat(); try require(lstat(directory,&info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == getuid() && info.st_mode & 0o077 == 0,.custody)
        let config = try Held(directory + "/configuration.json",maximum:16384); held.append(config)
        try require(flock(config.fd,LOCK_EX | LOCK_NB) == 0,.custody)
        let bytes = try config.bytes(maximum:16384); try require(digest(bytes) == request["configurationSha256"],.custody)
        guard let value = try JSONSerialization.jsonObject(with:bytes) as? [String:Any] else { throw EngineFailure.configuration }
        var keys: Set<String> = ["kind","vmId","hardwareModel","machineIdentifier","macAddress","cpuCount","memoryBytes","displayWidth","displayHeight","bootstrapArchiveSha256"]
        let image: VendorImage
        if value["kind"] as? String == "aglit-mac-store-vm-configuration-v1" { image = try vendorImage(legacyImageDigest) }
        else { try require(value["kind"] as? String == "aglit-mac-store-vm-configuration-v2",.configuration); keys.insert("imageDigest"); image = try vendorImage(value["imageDigest"] as? String) }
        try require(Set(value.keys) == keys && value["vmId"] as? String == request["vmId"],.configuration)
        // Canonical config bytes also reject duplicate keys and alternate encodings.
        try require(try JSONSerialization.data(withJSONObject:value,options:[.sortedKeys,.withoutEscapingSlashes]) == bytes,.configuration)
        func number(_ key: String, _ low: UInt64, _ high: UInt64) throws -> UInt64 {
            guard let n = value[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { throw EngineFailure.configuration }
            let v = n.uint64Value; try require(n.doubleValue == Double(v) && v >= low && v <= high,.configuration); return v
        }
        guard let hardware = value["hardwareModel"] as? String, let data = Data(base64Encoded:hardware), let model = VZMacHardwareModel(dataRepresentation:data), model.isSupported,
              let machine = value["machineIdentifier"] as? String, let idData = Data(base64Encoded:machine), let identifier = VZMacMachineIdentifier(dataRepresentation:idData),
              let mac = value["macAddress"] as? String, let address = VZMACAddress(string:mac), matches(mac,"^[0-9a-f]{2}(:[0-9a-f]{2}){5}$"), Int(mac.prefix(2),radix:16).map({$0 & 3 == 2}) == true else { throw EngineFailure.configuration }
        let disk = try Held(directory + "/disk.img",writable:true,maximum:1_099_511_627_776); held.append(disk)
        let auxiliary = try Held(directory + "/nvram.bin",writable:true,maximum:134_217_728); held.append(auxiliary)
        let platform = VZMacPlatformConfiguration(); platform.hardwareModel = model; platform.machineIdentifier = identifier
        platform.auxiliaryStorage = VZMacAuxiliaryStorage(contentsOf:URL(fileURLWithPath:auxiliary.path))
        let configValue = VZVirtualMachineConfiguration(); configValue.platform = platform; configValue.bootLoader = VZMacOSBootLoader()
        configValue.cpuCount = Int(try number("cpuCount",2,64)); configValue.memorySize = try number("memoryBytes",4_294_967_296,274_877_906_944)
        let graphics = VZMacGraphicsDeviceConfiguration(); graphics.displays = [VZMacGraphicsDisplayConfiguration(widthInPixels:Int(try number("displayWidth",640,4096)),heightInPixels:Int(try number("displayHeight",480,4096)),pixelsPerInch:80)]
        configValue.graphicsDevices = [graphics]; configValue.keyboards = [VZMacKeyboardConfiguration()]; configValue.pointingDevices = [VZMacTrackpadConfiguration()]
        // Expose a guest speaker for playback and guest-side loopback capture.
        // A nil sink keeps playback off the physical host. Viewer microphone
        // audio is delivered through the guest virtual cable, not the host mic.
        let sound = VZVirtioSoundDeviceConfiguration()
        sound.streams = [VZVirtioSoundDeviceOutputStreamConfiguration()]
        configValue.audioDevices = [sound]
        let storage = VZVirtioBlockDeviceConfiguration(attachment:try VZDiskImageStorageDeviceAttachment(url:URL(fileURLWithPath:disk.path),readOnly:false)); configValue.storageDevices = [storage]
        let network = VZVirtioNetworkDeviceConfiguration(); network.macAddress = address; network.attachment = VZNATNetworkDeviceAttachment(); configValue.networkDevices = [network]
        // The pinned public Tart-layout image's guest agent checks this public
        // console feature marker before starting its RPC service. Preserve that
        // image contract without a Tart host binary or clipboard attachment.
        let agentPort = VZVirtioConsolePortConfiguration(); agentPort.name = image.diskFormat == "asif" ? "tart-version-2.41.1" : "tart-version-2.32.1"
        let agentConsole = VZVirtioConsoleDeviceConfiguration(); agentConsole.ports[0] = agentPort
        configValue.consoleDevices = [agentConsole]
        configValue.socketDevices = [VZVirtioSocketDeviceConfiguration()]
        let bootstrapDirectory = directory + "/bootstrap"
        var bootstrapInfo = stat(); try require(URL(fileURLWithPath:bootstrapDirectory).resolvingSymlinksInPath().path == bootstrapDirectory && lstat(bootstrapDirectory,&bootstrapInfo) == 0 && bootstrapInfo.st_mode & S_IFMT == S_IFDIR && bootstrapInfo.st_uid == getuid() && bootstrapInfo.st_mode & 0o077 == 0,.custody)
        var bootstrapChildren = try Set(FileManager.default.contentsOfDirectory(atPath:bootstrapDirectory))
        // Finder metadata is not a bootstrap input. Its contents grant no
        // authority; retain the private parent and reject aliases/other owners.
        if bootstrapChildren.contains(".DS_Store") {
            var metadata = stat()
            try require(lstat(bootstrapDirectory + "/.DS_Store",&metadata) == 0 && metadata.st_mode & S_IFMT == S_IFREG && metadata.st_uid == getuid() && metadata.st_nlink == 1 && metadata.st_mode & 0o022 == 0,.custody)
            bootstrapChildren.remove(".DS_Store")
        }
        if bootstrapChildren == ["customer-vendor-bootstrap.zip","desktop-development"] {
            try require(try developmentParentContext(),.context)
            let developmentDirectory = bootstrapDirectory + "/desktop-development"
            var developmentInfo = stat()
            try require(URL(fileURLWithPath:developmentDirectory).resolvingSymlinksInPath().path == developmentDirectory && lstat(developmentDirectory,&developmentInfo) == 0 && developmentInfo.st_mode & S_IFMT == S_IFDIR && developmentInfo.st_uid == getuid() && developmentInfo.st_mode & 0o077 == 0,.custody)
        } else { try require(bootstrapChildren == ["customer-vendor-bootstrap.zip"],.custody) }
        let bootstrap = try Held(bootstrapDirectory + "/customer-vendor-bootstrap.zip",maximum:1_048_832); held.append(bootstrap)
        guard let expectedBootstrap = value["bootstrapArchiveSha256"] as? String else { throw EngineFailure.configuration }
        try require(matches(expectedBootstrap,"^[a-f0-9]{64}$") && digest(bootstrap.bytes(maximum:1_048_832)) == expectedBootstrap,.custody)
        let share = VZVirtioFileSystemDeviceConfiguration(tag:"com.apple.virtio-fs.automount")
        share.share = VZMultipleDirectoryShare(directories:["aglit-bootstrap":VZSharedDirectory(url:URL(fileURLWithPath:bootstrapDirectory),readOnly:true)])
        configValue.directorySharingDevices = [share]
        try configValue.validate(); for file in held { try file.stable() }
        let machineValue = VZVirtualMachine(configuration:configValue); machineValue.delegate = self; vm = machineValue
        // Retain the guest display consumer while the customer app owns its UI.
        let displayValue = VZVirtualMachineView(frame:NSRect(x:0,y:0,width:CGFloat(try number("displayWidth",640,4096)),height:CGFloat(try number("displayHeight",480,4096))))
        displayValue.automaticallyReconfiguresDisplay = false
        displayValue.virtualMachine = machineValue
#if AGLIT_DIRECT_DESKTOP_VM
        let style: NSWindow.StyleMask = [.titled,.closable,.miniaturizable,.resizable]
#else
        let style: NSWindow.StyleMask = .borderless
#endif
        let displayHost = NSWindow(contentRect:displayValue.frame,styleMask:style,backing:.buffered,defer:false)
        displayHost.isReleasedWhenClosed = false; displayHost.contentView = displayValue
        // Attach the view to a retained window without presenting a host console.
        displayWindow = displayHost
        let running = {
            // The customer app owns presentation. This helper runs the VM headlessly.
            emit("running")
            self.parentTimer = Timer.scheduledTimer(withTimeInterval:1,repeats:true) { _ in
                do { try config.unchanged(); try bootstrap.unchanged(); if !self.detached && getppid() != self.parent { self.suspend() } }
                catch { emit("failed",.custody); self.suspend() }
            }
            self.observeControl()
            for code in [SIGTERM,SIGINT] { signal(code,SIG_IGN); let source = DispatchSource.makeSignalSource(signal:code,queue:.main); source.setEventHandler { self.suspend() }; source.resume(); self.signals.append(source) }
            do { try self.startAgentListener(); if self.detached { try self.startControlListener() } } catch { emit("failed",.custody) }
        }
        let savedPath = directory + "/state.vzvmsave"
        // A suspend writes the saved state before committing state.json. If the
        // engine was killed between the two, the save was never committed and the
        // disk is still authoritative, so discard it and cold-start visibly.
        var uncommitted = stat()
        if lstat(savedPath,&uncommitted) == 0 && !FileManager.default.fileExists(atPath:directory + "/state.json") {
            try require(uncommitted.st_mode & S_IFMT == S_IFREG && uncommitted.st_uid == getuid() && unlink(savedPath) == 0,.custody)
            note(directory,"discarded uncommitted saved state (no state.json); cold-starting from disk")
        }
        if FileManager.default.fileExists(atPath:savedPath) {
            let metadata = try Held(directory + "/state.json",maximum:8192); defer { close(metadata.fd) }
            let saved = try frame(metadata.bytes(maximum:8192),keys:["kind","vmId","configurationSha256","stateSha256"])
            try require(saved["kind"] == "aglit-mac-store-saved-state-v1" && saved["vmId"] == vmId && saved["configurationSha256"] == configurationDigest,.custody)
            let state = try Held(savedPath,maximum:274_877_906_944); held.append(state)
            try require(try streamDigest(state) == saved["stateSha256"],.custody)
            emit("restoring")
            machineValue.restoreMachineStateFrom(url:URL(fileURLWithPath:savedPath)) { error in
                guard error == nil else { self.vm = nil; emit("failed",.start); NSApp.terminate(nil); return }
                machineValue.resume { result in
                    do {
                        guard case .success = result else { throw EngineFailure.start }
                        try state.stable(); try require(unlink(savedPath) == 0 && unlink(self.directory + "/state.json") == 0,.custody)
                        running()
                    } catch { emit("failed",.start); self.suspend() }
                }
            }
        } else {
            try require(!FileManager.default.fileExists(atPath:directory + "/state.json"),.custody)
            emit("starting")
            machineValue.start { result in
                switch result { case .success: running()
                case .failure: self.vm = nil; emit("failed",.start); NSApp.terminate(nil) }
            }
        }
    }
    func suspend() {
        guard !suspending, let vm else { return }; suspending = true
        vm.pause { result in
            guard case .success = result else { self.suspending = false; emit("failed",.suspend); return }
            let path = self.directory + "/state.vzvmsave"
            guard !FileManager.default.fileExists(atPath:path) else { self.suspending = false; emit("failed",.suspend); return }
            vm.saveMachineStateTo(url:URL(fileURLWithPath:path)) { error in
                do {
                    try require(error == nil,.suspend)
                    let state = try Held(path,maximum:274_877_906_944); defer { close(state.fd) }
                    let value = ["kind":"aglit-mac-store-saved-state-v1","vmId":self.vmId,"configurationSha256":self.configurationDigest,"stateSha256":try streamDigest(state)]
                    let bytes = try JSONSerialization.data(withJSONObject:value,options:[.sortedKeys])
                    let fd = open(self.directory + "/state.json",O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW,0o600)
                    try require(fd >= 0,.custody); defer { close(fd) }
                    try bytes.withUnsafeBytes { raw in try require(write(fd,raw.baseAddress,bytes.count) == bytes.count && fsync(fd) == 0,.custody) }
                    try self.closeListener(); emit("suspended"); self.vm = nil; NSApp.terminate(nil)
                } catch { self.suspending = false; emit("failed",.suspend) }
            }
        }
    }
    func startAgentListener() throws {
        // Relative socket names avoid the Darwin Unix path bound, with cwd fixed
        // inside this private VM process, never the Electron main process.
        try require(FileManager.default.changeCurrentDirectoryPath(directory),.custody)
        var existing = stat()
        if lstat("agent.sock",&existing) == 0 {
            // Only remove our own private socket that nothing is listening on.
            try require(existing.st_mode & S_IFMT == S_IFSOCK && existing.st_uid == getuid() && existing.st_mode & 0o077 == 0,.custody)
            let probe = socket(AF_UNIX,SOCK_STREAM,0); try require(probe >= 0,.custody)
            var probeAddress = agentAddress()
            let connected = withUnsafePointer(to:&probeAddress) { $0.withMemoryRebound(to:sockaddr.self,capacity:1) { Darwin.connect(probe,$0,socklen_t(MemoryLayout<sockaddr_un>.size)) } }
            let refused = connected != 0 && errno == ECONNREFUSED; close(probe)
            try require(refused && unlink("agent.sock") == 0,.custody)
            note(directory,"removed stale agent socket left by a previous engine")
        } else { try require(errno == ENOENT,.custody) }
        let fd = socket(AF_UNIX,SOCK_STREAM,0); try require(fd >= 0,.custody)
        var address = agentAddress()
        let result = withUnsafePointer(to:&address) { $0.withMemoryRebound(to:sockaddr.self,capacity:1) { Darwin.bind(fd,$0,socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        guard result == 0 && listen(fd,4) == 0 else { close(fd); throw EngineFailure.custody }
        listener = fd
        var saved = stat(); try require(lstat("agent.sock",&saved) == 0 && saved.st_mode & S_IFMT == S_IFSOCK && saved.st_uid == getuid(),.custody); listenerStamp = saved
        try require(fcntl(fd,F_SETFL,fcntl(fd,F_GETFL) | O_NONBLOCK) == 0,.custody)
        let source = DispatchSource.makeReadSource(fileDescriptor:fd,queue:.main)
        source.setCancelHandler { close(fd) }
        source.setEventHandler {
            guard self.listener == fd, self.vm?.state == .running else { return }
            let client = accept(fd,nil,nil); if client < 0 { return }
            DispatchQueue.global().async {
                do {
                    let pid = try peerPid(client); let peerParent = try processParent(pid)
                    try require(peerParent == self.parent || (self.detached && validDesktop(peerParent)),.context)
                    try sameEngine(pid)
                    let header = try frame(readFrame(client),keys:["kind","nonce","vmId","configurationSha256"])
                    try require(header["kind"] == "aglit-mac-store-agent-relay-v1" && header["nonce"] == self.nonce && header["vmId"] == self.vmId && header["configurationSha256"] == self.configurationDigest,.context)
                    DispatchQueue.main.async {
                        guard self.listener == fd, self.vm?.state == .running, let device = self.vm?.socketDevices.first as? VZVirtioSocketDevice else { close(client); return }
                        device.connect(toPort:8080) { result in
                            switch result {
                            case .success(let connection): DispatchQueue.global().async { defer { close(client); withExtendedLifetime(connection) {} }; relay(client,connection.fileDescriptor) }
                            case .failure: close(client)
                            }
                        }
                    }
                } catch { close(client) }
            }
        }
        listenerSource = source; source.resume()
    }
    func startControlListener() throws {
        // cwd is this VM directory (startAgentListener). Attached Desktops send
        // status, watch, view or suspend; each peer must be a signed Desktop.
        var existing = stat()
        if lstat("engine-control.sock",&existing) == 0 {
            try require(existing.st_mode & S_IFMT == S_IFSOCK && existing.st_uid == getuid() && existing.st_mode & 0o077 == 0 && unlink("engine-control.sock") == 0,.custody)
        } else { try require(errno == ENOENT,.custody) }
        let fd = socket(AF_UNIX,SOCK_STREAM,0); try require(fd >= 0,.custody)
        var address = unixAddress("engine-control.sock")
        let result = withUnsafePointer(to:&address) { $0.withMemoryRebound(to:sockaddr.self,capacity:1) { Darwin.bind(fd,$0,socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        guard result == 0 && listen(fd,8) == 0 else { close(fd); throw EngineFailure.custody }
        controlListener = fd
        var saved = stat(); try require(lstat("engine-control.sock",&saved) == 0 && saved.st_mode & S_IFMT == S_IFSOCK && saved.st_uid == getuid(),.custody); controlStamp = saved
        try require(fcntl(fd,F_SETFL,fcntl(fd,F_GETFL) | O_NONBLOCK) == 0,.custody)
        let source = DispatchSource.makeReadSource(fileDescriptor:fd,queue:.main)
        source.setCancelHandler { close(fd) }
        source.setEventHandler {
            guard self.controlListener == fd else { return }
            let client = accept(fd,nil,nil); if client < 0 { return }
            DispatchQueue.global().async {
                do {
                    // The peer is a --control copy of this exact engine started by a signed Desktop.
                    let pid = try peerPid(client); try require(validDesktop(try processParent(pid)),.context); try sameEngine(pid)
                    let request = try frame(readFrame(client),keys:["kind","nonce","action"])
                    try require(request["kind"] == "aglit-mac-store-engine-control-v2" && request["nonce"] == self.nonce,.context)
                    DispatchQueue.main.async { self.serveControl(client,request["action"]!) }
                } catch { close(client) }
            }
        }
        controlSource = source; source.resume()
    }
    func serveControl(_ client: Int32, _ action: String) {
        guard controlListener >= 0, let status = engineEvent(lastEnginePhase) else { close(client); return }
        switch action {
        case "status": _ = writeAll(client,status); close(client)
        case "watch":
            guard writeAll(client,status), fcntl(client,F_SETFL,fcntl(client,F_GETFL) | O_NONBLOCK) == 0 else { close(client); return }
            engineWatchers.append(client)
        case "suspend": close(client); suspend()
#if AGLIT_DIRECT_DESKTOP_VM
        case "view":
            close(client)
            guard !suspending, vm?.state == .running, let window = displayWindow, NSApp.setActivationPolicy(.regular) else { emit("view-unavailable"); return }
            window.title = "Aglit Mini Computer"; window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps:true)
            emit(window.isVisible ? "view-ready" : "view-unavailable")
#endif
        default: close(client)
        }
    }
    func closeControlListener() {
        guard controlListener >= 0 else { return }; controlListener = -1; controlSource?.cancel(); controlSource = nil
        var current = stat()
        if let saved = controlStamp, lstat(directory + "/engine-control.sock",&current) == 0, current.st_dev == saved.st_dev, current.st_ino == saved.st_ino { unlink(directory + "/engine-control.sock") }
        controlStamp = nil
    }
    func closeListener() throws {
        closeControlListener()
        guard listener >= 0 else { return }; listener = -1; listenerSource?.cancel(); listenerSource = nil
        guard let saved = listenerStamp else { throw EngineFailure.custody }
        var current = stat(); try require(lstat(directory + "/agent.sock",&current) == 0 && current.st_dev == saved.st_dev && current.st_ino == saved.st_ino && current.st_mode & S_IFMT == S_IFSOCK && current.st_uid == getuid() && unlink(directory + "/agent.sock") == 0,.custody)
        listenerStamp = nil
    }
    func observeControl() {
        FileHandle.standardInput.readabilityHandler = { file in
            let bytes = file.availableData
            DispatchQueue.main.async {
                // A detached engine outlives the Desktop that launched it.
                if bytes.isEmpty { file.readabilityHandler = nil; if !self.detached { self.suspend() }; return }
                self.control.append(bytes)
                if self.control.count > 8192 { file.readabilityHandler = nil; emit("refused",.input); return }
                while let end = self.control.firstIndex(of:10) {
                    let packet = self.control.prefix(upTo:end); self.control.removeSubrange(...end)
                    do {
                        let value = try frame(Data(packet),keys:["kind","nonce","action"])
                        try require(value["kind"] == "aglit-mac-store-engine-control-v1" && value["nonce"] == self.nonce)
                        try parentContext(); try require(getppid() == self.parent,.context)
#if AGLIT_DIRECT_DESKTOP_VM
                        if value["action"] == "view" {
                            guard !self.suspending, self.vm?.state == .running, let window = self.displayWindow,
                                  NSApp.setActivationPolicy(.regular) else { emit("view-unavailable"); continue }
                            window.title = "Aglit Mini Computer"
                            window.makeKeyAndOrderFront(nil)
                            NSApp.activate(ignoringOtherApps:true)
                            emit(window.isVisible ? "view-ready" : "view-unavailable")
                            continue
                        }
#endif
                        try require(value["action"] == "suspend")
                        self.suspend()
                    } catch { emit("refused",error as? EngineFailure ?? .input) }
                }
            }
        }
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply { if vm != nil { suspend(); return .terminateCancel }; return .terminateNow }
    func guestDidStop(_ virtualMachine: VZVirtualMachine) { do { try closeListener(); vm = nil; emit("stopped"); NSApp.terminate(nil) } catch { emit("failed",.custody) } }
    deinit { listenerSource?.cancel(); for file in held { close(file.fd) } }
}

@main struct Main {
    static func main() {
        umask(0o077)
        if CommandLine.arguments == [CommandLine.arguments[0],"--version"] { print("aglit-public-vz-engine 1"); return }
        do {
            guard CommandLine.arguments.count == 2 else { throw EngineFailure.input }
            if CommandLine.arguments[1] == "--context" { try parentContext(); emit("context-ready"); return }
            if CommandLine.arguments[1] == "--verify-oauth-library" { try verifyOAuthLibrary(); return }
            if CommandLine.arguments[1] == "--image-capacity" {
                let request = try frame(input(),keys:["kind","vmId","vmDirectory","imageDigest"])
                try require(request["kind"] == "aglit-mac-store-image-capacity-request-v1")
                try imageCapacity(request); return
            }
            if CommandLine.arguments[1] == "--recover-import" {
                let request = try frame(input(),keys:["kind","vmId","vmDirectory","imageDigest","closedWitnessSha256"])
                try require(request["kind"] == "aglit-mac-store-image-recovery-v1")
                try recoverFailedImport(request); return
            }
            let streamed = CommandLine.arguments[1] == "--import-streamed-image"
            if CommandLine.arguments[1] == "--import-image" || streamed {
                var keys: Set<String> = ["kind","vmId","vmDirectory","imageDigest","bootstrapArchiveSha256"]
#if AGLIT_DIRECT_DESKTOP_VM
                keys.formUnion(["cpuCount","memoryBytes"])
#else
                try require(!streamed)
#endif
                let request = try frame(input(),keys:keys)
                try require(request["kind"] == "aglit-mac-store-image-import-v1" && matches(request["bootstrapArchiveSha256"]!,"^[a-f0-9]{64}$"))
                try importVendorImage(request,streamed:streamed); return
            }
#if AGLIT_DIRECT_DESKTOP_VM
            if CommandLine.arguments[1] == "--inspect" {
                let request = try frame(input(),keys:["kind","vmId","vmDirectory","configurationSha256"])
                try require(request["kind"] == "aglit-desktop-mac-vm-inspect-v1")
                try inspectDesktopVM(request); return
            }
#endif
            if CommandLine.arguments[1] == "--control" {
                let request = try frame(input(),keys:["kind","nonce","vmId","vmDirectory","configurationSha256","enginePid","action"])
                try require(request["kind"] == "aglit-mac-store-engine-control-request-v2" && matches(request["nonce"]!,"^[a-f0-9]{64}$") && matches(request["vmId"]!,"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"))
                signal(SIGPIPE,SIG_IGN); try controlEngine(request); return
            }
            let connecting = CommandLine.arguments[1] == "--connect"
            try require(connecting || CommandLine.arguments[1] == "--run")
            var keys: Set<String> = ["kind","nonce","vmId","vmDirectory","configurationSha256"]; if connecting { keys.insert("enginePid") }
            let request = try frame(input(),keys:keys)
            try require((connecting ? request["kind"] == "aglit-mac-store-engine-connect-v1" : ["aglit-mac-store-engine-launch-v1","aglit-mac-store-engine-launch-v2"].contains(request["kind"])) && matches(request["nonce"]!,"^[a-f0-9]{64}$") && matches(request["configurationSha256"]!,"^[a-f0-9]{64}$") && matches(request["vmId"]!,"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"))
            if connecting { try connectAgent(request); return }
            let engine = Engine(); let app = NSApplication.shared; app.setActivationPolicy(.prohibited); app.delegate = engine
            try engine.launch(request); withExtendedLifetime(engine) { app.run() }
        } catch { emit("refused",error as? EngineFailure ?? .configuration); exit(1) }
    }
}
