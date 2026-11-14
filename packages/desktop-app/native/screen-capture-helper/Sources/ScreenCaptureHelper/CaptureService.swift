import ApplicationServices
import CoreGraphics
import Darwin
import Foundation
import Security

enum CaptureService {
    enum Role: UInt8 {
        case capture = 1
        case input = 2
        case permissionStatus = 3
        case requestScreenRecording = 4
        case requestAccessibility = 5
        case computerUse = 6
        case video = 7
    }

    private struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    private struct Installation {
        let lane: String
        var label: String { "ai.aglit.desktop.screen-capture-service.\(lane)" }
        var domain: String { "gui/\(getuid())" }
        var job: String { "\(domain)/\(label)" }

        var directory: URL {
            let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? ""
            return URL(fileURLWithPath: NSHomeDirectory())
                .appendingPathComponent("Library/Application Support/\(name)")
        }

        var bundle: URL { directory.appendingPathComponent("\(directory.lastPathComponent).app") }
        var executable: URL { bundle.appendingPathComponent("Contents/MacOS/screen-capture-helper") }
        var plist: URL { directory.appendingPathComponent("service.plist") }

        func socketPath() throws -> String {
            var pathBuffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
            guard confstr(_CS_DARWIN_USER_TEMP_DIR, &pathBuffer, pathBuffer.count) > 0 else {
                throw Failure("Could not resolve the per-user socket directory")
            }
            return String(cString: pathBuffer) + "aglit-sck-\(lane).sock"
        }

        func address() throws -> sockaddr_un {
            let path = try socketPath()
            var address = sockaddr_un()
            let bytes = path.utf8CString
            guard bytes.count <= MemoryLayout.size(ofValue: address.sun_path) else {
                throw Failure("Screen capture service socket path is too long")
            }
            address.sun_family = sa_family_t(AF_UNIX)
            address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
            withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes.map { UInt8(bitPattern: $0) }) }
            return address
        }
    }

    // Both values are sealed by the company signature and generated from the
    // explicit shared identity descriptor. Never read an environment override.
    private static let helperID = Bundle.main.bundleIdentifier ?? ""
    private static let helperLane = Bundle.main.object(forInfoDictionaryKey: "AglitScreenControlEnvironment") as? String
    private static let desktopLanes = [
        "ai.aglit.desktop": "production",
        "ai.aglit.desktop.staging": "staging",
        "ai.aglit.desktop.dev": "dev"
    ]

    private static func requirement(_ identifier: String) -> SecRequirement? {
        let rule = """
        identifier "\(identifier)" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"
        """
        var result: SecRequirement?
        guard SecRequirementCreateWithString(rule as CFString, [], &result) == errSecSuccess else { return nil }
        return result
    }

    private static func runningCode(_ attributes: [CFString: Any]) -> SecCode? {
        var code: SecCode?
        guard SecCodeCopyGuestWithAttributes(nil, attributes as CFDictionary, [], &code) == errSecSuccess else { return nil }
        return code
    }

    private static func valid(_ code: SecCode, identifier: String) -> Bool {
        guard let rule = requirement(identifier) else { return false }
        return SecCodeCheckValidity(code, [], rule) == errSecSuccess
    }

    private static func desktopLane(pid: pid_t) -> String? {
        guard pid > 1, let code = runningCode([kSecGuestAttributePid: pid]) else { return nil }
        return desktopLanes.first { valid(code, identifier: $0.key) }?.value
    }

    private static func peer(_ fd: Int32) -> (SecCode, pid_t)? {
        var uid: uid_t = 0
        var gid: gid_t = 0
        var token = audit_token_t()
        var size = socklen_t(MemoryLayout.size(ofValue: token))
        guard getpeereid(fd, &uid, &gid) == 0, uid == getuid(),
              getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) == 0,
              size == MemoryLayout.size(ofValue: token) else { return nil }
        let pid = pid_t(bitPattern: token.val.5)
        let data = withUnsafeBytes(of: &token) { Data($0) }
        guard let code = runningCode([kSecGuestAttributeAudit: data]),
              valid(code, identifier: helperID) else { return nil }
        return (code, pid)
    }

    private static func parent(of pid: pid_t) -> pid_t? {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout.size(ofValue: info))
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
        return pid_t(info.pbi_ppid)
    }

    private static func codeHashes(_ code: SecStaticCode) -> [Data]? {
        var info: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSSigningInformation)
        guard SecCodeCopySigningInformation(code, flags, &info) == errSecSuccess else { return nil }
        return (info as? [String: Any])?[kSecCodeInfoCdHashes as String] as? [Data]
    }

    private static func signedPayload(_ bundle: URL) -> [Data]? {
        var code: SecStaticCode?
        guard let rule = requirement(helperID),
              SecStaticCodeCreateWithPath(bundle as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures), rule) == errSecSuccess,
              let hashes = codeHashes(code), !hashes.isEmpty else { return nil }
        return hashes
    }

    private static func launchctl(_ arguments: [String]) throws -> Bool {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        process.arguments = arguments
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        return process.terminationStatus == 0
    }

    private static func install(_ source: URL, hashes: [Data], at target: Installation) throws {
        let files = FileManager.default
        let loaded = try launchctl(["print", target.job])
        // Comparing verified CodeDirectory hashes ignores archive paths and
        // signing timestamps while covering the executable and sealed resources.
        if signedPayload(target.bundle) != hashes {
            let replacement = target.directory.appendingPathComponent(UUID().uuidString + ".app")
            defer { try? files.removeItem(at: replacement) }
            try files.copyItem(at: source, to: replacement)
            guard signedPayload(replacement) == hashes else {
                throw Failure("Copied screen capture service failed signature verification")
            }
            if loaded {
                guard try launchctl(["bootout", target.job]) else {
                    throw Failure("Could not stop the previous screen capture service")
                }
            }
            if files.fileExists(atPath: target.bundle.path) {
                guard renameatx_np(AT_FDCWD, replacement.path, AT_FDCWD, target.bundle.path, UInt32(RENAME_SWAP)) == 0 else {
                    throw Failure("Could not replace the screen capture service bundle")
                }
            } else {
                try files.moveItem(at: replacement, to: target.bundle)
            }
        } else if loaded {
            return
        }

        let configuration: [String: Any] = [
            "Label": target.label,
            "AssociatedBundleIdentifiers": desktopLanes.filter { $0.value == target.lane }.map(\.key),
            "ProgramArguments": [target.executable.path, "--capture-service", target.lane],
            "RunAtLoad": true,
            "KeepAlive": true,
            "ProcessType": "Interactive",
            "EnvironmentVariables": ["AGLIT_SCK_LOG_PATH": target.directory.appendingPathComponent("helper.log").path]
        ]
        let data = try PropertyListSerialization.data(fromPropertyList: configuration, format: .xml, options: 0)
        try data.write(to: target.plist, options: .atomic)
        guard try launchctl(["bootstrap", target.domain, target.plist.path]) else {
            throw Failure("Could not start the per-user screen capture service")
        }
    }

    private static var isSignedHelper: Bool {
        var ownCode: SecCode?
        guard SecCodeCopySelf([], &ownCode) == errSecSuccess, let ownCode else { return false }
        return valid(ownCode, identifier: helperID)
    }

    static var allowsComputerUseSession: Bool {
        guard let lane = helperLane, desktopLanes.values.contains(lane), isSignedHelper,
              let parentCode = runningCode([kSecGuestAttributePid: getppid()]),
              valid(parentCode, identifier: helperID) else { return false }
        let target = Installation(lane: lane)
        return Bundle.main.executableURL?.resolvingSymlinksInPath() == target.executable.resolvingSymlinksInPath()
            && signedPayload(target.bundle) != nil
    }

    static var allowsLegacyStdio: Bool {
        return !isSignedHelper
    }

    // Source/unsigned builds keep their existing stdio lifecycle.
    static func bridge(_ role: Role) throws -> Bool {
        let source = Bundle.main.bundleURL
        guard isSignedHelper else { return false }
        let parentPID = getppid()
        guard let lane = desktopLane(pid: parentPID), lane == helperLane else {
            throw Failure("Screen capture service requires a signed Aglit Desktop parent")
        }
        guard let hashes = signedPayload(source) else {
            throw Failure("Screen capture helper bundle failed signature verification")
        }

        let watcher = DispatchSource.makeProcessSource(identifier: parentPID, eventMask: .exit, queue: .global())
        watcher.setEventHandler { exit(0) }
        watcher.resume()
        defer { watcher.cancel() }
        guard getppid() == parentPID else { return true }

        let target = Installation(lane: lane)
        let files = FileManager.default
        try files.createDirectory(at: target.directory.deletingLastPathComponent(), withIntermediateDirectories: true,
                                  attributes: [.posixPermissions: 0o700])
        try files.createDirectory(at: target.directory, withIntermediateDirectories: true,
                                  attributes: [.posixPermissions: 0o700])
        var directoryStat = stat()
        guard lstat(target.directory.path, &directoryStat) == 0, directoryStat.st_uid == getuid(),
              directoryStat.st_mode & S_IFMT == S_IFDIR, directoryStat.st_mode & 0o077 == 0 else {
            throw Failure("Screen capture service requires a private installation directory")
        }
        let lock = open(target.directory.appendingPathComponent("install.lock").path,
                        O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_RDWR, 0o600)
        guard lock >= 0 else { throw Failure("Could not open the screen capture service install lock") }
        defer { close(lock) }
        guard flock(lock, LOCK_EX) == 0 else { throw Failure("Could not lock the screen capture service install") }

        try install(source, hashes: hashes, at: target)
        var address = try target.address()
        let addressLength = socklen_t(address.sun_len)
        let deadline = ProcessInfo.processInfo.systemUptime + 8
        while ProcessInfo.processInfo.systemUptime < deadline {
            let fd = socket(AF_UNIX, SOCK_STREAM, 0)
            guard fd >= 0 else { break }
            let connected = withUnsafePointer(to: &address) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, addressLength) }
            }
            if connected == 0 {
                defer { close(fd) }
                var code: SecStaticCode?
                guard let (running, _) = peer(fd),
                      SecCodeCopyStaticCode(running, [], &code) == errSecSuccess, let code,
                      codeHashes(code) == hashes else {
                    throw Failure("Screen capture service peer signature did not match")
                }
                var byte = role.rawValue
                guard write(fd, &byte, 1) == 1 else { throw Failure("Screen capture service connection closed") }
                flock(lock, LOCK_UN)
                var readiness = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
                guard poll(&readiness, 1, 5000) > 0, read(fd, &byte, 1) == 1 else {
                    throw Failure("Screen capture service did not admit the connection")
                }
                if byte == 0 {
                    let permission = (role == .capture || role == .video) ? "Screen Recording" : "Accessibility"
                    throw Failure("Screen Control requires \(permission)")
                }
                guard byte == 1 else { throw Failure("Invalid screen capture service response") }
                relay(fd)
                return true
            }
            close(fd)
            usleep(50_000)
        }
        throw Failure("Could not connect to the per-user screen capture service")
    }

    private static func copy(_ input: Int32, to output: Int32) {
        var bytes = [UInt8](repeating: 0, count: 65536)
        while true {
            let count = read(input, &bytes, bytes.count)
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { return }
            let sent = bytes.withUnsafeBytes { buffer -> Bool in
                guard let start = buffer.baseAddress else { return false }
                var offset = 0
                while offset < count {
                    let size = write(output, start + offset, count - offset)
                    if size < 0 && errno == EINTR { continue }
                    guard size > 0 else { return false }
                    offset += size
                }
                return true
            }
            if !sent { return }
        }
    }

    private static func relay(_ fd: Int32) {
        DispatchQueue.global(qos: .userInitiated).async {
            copy(STDIN_FILENO, to: fd)
            shutdown(fd, SHUT_WR)
        }
        copy(fd, to: STDOUT_FILENO)
        // End the process before closing/reusing the descriptor while the input relay may be blocked.
        exit(0)
    }

    @available(macOS 13.0, *)
    static func listen(lane: String) throws {
        guard desktopLanes.values.contains(lane), lane == helperLane, getppid() == 1 else {
            throw Failure("Screen capture service requires a per-user launchd job")
        }
        let target = Installation(lane: lane)
        guard Bundle.main.executableURL?.resolvingSymlinksInPath() == target.executable.resolvingSymlinksInPath(),
              signedPayload(target.bundle) != nil else {
            throw Failure("Screen capture service requires its installed signed bundle")
        }
        var address = try target.address()
        let listener = socket(AF_UNIX, SOCK_STREAM, 0)
        guard listener >= 0 else { throw Failure("Could not create screen capture service socket") }
        let socketPath = try target.socketPath()
        unlink(socketPath)
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bound == 0, Darwin.listen(listener, 8) == 0 else {
            close(listener)
            throw Failure("Could not bind screen capture service socket")
        }

        // Capture streams belong to each connection. Allow overlapping capture clients
        // during promotion, while keeping the native keyboard and pointer state exclusive.
        let captureSlot = DispatchSemaphore(value: 4)
        let inputSlot = DispatchSemaphore(value: 1)
        let videoSlot = DispatchSemaphore(value: 4)
        let computerUseSlot = DispatchSemaphore(value: 8)
        DispatchQueue.global(qos: .userInitiated).async {
            while true {
                let client = accept(listener, nil, nil)
                if client < 0 {
                    if errno == EINTR { continue }
                    exit(1)
                }
                guard let (_, pid) = peer(client), let parent = parent(of: pid),
                      desktopLane(pid: parent) == lane else {
                    close(client)
                    continue
                }

                var readiness = pollfd(fd: client, events: Int16(POLLIN), revents: 0)
                var byte: UInt8 = 0
                guard poll(&readiness, 1, 500) > 0, read(client, &byte, 1) == 1,
                      let role = Role(rawValue: byte) else {
                    close(client)
                    continue
                }
                // Only the explicit local setup action requests consent. Status and
                // ordinary capture connections must never present a permission prompt.
                if role == .permissionStatus || role == .requestScreenRecording || role == .requestAccessibility {
                    var admitted: UInt8 = 1
                    guard write(client, &admitted, 1) == 1 else { close(client); continue }
                    DispatchQueue.main.async {
                        if role == .requestScreenRecording && !CGPreflightScreenCaptureAccess() {
                            _ = CGRequestScreenCaptureAccess()
                        }
                        if role == .requestAccessibility && !AXIsProcessTrusted() {
                            _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
                        }
                        let accessibility = AXIsProcessTrusted()
                        let capture = CGPreflightScreenCaptureAccess()
                        if role == .requestScreenRecording && !capture {
                            ScreenControlPermissionPanel.show(bundleURL: target.bundle, accessibility: false)
                        } else if role == .requestAccessibility && !accessibility {
                            ScreenControlPermissionPanel.show(bundleURL: target.bundle, accessibility: true)
                        }
                        let response: [String: Any] = [
                            "nativePermissionPanelVisible": ScreenControlPermissionPanel.isVisible,
                            "protocolVersion": 1, "environment": lane,
                            "bundleIdentifier": helperID, "bundlePath": target.bundle.path,
                            "accessibilityTrusted": accessibility, "screenCaptureGranted": capture,
                            "allGranted": accessibility && capture,
                            "screenRecording": capture ? "granted" : "denied",
                            "servicePid": getpid()
                        ]
                        if let data = try? JSONSerialization.data(withJSONObject: response) {
                            let handle = FileHandle(fileDescriptor: client, closeOnDealloc: true)
                            try? handle.write(contentsOf: data + Data([10]))
                            try? handle.close()
                        } else { close(client) }
                    }
                    continue
                }
                if role == .computerUse {
                    // Separate sessions use the SAME installed executable/signature;
                    // upstream process-global AX indexes/cursors never cross sessions.
                    guard computerUseSlot.wait(timeout: .now() + 1) == .success else { close(client); continue }
                    var admitted: UInt8 = 1
                    guard write(client, &admitted, 1) == 1 else { close(client); computerUseSlot.signal(); continue }
                    DispatchQueue.global(qos: .userInitiated).async {
                        defer { computerUseSlot.signal() }
                        let handle = FileHandle(fileDescriptor: client, closeOnDealloc: true)
                        let process = Process()
                        process.executableURL = target.executable
                        process.arguments = ["--computer-use-session"]
                        process.environment = ["HOME": NSHomeDirectory(), "PATH": "/usr/bin:/bin",
                            "OPEN_COMPUTER_USE_IMAGE_FORMAT": "png", "OPEN_COMPUTER_USE_ACTION_READ_BACK": "0",
                            "OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS": "0",
                            "OPEN_COMPUTER_USE_VIRTUAL_DISPLAY_ENABLED": "false"]
                        process.standardInput = handle
                        process.standardOutput = handle
                        process.standardError = FileHandle.standardError
                        do { try process.run(); process.waitUntilExit() } catch { }
                        try? handle.close()
                    }
                    continue
                }
                let permitted = (role == .capture || role == .video) ? CGPreflightScreenCaptureAccess() : AXIsProcessTrusted()
                var admitted: UInt8 = permitted ? 1 : 0
                guard permitted else {
                    _ = write(client, &admitted, 1)
                    close(client)
                    continue
                }
                let slot = role == .video ? videoSlot : role == .capture ? captureSlot : inputSlot
                guard slot.wait(timeout: .now() + 1) == .success else {
                    close(client)
                    continue
                }
                guard write(client, &admitted, 1) == 1 else {
                    close(client)
                    slot.signal()
                    continue
                }
                Task {
                    let handle = FileHandle(fileDescriptor: client, closeOnDealloc: true)
                    let reader = SocketLineReader(fd: client)
                    if role == .video {
                        if #available(macOS 14.0, *),
                           let line = await reader.readLine(),
                           let target = try? JSONDecoder().decode(ScreenControlVideo.Target.self, from: Data(line.utf8)) {
                            let video = ScreenControlVideo(output: handle)
                            do {
                                try await video.start(target)
                                // Closing the authenticated bridge releases this exact capture.
                                _ = await reader.readLine()
                            } catch { }
                            shutdown(client, SHUT_RDWR)
                            await video.stop()
                        }
                    } else {
                        let helper = ScreenCaptureHelper(output: handle, serviceRole: role)
                        helper.writeReady()
                        await helper.run { await reader.readLine() }
                    }
                    try? handle.close()
                    slot.signal()
                }
            }
        }
    }
}

// Each connection awaits one read at a time.
private final class SocketLineReader: @unchecked Sendable {
    let fd: Int32
    private var pending = Data()

    init(fd: Int32) { self.fd = fd }

    func readLine() async -> String? {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: self.next())
            }
        }
    }

    private func next() -> String? {
        var bytes = [UInt8](repeating: 0, count: 8192)
        while true {
            if let newline = pending.firstIndex(of: 10) {
                let line = String(data: pending[..<newline], encoding: .utf8)
                pending = Data(pending[pending.index(after: newline)...])
                return line
            }
            guard pending.count < 1024 * 1024 else { return nil }
            let count = read(fd, &bytes, bytes.count)
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { return nil }
            pending.append(contentsOf: bytes.prefix(count))
        }
    }
}
