// Atomic ownership of one fixed Tart child. Public launch material only; no
// credential, shell, process-name lookup, recovery/adoption or general executor.
import Foundation
import Darwin
import Security
import CryptoKit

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
func publisher(_ file: String, rule: String, noEntitlements: Bool, pid: Int32? = nil) throws {
    var requirement: SecRequirement?; var code: SecStaticCode?; var information: CFDictionary?
    try need(SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess)
    if let pid {
        var running: SecCode?
        try need(SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: NSNumber(value: pid)] as CFDictionary, [], &running) == errSecSuccess && SecCodeCheckValidity(running!, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess && SecCodeCopyStaticCode(running!, [], &code) == errSecSuccess)
    } else {
        try need(SecStaticCodeCreateWithPath(URL(fileURLWithPath: file) as CFURL, [], &code) == errSecSuccess)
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
final class OwnedTart {
    private(set) var pid: pid_t = 0
    private(set) var original: NativeProcess?
    private(set) var reaped = false
    private(set) var status: Int32 = 0
    func start(executable: String, vm: String, home: String) throws {
        lifetimeDiagnosticPhase = .child_spawn_actions
        var actions: posix_spawn_file_actions_t?; var attributes: posix_spawnattr_t?
        try need(posix_spawn_file_actions_init(&actions) == 0 && posix_spawnattr_init(&attributes) == 0)
        defer { posix_spawn_file_actions_destroy(&actions); posix_spawnattr_destroy(&attributes) }
        try need(posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0) == 0 && posix_spawn_file_actions_addinherit_np(&actions, STDOUT_FILENO) == 0 && posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0) == 0 && posix_spawn_file_actions_addclose(&actions, 3) == 0)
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
func run() throws {
    try need(CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--launch-private" && getuid() > 0 && getuid() == geteuid() && getpgrp() == getpid() && FileManager.default.currentDirectoryPath == "/")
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
    for fd: Int32 in [0, 1, 3] { try privatePipe(fd, parent: parent.pid) }
    lifetimeDiagnosticPhase = .nonblocking_pipes
    try nonblocking(0); try nonblocking(3)
    signal(SIGPIPE, SIG_IGN); signal(SIGCHLD, SIG_DFL)
    lifetimeDiagnosticPhase = .event_queue
    let queue = kqueue(); try need(queue >= 0); defer { close(queue) }; try need(fcntl(queue, F_SETFD, FD_CLOEXEC) == 0)
    var changes: [kevent] = []
    for number in [SIGINT, SIGTERM, SIGHUP] { signal(number, SIG_IGN); changes.append(kevent(ident: UInt(number), filter: Int16(EVFILT_SIGNAL), flags: UInt16(EV_ADD | EV_ENABLE), fflags: 0, data: 0, udata: nil)) }
    changes.append(kevent(ident: UInt(parent.pid), filter: Int16(EVFILT_PROC), flags: UInt16(EV_ADD | EV_ENABLE | EV_ONESHOT), fflags: UInt32(NOTE_EXIT), data: 0, udata: nil))
    try need(kevent(queue, &changes, Int32(changes.count), nil, 0, nil) == 0)
    let owner = { try need(getppid() == parent.pid && NativeProcess(parent.pid) == parent) }
    lifetimeDiagnosticPhase = .launch_frame
    let request = try object(line(0, until: now() + 15, live: owner), keys: ["kind", "nonce", "tartExecutable", "cloneDirectory", "configurationSha256", "vmId"])
    lifetimeDiagnosticPhase = .launch_fields
    guard let nonce = request["nonce"] as? String, let executable = request["tartExecutable"] as? String, let clone = request["cloneDirectory"] as? String, let configurationHash = request["configurationSha256"] as? String, let vm = request["vmId"] as? String else { throw rejectedLifetime() }
    try need(request["kind"] as? String == "aglit-customer-tart-lifetime-launch-v1" && matches(nonce, "^[0-9a-f]{64}$") && matches(configurationHash, "^[0-9a-f]{64}$") && matches(vm, "^aglit-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"))
    try need(executable.count <= 4096 && clone.count <= 4096 && !executable.unicodeScalars.contains { $0.value < 32 } && !clone.unicodeScalars.contains { $0.value < 32 } && executable.hasSuffix("/tart.app/Contents/MacOS/tart"))
    lifetimeDiagnosticPhase = .clone_layout
    let cloneURL = URL(fileURLWithPath: clone)
    try need(cloneURL.lastPathComponent == vm && cloneURL.deletingLastPathComponent().lastPathComponent == "vms" && cloneURL.deletingLastPathComponent().deletingLastPathComponent().lastPathComponent == "tart")
    let home = cloneURL.deletingLastPathComponent().deletingLastPathComponent().path
    lifetimeDiagnosticPhase = .clone_directories
    let heldDirectories = try [home, cloneURL.deletingLastPathComponent().path, clone].map { ($0, try directory($0)) }
    lifetimeDiagnosticPhase = .config_file
    let config = clone + "/config.json"; let (configFD, configStamp) = try regular(config, maximum: 65536, privateFile: true); defer { close(configFD) }
    lifetimeDiagnosticPhase = .tart_file
    let (tartFD, tartStamp) = try regular(executable, maximum: tartBytes, privateFile: false); defer { close(tartFD) }
    lifetimeDiagnosticPhase = .input_digests
    try need(tartStamp.st_size == tartBytes && tartStamp.st_uid == getuid() && tartStamp.st_mode & 0o022 == 0 && hash(tartFD, maximum: tartBytes) == tartHash && hash(configFD, maximum: 65536) == configurationHash)
    lifetimeDiagnosticPhase = .tart_publisher
    try publisher(executable, rule: tartRule, noEntitlements: false)
    var ownedChildStarted = false; var observedConfigStamp = configStamp
    let custody = {
        lifetimeDiagnosticPhase = .parent_custody
        try owner(); lifetimeDiagnosticPhase = .config_stability
        if ownedChildStarted { observedConfigStamp = try stableConfiguration(configFD, config, configStamp, configurationHash) }
        else { try stable(configFD, config, configStamp) }
        lifetimeDiagnosticPhase = .tart_stability
        try stable(tartFD, executable, tartStamp)
        lifetimeDiagnosticPhase = .directory_stability
        for (name, original) in heldDirectories { try need(sameDirectory(original, directory(name))) }
        lifetimeDiagnosticPhase = .parent_events
        var event = kevent(); var timeout = timespec(tv_sec: 0, tv_nsec: 0)
        let events = kevent(queue, nil, 0, &event, 1, &timeout)
        try need(events == 0 || (events < 0 && errno == EINTR))
        lifetimeDiagnosticPhase = .input_custody
        var byte: UInt8 = 0
        let count = recv(0, &byte, 1, MSG_PEEK | MSG_DONTWAIT)
        try need(count > 0 || (count < 0 && [EAGAIN, EINTR].contains(errno)))
    }
    try custody(); lifetimeDiagnosticPhase = .process_group
    try groupSettled(); lifetimeDiagnosticPhase = .config_unlocked
    try need(!exclusiveLock(configFD))
    let tart = OwnedTart(); var settled = false
    defer { if !settled { do { try tart.stop(); try groupSettled() } catch { emitLifetimeDiagnostic(.owned_child_cleanup); _exit(3) } } }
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
        try need(now() < lockDeadline)
        lifetimeDiagnosticPhase = .config_child_descriptor
        if let fd = try tart.configDescriptor(observedConfigStamp), try exclusiveLock(configFD, owner: tart.pid) {
            try custody(); lifetimeDiagnosticPhase = .config_lock_proof
            try need(try tart.configDescriptor(observedConfigStamp, originalFD: fd) != nil && exclusiveLock(configFD, owner: tart.pid))
            configChildFD = fd
        }
        else { usleep(50000) }
    }
    lifetimeDiagnosticPhase = .admission_frame
    try writePublic(3, ["kind": "aglit-customer-tart-lifetime-admitted-v1", "nonce": nonce, "guardianPid": getpid(), "parentPid": parent.pid, "tartPid": tart.pid, "uid": getuid(), "tartStartSeconds": tart.original!.seconds, "tartStartMicros": tart.original!.micros, "configurationSha256": configurationHash], until: now() + 5)
    var leaseDeadline = now() + 30; var buffered = Data()
    while true {
        lifetimeDiagnosticPhase = .child_exit
        if try tart.collect() { try groupSettled(); settled = true; try need(tart.status == 0); return }
        try custody(); lifetimeDiagnosticPhase = .child_live
        try tart.live(); lifetimeDiagnosticPhase = .lease_deadline
        try need(now() < leaseDeadline)
        lifetimeDiagnosticPhase = .config_lock_proof
        try need(try tart.configDescriptor(observedConfigStamp, originalFD: configChildFD) != nil && exclusiveLock(configFD, owner: tart.pid))
        try custody(); lifetimeDiagnosticPhase = .config_lock_proof
        try need(try tart.configDescriptor(observedConfigStamp, originalFD: configChildFD) != nil && exclusiveLock(configFD, owner: tart.pid))
        lifetimeDiagnosticPhase = .lease_input
        var input = pollfd(fd: 0, events: Int16(POLLIN), revents: 0)
        let ready = poll(&input, 1, 100); if ready < 0 && errno == EINTR { continue }; try need(ready >= 0 && input.revents & Int16(POLLERR | POLLNVAL) == 0)
        if ready == 0 { continue }
        var byte: UInt8 = 0; try need(read(0, &byte, 1) == 1)
        if byte == 10 {
            lifetimeDiagnosticPhase = .lease_frame
            let lease = try object(buffered, keys: ["kind", "nonce"])
            try need(lease["kind"] as? String == "aglit-customer-tart-lifetime-lease-v1" && lease["nonce"] as? String == nonce)
            buffered.removeAll(keepingCapacity: true); leaseDeadline = now() + 30
        } else { buffered.append(byte); try need(buffered.count <= 256) }
    }
}
@main struct CustomerTartLifetime {
    static func main() { do { try run(); exit(0) } catch LifetimeRejected.unavailable(let phase) { emitLifetimeDiagnostic(phase); exit(2) } catch { emitLifetimeDiagnostic(lifetimeDiagnosticPhase); exit(2) } }
}
