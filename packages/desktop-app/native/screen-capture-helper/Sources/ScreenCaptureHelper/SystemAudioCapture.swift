import AudioToolbox
import CoreMedia
import Foundation
import ScreenCaptureKit

struct SystemAudioCommand: Decodable {
    let type: String
    let requestId: String
    let sessionKey: String
    let target: String?
    let displayId: UInt32?
    let maxFrames: Int?
    let timeoutMs: Int?
}

struct SystemAudioResponse: Encodable {
    let type = "audio"
    let requestId: String
    let sessionKey: String
    let displayId: UInt32
    let format = "pcm_f32le"
    let sampleRate = 48000
    let channels = 2
    let frames: Int
    let data: String
    let sequence: UInt64
    let timestampUs: UInt64
    let droppedFrames: UInt64
}

/// One exact-display audio stream per authenticated capture connection.
/// Reads are nonblocking (empty PCM is valid); caller pacing cannot stall video.
/// No microphone output or permission API is used.
@available(macOS 14.0, *)
final class SystemAudioCapture: NSObject, SCStreamOutput, SCStreamDelegate {
    let sessionKey: String
    let displayId: UInt32
    private(set) var stream: SCStream!
    private let requestedDisplayId: UInt32
    private let lock = NSLock()
    private var pcm = Data()
    private var firstTimestampUs: Double = 0
    private var lastTimestampUs: UInt64 = 0
    private var sequence: UInt64 = 0
    private var droppedFrames: UInt64 = 0
    private var failure: String?
    private var stopped = false
    private static let bytesPerFrame = 8
    private static let maxBufferedBytes = 48000 * bytesPerFrame

    init(sessionKey: String, requestedDisplayId: UInt32, display: SCDisplay) throws {
        self.sessionKey = sessionKey
        self.requestedDisplayId = requestedDisplayId
        self.displayId = display.displayID
        super.init()
        let configuration = SCStreamConfiguration()
        configuration.width = 2
        configuration.height = 2
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        configuration.capturesAudio = true
        configuration.sampleRate = 48000
        configuration.channelCount = 2
        configuration.excludesCurrentProcessAudio = true
        let filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
        stream = SCStream(filter: filter, configuration: configuration, delegate: self)
        try stream.addStreamOutput(self, type: .audio,
            sampleHandlerQueue: DispatchQueue(label: "ai.aglit.screen-control.system-audio"))
    }

    func stop() async {
        lock.lock()
        stopped = true
        pcm.removeAll(keepingCapacity: false)
        lock.unlock()
        // Cleanup always completes within one second even if SCK loses its callback.
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let completion = NSLock()
            var finished = false
            let finish = {
                completion.lock()
                let first = !finished
                finished = true
                completion.unlock()
                if first { continuation.resume() }
            }
            stream.stopCapture { _ in finish() }
            DispatchQueue.global().asyncAfter(deadline: .now() + 1) { finish() }
        }
    }

    func read(requestId: String, maxFrames: Int) throws -> SystemAudioResponse {
        lock.lock()
        defer { lock.unlock() }
        if let failure { throw HelperError.captureFailed(failure) }
        guard !stopped, (1...4800).contains(maxFrames) else {
            throw HelperError.invalidCommand("System audio session stopped or invalid frame limit")
        }
        let count = min(pcm.count, maxFrames * Self.bytesPerFrame)
        let bytes = Data(pcm.prefix(count))
        pcm = Data(pcm.dropFirst(count))
        let now = DispatchTime.now().uptimeNanoseconds / 1000
        let timestamp = count == 0 ? now : UInt64(max(0, firstTimestampUs))
        lastTimestampUs = max(lastTimestampUs, timestamp)
        firstTimestampUs += Double(count / Self.bytesPerFrame) * 1_000_000 / 48000
        sequence += 1
        return SystemAudioResponse(requestId: requestId, sessionKey: sessionKey,
            displayId: requestedDisplayId, frames: count / Self.bytesPerFrame,
            data: bytes.base64EncodedString(), sequence: sequence,
            timestampUs: lastTimestampUs, droppedFrames: droppedFrames)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fail("System audio stream stopped")
    }

    private func fail(_ message: String) {
        lock.lock()
        let first = failure == nil && !stopped
        failure = message
        pcm.removeAll(keepingCapacity: false)
        lock.unlock()
        if first { stream.stopCapture { _ in } }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, sample.isValid else { return }
        guard let description = CMSampleBufferGetFormatDescription(sample),
              let format = CMAudioFormatDescriptionGetStreamBasicDescription(description)?.pointee,
              format.mFormatID == kAudioFormatLinearPCM, format.mSampleRate == 48000,
              format.mChannelsPerFrame == 2, format.mBitsPerChannel == 32,
              format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
              format.mFormatFlags & kAudioFormatFlagIsBigEndian == 0 else {
            fail("Unsupported system audio PCM format")
            return
        }
        let frames = CMSampleBufferGetNumSamples(sample)
        guard frames > 0, frames <= 48000 else { fail("Unbounded system audio sample"); return }
        var required = 0
        var block: CMBlockBuffer?
        _ = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(sample,
            bufferListSizeNeededOut: &required, bufferListOut: nil, bufferListSize: 0,
            blockBufferAllocator: kCFAllocatorDefault, blockBufferMemoryAllocator: kCFAllocatorDefault,
            flags: 0, blockBufferOut: &block)
        guard required > 0, required <= 4096 else { fail("Invalid system audio buffer list"); return }
        let storage = UnsafeMutableRawPointer.allocate(byteCount: required,
            alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { storage.deallocate() }
        let list = storage.assumingMemoryBound(to: AudioBufferList.self)
        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(sample,
            bufferListSizeNeededOut: nil, bufferListOut: list, bufferListSize: required,
            blockBufferAllocator: kCFAllocatorDefault, blockBufferMemoryAllocator: kCFAllocatorDefault,
            flags: 0, blockBufferOut: &block)
        guard status == noErr else { fail("System audio buffer unavailable"); return }
        let buffers = UnsafeMutableAudioBufferListPointer(list)
        let planar = format.mFormatFlags & kAudioFormatFlagIsNonInterleaved != 0
        guard buffers.count == (planar ? 2 : 1),
              buffers.allSatisfy({ $0.mData != nil &&
                $0.mNumberChannels == (planar ? 1 : 2) &&
                Int($0.mDataByteSize) >= frames * (planar ? 4 : 8) }) else {
            fail("Invalid system audio channel layout")
            return
        }
        var data = Data(count: frames * Self.bytesPerFrame)
        data.withUnsafeMutableBytes { destination in
            for frame in 0..<frames {
                for channel in 0..<2 {
                    let buffer = buffers[planar ? channel : 0]
                    let offset = (planar ? frame : frame * 2 + channel) * 4
                    let bits = buffer.mData!.loadUnaligned(fromByteOffset: offset, as: UInt32.self)
                    let value = Float(bitPattern: UInt32(littleEndian: bits))
                    destination.storeBytes(of: (value.isFinite ? value : 0).bitPattern.littleEndian,
                        toByteOffset: (frame * 2 + channel) * 4, as: UInt32.self)
                }
            }
        }
        lock.lock()
        defer { lock.unlock() }
        guard !stopped, failure == nil else { return }
        if pcm.isEmpty {
            firstTimestampUs = Double(DispatchTime.now().uptimeNanoseconds / 1000)
                - Double(frames) * 1_000_000 / 48000
        }
        pcm.append(data)
        let excess = max(0, pcm.count - Self.maxBufferedBytes)
        if excess > 0 {
            pcm = Data(pcm.dropFirst(excess))
            droppedFrames += UInt64(excess / Self.bytesPerFrame)
            firstTimestampUs += Double(excess / Self.bytesPerFrame) * 1_000_000 / 48000
        }
    }
}
