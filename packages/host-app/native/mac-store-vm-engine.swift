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
}
func require(_ condition: Bool, _ error: EngineFailure = .input) throws {
    if !condition { throw error }
}
func matches(_ value: String, _ pattern: String) -> Bool { value.range(of: pattern, options: .regularExpression) != nil }
func digest(_ bytes: Data) -> String { SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() }
func emit(_ phase: String, _ code: EngineFailure? = nil) {
    var value: [String: Any] = ["kind":"aglit-mac-store-engine-event-v1","phase":phase,"pid":getpid()]
    if let code { value["code"] = code.rawValue }
    if let data = try? JSONSerialization.data(withJSONObject:value,options:[.sortedKeys]) { FileHandle.standardOutput.write(data + Data([10])) }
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
    // Apple re-signs MAS distributions. Signed app/team entitlements remain the
    // authority; ad-hoc copies and a caller-supplied identifier never qualify.
    let text = "anchor apple generic and identifier \"\(identifier)\" and entitlement[\"com.apple.developer.team-identifier\"] = \"JXF6MR68Q8\" and entitlement[\"com.apple.application-identifier\"] = \"JXF6MR68Q8.ai.aglit.desktop.store\" and entitlement[\"com.apple.security.app-sandbox\"] exists and (certificate leaf[field.1.2.840.113635.100.6.1.9] exists or certificate leaf[subject.OU] = \"JXF6MR68Q8\")"
    var result: SecRequirement?; try require(SecRequirementCreateWithString(text as CFString,[],&result) == errSecSuccess,.context)
    guard let result else { throw EngineFailure.context }; return result
}
func helperContext() throws {
    var code: SecCode?, rule: SecRequirement?, staticCode: SecStaticCode?, information: CFDictionary?
    let text = "anchor apple generic and identifier \"ai.aglit.desktop.store.vm-engine\" and (certificate leaf[field.1.2.840.113635.100.6.1.9] exists or certificate leaf[subject.OU] = \"JXF6MR68Q8\")"
    try require(SecCodeCopySelf([],&code) == errSecSuccess,.context)
    guard let code else { throw EngineFailure.context }
    try require(SecRequirementCreateWithString(text as CFString,[],&rule) == errSecSuccess,.context)
    guard let rule else { throw EngineFailure.context }
    try require(SecCodeCheckValidity(code,[],rule) == errSecSuccess && SecCodeCopyStaticCode(code,[],&staticCode) == errSecSuccess,.context)
    guard let staticCode else { throw EngineFailure.context }
    try require(SecCodeCopySigningInformation(staticCode,SecCSFlags(rawValue:kSecCSSigningInformation),&information) == errSecSuccess,.context)
    guard let values = information as? [String:Any], let entitlements = values[kSecCodeInfoEntitlementsDict as String] as? [String:Any] else { throw EngineFailure.context }
    for key in ["com.apple.security.app-sandbox","com.apple.security.inherit","com.apple.security.virtualization"] {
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
    var code: SecCode?; try require(SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:pid] as CFDictionary,[],&code) == errSecSuccess,.context)
    guard let code else { throw EngineFailure.context }
    try require(SecCodeCheckValidity(code,[],try requirement("ai.aglit.desktop.store")) == errSecSuccess && getppid() == pid,.context)
    var staticCode: SecStaticCode?, information: CFDictionary?
    try require(SecCodeCopyStaticCode(code,[],&staticCode) == errSecSuccess,.context)
    guard let staticCode else { throw EngineFailure.context }
    try require(SecCodeCopySigningInformation(staticCode,SecCSFlags(rawValue:kSecCSSigningInformation),&information) == errSecSuccess,.context)
    guard let values = information as? [String:Any],
          let entitlements = values[kSecCodeInfoEntitlementsDict as String] as? [String:Any],
          signedBoolean(entitlements["com.apple.security.app-sandbox"]) else { throw EngineFailure.context }
    try require(getppid() == pid,.context)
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
    let root = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Aglit Customer Host/store-native-vms").path
    try require(directory == root + "/" + request["vmId"]! && URL(fileURLWithPath:directory).resolvingSymlinksInPath().path == directory && FileManager.default.changeCurrentDirectoryPath(directory),.custody)
    var socketBefore = stat(); try require(lstat("agent.sock",&socketBefore) == 0 && socketBefore.st_mode & S_IFMT == S_IFSOCK && socketBefore.st_uid == getuid() && socketBefore.st_mode & 0o077 == 0,.custody)
    let fd = socket(AF_UNIX,SOCK_STREAM,0); try require(fd >= 0,.custody); defer { close(fd) }
    var address = agentAddress(); let result = withUnsafePointer(to:&address) { $0.withMemoryRebound(to:sockaddr.self,capacity:1) { Darwin.connect(fd,$0,socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    try require(result == 0 && peerPid(fd) == expected && processParent(expected) == getppid(),.context); try sameEngine(expected)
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
final class Engine: NSObject, NSApplicationDelegate, VZVirtualMachineDelegate {
    var vm: VZVirtualMachine?; var window: NSWindow?; var held: [Held] = []; var directory = ""; var nonce = ""; var suspending = false
    var listener: Int32 = -1; var listenerStamp: stat?; var listenerSource: DispatchSourceRead?; var signals: [DispatchSourceSignal] = []
    var configurationDigest = ""; var vmId = ""; var control = Data(); var parent: pid_t = 0; var parentTimer: Timer?
    func launch(_ request: [String:String]) throws {
        try parentContext(); parent = getppid(); nonce = request["nonce"]!; directory = request["vmDirectory"]!; vmId = request["vmId"]!; configurationDigest = request["configurationSha256"]!
        let root = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Aglit Customer Host/store-native-vms").path
        try require(directory == root + "/" + request["vmId"]! && URL(fileURLWithPath:directory).resolvingSymlinksInPath().path == directory,.custody)
        var info = stat(); try require(lstat(directory,&info) == 0 && info.st_mode & S_IFMT == S_IFDIR && info.st_uid == getuid() && info.st_mode & 0o077 == 0,.custody)
        let config = try Held(directory + "/configuration.json",maximum:16384); held.append(config)
        try require(flock(config.fd,LOCK_EX | LOCK_NB) == 0,.custody)
        let bytes = try config.bytes(maximum:16384); try require(digest(bytes) == request["configurationSha256"],.custody)
        guard let value = try JSONSerialization.jsonObject(with:bytes) as? [String:Any] else { throw EngineFailure.configuration }
        let keys: Set<String> = ["kind","vmId","hardwareModel","machineIdentifier","macAddress","cpuCount","memoryBytes","displayWidth","displayHeight","bootstrapArchiveSha256"]
        try require(Set(value.keys) == keys && value["kind"] as? String == "aglit-mac-store-vm-configuration-v1" && value["vmId"] as? String == request["vmId"],.configuration)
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
        let storage = VZVirtioBlockDeviceConfiguration(attachment:try VZDiskImageStorageDeviceAttachment(url:URL(fileURLWithPath:disk.path),readOnly:false)); configValue.storageDevices = [storage]
        let network = VZVirtioNetworkDeviceConfiguration(); network.macAddress = address; network.attachment = VZNATNetworkDeviceAttachment(); configValue.networkDevices = [network]
        configValue.socketDevices = [VZVirtioSocketDeviceConfiguration()]
        let bootstrapDirectory = directory + "/bootstrap"
        var bootstrapInfo = stat(); try require(URL(fileURLWithPath:bootstrapDirectory).resolvingSymlinksInPath().path == bootstrapDirectory && lstat(bootstrapDirectory,&bootstrapInfo) == 0 && bootstrapInfo.st_mode & S_IFMT == S_IFDIR && bootstrapInfo.st_uid == getuid() && bootstrapInfo.st_mode & 0o077 == 0,.custody)
        try require(try Set(FileManager.default.contentsOfDirectory(atPath:bootstrapDirectory)) == ["customer-vendor-bootstrap.zip"],.custody)
        let bootstrap = try Held(bootstrapDirectory + "/customer-vendor-bootstrap.zip",maximum:1_048_832); held.append(bootstrap)
        guard let expectedBootstrap = value["bootstrapArchiveSha256"] as? String else { throw EngineFailure.configuration }
        try require(matches(expectedBootstrap,"^[a-f0-9]{64}$") && digest(bootstrap.bytes(maximum:1_048_832)) == expectedBootstrap,.custody)
        let share = VZVirtioFileSystemDeviceConfiguration(tag:"com.apple.virtio-fs.automount")
        share.share = VZMultipleDirectoryShare(directories:["aglit-bootstrap":VZSharedDirectory(url:URL(fileURLWithPath:bootstrapDirectory),readOnly:true)])
        configValue.directorySharingDevices = [share]
        try configValue.validate(); for file in held { try file.stable() }
        let machineValue = VZVirtualMachine(configuration:configValue); machineValue.delegate = self; vm = machineValue
        let view = VZVirtualMachineView(); view.virtualMachine = machineValue
        let windowValue = NSWindow(contentRect:NSRect(x:0,y:0,width:1024,height:768),styleMask:[.titled,.closable,.resizable,.miniaturizable],backing:.buffered,defer:false)
        windowValue.isReleasedWhenClosed = false; windowValue.title = "Aglit Mini Computer"; windowValue.contentView = view; window = windowValue
        let running = {
            windowValue.makeKeyAndOrderFront(nil); emit("running")
            self.parentTimer = Timer.scheduledTimer(withTimeInterval:1,repeats:true) { _ in
                do { try config.unchanged(); try bootstrap.unchanged(); if getppid() != self.parent { self.suspend() } }
                catch { emit("failed",.custody); self.suspend() }
            }
            self.observeControl()
            for code in [SIGTERM,SIGINT] { signal(code,SIG_IGN); let source = DispatchSource.makeSignalSource(signal:code,queue:.main); source.setEventHandler { self.suspend() }; source.resume(); self.signals.append(source) }
            do { try self.startAgentListener() } catch { emit("failed",.custody) }
        }
        let savedPath = directory + "/state.vzvmsave"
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
        var existing = stat(); try require(lstat("agent.sock",&existing) != 0 && errno == ENOENT,.custody)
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
                    let pid = try peerPid(client); try require(try processParent(pid) == self.parent,.context)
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
    func closeListener() throws {
        guard listener >= 0 else { return }; listener = -1; listenerSource?.cancel(); listenerSource = nil
        guard let saved = listenerStamp else { throw EngineFailure.custody }
        var current = stat(); try require(lstat(directory + "/agent.sock",&current) == 0 && current.st_dev == saved.st_dev && current.st_ino == saved.st_ino && current.st_mode & S_IFMT == S_IFSOCK && current.st_uid == getuid() && unlink(directory + "/agent.sock") == 0,.custody)
        listenerStamp = nil
    }
    func observeControl() {
        FileHandle.standardInput.readabilityHandler = { file in
            let bytes = file.availableData
            DispatchQueue.main.async {
                if bytes.isEmpty { file.readabilityHandler = nil; self.suspend(); return }
                self.control.append(bytes)
                if self.control.count > 8192 { file.readabilityHandler = nil; emit("refused",.input); return }
                while let end = self.control.firstIndex(of:10) {
                    let packet = self.control.prefix(upTo:end); self.control.removeSubrange(...end)
                    do {
                        let value = try frame(Data(packet),keys:["kind","nonce","action"])
                        try require(value["kind"] == "aglit-mac-store-engine-control-v1" && value["nonce"] == self.nonce && ["show","suspend"].contains(value["action"]!))
                        try parentContext(); try require(getppid() == self.parent,.context)
                        if value["action"] == "show" { self.window?.makeKeyAndOrderFront(nil) } else { self.suspend() }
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
            let connecting = CommandLine.arguments[1] == "--connect"
            try require(connecting || CommandLine.arguments[1] == "--run")
            var keys: Set<String> = ["kind","nonce","vmId","vmDirectory","configurationSha256"]; if connecting { keys.insert("enginePid") }
            let request = try frame(input(),keys:keys)
            try require(request["kind"] == (connecting ? "aglit-mac-store-engine-connect-v1" : "aglit-mac-store-engine-launch-v1") && matches(request["nonce"]!,"^[a-f0-9]{64}$") && matches(request["configurationSha256"]!,"^[a-f0-9]{64}$") && matches(request["vmId"]!,"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"))
            if connecting { try connectAgent(request); return }
            let engine = Engine(); let app = NSApplication.shared; app.delegate = engine
            try engine.launch(request); withExtendedLifetime(engine) { app.run() }
        } catch { emit("refused",error as? EngineFailure ?? .configuration); exit(1) }
    }
}
