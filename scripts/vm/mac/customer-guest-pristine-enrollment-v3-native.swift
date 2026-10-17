// Versioned shared-admin-v1 worker. Legacy v2 source and receipts remain unchanged.
import Foundation
import CryptoKit
import Darwin
import IOKit
import Security

enum EnrollmentRejected: Error { case guardFailed }
func require(_ condition: @autoclosure () throws -> Bool) throws {
    if try !condition() { throw EnrollmentRejected.guardFailed }
}
func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) != nil
}
let workerPath = "/usr/local/libexec/aglit-customer/customer-guest-enrollment"
let agentPath = "/usr/local/libexec/aglit-customer/tart-guest-agent"
let servicePath = "/Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist"
let sshServicePath = "/Library/LaunchDaemons/ai.aglit.customer-ssh.plist"
let workerSchemaPath = "/usr/local/libexec/aglit-customer/customer-guest-pristine-enrollment-v3.schema.json"
let factoryRoot = "/private/var/db/aglit-customer-factory"
let sshRoot = "/private/etc/ssh"
let accountHome = "/Users/admin"
let publicEnvironment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": "/var/root",
    "USER": "root", "LOGNAME": "root", "LANG": "en_US.UTF-8", "LC_ALL": "en_US.UTF-8"]
let guestSshConfiguration = Data(("HostKey /etc/ssh/ssh_host_ed25519_key\nAllowUsers admin\nAuthenticationMethods publickey\n" +
    "PubkeyAuthentication yes\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n" +
    "PermitUserEnvironment no\nPermitUserRC no\nAllowAgentForwarding no\nX11Forwarding no\n" +
    "Subsystem sftp /usr/libexec/sftp-server\n").utf8)

// Input is a flat, bounded ASCII string map. Duplicate keys, escapes, nested
// values and unknown fields are rejected rather than hidden by JSONSerialization.
func stringMap(_ data: Data) throws -> [String: String] {
    let bytes = [UInt8](data); var cursor = 0
    func space() { while cursor < bytes.count && [9, 10, 13, 32].contains(bytes[cursor]) { cursor += 1 } }
    func token(_ expected: UInt8) throws { space(); try require(cursor < bytes.count && bytes[cursor] == expected); cursor += 1 }
    func string() throws -> String {
        try token(34); let start = cursor
        while cursor < bytes.count && bytes[cursor] != 34 {
            try require(bytes[cursor] >= 32 && bytes[cursor] <= 126 && bytes[cursor] != 92)
            cursor += 1
        }
        try require(cursor < bytes.count && cursor - start <= 4096)
        let value = String(decoding: bytes[start..<cursor], as: UTF8.self); cursor += 1; return value
    }
    try token(123); var result = [String: String](); space()
    if cursor < bytes.count && bytes[cursor] == 125 { cursor += 1 }
    else {
        while true {
            let key = try string(); try require(result[key] == nil); try token(58)
            result[key] = try string(); space(); try require(cursor < bytes.count && result.count <= 32)
            if bytes[cursor] == 125 { cursor += 1; break }
            try token(44)
        }
    }
    space(); try require(cursor == bytes.count); return result
}

struct FileStamp: Equatable {
    let device: Int32, inode: UInt64, mode: UInt16, uid: UInt32, gid: UInt32, size: Int64
    let modified: Int, modifiedNano: Int, changed: Int, changedNano: Int
    init(_ value: stat) {
        device = value.st_dev; inode = value.st_ino; mode = value.st_mode; uid = value.st_uid
        gid = value.st_gid; size = value.st_size; modified = value.st_mtimespec.tv_sec
        modifiedNano = value.st_mtimespec.tv_nsec; changed = value.st_ctimespec.tv_sec
        changedNano = value.st_ctimespec.tv_nsec
    }
}
final class Custody {
    var directories = [String: (Int32, FileStamp)]()
    var files = [String: FileStamp]()
    deinit { for item in directories.values { close(item.0) } }
    func directory(_ path: String, privateDirectory: Bool = false) throws -> Int32 {
        try require(path.hasPrefix("/") && !path.contains("//") && !path.contains("/../"))
        if directories["/"] == nil {
            let fd = open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW); try require(fd >= 0)
            var info = stat(); try require(fstat(fd, &info) == 0); directories["/"] = (fd, FileStamp(info))
        }
        var fd = directories["/"]!.0; var current = ""
        for part in path.split(separator: "/") {
            try require(part != "." && part != ".."); current += "/" + part
            if directories[current] == nil {
                let child = openat(fd, String(part), O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
                try require(child >= 0); var info = stat()
                if fstat(child, &info) != 0 || info.st_uid != 0 || (info.st_mode & 0o022) != 0 {
                    close(child); throw EnrollmentRejected.guardFailed
                }
                directories[current] = (child, FileStamp(info))
            }
            fd = directories[current]!.0
        }
        if privateDirectory { var info = stat(); try require(fstat(fd, &info) == 0 && (info.st_mode & 0o777) == 0o700) }
        return fd
    }
    func read(_ path: String, maximum: Int, privateFile: Bool = false) throws -> Data {
        let url = URL(fileURLWithPath: path); let parent = try directory(url.deletingLastPathComponent().path)
        let fd = openat(parent, url.lastPathComponent, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        try require(fd >= 0); defer { close(fd) }; var info = stat()
        try require(fstat(fd, &info) == 0 && (info.st_mode & S_IFMT) == S_IFREG && info.st_uid == 0 &&
            (info.st_mode & 0o022) == 0 && info.st_nlink == 1 && info.st_size >= 0 && info.st_size <= Int64(maximum))
        if privateFile { try require((info.st_mode & 0o777) == 0o600) }
        let before = FileStamp(info); if let old = files[path] { try require(old == before) }; files[path] = before
        var bytes = Data(count: Int(info.st_size)); var total = 0
        while total < bytes.count {
            let pending = bytes.count - total
            let count = bytes.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress!.advanced(by: total), pending) }
            try require(count > 0); total += count
        }
        try require(fstat(fd, &info) == 0 && FileStamp(info) == before); return bytes
    }
    func stable() throws {
        for (path, item) in directories {
            var info = stat(); try require(lstat(path, &info) == 0 && info.st_dev == item.1.device &&
                info.st_ino == item.1.inode && info.st_uid == 0 && info.st_mode == item.1.mode)
        }
        for (path, before) in files { var info = stat(); try require(lstat(path, &info) == 0 && FileStamp(info) == before) }
    }
    func privateKeyMetadata(_ path: String) throws {
        let url = URL(fileURLWithPath: path); let parent = try directory(url.deletingLastPathComponent().path)
        let fd = openat(parent, url.lastPathComponent, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        try require(fd >= 0); defer { close(fd) }; var info = stat()
        try require(fstat(fd, &info) == 0 && (info.st_mode & S_IFMT) == S_IFREG && info.st_uid == 0 &&
            (info.st_mode & 0o777) == 0o600 && info.st_nlink == 1 && info.st_size > 0 && info.st_size < 16384)
        let before = FileStamp(info); if let old = files[path] { try require(old == before) }; files[path] = before
    }
}

func sha256(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
func command(_ executable: String, _ arguments: [String], allowFailure: Bool = false) throws -> (Int32, String) {
    // Keep every owned native command in this attached RPC's process group.
    // Foundation Process does not expose this admission/supervision contract.
    try require(getpgrp() == getpid())
    var output = [Int32](repeating: -1, count: 2); var errors = output
    try require(pipe(&output) == 0 && pipe(&errors) == 0)
    defer { for fd in output + errors where fd >= 0 { close(fd) } }
    let null = open("/dev/null", O_RDONLY | O_CLOEXEC); try require(null >= 0); defer { close(null) }
    var actions: posix_spawn_file_actions_t? = nil; var attributes: posix_spawnattr_t? = nil
    try require(posix_spawn_file_actions_init(&actions) == 0)
    defer { posix_spawn_file_actions_destroy(&actions) }
    try require(posix_spawnattr_init(&attributes) == 0)
    defer { posix_spawnattr_destroy(&attributes) }
    try require(posix_spawnattr_setpgroup(&attributes, getpgrp()) == 0 &&
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_CLOEXEC_DEFAULT)) == 0)
    try require(posix_spawn_file_actions_addchdir_np(&actions, "/") == 0)
    for (from, to) in [(null, STDIN_FILENO), (output[1], STDOUT_FILENO), (errors[1], STDERR_FILENO)] {
        try require(posix_spawn_file_actions_adddup2(&actions, from, to) == 0)
    }
    for fd in output + errors + [null] { try require(posix_spawn_file_actions_addclose(&actions, fd) == 0) }
    var argv = ([executable] + arguments).map { strdup($0) } + [nil]
    var environment = publicEnvironment.sorted { $0.key < $1.key }.map { strdup($0.key + "=" + $0.value) } + [nil]
    defer { for pointer in argv + environment { free(pointer) } }
    try require(argv.dropLast().allSatisfy { $0 != nil } && environment.dropLast().allSatisfy { $0 != nil })
    var pid: pid_t = 0
    let launched = argv.withUnsafeMutableBufferPointer { argvBuffer in
        environment.withUnsafeMutableBufferPointer { environmentBuffer in
            posix_spawn(&pid, executable, &actions, &attributes, argvBuffer.baseAddress!, environmentBuffer.baseAddress!)
        }
    }
    try require(launched == 0 && pid > 1); var reaped = false; var completed = false; var waitStatus: Int32 = 0
    close(output[1]); output[1] = -1; close(errors[1]); errors[1] = -1
    defer {
        if !reaped {
            // Only this still-unreaped child PID can receive a leader signal.
            // Cancellation never creates an escaping detached process group.
            for signal in [SIGTERM, SIGKILL] {
                kill(pid, signal); let until = ProcessInfo.processInfo.systemUptime + 2
                while !reaped && ProcessInfo.processInfo.systemUptime < until {
                    let result = waitpid(pid, &waitStatus, WNOHANG)
                    if result == pid || (result == -1 && errno == ECHILD) { reaped = true }
                    else { usleep(10000) }
                }
                if reaped { break }
            }
        }
        // A descendant may retain a pipe after its leader exited. The live
        // verified worker still owns the attached group, even after PID reaping.
        // Abnormal completion ends that exact group; never signal a reused PID.
        if !completed && getpgrp() == getpid() { kill(-getpgrp(), SIGKILL) }
    }
    let handles = [output[0], errors[0]]
    var live = [true, true]; var captured = [Data(), Data()]
    let deadline = ProcessInfo.processInfo.systemUptime + 20
    for fd in handles { try require(fcntl(fd, F_SETFL, O_NONBLOCK) == 0) }
    while live.contains(true) || !reaped {
        try require(ProcessInfo.processInfo.systemUptime < deadline)
        if !reaped {
            let result = waitpid(pid, &waitStatus, WNOHANG)
            try require(result == 0 || result == pid || (result == -1 && errno == EINTR))
            reaped = result == pid
        }
        var waiting = handles.enumerated().map { pollfd(fd: live[$0.offset] ? $0.element : -1, events: Int16(POLLIN), revents: 0) }
        try require(poll(&waiting, 2, 100) >= 0)
        for index in 0..<2 where live[index] && waiting[index].revents != 0 {
            var bytes = [UInt8](repeating: 0, count: 4096)
            let count = Darwin.read(handles[index], &bytes, bytes.count)
            if count == 0 { live[index] = false }
            else if count < 0 { try require(errno == EAGAIN || errno == EINTR) }
            else {
                try require(captured[0].count + captured[1].count + count <= 65536)
                captured[index].append(contentsOf: bytes.prefix(count))
            }
        }
    }
    let status = (waitStatus & 0x7f) == 0 ? (waitStatus >> 8) & 0xff : 128 + (waitStatus & 0x7f)
    try require(reaped && (allowFailure || status == 0))
    completed = true
    return (status, String(decoding: captured[0] + captured[1], as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
}

@_silgen_name("proc_pidpath") func nativePidPath(_ pid: Int32, _ buffer: UnsafeMutableRawPointer, _ size: UInt32) -> Int32
@_silgen_name("proc_pidinfo") func nativePidInfo(_ pid: Int32, _ flavor: Int32, _ argument: UInt64, _ buffer: UnsafeMutableRawPointer, _ size: Int32) -> Int32
@_silgen_name("_NSGetEnviron") func nativeEnvironment() -> UnsafeMutablePointer<UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?>
func processPath(_ pid: Int32) throws -> String {
    var bytes = [CChar](repeating: 0, count: 4096)
    try require(nativePidPath(pid, &bytes, UInt32(bytes.count)) > 0); return String(cString: bytes)
}
func parentGuard() throws {
    try require(getuid() == 0 && geteuid() == 0 && getpgrp() == getpid() && FileManager.default.currentDirectoryPath == "/")
    try require(try processPath(getpid()) == workerPath && processPath(getppid()) == agentPath)
    var info = [UInt8](repeating: 0, count: 136)
    try require(nativePidInfo(getppid(), 3, 0, &info, 136) == 136)
    func field(_ offset: Int) -> UInt32 { info.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: offset, as: UInt32.self) } }
    try require(field(12) == UInt32(getppid()) && field(16) == 1 && field(20) == 0 && field(28) == 0)
    for (key, value) in publicEnvironment {
        try require(getenv(key).map { String(cString: $0) } == value)
    }
}
func rejectEnvironmentOverrides() throws {
    // Read only bounded variable names, never decode arbitrary values. Hardened
    // binaries with no loader/debug entitlements are separately required: this
    // gate cannot undo pre-main injection into an unsealed executable.
    let pointer = nativeEnvironment().pointee; try require(pointer != nil); let environment = pointer!
    var index = 0
    while let entry = environment[index] {
        try require(index < 32); var count = 0
        while entry[count] != 0 && entry[count] != 61 { try require(count < 128); count += 1 }
        try require(entry[count] == 61)
        let name = String(decoding: UnsafeBufferPointer(start: UnsafeRawPointer(entry).assumingMemoryBound(to: UInt8.self), count: count), as: UTF8.self)
        try require(publicEnvironment[name] != nil)
        index += 1
    }
}
func signedArtifact(_ path: String) throws {
    var code: SecStaticCode?; var requirement: SecRequirement?; var information: CFDictionary?
    try require(SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &code) == errSecSuccess)
    let publisher = "anchor apple generic and certificate leaf[subject.OU] = \"8DVJD3J343\" and certificate leaf[subject.CN] = \"Developer ID Application: Aglit AI, Inc. (8DVJD3J343)\""
    try require(SecRequirementCreateWithString(publisher as CFString, [], &requirement) == errSecSuccess)
    try require(SecStaticCodeCheckValidity(code!, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess)
    try require(SecCodeCopySigningInformation(code!, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess)
    let values = information! as NSDictionary
    try require((values[kSecCodeInfoFlags] as? NSNumber).map { $0.uint32Value & 0x10000 != 0 } == true)
    try require(((values[kSecCodeInfoEntitlementsDict] as? NSDictionary)?.count ?? 0) == 0)
    if values[kSecCodeInfoEntitlements] != nil { try require(values[kSecCodeInfoEntitlementsDict] is NSDictionary) }
}

func privateInput() throws -> Data {
    var info = stat(); try require(isatty(STDIN_FILENO) == 0 && fstat(STDIN_FILENO, &info) == 0 &&
        (info.st_mode & S_IFMT) == S_IFIFO && info.st_uid == 0 && (info.st_mode & 0o077) == 0)
    let deadline = ProcessInfo.processInfo.systemUptime + 30; var result = Data()
    while true {
        try require(ProcessInfo.processInfo.systemUptime < deadline)
        var waiting = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
        let available = poll(&waiting, 1, 1000); try require(available >= 0)
        if available == 0 { continue }
        var bytes = [UInt8](repeating: 0, count: 4096)
        let count = Darwin.read(STDIN_FILENO, &bytes, bytes.count); try require(count >= 0)
        if count == 0 { break }; try require(result.count + count <= 16384); result.append(contentsOf: bytes.prefix(count))
        bytes.withUnsafeMutableBytes { memset($0.baseAddress, 0, $0.count) }
    }
    try require(!result.isEmpty); return result
}
func machineIdentity() throws -> (String, String) {
    try require(try command("/usr/sbin/sysctl", ["-n", "hw.model"]).1 == "VirtualMac2,1")
    let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"))
    try require(service != 0); defer { IOObjectRelease(service) }
    let serial = IORegistryEntryCreateCFProperty(service, "IOPlatformSerialNumber" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? String
    try require(serial != nil && matches(serial!, "^[A-Za-z0-9]{8,32}$"))
    let result = try command("/usr/sbin/networksetup", ["-getmacaddress", "en0"]).1
    let pieces = result.split(separator: " "); let mac = String(pieces.last ?? "").lowercased()
    try require(matches(mac, "^[0-9a-f]{2}(:[0-9a-f]{2}){5}$"))
    let first = UInt8(mac.prefix(2), radix: 16)!; try require(first & 3 == 2)
    return (mac, serial!)
}
func completedSetupMarker() throws {
    var info = stat()
    try require(lstat("/private/var/db/.AppleSetupDone", &info) == 0 && (info.st_mode & S_IFMT) == S_IFREG &&
        info.st_uid == 0 && info.st_nlink == 1 && (info.st_mode & 0o022) == 0)
}
func guestSshPolicy(_ custody: Custody) throws {
    guard let service = try PropertyListSerialization.propertyList(from: custody.read(sshServicePath, maximum: 16384), format: nil) as? [String: Any] else { throw EnrollmentRejected.guardFailed }
    let keys: Set<String> = ["Label", "ProgramArguments", "UserName", "RunAtLoad", "KeepAlive", "Disabled", "WorkingDirectory", "Umask", "EnvironmentVariables"]
    try require(Set(service.keys) == keys && service["Label"] as? String == "ai.aglit.customer-ssh" && service["UserName"] as? String == "root")
    try require(service["ProgramArguments"] as? [String] == ["/usr/sbin/sshd", "-D", "-e", "-f", "/private/etc/ssh/aglit_customer_sshd_config"] &&
        service["RunAtLoad"] as? Bool == false && service["KeepAlive"] as? Bool == true && service["Disabled"] as? Bool == true &&
        service["WorkingDirectory"] as? String == "/" && service["Umask"] as? Int == 63 && service["EnvironmentVariables"] as? [String: String] == publicEnvironment)
}
func enableGuestSSH(_ custody: Custody) throws {
    try guestSshPolicy(custody); try custody.stable()
    _ = try command("/bin/launchctl", ["disable", "system/com.apple.screensharing"])
    _ = try command("/bin/launchctl", ["enable", "system/ai.aglit.customer-ssh"])
    _ = try command("/bin/launchctl", ["bootstrap", "system", sshServicePath])
}
func securityGuard(sshEnabled: Bool = false) throws {
    try require(try command("/usr/bin/csrutil", ["status"]).1 == "System Integrity Protection status: enabled.")
    try require(try command("/usr/bin/csrutil", ["authenticated-root", "status"]).1 == "Authenticated Root status: enabled.")
    try require(try command("/usr/sbin/spctl", ["--status"]).1 == "assessments enabled")
    try require(try command("/usr/bin/fdesetup", ["status"]).1 == "FileVault is Off.")
    let disabled = try command("/bin/launchctl", ["print-disabled", "system"]).1
    let screenOverride = "(?m)^\\s*\"com\\.apple\\.screensharing\"\\s*=>\\s*(true|false)\\s*$"
    if matches(disabled, screenOverride) {
        try require(matches(disabled, "(?m)^\\s*\"com\\.apple\\.screensharing\"\\s*=>\\s*true\\s*$"))
    } else {
        // No override is accepted only with a root-owned sealed-system default.
        let system = Custody()
        let bytes = try system.read("/System/Library/LaunchDaemons/com.apple.screensharing.plist", maximum: 16384)
        let service = try PropertyListSerialization.propertyList(from: bytes, format: nil) as? [String: Any]
        try require(service?["Label"] as? String == "com.apple.screensharing" && service?["Disabled"] as? Bool == true); try system.stable()
    }
    let screen = try command("/bin/launchctl", ["print", "system/com.apple.screensharing"], allowFailure: true)
    try require(screen.0 != 0 && screen.1.contains("Could not find service \"com.apple.screensharing\""))
    let appleSsh = try command("/bin/launchctl", ["print", "system/com.openssh.sshd"], allowFailure: true)
    try require(appleSsh.0 != 0 && appleSsh.1.contains("Could not find service \"com.openssh.sshd\""))
    let ssh = try command("/bin/launchctl", ["print", "system/ai.aglit.customer-ssh"], allowFailure: true)
    if sshEnabled {
        try require(ssh.0 == 0 && matches(ssh.1, "(?m)^\\s*program = /usr/sbin/sshd\\s*$") &&
            matches(ssh.1, "(?m)^\\s*pid = [1-9][0-9]*\\s*$") &&
            matches(disabled, "(?m)^\\s*\"ai\\.aglit\\.customer-ssh\"\\s*=>\\s*false\\s*$"))
    } else {
        try require(ssh.0 != 0 && ssh.1.contains("Could not find service \"ai.aglit.customer-ssh\""))
        try require(!matches(disabled, "(?m)^\\s*\"ai\\.aglit\\.customer-ssh\"\\s*=>\\s*false\\s*$"))
    }
}
