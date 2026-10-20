// Atomic ownership of one fixed Tart child. Public launch material only; no
// credential, shell, process-name lookup, recovery/adoption or general executor.
import Foundation
import Darwin
import Security
import CryptoKit
@_silgen_name("csops") private func kernelCodeStatus(_ pid:Int32,_ operation:UInt32,_ address:UnsafeMutableRawPointer?,_ size:Int)->Int32

enum LifetimeDiagnosticPhase: String {
    case process_admission = "process-admission"
    case parent_process = "parent-process"
    case bundle_path = "bundle-path"
    case parent_publisher = "parent-publisher"
    case helper_publisher = "helper-publisher"
    case private_pipes = "private-pipes"
    case nonblocking_pipes = "nonblocking-pipes"
    case event_queue = "event-queue"
    case launch_frame = "launch-frame"
    case launch_fields = "launch-fields"
    case clone_layout = "clone-layout"
    case clone_directories = "clone-directories"
    case config_file = "config-file"
    case tart_file = "tart-file"
    case input_digests = "input-digests"
    case tart_publisher = "tart-publisher"
    case parent_custody = "parent-custody"
    case config_stability = "config-stability"
    case tart_stability = "tart-stability"
    case directory_stability = "directory-stability"
    case parent_events = "parent-events"
    case input_custody = "input-custody"
    case process_group = "process-group"
    case config_unlocked = "config-unlocked"
    case child_spawn_actions = "child-spawn-actions"
    case child_spawn_attributes = "child-spawn-attributes"
    case child_spawn = "child-spawn"
    case child_owner = "child-owner"
    case child_live = "child-live"
    case child_path = "child-path"
    case child_publisher = "child-publisher"
    case config_lock_deadline = "config-lock-deadline"
    case config_child_descriptor = "config-child-descriptor"
    case config_lock_proof = "config-lock-proof"
    case admission_frame = "admission-frame"
    case child_exit = "child-exit"
    case lease_deadline = "lease-deadline"
    case lease_input = "lease-input"
    case lease_frame = "lease-frame"
    case owned_child_cleanup = "owned-child-cleanup"
}
nonisolated(unsafe) var lifetimeDiagnosticPhase: LifetimeDiagnosticPhase = .process_admission
func emitLifetimeDiagnostic(_ phase: LifetimeDiagnosticPhase) {
    // The only stderr payload is authored enum data, never native/request text.
    let value = "{\"kind\":\"aglit-customer-tart-lifetime-diagnostic-v1\",\"phase\":\"" + phase.rawValue + "\",\"errorClass\":\"guard\"}\n"
    let bytes = Array(value.utf8); _ = bytes.withUnsafeBytes { write(STDERR_FILENO, $0.baseAddress!, $0.count) }
}
enum LifetimeRejected: Error { case unavailable(LifetimeDiagnosticPhase) }
func rejectedLifetime() -> LifetimeRejected { .unavailable(lifetimeDiagnosticPhase) }
func need(_ value: @autoclosure () throws -> Bool) throws { if try !value() { throw rejectedLifetime() } }
func matches(_ value: String, _ pattern: String) -> Bool { value.range(of: pattern, options: .regularExpression) != nil }
func now() -> Double { ProcessInfo.processInfo.systemUptime }
let appRule = "anchor apple generic and certificate leaf[subject.OU] = \"8DVJD3J343\" and certificate leaf[subject.CN] = \"Developer ID Application: Aglit AI, Inc. (8DVJD3J343)\""
let tartRule = "identifier \"com.github.cirruslabs.tart\" and anchor apple generic and certificate leaf[subject.OU] = \"9M2P8L4D89\""
let tartBytes: Int64 = 72771024
let tartHash = "05b65d5c14e8b41e8e44b6d9fd1278de4bedbc8b735d9b99f3c748f76f75862d"
struct NativeProcess: Equatable {
    let pid: Int32; let parent: UInt32; let uid: UInt32; let seconds: UInt64; let micros: UInt64
    init(_ pid: Int32) throws {
        var info = proc_bsdinfo()
        try need(pid > 0 && proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size)) == MemoryLayout<proc_bsdinfo>.size && info.pbi_pid == UInt32(pid) && info.pbi_status != 5)
        self.pid = pid; parent = info.pbi_ppid; uid = info.pbi_uid; seconds = info.pbi_start_tvsec; micros = info.pbi_start_tvusec
    }
}
func processPath(_ pid: Int32) throws -> String {
    var bytes = [CChar](repeating: 0, count: 4096)
    try need(proc_pidpath(pid, &bytes, UInt32(bytes.count)) > 0)
    return String(cString: bytes)
}
// The Electron executable CDHash can be identical across Host releases. Bind
// the actual executable mapping's vnode too, so an old loaded image cannot
// borrow a newly replaced path and its sealed entry metadata.
func executableMappings(_ pid:Int32) throws -> [(String,UInt32,UInt64)] {
    var cursor:UInt64=0;var found:[(String,UInt32,UInt64)]=[]
    for _ in 0..<256 {
        var region=proc_regionwithpathinfo()
        let count=proc_pidinfo(pid,PROC_PIDREGIONPATHINFO,cursor,&region,Int32(MemoryLayout<proc_regionwithpathinfo>.size))
        if count==0{break};try need(count==MemoryLayout<proc_regionwithpathinfo>.size)
        let next=region.prp_prinfo.pri_address+region.prp_prinfo.pri_size;try need(next>cursor)
        if region.prp_prinfo.pri_protection & UInt32(VM_PROT_EXECUTE) != 0 {
            let name=withUnsafePointer(to:&region.prp_vip.vip_path){$0.withMemoryRebound(to:CChar.self,capacity:Int(MAXPATHLEN)){String(cString:$0)}}
            if !name.isEmpty{found.append((name,region.prp_vip.vip_vi.vi_stat.vst_dev,region.prp_vip.vip_vi.vi_stat.vst_ino))}
        }
        cursor=next
    }
    return found
}
func originalGuardianImage(_ pid:Int32) throws -> String {
    let images=try executableMappings(pid).map{$0.0}.filter{$0.hasSuffix("/Contents/Resources/customer-tart-lifetime")}
    try need(Set(images).count==1);return images[0]
}

func publisher(_ file: String, rule: String, noEntitlements: Bool, pid: Int32? = nil) throws {
    var requirement: SecRequirement?; var code: SecStaticCode?; var information: CFDictionary?
    try need(SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess)
    if let pid {
        var running: SecCode?
        try need(SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: NSNumber(value: pid)] as CFDictionary, [], &running) == errSecSuccess && SecCodeCheckValidity(running!, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess && SecCodeCopyStaticCode(running!, [], &code) == errSecSuccess)
    } else {
        try need(SecStaticCodeCreateWithPath(URL(fileURLWithPath: file) as CFURL, [], &code) == errSecSuccess)
    }
    if let pid {
        var image=stat();try need(lstat(file,&image)==0 && image.st_mode & S_IFMT == S_IFREG && executableMappings(pid).contains{$0.0==file && $0.1==UInt32(bitPattern:image.st_dev) && $0.2==image.st_ino})
        // A replaced path is not proof of the image actually loaded by this PID.
        var disk: SecStaticCode?; var diskInfo: CFDictionary?
        try need(SecStaticCodeCreateWithPath(URL(fileURLWithPath:file) as CFURL,[],&disk) == errSecSuccess && SecStaticCodeCheckValidity(disk!,SecCSFlags(rawValue:kSecCSStrictValidate | kSecCSCheckAllArchitectures),requirement) == errSecSuccess && SecCodeCopySigningInformation(disk!,SecCSFlags(rawValue:kSecCSSigningInformation),&diskInfo) == errSecSuccess)
        guard let named = (diskInfo! as NSDictionary)[kSecCodeInfoUnique] as? Data else {throw rejectedLifetime()}
        var loaded = [UInt8](repeating:0,count:20)
        try need(kernelCodeStatus(pid,5,&loaded,loaded.count) == 0 && named == Data(loaded))
    }
    try need(SecStaticCodeCheckValidity(code!, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures), requirement) == errSecSuccess && SecCodeCopySigningInformation(code!, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess)
    if rule == appRule {
        try need(((information! as NSDictionary)[kSecCodeInfoFlags] as? NSNumber).map { $0.uint32Value & 0x10000 != 0 } == true)
    }
    if noEntitlements { try need((((information! as NSDictionary)[kSecCodeInfoEntitlementsDict] as? NSDictionary)?.count ?? 0) == 0) }
}
func canonical(_ name: String) throws -> String {
    guard let pointer = realpath(name, nil) else { throw rejectedLifetime() }
    defer { free(pointer) }; let actual = String(cString: pointer); try need(actual == name); return actual
}
func same(_ a: stat, _ b: stat) -> Bool {
    a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_uid == b.st_uid && a.st_mode == b.st_mode && a.st_nlink == b.st_nlink && a.st_size == b.st_size && a.st_mtimespec.tv_sec == b.st_mtimespec.tv_sec && a.st_mtimespec.tv_nsec == b.st_mtimespec.tv_nsec && a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec && a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec
}
func sameDirectory(_ a: stat, _ b: stat) -> Bool { a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_uid == b.st_uid && a.st_mode == b.st_mode }
func regular(_ name: String, maximum: Int64, privateFile: Bool) throws -> (Int32, stat) {
    _ = try canonical(name); let fd = open(name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC); try need(fd >= 0)
    do {
        var info = stat(); try need(fstat(fd, &info) == 0 && info.st_mode & S_IFMT == S_IFREG && info.st_nlink == 1 && info.st_size > 0 && info.st_size <= maximum)
        try need(!privateFile || (info.st_uid == getuid() && info.st_mode & 0o077 == 0))
        return (fd, info)
    } catch { close(fd); throw error }
}
func stable(_ fd: Int32, _ name: String, _ original: stat) throws {
    var held = stat(); var named = stat()
    try need(fstat(fd, &held) == 0 && lstat(name, &named) == 0 && same(original, held) && same(original, named))
}
// Tart/OS metadata may update ctime without changing this fixed configuration.
// Admit that only after our child starts, with exact held bytes and all other
// identity/content stamps pinned. Ctime must remain stable during each read.
func stableConfiguration(_ fd: Int32, _ name: String, _ original: stat, _ expectedHash: String) throws -> stat {
    func sameRead(_ a: stat, _ b: stat) -> Bool { same(a, b) && a.st_gid == b.st_gid && a.st_flags == b.st_flags }
    var before = stat(); var named = stat(); var after = stat(); var final = stat()
    try need(fstat(fd, &before) == 0 && lstat(name, &named) == 0)
    var baseline = original; baseline.st_ctimespec = before.st_ctimespec
    try need(sameRead(baseline, before) && sameRead(before, named))
    try need(hash(fd, maximum: 65536) == expectedHash)
    try need(fstat(fd, &after) == 0 && lstat(name, &final) == 0 && sameRead(before, after) && sameRead(before, final))
    return after
}
func hash(_ fd: Int32, maximum: Int64) throws -> String {
    var digest = SHA256(); var offset: Int64 = 0; var bytes = [UInt8](repeating: 0, count: 65536)
    while true {
        let count = bytes.withUnsafeMutableBytes { pread(fd, $0.baseAddress!, $0.count, off_t(offset)) }
        if count < 0 && errno == EINTR { continue }; try need(count >= 0)
        if count == 0 { break }; offset += Int64(count); try need(offset <= maximum)
        digest.update(data: Data(bytes.prefix(count)))
    }
    return digest.finalize().map { String(format: "%02x", $0) }.joined()
}
func directory(_ name: String) throws -> stat {
    _ = try canonical(name); var info = stat()
    try need(lstat(name, &info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == getuid() && info.st_mode & 0o077 == 0)
    return info
}
func privatePipe(_ fd: Int32, parent: Int32) throws {
    var info = stat(); var peer: pid_t = 0; var length = socklen_t(MemoryLayout<pid_t>.size); var uid: uid_t = 0; var gid: gid_t = 0
    try need(fstat(fd, &info) == 0 && info.st_mode & S_IFMT == S_IFSOCK && isatty(fd) == 0 && getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &peer, &length) == 0 && peer == parent && getpeereid(fd, &uid, &gid) == 0 && uid == getuid())
}
func nonblocking(_ fd: Int32) throws {
    let flags = fcntl(fd, F_GETFL)
    try need(flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0 && fcntl(fd, F_SETFD, FD_CLOEXEC) == 0)
}
func exclusiveLock(_ fd: Int32, owner: pid_t? = nil) throws -> Bool {
    // Query the intended write range, rejecting read as well as write conflicts before launch.
    var lock = flock(l_start: 0, l_len: 0, l_pid: 0, l_type: Int16(F_WRLCK), l_whence: Int16(SEEK_SET))
    try need(fcntl(fd, F_GETLK, &lock) == 0)
    if lock.l_type == Int16(F_UNLCK) { return false }
    // Pinned Tart 2.32.1 VMDirectory.lock() uses PIDLock: O_RDWR and
    // fcntl(F_SETLK, F_WRLCK), not the storage-home FileLock/flock API.
    // The kernel-reported owner must be our actual unreaped child; a foreign
    // PID, fileglob-owned flock (-1), partial range or shared lock is rejected.
    try need(lock.l_type == Int16(F_WRLCK) && lock.l_whence == Int16(SEEK_SET) && lock.l_start == 0 && lock.l_len == 0 && lock.l_pid > 0)
    if let owner { try need(lock.l_pid == owner) }
    return true
}
func groupSettled() throws {
    var pids = [pid_t](repeating: 0, count: 128)
    let count = pids.withUnsafeMutableBytes { proc_listpids(UInt32(PROC_PGRP_ONLY), UInt32(getpgrp()), $0.baseAddress, Int32($0.count)) }
    try need(count > 0 && Int(count) < MemoryLayout<pid_t>.size * pids.count && Int(count) % MemoryLayout<pid_t>.size == 0)
    try need(Set(pids.prefix(Int(count) / MemoryLayout<pid_t>.size).filter { $0 > 0 }) == [getpid()])
}
func object(_ data: Data, keys: Set<String>) throws -> [String: Any] {
    try need(data.count > 0 && data.count <= 8192)
    // These two private frames contain only flat strings. Decode each key
    // before uniqueness checks, including escaped spellings of the same key.
    let bytes = [UInt8](data); var at = 0; var result: [String: Any] = [:]
    func space() { while at < bytes.count && [9, 10, 13, 32].contains(bytes[at]) { at += 1 } }
    func string() throws -> String {
        try need(at < bytes.count && bytes[at] == 34)
        let start = at; at += 1; var escaped = false
        while at < bytes.count {
            let byte = bytes[at]; at += 1
            if byte == 34 && !escaped {
                guard let value = try JSONSerialization.jsonObject(with: Data(bytes[start..<at]), options: [.fragmentsAllowed]) as? String else { throw rejectedLifetime() }
                return value
            }
            try need(byte >= 32); escaped = byte == 92 && !escaped
        }
        throw rejectedLifetime()
    }
    space(); try need(at < bytes.count && bytes[at] == 123); at += 1
    while true {
        space(); let key = try string(); space()
        try need(keys.contains(key) && result[key] == nil && at < bytes.count && bytes[at] == 58); at += 1
        space(); result[key] = try string(); space(); try need(at < bytes.count)
        let next = bytes[at]; at += 1
        if next == 125 { break }; try need(next == 44)
    }
    space(); try need(at == bytes.count && Set(result.keys) == keys); return result
}
func line(_ fd: Int32, until: Double, live: () throws -> Void) throws -> Data {
    var bytes = Data()
    while now() < until {
        try live(); var waiting = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        let ready = poll(&waiting, 1, 100); if ready < 0 && errno == EINTR { continue }; try need(ready >= 0 && waiting.revents & Int16(POLLERR | POLLNVAL) == 0)
        if ready == 0 { continue }; try need(waiting.revents & Int16(POLLIN | POLLHUP) != 0)
        var byte: UInt8 = 0; let count = read(fd, &byte, 1)
        if count < 0 && errno == EINTR { continue }; try need(count == 1)
        if byte == 10 { return bytes }; bytes.append(byte); try need(bytes.count <= 8192)
    }
    throw rejectedLifetime()
}
func writePublic(_ fd: Int32, _ value: [String: Any], until: Double) throws {
    var data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]); data.append(10); var at = 0
    while at < data.count && now() < until {
        let count = data.withUnsafeBytes { write(fd, $0.baseAddress!.advanced(by: at), data.count - at) }
        if count < 0 && (errno == EINTR || errno == EAGAIN) { var waiting = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0); _ = poll(&waiting, 1, 100); continue }
        try need(count > 0); at += count
    }
    try need(at == data.count)
}
// Fixed update continuation only. These public paths are discovery, never
// authority: both ends check kernel peers, signed loaded images and live custody.
func occurrence(_ a: NativeProcess, _ b: NativeProcess) -> Bool {
    a.pid == b.pid && a.uid == b.uid && a.seconds == b.seconds && a.micros == b.micros
}
func descriptorPath(_ fd: Int32) throws -> String {
    var bytes = [CChar](repeating: 0, count: Int(MAXPATHLEN))
    try need(fcntl(fd, F_GETPATH, &bytes) == 0)
    return try canonical(String(cString: bytes))
}
func retainedPath(_ fd: Int32, original: String, bundle: String, stamp: stat) throws -> String {
    let actual = try descriptorPath(fd)
    if actual != original {
        try need(original.hasPrefix(bundle + "/"))
        let suffix = String(original.dropFirst(bundle.count))
        try need(actual.hasSuffix("/previous.app" + suffix))
        let oldBundle = String(actual.dropLast(suffix.count))
        let stage = URL(fileURLWithPath: oldBundle).deletingLastPathComponent().path
        try need(URL(fileURLWithPath: stage).deletingLastPathComponent().path == URL(fileURLWithPath: bundle).deletingLastPathComponent().path && URL(fileURLWithPath: stage).lastPathComponent.hasPrefix(".aglit-host-install."))
        _ = try directory(stage)
    }
    try stable(fd, actual, stamp); return actual
}
func readHeld(_ fd: Int32, maximum: Int) throws -> Data {
    var info = stat(); try need(fstat(fd, &info) == 0 && info.st_size > 0 && info.st_size <= maximum)
    var bytes = Data(count: Int(info.st_size))
    let count = bytes.withUnsafeMutableBytes { pread(fd, $0.baseAddress!, $0.count, 0) }
    try need(count == bytes.count); return bytes
}
func hostEntry(_ bundle: String) throws -> (String, String) {
    try publisher(bundle, rule: appRule, noEntitlements: false)
    let (fd, stamp) = try regular(bundle + "/Contents/Resources/customer-host-entry.json", maximum: 16384, privateFile: false)
    defer { close(fd) }
    let data = try readHeld(fd, maximum: 16384)
    guard let value = try JSONSerialization.jsonObject(with: data) as? [String: Any], let source = value["sourceCommit"] as? String, let version = value["version"] as? String else { throw rejectedLifetime() }
    try need(value["kind"] as? String == "aglit-customer-controller-entry-v1" && matches(source, "^[0-9a-f]{40}$") && matches(version, "^[0-9]+\\.[0-9]+\\.[0-9]+$") && value["buildFlavor"] == nil)
    try stable(fd, bundle + "/Contents/Resources/customer-host-entry.json", stamp)
    return (source, version)
}
func peer(_ fd: Int32) throws -> NativeProcess {
    var pid: pid_t = 0; var size = socklen_t(MemoryLayout<pid_t>.size); var uid: uid_t = 0; var gid: gid_t = 0
    try need(getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0 && getpeereid(fd, &uid, &gid) == 0 && uid == getuid())
    let value = try NativeProcess(pid); try need(value.uid == getuid()); return value
}
func address(_ path: String) throws -> sockaddr_un {
    try need(path.utf8.count <= 103 && path.hasPrefix("/private/tmp/aglit-tart-update-") && path.hasSuffix("/owner.sock"))
    var value = sockaddr_un(); value.sun_family = sa_family_t(AF_UNIX); value.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    let bytes = Array(path.utf8) + [0]
    withUnsafeMutableBytes(of: &value.sun_path) { $0.copyBytes(from: bytes) }
    return value
}
func connectPrivate(_ path: String) throws -> Int32 {
    let folder = URL(fileURLWithPath: path).deletingLastPathComponent().path
    _ = try directory(folder); var named = stat()
    try need(lstat(path, &named) == 0 && named.st_mode & S_IFMT == S_IFSOCK && named.st_uid == getuid() && named.st_mode & 0o077 == 0)
    let fd = socket(AF_UNIX, SOCK_STREAM, 0); try need(fd >= 0)
    do {
        var value = try address(path)
        let result = withUnsafePointer(to: &value) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        try need(result == 0); try nonblocking(fd); return fd
    } catch { close(fd); throw error }
}
func writeBytes(_ fd: Int32, _ data: Data) throws {
    var at = 0; let until = now() + 5
    while at < data.count && now() < until {
        let count = data.withUnsafeBytes { write(fd, $0.baseAddress!.advanced(by: at), data.count - at) }
        if count < 0 && [EINTR, EAGAIN].contains(errno) { usleep(10000); continue }
        try need(count > 0); at += count
    }
    try need(at == data.count)
}
final class UpdateEndpoint {
    let directory: String; let path: String; let listener: Int32
    init() throws {
        var template = Array("/private/tmp/aglit-tart-update-XXXXXXXX".utf8CString)
        guard let result = mkdtemp(&template) else { throw rejectedLifetime() }
        directory = String(cString: result); path = directory + "/owner.sock"
        try need(chmod(directory, 0o700) == 0)
        listener = socket(AF_UNIX, SOCK_STREAM, 0); try need(listener >= 0)
        var value = try address(path)
        let bound = withUnsafePointer(to: &value) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        try need(bound == 0 && chmod(path, 0o600) == 0 && listen(listener, 4) == 0); try nonblocking(listener)
    }
    deinit { close(listener); unlink(path); rmdir(directory) }
    func acceptOne() throws -> Int32? {
        let fd = accept(listener, nil, nil)
        if fd < 0 && [EAGAIN, EINTR].contains(errno) { return nil }
        try need(fd >= 0); try nonblocking(fd); return fd
    }
}

final class OwnedTart {
    private(set) var pid: pid_t = 0
    private(set) var original: NativeProcess?
    private(set) var reaped = false
    private(set) var status: Int32 = 0
    private var output: Int32 = -1
    private var outputBuffer = Data()
    private(set) var privateVnc = Data()
    deinit { if output >= 0 { close(output) }; privateVnc.resetBytes(in: 0..<privateVnc.count) }
    func start(executable: String, vm: String, home: String) throws {
        lifetimeDiagnosticPhase = .child_spawn_actions
        var actions: posix_spawn_file_actions_t?; var attributes: posix_spawnattr_t?
        try need(posix_spawn_file_actions_init(&actions) == 0 && posix_spawnattr_init(&attributes) == 0)
        defer { posix_spawn_file_actions_destroy(&actions); posix_spawnattr_destroy(&attributes) }
        var descriptors: [Int32] = [0, 0]
        try need(pipe(&descriptors) == 0); output = descriptors[0]; let writer = descriptors[1]
        defer { close(writer) }; try nonblocking(output)
        try need(posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0) == 0 && posix_spawn_file_actions_adddup2(&actions, writer, STDOUT_FILENO) == 0 && posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0) == 0 && posix_spawn_file_actions_addclose(&actions, 3) == 0)
        lifetimeDiagnosticPhase = .child_spawn_attributes
        var defaults = sigset_t(); var mask = sigset_t(); sigemptyset(&defaults); sigemptyset(&mask)
        for number in [SIGINT, SIGTERM, SIGHUP, SIGPIPE, SIGCHLD] { sigaddset(&defaults, number) }
        try need(posix_spawnattr_setpgroup(&attributes, getpgrp()) == 0 && posix_spawnattr_setsigdefault(&attributes, &defaults) == 0 && posix_spawnattr_setsigmask(&attributes, &mask) == 0 && posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_CLOEXEC_DEFAULT)) == 0)
        guard let account = getpwuid(getuid()) else { throw rejectedLifetime() }
        // The pinned Run implementation honors CI to publish its private VNC
        // endpoint without opening the system Screen Sharing URL handler.
        // The shared product viewer owns display. Keep the VM and private VNC
        // connection running without a second native rendering window.
        let environment = ["HOME=" + String(cString: account.pointee.pw_dir), "USER=" + String(cString: account.pointee.pw_name), "LOGNAME=" + String(cString: account.pointee.pw_name), "PATH=/usr/bin:/bin:/usr/sbin:/sbin", "LANG=en_US.UTF-8", "LC_ALL=en_US.UTF-8", "CI=1", "TART_HOME=" + home]
        let arguments = [executable, "run", vm, "--vnc-experimental", "--no-graphics", "--no-clipboard"]
        var argv = arguments.map { strdup($0) } + [nil]; var env = environment.map { strdup($0) } + [nil]
        defer { for pointer in argv { free(pointer) }; for pointer in env { free(pointer) } }
        lifetimeDiagnosticPhase = .child_spawn
        let result = argv.withUnsafeMutableBufferPointer { args in env.withUnsafeMutableBufferPointer { vars in posix_spawn(&pid, executable, &actions, &attributes, args.baseAddress!, vars.baseAddress!) } }
        if result != 0 { pid = 0; throw rejectedLifetime() }
        try need(pid > 0)
        // This is an actual unreaped child, not a claimed PID. The original PID
        // cannot be reused until this single owner has collected waitpid.
        lifetimeDiagnosticPhase = .child_owner
        original = try NativeProcess(pid)
        try need(original!.parent == UInt32(getpid()) && original!.uid == getuid() && getpgid(pid) == getpgrp())
    }
    // Always drain the actual child, including while its app is absent. Raw VNC
    // credentials stay in memory and fixed private FD4, never stdout or disk.
    func drain() throws {
        var bytes = [UInt8](repeating: 0, count: 4096)
        for _ in 0..<16 {
            let count = read(output, &bytes, bytes.count)
            if count < 0 && [EINTR, EAGAIN].contains(errno) { return }
            try need(count >= 0); if count == 0 { return }
            if privateVnc.isEmpty {
                outputBuffer.append(contentsOf: bytes.prefix(count)); try need(outputBuffer.count <= 1024)
                if let end = outputBuffer.firstIndex(of: 10) {
                    let line = Data(outputBuffer[...end]); guard let text = String(data: line, encoding: .utf8) else { throw rejectedLifetime() }
                    try need(matches(text, "^VNC server is running at vnc://:[A-Za-z0-9-]+@127\\.0\\.0\\.1:[0-9]{1,5}\n$"))
                    privateVnc = line; outputBuffer.resetBytes(in: 0..<outputBuffer.count); outputBuffer.removeAll()
                }
            }
        }
    }
    func collect() throws -> Bool {
        if reaped { return true }; try need(pid > 0)
        let result = waitpid(pid, &status, WNOHANG)
        if result < 0 && errno == EINTR { return false }
        try need(result == 0 || result == pid)
        if result == pid { reaped = true }; return reaped
    }
    func live() throws {
        try need(!reaped && !collect() && original != nil && NativeProcess(pid) == original! && getpgid(pid) == getpgrp())
    }
    func configDescriptor(_ stamp: stat, originalFD: Int32? = nil) throws -> Int32? {
        try live()
        func matchesFD(_ fd: Int32) -> Bool {
            var value = vnode_fdinfo()
            guard proc_pidfdinfo(pid, fd, PROC_PIDFDVNODEINFO, &value, Int32(MemoryLayout<vnode_fdinfo>.size)) == MemoryLayout<vnode_fdinfo>.size else { return false }
            let v = value.pvi.vi_stat
            // Match PIDLock's actual O_RDWR descriptor. FWASLOCKED describes
            // the different flock API and is not a PIDLock ownership proof.
            // Native F_GETLK separately binds the whole-file write lock to this
            // exact unreaped child before and throughout admission.
            return value.pfi.fi_openflags & UInt32(FREAD | FWRITE) == UInt32(FREAD | FWRITE) && value.pfi.fi_status & UInt32(PROC_FP_SHARED) == 0 &&
                v.vst_dev == UInt32(bitPattern: stamp.st_dev) &&
                v.vst_ino == stamp.st_ino && v.vst_uid == stamp.st_uid && v.vst_mode == stamp.st_mode &&
                v.vst_nlink == stamp.st_nlink && v.vst_size == stamp.st_size &&
                v.vst_mtime == Int64(stamp.st_mtimespec.tv_sec) && v.vst_mtimensec == Int64(stamp.st_mtimespec.tv_nsec) &&
                v.vst_ctime == Int64(stamp.st_ctimespec.tv_sec) && v.vst_ctimensec == Int64(stamp.st_ctimespec.tv_nsec)
        }
        if let fd = originalFD { try need(matchesFD(fd)); try live(); return fd }
        let size = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, nil, 0)
        try need(size > 0 && size <= 65536 && Int(size) % MemoryLayout<proc_fdinfo>.size == 0)
        var descriptors = [proc_fdinfo](repeating: proc_fdinfo(), count: Int(size) / MemoryLayout<proc_fdinfo>.size)
        let count = descriptors.withUnsafeMutableBytes { proc_pidinfo(pid, PROC_PIDLISTFDS, 0, $0.baseAddress, size) }
        try need(count > 0 && count <= size && Int(count) % MemoryLayout<proc_fdinfo>.size == 0)
        let found = descriptors.prefix(Int(count) / MemoryLayout<proc_fdinfo>.size).filter { $0.proc_fdtype == UInt32(PROX_FDTYPE_VNODE) && matchesFD($0.proc_fd) }
        try need(found.count <= 1); try live(); return found.first?.proc_fd
    }
    func stop() throws {
        if pid == 0 || reaped { return }
        for number in [SIGINT, SIGTERM, SIGKILL] {
            if try collect() { return }
            // waitpid just established this exact unreaped posix_spawn child.
            // Its PID cannot be reused before collect(), even when initial
            // native admission failed or it exits between this check and kill.
            try need(kill(pid, number) == 0 || errno == ESRCH)
            let until = now() + 2
            while now() < until { if try collect() { return }; usleep(50000) }
        }
        try need(collect())
    }
}
func runGuardian(parent: NativeProcess, bundle: String, ownPath: String) throws {
    lifetimeDiagnosticPhase = .event_queue
    let queue = kqueue(); try need(queue >= 0); defer { close(queue) }; try need(fcntl(queue, F_SETFD, FD_CLOEXEC) == 0)
    var changes: [kevent] = []
    for number in [SIGINT, SIGTERM, SIGHUP] { signal(number, SIG_IGN); changes.append(kevent(ident: UInt(number), filter: Int16(EVFILT_SIGNAL), flags: UInt16(EV_ADD | EV_ENABLE), fflags: 0, data: 0, udata: nil)) }
    try need(kevent(queue, &changes, Int32(changes.count), nil, 0, nil) == 0)
    var currentOwner = parent
    var activeInput: Int32 = 0; var activeOutput: Int32 = 3
    var held = false;var commitReady=false; var pendingOwner: NativeProcess?; var pendingPeer: NativeProcess?
    var nextSource = ""; var nextVersion = ""; var session = ""
    var bootSession = ""; var enrollmentHash = ""; var guestStateHash = ""; var rootAgent = ""
    let owner = { try need(NativeProcess(currentOwner.pid) == currentOwner) }
    lifetimeDiagnosticPhase = .launch_frame
    let request = try object(line(0, until: now() + 15, live: owner), keys: ["kind", "nonce", "tartExecutable", "cloneDirectory", "configurationSha256", "vmId", "catalogSha256"])
    lifetimeDiagnosticPhase = .launch_fields
    guard var nonce = request["nonce"] as? String, let executable = request["tartExecutable"] as? String, let clone = request["cloneDirectory"] as? String, let configurationHash = request["configurationSha256"] as? String, let vm = request["vmId"] as? String, let catalogHash = request["catalogSha256"] as? String else { throw rejectedLifetime() }
    try need(request["kind"] as? String == "aglit-customer-tart-lifetime-launch-v1" && matches(nonce, "^[0-9a-f]{64}$") && matches(configurationHash, "^[0-9a-f]{64}$") && matches(catalogHash, "^[0-9a-f]{64}$") && matches(vm, "^aglit-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"))
    try need(executable.count <= 4096 && clone.count <= 4096 && !executable.unicodeScalars.contains { $0.value < 32 } && !clone.unicodeScalars.contains { $0.value < 32 } && executable.hasSuffix("/tart.app/Contents/MacOS/tart"))
    lifetimeDiagnosticPhase = .clone_layout
    let cloneURL = URL(fileURLWithPath: clone)
    try need(cloneURL.lastPathComponent == vm && cloneURL.deletingLastPathComponent().lastPathComponent == "vms" && cloneURL.deletingLastPathComponent().deletingLastPathComponent().lastPathComponent == "tart")
    let home = cloneURL.deletingLastPathComponent().deletingLastPathComponent().path
    let holdFile = URL(fileURLWithPath: home).deletingLastPathComponent().path + "/update-continuation.json"
    lifetimeDiagnosticPhase = .clone_directories
    let heldDirectories = try [home, cloneURL.deletingLastPathComponent().path, clone].map { ($0, try directory($0)) }
    lifetimeDiagnosticPhase = .config_file
    let config = clone + "/config.json"; let (configFD, configStamp) = try regular(config, maximum: 65536, privateFile: true); defer { close(configFD) }
    lifetimeDiagnosticPhase = .tart_file
    let (tartFD, tartStamp) = try regular(executable, maximum: tartBytes, privateFile: false); defer { close(tartFD) }
    let catalogPath = bundle + "/Contents/Resources/customer-mac-factory.json"
    var media: [(Int32,String,stat)] = []
    for leaf in ["disk.img","nvram.bin"] {
        let name = clone+"/"+leaf
        let (fd,stamp) = try regular(name,maximum:Int64.max,privateFile:true); media.append((fd,name,stamp))
    }
    defer {for (fd,_,_) in media {close(fd)}}
    let (catalogFD, catalogStamp) = try regular(catalogPath, maximum: 65536, privateFile: false); defer { close(catalogFD) }
    let (helperFD, helperStamp) = try regular(ownPath, maximum: 4194304, privateFile: false); defer { close(helperFD) }
    let vncPath = bundle + "/Contents/Resources/customer-mac-vnc-client"
    let (vncFD, vncStamp) = try regular(vncPath, maximum: 4194304, privateFile: false); defer { close(vncFD) }
    guard let catalog = try JSONSerialization.jsonObject(with: readHeld(catalogFD, maximum: 65536)) as? [String: Any], let payload = catalog["desktopPayload"] as? [String: Any], let vncHash = payload["vncHelperSha256"] as? String else { throw rejectedLifetime() }
    try need(hash(catalogFD, maximum: 65536) == catalogHash && hash(vncFD, maximum: 4194304) == vncHash)
    try publisher(vncPath, rule: appRule, noEntitlements: true)
    lifetimeDiagnosticPhase = .input_digests
    try need(tartStamp.st_size == tartBytes && tartStamp.st_uid == getuid() && tartStamp.st_mode & 0o022 == 0 && hash(tartFD, maximum: tartBytes) == tartHash && hash(configFD, maximum: 65536) == configurationHash)
    lifetimeDiagnosticPhase = .tart_publisher
    try publisher(executable, rule: tartRule, noEntitlements: false)
    var ownedChildStarted = false; var observedConfigStamp = configStamp
    let material = { (fd: Int32, name: String, stamp: stat) throws -> String in
        if held || currentOwner != parent { return try retainedPath(fd, original: name, bundle: bundle, stamp: stamp) }
        try stable(fd, name, stamp); return name
    }
    let vmCustody = {
        lifetimeDiagnosticPhase = .config_stability
        if ownedChildStarted { observedConfigStamp = try stableConfiguration(configFD, config, configStamp, configurationHash) }
        else { try stable(configFD, config, configStamp) }
        lifetimeDiagnosticPhase = .tart_stability
        _ = try material(tartFD, executable, tartStamp)
        _ = try material(catalogFD, catalogPath, catalogStamp)
        _ = try material(helperFD, ownPath, helperStamp)
        _ = try material(vncFD, vncPath, vncStamp)
        lifetimeDiagnosticPhase = .directory_stability
        for (fd,name,original) in media {
            var held = stat(); var named = stat()
            try need(fstat(fd,&held) == 0 && lstat(name,&named) == 0 && sameDirectory(held,original) && sameDirectory(named,original) && held.st_nlink == 1 && named.st_nlink == 1)
        }
        for (name, original) in heldDirectories { try need(sameDirectory(original, directory(name))) }
    }
    let custody = { try owner(); try vmCustody() }
    try custody(); lifetimeDiagnosticPhase = .process_group
    try groupSettled(); lifetimeDiagnosticPhase = .config_unlocked
    try need(!exclusiveLock(configFD))
    let tart = OwnedTart(); var settled = false
    defer { if !settled && !held { do { try tart.stop(); try groupSettled() } catch { emitLifetimeDiagnostic(.owned_child_cleanup); _exit(3) } } }
    try tart.start(executable: executable, vm: vm, home: home)
    lifetimeDiagnosticPhase = .child_live
    try tart.live(); lifetimeDiagnosticPhase = .child_path
    try need(processPath(tart.pid) == executable)
    lifetimeDiagnosticPhase = .child_publisher
    try publisher(executable, rule: tartRule, noEntitlements: false, pid: tart.pid)
    ownedChildStarted = true; try custody()
    let lockDeadline = now() + 15; var configChildFD: Int32?
    while configChildFD == nil {
        try custody(); lifetimeDiagnosticPhase = .config_lock_deadline
        try need(now() < lockDeadline); try tart.drain()
        lifetimeDiagnosticPhase = .config_child_descriptor
        if let fd = try tart.configDescriptor(observedConfigStamp), try exclusiveLock(configFD, owner: tart.pid) { configChildFD = fd }
        else { usleep(50000) }
    }
    let vmLive = {
        try vmCustody(); try tart.live(); try tart.drain()
        try need(try tart.configDescriptor(observedConfigStamp, originalFD: configChildFD) != nil && exclusiveLock(configFD, owner: tart.pid))
    }
    func admission(_ kind: String, nonce: String, peerPid: Int32, ownerPid: Int32) -> [String: Any] {
        var value: [String: Any] = ["kind": kind, "nonce": nonce, "guardianPid": getpid(), "parentPid": ownerPid, "tartPid": tart.pid, "uid": getuid(), "tartStartSeconds": tart.original!.seconds, "tartStartMicros": tart.original!.micros, "configurationSha256": configurationHash]
        if kind == "aglit-customer-tart-lifetime-continued-v1" { value["transportPid"] = peerPid; value["sessionId"] = session }
        return value
    }
    try writePublic(3, admission("aglit-customer-tart-lifetime-admitted-v1", nonce: nonce, peerPid: getpid(), ownerPid: parent.pid), until: now() + 5)
    var endpoint: UpdateEndpoint?; var leaseDeadline = now() + 30; var buffered = Data(); var sentVnc = false
    var heldBytes: Data?
    func removeHeld() throws {
        guard let bytes = heldBytes else { return }
        let (fd, stamp) = try regular(holdFile, maximum: 8192, privateFile: true); defer { close(fd) }
        try need(try readHeld(fd, maximum: 8192) == bytes); try stable(fd, holdFile, stamp); try need(unlink(holdFile) == 0); heldBytes = nil
    }
    func originalBundle() throws -> String {
        let path = try material(catalogFD, catalogPath, catalogStamp)
        return String(path.dropLast("/Contents/Resources/customer-mac-factory.json".count))
    }
    func checkReplacement(_ proxy: NativeProcess) throws -> NativeProcess {
        let candidate = try NativeProcess(Int32(proxy.parent)); try need(candidate.uid == getuid() && candidate.pid != currentOwner.pid && candidate.seconds >= parent.seconds)
        let host = bundle + "/Contents/MacOS/Aglit AI"
        try need(processPath(candidate.pid) == host && processPath(proxy.pid) == bundle + "/Contents/Resources/customer-tart-lifetime")
        try publisher(host, rule: appRule, noEntitlements: false, pid: candidate.pid)
        try publisher(bundle + "/Contents/Resources/customer-tart-lifetime", rule: appRule, noEntitlements: true, pid: proxy.pid)
        let (source, version) = try hostEntry(bundle); try need(source == nextSource && version == nextVersion)
        try need((try? NativeProcess(currentOwner.pid)) != currentOwner)
        return candidate
    }
    while true {
      do {
        lifetimeDiagnosticPhase = .child_exit
        if try tart.collect() { try groupSettled(); settled = true; try need(tart.status == 0); return }
        if held {
            // An armed handoff is a preservation hold, never a lease timeout.
            // Identity failure refuses claims while retaining our unreaped child.
            do { try vmLive() } catch { usleep(100000); continue }
        } else { try custody(); try vmLive(); try need(now() < leaseDeadline) }
        if !held && !sentVnc && !tart.privateVnc.isEmpty { try writeBytes(4, tart.privateVnc); sentVnc = true }
        var event = kevent(); var timeout = timespec(tv_sec: 0, tv_nsec: 0)
        let events = kevent(queue, nil, 0, &event, 1, &timeout)
        if !held { try need(events == 0 || (events < 0 && errno == EINTR)) }
        if let endpoint, let accepted = try endpoint.acceptOne() {
            var keep = false
            do {
                let actual = try peer(accepted)
                let data = try line(accepted, until: now() + 1, live: vmLive)
                guard let value = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw rejectedLifetime() }
                if value["kind"] as? String == "aglit-customer-tart-lifetime-inspect-v1" {
                    let input=try object(data,keys:["kind","nonce"]),challenge=input["nonce"] as! String
                    try need(held && matches(challenge,"^[a-f0-9]{64}$"));try vmLive()
                    let me=try NativeProcess(getpid())
                    try writePublic(accepted,["kind":"aglit-customer-tart-lifetime-preserved-v1","nonce":challenge,"sessionId":session,"guardianPid":getpid(),"guardianSeconds":me.seconds,"guardianMicros":me.micros,"tartPid":tart.pid,"tartSeconds":tart.original!.seconds,"tartMicros":tart.original!.micros,"uid":getuid(),"vmId":vm,"configurationSha256":configurationHash,"catalogSha256":catalogHash,"sourceCommit":nextSource,"version":nextVersion,"phase":"held"],until:now()+2)
                } else if value["kind"] as? String == "aglit-customer-tart-lifetime-viewer-v1" {
                    let input = try object(data, keys: ["kind", "nonce"])
                    let viewerNonce = input["nonce"] as! String; try need(matches(viewerNonce, "^[0-9a-f]{64}$"))
                    let owner = pendingOwner ?? currentOwner
                    try need(!held || pendingOwner != nil)
                    try need(actual.parent == UInt32(owner.pid) && NativeProcess(owner.pid) == owner && processPath(actual.pid) == material(vncFD, vncPath, vncStamp))
                    try publisher(try material(vncFD, vncPath, vncStamp), rule: appRule, noEntitlements: true, pid: actual.pid)
                    try vmLive()
                    try writePublic(accepted, ["kind":"aglit-customer-tart-lifetime-viewer-proof-v1", "nonce":viewerNonce, "ownerPid":owner.pid, "ownerSeconds":owner.seconds, "ownerMicros":owner.micros, "uid":getuid(), "guardianPid":getpid(), "tartPid":tart.pid, "tartSeconds":tart.original!.seconds, "tartMicros":tart.original!.micros, "configurationSha256":configurationHash], until: now() + 1)
                } else {
                    try need(held && pendingPeer == nil)
                    let input = try object(data, keys: ["kind", "nonce", "sessionId", "vmId", "configurationSha256"])
                    let claimNonce = input["nonce"] as! String
                    try need(input["kind"] as? String == "aglit-customer-tart-lifetime-update-claim-v1" && matches(claimNonce, "^[0-9a-f]{64}$") && input["sessionId"] as? String == session && input["vmId"] as? String == vm && input["configurationSha256"] as? String == configurationHash)
                    let candidate = try checkReplacement(actual); try vmLive()
                    try writePublic(accepted, admission("aglit-customer-tart-lifetime-continued-v1", nonce: claimNonce, peerPid: actual.pid, ownerPid: candidate.pid), until: now() + 2)
                    try writePublic(accepted, ["kind":"aglit-customer-tart-lifetime-context-v1", "catalogPath":try material(catalogFD,catalogPath,catalogStamp), "catalogSha256":catalogHash,"originalBundle":try originalBundle(), "tartExecutable":try material(tartFD,executable,tartStamp), "endpoint":endpoint.path, "sessionId":session,"bootSessionUuid":bootSession,"enrollmentSha256":enrollmentHash,"guestStateSha256":guestStateHash,"rootAgentId":rootAgent], until: now() + 2)
                    try writePublic(accepted, ["kind":"aglit-customer-tart-lifetime-private-vnc-v1", "bytes":tart.privateVnc.base64EncodedString()], until: now() + 2)
                    if activeInput > 3 { close(activeInput) }
                    activeInput = accepted; activeOutput = accepted; buffered.removeAll(); nonce = claimNonce
                    pendingOwner = candidate; pendingPeer = actual;commitReady=false; keep = true
                }
            } catch { /* A refused/disconnected claimant cannot consume the hold. */ }
            if !keep { close(accepted) }
        }
        if held, let candidate = pendingOwner, let proxy = pendingPeer {
            if (try? NativeProcess(candidate.pid)) != candidate || (try? NativeProcess(proxy.pid)) != proxy {
                close(activeInput); activeInput = -1; pendingOwner = nil; pendingPeer = nil;commitReady=false; buffered.removeAll()
            }
        }
        if activeInput < 0 { usleep(50000); continue }
        var input = pollfd(fd: activeInput, events: Int16(POLLIN), revents: 0)
        let ready = poll(&input, 1, 50); if ready < 0 && errno == EINTR { continue }
        if ready == 0 { continue }
        var byte: UInt8 = 0; let count = read(activeInput, &byte, 1)
        if count != 1 {
            if held { if activeInput > 3 { close(activeInput) }; activeInput = -1; pendingOwner = nil; pendingPeer = nil;commitReady=false; buffered.removeAll(); continue }
            throw rejectedLifetime()
        }
        if byte != 10 { buffered.append(byte); if buffered.count > 1024 { if !held { throw rejectedLifetime() }; buffered.removeAll() }; continue }
        var armRequest=false
        do {
            guard let raw = try JSONSerialization.jsonObject(with: buffered) as? [String: Any] else { throw rejectedLifetime() }
            if raw["kind"] as? String == "aglit-customer-tart-lifetime-update-v1" {
                armRequest=true
                try need(!held && pendingOwner == nil)
                let arm = try object(buffered, keys: ["kind", "nonce", "nextSourceCommit", "nextVersion", "bootSessionUuid", "enrollmentSha256", "guestStateSha256", "rootAgentId"])
                try need(arm["nonce"] as? String == nonce)
                let source = arm["nextSourceCommit"] as! String; let version = arm["nextVersion"] as! String
                let boot = arm["bootSessionUuid"] as! String; let enrollment = arm["enrollmentSha256"] as! String; let state = arm["guestStateSha256"] as! String;let agent = arm["rootAgentId"] as! String
                try need(matches(boot,"^[A-Fa-f0-9-]{36}$") && matches(enrollment,"^[a-f0-9]{64}$") && matches(state,"^[a-f0-9]{64}$") && !tart.privateVnc.isEmpty && matches(agent,"^[a-f0-9-]{36}$"))
                try need(matches(source,"^[0-9a-f]{40}$") && matches(version,"^[0-9]+\\.[0-9]+\\.[0-9]+$"))
                let previous = try hostEntry(bundle); try need(source != previous.0 && version != previous.1)
                try custody(); try vmLive(); if endpoint == nil { endpoint = try UpdateEndpoint() }
                session = UUID().uuidString.lowercased(); nextSource = source; nextVersion = version; bootSession = boot; enrollmentHash = enrollment; guestStateHash = state;rootAgent = agent
                let descriptor: [String: Any] = ["kind":"aglit-customer-tart-lifetime-update-hold-v1", "sessionId":session,"guardianPid":getpid(),"tartPid":tart.pid,"uid":getuid(),"vmId":vm,"configurationSha256":configurationHash,"sourceCommit":source,"version":version,"endpoint":endpoint!.path,"phase":"held"]
                var data = try JSONSerialization.data(withJSONObject: descriptor, options: [.sortedKeys]); data.append(10)
                // From the first external hold write onward uncertainty must
                // preserve our original VM, including a failed/fsync write.
                held=true
                let fd = open(holdFile, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600); try need(fd >= 0)
                do { try writeBytes(fd,data); try need(fsync(fd) == 0); close(fd) } catch { close(fd); throw error }
                heldBytes = data; held = true
                try writePublic(activeOutput,["kind":"aglit-customer-tart-lifetime-update-armed-v1","nonce":nonce,"nextSourceCommit":source,"nextVersion":version,"guardianPid":getpid(),"tartPid":tart.pid,"sessionId":session,"endpoint":endpoint!.path,"configurationSha256":configurationHash,"vmId":vm,"cloneDirectory":clone],until:now()+2)
            } else {
                let lease = try object(buffered, keys:["kind","nonce"])
                try need(lease["kind"] as? String == "aglit-customer-tart-lifetime-lease-v1" && lease["nonce"] as? String == nonce)
                if held, let candidate = pendingOwner, let proxy = pendingPeer {
                    try need(try checkReplacement(proxy) == candidate); try vmLive()
                    if !commitReady {
                        try writePublic(activeOutput,["kind":"aglit-customer-tart-lifetime-active-v1","nonce":nonce,"sessionId":session],until:now()+2)
                        try need(NativeProcess(candidate.pid) == candidate && NativeProcess(proxy.pid) == proxy);commitReady=true
                    } else {
                        // The second lease proves the actual new Host received
                        // its private admission ack before native commit.
                        try removeHeld();currentOwner=candidate;pendingOwner=nil;pendingPeer=nil;held=false;commitReady=false
                    }
                }
                if !held { leaseDeadline = now()+30 }
            }
        } catch {
            if !held && !armRequest { throw error }
            // A refused arm retains the ordinary old owner/leases. Uncertainty
            // after external hold creation retains native preservation instead.
            // Unknown or malformed input never becomes an implicit Stop.
        }
        buffered.removeAll(keepingCapacity: true)
      } catch {
        if !held { throw error }
        // An armed owner never exits through the ordinary lease/cleanup path.
        // Unknown native preservation stays held and refuses all new claims.
        usleep(100000)
      }
    }
}

func runProxy(parent: NativeProcess, bundle: String) throws {
    let owner = { try need(getppid() == parent.pid && NativeProcess(parent.pid) == parent) }
    let input = try object(line(0, until: now()+10, live: owner), keys:["kind","nonce","cloneDirectory","configurationSha256","vmId"])
    try need(input["kind"] as? String == "aglit-customer-tart-lifetime-continue-v1")
    let clone = input["cloneDirectory"] as! String; let nonce = input["nonce"] as! String; let config = input["configurationSha256"] as! String; let vm = input["vmId"] as! String
    try need(matches(nonce,"^[0-9a-f]{64}$") && matches(config,"^[0-9a-f]{64}$") && URL(fileURLWithPath:clone).lastPathComponent == vm && clone.hasSuffix("/tart/vms/"+vm))
    _ = try directory(clone)
    let record = URL(fileURLWithPath:clone).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path+"/update-continuation.json"
    let (fd,stamp) = try regular(record,maximum:8192,privateFile:true); defer {close(fd)}
    guard let hold = try JSONSerialization.jsonObject(with:readHeld(fd,maximum:8192)) as? [String:Any], let endpoint = hold["endpoint"] as? String, let guardianPid = hold["guardianPid"] as? Int32, let session = hold["sessionId"] as? String else {throw rejectedLifetime()}
    let entry = try hostEntry(bundle)
    try need(hold["kind"] as? String == "aglit-customer-tart-lifetime-update-hold-v1" && hold["phase"] as? String == "held" && hold["sourceCommit"] as? String == entry.0 && hold["version"] as? String == entry.1 && hold["vmId"] as? String == vm && hold["configurationSha256"] as? String == config && hold["uid"] as? UInt32 == getuid())
    try stable(fd,record,stamp)
    let channel = try connectPrivate(endpoint); defer {close(channel)}
    let guardian = try peer(channel); try need(guardian.pid == guardianPid)
    try publisher(try originalGuardianImage(guardian.pid),rule:appRule,noEntitlements:true,pid:guardian.pid)
    let alive = { try owner(); try need(occurrence(try peer(channel),guardian)) }
    try writePublic(channel,["kind":"aglit-customer-tart-lifetime-update-claim-v1","nonce":nonce,"sessionId":session,"vmId":vm,"configurationSha256":config],until:now()+2)
    let admission = try line(channel,until:now()+5,live:alive)
    let context = try line(channel,until:now()+5,live:alive)
    let secret = try object(line(channel,until:now()+5,live:alive),keys:["kind","bytes"])
    try need(secret["kind"] as? String == "aglit-customer-tart-lifetime-private-vnc-v1")
    guard let privateVnc = Data(base64Encoded:secret["bytes"] as! String) else {throw rejectedLifetime()}
    try need(privateVnc.count > 0 && privateVnc.count <= 1024)
    try writeBytes(3,admission+Data([10])); try writeBytes(5,context+Data([10])); try writeBytes(4,privateVnc)
    while true {
        try alive()
        var descriptors = [pollfd(fd:0,events:Int16(POLLIN),revents:0),pollfd(fd:channel,events:Int16(POLLIN),revents:0)]
        let ready = poll(&descriptors,2,100); if ready < 0 && errno == EINTR {continue}; try need(ready>=0)
        if descriptors[0].revents != 0 {
            let data = try line(0,until:now()+2,live:alive)
            guard let value = try JSONSerialization.jsonObject(with:data) as? [String:Any] else {throw rejectedLifetime()}
            let keys:Set<String> = value["kind"] as? String == "aglit-customer-tart-lifetime-update-v1" ? ["kind","nonce","nextSourceCommit","nextVersion","bootSessionUuid","enrollmentSha256","guestStateSha256","rootAgentId"] : ["kind","nonce"]
            let frame = try object(data,keys:keys); try need(frame["nonce"] as? String == nonce)
            try need(frame["kind"] as? String == "aglit-customer-tart-lifetime-update-v1" || frame["kind"] as? String == "aglit-customer-tart-lifetime-lease-v1")
            try writeBytes(channel,data+Data([10]))
        }
        if descriptors[1].revents != 0 { let data = try line(channel,until:now()+2,live:alive); try writeBytes(3,data+Data([10])) }
    }
}
// Read-only native inspection for the fixed signed local installer. Same UID
// may read this public proof; it cannot arm, claim, lease or mutate a VM.
func inspectHeldUpdate() throws {
    let ownPath=try processPath(getpid());try need(ownPath.hasSuffix("/Contents/Resources/customer-tart-lifetime"))
    try publisher(ownPath,rule:appRule,noEntitlements:true,pid:getpid())
    let input=try object(line(0,until:now()+5,live:{}),keys:["kind","nonce","endpoint","guardianPid","vmId","configurationSha256"])
    try need(input["kind"] as? String=="aglit-customer-tart-lifetime-inspect-v1")
    let nonce=input["nonce"] as! String,endpoint=input["endpoint"] as! String,pidText=input["guardianPid"] as! String
    try need(matches(nonce,"^[a-f0-9]{64}$") && matches(pidText,"^[1-9][0-9]{0,9}$"))
    guard let pid=Int32(pidText) else{throw rejectedLifetime()}
    let channel=try connectPrivate(endpoint);defer{close(channel)}
    let actual=try peer(channel);try need(actual.pid==pid)
    try publisher(try originalGuardianImage(pid),rule:appRule,noEntitlements:true,pid:pid)
    try writePublic(channel,["kind":"aglit-customer-tart-lifetime-inspect-v1","nonce":nonce],until:now()+2)
    let reply=try line(channel,until:now()+5,live:{try need(occurrence(try peer(channel),actual))})
    guard let value=try JSONSerialization.jsonObject(with:reply) as? [String:Any] else{throw rejectedLifetime()}
    try need(Set(value.keys)==["kind","nonce","sessionId","guardianPid","guardianSeconds","guardianMicros","tartPid","tartSeconds","tartMicros","uid","vmId","configurationSha256","catalogSha256","sourceCommit","version","phase"] && value["kind"] as? String=="aglit-customer-tart-lifetime-preserved-v1" && value["nonce"] as? String==nonce && value["guardianPid"] as? Int32==pid && value["guardianSeconds"] as? UInt64==actual.seconds && value["guardianMicros"] as? UInt64==actual.micros && value["uid"] as? UInt32==getuid() && value["vmId"] as? String==input["vmId"] as? String && value["configurationSha256"] as? String==input["configurationSha256"] as? String && value["phase"] as? String=="held")
    try writeBytes(1,reply+Data([10]))
}

func run() throws {
    if CommandLine.arguments.count==2 && CommandLine.arguments[1]=="--inspect-update-private" {try need(getuid()>0 && getuid()==geteuid());signal(SIGPIPE,SIG_IGN);try nonblocking(0);try inspectHeldUpdate();return}
    try need(CommandLine.arguments.count == 2 && ["--launch-private","--continue-private"].contains(CommandLine.arguments[1]) && getuid() > 0 && getuid() == geteuid() && getpgrp() == getpid() && FileManager.default.currentDirectoryPath == "/")
    lifetimeDiagnosticPhase = .parent_process
    let parent = try NativeProcess(getppid()); try need(parent.uid == getuid())
    lifetimeDiagnosticPhase = .bundle_path
    let parentPath = try processPath(parent.pid); let ownPath = try processPath(getpid())
    try need(parentPath.hasSuffix("/Aglit AI.app/Contents/MacOS/Aglit AI"))
    let bundle = URL(fileURLWithPath: parentPath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
    try need(ownPath == bundle + "/Contents/Resources/customer-tart-lifetime")
    lifetimeDiagnosticPhase = .parent_publisher
    try publisher(parentPath, rule: appRule, noEntitlements: false, pid: parent.pid)
    lifetimeDiagnosticPhase = .helper_publisher
    try publisher(ownPath, rule: appRule, noEntitlements: true, pid: getpid())
    lifetimeDiagnosticPhase = .private_pipes
    for fd: Int32 in [0, 1, 3, 4, 5] { try privatePipe(fd, parent: parent.pid) }
    lifetimeDiagnosticPhase = .nonblocking_pipes
    for fd: Int32 in [0, 3, 4, 5] {try nonblocking(fd)}
    signal(SIGPIPE,SIG_IGN); signal(SIGCHLD,SIG_DFL)
    if CommandLine.arguments[1] == "--launch-private" {try runGuardian(parent:parent,bundle:bundle,ownPath:ownPath)}
    else {try runProxy(parent:parent,bundle:bundle)}
}

@main struct CustomerTartLifetime {
    static func main() { do { try run(); exit(0) } catch LifetimeRejected.unavailable(let phase) { emitLifetimeDiagnostic(phase); exit(2) } catch { emitLifetimeDiagnostic(lifetimeDiagnosticPhase); exit(2) } }
}
