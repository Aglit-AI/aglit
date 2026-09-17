import AppKit
import Foundation
import Darwin

// LaunchServices owns the capture app's TCC identity. Spawning its executable
// directly would attribute authorization to iTerm, sshd, or the Node bridge.
var captureArguments = Array(CommandLine.arguments.dropFirst())
guard !captureArguments.contains("--bridge-socket") else {
    fputs("The capture socket is private to the launcher.\n", stderr)
    exit(1)
}
let bundle = URL(fileURLWithPath: CommandLine.arguments[0])
    .resolvingSymlinksInPath().deletingLastPathComponent()
    .appendingPathComponent("Aglit iPhone Video.app")
// A host-verified mapping may be sealed into the signed candidate. This lets
// an existing bridge acquire a newly provisioned helper without changing its
// environment or restarting its input sessions. It never selects by name.
if let rawBindings = Bundle(url: bundle)?.infoDictionary?["AglitCaptureBindings"] {
    guard let bindings = rawBindings as? [String: String], !bindings.isEmpty else {
        fputs("Invalid signed capture bindings.\n", stderr); exit(1)
    }
    var normalized = [String: String]()
    var captureIds = Set<String>()
    for (key, value) in bindings {
        let udid = key.replacingOccurrences(of: "-", with: "").lowercased()
        guard [24, 40].contains(udid.count),
              udid.allSatisfy({ $0.isASCII && $0.isHexDigit }),
              !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              value.count <= 512,
              value.rangeOfCharacter(from: .controlCharacters) == nil,
              normalized[udid] == nil, captureIds.insert(value).inserted else {
            fputs("Invalid or ambiguous signed capture binding.\n", stderr); exit(1)
        }
        normalized[udid] = value
    }
    let permissionMode = captureArguments.contains("--authorize-capture") ||
        captureArguments.contains("--check-capture-permission")
    if !permissionMode {
        guard captureArguments.filter({ $0 == "--udid" }).count == 1,
              let index = captureArguments.firstIndex(of: "--udid"),
              index + 1 < captureArguments.count,
              let captureId = normalized[captureArguments[index + 1]
                .replacingOccurrences(of: "-", with: "").lowercased()] else {
            fputs("Missing signed capture binding for registered UDID.\n", stderr); exit(1)
        }
        if let captureIndex = captureArguments.firstIndex(of: "--capture-device-id") {
            guard captureArguments.filter({ $0 == "--capture-device-id" }).count == 1,
                  captureIndex + 1 < captureArguments.count,
                  captureArguments[captureIndex + 1] == captureId else {
                fputs("Capture identity conflicts with signed host binding.\n", stderr); exit(1)
            }
        } else {
            captureArguments += ["--capture-device-id", captureId]
        }
    }
}
let directory = "/tmp/aglit-video-" + UUID().uuidString
let socketPath = directory + "/stream"
do {
    try FileManager.default.createDirectory(atPath: directory,
        withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
} catch {
    fputs("Cannot create private capture transport: \(error)\n", stderr)
    exit(1)
}
let listener = socket(AF_UNIX, SOCK_STREAM, 0)
guard listener >= 0 else { try? FileManager.default.removeItem(atPath: directory); exit(1) }
var address = sockaddr_un()
address.sun_family = sa_family_t(AF_UNIX)
address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
let pathBytes = socketPath.utf8CString
withUnsafeMutableBytes(of: &address.sun_path) { buffer in
    buffer.copyBytes(from: pathBytes.map { UInt8(bitPattern: $0) })
}
let bound = withUnsafePointer(to: &address) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
}
guard bound == 0, listen(listener, 1) == 0 else {
    close(listener); try? FileManager.default.removeItem(atPath: directory); exit(1)
}
func finish(_ code: Int32) -> Never {
    for app in NSRunningApplication.runningApplications(
        withBundleIdentifier: "ai.aglit.iphone-video-capture"
    ) where app.processIdentifier != 0 {
        app.terminate()
    }
    close(listener)
    try? FileManager.default.removeItem(atPath: directory)
    exit(code)
}
signal(SIGPIPE, SIG_IGN)
signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)
let termination = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
termination.setEventHandler { finish(1) }
termination.resume()
let interruption = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
interruption.setEventHandler { finish(1) }
interruption.resume()
// Launch Services (`open -n -a --args`) keeps Camera TCC on the notarized
// Aglit iPhone Video app identity and actually forwards --udid/--bridge-socket.
// NSWorkspace.openApplication was launching the app without those arguments.
let opener = Process()
opener.executableURL = URL(fileURLWithPath: "/usr/bin/open")
opener.arguments =
    ["-n", "-a", bundle.path, "--args"] + captureArguments + ["--bridge-socket", socketPath]
do {
    try opener.run()
    opener.waitUntilExit()
    if opener.terminationStatus != 0 {
        fputs("Cannot launch capture app (open exit \(opener.terminationStatus))\n", stderr)
        finish(1)
    }
} catch {
    fputs("Cannot launch capture app: \(error)\n", stderr)
    finish(1)
}
DispatchQueue.global().async {
    var pending = pollfd(fd: listener, events: Int16(POLLIN), revents: 0)
    guard poll(&pending, 1, 15_000) > 0 else {
        fputs("Capture app did not attach within 15 seconds.\n", stderr)
        DispatchQueue.main.async { finish(1) }
        return
    }
    let connection = accept(listener, nil, nil)
    guard connection >= 0 else { DispatchQueue.main.async { finish(1) }; return }
    var peerUid: uid_t = 0
    var peerGid: gid_t = 0
    guard getpeereid(connection, &peerUid, &peerGid) == 0, peerUid == getuid() else {
        close(connection)
        DispatchQueue.main.async { finish(1) }
        return
    }
    let channel = FileHandle(fileDescriptor: connection, closeOnDealloc: true)
    let permissionMode = captureArguments.contains("--authorize-capture") ||
        captureArguments.contains("--check-capture-permission")
    // Closing the launcher's stdin releases exactly this capture. SIGKILL also
    // closes the socket, so the app exits instead of leaving an orphan source.
    if !permissionMode {
        DispatchQueue.global().async {
            _ = FileHandle.standardInput.readDataToEndOfFile()
            shutdown(connection, SHUT_WR)
        }
    }
    var permissionOutput = Data()
    do {
        while let bytes = try channel.read(upToCount: 64 * 1024), !bytes.isEmpty {
            if permissionMode { permissionOutput.append(bytes) }
            try FileHandle.standardOutput.write(contentsOf: bytes)
        }
    } catch {
        DispatchQueue.main.async { finish(1) }
        return
    }
    let result: Int32 = !permissionMode ||
        String(data: permissionOutput, encoding: .utf8) == "USB display capture permission granted\n" ? 0 : 1
    DispatchQueue.main.async { finish(result) }
}
RunLoop.main.run()
