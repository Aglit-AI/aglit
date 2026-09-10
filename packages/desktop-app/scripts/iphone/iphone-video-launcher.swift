import AppKit
import Foundation
import Darwin

// LaunchServices owns the capture app's TCC identity. Spawning its executable
// directly would attribute authorization to iTerm, sshd, or the Node bridge.
let captureArguments = Array(CommandLine.arguments.dropFirst())
guard !captureArguments.contains("--bridge-socket") else {
    fputs("The capture socket is private to the launcher.\n", stderr)
    exit(1)
}
let bundle = URL(fileURLWithPath: CommandLine.arguments[0])
    .resolvingSymlinksInPath().deletingLastPathComponent()
    .appendingPathComponent("Aglit iPhone Video.app")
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
var application: NSRunningApplication?
func finish(_ code: Int32) -> Never {
    application?.terminate()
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
let config = NSWorkspace.OpenConfiguration()
config.activates = false
config.hides = true
config.createsNewApplicationInstance = true
config.arguments = captureArguments + ["--bridge-socket", socketPath]
NSWorkspace.shared.openApplication(at: bundle, configuration: config) { app, error in
    guard let app, error == nil else {
        fputs("Cannot launch capture app: \(String(describing: error))\n", stderr)
        finish(1)
    }
    application = app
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
