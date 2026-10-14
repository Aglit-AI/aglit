import Foundation
import Darwin
import Security

// One retained connection, no reconnect or command interpretation. All RPC framing
// lives in the signed app; stdin/stdout are private binary pipes, never logs.
enum Rejected: Error { case guardFailed }
func require(_ value: Bool) throws { if !value { throw Rejected.guardFailed } }
func integer(_ text: String, maximum: Int64) throws -> Int64 {
    try require(text.range(of: "^[1-9][0-9]{0,9}$", options: .regularExpression) != nil)
    guard let value = Int64(text), value <= maximum else { throw Rejected.guardFailed }
    return value
}
func clock() -> Double {
    var value = timespec(); if clock_gettime(CLOCK_MONOTONIC, &value) != 0 { _exit(2) }
    return Double(value.tv_sec) + Double(value.tv_nsec) / 1_000_000_000
}
func pipe(_ fd: Int32) throws {
    var info = stat(); try require(fstat(fd, &info) == 0 && isatty(fd) == 0)
    try require((info.st_mode & S_IFMT) == S_IFIFO || (info.st_mode & S_IFMT) == S_IFSOCK)
}
func nonblocking(_ fd: Int32) throws {
    let flags = fcntl(fd, F_GETFL); try require(flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0)
    try require(fcntl(fd, F_SETFD, FD_CLOEXEC) == 0)
}
struct ChannelProcess: Equatable {
    let pid: Int32; let parent: UInt32; let uid: UInt32; let seconds: UInt64; let micros: UInt64
    init(_ pid: Int32) throws {
        var info = proc_bsdinfo()
        try require(pid > 0 && proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size)) == MemoryLayout<proc_bsdinfo>.size && info.pbi_pid == UInt32(pid) && info.pbi_status != 5)
        self.pid = pid; parent = info.pbi_ppid; uid = info.pbi_uid; seconds = info.pbi_start_tvsec; micros = info.pbi_start_tvusec
    }
}
func channelPath(_ pid: Int32) throws -> String {
    var bytes = [CChar](repeating: 0, count: 4096)
    try require(proc_pidpath(pid, &bytes, UInt32(bytes.count)) > 0); return String(cString: bytes)
}
func channelPublisher(_ pid: Int32, noEntitlements: Bool) throws {
    var code: SecCode?; var staticCode: SecStaticCode?; var requirement: SecRequirement?; var information: CFDictionary?
    let rule = "anchor apple generic and certificate leaf[subject.OU] = \"8DVJD3J343\" and certificate leaf[subject.CN] = \"Developer ID Application: Aglit AI, Inc. (8DVJD3J343)\""
    try require(SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: NSNumber(value: pid)] as CFDictionary, [], &code) == errSecSuccess && SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess && SecCodeCheckValidity(code!, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess && SecCodeCopyStaticCode(code!, [], &staticCode) == errSecSuccess && SecCodeCopySigningInformation(staticCode!, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess)
    let values = information! as NSDictionary
    try require((values[kSecCodeInfoFlags] as? NSNumber).map { $0.uint32Value & 0x10000 != 0 } == true)
    if noEntitlements { try require(((values[kSecCodeInfoEntitlementsDict] as? NSDictionary)?.count ?? 0) == 0) }
}
func peer(_ fd: Int32, expected: pid_t, parent: pid_t, guardian: pid_t) throws -> () throws -> Void {
    var pid: pid_t = 0; var size = socklen_t(MemoryLayout<pid_t>.size)
    try require(getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0 && size == MemoryLayout<pid_t>.size && pid == expected)
    var uid: uid_t = 0; var gid: gid_t = 0
    try require(getpeereid(fd, &uid, &gid) == 0 && uid == getuid())
    let app = try ChannelProcess(parent); let owner = try ChannelProcess(guardian); let tart = try ChannelProcess(expected)
    try require(app.uid == getuid() && owner.uid == getuid() && tart.uid == getuid() && owner.parent == UInt32(parent) && tart.parent == UInt32(guardian) && getpgid(guardian) == guardian && getpgid(expected) == guardian)
    let appPath = try channelPath(parent); try require(appPath.hasSuffix("/Aglit AI.app/Contents/MacOS/Aglit AI"))
    let bundle = URL(fileURLWithPath: appPath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
    let guardianPath = bundle + "/Contents/Resources/customer-tart-lifetime"
    try require(channelPath(guardian) == guardianPath)
    try channelPublisher(parent, noEntitlements: false); try channelPublisher(guardian, noEntitlements: true)
    return {
        try require(getppid() == parent && ChannelProcess(parent) == app && ChannelProcess(guardian) == owner && ChannelProcess(expected) == tart && channelPath(guardian) == guardianPath && getpgid(guardian) == guardian && getpgid(expected) == guardian)
    }
}
func same(_ a: stat, _ b: stat) -> Bool { a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_uid == b.st_uid && a.st_mode == b.st_mode }
func writeBounded(_ fd: Int32, _ data: Data, deadline: Double) throws {
    var offset = 0
    while offset < data.count {
        try require(clock() < deadline)
        let count = data.withUnsafeBytes { Darwin.write(fd, $0.baseAddress!.advanced(by: offset), data.count - offset) }
        if count > 0 { offset += count; continue }
        try require(count < 0 && (errno == EAGAIN || errno == EINTR))
        var wait = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
        try require(poll(&wait, 1, 50) >= 0 || errno == EINTR)
    }
}
func relay(_ fd: Int32, deadline: Double, live: () throws -> Void) throws {
    let maximum = 65536
    var outgoing = Data(); var incoming = Data(); var ended = false; var peerEnded = false
    defer { outgoing.resetBytes(in: outgoing.startIndex..<outgoing.endIndex); incoming.resetBytes(in: incoming.startIndex..<incoming.endIndex) }
    func readInto(_ source: Int32, _ buffer: inout Data) throws -> Bool {
        var bytes = [UInt8](repeating: 0, count: maximum - buffer.count)
        defer { _ = bytes.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) } }
        let count = bytes.withUnsafeMutableBytes { Darwin.read(source, $0.baseAddress!, $0.count) }
        if count == 0 { return false }
        if count < 0 { try require(errno == EAGAIN || errno == EINTR); return true }
        buffer.append(contentsOf: bytes.prefix(count)); return true
    }
    func drain(_ target: Int32, _ buffer: inout Data) throws {
        guard !buffer.isEmpty else { return }
        let count = buffer.withUnsafeBytes { Darwin.write(target, $0.baseAddress!, buffer.count) }
        if count < 0 { try require(errno == EAGAIN || errno == EINTR); return }
        try require(count > 0)
        buffer.resetBytes(in: buffer.startIndex..<(buffer.startIndex + count)); buffer.removeFirst(count)
    }
    while true {
        try live()
        try require(clock() < deadline)
        // EOF comes only after the parent has finished/aborted its one HTTP/2 call.
        if (ended && outgoing.isEmpty) || (peerEnded && incoming.isEmpty && outgoing.isEmpty) { return }
        var events = [pollfd(fd: STDIN_FILENO, events: !ended && outgoing.count < maximum ? Int16(POLLIN) : 0, revents: 0),
                      pollfd(fd: fd, events: (!peerEnded && incoming.count < maximum ? Int16(POLLIN) : 0) | (!outgoing.isEmpty ? Int16(POLLOUT) : 0), revents: 0),
                      pollfd(fd: STDOUT_FILENO, events: !incoming.isEmpty ? Int16(POLLOUT) : 0, revents: 0)]
        let count = poll(&events, nfds_t(events.count), 50)
        if count < 0 { try require(errno == EINTR); continue }
        for event in events { try require(event.revents & Int16(POLLERR | POLLNVAL) == 0) }
        if events[0].revents & Int16(POLLIN | POLLHUP) != 0 && !ended && outgoing.count < maximum {
            ended = try !readInto(STDIN_FILENO, &outgoing)
        }
        if events[1].revents & Int16(POLLOUT) != 0 { try drain(fd, &outgoing) }
        if events[1].revents & Int16(POLLIN | POLLHUP) != 0 && !peerEnded && incoming.count < maximum {
            peerEnded = try !readInto(fd, &incoming) // EOF ends this exact connection; never reconnects
            if peerEnded { try require(outgoing.isEmpty) }
        }
        if events[2].revents & Int16(POLLOUT) != 0 { try drain(STDOUT_FILENO, &incoming) }
    }
}
func run() throws {
    let args = CommandLine.arguments
    try require(args.count == 6 && args[1] == "--stdio")
    let expected = pid_t(try integer(args[2], maximum: Int64(Int32.max)))
    let parent = pid_t(try integer(args[3], maximum: Int64(Int32.max)))
    let budget = try integer(args[4], maximum: 180000)
    let guardian = pid_t(try integer(args[5], maximum: Int64(Int32.max)))
    try require(getuid() > 0 && getuid() == geteuid() && parent == getppid())
    try pipe(STDIN_FILENO); try pipe(STDOUT_FILENO); try pipe(3)
    signal(SIGPIPE, SIG_IGN); signal(SIGTERM) { _ in _exit(2) }; signal(SIGINT) { _ in _exit(2) }
    let deadline = clock() + Double(budget) / 1000
    var directory = stat(); try require(stat(".", &directory) == 0 && directory.st_uid == getuid() &&
                                       directory.st_mode & S_IFMT == S_IFDIR && directory.st_mode & 0o077 == 0)
    let config = open("config.json", O_RDONLY | O_NOFOLLOW | O_CLOEXEC); try require(config >= 0); defer { close(config) }
    var file = stat(); try require(fstat(config, &file) == 0 && file.st_uid == getuid() && file.st_mode & S_IFMT == S_IFREG && file.st_nlink == 1 && file.st_mode & 0o077 == 0)
    var lock = flock(l_start: 0, l_len: 0, l_pid: 0, l_type: Int16(F_RDLCK), l_whence: Int16(SEEK_SET))
    try require(fcntl(config, F_GETLK, &lock) == 0 && lock.l_type == Int16(F_WRLCK) && lock.l_pid == expected)
    var before = stat(); try require(lstat("control.sock", &before) == 0 && before.st_uid == getuid() && before.st_mode & S_IFMT == S_IFSOCK)
    let fd = socket(AF_UNIX, SOCK_STREAM, 0); try require(fd >= 0); defer { close(fd) }
    try nonblocking(fd); try nonblocking(STDIN_FILENO); try nonblocking(STDOUT_FILENO); try nonblocking(3)
    var address = sockaddr_un(); address.sun_family = sa_family_t(AF_UNIX)
    let name = Array("control.sock".utf8) + [0]
    withUnsafeMutableBytes(of: &address.sun_path) { bytes in bytes.copyBytes(from: name) }
    address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    let result = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    if result != 0 {
        try require(errno == EINPROGRESS || errno == EAGAIN)
        while true {
            try require(clock() < deadline); var wait = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
            let ready = poll(&wait, 1, 50); if ready < 0 { try require(errno == EINTR); continue }; if ready == 0 { continue }
            var error: Int32 = 0; var length = socklen_t(MemoryLayout<Int32>.size)
            try require(getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &length) == 0 && error == 0); break
        }
    }
    let live = try peer(fd, expected: expected, parent: parent, guardian: guardian)
    var after = stat(); try require(lstat("control.sock", &after) == 0 && same(before, after))
    var currentDirectory = stat(); try require(stat(".", &currentDirectory) == 0 && same(directory, currentDirectory))
    let admission: [String: Any] = ["kind": "customer-tart-peer-connected-v1", "helperPid": getpid(), "parentPid": parent,
        "peerPid": expected, "guardianPid": guardian, "uid": getuid(), "socketDev": String(before.st_dev), "socketIno": String(before.st_ino)]
    var bytes = try JSONSerialization.data(withJSONObject: admission, options: [.sortedKeys]); bytes.append(10)
    try writeBounded(3, bytes, deadline: deadline); close(3)
    // This SAME checked fd is the only destination for all later credential-bearing bytes.
    try relay(fd, deadline: deadline, live: live)
}
@main struct CustomerTartChannel {
    static func main() { do { try run(); exit(0) } catch { exit(2) } }
}
