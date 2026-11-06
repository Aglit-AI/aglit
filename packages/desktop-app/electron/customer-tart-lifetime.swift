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
// A warm handoff is distinct from the legacy stop-first continuation. Only the
// still-running original owner can commit it. A standby receives no VNC secret
// and cannot turn its own readiness assertion into VM authority.
final class WarmHostHandoff {
    let requestId: String; let sessionId = UUID().uuidString.lowercased()
    let source: String; let version: String; let receiptHash: String
    let oldOwner: NativeProcess; let oldNonce: String; let candidateBundle: String
    let preservation: [String: String]; let originalMaterial: [String: String]; let endpoint: String; let generation: String
    private let directories: [(String, stat)]
    private let receiptFD: Int32; private let receiptStamp: stat; private let receiptBytes: Data
    private(set) var candidate: NativeProcess?; private(set) var proxy: NativeProcess?
    private(set) var channel: Int32 = -1; private(set) var candidateNonce = ""
    private(set) var phase = "prepared"; private(set) var completionAcknowledged = false
    private var ledger: [(String, Data, stat)] = []
    init(frame: [String: Any], profile: String, endpoint: String, owner: NativeProcess, nonce: String, originalMaterial: [String: String]) throws {
        requestId = frame["requestId"] as! String; source = frame["nextSourceCommit"] as! String
        version = frame["nextVersion"] as! String; receiptHash = frame["receiptSha256"] as! String
        try need(matches(requestId, "^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$") && matches(source, "^[a-f0-9]{40}$") && matches(version, "^[0-9]+\\.[0-9]+\\.[0-9]+$") && matches(receiptHash, "^[a-f0-9]{64}$"))
        guard let account = getpwuid(getuid()) else { throw rejectedLifetime() }
        try need(profile == String(cString: account.pointee.pw_dir) + "/Library/Application Support/Aglit Customer Host")
        generation = profile + "/host-generations/" + source
        candidateBundle = generation + "/Aglit AI.app"
        directories = try [profile, profile + "/host-generations", generation].map { ($0, try directory($0)) }
        _ = try canonical(candidateBundle)
        self.oldOwner = owner; oldNonce = nonce; self.endpoint = endpoint; self.originalMaterial = originalMaterial
        preservation = ["bootSessionUuid", "enrollmentSha256", "guestStateSha256", "rootEmployeeId"].reduce(into: [:]) { $0[$1] = frame[$1] as? String }
        try need(matches(preservation["bootSessionUuid"] ?? "", "^[A-Fa-f0-9-]{36}$") && matches(preservation["rootEmployeeId"] ?? "", "^[a-f0-9-]{36}$") && ["enrollmentSha256", "guestStateSha256"].allSatisfy { matches(preservation[$0] ?? "", "^[a-f0-9]{64}$") })
        let receipt = generation + "/receipt.json"
        let (fd, stamp) = try regular(receipt, maximum: 65536, privateFile: true)
        receiptFD = fd; receiptStamp = stamp
        do {
            let bytes = try readHeld(fd, maximum: 65536)
            try need(bytes.last == 10 && bytes.count > 1)
            receiptBytes = bytes
            let payload = Data(bytes.dropLast())
            try need(SHA256.hash(data: payload).map { String(format: "%02x", $0) }.joined() == receiptHash)
            guard let value = try JSONSerialization.jsonObject(with: payload) as? [String: Any], let assets = value["assets"] as? [[String: Any]] else { throw rejectedLifetime() }
            try need(Set(value.keys) == ["kind", "package", "platform", "version", "sourceCommit", "assets"] && value["kind"] as? String == "aglit-github-release-v1" && value["package"] as? String == "host-app" && value["platform"] as? String == "mac" && value["sourceCommit"] as? String == source && value["version"] as? String == version && assets.count == 3)
            let stem = "Aglit.Customer-" + version + "-mac-arm64"
            for (index, asset) in assets.enumerated() {
                guard let name = asset["name"] as? String, let size = asset["size"] as? NSNumber, let sha256 = asset["sha256"] as? String, let sha512 = asset["sha512"] as? String else { throw rejectedLifetime() }
                try need(Set(asset.keys) == ["name", "size", "sha256", "sha512"] && CFGetTypeID(size) != CFBooleanGetTypeID() && size.doubleValue == Double(size.int64Value) && size.int64Value > 0 && size.int64Value <= 2147483648 && name == stem + [".dmg", ".zip", ".zip.blockmap"][index] && matches(sha256, "^[a-f0-9]{64}$") && matches(sha512, "^[A-Za-z0-9+/]{86}==$"))
            }
            try stable(fd, receipt, stamp)
            let entry = try hostEntry(candidateBundle); try need(entry.0 == source && entry.1 == version)
        } catch { close(fd); throw error }
    }
    deinit { close(receiptFD); if channel >= 0 { close(channel) } }
    func checkMaterial() throws {
        for (name, original) in directories { try need(sameDirectory(original, directory(name))) }
        try stable(receiptFD, generation + "/receipt.json", receiptStamp)
        try need(try readHeld(receiptFD, maximum: 65536) == receiptBytes)
        let entry = try hostEntry(candidateBundle); try need(entry.0 == source && entry.1 == version)
        for (name, bytes, stamp) in ledger {
            let (fd, actual) = try regular(name, maximum: 8192, privateFile: true); defer { close(fd) }
            try need(same(stamp, actual) && readHeld(fd, maximum: 8192) == bytes); try stable(fd, name, stamp)
        }
    }
    func record(_ state: String, extra: [String: Any] = [:]) throws {
        // Append-only fixed stage files: never replace an unknown path or erase
        // an earlier occurrence. Failed/uncertain writes keep native preservation.
        var value: [String: Any] = ["kind": "aglit-customer-tart-warm-ledger-v1", "requestId": requestId, "sessionId": sessionId, "sourceCommit": source, "version": version, "receiptSha256": receiptHash, "endpoint": endpoint, "phase": state, "oldOwnerPid": oldOwner.pid, "oldOwnerSeconds": oldOwner.seconds, "oldOwnerMicros": oldOwner.micros]
        for (key, item) in preservation { value[key] = item }
        for (key, item) in originalMaterial { value[key] = item }
        for (key, item) in extra { value[key] = item }
        var bytes = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]); bytes.append(10)
        let name = generation + "/guardian-warm-" + state + ".json"
        let fd = open(name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600); try need(fd >= 0)
        defer { close(fd) }
        do {
            try writeBytes(fd, bytes); try need(fsync(fd) == 0)
            var stamp = stat(); try need(fstat(fd, &stamp) == 0)
            let folder = open(generation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC); try need(folder >= 0)
            defer { close(folder) }; try need(fsync(folder) == 0)
            ledger.append((name, bytes, stamp))
        } catch { throw error }
    }
    func checkCandidate(_ actual: NativeProcess) throws -> NativeProcess {
        try checkMaterial()
        let owner = try NativeProcess(Int32(actual.parent))
        try need(owner.uid == getuid() && owner.pid != oldOwner.pid && owner.parent == UInt32(oldOwner.pid) && owner.seconds >= oldOwner.seconds && NativeProcess(actual.pid) == actual)
        let executable = candidateBundle + "/Contents/MacOS/Aglit AI", helper = candidateBundle + "/Contents/Resources/customer-tart-lifetime"
        try need(processPath(owner.pid) == executable && processPath(actual.pid) == helper)
        try publisher(executable, rule: appRule, noEntitlements: false, pid: owner.pid)
        try publisher(helper, rule: appRule, noEntitlements: true, pid: actual.pid)
        return owner
    }
    func admit(_ fd: Int32, peer actual: NativeProcess, nonce: String) throws {
        try need(phase == "prepared" && channel < 0 && NativeProcess(oldOwner.pid) == oldOwner && matches(nonce, "^[a-f0-9]{64}$"))
        let owner = try checkCandidate(actual)
        // Fixed native assessment only; no shell, request-selected command or
        // credential transport. Preserve Developer ID and notarization admission.
        let query = Process(); query.executableURL = URL(fileURLWithPath: "/usr/sbin/spctl")
        query.arguments = ["--assess", "--type", "execute", candidateBundle]
        query.standardInput = FileHandle.nullDevice; query.standardOutput = FileHandle.nullDevice; query.standardError = FileHandle.nullDevice
        try query.run(); let queryOwner = try NativeProcess(query.processIdentifier); let until = now() + 15
        while query.isRunning && now() < until { usleep(10000) }
        if query.isRunning {
            if let actual = try? NativeProcess(query.processIdentifier), occurrence(actual, queryOwner) { query.terminate() }
            let deadline = now() + 1
            while query.isRunning && now() < deadline { usleep(10000) }
            if query.isRunning, let actual = try? NativeProcess(query.processIdentifier), occurrence(actual, queryOwner) { _ = kill(query.processIdentifier, SIGKILL) }
            throw rejectedLifetime()
        }
        try need(query.terminationStatus == 0 && checkCandidate(actual) == owner && NativeProcess(oldOwner.pid) == oldOwner)
        candidate = owner; proxy = actual; candidateNonce = nonce; channel = fd; phase = "standby"
    }
    func assertBinding(_ frame: [String: Any], nonce: String) throws {
        try need(frame["nonce"] as? String == nonce && frame["requestId"] as? String == requestId && frame["sessionId"] as? String == sessionId)
        try checkMaterial()
    }
    func status(nonce: String) -> [String: Any] {
        ["kind": "aglit-customer-tart-lifetime-warm-status-v1", "nonce": nonce, "requestId": requestId, "sessionId": sessionId, "phase": phase, "receiptSha256": receiptHash, "candidatePid": candidate.map { $0.pid as Any } ?? NSNull(), "candidateSeconds": candidate.map { $0.seconds as Any } ?? NSNull(), "candidateMicros": candidate.map { $0.micros as Any } ?? NSNull()]
    }
    func commit(_ frame: [String: Any]) throws -> NativeProcess {
        try assertBinding(frame, nonce: oldNonce)
        try need(phase == "standby" && NativeProcess(oldOwner.pid) == oldOwner)
        guard let candidate, let proxy else { throw rejectedLifetime() }
        try need(try checkCandidate(proxy) == candidate && frame["candidatePid"] as? String == String(candidate.pid) && frame["candidateSeconds"] as? String == String(candidate.seconds) && frame["candidateMicros"] as? String == String(candidate.micros) && matches(frame["readyProofSha256"] as? String ?? "", "^[a-f0-9]{64}$"))
        try record("committed", extra: ["candidatePid": candidate.pid, "candidateSeconds": candidate.seconds, "candidateMicros": candidate.micros, "readyProofSha256": frame["readyProofSha256"]!])
        phase = "committed"; return candidate
    }
    func markComplete(_ frame: [String: Any]) throws {
        try assertBinding(frame, nonce: candidateNonce)
        guard let candidate, let proxy else { throw rejectedLifetime() }
        try need(phase == "committed" && !completionAcknowledged && checkCandidate(proxy) == candidate)
        try record("complete"); completionAcknowledged = true
    }
    func activate() throws -> Int32 {
        guard let candidate, let proxy else { throw rejectedLifetime() }
        try need(phase == "committed" && completionAcknowledged && checkCandidate(proxy) == candidate)
        try record("active"); phase = "active"; let fd = channel; channel = -1; return fd
    }
    func abort(_ frame: [String: Any]) throws {
        try assertBinding(frame, nonce: oldNonce)
        try need(["prepared", "standby"].contains(phase) && NativeProcess(oldOwner.pid) == oldOwner)
        try record("aborted"); phase = "aborted"
        if channel >= 0 { close(channel); channel = -1 }
    }
    func reply(_ kind: String, nonce: String) -> [String: Any] {
        ["kind": "aglit-customer-tart-lifetime-" + kind + "-v1", "nonce": nonce, "requestId": requestId, "sessionId": sessionId]
    }
}

final class RetainedFactoryMaterial {
    private(set) var bundle = ""
    private var held: [(Int32, String, stat)] = []
    init(profile: String, currentBundle: String, catalogHash: String, vm: String, clone: String, configurationHash: String, parent: NativeProcess) throws {
        let entry = try hostEntry(currentBundle)
        let generation = profile + "/host-generations/" + entry.0
        try need(currentBundle == generation + "/Aglit AI.app")
        let baseKeys: Set<String> = ["kind", "requestId", "sessionId", "sourceCommit", "version", "receiptSha256", "endpoint", "phase", "oldOwnerPid", "oldOwnerSeconds", "oldOwnerMicros", "bootSessionUuid", "enrollmentSha256", "guestStateSha256", "rootEmployeeId", "originalBundle", "catalogPath", "catalogSha256", "tartExecutable"]
        func readRecord(_ stage: String, keys: Set<String>) throws -> [String: Any] {
            let name = generation + "/guardian-warm-" + stage + ".json"
            let (fd, stamp) = try regular(name, maximum: 8192, privateFile: true)
            do {
                guard let value = try JSONSerialization.jsonObject(with: readHeld(fd, maximum: 8192)) as? [String: Any] else { throw rejectedLifetime() }
                try need(Set(value.keys) == keys && value["kind"] as? String == "aglit-customer-tart-warm-ledger-v1" && value["phase"] as? String == stage)
                try stable(fd, name, stamp); held.append((fd, name, stamp)); return value
            } catch { close(fd); throw error }
        }
        let active = try readRecord("active", keys: baseKeys)
        let armed = try readRecord("armed", keys: baseKeys.union(["guardianPid", "tartPid", "uid", "vmId", "cloneDirectory", "configurationSha256"]))
        try need(armed["vmId"] as? String == vm && armed["cloneDirectory"] as? String == clone && armed["configurationSha256"] as? String == configurationHash && armed["uid"] as? UInt32 == getuid())
        for key in baseKeys.subtracting(["phase"]) {
            try need(NSDictionary(dictionary: [key: active[key]!]).isEqual(to: [key: armed[key]!]))
        }
        guard let original = active["originalBundle"] as? String, let receipt = active["receiptSha256"] as? String else { throw rejectedLifetime() }
        let accountHome = FileManager.default.homeDirectoryForCurrentUser.path
        let canonicalBundles = ["/Applications/Aglit AI.app", accountHome + "/Applications/Aglit AI.app"]
        if !canonicalBundles.contains(original) {
            let prefix = profile + "/host-generations/"
            try need(original.hasPrefix(prefix) && original.hasSuffix("/Aglit AI.app"))
            let source = String(original.dropFirst(prefix.count).dropLast("/Aglit AI.app".count))
            try need(matches(source, "^[a-f0-9]{40}$") && hostEntry(original).0 == source)
        }
        try need(active["sourceCommit"] as? String == entry.0 && active["version"] as? String == entry.1 && active["catalogSha256"] as? String == catalogHash && active["catalogPath"] as? String == original + "/Contents/Resources/customer-mac-factory.json")
        // Re-admit the current signed source/receipt, never a mutable path alone.
        var frame = active; frame["nextSourceCommit"] = entry.0; frame["nextVersion"] = entry.1; frame["receiptSha256"] = receipt
        _ = try WarmHostHandoff(frame: frame, profile: profile, endpoint: active["endpoint"] as? String ?? "", owner: parent, nonce: "", originalMaterial: [:])
        let receiptName = generation + "/receipt.json"
        let (receiptFD, receiptStamp) = try regular(receiptName, maximum: 65536, privateFile: true)
        held.append((receiptFD, receiptName, receiptStamp))
        try publisher(original, rule: appRule, noEntitlements: false)
        let name = original + "/Contents/Resources/customer-mac-factory.json"
        let (fd, stamp) = try regular(name, maximum: 65536, privateFile: false)
        do { try need(hash(fd, maximum: 65536) == catalogHash); try stable(fd, name, stamp); held.append((fd, name, stamp)) }
        catch { close(fd); throw error }
        bundle = original; try check()
    }
    deinit { for (fd, _, _) in held { close(fd) } }
    func check() throws { for (fd, name, stamp) in held { try stable(fd, name, stamp) } }
}

func originalFactoryProfile(clone: String, vm: String) throws -> String {
    guard let account = getpwuid(getuid()) else { throw rejectedLifetime() }
    let profile = String(cString: account.pointee.pw_dir) + "/Library/Application Support/Aglit Customer Host"
    let restore = URL(fileURLWithPath: clone).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let restoreId = restore.lastPathComponent
    try need(matches(restoreId, "^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$") && matches(vm, "^aglit-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"))
    try need(clone == profile + "/customer-mac-factory-v1/" + restoreId + "/tart/vms/" + vm)
    for name in [profile, profile + "/customer-mac-factory-v1", restore.path] { _ = try directory(name) }
    return profile
}

func runGuardian(parent: NativeProcess, bundle: String, ownPath: String, retained: Bool = false) throws {
    lifetimeDiagnosticPhase = .event_queue
    let queue = kqueue(); try need(queue >= 0); defer { close(queue) }; try need(fcntl(queue, F_SETFD, FD_CLOEXEC) == 0)
    var changes: [kevent] = []
    for number in [SIGINT, SIGTERM, SIGHUP] { signal(number, SIG_IGN); changes.append(kevent(ident: UInt(number), filter: Int16(EVFILT_SIGNAL), flags: UInt16(EV_ADD | EV_ENABLE), fflags: 0, data: 0, udata: nil)) }
    try need(kevent(queue, &changes, Int32(changes.count), nil, 0, nil) == 0)
    var currentOwner = parent
    var activeInput: Int32 = 0; var activeOutput: Int32 = 3
    var held = false;var commitReady=false; var pendingOwner: NativeProcess?; var pendingPeer: NativeProcess?
    var warm: WarmHostHandoff?; var lastWarm: WarmHostHandoff?
    var observerInput: Int32 = -1; var observerOutput: Int32 = -1
    var ownerBundle = bundle
    var nextSource = ""; var nextVersion = ""; var session = ""
    var bootSession = ""; var enrollmentHash = ""; var guestStateHash = ""; var rootAgent = ""
    // A committed warm candidate is a child of the old Host. Its legitimate
    // reparenting when that Host retires must not change PID/UID/birth custody.
    let owner = { try need(occurrence(try NativeProcess(currentOwner.pid), currentOwner)) }
    lifetimeDiagnosticPhase = .launch_frame
    let request = try object(line(0, until: now() + 15, live: owner), keys: ["kind", "nonce", "tartExecutable", "cloneDirectory", "configurationSha256", "vmId", "catalogSha256"])
    lifetimeDiagnosticPhase = .launch_fields
    guard var nonce = request["nonce"] as? String, let executable = request["tartExecutable"] as? String, let clone = request["cloneDirectory"] as? String, let configurationHash = request["configurationSha256"] as? String, let vm = request["vmId"] as? String, let catalogHash = request["catalogSha256"] as? String else { throw rejectedLifetime() }
    try need(request["kind"] as? String == (retained ? "aglit-customer-tart-lifetime-launch-retained-v1" : "aglit-customer-tart-lifetime-launch-v1") && matches(nonce, "^[0-9a-f]{64}$") && matches(configurationHash, "^[0-9a-f]{64}$") && matches(catalogHash, "^[0-9a-f]{64}$") && matches(vm, "^aglit-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"))
    try need(executable.count <= 4096 && clone.count <= 4096 && !executable.unicodeScalars.contains { $0.value < 32 } && !clone.unicodeScalars.contains { $0.value < 32 } && executable.hasSuffix("/tart.app/Contents/MacOS/tart"))
    lifetimeDiagnosticPhase = .clone_layout
    let cloneURL = URL(fileURLWithPath: clone)
    try need(cloneURL.lastPathComponent == vm && cloneURL.deletingLastPathComponent().lastPathComponent == "vms" && cloneURL.deletingLastPathComponent().deletingLastPathComponent().lastPathComponent == "tart")
    let home = cloneURL.deletingLastPathComponent().deletingLastPathComponent().path
    let profile = try originalFactoryProfile(clone: clone, vm: vm)
    let restoreDirectory = URL(fileURLWithPath: home).deletingLastPathComponent().path
    let retainedMaterial = retained ? try RetainedFactoryMaterial(profile: profile, currentBundle: bundle, catalogHash: catalogHash, vm: vm, clone: clone, configurationHash: configurationHash, parent: parent) : nil
    let materialBundle = retainedMaterial?.bundle ?? bundle
    let holdFile = URL(fileURLWithPath: home).deletingLastPathComponent().path + "/update-continuation.json"
    lifetimeDiagnosticPhase = .clone_directories
    let heldDirectories = try [profile, profile + "/customer-mac-factory-v1", restoreDirectory, home, cloneURL.deletingLastPathComponent().path, clone].map { ($0, try directory($0)) }
    lifetimeDiagnosticPhase = .config_file
    let config = clone + "/config.json"; let (configFD, configStamp) = try regular(config, maximum: 65536, privateFile: true); defer { close(configFD) }
    lifetimeDiagnosticPhase = .tart_file
    let (tartFD, tartStamp) = try regular(executable, maximum: tartBytes, privateFile: false); defer { close(tartFD) }
    let catalogPath = materialBundle + "/Contents/Resources/customer-mac-factory.json"
    var media: [(Int32,String,stat)] = []
    for leaf in ["disk.img","nvram.bin"] {
        let name = clone+"/"+leaf
        let (fd,stamp) = try regular(name,maximum:Int64.max,privateFile:true); media.append((fd,name,stamp))
    }
    defer {for (fd,_,_) in media {close(fd)}}
    let (catalogFD, catalogStamp) = try regular(catalogPath, maximum: 65536, privateFile: false); defer { close(catalogFD) }
    let (helperFD, helperStamp) = try regular(ownPath, maximum: 4194304, privateFile: false); defer { close(helperFD) }
    let vncPath = materialBundle + "/Contents/Resources/customer-mac-vnc-client"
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
        try retainedMaterial?.check()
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
    defer { if !settled && !held && warm == nil { do { try tart.stop(); try groupSettled() } catch { emitLifetimeDiagnostic(.owned_child_cleanup); _exit(3) } } }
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
        var value: [String: Any] = ["kind": kind, "nonce": nonce, "guardianPid": getpid(), "parentPid": ownerPid, "tartPid": tart.pid, "uid": getuid(), "tartStartSeconds": tart.original!.seconds, "tartStartMicros": tart.original!.micros, "configurationSha256": configurationHash, "warmHostHandoffVersion": 1]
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
        if held || warm != nil {
            // An armed handoff is a preservation hold, never a lease timeout.
            // Identity failure refuses claims while retaining our unreaped child.
            do { try vmLive() } catch { usleep(100000); continue }
        } else { try custody(); try vmLive(); try need(now() < leaseDeadline) }
        if !held && !sentVnc && !tart.privateVnc.isEmpty { try writeBytes(4, tart.privateVnc); sentVnc = true }
        var event = kevent(); var timeout = timespec(tv_sec: 0, tv_nsec: 0)
        let events = kevent(queue, nil, 0, &event, 1, &timeout)
        if !held && warm == nil { try need(events == 0 || (events < 0 && errno == EINTR)) }
        if let endpoint, let accepted = try endpoint.acceptOne() {
            var keep = false
            do {
                let actual = try peer(accepted)
                let data = try line(accepted, until: now() + 1, live: vmLive)
                guard let value = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw rejectedLifetime() }
                if value["kind"] as? String == "aglit-customer-tart-lifetime-warm-claim-v1" {
                    let claim = try object(data, keys: ["kind", "nonce", "requestId", "sessionId", "vmId", "configurationSha256"])
                    guard let warm else { throw rejectedLifetime() }
                    try need(claim["requestId"] as? String == warm.requestId && claim["sessionId"] as? String == warm.sessionId && claim["vmId"] as? String == vm && claim["configurationSha256"] as? String == configurationHash)
                    try vmLive(); try warm.admit(accepted, peer: actual, nonce: claim["nonce"] as! String); keep = true
                    var proof = admission("aglit-customer-tart-lifetime-continued-v1", nonce: warm.candidateNonce, peerPid: actual.pid, ownerPid: warm.candidate!.pid)
                    proof["kind"] = "aglit-customer-tart-lifetime-warm-standby-v1"; proof["sessionId"] = warm.sessionId; proof["requestId"] = warm.requestId
                    try writePublic(accepted, proof, until: now() + 2)
                    var context: [String: Any] = ["kind": "aglit-customer-tart-lifetime-context-v1", "catalogPath": try material(catalogFD, catalogPath, catalogStamp), "catalogSha256": catalogHash, "originalBundle": try originalBundle(), "tartExecutable": try material(tartFD, executable, tartStamp), "endpoint": endpoint.path, "sessionId": warm.sessionId]
                    for (key, item) in warm.preservation { context[key] = item }
                    try writePublic(accepted, context, until: now() + 2)
                    // No private VNC credential or viewer authority in standby.
                } else if value["kind"] as? String == "aglit-customer-tart-lifetime-inspect-v1" {
                    let input=try object(data,keys:["kind","nonce"]),challenge=input["nonce"] as! String
                    try need(held && matches(challenge,"^[a-f0-9]{64}$"));try vmLive()
                    let me=try NativeProcess(getpid())
                    try writePublic(accepted,["kind":"aglit-customer-tart-lifetime-preserved-v1","nonce":challenge,"sessionId":session,"guardianPid":getpid(),"guardianSeconds":me.seconds,"guardianMicros":me.micros,"tartPid":tart.pid,"tartSeconds":tart.original!.seconds,"tartMicros":tart.original!.micros,"uid":getuid(),"vmId":vm,"configurationSha256":configurationHash,"catalogSha256":catalogHash,"sourceCommit":nextSource,"version":nextVersion,"phase":"held"],until:now()+2)
                } else if value["kind"] as? String == "aglit-customer-tart-lifetime-viewer-v1" {
                    let input = try object(data, keys: ["kind", "nonce"])
                    let viewerNonce = input["nonce"] as! String; try need(matches(viewerNonce, "^[0-9a-f]{64}$"))
                    let owner = pendingOwner ?? currentOwner
                    try need(!held || pendingOwner != nil)
                    try need(actual.parent == UInt32(owner.pid) && occurrence(try NativeProcess(owner.pid), owner) && processPath(actual.pid) == material(vncFD, vncPath, vncStamp))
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
                    try writePublic(accepted, ["kind":"aglit-customer-tart-lifetime-context-v1", "catalogPath":try material(catalogFD,catalogPath,catalogStamp), "catalogSha256":catalogHash,"originalBundle":try originalBundle(), "tartExecutable":try material(tartFD,executable,tartStamp), "endpoint":endpoint.path, "sessionId":session,"bootSessionUuid":bootSession,"enrollmentSha256":enrollmentHash,"guestStateSha256":guestStateHash,"rootEmployeeId":rootAgent], until: now() + 2)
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
        // The standby channel is not the old owner's lease channel. Only an
        // original-owner commit can enable the candidate completion handshake.
        if let handoff = warm, handoff.channel >= 0 {
            var waiting = pollfd(fd: handoff.channel, events: Int16(POLLIN), revents: 0)
            if poll(&waiting, 1, 0) > 0 && waiting.revents & Int16(POLLIN) != 0 {
                do {
                    let data = try line(handoff.channel, until: now() + 1, live: vmLive)
                    guard let raw = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw rejectedLifetime() }
                    if raw["kind"] as? String == "aglit-customer-tart-lifetime-warm-complete-v1" {
                        let frame = try object(data, keys: ["kind", "nonce", "requestId", "sessionId"])
                        try handoff.markComplete(frame); try vmLive()
                        try writePublic(handoff.channel, handoff.reply("warm-complete", nonce: handoff.candidateNonce), until: now() + 2)
                    } else {
                        let frame = try object(data, keys: ["kind", "nonce"])
                        try need(frame["kind"] as? String == "aglit-customer-tart-lifetime-lease-v1" && frame["nonce"] as? String == handoff.candidateNonce && currentOwner == handoff.candidate)
                        try vmLive()
                        let next = try handoff.activate()
                        if observerInput > 3 { close(observerInput) }
                        observerInput = activeInput; observerOutput = activeOutput
                        activeInput = next; activeOutput = next; nonce = handoff.candidateNonce
                        lastWarm = handoff; warm = nil; held = false; leaseDeadline = now() + 30; buffered.removeAll()
                    }
                } catch { /* Unknown completion keeps the same VM held; never replay or stop. */ }
            }
        }
        if observerInput >= 0, let completed = lastWarm {
            var waiting = pollfd(fd: observerInput, events: Int16(POLLIN), revents: 0)
            if poll(&waiting, 1, 0) > 0 {
                do {
                    let data = try line(observerInput, until: now() + 1, live: vmLive)
                    guard let raw = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw rejectedLifetime() }
                    if raw["kind"] as? String == "aglit-customer-tart-lifetime-lease-v1" {
                        let frame = try object(data, keys: ["kind", "nonce"])
                        try need(frame["nonce"] as? String == completed.oldNonce)
                    } else {
                        let frame = try object(data, keys: ["kind", "nonce", "requestId", "sessionId"])
                        try need(frame["kind"] as? String == "aglit-customer-tart-lifetime-warm-status-v1" && NativeProcess(completed.oldOwner.pid) == completed.oldOwner)
                        try completed.assertBinding(frame, nonce: completed.oldNonce)
                        try writePublic(observerOutput, completed.status(nonce: completed.oldNonce), until: now() + 2)
                    }
                } catch { if observerInput > 3 { close(observerInput) }; observerInput = -1; observerOutput = -1 }
            }
        }
        if activeInput < 0 { usleep(50000); continue }
        var input = pollfd(fd: activeInput, events: Int16(POLLIN), revents: 0)
        let ready = poll(&input, 1, 50); if ready < 0 && errno == EINTR { continue }
        if ready == 0 { continue }
        var byte: UInt8 = 0; let count = read(activeInput, &byte, 1)
        if count != 1 {
            if held || warm != nil { if activeInput > 3 { close(activeInput) }; activeInput = -1; pendingOwner = nil; pendingPeer = nil;commitReady=false; buffered.removeAll(); continue }
            throw rejectedLifetime()
        }
        if byte != 10 { buffered.append(byte); if buffered.count > 1024 { if !held { throw rejectedLifetime() }; buffered.removeAll() }; continue }
        var armRequest=false
        do {
            guard let raw = try JSONSerialization.jsonObject(with: buffered) as? [String: Any] else { throw rejectedLifetime() }
            // Refusing a warm transition never becomes an implicit ordinary
            // Stop, even when no hold has been admitted for that request.
            armRequest = (raw["kind"] as? String)?.hasPrefix("aglit-customer-tart-lifetime-warm-") == true
            if raw["kind"] as? String == "aglit-customer-tart-lifetime-warm-prepare-v1" {
                armRequest = true
                try need(!held && warm == nil && occurrence(try NativeProcess(currentOwner.pid), currentOwner) && !tart.privateVnc.isEmpty)
                currentOwner = try NativeProcess(currentOwner.pid)
                let frame = try object(buffered, keys: ["kind", "nonce", "requestId", "nextSourceCommit", "nextVersion", "receiptSha256", "bootSessionUuid", "enrollmentSha256", "guestStateSha256", "rootEmployeeId"])
                try need(frame["nonce"] as? String == nonce)
                let previous = try hostEntry(ownerBundle)
                try need(frame["nextSourceCommit"] as? String != previous.0 && frame["nextVersion"] as? String != previous.1)
                try custody(); try vmLive(); if endpoint == nil { endpoint = try UpdateEndpoint() }
                let originalMaterial = ["originalBundle": try originalBundle(), "catalogPath": try material(catalogFD, catalogPath, catalogStamp), "catalogSha256": catalogHash, "tartExecutable": try material(tartFD, executable, tartStamp)]
                let handoff = try WarmHostHandoff(frame: frame, profile: profile, endpoint: endpoint!.path, owner: currentOwner, nonce: nonce, originalMaterial: originalMaterial)
                // From the first external ledger write onward, uncertainty is a
                // native preservation hold. The old Host remains sole authority.
                warm = handoff
                try handoff.record("armed", extra: ["guardianPid": getpid(), "tartPid": tart.pid, "uid": getuid(), "vmId": vm, "cloneDirectory": clone, "configurationSha256": configurationHash, "catalogSha256": catalogHash])
                try writePublic(activeOutput, ["kind": "aglit-customer-tart-lifetime-warm-prepared-v1", "nonce": nonce, "requestId": handoff.requestId, "receiptSha256": handoff.receiptHash, "nextSourceCommit": handoff.source, "nextVersion": handoff.version, "guardianPid": getpid(), "tartPid": tart.pid, "sessionId": handoff.sessionId, "endpoint": endpoint!.path, "configurationSha256": configurationHash, "vmId": vm, "cloneDirectory": clone], until: now() + 2)
            } else if raw["kind"] as? String == "aglit-customer-tart-lifetime-warm-status-v1" {
                let frame = try object(buffered, keys: ["kind", "nonce", "requestId", "sessionId"])
                guard let handoff = warm ?? lastWarm else { throw rejectedLifetime() }
                try need(NativeProcess(handoff.oldOwner.pid) == handoff.oldOwner)
                try handoff.assertBinding(frame, nonce: nonce); try vmLive()
                try writePublic(activeOutput, handoff.status(nonce: nonce), until: now() + 2)
            } else if raw["kind"] as? String == "aglit-customer-tart-lifetime-warm-commit-v1" {
                let frame = try object(buffered, keys: ["kind", "nonce", "requestId", "sessionId", "candidatePid", "candidateSeconds", "candidateMicros", "readyProofSha256"])
                guard let handoff = warm else { throw rejectedLifetime() }
                try need(currentOwner == handoff.oldOwner); try vmLive()
                currentOwner = try handoff.commit(frame); ownerBundle = handoff.candidateBundle
                try writePublic(activeOutput, handoff.reply("warm-committed", nonce: nonce), until: now() + 2)
                try writePublic(handoff.channel, handoff.reply("warm-active", nonce: handoff.candidateNonce), until: now() + 2)
                try writePublic(handoff.channel, ["kind": "aglit-customer-tart-lifetime-private-vnc-v1", "bytes": tart.privateVnc.base64EncodedString()], until: now() + 2)
            } else if raw["kind"] as? String == "aglit-customer-tart-lifetime-warm-abort-v1" {
                let frame = try object(buffered, keys: ["kind", "nonce", "requestId", "sessionId"])
                guard let handoff = warm else { throw rejectedLifetime() }
                try need(currentOwner == handoff.oldOwner); try vmLive(); try handoff.abort(frame)
                try writePublic(activeOutput, handoff.reply("warm-aborted", nonce: nonce), until: now() + 2)
                lastWarm = handoff; warm = nil; leaseDeadline = now() + 30
            } else if raw["kind"] as? String == "aglit-customer-tart-lifetime-update-v1" {
                armRequest=true
                try need(!held && warm == nil && pendingOwner == nil)
                let arm = try object(buffered, keys: ["kind", "nonce", "nextSourceCommit", "nextVersion", "bootSessionUuid", "enrollmentSha256", "guestStateSha256", "rootEmployeeId"])
                try need(arm["nonce"] as? String == nonce)
                let source = arm["nextSourceCommit"] as! String; let version = arm["nextVersion"] as! String
                let boot = arm["bootSessionUuid"] as! String; let enrollment = arm["enrollmentSha256"] as! String; let state = arm["guestStateSha256"] as! String;let agent = arm["rootEmployeeId"] as! String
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
            if !held && warm == nil && !armRequest { throw error }
            // A refused arm retains the ordinary old owner/leases. Uncertainty
            // after external hold creation retains native preservation instead.
            // Unknown or malformed input never becomes an implicit Stop.
        }
        buffered.removeAll(keepingCapacity: true)
      } catch {
        if !held && warm == nil { throw error }
        // An armed owner never exits through the ordinary lease/cleanup path.
        // Unknown native preservation stays held and refuses all new claims.
        usleep(100000)
      }
    }
}

func runProxy(parent: NativeProcess, bundle: String, standby: Bool = false) throws {
    let owner = { try need(getppid() == parent.pid && occurrence(try NativeProcess(parent.pid), parent)) }
    let inputKeys: Set<String> = standby ? ["kind","nonce","cloneDirectory","configurationSha256","vmId","requestId"] : ["kind","nonce","cloneDirectory","configurationSha256","vmId"]
    let input = try object(line(0, until: now()+10, live: owner), keys: inputKeys)
    try need(input["kind"] as? String == (standby ? "aglit-customer-tart-lifetime-warm-continue-v1" : "aglit-customer-tart-lifetime-continue-v1"))
    let clone = input["cloneDirectory"] as! String; let nonce = input["nonce"] as! String; let config = input["configurationSha256"] as! String; let vm = input["vmId"] as! String
    try need(matches(nonce,"^[0-9a-f]{64}$") && matches(config,"^[0-9a-f]{64}$") && URL(fileURLWithPath:clone).lastPathComponent == vm && clone.hasSuffix("/tart/vms/"+vm))
    _ = try directory(clone)
    let restoreDirectory = URL(fileURLWithPath:clone).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
    let profile = standby ? try originalFactoryProfile(clone: clone, vm: vm) : restoreDirectory
    let record = standby ? URL(fileURLWithPath: bundle).deletingLastPathComponent().path + "/guardian-warm-armed.json" : restoreDirectory + "/update-continuation.json"
    let (fd,stamp) = try regular(record,maximum:8192,privateFile:true); defer {close(fd)}
    guard let hold = try JSONSerialization.jsonObject(with:readHeld(fd,maximum:8192)) as? [String:Any], let endpoint = hold["endpoint"] as? String, let guardianPid = hold["guardianPid"] as? Int32, let session = hold["sessionId"] as? String else {throw rejectedLifetime()}
    let entry = try hostEntry(bundle)
    try need(hold["kind"] as? String == (standby ? "aglit-customer-tart-warm-ledger-v1" : "aglit-customer-tart-lifetime-update-hold-v1") && hold["phase"] as? String == (standby ? "armed" : "held") && hold["sourceCommit"] as? String == entry.0 && hold["version"] as? String == entry.1 && hold["vmId"] as? String == vm && hold["configurationSha256"] as? String == config && hold["uid"] as? UInt32 == getuid())
    if standby {
        try need(bundle == profile + "/host-generations/" + entry.0 + "/Aglit AI.app" && input["requestId"] as? String == hold["requestId"] as? String)
    }
    try stable(fd,record,stamp)
    let channel = try connectPrivate(endpoint); defer {close(channel)}
    let guardian = try peer(channel); try need(guardian.pid == guardianPid)
    try publisher(try originalGuardianImage(guardian.pid),rule:appRule,noEntitlements:true,pid:guardian.pid)
    let alive = { try owner(); try need(occurrence(try peer(channel),guardian)) }
    var claim: [String: Any] = ["kind": standby ? "aglit-customer-tart-lifetime-warm-claim-v1" : "aglit-customer-tart-lifetime-update-claim-v1", "nonce":nonce,"sessionId":session,"vmId":vm,"configurationSha256":config]
    if standby { claim["requestId"] = input["requestId"] }
    try writePublic(channel, claim, until:now()+2)
    let admission = try line(channel,until:now()+(standby ? 20 : 5),live:alive)
    let context = try line(channel,until:now()+5,live:alive)
    func privateFrame(_ data: Data) throws {
        let secret = try object(data, keys: ["kind", "bytes"])
        try need(secret["kind"] as? String == "aglit-customer-tart-lifetime-private-vnc-v1")
        guard var bytes = Data(base64Encoded: secret["bytes"] as! String) else { throw rejectedLifetime() }
        defer { bytes.resetBytes(in: 0..<bytes.count) }
        try need(bytes.count > 0 && bytes.count <= 1024); try writeBytes(4, bytes)
    }
    try writeBytes(3,admission+Data([10])); try writeBytes(5,context+Data([10]))
    if !standby { try privateFrame(line(channel, until: now()+5, live: alive)) }
    while true {
        try alive()
        var descriptors = [pollfd(fd:0,events:Int16(POLLIN),revents:0),pollfd(fd:channel,events:Int16(POLLIN),revents:0)]
        let ready = poll(&descriptors,2,100); if ready < 0 && errno == EINTR {continue}; try need(ready>=0)
        if descriptors[0].revents != 0 {
            let data = try line(0,until:now()+2,live:alive)
            guard let value = try JSONSerialization.jsonObject(with:data) as? [String:Any] else {throw rejectedLifetime()}
            let kind = value["kind"] as? String
            let keys: Set<String>
            switch kind {
            case "aglit-customer-tart-lifetime-update-v1": keys = ["kind","nonce","nextSourceCommit","nextVersion","bootSessionUuid","enrollmentSha256","guestStateSha256","rootEmployeeId"]
            case "aglit-customer-tart-lifetime-warm-prepare-v1": keys = ["kind","nonce","requestId","nextSourceCommit","nextVersion","receiptSha256","bootSessionUuid","enrollmentSha256","guestStateSha256","rootEmployeeId"]
            case "aglit-customer-tart-lifetime-warm-status-v1", "aglit-customer-tart-lifetime-warm-abort-v1", "aglit-customer-tart-lifetime-warm-complete-v1": keys = ["kind","nonce","requestId","sessionId"]
            case "aglit-customer-tart-lifetime-warm-commit-v1": keys = ["kind","nonce","requestId","sessionId","candidatePid","candidateSeconds","candidateMicros","readyProofSha256"]
            case "aglit-customer-tart-lifetime-lease-v1": keys = ["kind","nonce"]
            default: throw rejectedLifetime()
            }
            let frame = try object(data,keys:keys); try need(frame["nonce"] as? String == nonce)
            try writeBytes(channel,data+Data([10]))
        }
        if descriptors[1].revents != 0 {
            let data = try line(channel, until:now()+2, live:alive)
            let value = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            if value?["kind"] as? String == "aglit-customer-tart-lifetime-private-vnc-v1" { try privateFrame(data) }
            else { try writeBytes(3, data+Data([10])) }
        }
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
    try need(CommandLine.arguments.count == 2 && ["--launch-private","--launch-retained-private","--continue-private","--standby-private"].contains(CommandLine.arguments[1]) && getuid() > 0 && getuid() == geteuid() && getpgrp() == getpid() && FileManager.default.currentDirectoryPath == "/")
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
    if ["--launch-private", "--launch-retained-private"].contains(CommandLine.arguments[1]) {try runGuardian(parent:parent,bundle:bundle,ownPath:ownPath,retained:CommandLine.arguments[1] == "--launch-retained-private")}
    else {try runProxy(parent:parent,bundle:bundle,standby:CommandLine.arguments[1] == "--standby-private")}
}

@main struct CustomerTartLifetime {
    static func main() { do { try run(); exit(0) } catch LifetimeRejected.unavailable(let phase) { emitLifetimeDiagnostic(phase); exit(2) } catch { emitLifetimeDiagnostic(lifetimeDiagnosticPhase); exit(2) } }
}
