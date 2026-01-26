import AVFoundation
import AppKit
import Foundation

struct CameraCommand: Decodable {
    let type: String
    let requestId: String?
    let streamId: String?
    let deviceId: String?
    let fps: Int?
    let width: Int?
    let height: Int?
    let outputDir: String?
}

struct SuccessResponse<T: Encodable>: Encodable {
    let type: String = "success"
    let requestId: String?
    let data: T?
    let message: String?
}

struct ErrorResponse: Encodable {
    let type: String = "error"
    let requestId: String?
    let error: String
}

struct FrameEvent: Encodable {
    let type: String = "frame"
    let streamId: String
    let path: String
    let width: Int
    let height: Int
    let timestamp: Double
}

struct ListResponse: Encodable {
    struct CameraDevice: Encodable {
        let id: String
        let name: String
        let position: String
        let isConnected: Bool
        let isSuspended: Bool
    }

    let devices: [CameraDevice]
}

struct StartResponse: Encodable {
    let streamId: String
    let deviceId: String
    let fps: Int
    let width: Int?
    let height: Int?
    let outputDir: String
}

struct StopResponse: Encodable {
    let streamId: String
    let stopped: Bool
}

enum HelperError: Error, CustomStringConvertible {
    case invalidCommand(String)
    case deviceNotFound(String)
    case invalidOutputDir
    case captureFailed(String)

    var description: String {
        switch self {
        case .invalidCommand(let detail):
            return "Invalid command: \(detail)"
        case .deviceNotFound(let deviceId):
            return "Camera device not found: \(deviceId)"
        case .invalidOutputDir:
            return "outputDir is required"
        case .captureFailed(let detail):
            return "Capture failed: \(detail)"
        }
    }
}

@available(macOS 13.0, *)
final class CameraSession: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    let streamId: String
    let deviceId: String
    let fps: Int
    let outputDir: String
    private let queue: DispatchQueue
    private let session: AVCaptureSession
    private let ciContext = CIContext(options: nil)
    private var frameIndex: Int = 0
    private var lastFrameTime: CFTimeInterval = 0
    private let onFrame: (FrameEvent) -> Void

    init(
        streamId: String,
        device: AVCaptureDevice,
        fps: Int,
        width: Int?,
        height: Int?,
        outputDir: String,
        onFrame: @escaping (FrameEvent) -> Void
    ) throws {
        self.streamId = streamId
        self.deviceId = device.uniqueID
        self.fps = max(1, min(30, fps))
        self.outputDir = outputDir
        self.queue = DispatchQueue(label: "ai.aglit.camera-capture.\(streamId)")
        self.session = AVCaptureSession()
        self.onFrame = onFrame

        super.init()

        let input = try AVCaptureDeviceInput(device: device)
        if self.session.canAddInput(input) {
            self.session.addInput(input)
        } else {
            throw HelperError.captureFailed("Unable to add camera input")
        }

        let output = AVCaptureVideoDataOutput()
        output.videoSettings = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
        ]
        output.setSampleBufferDelegate(self, queue: queue)
        output.alwaysDiscardsLateVideoFrames = true

        if self.session.canAddOutput(output) {
            self.session.addOutput(output)
        } else {
            throw HelperError.captureFailed("Unable to add camera output")
        }

        if let connection = output.connection(with: .video) {
            connection.videoOrientation = .portrait
        }

        try FileManager.default.createDirectory(
            atPath: outputDir,
            withIntermediateDirectories: true,
            attributes: nil
        )
    }

    func start() {
        session.startRunning()
    }

    func stop() {
        session.stopRunning()
    }

    func captureOutput(
        _ output: AVCaptureOutput,
        didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    ) {
        let now = CACurrentMediaTime()
        let minInterval = 1.0 / Double(fps)
        if now - lastFrameTime < minInterval {
            return
        }
        lastFrameTime = now

        guard let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            return
        }

        CVPixelBufferLockBaseAddress(imageBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(imageBuffer, .readOnly) }

        let ciImage = CIImage(cvPixelBuffer: imageBuffer)
        let rect = CGRect(origin: .zero, size: ciImage.extent.size)

        guard let cgImage = ciContext.createCGImage(ciImage, from: rect) else {
            return
        }

        let bitmap = NSBitmapImageRep(cgImage: cgImage)
        guard let jpegData = bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.8]) else {
            return
        }

        let timestampMs = Int(Date().timeIntervalSince1970 * 1000)
        frameIndex += 1
        let filename = "frame-\(timestampMs)-\(frameIndex).jpg"
        let filePath = (outputDir as NSString).appendingPathComponent(filename)

        do {
            try jpegData.write(to: URL(fileURLWithPath: filePath))
        } catch {
            return
        }

        let event = FrameEvent(
            streamId: streamId,
            path: filePath,
            width: Int(rect.width),
            height: Int(rect.height),
            timestamp: Double(timestampMs)
        )
        onFrame(event)
    }
}

@available(macOS 13.0, *)
final class CameraCaptureHelper {
    private var sessions: [String: CameraSession] = [:]
    private let encoder = JSONEncoder()

    func run() {
        encoder.outputFormatting = []
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.readLoop()
        }
        dispatchMain()
    }

    private func readLoop() {
        while let line = readLine() {
            guard !line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                continue
            }
            do {
                let data = Data(line.utf8)
                let command = try JSONDecoder().decode(CameraCommand.self, from: data)
                handle(command: command)
            } catch {
                writeError(ErrorResponse(requestId: nil, error: "Failed to parse command"))
            }
        }
    }

    private func handle(command: CameraCommand) {
        switch command.type {
        case "list":
            handleList(command)
        case "start":
            handleStart(command)
        case "stop":
            handleStop(command)
        default:
            writeError(ErrorResponse(requestId: command.requestId, error: HelperError.invalidCommand(command.type).description))
        }
    }

    private func handleList(_ command: CameraCommand) {
        let devices = AVCaptureDevice.DiscoverySession(
            deviceTypes: [.builtInWideAngleCamera, .externalUnknown],
            mediaType: .video,
            position: .unspecified
        ).devices

        let responseDevices = devices.map { device in
            ListResponse.CameraDevice(
                id: device.uniqueID,
                name: device.localizedName,
                position: mapPosition(device.position),
                isConnected: device.isConnected,
                isSuspended: device.isSuspended
            )
        }
        let response = SuccessResponse(requestId: command.requestId, data: ListResponse(devices: responseDevices), message: nil)
        write(response)
    }

    private func handleStart(_ command: CameraCommand) {
        do {
            guard let outputDir = command.outputDir, !outputDir.isEmpty else {
                throw HelperError.invalidOutputDir
            }

            try ensureCameraAccess(requestId: command.requestId)

            let device = try resolveDevice(deviceId: command.deviceId)
            let streamId = command.streamId ?? UUID().uuidString
            let fps = command.fps ?? 5

            if let existing = sessions[streamId] {
                existing.stop()
                sessions.removeValue(forKey: streamId)
            }

            let session = try CameraSession(
                streamId: streamId,
                device: device,
                fps: fps,
                width: command.width,
                height: command.height,
                outputDir: outputDir
            ) { [weak self] event in
                self?.write(event)
            }
            sessions[streamId] = session
            session.start()

            let response = SuccessResponse(
                requestId: command.requestId,
                data: StartResponse(
                    streamId: streamId,
                    deviceId: device.uniqueID,
                    fps: fps,
                    width: command.width,
                    height: command.height,
                    outputDir: outputDir
                ),
                message: nil
            )
            write(response)
        } catch {
            let message = (error as? HelperError)?.description ?? error.localizedDescription
            writeError(ErrorResponse(requestId: command.requestId, error: message))
        }
    }

    private func ensureCameraAccess(requestId: String?) throws {
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        switch status {
        case .authorized:
            return
        case .notDetermined:
            let semaphore = DispatchSemaphore(value: 0)
            var granted = false
            AVCaptureDevice.requestAccess(for: .video) { allowed in
                granted = allowed
                semaphore.signal()
            }
            semaphore.wait()
            if granted {
                return
            }
            throw HelperError.captureFailed(
                "Camera access denied. Enable camera permissions for Aglit AI in System Settings."
            )
        case .denied, .restricted:
            throw HelperError.captureFailed(
                "Camera access denied. Enable camera permissions for Aglit AI in System Settings."
            )
        @unknown default:
            throw HelperError.captureFailed("Camera access unavailable")
        }
    }

    private func handleStop(_ command: CameraCommand) {
        guard let streamId = command.streamId else {
            writeError(ErrorResponse(requestId: command.requestId, error: "streamId is required"))
            return
        }

        if let session = sessions[streamId] {
            session.stop()
            sessions.removeValue(forKey: streamId)
            let response = SuccessResponse(
                requestId: command.requestId,
                data: StopResponse(streamId: streamId, stopped: true),
                message: nil
            )
            write(response)
        } else {
            let response = SuccessResponse(
                requestId: command.requestId,
                data: StopResponse(streamId: streamId, stopped: false),
                message: "Stream not found"
            )
            write(response)
        }
    }

    private func resolveDevice(deviceId: String?) throws -> AVCaptureDevice {
        if let deviceId = deviceId, !deviceId.isEmpty {
            let devices = AVCaptureDevice.DiscoverySession(
                deviceTypes: [.builtInWideAngleCamera, .externalUnknown],
                mediaType: .video,
                position: .unspecified
            ).devices
            if let device = devices.first(where: { $0.uniqueID == deviceId }) {
                return device
            }
            throw HelperError.deviceNotFound(deviceId)
        }

        if let device = AVCaptureDevice.default(for: .video) {
            return device
        }
        throw HelperError.captureFailed("No default camera available")
    }

    private func mapPosition(_ position: AVCaptureDevice.Position) -> String {
        switch position {
        case .front:
            return "front"
        case .back:
            return "back"
        case .unspecified:
            return "unknown"
        @unknown default:
            return "unknown"
        }
    }

    private func write<T: Encodable>(_ payload: T) {
        do {
            let data = try encoder.encode(payload)
            if let line = String(data: data, encoding: .utf8) {
                print(line)
            }
        } catch {
            writeError(ErrorResponse(requestId: nil, error: "Failed to encode response"))
        }
    }

    private func writeError(_ error: ErrorResponse) {
        write(error)
    }
}

if #available(macOS 13.0, *) {
    let helper = CameraCaptureHelper()
    helper.run()
} else {
    let encoder = JSONEncoder()
    let error = ErrorResponse(requestId: nil, error: "Camera capture requires macOS 13+")
    if let data = try? encoder.encode(error), let line = String(data: data, encoding: .utf8) {
        print(line)
    }
    exit(1)
}
