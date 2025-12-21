import AVFoundation
import CoreMedia
import Foundation
import ScreenCaptureKit

// MARK: - Command/Response Types

struct StartCommand: Decodable {
    let type: String
    let requestId: String
    let outputPath: String
    let durationSeconds: Int?
    let appBundleId: String? // Optional: specific app to capture audio from
}

struct StopCommand: Decodable {
    let type: String
    let requestId: String
}

struct StatusCommand: Decodable {
    let type: String
    let requestId: String
}

struct RawCommand: Decodable {
    let type: String
    let requestId: String?
}

struct SuccessResponse: Encodable {
    let type: String = "success"
    let requestId: String
    let message: String
    let data: ResponseData?

    struct ResponseData: Encodable {
        let outputPath: String?
        let durationSeconds: Double?
        let isRecording: Bool?
    }
}

struct ErrorResponse: Encodable {
    let type: String = "error"
    let requestId: String
    let error: String
}

// MARK: - Audio Capture

@available(macOS 13.0, *)
final class AudioCaptureSession: NSObject, SCStreamOutput {
    private var stream: SCStream?
    private var audioFile: AVAudioFile?
    private var outputPath: String?
    private var startTime: Date?
    private var isRecording = false
    private let processingQueue = DispatchQueue(label: "ai.aglit.audio-capture.processing")
    private var audioConverter: AVAudioConverter?
    private var sampleCount: Int = 0

    var recordingStatus: (isRecording: Bool, duration: Double?) {
        guard isRecording, let start = startTime else {
            return (false, nil)
        }
        return (true, Date().timeIntervalSince(start))
    }

    func startRecording(to path: String, appBundleId: String?) async throws {
        guard !isRecording else {
            throw AudioCaptureError.alreadyRecording
        }

        outputPath = path

        // Get shareable content
        let content = try await SCShareableContent.current

        // Find the target app or use system audio
        let filter: SCContentFilter
        if let bundleId = appBundleId {
            // Find the specific app
            guard let app = content.applications.first(where: { $0.bundleIdentifier == bundleId }) else {
                throw AudioCaptureError.appNotFound(bundleId)
            }
            // Find windows belonging to this app
            let appWindows = content.windows.filter { $0.owningApplication?.bundleIdentifier == bundleId }
            if let window = appWindows.first {
                // Create filter for this specific window
                filter = SCContentFilter(desktopIndependentWindow: window)
            } else {
                // If no windows, use display capture with only this app
                guard let display = content.displays.first else {
                    throw AudioCaptureError.noDisplayFound
                }
                // Capture only this app's audio
                filter = SCContentFilter(display: display, including: [app], exceptingWindows: [])
            }
        } else {
            // Capture from display (system audio)
            guard let display = content.displays.first else {
                throw AudioCaptureError.noDisplayFound
            }
            filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
        }

        // Configure stream for audio only
        let config = SCStreamConfiguration()
        config.capturesAudio = true
        config.sampleRate = 44100
        config.channelCount = 2
        // Minimize video capture since we only need audio
        config.width = 2
        config.height = 2
        config.minimumFrameInterval = CMTime(value: 1, timescale: 1) // 1 FPS minimum

        // Create and start stream
        let stream = SCStream(filter: filter, configuration: config, delegate: nil)
        try stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: processingQueue)

        // Also add screen output to satisfy SCStream requirements (some versions need both)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: processingQueue)

        try await stream.startCapture()

        self.stream = stream
        self.startTime = Date()
        self.isRecording = true
        self.sampleCount = 0

        log("Started audio capture to: \(path)")
    }

    func stopRecording() async throws -> (path: String, duration: Double) {
        guard isRecording, let stream = stream else {
            throw AudioCaptureError.notRecording
        }

        isRecording = false

        do {
            try await stream.stopCapture()
        } catch {
            log("Warning: Error stopping stream: \(error)")
        }

        self.stream = nil

        // Close audio file
        audioFile = nil

        let duration = startTime.map { Date().timeIntervalSince($0) } ?? 0
        let path = outputPath ?? ""

        log("Stopped audio capture. Duration: \(duration)s, Samples: \(sampleCount)")

        return (path, duration)
    }

    // MARK: - SCStreamOutput

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, isRecording else { return }

        processingQueue.async { [weak self] in
            self?.processAudioBuffer(sampleBuffer)
        }
    }

    private func processAudioBuffer(_ sampleBuffer: CMSampleBuffer) {
        guard let formatDescription = CMSampleBufferGetFormatDescription(sampleBuffer),
              let streamBasicDescription = CMAudioFormatDescriptionGetStreamBasicDescription(formatDescription) else {
            return
        }

        let asbd = streamBasicDescription.pointee

        // Create audio file if not exists
        if audioFile == nil, let path = outputPath {
            do {
                let url = URL(fileURLWithPath: path)

                // Create output format (44.1kHz, 16-bit PCM)
                guard let outputFormat = AVAudioFormat(
                    commonFormat: .pcmFormatInt16,
                    sampleRate: 44100,
                    channels: 2,
                    interleaved: true
                ) else {
                    log("Failed to create output format")
                    return
                }

                audioFile = try AVAudioFile(
                    forWriting: url,
                    settings: outputFormat.settings,
                    commonFormat: .pcmFormatInt16,
                    interleaved: true
                )

                log("Created audio file at: \(path)")
                log("Input format: \(asbd.mSampleRate)Hz, \(asbd.mChannelsPerFrame) channels")
            } catch {
                log("Error creating audio file: \(error)")
                return
            }
        }

        // Convert CMSampleBuffer to AVAudioPCMBuffer
        guard let blockBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return }

        let numSamples = CMSampleBufferGetNumSamples(sampleBuffer)
        guard numSamples > 0 else { return }

        // Get input format from the sample buffer
        guard let inputFormat = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: asbd.mSampleRate,
            channels: AVAudioChannelCount(asbd.mChannelsPerFrame),
            interleaved: false
        ) else { return }

        // Create PCM buffer
        guard let pcmBuffer = AVAudioPCMBuffer(
            pcmFormat: inputFormat,
            frameCapacity: AVAudioFrameCount(numSamples)
        ) else { return }

        pcmBuffer.frameLength = AVAudioFrameCount(numSamples)

        // Copy data from CMBlockBuffer to AVAudioPCMBuffer
        var dataPointer: UnsafeMutablePointer<Int8>?
        var length = 0
        CMBlockBufferGetDataPointer(blockBuffer, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &length, dataPointerOut: &dataPointer)

        guard let data = dataPointer else { return }

        // For float32 non-interleaved stereo, we need to deinterleave
        let floatData = UnsafeRawPointer(data).bindMemory(to: Float.self, capacity: numSamples * Int(asbd.mChannelsPerFrame))

        if let floatChannelData = pcmBuffer.floatChannelData {
            for channel in 0..<Int(asbd.mChannelsPerFrame) {
                for sample in 0..<numSamples {
                    floatChannelData[channel][sample] = floatData[sample * Int(asbd.mChannelsPerFrame) + channel]
                }
            }
        }

        // Write to file
        do {
            // Convert to output format if needed
            if let file = audioFile {
                // Create converter if needed
                if audioConverter == nil {
                    audioConverter = AVAudioConverter(from: inputFormat, to: file.processingFormat)
                }

                guard let converter = audioConverter else { return }

                let outputCapacity = AVAudioFrameCount(Double(numSamples) * file.processingFormat.sampleRate / inputFormat.sampleRate) + 1
                guard let outputBuffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: outputCapacity) else { return }

                var error: NSError?
                let status = converter.convert(to: outputBuffer, error: &error) { inNumPackets, outStatus in
                    outStatus.pointee = .haveData
                    return pcmBuffer
                }

                if status == .haveData || status == .inputRanDry {
                    try file.write(from: outputBuffer)
                    sampleCount += Int(outputBuffer.frameLength)
                }
            }
        } catch {
            log("Error writing audio: \(error)")
        }
    }

    private func log(_ message: String) {
        let timestamp = ISO8601DateFormatter().string(from: Date())
        FileHandle.standardError.write("[\(timestamp)] \(message)\n".data(using: .utf8)!)
    }
}

enum AudioCaptureError: Error, LocalizedError {
    case alreadyRecording
    case notRecording
    case appNotFound(String)
    case noDisplayFound
    case streamError(String)

    var errorDescription: String? {
        switch self {
        case .alreadyRecording:
            return "Already recording"
        case .notRecording:
            return "Not currently recording"
        case .appNotFound(let bundleId):
            return "Application not found: \(bundleId)"
        case .noDisplayFound:
            return "No display found for capture"
        case .streamError(let msg):
            return "Stream error: \(msg)"
        }
    }
}

// MARK: - Main Helper

@available(macOS 13.0, *)
final class AudioCaptureHelper {
    private let decoder = JSONDecoder()
    private let encoder = JSONEncoder()
    private var captureSession: AudioCaptureSession?

    func run() async {
        encoder.outputFormatting = [.withoutEscapingSlashes]

        while let line = readLine() {
            await handle(line: line)
        }
    }

    private func handle(line: String) async {
        guard let data = line.data(using: .utf8) else {
            writeError(message: "Invalid UTF-8 input", requestId: "unknown")
            return
        }

        do {
            let raw = try decoder.decode(RawCommand.self, from: data)
            guard let requestId = raw.requestId else {
                throw AudioCaptureError.streamError("Missing requestId")
            }

            switch raw.type {
            case "start":
                let command = try decoder.decode(StartCommand.self, from: data)
                try await handleStart(command: command)

            case "stop":
                let command = try decoder.decode(StopCommand.self, from: data)
                try await handleStop(command: command)

            case "status":
                let command = try decoder.decode(StatusCommand.self, from: data)
                handleStatus(command: command)

            default:
                throw AudioCaptureError.streamError("Unknown command type: \(raw.type)")
            }
        } catch {
            let requestId: String
            if let command = try? decoder.decode(RawCommand.self, from: data) {
                requestId = command.requestId ?? "unknown"
            } else {
                requestId = "unknown"
            }
            writeError(message: error.localizedDescription, requestId: requestId)
        }
    }

    private func handleStart(command: StartCommand) async throws {
        if captureSession == nil {
            captureSession = AudioCaptureSession()
        }

        try await captureSession?.startRecording(
            to: command.outputPath,
            appBundleId: command.appBundleId
        )

        writeSuccess(
            requestId: command.requestId,
            message: "Recording started",
            data: SuccessResponse.ResponseData(
                outputPath: command.outputPath,
                durationSeconds: nil,
                isRecording: true
            )
        )

        // If duration specified, schedule auto-stop
        if let duration = command.durationSeconds, duration > 0 {
            Task {
                try? await Task.sleep(nanoseconds: UInt64(duration) * 1_000_000_000)
                if let session = captureSession, session.recordingStatus.isRecording {
                    let result = try? await session.stopRecording()
                    writeSuccess(
                        requestId: "\(command.requestId)-auto-stop",
                        message: "Recording auto-stopped",
                        data: SuccessResponse.ResponseData(
                            outputPath: result?.path,
                            durationSeconds: result?.duration,
                            isRecording: false
                        )
                    )
                }
            }
        }
    }

    private func handleStop(command: StopCommand) async throws {
        guard let session = captureSession else {
            throw AudioCaptureError.notRecording
        }

        let result = try await session.stopRecording()

        writeSuccess(
            requestId: command.requestId,
            message: "Recording stopped",
            data: SuccessResponse.ResponseData(
                outputPath: result.path,
                durationSeconds: result.duration,
                isRecording: false
            )
        )
    }

    private func handleStatus(command: StatusCommand) {
        let status = captureSession?.recordingStatus ?? (isRecording: false, duration: nil)

        writeSuccess(
            requestId: command.requestId,
            message: status.isRecording ? "Recording in progress" : "Not recording",
            data: SuccessResponse.ResponseData(
                outputPath: nil,
                durationSeconds: status.duration,
                isRecording: status.isRecording
            )
        )
    }

    private func writeSuccess(requestId: String, message: String, data: SuccessResponse.ResponseData?) {
        let response = SuccessResponse(requestId: requestId, message: message, data: data)
        if let jsonData = try? encoder.encode(response),
           let json = String(data: jsonData, encoding: .utf8) {
            FileHandle.standardOutput.write((json + "\n").data(using: .utf8)!)
        }
    }

    private func writeError(message: String, requestId: String) {
        let response = ErrorResponse(requestId: requestId, error: message)
        if let jsonData = try? encoder.encode(response),
           let json = String(data: jsonData, encoding: .utf8) {
            FileHandle.standardOutput.write((json + "\n").data(using: .utf8)!)
        }
    }
}

// MARK: - Entry Point

@main
struct AudioCaptureHelperMain {
    static func main() async {
        if #available(macOS 13.0, *) {
            let helper = AudioCaptureHelper()
            await helper.run()
        } else {
            let error = ErrorResponse(requestId: "init", error: "Requires macOS 13.0 or newer")
            if let data = try? JSONEncoder().encode(error),
               let json = String(data: data, encoding: .utf8) {
                FileHandle.standardOutput.write((json + "\n").data(using: .utf8)!)
            }
            exit(1)
        }
    }
}
