// Versioned shared-admin-v1 observer. Legacy v2 receipt admission remains frozen.
// Separate future signed offline payload. Frozen50d/21ae and their exec-wrapper are not changed.
// Invoke only this fixed path through pinned guest SSH + generated client key; sudo receives private stdin.
// This process observes native state. It never changes login, tokens, ownership, Sharing or credentials.
import Foundation
import Darwin
import Security
import CryptoKit
import OpenDirectory
import SystemConfiguration
import IOKit

enum DesktopObservationRejected: Error { case unavailable }
func observationRequire(_ condition: @autoclosure () throws -> Bool) throws {
    if try !condition() { throw DesktopObservationRejected.unavailable }
}
func observationMatch(_ value: String, _ pattern: String) -> Bool { value.range(of: pattern, options: .regularExpression) != nil }
func observationHash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
let observerPath = "/usr/local/libexec/aglit-customer/customer-guest-desktop-observer"
let observerFactoryRoot = "/private/var/db/aglit-customer-factory"
let observerWorkerPath = "/usr/local/libexec/aglit-customer/customer-guest-enrollment"
let observerPublicEnvironment = ["PATH":"/usr/bin:/bin:/usr/sbin:/sbin", "HOME":"/var/root", "USER":"root", "LOGNAME":"root", "LANG":"en_US.UTF-8", "LC_ALL":"en_US.UTF-8"]

struct ObserverProcess: Equatable {
    let pid: Int32; let uid: UInt32; let parent: UInt32; let seconds: UInt64; let micros: UInt64
    init(_ pid: Int32) throws {
        var info = proc_bsdinfo()
        try observationRequire(proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size)) == MemoryLayout<proc_bsdinfo>.size && info.pbi_pid == UInt32(pid) && info.pbi_status != 5)
        self.pid = pid; uid = info.pbi_uid; parent = info.pbi_ppid; seconds = info.pbi_start_tvsec; micros = info.pbi_start_tvusec
    }
}
func observerProcessPath(_ pid: Int32) throws -> String {
    var bytes = [CChar](repeating: 0, count: 4096)
    try observationRequire(proc_pidpath(pid, &bytes, UInt32(bytes.count)) > 0); return String(cString: bytes)
}
func observerSignature(_ path: String, apple: Bool = false) throws {
    var code: SecStaticCode?; var requirement: SecRequirement?; var information: CFDictionary?
    let rule = apple ? "anchor apple" : "anchor apple generic and certificate leaf[subject.OU] = \"8DVJD3J343\" and certificate leaf[subject.CN] = \"Developer ID Application: Aglit AI, Inc. (8DVJD3J343)\""
    try observationRequire(SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &code) == errSecSuccess &&
        SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess)
    try observationRequire(SecStaticCodeCheckValidity(code!, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures), requirement) == errSecSuccess)
    if !apple {
        try observationRequire(SecCodeCopySigningInformation(code!, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess)
        let values = information! as NSDictionary
        try observationRequire((values[kSecCodeInfoFlags] as? NSNumber).map { $0.uint32Value & 0x10000 != 0 } == true &&
            ((values[kSecCodeInfoEntitlementsDict] as? NSDictionary)?.count ?? 0) == 0)
    }
}
func observerRunningPublisher(_ pid: Int32, apple: Bool) throws {
    var code: SecCode?; var requirement: SecRequirement?
    let rule = apple ? "anchor apple" : "anchor apple generic and certificate leaf[subject.OU] = \"8DVJD3J343\" and certificate leaf[subject.CN] = \"Developer ID Application: Aglit AI, Inc. (8DVJD3J343)\""
    try observationRequire(SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: NSNumber(value: pid)] as CFDictionary, [], &code) == errSecSuccess &&
        SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess &&
        SecCodeCheckValidity(code!, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess)
}
struct ObserverStamp: Equatable {
    let device: dev_t; let inode: ino_t; let size: off_t; let links: nlink_t; let mode: mode_t; let uid: uid_t
    let modifiedSeconds: Int; let modifiedNanos: Int; let changedSeconds: Int; let changedNanos: Int
    init(_ s: stat) {
        device = s.st_dev; inode = s.st_ino; size = s.st_size; links = s.st_nlink; mode = s.st_mode; uid = s.st_uid
        modifiedSeconds = s.st_mtimespec.tv_sec; modifiedNanos = s.st_mtimespec.tv_nsec
        changedSeconds = s.st_ctimespec.tv_sec; changedNanos = s.st_ctimespec.tv_nsec
    }
}
final class ObserverFile {
    let path: String; let fd: Int32; let stamp: ObserverStamp
    init(_ path: String, limit: Int = 65536, privateFile: Bool = true) throws {
        self.path = path; fd = open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        try observationRequire(fd >= 0); var s = stat()
        if fstat(fd, &s) != 0 || s.st_mode & S_IFMT != S_IFREG || s.st_nlink != 1 || s.st_uid != 0 ||
            s.st_size < 1 || s.st_size > limit || s.st_mode & (privateFile ? 0o077 : 0o022) != 0 {
            close(fd); throw DesktopObservationRejected.unavailable
        }
        stamp = ObserverStamp(s); try stable()
    }
    deinit { close(fd) }
    func stable() throws {
        var held = stat(); var named = stat()
        try observationRequire(fstat(fd, &held) == 0 && lstat(path, &named) == 0 && ObserverStamp(held) == stamp && ObserverStamp(named) == stamp)
    }
    func read() throws -> Data {
        try stable(); let size = Int(stamp.size); var data = Data(count: size); var at = 0
        while at < size {
            let count = data.withUnsafeMutableBytes { pread(fd, $0.baseAddress!.advanced(by: at), size - at, off_t(at)) }
            try observationRequire(count > 0); at += count
        }
        try stable(); return data
    }
}
final class NativeDesktopObserver {
    let parent: ObserverProcess
    let deadline: Double
    let rootFD: Int32; let rootDevice: dev_t; let rootInode: ino_t
    let enrollment: ObserverFile; let publicHostKey: ObserverFile; let worker: ObserverFile
    let saved: [String: Any]
    var monitor: DispatchSourceTimer?
    init() throws {
        try observationRequire(getuid() == 0 && geteuid() == 0 && FileManager.default.currentDirectoryPath == "/")
        parent = try ObserverProcess(getppid()); try observationRequire(parent.uid == 0 && parent.pid > 1)
        try observationRequire(try observerProcessPath(getpid()) == observerPath && observerProcessPath(parent.pid) == "/usr/bin/sudo")
        try observerSignature(observerPath); try observerSignature("/usr/bin/sudo", apple: true); try observerSignature(observerWorkerPath)
        try observerRunningPublisher(parent.pid, apple: true); try observerRunningPublisher(getpid(), apple: false)
        if getpgrp() != getpid() { try observationRequire(setpgid(0, 0) == 0) }
        try observationRequire(getpgrp() == getpid()); deadline = ProcessInfo.processInfo.systemUptime + 60
        rootFD = open(observerFactoryRoot, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC); try observationRequire(rootFD >= 0)
        var root = stat(); try observationRequire(fstat(rootFD, &root) == 0 && root.st_mode & S_IFMT == S_IFDIR && root.st_uid == 0 && root.st_mode & 0o077 == 0)
        rootDevice = root.st_dev; rootInode = root.st_ino
        enrollment = try ObserverFile(observerFactoryRoot + "/enrollment.json")
        publicHostKey = try ObserverFile("/private/etc/ssh/ssh_host_ed25519_key.pub", limit: 256, privateFile: false)
        guard let receipt = try JSONSerialization.jsonObject(with: enrollment.read()) as? [String: Any] else { throw DesktopObservationRejected.unavailable }
        try observationRequire(receipt["kind"] as? String == "aglit-customer-mac-pristine-enrollment-receipt-v3" && receipt["status"] as? String == "enrolled" &&
            (receipt["workerSourceCommit"] as? String).map { observationMatch($0, "^[0-9a-f]{40}$") } == true &&
            receipt["credentialPolicy"] as? String == "shared-admin-v1" && receipt["credentialPolicyVerified"] as? Bool == true && receipt["guestUser"] as? String == "admin" &&
            (receipt["guestUid"] as? NSNumber)?.intValue == 501 && receipt["setupMode"] as? String == "pristine-first-boot")
        worker = try ObserverFile(observerWorkerPath, limit: 1048576, privateFile: false)
        let workerHash = SHA256.hash(data: try worker.read()).map { String(format: "%02x", $0) }.joined()
        try observationRequire(receipt["workerSha256"] as? String == workerHash)
        saved = receipt
        let timer = DispatchSource.makeTimerSource(queue: .global(qos: .utility)); monitor = timer
        timer.schedule(deadline: .now(), repeating: .milliseconds(100))
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            if (try? self.live()) == nil && getpgrp() == getpid() { kill(-getpgrp(), SIGKILL) }
        }; timer.resume()
    }
    deinit { monitor?.cancel(); close(rootFD) }
    func live() throws {
        try observationRequire(ProcessInfo.processInfo.systemUptime < deadline && getppid() == parent.pid && ObserverProcess(parent.pid) == parent && getpgrp() == getpid())
        var held = stat(); var named = stat()
        try observationRequire(fstat(rootFD, &held) == 0 && lstat(observerFactoryRoot, &named) == 0 && held.st_dev == rootDevice &&
            held.st_ino == rootInode && named.st_dev == rootDevice && named.st_ino == rootInode && named.st_uid == 0 && named.st_mode & 0o077 == 0)
        try enrollment.stable(); try publicHostKey.stable(); try worker.stable()
    }
    func command(_ path: String, _ args: [String], allowFailure: Bool = false) throws -> (Int32, String) {
        try live(); try observerSignature(path, apple: true)
        var out = [Int32](repeating: -1, count: 2); var errors = out
        try observationRequire(pipe(&out) == 0 && pipe(&errors) == 0)
        defer { for fd in out + errors where fd >= 0 { close(fd) } }
        let null = open("/dev/null", O_RDONLY | O_CLOEXEC); try observationRequire(null >= 0); defer { close(null) }
        var actions: posix_spawn_file_actions_t?; var attrs: posix_spawnattr_t?
        try observationRequire(posix_spawn_file_actions_init(&actions) == 0 && posix_spawnattr_init(&attrs) == 0)
        defer { posix_spawn_file_actions_destroy(&actions); posix_spawnattr_destroy(&attrs) }
        try observationRequire(posix_spawnattr_setpgroup(&attrs, getpgrp()) == 0 &&
            posix_spawnattr_setflags(&attrs, Int16(POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_CLOEXEC_DEFAULT)) == 0 && posix_spawn_file_actions_addchdir_np(&actions, "/") == 0)
        for (from, to) in [(null, STDIN_FILENO), (out[1], STDOUT_FILENO), (errors[1], STDERR_FILENO)] {
            try observationRequire(posix_spawn_file_actions_adddup2(&actions, from, to) == 0)
        }
        for fd in out + errors + [null] { try observationRequire(posix_spawn_file_actions_addclose(&actions, fd) == 0) }
        var argv = ([path] + args).map { strdup($0) } + [nil]
        var env = observerPublicEnvironment.sorted { $0.key < $1.key }.map { strdup($0.key + "=" + $0.value) } + [nil]
        defer { for p in argv + env { free(p) } }
        var pid: pid_t = 0
        try observationRequire(argv.withUnsafeMutableBufferPointer { a in env.withUnsafeMutableBufferPointer { e in posix_spawn(&pid, path, &actions, &attrs, a.baseAddress!, e.baseAddress!) } } == 0 && pid > 1)
        close(out[1]); out[1] = -1; close(errors[1]); errors[1] = -1
        var captured = [Data(), Data()]; var eof = [false,false]; var reaped = false; var completed = false; var status: Int32 = 0
        defer {
            for i in 0..<captured.count { captured[i].resetBytes(in: 0..<captured[i].count) }
            if !reaped {
                for sig in [SIGTERM, SIGKILL] {
                    kill(pid, sig); let until = ProcessInfo.processInfo.systemUptime + 1
                    while ProcessInfo.processInfo.systemUptime < until { let r = waitpid(pid, &status, WNOHANG); if r == pid || (r < 0 && errno == ECHILD) { reaped = true; break }; usleep(10000) }
                    if reaped { break }
                }
            }
            if !completed && getpgrp() == getpid() { kill(-getpgrp(), SIGKILL) }
        }
        let until = min(deadline, ProcessInfo.processInfo.systemUptime + 10)
        while !reaped || !eof.allSatisfy({ $0 }) {
            try live(); try observationRequire(ProcessInfo.processInfo.systemUptime < until)
            var waiting = [pollfd(fd: eof[0] ? -1 : out[0], events: Int16(POLLIN), revents: 0), pollfd(fd: eof[1] ? -1 : errors[0], events: Int16(POLLIN), revents: 0)]
            let result = poll(&waiting, 2, 100); if result < 0 && errno == EINTR { continue }; try observationRequire(result >= 0)
            for i in 0..<2 where !eof[i] && waiting[i].revents & Int16(POLLIN | POLLHUP) != 0 {
                var bytes = [UInt8](repeating: 0, count: 4096); let n = Darwin.read(i == 0 ? out[0] : errors[0], &bytes, bytes.count)
                try observationRequire(n >= 0); if n == 0 { eof[i] = true } else {
                    try observationRequire(captured[0].count + captured[1].count + n <= 65536); captured[i].append(contentsOf: bytes.prefix(n))
                }; bytes.withUnsafeMutableBytes { memset($0.baseAddress, 0, $0.count) }
            }
            if !reaped { let r = waitpid(pid, &status, WNOHANG); try observationRequire(r >= 0); if r == pid { reaped = true } }
        }
        try live(); try observationRequire(status & 0x7f == 0); let code = status >> 8 & 255
        try observationRequire(allowFailure || code == 0); completed = true
        return (code, String(decoding: captured[0] + captured[1], as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
    }
    func query() throws -> [String: String] {
        var st = stat(); try observationRequire(isatty(STDIN_FILENO) == 0 && fstat(STDIN_FILENO, &st) == 0 &&
            st.st_mode & S_IFMT == S_IFIFO && [uid_t(0),uid_t(501)].contains(st.st_uid) && st.st_mode & 0o077 == 0)
        var bytes = Data(); defer { bytes.resetBytes(in: 0..<bytes.count) }
        let until = min(deadline, ProcessInfo.processInfo.systemUptime + 20)
        while true {
            try live(); try observationRequire(ProcessInfo.processInfo.systemUptime < until)
            var p = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0); let r = poll(&p, 1, 100)
            if r < 0 && errno == EINTR { continue }; try observationRequire(r >= 0 && p.revents & Int16(POLLERR | POLLNVAL) == 0); if r == 0 { continue }
            var chunk = [UInt8](repeating: 0, count: 4096); let count = Darwin.read(STDIN_FILENO, &chunk, chunk.count)
            try observationRequire(count >= 0); if count == 0 { break }; try observationRequire(bytes.count + count <= 8192)
            bytes.append(contentsOf: chunk.prefix(count)); chunk.withUnsafeMutableBytes { memset($0.baseAddress, 0, $0.count) }
        }
        let text = String(decoding: bytes, as: UTF8.self); let regex = try NSRegularExpression(pattern: "\"([A-Za-z][A-Za-z0-9]*)\"\\s*:")
        let matches = regex.matches(in: text, range: NSRange(text.startIndex..., in: text)); var keys = Set<String>()
        for match in matches { guard let range = Range(match.range(at: 1), in: text) else { throw DesktopObservationRejected.unavailable }; try observationRequire(keys.insert(String(text[range])).inserted) }
        guard let v = try JSONSerialization.jsonObject(with: bytes) as? [String: String] else { throw DesktopObservationRejected.unavailable }
        let required: Set<String> = ["kind","credentialPolicy","workerSourceCommit","requestNonce","bindingSha256","vmId","enrollmentNonce","guestGeneratedUid","actualMac","actualSerial","sshHostFingerprint"]
        try observationRequire(Set(v.keys) == required && keys == required && v["kind"] == "aglit-customer-mac-desktop-query-v3")
        for k in ["requestNonce","bindingSha256","enrollmentNonce"] { try observationRequire(observationMatch(v[k]!, "^[0-9a-f]{64}$")) }
        try observationRequire(observationMatch(v["vmId"]!, "^aglit-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$") &&
            observationMatch(v["guestGeneratedUid"]!, "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$") &&
            observationMatch(v["actualMac"]!, "^[0-9a-f]{2}(:[0-9a-f]{2}){5}$") && observationMatch(v["actualSerial"]!, "^[A-Za-z0-9]{8,32}$") &&
            observationMatch(v["sshHostFingerprint"]!, "^SHA256:[A-Za-z0-9+/]{43}$"))
        try observationRequire(saved["ownerVmId"] as? String == String(v["vmId"]!.dropFirst(6)))
        for k in ["credentialPolicy","workerSourceCommit","enrollmentNonce","guestGeneratedUid","actualMac","actualSerial","sshHostFingerprint"] { try observationRequire(saved[k] as? String == v[k]) }
        return v
    }
    func machine(_ query: [String: String]) throws {
        try observationRequire(try command("/usr/sbin/sysctl", ["-n","hw.model"]).1 == "VirtualMac2,1" && command("/usr/sbin/sysctl", ["-n","hw.machine"]).1 == "arm64")
        let platform = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice")); try observationRequire(platform != 0); defer { IOObjectRelease(platform) }
        let serial = IORegistryEntryCreateCFProperty(platform, "IOPlatformSerialNumber" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? String
        let mac = try command("/usr/sbin/networksetup", ["-getmacaddress","en0"]).1.split(separator: " ").last.map(String.init)?.lowercased()
        try observationRequire(serial == query["actualSerial"] && mac == query["actualMac"])
        let host = String(decoding: try publicHostKey.read(), as: UTF8.self).split(whereSeparator: { $0 == " " || $0 == "\n" })
        try observationRequire(host.count >= 2 && host[0] == "ssh-ed25519")
        guard let blob = Data(base64Encoded: String(host[1])) else { throw DesktopObservationRejected.unavailable }
        try observationRequire(blob.count == 51 && blob.base64EncodedString() == host[1] && "SHA256:" + Data(SHA256.hash(data: blob)).base64EncodedString().replacingOccurrences(of: "=", with: "") == query["sshHostFingerprint"])
        let node = try ODNode(session: ODSession.default(), type: UInt32(kODNodeTypeLocalNodes))
        let record = try node.record(withRecordType: kODRecordTypeUsers, name: "admin", attributes: [kODAttributeTypeUniqueID,kODAttributeTypeGUID])
        try observationRequire(try record.values(forAttribute: kODAttributeTypeUniqueID) as? [String] == ["501"])
        let guid = try record.values(forAttribute: kODAttributeTypeGUID) as? [String]
        try observationRequire(guid?.count == 1 && guid![0].lowercased() == query["guestGeneratedUid"]); try live()
    }
    func fixedProcess(_ name: String, _ path: String) throws -> Bool {
        let found = try command("/usr/bin/pgrep", ["-U","501","-x",name], allowFailure: true)
        if found.0 == 1 { return false }; try observationRequire(found.0 == 0)
        let lines = found.1.split(separator: "\n"); guard lines.count == 1, let pid = Int32(lines[0]) else { return false }
        let identity = try ObserverProcess(pid); try observationRequire(identity.uid == 501)
        guard try observerProcessPath(pid) == path else { return false }; try observerSignature(path, apple: true)
        return try ObserverProcess(pid) == identity
    }
    func volumeOwner(_ guid: String) throws -> String {
        // Apple documents listUsers/GeneratedUID correlation. Qualify this exact native text shape on the guest.
        // Missing/changed owner fields are unavailable, never inferred from mere crypto-user presence.
        let native = try command("/usr/sbin/diskutil", ["apfs","listUsers","/"]).1
        let lines = native.components(separatedBy: .newlines)
        guard let at = lines.firstIndex(where: { observationMatch($0, "^\\s*\\+-- " + guid.uppercased() + "\\s*$") || observationMatch($0, "^\\s*\\+-- " + guid.lowercased() + "\\s*$") }) else { return "unavailable" }
        var type = false; var ownership: String?
        for line in lines.dropFirst(at + 1).prefix(8) {
            if observationMatch(line, "^\\s*\\+-- [0-9A-Fa-f-]+") { break }
            if observationMatch(line, "^\\s*(?:\\|\\s*)?Type:\\s+Local Open Directory User\\s*$") { type = true }
            if observationMatch(line, "^\\s*(?:\\|\\s*)?Volume Owner:\\s+Yes\\s*$") { ownership = "yes" }
            if observationMatch(line, "^\\s*(?:\\|\\s*)?Volume Owner:\\s+No\\s*$") { ownership = "no" }
        }
        return type ? ownership ?? "unavailable" : "unavailable"
    }
    func observe(_ q: [String: String]) throws -> [String: Any] {
        try machine(q); let boot = try command("/usr/sbin/sysctl", ["-n","kern.bootsessionuuid"]).1.lowercased()
        try observationRequire(observationMatch(boot, "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"))
        var uid: uid_t = UInt32.max; var gid: gid_t = UInt32.max
        let name = SCDynamicStoreCopyConsoleUser(nil, &uid, &gid) as String?
        let console = name == "admin" ? "admin" : name == "loginwindow" ? "loginwindow" : "none"
        try observationRequire(name == nil || name == "admin" || name == "loginwindow")
        let aqua = try command("/bin/launchctl", ["asuser","501","/bin/launchctl","managername"], allowFailure: true)
        let token = try command("/usr/sbin/sysadminctl", ["-secureTokenStatus","admin"], allowFailure: true)
        let enabled = observationMatch(token.1, "(?m)Secure token is ENABLED for user admin\\s*$")
        let disabled = observationMatch(token.1, "(?m)Secure token is DISABLED for user admin\\s*$")
        let owner = try volumeOwner(q["guestGeneratedUid"]!)
        let sip = try command("/usr/bin/csrutil", ["status"]).1 == "System Integrity Protection status: enabled."
        let root = try command("/usr/bin/csrutil", ["authenticated-root","status"]).1 == "Authenticated Root status: enabled."
        let gatekeeper = try command("/usr/sbin/spctl", ["--status"]).1 == "assessments enabled"
        let dock = try fixedProcess("Dock", "/System/Library/CoreServices/Dock.app/Contents/MacOS/Dock")
        let finder = try fixedProcess("Finder", "/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder")
        try machine(q); try observationRequire(try command("/usr/sbin/sysctl", ["-n","kern.bootsessionuuid"]).1.lowercased() == boot)
        var afterUid: uid_t = UInt32.max; var afterGid: gid_t = UInt32.max
        let after = SCDynamicStoreCopyConsoleUser(nil, &afterUid, &afterGid) as String?
        try observationRequire(after == name && afterUid == uid); try live()
        var result: [String: Any] = q; result["kind"] = "aglit-customer-mac-desktop-observation-v3"
        result["bootSessionUuid"] = boot; result["guestUid"] = 501; result["consoleUser"] = console; result["consoleUid"] = name == nil ? -1 : Int64(uid)
        result["aquaSession"] = aqua.0 == 0 && aqua.1 == "Aqua"; result["dockRunning"] = dock; result["finderRunning"] = finder
        result["secureToken"] = token.0 == 0 && enabled != disabled ? (enabled ? "enabled" : "disabled") : "unavailable"
        result["volumeOwner"] = owner; result["sipEnabled"] = sip; result["authenticatedRootEnabled"] = root; result["gatekeeperEnabled"] = gatekeeper
        result["observedAtUTC"] = ISO8601DateFormatter().string(from: Date()); return result
    }
}
@main struct CustomerMacGuestDesktopObserverMain {
    static func main() {
        do {
            try observationRequire(CommandLine.arguments == [observerPath,"--observe"])
            let observer = try NativeDesktopObserver(); let query = try observer.query(); let result = try observer.observe(query)
            let data = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]); try observationRequire(data.count <= 8192)
            try observer.live(); print(String(decoding: data, as: UTF8.self))
        } catch {
            print("{\"kind\":\"aglit-customer-mac-desktop-observation-failure-v3\",\"status\":\"unavailable\"}"); exit(1)
        }
    }
}
