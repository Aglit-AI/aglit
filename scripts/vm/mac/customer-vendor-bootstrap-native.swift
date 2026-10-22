import Foundation
import CryptoKit
import Darwin
import IOKit
import Security
import OpenDirectory

enum EnrollmentRejected: Error { case guardFailed }
func require(_ condition: @autoclosure () throws -> Bool) throws {
    if try !condition() { throw EnrollmentRejected.guardFailed }
}
func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) != nil
}
let installedPath = "/usr/local/libexec/aglit-customer/customer-vendor-bootstrap"
let stateRoot = "/private/var/db/aglit-customer-vendor"
let accountHome = getpwnam("admin").map { String(cString: $0.pointee.pw_dir) } ?? ""
let publicEnvironment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": "/var/root",
    "USER": "root", "LOGNAME": "root", "LANG": "en_US.UTF-8", "LC_ALL": "en_US.UTF-8"]
var phase = "native-admission"
// Fixed native status only; never stringify an NSError or guest command output.
var nativeStatus: Int32? = nil
func sha256(_ bytes: Data) -> String { SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() }

struct Stamp: Equatable {
    let dev: Int32, ino: UInt64, uid: UInt32, gid: UInt32, mode: UInt16, links: UInt16, size: Int64
    let modified: Int, modifiedNano: Int, changed: Int, changedNano: Int
    init(_ st: stat) {
        dev = st.st_dev; ino = st.st_ino; uid = st.st_uid; gid = st.st_gid; mode = st.st_mode
        links = st.st_nlink; size = st.st_size; modified = st.st_mtimespec.tv_sec
        modifiedNano = st.st_mtimespec.tv_nsec; changed = st.st_ctimespec.tv_sec; changedNano = st.st_ctimespec.tv_nsec
    }
}
// Fixed paths only. User-owned ancestors are admitted only below the existing
// vendor admin home, never via a renderer/caller-selected pathname.
func directory(_ path: String) throws -> Int32 {
    try require(path.hasPrefix("/") && !path.contains("//") && !path.contains("/../"))
    var fd = open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW); try require(fd >= 0)
    do {
        var current = ""
        for part in path.split(separator: "/") {
            try require(part != "." && part != ".."); current += "/" + part
            let next = openat(fd, String(part), O_RDONLY | O_DIRECTORY | O_NOFOLLOW); try require(next >= 0)
            close(fd); fd = next; var st = stat()
            let expected: uid_t = current == accountHome || current.hasPrefix(accountHome + "/") ? 501 : 0
            try require(fstat(fd, &st) == 0 && st.st_uid == expected && st.st_mode & 0o022 == 0)
        }
        return fd
    } catch { close(fd); throw error }
}
func metadata(_ path: String, owner: uid_t, maximum: Int) throws -> Stamp {
    let url = URL(fileURLWithPath: path); let parent = try directory(url.deletingLastPathComponent().path)
    defer { close(parent) }; let fd = openat(parent, url.lastPathComponent, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    try require(fd >= 0); defer { close(fd) }; var st = stat()
    try require(fstat(fd, &st) == 0 && st.st_mode & S_IFMT == S_IFREG && st.st_uid == owner &&
        st.st_mode & 0o022 == 0 && st.st_nlink == 1 && st.st_size >= 0 && st.st_size <= maximum)
    return Stamp(st)
}
func readFile(_ path: String, owner: uid_t = 0, maximum: Int = 16384) throws -> Data {
    let before = try metadata(path, owner: owner, maximum: maximum)
    let url = URL(fileURLWithPath: path); let parent = try directory(url.deletingLastPathComponent().path)
    defer { close(parent) }; let fd = openat(parent, url.lastPathComponent, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    try require(fd >= 0); defer { close(fd) }; var st = stat(); try require(fstat(fd, &st) == 0 && Stamp(st) == before)
    var data = Data(count: Int(st.st_size)); var offset = 0
    while offset < data.count {
        let remaining = data.count - offset
        let count = data.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress!.advanced(by: offset), remaining) }
        try require(count > 0); offset += count
    }
    try require(fstat(fd, &st) == 0 && Stamp(st) == before && metadata(path, owner: owner, maximum: maximum) == before)
    return data
}
func absent(_ path: String) throws { var st = stat(); try require(lstat(path, &st) != 0 && errno == ENOENT) }
func writeFile(_ path: String, bytes: Data, owner: uid_t = 0, mode: mode_t = 0o600, replace: Stamp? = nil) throws {
    let url = URL(fileURLWithPath: path); let parent = try directory(url.deletingLastPathComponent().path)
    defer { close(parent) }; let temporary = ".aglit-new-" + UUID().uuidString.lowercased()
    let fd = openat(parent, temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode)
    try require(fd >= 0); defer { close(fd); unlinkat(parent, temporary, 0) }
    try require(fchmod(fd, mode) == 0 && fchown(fd, owner, owner == 501 ? 20 : 0) == 0)
    var count = 0
    while count < bytes.count {
        let size = bytes.withUnsafeBytes { Darwin.write(fd, $0.baseAddress!.advanced(by: count), bytes.count - count) }
        try require(size > 0); count += size
    }
    try require(fsync(fd) == 0)
    if let before = replace {
        try require(metadata(path, owner: before.uid, maximum: 1048576) == before &&
            renameat(parent, temporary, parent, url.lastPathComponent) == 0)
    } else {
        try require(linkat(parent, temporary, parent, url.lastPathComponent, 0) == 0 && unlinkat(parent, temporary, 0) == 0)
    }
    try require(fsync(parent) == 0 && readFile(path, owner: owner, maximum: max(16384, bytes.count)) == bytes)
}
func createDirectory(_ path: String, owner: uid_t = 0) throws {
    let url = URL(fileURLWithPath: path); let parent = try directory(url.deletingLastPathComponent().path); defer { close(parent) }
    try require(mkdirat(parent, url.lastPathComponent, 0o700) == 0 &&
        fchownat(parent, url.lastPathComponent, owner, owner == 501 ? 20 : 0, AT_SYMLINK_NOFOLLOW) == 0 && fsync(parent) == 0)
    let held = try directory(path); close(held)
}
func privateInput() throws -> Data {
    // Darwin creates anonymous pipes with mode 0660, and fchmod cannot change
    // them. Those bits do not grant filesystem access: no linked path exists.
    // Require an anonymous pipe from the admitted root/vendor owner; named FIFOs,
    // terminals, regular files and other modes remain inadmissible.
    var st = stat(); try require(isatty(0) == 0 && fstat(0, &st) == 0 && st.st_mode & S_IFMT == S_IFIFO &&
        st.st_nlink == 0 && ((st.st_uid == 0 && st.st_gid == 0) || (st.st_uid == 501 && st.st_gid == 20)) &&
        [mode_t(0o600), mode_t(0o660)].contains(st.st_mode & 0o7777))
    let deadline = ProcessInfo.processInfo.systemUptime + 30; var data = Data()
    while true {
        try require(ProcessInfo.processInfo.systemUptime < deadline)
        var wait = pollfd(fd: 0, events: Int16(POLLIN), revents: 0); try require(poll(&wait, 1, 1000) >= 0)
        if wait.revents == 0 { continue }; var bytes = [UInt8](repeating: 0, count: 4096)
        let count = Darwin.read(0, &bytes, bytes.count); try require(count >= 0)
        if count == 0 { break }; try require(data.count + count <= 8192); data.append(contentsOf: bytes.prefix(count))
        bytes.withUnsafeMutableBytes { _ = memset($0.baseAddress, 0, $0.count) }
    }
    return data
}
func signedSelf() throws {
    try require(getuid() == 0 && geteuid() == 0 && CommandLine.arguments == [installedPath, "--bootstrap"])
    // The vendor creates an attached RPC process group. sudo may keep its
    // monitor as the group leader; the fixed installer script must exec us.
    // Never admit an unrelated login/session group for descendant cancellation.
    if getpgrp() != getpid() {
        try require(getpgrp() == getppid())
        var path = [CChar](repeating: 0, count: 4096)
        try require(nativeProcessPath(getppid(), &path, UInt32(path.count)) > 0 && String(cString: path) == "/usr/bin/sudo")
    }
    _ = try metadata(installedPath, owner: 0, maximum: 1048576)
    var code: SecStaticCode?; var requirement: SecRequirement?; var information: CFDictionary?
    try require(SecStaticCodeCreateWithPath(URL(fileURLWithPath: installedPath) as CFURL, [], &code) == errSecSuccess)
    try require(SecRequirementCreateWithString(("identifier \"ai.aglit.customer.vendor-bootstrap-v1\" and anchor apple generic and certificate leaf[subject.OU] = \"8DVJD3J343\" and certificate leaf[subject.CN] = \"Developer ID Application: Aglit AI, Inc. (8DVJD3J343)\"") as CFString, [], &requirement) == errSecSuccess)
    try require(SecStaticCodeCheckValidity(code!, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess &&
        SecCodeCopySigningInformation(code!, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess)
    let info = information! as NSDictionary
    try require((info[kSecCodeInfoFlags] as? NSNumber).map { $0.uint32Value & 0x10000 != 0 } == true &&
        ((info[kSecCodeInfoEntitlementsDict] as? NSDictionary)?.count ?? 0) == 0)
}
@_silgen_name("proc_pidpath") func nativeProcessPath(_ pid: Int32, _ buffer: UnsafeMutableRawPointer, _ size: UInt32) -> Int32
func machineIdentity() throws -> (mac: String, serial: String, uuid: String) {
    try require(try command("/usr/sbin/sysctl", ["-n", "hw.model"]).1 == "VirtualMac2,1" &&
        command("/usr/bin/uname", ["-m"]).1 == "arm64")
    let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"))
    try require(service != 0); defer { IOObjectRelease(service) }
    func value(_ key: String) throws -> String {
        guard let result = IORegistryEntryCreateCFProperty(service, key as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? String else { throw EnrollmentRejected.guardFailed }
        return result
    }
    let serial = try value("IOPlatformSerialNumber"), uuid = try value("IOPlatformUUID").lowercased()
    let address = try command("/usr/sbin/networksetup", ["-getmacaddress", "en0"]).1
    let pattern = #"^Ethernet Address: ([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})(?: \(Device: en0\))?$"#
    let expression = try NSRegularExpression(pattern: pattern)
    let range = NSRange(address.startIndex..., in: address)
    guard let match = expression.firstMatch(in: address, range: range),
          let captured = Range(match.range(at: 1), in: address) else { throw EnrollmentRejected.guardFailed }
    let mac = String(address[captured]).lowercased()
    try require(matches(serial, "^[A-Za-z0-9]{8,32}$") && matches(uuid, "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$") &&
        matches(mac, "^[0-9a-f]{2}(:[0-9a-f]{2}){5}$") && UInt8(mac.prefix(2), radix: 16)! & 3 == 2)
    return (mac, serial, uuid)
}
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
            result[key] = try string(); space(); try require(cursor < bytes.count && result.count <= 16)
            if bytes[cursor] == 125 { cursor += 1; break }
            try token(44)
        }
    }
    space(); try require(cursor == bytes.count); return result
}

func command(_ executable: String, _ arguments: [String], allowFailure: Bool = false) throws -> (Int32, String) {
    // Keep every owned native command in this attached RPC's process group.
    // Foundation Process does not expose this admission/supervision contract.
    try require(getpgrp() > 1)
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
        if !completed && getpgrp() > 1 { kill(-getpgrp(), SIGKILL) }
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
