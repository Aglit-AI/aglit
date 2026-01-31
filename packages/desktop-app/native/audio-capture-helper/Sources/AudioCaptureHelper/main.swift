import AVFoundation
import AudioToolbox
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
    let captureMicrophone: Bool?
    let captureSpeaker: Bool?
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
        let systemPath: String?
        let micPath: String?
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
    private var micEngine: AVAudioEngine?
    private var micFile: AVAudioFile?
    private var micOutputPath: String?
    private var micConverter: AVAudioConverter?
    private var micSampleCount: Int = 0
    private var speakerEngine: AVAudioEngine?
    private var speakerFile: AVAudioFile?
    private var speakerOutputPath: String?
    private var speakerConverter: AVAudioConverter?
    private var speakerSampleCount: Int = 0
    private var useBlackHoleForSpeaker = false
    private var captureMicrophone = false
    private var captureSpeaker = true
    private var finalOutputPath: String?

    var recordingStatus: (isRecording: Bool, duration: Double?) {
        guard isRecording, let start = startTime else {
            return (false, nil)
        }
        return (true, Date().timeIntervalSince(start))
    }

    func startRecording(to path: String, appBundleId: String?, captureMicrophone: Bool, captureSpeaker: Bool) async throws {
        guard !isRecording else {
            throw AudioCaptureError.alreadyRecording
        }

        guard captureMicrophone || captureSpeaker else {
            throw AudioCaptureError.streamError("Must capture microphone or speaker audio")
        }

        self.captureMicrophone = captureMicrophone
        self.captureSpeaker = captureSpeaker
        self.finalOutputPath = path

        if captureSpeaker && captureMicrophone {
            outputPath = derivedSiblingPath(basePath: path, suffix: "-system")
            micOutputPath = derivedSiblingPath(basePath: path, suffix: "-mic")
        } else if captureSpeaker {
            outputPath = path
            micOutputPath = nil
        } else {
            outputPath = nil
            micOutputPath = path
        }

        let blackHoleDeviceId = findAudioDeviceId(matching: "BlackHole")
        let defaultOutputName = getDefaultOutputDeviceName()
        let blackHoleActive = defaultOutputName?.lowercased().contains("blackhole") == true
        useBlackHoleForSpeaker = blackHoleDeviceId != nil && blackHoleActive

        if blackHoleDeviceId != nil && !blackHoleActive {
            log("BlackHole device found but not active output; using ScreenCaptureKit.")
        }

        if captureSpeaker && useBlackHoleForSpeaker {
            if let systemPath = outputPath, let deviceId = blackHoleDeviceId {
                speakerOutputPath = systemPath
                do {
                    try startSpeakerCapture(to: systemPath, deviceId: deviceId)
                } catch {
                    log("BlackHole capture failed, falling back to ScreenCaptureKit: \(error)")
                    useBlackHoleForSpeaker = false
                }
            } else {
                useBlackHoleForSpeaker = false
            }
        }

        if captureSpeaker && !useBlackHoleForSpeaker {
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
        }

        if captureMicrophone, let micPath = micOutputPath {
            try startMicrophoneCapture(to: micPath)
        }

        self.startTime = Date()
        self.isRecording = true
        self.sampleCount = 0
        self.micSampleCount = 0
        self.speakerSampleCount = 0

        log("Started audio capture to: \(path)")
    }

    func stopRecording() async throws -> (path: String, duration: Double, systemPath: String?, micPath: String?) {
        guard isRecording else {
            throw AudioCaptureError.notRecording
        }

        isRecording = false

        if captureSpeaker {
            if useBlackHoleForSpeaker {
                stopSpeakerCapture()
            } else if let stream = stream {
                do {
                    try await stream.stopCapture()
                } catch {
                    log("Warning: Error stopping stream: \(error)")
                }
            }
        }

        self.stream = nil
        audioFile = nil

        if captureMicrophone {
            stopMicrophoneCapture()
        }

        let duration = startTime.map { Date().timeIntervalSince($0) } ?? 0
        let resolvedOutputPath = preferredOutputPath()

        log("Stopped audio capture. Duration: \(duration)s, Samples: \(sampleCount), MicSamples: \(micSampleCount), SpeakerSamples: \(speakerSampleCount)")

        return (resolvedOutputPath ?? "", duration, outputPath, micOutputPath)
    }

    func preferredOutputPath() -> String? {
        if captureSpeaker, let systemPath = outputPath {
            return systemPath
        }
        if captureMicrophone, let micPath = micOutputPath {
            return micPath
        }
        return finalOutputPath ?? outputPath ?? micOutputPath
    }

    func currentPaths() -> (systemPath: String?, micPath: String?, outputPath: String?) {
        return (outputPath, micOutputPath, preferredOutputPath())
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

    private func startMicrophoneCapture(to path: String) throws {
        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let inputFormat = inputNode.outputFormat(forBus: 0)

        guard let outputFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 44100,
            channels: 2,
            interleaved: true
        ) else {
            throw AudioCaptureError.streamError("Failed to create microphone output format")
        }

        let url = URL(fileURLWithPath: path)
        let micFile = try AVAudioFile(
            forWriting: url,
            settings: outputFormat.settings,
            commonFormat: .pcmFormatInt16,
            interleaved: true
        )

        let converter = AVAudioConverter(from: inputFormat, to: outputFormat)
        let micQueue = DispatchQueue(label: "ai.aglit.audio-capture.mic")

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self] buffer, _ in
            micQueue.async {
                guard let self = self, let converter = converter else { return }
                let inputFrames = buffer.frameLength
                if inputFrames == 0 {
                    return
                }
                let outputCapacity = AVAudioFrameCount(
                    (Double(inputFrames) * outputFormat.sampleRate / inputFormat.sampleRate) + 1
                )
                guard let outputBuffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: outputCapacity) else {
                    return
                }

                var error: NSError?
                let status = converter.convert(to: outputBuffer, error: &error) { _, outStatus in
                    outStatus.pointee = .haveData
                    return buffer
                }

                if status == .haveData || status == .inputRanDry {
                    do {
                        try micFile.write(from: outputBuffer)
                        self.micSampleCount += Int(outputBuffer.frameLength)
                    } catch {
                        self.log("Error writing microphone audio: \(error)")
                    }
                }
            }
        }

        try engine.start()

        self.micEngine = engine
        self.micFile = micFile
        self.micConverter = converter
    }

    private func stopMicrophoneCapture() {
        micEngine?.inputNode.removeTap(onBus: 0)
        micEngine?.stop()
        micEngine = nil
        micFile = nil
        micConverter = nil
    }

    private func startSpeakerCapture(to path: String, deviceId: AudioDeviceID) throws {
        let engine = AVAudioEngine()
        let inputNode = engine.inputNode

        try setInputDevice(inputNode: inputNode, deviceId: deviceId)

        let inputFormat = inputNode.outputFormat(forBus: 0)

        guard let outputFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 44100,
            channels: 2,
            interleaved: true
        ) else {
            throw AudioCaptureError.streamError("Failed to create speaker output format")
        }

        let url = URL(fileURLWithPath: path)
        let speakerFile = try AVAudioFile(
            forWriting: url,
            settings: outputFormat.settings,
            commonFormat: .pcmFormatInt16,
            interleaved: true
        )

        let converter = AVAudioConverter(from: inputFormat, to: outputFormat)
        let speakerQueue = DispatchQueue(label: "ai.aglit.audio-capture.speaker")

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: inputFormat) { [weak self] buffer, _ in
            speakerQueue.async {
                guard let self = self, let converter = converter else { return }
                let inputFrames = buffer.frameLength
                if inputFrames == 0 {
                    return
                }
                let outputCapacity = AVAudioFrameCount(
                    (Double(inputFrames) * outputFormat.sampleRate / inputFormat.sampleRate) + 1
                )
                guard let outputBuffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: outputCapacity) else {
                    return
                }

                var error: NSError?
                let status = converter.convert(to: outputBuffer, error: &error) { _, outStatus in
                    outStatus.pointee = .haveData
                    return buffer
                }

                if status == .haveData || status == .inputRanDry {
                    do {
                        try speakerFile.write(from: outputBuffer)
                        self.speakerSampleCount += Int(outputBuffer.frameLength)
                    } catch {
                        self.log("Error writing speaker audio: \(error)")
                    }
                }
            }
        }

        try engine.start()

        self.speakerEngine = engine
        self.speakerFile = speakerFile
        self.speakerConverter = converter
    }

    private func stopSpeakerCapture() {
        speakerEngine?.inputNode.removeTap(onBus: 0)
        speakerEngine?.stop()
        speakerEngine = nil
        speakerFile = nil
        speakerConverter = nil
    }

    private func mixAudioFiles(systemPath: String, micPath: String, outputPath: String) throws {
        let systemUrl = URL(fileURLWithPath: systemPath)
        let micUrl = URL(fileURLWithPath: micPath)
        let outputUrl = URL(fileURLWithPath: outputPath)

        let systemFile = try AVAudioFile(forReading: systemUrl)
        let micFile = try AVAudioFile(forReading: micUrl)
        let inputFormat = systemFile.processingFormat

        guard let mixFormat = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: inputFormat.sampleRate,
            channels: inputFormat.channelCount,
            interleaved: false
        ) else {
            throw AudioCaptureError.streamError("Failed to create mix format")
        }

        let outputFile = try AVAudioFile(
            forWriting: outputUrl,
            settings: mixFormat.settings,
            commonFormat: .pcmFormatFloat32,
            interleaved: false
        )

        let frameCount: AVAudioFrameCount = 4096

        while true {
            guard let systemBuffer = AVAudioPCMBuffer(pcmFormat: mixFormat, frameCapacity: frameCount),
                  let micBuffer = AVAudioPCMBuffer(pcmFormat: mixFormat, frameCapacity: frameCount),
                  let outputBuffer = AVAudioPCMBuffer(pcmFormat: mixFormat, frameCapacity: frameCount) else {
                break
            }

            try systemFile.read(into: systemBuffer, frameCount: frameCount)
            try micFile.read(into: micBuffer, frameCount: frameCount)

            let frames = max(systemBuffer.frameLength, micBuffer.frameLength)
            if frames == 0 {
                break
            }

            outputBuffer.frameLength = frames

            guard let systemData = systemBuffer.floatChannelData,
                  let micData = micBuffer.floatChannelData,
                  let outputData = outputBuffer.floatChannelData else {
                break
            }

            let channels = Int(mixFormat.channelCount)
            for channel in 0..<channels {
                for frame in 0..<Int(frames) {
                    let systemSample = frame < Int(systemBuffer.frameLength) ? systemData[channel][frame] : 0
                    let micSample = frame < Int(micBuffer.frameLength) ? micData[channel][frame] : 0
                    let mixed = max(-1.0, min(1.0, systemSample + micSample))
                    outputData[channel][frame] = mixed
                }
            }

            try outputFile.write(from: outputBuffer)
        }
    }

    private func cleanupTempFile(_ path: String) {
        do {
            try FileManager.default.removeItem(atPath: path)
        } catch {
            // Ignore cleanup errors
        }
    }

    private func derivedSiblingPath(basePath: String, suffix: String) -> String {
        let url = URL(fileURLWithPath: basePath)
        let ext = url.pathExtension.isEmpty ? "wav" : url.pathExtension
        let base = url.deletingPathExtension().path
        return base + suffix + "." + ext
    }

    private func log(_ message: String) {
        let timestamp = ISO8601DateFormatter().string(from: Date())
        FileHandle.standardError.write("[\(timestamp)] \(message)\n".data(using: .utf8)!)
    }

    private func findAudioDeviceId(matching nameSubstring: String) -> AudioDeviceID? {
        let devices = listInputDevices()
        for (deviceId, name) in devices {
            if name.lowercased().contains(nameSubstring.lowercased()) {
                return deviceId
            }
        }
        return nil
    }

    private func getDefaultOutputDeviceName() -> String? {
        var deviceId = AudioDeviceID(0)
        var propertyAddress = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMaster
        )
        var dataSize = UInt32(MemoryLayout<AudioDeviceID>.size)
        let status = AudioObjectGetPropertyData(
            AudioObjectID(kAudioObjectSystemObject),
            &propertyAddress,
            0,
            nil,
            &dataSize,
            &deviceId
        )
        if status != noErr {
            return nil
        }
        return getDeviceName(deviceId)
    }

    private func listInputDevices() -> [(AudioDeviceID, String)] {
        var propertyAddress = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDevices,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMaster
        )

        var dataSize: UInt32 = 0
        let status = AudioObjectGetPropertyDataSize(
            AudioObjectID(kAudioObjectSystemObject),
            &propertyAddress,
            0,
            nil,
            &dataSize
        )
        if status != noErr {
            return []
        }

        let deviceCount = Int(dataSize) / MemoryLayout<AudioDeviceID>.size
        var deviceIds = [AudioDeviceID](repeating: 0, count: deviceCount)
        var mutableSize = dataSize
        let dataStatus = AudioObjectGetPropertyData(
            AudioObjectID(kAudioObjectSystemObject),
            &propertyAddress,
            0,
            nil,
            &mutableSize,
            &deviceIds
        )
        if dataStatus != noErr {
            return []
        }

        var results: [(AudioDeviceID, String)] = []
        for deviceId in deviceIds where deviceHasInput(deviceId) {
            if let name = getDeviceName(deviceId) {
                results.append((deviceId, name))
            }
        }
        return results
    }

    private func deviceHasInput(_ deviceId: AudioDeviceID) -> Bool {
        var propertyAddress = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyStreamConfiguration,
            mScope: kAudioDevicePropertyScopeInput,
            mElement: kAudioObjectPropertyElementMaster
        )
        var dataSize: UInt32 = 0
        let status = AudioObjectGetPropertyDataSize(deviceId, &propertyAddress, 0, nil, &dataSize)
        if status != noErr {
            return false
        }
        let rawPointer = UnsafeMutableRawPointer.allocate(
            byteCount: Int(dataSize),
            alignment: MemoryLayout<AudioBufferList>.alignment
        )
        defer { rawPointer.deallocate() }
        let bufferList = rawPointer.bindMemory(to: AudioBufferList.self, capacity: 1)
        var mutableSize = dataSize
        let dataStatus = AudioObjectGetPropertyData(
            deviceId,
            &propertyAddress,
            0,
            nil,
            &mutableSize,
            bufferList
        )
        if dataStatus != noErr {
            return false
        }
        return bufferList.pointee.mNumberBuffers > 0
    }

    private func getDeviceName(_ deviceId: AudioDeviceID) -> String? {
        var name: CFString = "" as CFString
        var propertyAddress = AudioObjectPropertyAddress(
            mSelector: kAudioObjectPropertyName,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMaster
        )
        var dataSize = UInt32(MemoryLayout<CFString>.size)
        let status = AudioObjectGetPropertyData(deviceId, &propertyAddress, 0, nil, &dataSize, &name)
        if status != noErr {
            return nil
        }
        return name as String
    }

    private func setInputDevice(inputNode: AVAudioInputNode, deviceId: AudioDeviceID) throws {
        guard let audioUnit = inputNode.audioUnit else {
            throw AudioCaptureError.streamError("Input audio unit unavailable")
        }
        var deviceIdVar = deviceId
        let size = UInt32(MemoryLayout.size(ofValue: deviceIdVar))
        let status = AudioUnitSetProperty(
            audioUnit,
            kAudioOutputUnitProperty_CurrentDevice,
            kAudioUnitScope_Global,
            0,
            &deviceIdVar,
            size
        )
        if status != noErr {
            throw AudioCaptureError.streamError("Failed to set input device (\(status))")
        }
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

        let captureSpeaker = command.captureSpeaker ?? true
        let captureMicrophone = command.captureMicrophone ?? false

        try await captureSession?.startRecording(
            to: command.outputPath,
            appBundleId: command.appBundleId,
            captureMicrophone: captureMicrophone,
            captureSpeaker: captureSpeaker
        )

        let paths = captureSession?.currentPaths()
        writeSuccess(
            requestId: command.requestId,
            message: "Recording started",
            data: SuccessResponse.ResponseData(
                outputPath: paths?.outputPath,
                systemPath: paths?.systemPath,
                micPath: paths?.micPath,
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
                            systemPath: result?.systemPath,
                            micPath: result?.micPath,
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
                systemPath: result.systemPath,
                micPath: result.micPath,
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
                outputPath: captureSession?.preferredOutputPath(),
                systemPath: captureSession?.currentPaths().systemPath,
                micPath: captureSession?.currentPaths().micPath,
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
