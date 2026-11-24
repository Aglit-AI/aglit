import CoreGraphics
import CoreMedia
import Darwin
import os
import Foundation
import ScreenCaptureKit
import VideoToolbox

/// A single authorized display or window stream. Uses the existing native H.264
/// framing consumed by the registered-device WebRTC publisher.
@available(macOS 14.0, *)
final class ScreenControlVideo: NSObject, SCStreamOutput, SCStreamDelegate {
    struct Target: Decodable {
        let displayId: UInt32?
        let windowNumber: UInt32?
        let excludeCursor: Bool?
    }

    private let output: FileHandle
    private let captureQueue = DispatchQueue(label: "ai.aglit.screen-control.video", qos: .userInteractive)
    private let encodeSlot = DispatchSemaphore(value: 1)
    private let fps: Int32 = 30
    private var stream: SCStream?
    private var encoder: VTCompressionSession?
    private var width: Int32 = 0
    private var height: Int32 = 0
    private var failed = false
    private var heartbeat: DispatchSourceTimer?
    private var announcedWidth: Int32 = 0
    private var announcedHeight: Int32 = 0
    private var videoCursorFree = false

    init(output: FileHandle) { self.output = output }

    func start(_ target: Target) async throws {
        guard CGPreflightScreenCaptureAccess() else {
            throw HelperError.captureFailed("Screen Control requires Screen Recording for video")
        }
        let content = try await Task { @MainActor in
            try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
        }.value
        let filter: SCContentFilter
        if let number = target.windowNumber, target.displayId == nil,
           let window = content.windows.first(where: { $0.windowID == number }) {
            filter = SCContentFilter(desktopIndependentWindow: window)
        } else if let id = target.displayId, target.windowNumber == nil {
            let displayId = id == 1 ? CGMainDisplayID() : id
            guard let display = content.displays.first(where: { $0.displayID == displayId }) else {
                throw HelperError.missingDisplay(displayId)
            }
            filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
        } else {
            throw HelperError.invalidCommand("An exact screen video target is required")
        }
        let config = SCStreamConfiguration()
        config.width = min(8192, max(2, Int(filter.contentRect.width * CGFloat(filter.pointPixelScale)) & ~1))
        config.height = min(8192, max(2, Int(filter.contentRect.height * CGFloat(filter.pointPixelScale)) & ~1))
        config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        config.minimumFrameInterval = CMTime(value: 1, timescale: fps)
        config.queueDepth = 3
        config.showsCursor = target.excludeCursor != true
        videoCursorFree = !config.showsCursor
        config.capturesAudio = false
        let stream = SCStream(filter: filter, configuration: config, delegate: self)
        self.stream = stream
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: captureQueue)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let completed = OSAllocatedUnfairLock(initialState: false)
            let finish: @Sendable (Error?) -> Bool = { error in
                let first = completed.withLock { finished in
                    guard !finished else { return false }
                    finished = true
                    return true
                }
                if first {
                    if let error { continuation.resume(throwing: error) }
                    else { continuation.resume() }
                }
                return first
            }
            DispatchQueue.main.async {
                stream.startCapture { error in
                    if !finish(error), error == nil { stream.stopCapture { _ in } }
                }
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + 8) {
                _ = finish(HelperError.captureFailed("Screen Control video startup timed out"))
            }
        }
        captureQueue.sync {
            let timer = DispatchSource.makeTimerSource(queue: captureQueue)
            timer.schedule(deadline: .now() + 2, repeating: 2)
            timer.setEventHandler { [weak self] in
                guard let self, !self.failed else { return }
                if CGPreflightScreenCaptureAccess() { self.packet(6, Data()) }
                else { self.fail("Screen Control Screen Recording permission was revoked") }
            }
            heartbeat = timer
            timer.resume()
        }
    }

    func stop() async {
        if let stream {
            stream.stopCapture { _ in }
            try? stream.removeStreamOutput(self, type: .screen)
            self.stream = nil
        }
        captureQueue.sync {
            failed = true
            heartbeat?.cancel()
            heartbeat = nil
            if let encoder {
                VTCompressionSessionInvalidate(encoder)
                self.encoder = nil
            }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        captureQueue.async { self.fail("Screen Control video stopped") }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard !failed, type == .screen, let pixels = CMSampleBufferGetImageBuffer(sample),
              encodeSlot.wait(timeout: .now()) == .success else { return }
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
            as? [[SCStreamFrameInfo: Any]]
        if let status = attachments?.first?[.status] as? Int, status != SCFrameStatus.complete.rawValue {
            encodeSlot.signal()
            return
        }
        let frameWidth = Int32(CVPixelBufferGetWidth(pixels))
        let frameHeight = Int32(CVPixelBufferGetHeight(pixels))
        if encoder == nil || frameWidth != width || frameHeight != height {
            if !configure(width: frameWidth, height: frameHeight) {
                encodeSlot.signal()
                fail("Screen Control could not start the H.264 encoder")
                return
            }
        }
        guard let encoder else { encodeSlot.signal(); return }
        let status = VTCompressionSessionEncodeFrame(
            encoder, imageBuffer: pixels,
            presentationTimeStamp: CMSampleBufferGetPresentationTimeStamp(sample),
            duration: CMTime(value: 1, timescale: fps), frameProperties: nil,
            infoFlagsOut: nil
        ) { [weak self] status, flags, sample in
            guard let self else { return }
            self.captureQueue.async {
                defer { self.encodeSlot.signal() }
                guard status == noErr else { self.fail("Screen Control H.264 encoding failed"); return }
                if !flags.contains(.frameDropped), let sample, !self.failed {
                    self.publish(sample)
                }
            }
        }
        if status != noErr {
            encodeSlot.signal()
            fail("Screen Control could not encode a screen frame")
        }
    }

    private func configure(width: Int32, height: Int32) -> Bool {
        if let encoder { VTCompressionSessionInvalidate(encoder) }
        encoder = nil
        let status = VTCompressionSessionCreate(
            allocator: kCFAllocatorDefault, width: width, height: height, codecType: kCMVideoCodecType_H264,
            encoderSpecification: [kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: true] as CFDictionary,
            imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil,
            compressionSessionOut: &encoder
        )
        guard status == noErr, let encoder else { return false }
        self.width = width
        self.height = height
        let properties: [CFString: Any] = [
            kVTCompressionPropertyKey_RealTime: true,
            kVTCompressionPropertyKey_AllowFrameReordering: false,
            kVTCompressionPropertyKey_ProfileLevel: kVTProfileLevel_H264_Baseline_AutoLevel,
            kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration: 2,
            kVTCompressionPropertyKey_ExpectedFrameRate: fps,
            kVTCompressionPropertyKey_AverageBitRate: min(24_000_000, max(4_000_000, Int(width) * Int(height) * 4))
        ]
        return VTSessionSetProperties(encoder, propertyDictionary: properties as CFDictionary) == noErr &&
            VTCompressionSessionPrepareToEncodeFrames(encoder) == noErr
    }

    private func publish(_ sample: CMSampleBuffer) {
        guard let format = CMSampleBufferGetFormatDescription(sample),
              let block = CMSampleBufferGetDataBuffer(sample) else { return }
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
            as? [[CFString: Any]]
        let keyFrame = !(attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool ?? false)
        let pts = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample))
        guard pts.isFinite, pts >= 0 else { return }
        let timestamp = UInt64(pts * 1_000_000)
        let startCode = Data([0, 0, 0, 1])
        var accessUnit = Data()
        if keyFrame {
            var parameterCount = 0
            var nalLength: Int32 = 0
            var sps: UnsafePointer<UInt8>?
            var spsSize = 0
            guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: 0,
                parameterSetPointerOut: &sps, parameterSetSizeOut: &spsSize,
                parameterSetCountOut: &parameterCount, nalUnitHeaderLengthOut: &nalLength) == noErr,
                let sps, spsSize >= 4, nalLength == 4 else { fail("Invalid H.264 configuration"); return }
            if width != announcedWidth || height != announcedHeight {
                let codec = String(format: "avc1.%02X%02X%02X", sps[1], sps[2], sps[3])
                let config: [String: Any] = [
                    "codec": codec, "codedWidth": width, "codedHeight": height,
                    "videoCursorFree": videoCursorFree
                ]
                guard let data = try? JSONSerialization.data(withJSONObject: config) else { return }
                packet(1, data, timestamp: timestamp)
                announcedWidth = width
                announcedHeight = height
            }
            for index in 0..<parameterCount {
                var bytes: UnsafePointer<UInt8>?
                var size = 0
                guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: index,
                    parameterSetPointerOut: &bytes, parameterSetSizeOut: &size,
                    parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr, let bytes else {
                    fail("Missing H.264 parameter set")
                    return
                }
                accessUnit.append(startCode)
                accessUnit.append(bytes, count: size)
            }
        }
        let length = CMBlockBufferGetDataLength(block)
        guard length > 0 && length <= 16 * 1024 * 1024 else { return }
        var data = Data(count: length)
        let status = data.withUnsafeMutableBytes {
            CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: $0.baseAddress!)
        }
        guard status == noErr else { return }
        var offset = 0
        while offset + 4 <= length {
            let count = data[offset..<offset + 4].reduce(0) { ($0 << 8) | Int($1) }
            offset += 4
            guard count > 0 && count <= length - offset else { fail("Invalid H.264 frame"); return }
            accessUnit.append(startCode)
            accessUnit.append(data[offset..<offset + count])
            offset += count
        }
        guard offset == length else { fail("Invalid H.264 packet"); return }
        packet(keyFrame ? 2 : 3, accessUnit, timestamp: timestamp)
    }

    private func fail(_ message: String) {
        guard !failed else { return }
        packet(5, Data(message.utf8))
        failed = true
        shutdown(output.fileDescriptor, SHUT_RDWR)
    }

    private func packet(_ kind: UInt8, _ bytes: Data, timestamp: UInt64 = 0) {
        guard !failed, bytes.count <= 16 * 1024 * 1024 else { return }
        func append<T: FixedWidthInteger>(_ value: T, to data: inout Data) {
            var bigEndian = value.bigEndian
            withUnsafeBytes(of: &bigEndian) { data.append(contentsOf: $0) }
        }
        var data = Data()
        append(UInt32(bytes.count), to: &data)
        data.append(contentsOf: [kind, 1, 0, 0])
        append(timestamp, to: &data)
        data.append(bytes)
        do { try output.write(contentsOf: data) }
        catch { failed = true }
    }
}
