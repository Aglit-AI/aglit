import AVFoundation
import CoreMediaIO
import VideoToolbox
import Foundation
import Darwin

// Native USB display -> hardware H.264. No screenshot calls, frame polling,
// desktop capture, windows, or fallback device selection.
// Wire v1: BE u32 length, u8 kind, u8 version, u16 reserved, u64 PTS(us).
// 1 config JSON; 2 Annex-B key AU; 3 delta AU; 4 end; 5 UTF-8 error.
private let outputLock = NSLock()
private func appendBE<T: FixedWidthInteger>(_ value: T, to data: inout Data) {
    var encoded = value.bigEndian
    withUnsafeBytes(of: &encoded) { data.append(contentsOf: $0) }
}
private func packet(_ kind: UInt8, _ data: Data = Data(), pts: UInt64 = 0) {
    guard data.count <= 16 * 1024 * 1024 else { return }
    var header = Data()
    appendBE(UInt32(data.count), to: &header)
    header.append(kind)
    header.append(1)
    appendBE(UInt16(0), to: &header)
    appendBE(pts, to: &header)
    outputLock.lock()
    defer { outputLock.unlock() }
    do {
        try FileHandle.standardOutput.write(contentsOf: header)
        try FileHandle.standardOutput.write(contentsOf: data)
    } catch { exit(0) }
}
private func fail(_ message: String) -> Never {
    packet(5, Data(message.utf8))
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}
private func normalizedID(_ value: String) -> String {
    value.replacingOccurrences(of: "-", with: "").lowercased()
}
private let encodeCallback: VTCompressionOutputCallback = { refcon, _, status, flags, sample in
    guard let refcon else { return }
    let owner = Unmanaged<IphoneVideoCapture>.fromOpaque(refcon).takeUnretainedValue()
    guard status == noErr else { fail("iPhone H264 encode failed: \(status)") }
    guard !flags.contains(.frameDropped), let sample else {
        owner.droppedFrame()
        return
    }
    owner.encoded(sample)
}

final class IphoneVideoCapture: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "ai.aglit.iphone.video")
    private let fps: Int
    private var encoder: VTCompressionSession?
    private var width: Int32 = 0
    private var height: Int32 = 0
    private var lastFrameTime: Double = 0
    private var observers: [NSObjectProtocol] = []
    private let encodeSlot = DispatchSemaphore(value: 1)

    init(udid: String, captureDeviceID: String?, fps: Int) throws {
        self.fps = fps
        super.init()
        guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
            fail("USB display capture permission required for Aglit iPhone Video; run the installed launcher with --authorize-capture on the physical host")
        }
        var address = CMIOObjectPropertyAddress(
            mSelector: CMIOObjectPropertySelector(kCMIOHardwarePropertyAllowScreenCaptureDevices),
            mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
            mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain)
        )
        var enabled: UInt32 = 1
        let status = CMIOObjectSetPropertyData(
            CMIOObjectID(kCMIOObjectSystemObject), &address, 0, nil,
            UInt32(MemoryLayout<UInt32>.size), &enabled
        )
        guard status == noErr else { fail("USB iPhone display discovery unavailable: \(status)") }
        // Modern macOS exposes an opaque, persistent capture UID rather than
        // the USB UDID. Only a host-provisioned exact binding may override it.
        // CMIO discovery is asynchronous after enabling USB display capture.
        let discoveryDeadline = Date(timeIntervalSinceNow: 5)
        var selected: AVCaptureDevice?
        repeat {
            let devices = AVCaptureDevice.devices(for: .muxed)
            selected = devices.first(where: { candidate in
                guard candidate.isConnected else { return false }
                if let captureDeviceID { return candidate.uniqueID == captureDeviceID }
                return normalizedID(candidate.uniqueID) == normalizedID(udid)
            })
            if selected != nil { break }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
        } while Date() < discoveryDeadline
        guard let device = selected else { fail("Exact USB iPhone display unavailable; verify host capture binding") }
        session.beginConfiguration()
        let input = try AVCaptureDeviceInput(device: device)
        guard session.canAddInput(input) else { fail("Cannot attach USB display input") }
        session.addInput(input)
        let output = AVCaptureVideoDataOutput()
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String:
                                   kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(self, queue: queue)
        guard session.canAddOutput(output) else { fail("Cannot attach USB video output") }
        session.addOutput(output)
        session.commitConfiguration()
        observers.append(NotificationCenter.default.addObserver(
            forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: nil
        ) { _ in fail("USB video capture interrupted") })
        observers.append(NotificationCenter.default.addObserver(
            forName: AVCaptureDevice.wasDisconnectedNotification, object: device, queue: nil
        ) { _ in fail("Bound USB iPhone disconnected") })
    }

    func start() {
        session.startRunning()
        FileHandle.standardError.write(Data(("USB capture running=\(session.isRunning) videoAuthorization=\(AVCaptureDevice.authorizationStatus(for: .video).rawValue)\n").utf8))
    }
    func stop() {
        session.stopRunning()
        queue.sync {
            if let encoder {
                VTCompressionSessionCompleteFrames(encoder, untilPresentationTimeStamp: .invalid)
                VTCompressionSessionInvalidate(encoder)
                self.encoder = nil
            }
        }
        packet(4)
    }

    private func configureEncoder(width: Int32, height: Int32) {
        if let encoder {
            VTCompressionSessionCompleteFrames(encoder, untilPresentationTimeStamp: .invalid)
            VTCompressionSessionInvalidate(encoder)
        }
        self.encoder = nil
        self.width = width
        self.height = height
        let status = VTCompressionSessionCreate(
            allocator: kCFAllocatorDefault, width: width, height: height,
            codecType: kCMVideoCodecType_H264,
            encoderSpecification: [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true] as CFDictionary,
            imageBufferAttributes: nil, compressedDataAllocator: nil,
            outputCallback: encodeCallback,
            refcon: Unmanaged.passUnretained(self).toOpaque(),
            compressionSessionOut: &encoder
        )
        guard status == noErr, let encoder else { fail("Hardware H264 encoder unavailable: \(status)") }
        let properties: [CFString: Any] = [
            kVTCompressionPropertyKey_RealTime: true,
            kVTCompressionPropertyKey_AllowFrameReordering: false,
            kVTCompressionPropertyKey_ProfileLevel: kVTProfileLevel_H264_Baseline_AutoLevel,
            kVTCompressionPropertyKey_MaxKeyFrameInterval: fps,
            kVTCompressionPropertyKey_ExpectedFrameRate: fps,
            kVTCompressionPropertyKey_AverageBitRate: 5_000_000
        ]
        let configured = VTSessionSetProperties(encoder, propertyDictionary: properties as CFDictionary)
        guard configured == noErr else { fail("Cannot configure realtime H264: \(configured)") }
        guard VTCompressionSessionPrepareToEncodeFrames(encoder) == noErr else {
            fail("Cannot prepare iPhone H264 encoder")
        }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer,
                       from connection: AVCaptureConnection) {
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastFrameTime >= 1.0 / Double(fps),
              let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        // At most one encoded frame can await the pipe reader. Never accumulate
        // video while the browser/transport is slow; native input stays separate.
        guard encodeSlot.wait(timeout: .now()) == .success else { return }
        lastFrameTime = now
        let width = Int32(CVPixelBufferGetWidth(pixelBuffer))
        let height = Int32(CVPixelBufferGetHeight(pixelBuffer))
        if encoder == nil || width != self.width || height != self.height {
            configureEncoder(width: width, height: height)
        }
        guard let encoder else { encodeSlot.signal(); return }
        let result = VTCompressionSessionEncodeFrame(
            encoder, imageBuffer: pixelBuffer,
            presentationTimeStamp: CMSampleBufferGetPresentationTimeStamp(sampleBuffer),
            duration: CMTime(value: 1, timescale: Int32(fps)), frameProperties: nil,
            sourceFrameRefcon: nil, infoFlagsOut: nil
        )
        if result != noErr { encodeSlot.signal(); fail("H264 frame dispatch failed: \(result)") }
    }

    func droppedFrame() { encodeSlot.signal() }

    func encoded(_ sample: CMSampleBuffer) {
        defer { encodeSlot.signal() }
        guard let format = CMSampleBufferGetFormatDescription(sample),
              let block = CMSampleBufferGetDataBuffer(sample) else { return }
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
            as? [[CFString: Any]]
        let isKey = !(attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool ?? false)
        var sps: UnsafePointer<UInt8>?
        var spsSize = 0
        var parameterCount = 0
        var nalLength: Int32 = 0
        guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
            format, parameterSetIndex: 0, parameterSetPointerOut: &sps,
            parameterSetSizeOut: &spsSize, parameterSetCountOut: &parameterCount,
            nalUnitHeaderLengthOut: &nalLength) == noErr,
            let sps, spsSize >= 4, nalLength == 4 else { fail("Invalid H264 format") }
        let ptsSeconds = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample))
        guard ptsSeconds.isFinite && ptsSeconds >= 0 else { fail("Invalid video timestamp") }
        let pts = UInt64(ptsSeconds * 1_000_000)
        var accessUnit = Data()
        let prefix = Data([0, 0, 0, 1])
        if isKey {
            let dimensions = CMVideoFormatDescriptionGetDimensions(format)
            let codec = String(format: "avc1.%02X%02X%02X", sps[1], sps[2], sps[3])
            let config: [String: Any] = ["codec": codec,
                "codedWidth": dimensions.width, "codedHeight": dimensions.height]
            guard let data = try? JSONSerialization.data(withJSONObject: config) else { return }
            packet(1, data, pts: pts)
            for index in 0..<parameterCount {
                var pointer: UnsafePointer<UInt8>?
                var size = 0
                guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                    format, parameterSetIndex: index, parameterSetPointerOut: &pointer,
                    parameterSetSizeOut: &size, parameterSetCountOut: nil,
                    nalUnitHeaderLengthOut: nil) == noErr, let pointer else { fail("Missing H264 parameter set") }
                accessUnit.append(prefix)
                accessUnit.append(pointer, count: size)
            }
        }
        let length = CMBlockBufferGetDataLength(block)
        guard length <= 16 * 1024 * 1024 else { fail("H264 frame exceeds packet limit") }
        var data = Data(count: length)
        let copied = data.withUnsafeMutableBytes {
            CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: $0.baseAddress!)
        }
        guard copied == noErr else { fail("Cannot read H264 frame") }
        var offset = 0
        while offset + 4 <= data.count {
            let count = data[offset..<offset + 4].reduce(0) { ($0 << 8) | Int($1) }
            offset += 4
            guard count > 0 && count <= data.count - offset else { fail("Invalid H264 access unit") }
            accessUnit.append(prefix)
            accessUnit.append(data[offset..<offset + count])
            offset += count
        }
        guard offset == data.count, accessUnit.count <= 16 * 1024 * 1024 else {
            fail("Invalid H264 packet size")
        }
        packet(isKey ? 2 : 3, accessUnit, pts: pts)
    }
}

let arguments = CommandLine.arguments
func argument(_ name: String) -> String? {
    guard let index = arguments.firstIndex(of: name), index + 1 < arguments.count else { return nil }
    return arguments[index + 1]
}
// Both explicit setup and background capture enter through LaunchServices.
// The launcher owns a private socket; no HTTP caller can choose this path.
guard let socketPath = argument("--bridge-socket"),
      socketPath.range(of: "^/tmp/aglit-video-[A-Fa-f0-9-]{36}/stream$", options: .regularExpression) != nil else {
    fputs("Use the installed iphone-video-capture launcher.\n", stderr)
    exit(1)
}
let transport = socket(AF_UNIX, SOCK_STREAM, 0)
guard transport >= 0 else { exit(1) }
var socketAddress = sockaddr_un()
socketAddress.sun_family = sa_family_t(AF_UNIX)
socketAddress.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
withUnsafeMutableBytes(of: &socketAddress.sun_path) { buffer in
    buffer.copyBytes(from: socketPath.utf8CString.map { UInt8(bitPattern: $0) })
}
let connected = withUnsafePointer(to: &socketAddress) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        connect(transport, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
}
var peerUid: uid_t = 0
var peerGid: gid_t = 0
guard connected == 0, getpeereid(transport, &peerUid, &peerGid) == 0,
      peerUid == getuid(), dup2(transport, STDIN_FILENO) >= 0,
      dup2(transport, STDOUT_FILENO) >= 0 else { close(transport); exit(1) }
close(transport)
setbuf(stdout, nil)
// Monitor the launcher in every mode, including a pending permission prompt.
// Its socket stays open during setup; disconnect must never leave an orphan
// permission helper or a capture blocked inside AVFoundation startup.
DispatchQueue.global().async {
    _ = FileHandle.standardInput.readDataToEndOfFile()
    exit(0)
}
if arguments.contains("--check-capture-permission") {
    let granted = AVCaptureDevice.authorizationStatus(for: .video) == .authorized
    print(granted ? "USB display capture permission granted" : "USB display capture permission required")
    exit(granted ? 0 : 1)
}
// Explicit local setup only. Opening a remote stream must never raise a host
// privacy prompt or appear live while permission prevents all frames.
if arguments.contains("--authorize-capture") {
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized:
        print("USB display capture permission granted")
        exit(0)
    case .notDetermined:
        AVCaptureDevice.requestAccess(for: .video) { granted in
            print(granted ? "USB display capture permission granted" : "USB display capture permission denied")
            exit(granted ? 0 : 1)
        }
        RunLoop.main.run()
    default:
        print("Enable camera access for Aglit iPhone Video in host System Settings.")
        exit(1)
    }
}
guard let udid = argument("--udid"), !udid.isEmpty,
      normalizedID(udid).allSatisfy({ $0.isHexDigit }) else { fail("Explicit iPhone UDID required") }
let fps = min(30, max(1, Int(argument("--fps") ?? "30") ?? 30))
signal(SIGPIPE, SIG_IGN)
let capture: IphoneVideoCapture
do { capture = try IphoneVideoCapture(udid: udid,
    captureDeviceID: argument("--capture-device-id"), fps: fps) }
catch { fail(error.localizedDescription) }
capture.start()
RunLoop.main.run()
