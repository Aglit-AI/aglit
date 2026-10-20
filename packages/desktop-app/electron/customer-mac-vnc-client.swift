// Source-only prerequisite. Compile/sign/admit separately; never use unsigned output for private input.
// Tart2.32.1 FullFledgedVNC is experimental. Unsupported auth, XPC ownership or layout fails closed.
import Foundation
import Darwin
import Security
import CryptoKit
import CommonCrypto
import CoreGraphics
import Vision

enum DisplayRejected: Error { case unavailable }
func displayRequire(_ value: @autoclosure () throws -> Bool) throws {
    if try !value() { throw DisplayRejected.unavailable }
}
func displayMatch(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) != nil
}
func displayHash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
func displayWipe(_ data: inout Data) { data.resetBytes(in: 0..<data.count); data.removeAll(keepingCapacity: false) }
func displayHeader(_ bytes: Data) throws -> [String: Any] {
    let text = String(decoding: bytes, as: UTF8.self)
    let regexp = try NSRegularExpression(pattern: "\"([A-Za-z][A-Za-z0-9]*)\"\\s*:")
    let matches = regexp.matches(in: text, range: NSRange(text.startIndex..., in: text)); var names = Set<String>()
    for match in matches {
        guard let range = Range(match.range(at: 1), in: text) else { throw DisplayRejected.unavailable }
        try displayRequire(names.insert(String(text[range])).inserted)
    }
    guard let object = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { throw DisplayRejected.unavailable }
    try displayRequire(Set(object.keys) == names && object["kind"] as? String == "aglit-customer-mac-private-vnc-v1" &&
        (object["requestNonce"] as? String).map { displayMatch($0, "^[0-9a-f]{64}$") } == true)
    return object
}
struct DisplayProcess: Equatable {
    let pid: Int32; let parent: UInt32; let uid: UInt32; let seconds: UInt64; let micros: UInt64
    init(_ pid: Int32) throws {
        var info = proc_bsdinfo()
        try displayRequire(proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size)) == MemoryLayout<proc_bsdinfo>.size)
        try displayRequire(info.pbi_pid == UInt32(pid) && info.pbi_status != 5)
        self.pid = pid; parent = info.pbi_ppid; uid = info.pbi_uid; seconds = info.pbi_start_tvsec; micros = info.pbi_start_tvusec
    }
}
func displayProcessPath(_ pid: Int32) throws -> String {
    var bytes = [CChar](repeating: 0, count: 4096)
    try displayRequire(proc_pidpath(pid, &bytes, UInt32(bytes.count)) > 0); return String(cString: bytes)
}
func displaySignature(_ path: String, noEntitlements: Bool) throws {
    var code: SecStaticCode?; var requirement: SecRequirement?; var information: CFDictionary?
    let rule = "anchor apple generic and certificate leaf[subject.OU] = \"8DVJD3J343\" and certificate leaf[subject.CN] = \"Developer ID Application: Aglit AI, Inc. (8DVJD3J343)\""
    try displayRequire(SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &code) == errSecSuccess)
    try displayRequire(SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess)
    try displayRequire(SecStaticCodeCheckValidity(code!, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures), requirement) == errSecSuccess)
    try displayRequire(SecCodeCopySigningInformation(code!, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess)
    let values = information! as NSDictionary
    try displayRequire((values[kSecCodeInfoFlags] as? NSNumber).map { $0.uint32Value & 0x10000 != 0 } == true)
    if noEntitlements { try displayRequire(((values[kSecCodeInfoEntitlementsDict] as? NSDictionary)?.count ?? 0) == 0) }
}
func displayRunningPublisher(_ pid: Int32) throws {
    var code: SecCode?; var staticCode: SecStaticCode?; var requirement: SecRequirement?; var information: CFDictionary?
    let rule = "anchor apple generic and certificate leaf[subject.OU] = \"8DVJD3J343\" and certificate leaf[subject.CN] = \"Developer ID Application: Aglit AI, Inc. (8DVJD3J343)\""
    try displayRequire(SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: NSNumber(value: pid)] as CFDictionary, [], &code) == errSecSuccess &&
        SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess)
    try displayRequire(SecCodeCheckValidity(code!, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess &&
        SecCodeCopyStaticCode(code!, [], &staticCode) == errSecSuccess &&
        SecCodeCopySigningInformation(staticCode!, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess)
    try displayRequire(((information! as NSDictionary)[kSecCodeInfoFlags] as? NSNumber).map { $0.uint32Value & 0x10000 != 0 } == true)
}
struct DisplayRect {
    let rect: CGRect
    func compatible(_ other: DisplayRect) -> Bool {
        abs(rect.midX - other.rect.midX) <= 0.005 && abs(rect.midY - other.rect.midY) <= 0.005 &&
        abs(rect.width - other.rect.width) <= 0.01 && abs(rect.height - other.rect.height) <= 0.01
    }
}
// Only the already-armed original guardian can attest a replacement Host.
// The endpoint is routing; native peer identity and actual parent/birth are authority.
func continuedDisplayOwner(_ endpoint: String, _ parent: DisplayProcess, _ guardian: DisplayProcess, _ tart: DisplayProcess) throws {
    try displayRequire(endpoint.utf8.count <= 103 && displayMatch(endpoint,"^/private/tmp/aglit-tart-update-[A-Za-z0-9_-]+/owner\\.sock$"))
    let directory = URL(fileURLWithPath:endpoint).deletingLastPathComponent().path
    for (path,kind,mode) in [(directory,mode_t(S_IFDIR),mode_t(0o700)),(endpoint,mode_t(S_IFSOCK),mode_t(0o600))] {
        var st=stat();try displayRequire(lstat(path,&st)==0 && st.st_mode & S_IFMT == kind && st.st_uid == getuid() && st.st_mode & 0o777 == mode)
    }
    let fd=Darwin.socket(AF_UNIX,SOCK_STREAM,0);try displayRequire(fd>=0);defer{close(fd)}
    var address=sockaddr_un();address.sun_family=sa_family_t(AF_UNIX);address.sun_len=UInt8(MemoryLayout<sockaddr_un>.size)
    let bytes=Array(endpoint.utf8)+[0];withUnsafeMutableBytes(of:&address.sun_path){$0.copyBytes(from:bytes)}
    let result=withUnsafePointer(to:&address){$0.withMemoryRebound(to:sockaddr.self,capacity:1){Darwin.connect(fd,$0,socklen_t(MemoryLayout<sockaddr_un>.size))}}
    var peer:pid_t=0;var length=socklen_t(MemoryLayout<pid_t>.size);var uid:uid_t=0;var gid:gid_t=0
    try displayRequire(result==0 && getsockopt(fd,SOL_LOCAL,LOCAL_PEERPID,&peer,&length)==0 && peer==guardian.pid && getpeereid(fd,&uid,&gid)==0 && uid==getuid())
    try displayRequire(fcntl(fd,F_SETFL,O_NONBLOCK)==0)
    var challenge=[UInt8](repeating:0,count:32);try displayRequire(SecRandomCopyBytes(kSecRandomDefault,challenge.count,&challenge)==errSecSuccess)
    let nonce=challenge.map{String(format:"%02x",$0)}.joined()
    let request=Array(("{\"kind\":\"aglit-customer-tart-lifetime-viewer-v1\",\"nonce\":\""+nonce+"\"}\n").utf8)
    try displayRequire(request.withUnsafeBytes{write(fd,$0.baseAddress!,$0.count)}==request.count)
    let deadline=ProcessInfo.processInfo.systemUptime+2;var data=Data()
    while ProcessInfo.processInfo.systemUptime<deadline {
        var wait=pollfd(fd:fd,events:Int16(POLLIN),revents:0);let ready=poll(&wait,1,50)
        if ready<0 && errno==EINTR{continue};try displayRequire(ready>=0);if ready==0{continue}
        var byte:UInt8=0;try displayRequire(read(fd,&byte,1)==1)
        if byte==10{break};data.append(byte);try displayRequire(data.count<=2048)
    }
    guard let value=try JSONSerialization.jsonObject(with:data) as? [String:Any] else{throw DisplayRejected.unavailable}
    try displayRequire(Set(value.keys)==["kind","nonce","ownerPid","ownerSeconds","ownerMicros","uid","guardianPid","tartPid","tartSeconds","tartMicros","configurationSha256"] && value["kind"] as? String=="aglit-customer-tart-lifetime-viewer-proof-v1" && value["nonce"] as? String==nonce && value["ownerPid"] as? Int32==parent.pid && value["ownerSeconds"] as? UInt64==parent.seconds && value["ownerMicros"] as? UInt64==parent.micros && value["uid"] as? UInt32==getuid() && value["guardianPid"] as? Int32==guardian.pid && value["tartPid"] as? Int32==tart.pid && value["tartSeconds"] as? UInt64==tart.seconds && value["tartMicros"] as? UInt64==tart.micros)
    try displayRequire(DisplayProcess(parent.pid)==parent && DisplayProcess(guardian.pid)==guardian && DisplayProcess(tart.pid)==tart)
}

final class PrivateDisplay {
    let parent: DisplayProcess
    let guardian: DisplayProcess
    let tart: DisplayProcess
    let continuation: String?
    var continuationCheckedAt:Double = 0
    let deadline: Double
    var socket: Int32 = -1
    var serverFD: Int32 = -1
    var serverGeneration: UInt64 = 0
    var serverSocketIdentity: UInt64 = 0
    var listenerPort: UInt16 = 0
    var listenerCheckedAt: Double = 0
    var local = sockaddr_in(); var peer = sockaddr_in()
    var width = 0; var height = 0; var pixels = Data()
    var loginFrame: String?; var loginRect: DisplayRect?; var loginObservedAt: Double = 0
    var typed = false; var suppressedUntil: Double = 0
    var requestCount = 0
    init(pid: Int32, guardianPid: Int32, budgetMs: Int, continuation: String?) throws {
        self.continuation=continuation
        try displayRequire(getuid() > 0 && geteuid() == getuid() && getpgrp() == getpid() && FileManager.default.currentDirectoryPath == "/")
        parent = try DisplayProcess(getppid()); guardian = try DisplayProcess(guardianPid); tart = try DisplayProcess(pid)
        try displayRequire(parent.uid == getuid() && guardian.uid == getuid() && tart.uid == getuid() && tart.parent == UInt32(guardian.pid) && getpgid(guardian.pid) == guardian.pid && getpgid(tart.pid) == guardian.pid)
        let parentPath = try displayProcessPath(parent.pid)
        try displayRequire(parentPath.hasSuffix("/Aglit AI.app/Contents/MacOS/Aglit AI"))
        try displaySignature(parentPath, noEntitlements: false)
        let bundle = URL(fileURLWithPath: parentPath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
        let guardianPath = try displayProcessPath(guardian.pid)
        if let continuation {try continuedDisplayOwner(continuation,parent,guardian,tart)}
        else {try displayRequire(guardian.parent == UInt32(parent.pid) && guardianPath == bundle + "/Contents/Resources/customer-tart-lifetime")}
        try displaySignature(guardianPath, noEntitlements: true); try displayRunningPublisher(guardian.pid)
        try displaySignature(try displayProcessPath(getpid()), noEntitlements: true)
        try displayRunningPublisher(parent.pid); try displayRunningPublisher(getpid())
        try displayRequire(budgetMs > 0 && budgetMs <= 180000)
        deadline = ProcessInfo.processInfo.systemUptime + Double(budgetMs) / 1000
    }
    deinit { if socket >= 0 { close(socket) }; displayWipe(&pixels) }
    func live() throws {
        try displayRequire(ProcessInfo.processInfo.systemUptime < deadline && getppid() == parent.pid &&
            DisplayProcess(parent.pid) == parent && DisplayProcess(guardian.pid) == guardian && DisplayProcess(tart.pid) == tart && getpgid(guardian.pid) == guardian.pid && getpgid(tart.pid) == guardian.pid)
        if let continuation, ProcessInfo.processInfo.systemUptime-continuationCheckedAt>0.5 {
            try continuedDisplayOwner(continuation,parent,guardian,tart);continuationCheckedAt=ProcessInfo.processInfo.systemUptime
        }
        if serverFD >= 0 {
            try acceptedOwner(stillHeld: true)
            if ProcessInfo.processInfo.systemUptime - listenerCheckedAt > 0.5 { try loopbackListener() }
        }
    }
    func wait(_ fd: Int32, _ events: Int16) throws {
        for _ in 0..<1800 {
            try live(); var p = pollfd(fd: fd, events: events, revents: 0)
            let result = poll(&p, 1, 100)
            if result < 0 && errno == EINTR { continue }
            try displayRequire(result >= 0 && p.revents & Int16(POLLNVAL | POLLERR) == 0)
            if p.revents & events != 0 { return }
            try displayRequire(p.revents & Int16(POLLHUP) == 0)
        }
        throw DisplayRejected.unavailable
    }
    func read(_ count: Int, fd: Int32? = nil) throws -> Data {
        try displayRequire(count >= 0 && count <= 16 * 1024 * 1024)
        let source = fd ?? socket; var bytes = Data(count: count); var at = 0
        do {
            while at < count {
                try wait(source, Int16(POLLIN))
                let n = bytes.withUnsafeMutableBytes { Darwin.read(source, $0.baseAddress!.advanced(by: at), count - at) }
                if n < 0 && (errno == EINTR || errno == EAGAIN) { continue }
                try displayRequire(n > 0); at += n
            }
            try live(); return bytes
        } catch { displayWipe(&bytes); throw error }
    }
    func write(_ data: Data) throws {
        var at = 0
        while at < data.count {
            try wait(socket, Int16(POLLOUT))
            let n = data.withUnsafeBytes { Darwin.send(socket, $0.baseAddress!.advanced(by: at), data.count - at, 0) }
            if n < 0 && (errno == EINTR || errno == EAGAIN) { continue }
            try displayRequire(n > 0); at += n
        }
        try live()
    }
    func socketInfo(_ fd: Int32) throws -> socket_fdinfo {
        var info = socket_fdinfo()
        try displayRequire(proc_pidfdinfo(tart.pid, fd, PROC_PIDFDSOCKETINFO, &info, Int32(MemoryLayout<socket_fdinfo>.size)) == MemoryLayout<socket_fdinfo>.size)
        return info
    }
    func matchesTuple(_ info: socket_fdinfo) -> Bool {
        let tcp = info.psi.soi_proto.pri_tcp; let v = tcp.tcpsi_ini
        return info.psi.soi_family == AF_INET && info.psi.soi_type == SOCK_STREAM && info.psi.soi_kind == SOCKINFO_TCP &&
            tcp.tcpsi_state == TSI_S_ESTABLISHED && v.insi_vflag & UInt8(INI_IPV4) != 0 &&
            UInt16(truncatingIfNeeded: v.insi_lport) == peer.sin_port && UInt16(truncatingIfNeeded: v.insi_fport) == local.sin_port &&
            v.insi_laddr.ina_46.i46a_addr4.s_addr == peer.sin_addr.s_addr && v.insi_faddr.ina_46.i46a_addr4.s_addr == local.sin_addr.s_addr
    }
    func acceptedOwner(stillHeld: Bool) throws {
        if stillHeld {
            let info = try socketInfo(serverFD)
            try displayRequire(matchesTuple(info) && info.psi.soi_so == serverSocketIdentity &&
                info.psi.soi_proto.pri_tcp.tcpsi_ini.insi_gencnt == serverGeneration)
            return
        }
        let size = proc_pidinfo(tart.pid, PROC_PIDLISTFDS, 0, nil, 0)
        try displayRequire(size > 0 && size <= 65536 && Int(size) % MemoryLayout<proc_fdinfo>.size == 0)
        var fds = [proc_fdinfo](repeating: proc_fdinfo(), count: Int(size) / MemoryLayout<proc_fdinfo>.size)
        let count = fds.withUnsafeMutableBytes { proc_pidinfo(tart.pid, PROC_PIDLISTFDS, 0, $0.baseAddress, size) }
        try displayRequire(count > 0 && count <= size && Int(count) % MemoryLayout<proc_fdinfo>.size == 0)
        var matches: [(Int32, socket_fdinfo)] = []
        for item in fds.prefix(Int(count) / MemoryLayout<proc_fdinfo>.size) where item.proc_fdtype == UInt32(PROX_FDTYPE_SOCKET) {
            if let info = try? socketInfo(item.proc_fd), matchesTuple(info) { matches.append((item.proc_fd, info)) }
        }
        try displayRequire(matches.count == 1)
        serverFD = matches[0].0; serverSocketIdentity = matches[0].1.psi.soi_so
        serverGeneration = matches[0].1.psi.soi_proto.pri_tcp.tcpsi_ini.insi_gencnt
    }
    func loopbackListener() throws {
        let size = proc_pidinfo(tart.pid, PROC_PIDLISTFDS, 0, nil, 0)
        try displayRequire(size > 0 && size <= 65536 && Int(size) % MemoryLayout<proc_fdinfo>.size == 0)
        var fds = [proc_fdinfo](repeating: proc_fdinfo(), count: Int(size) / MemoryLayout<proc_fdinfo>.size)
        let count = fds.withUnsafeMutableBytes { proc_pidinfo(tart.pid, PROC_PIDLISTFDS, 0, $0.baseAddress, size) }
        try displayRequire(count > 0 && count <= size && Int(count) % MemoryLayout<proc_fdinfo>.size == 0)
        var listeners = 0
        for item in fds.prefix(Int(count) / MemoryLayout<proc_fdinfo>.size) where item.proc_fdtype == UInt32(PROX_FDTYPE_SOCKET) {
            guard let info = try? socketInfo(item.proc_fd), info.psi.soi_kind == SOCKINFO_TCP else { continue }
            let tcp = info.psi.soi_proto.pri_tcp; let v = tcp.tcpsi_ini
            if tcp.tcpsi_state != TSI_S_LISTEN || UInt16(truncatingIfNeeded: v.insi_lport) != listenerPort { continue }
            if info.psi.soi_family == AF_INET {
                try displayRequire(v.insi_laddr.ina_46.i46a_addr4.s_addr == peer.sin_addr.s_addr)
            } else if info.psi.soi_family == AF_INET6 {
                var address = v.insi_laddr.ina_6
                let bytes = withUnsafeBytes(of: &address) { Array($0) }
                try displayRequire(bytes == [UInt8](repeating: 0, count: 15) + [1])
            } else { throw DisplayRejected.unavailable }
            listeners += 1
        }
        try displayRequire(listeners >= 1 && listeners <= 2)
        listenerCheckedAt = ProcessInfo.processInfo.systemUptime
    }
    func connect(_ port: Int) throws {
        try live(); try displayRequire(port >= 1024 && port <= 65535 && socket == -1)
        socket = Darwin.socket(AF_INET, SOCK_STREAM, 0); try displayRequire(socket >= 0)
        var noSignal: Int32 = 1
        try displayRequire(setsockopt(socket, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, socklen_t(MemoryLayout<Int32>.size)) == 0)
        try displayRequire(fcntl(socket, F_SETFL, O_NONBLOCK) == 0)
        var address = sockaddr_in(); address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size); address.sin_family = sa_family_t(AF_INET)
        address.sin_port = UInt16(port).bigEndian; try displayRequire(inet_pton(AF_INET, "127.0.0.1", &address.sin_addr) == 1)
        let result = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(socket, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        try displayRequire(result == 0 || errno == EINPROGRESS); try wait(socket, Int16(POLLOUT))
        var error: Int32 = 0; var length = socklen_t(MemoryLayout<Int32>.size)
        try displayRequire(getsockopt(socket, SOL_SOCKET, SO_ERROR, &error, &length) == 0 && error == 0)
        length = socklen_t(MemoryLayout<sockaddr_in>.size)
        try displayRequire(withUnsafeMutablePointer(to: &local) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(socket, $0, &length) } } == 0)
        length = socklen_t(MemoryLayout<sockaddr_in>.size)
        try displayRequire(withUnsafeMutablePointer(to: &peer) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getpeername(socket, $0, &length) } } == 0)
        try displayRequire(local.sin_family == sa_family_t(AF_INET) && peer.sin_family == sa_family_t(AF_INET) &&
            local.sin_addr.s_addr == address.sin_addr.s_addr && peer.sin_addr.s_addr == address.sin_addr.s_addr && peer.sin_port == address.sin_port)
        listenerPort = peer.sin_port
        // No RFB byte or credential is sent before exact accepted-socket ownership. XPC-only ownership stops.
        let until = min(deadline, ProcessInfo.processInfo.systemUptime + 5)
        while serverFD < 0 {
            try live(); if (try? acceptedOwner(stillHeld: false)) != nil { break }
            try displayRequire(ProcessInfo.processInfo.systemUptime < until); usleep(10000)
        }
        try loopbackListener(); try live()
    }
    func u16(_ data: Data, _ at: Int) -> Int { Int(data[at]) << 8 | Int(data[at + 1]) }
    func u32(_ data: Data, _ at: Int) -> UInt32 { UInt32(data[at]) << 24 | UInt32(data[at+1]) << 16 | UInt32(data[at+2]) << 8 | UInt32(data[at+3]) }
    func be16(_ value: Int) -> [UInt8] { [UInt8((value >> 8) & 255), UInt8(value & 255)] }
    func authenticate(_ password: inout Data) throws {
        defer { displayWipe(&password) }
        let banner = try read(12); let version: Int
        if banner == Data("RFB 003.008\n".utf8) { version = 8 }
        else if banner == Data("RFB 003.007\n".utf8) { version = 7 }
        else if banner == Data("RFB 003.003\n".utf8) { version = 3 }
        else { throw DisplayRejected.unavailable }
        try write(banner)
        if version == 3 { try displayRequire(u32(try read(4), 0) == 2) }
        else {
            let count = Int(try read(1)[0]); try displayRequire(count > 0 && count <= 32)
            let offered = try read(count); try displayRequire(offered.contains(2)); try write(Data([2]))
        }
        var challenge = try read(16); var key = [UInt8](repeating: 0, count: 8); var encrypted = [UInt8](repeating: 0, count: 24)
        defer { displayWipe(&challenge); key.withUnsafeMutableBytes { memset($0.baseAddress, 0, $0.count) }; encrypted.withUnsafeMutableBytes { memset($0.baseAddress, 0, $0.count) } }
        for i in 0..<min(8, password.count) { var byte = password[i]; var reversed: UInt8 = 0; for _ in 0..<8 { reversed = reversed << 1 | byte & 1; byte >>= 1 }; key[i] = reversed }
        var moved = 0
        let status = key.withUnsafeBytes { keyBytes in challenge.withUnsafeBytes { input in encrypted.withUnsafeMutableBytes { output in
            CCCrypt(CCOperation(kCCEncrypt), CCAlgorithm(kCCAlgorithmDES), CCOptions(kCCOptionECBMode), keyBytes.baseAddress, kCCKeySizeDES,
                nil, input.baseAddress, input.count, output.baseAddress, output.count, &moved)
        } } }
        try displayRequire(status == kCCSuccess && moved == 16); try write(Data(encrypted.prefix(16)))
        try displayRequire(u32(try read(4), 0) == 0); try write(Data([1]))
        let initData = try read(24); width = u16(initData, 0); height = u16(initData, 2)
        let nameBytes = Int(u32(initData, 20)); try displayRequire(width >= 640 && height >= 480 && width <= 4096 && height <= 4096 && width * height <= 4194304 && nameBytes <= 256)
        var name = try read(nameBytes); displayWipe(&name)
        // Raw RGBX little-endian true color; no clipboard, desktop-resize, cursor or compression extensions.
        try write(Data([0,0,0,0,32,24,0,1,0,255,0,255,0,255,0,8,16,0,0,0]))
        try write(Data([2,0,0,1,0,0,0,0]))
    }
    func frame() throws -> String {
        try live(); try displayRequire(ProcessInfo.processInfo.systemUptime >= suppressedUntil)
        displayWipe(&pixels); pixels = Data(count: width * height * 4)
        var covered = [UInt8](repeating: 0, count: width * height); var coverage = 0
        try write(Data([3,0,0,0,0,0] + be16(width) + be16(height)))
        for _ in 0..<32 {
            let type = try read(1)[0]; if type == 2 { continue }; try displayRequire(type == 0)
            let header = try read(3); let rectangles = u16(header, 1); try displayRequire(rectangles > 0 && rectangles <= 2048)
            for _ in 0..<rectangles {
                let rect = try read(12); let x = u16(rect,0); let y = u16(rect,2); let w = u16(rect,4); let h = u16(rect,6)
                try displayRequire(u32(rect,8) == 0 && w > 0 && h > 0 && x + w <= width && y + h <= height)
                var raw = try read(w * h * 4); defer { displayWipe(&raw) }
                for row in 0..<h {
                    let offset = (y + row) * width + x
                    for p in offset..<(offset + w) { if covered[p] == 0 { covered[p] = 1; coverage += 1 } }
                    pixels.replaceSubrange((offset * 4)..<((offset + w) * 4), with: raw[(row * w * 4)..<((row + 1) * w * 4)])
                }
            }
            try displayRequire(coverage == width * height); try live(); return displayHash(pixels)
        }
        throw DisplayRejected.unavailable
    }
    func text() throws -> [(String, CGRect)] {
        let imageData = pixels.withUnsafeBytes { CFDataCreate(kCFAllocatorDefault, $0.bindMemory(to: UInt8.self).baseAddress, pixels.count) }!
        guard let provider = CGDataProvider(data: imageData), let image = CGImage(width: width, height: height, bitsPerComponent: 8,
            bitsPerPixel: 32, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue).union(.byteOrder32Big),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent) else { throw DisplayRejected.unavailable }
        let request = VNRecognizeTextRequest(); request.recognitionLevel = .accurate; request.recognitionLanguages = ["en-US"]; request.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: image).perform([request]); try live()
        let results = request.results ?? []; try displayRequire(results.count <= 256)
        return try results.map { observation in
            guard let candidate = observation.topCandidates(1).first else { throw DisplayRejected.unavailable }
            try displayRequire(candidate.string.utf8.count <= 256); return (candidate.string.trimmingCharacters(in: .whitespacesAndNewlines), observation.boundingBox)
        }
    }
    func recognizeLogin() throws -> DisplayRect? {
        let words = try text(); let users = words.filter { $0.0 == "Aglit" }; let fields = words.filter { $0.0 == "Enter Password" || $0.0 == "Password" }
        guard users.count == 1 && fields.count == 1 else { return nil }
        let user = users[0].1; let field = fields[0].1
        guard user.width >= 0.015 && user.width <= 0.2 && user.midX >= 0.3 && user.midX <= 0.7 &&
            field.width >= 0.03 && field.width <= 0.3 && field.height >= 0.006 && field.height <= 0.07 &&
            field.midX >= 0.3 && field.midX <= 0.7 && field.midY >= 0.2 && field.midY <= 0.75 &&
            user.midY > field.midY && user.midY - field.midY < 0.2 && abs(user.midX - field.midX) < 0.08 &&
            !words.contains(where: { ["Apple ID", "Apple Account", "Sign In", "Recovery", "Activation Lock", "Disk Password", "Forgot Password?"].contains($0.0) }) else { return nil }
        return DisplayRect(rect: field)
    }
    func recognizeDesktop() throws -> Bool {
        let words = try text()
        guard !words.contains(where: { ["Enter Password", "Password", "Sign In", "Apple ID", "Apple Account", "Welcome", "Data & Privacy", "Select Your Country or Region"].contains($0.0) }) else { return false }
        return words.contains(where: { $0.0 == "Finder" && $0.1.minY > 0.9 && $0.1.midX < 0.2 }) &&
            words.contains(where: { $0.0 == "File" && $0.1.minY > 0.9 }) && words.contains(where: { $0.0 == "Edit" && $0.1.minY > 0.9 })
    }
    func key(_ symbol: UInt32, down: Bool) throws {
        try write(Data([4, down ? 1 : 0, 0, 0, UInt8(symbol >> 24), UInt8((symbol >> 16) & 255), UInt8((symbol >> 8) & 255), UInt8(symbol & 255)]))
    }
    func type(_ secret: inout Data, expectedFrame: String) throws {
        defer { displayWipe(&secret); displayWipe(&pixels); loginFrame = nil; loginRect = nil }
        try displayRequire(!typed && secret.count == 64 && secret.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) || $0 == 45 || $0 == 95 })
        try displayRequire(loginFrame == expectedFrame && ProcessInfo.processInfo.systemUptime - loginObservedAt <= 30 && loginRect != nil)
        _ = try frame(); guard let current = try recognizeLogin(), let prior = loginRect, prior.compatible(current) else { throw DisplayRejected.unavailable }
        typed = true // No replay after any uncertain keyboard/input result.
        let x = Int(current.rect.midX * Double(width)); let y = Int((1 - current.rect.midY) * Double(height))
        try displayRequire(x >= 0 && x < width && y >= 0 && y < height)
        try write(Data([5,1] + be16(x) + be16(y))); try write(Data([5,0] + be16(x) + be16(y)))
        displayWipe(&pixels); suppressedUntil = deadline // No raw frame read while typing private input.
        for byte in secret {
            try live(); let shifted = (byte >= 65 && byte <= 90) || byte == 95
            if shifted { try key(0xffe1, down: true) }
            try key(UInt32(byte), down: true); try key(UInt32(byte), down: false)
            if shifted { try key(0xffe1, down: false) }
        }
        try key(0xff0d, down: true); try key(0xff0d, down: false)
        suppressedUntil = min(deadline, ProcessInfo.processInfo.systemUptime + 3)
    }
    func inputHeader() throws -> [String: Any] {
        requestCount += 1; try displayRequire(requestCount <= 256)
        var bytes = Data(); defer { displayWipe(&bytes) }
        while true { let byte = try read(1, fd: STDIN_FILENO)[0]; if byte == 10 { break }; try displayRequire(bytes.count < 4096 && byte != 0); bytes.append(byte) }
        return try displayHeader(bytes)
    }
    func emit(_ nonce: String, _ state: String, _ hash: String = String(repeating: "0", count: 64)) throws {
        try live(); let result = ["kind": "aglit-customer-mac-private-vnc-result-v1", "requestNonce": nonce, "state": state, "frameSha256": hash]
        let data = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]) + Data([10])
        try displayRequire(data.count < 1024)
        var at = 0; while at < data.count { let n = data.withUnsafeBytes { Darwin.write(STDOUT_FILENO, $0.baseAddress!.advanced(by: at), data.count - at) }; try displayRequire(n > 0); at += n }
    }
}

@main struct CustomerMacPrivateVncMain {
    static func main() {
        do {
            signal(SIGPIPE, SIG_IGN)
            try displayRequire(CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--private-vnc")
            var pipeInfo = stat(); try displayRequire(isatty(STDIN_FILENO) == 0 && fstat(STDIN_FILENO, &pipeInfo) == 0 &&
                pipeInfo.st_uid == getuid() && pipeInfo.st_mode & 0o077 == 0)
            if pipeInfo.st_mode & S_IFMT == S_IFSOCK {
                var peerPid: Int32 = -1; var count = socklen_t(MemoryLayout<Int32>.size)
                try displayRequire(getsockopt(STDIN_FILENO, SOL_LOCAL, LOCAL_PEERPID, &peerPid, &count) == 0 && peerPid == getppid())
            } else { try displayRequire(pipeInfo.st_mode & S_IFMT == S_IFIFO) }
            // Bootstrap header uses a local bounded reader before the Tart PID/deadline context exists.
            let until = ProcessInfo.processInfo.systemUptime + 30; var first = Data()
            defer { displayWipe(&first) }
            while true {
                try displayRequire(ProcessInfo.processInfo.systemUptime < until)
                var p = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0); let ready = poll(&p, 1, 100)
                try displayRequire(ready >= 0 && p.revents & Int16(POLLERR | POLLNVAL) == 0); if ready == 0 { continue }
                var byte: UInt8 = 0; try displayRequire(Darwin.read(STDIN_FILENO, &byte, 1) == 1)
                if byte == 10 { break }; try displayRequire(first.count < 4096 && byte != 0); first.append(byte)
            }
            let header = try displayHeader(first)
            let keys: Set<String> = ["kind","action","requestNonce","tartPid","tartGuardianPid","port","vncPasswordBytes","budgetMs"]
            try displayRequire(Set(header.keys) == (header["guardianEndpoint"] == nil ? keys : keys.union(["guardianEndpoint"])) && header["kind"] as? String == "aglit-customer-mac-private-vnc-v1" && header["action"] as? String == "connect")
            func number(_ key: String, _ low: Int, _ high: Int) throws -> Int {
                guard let n = header[key] as? NSNumber else { throw DisplayRejected.unavailable }
                try displayRequire(CFGetTypeID(n) != CFBooleanGetTypeID() && n.doubleValue == Double(n.intValue) && n.intValue >= low && n.intValue <= high); return n.intValue
            }
            guard let challenge = header["requestNonce"] as? String else { throw DisplayRejected.unavailable }
            try displayRequire(displayMatch(challenge, "^[0-9a-f]{64}$"))
            let client = try PrivateDisplay(pid: Int32(number("tartPid", 2, Int(Int32.max))), guardianPid: Int32(number("tartGuardianPid", 1, Int(Int32.max))), budgetMs: number("budgetMs", 1, 180000), continuation: header["guardianEndpoint"] as? String)
            let count = try number("vncPasswordBytes", 1, 256); var password = try client.read(count, fd: STDIN_FILENO)
            defer { displayWipe(&password) }
            try client.connect(number("port", 1024, 65535)); try client.authenticate(&password); try client.emit(challenge, "connected")
            while true {
                let request = try client.inputHeader(); let challenge = request["requestNonce"] as! String; let action = request["action"] as? String
                if action == "type-password" {
                    try displayRequire(Set(request.keys) == Set(["kind","action","requestNonce","expectedFrameSha256","guestPasswordBytes"]))
                    guard let expected = request["expectedFrameSha256"] as? String, let count = request["guestPasswordBytes"] as? NSNumber else { throw DisplayRejected.unavailable }
                    try displayRequire(displayMatch(expected, "^[0-9a-f]{64}$") && CFGetTypeID(count) != CFBooleanGetTypeID() && count.intValue == 64 && count.doubleValue == 64)
                    var secret = try client.read(64, fd: STDIN_FILENO); defer { displayWipe(&secret) }
                    try client.type(&secret, expectedFrame: expected); try client.emit(challenge, "password-submitted")
                } else {
                    try displayRequire(Set(request.keys) == Set(["kind","action","requestNonce"]))
                    if action == "close" { try client.emit(challenge, "closed"); return }
                    try displayRequire(action == "observe-login" || action == "observe-desktop")
                    while ProcessInfo.processInfo.systemUptime < client.suppressedUntil { try client.live(); usleep(10000) }
                    let hash = try client.frame(); var state = "layout-unrecognized"
                    if action == "observe-login", let rect = try client.recognizeLogin() {
                        client.loginFrame = hash; client.loginRect = rect; client.loginObservedAt = ProcessInfo.processInfo.systemUptime; state = "login-layout-recognized"
                    } else if action == "observe-desktop", try client.recognizeDesktop() { state = "desktop-layout-observed" }
                    displayWipe(&client.pixels); try client.emit(challenge, state, hash)
                }
            }
        } catch {
            // No URL, frame, native error or private stdin is ever emitted.
            print("{\"kind\":\"aglit-customer-mac-private-vnc-failure-v1\",\"state\":\"unavailable\"}"); exit(1)
        }
    }
}
