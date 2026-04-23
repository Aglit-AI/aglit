import AppKit
import CoreGraphics
import CoreImage
import CoreMedia
import Foundation
import ScreenCaptureKit

private let sckVerbose = ProcessInfo.processInfo.environment["AGLIT_SCK_HELPER_VERBOSE"] == "1"
private let sckLogPath = ProcessInfo.processInfo.environment["AGLIT_SCK_LOG_PATH"]
private let sckLogHandle: FileHandle? = {
    guard let path = sckLogPath, !path.isEmpty else { return nil }
    let url = URL(fileURLWithPath: path)
    if !FileManager.default.fileExists(atPath: url.path) {
        FileManager.default.createFile(atPath: url.path, contents: nil)
    }
    guard let handle = try? FileHandle(forWritingTo: url) else { return nil }
    try? handle.seekToEnd()
    return handle
}()

private func sckLog(_ message: String, force: Bool = false) {
    guard force || sckVerbose else { return }
    let line = "[ScreenCaptureHelper] \(message)\n"
    if let data = line.data(using: .utf8) {
        FileHandle.standardError.write(data)
        sckLogHandle?.write(data)
    }
}

private func sckLogSlow(_ label: String, start: CFAbsoluteTime, thresholdMs: Double = 500) {
    let elapsedMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
    if elapsedMs >= thresholdMs {
        sckLog("\(label) took \(String(format: "%.0f", elapsedMs))ms", force: true)
    }
}

struct CaptureCommand: Decodable {
    enum Target: String, Decodable {
        case window
        case display
    }

    let type: String
    let requestId: String
    let target: Target
    let windowNumber: UInt32?
    let displayId: UInt32?
    let width: Int?
    let height: Int?
    let timeoutMs: Int?
    let keepAlive: Bool?
    let sessionKey: String?
}

struct ReleaseCommand: Decodable {
    let type: String
    let requestId: String
    let sessionKey: String?
}

struct ListWindowsCommand: Decodable {
    let type: String
    let requestId: String
    let includeOffScreen: Bool?
    let fresh: Bool?
}

struct RawCommand: Decodable {
    let type: String
    let requestId: String?
}

struct CaptureResult: Encodable {
    let type: String = "result"
    let requestId: String
    let format: String
    let width: Int
    let height: Int
    let data: String
    let windowStatus: String? // "visible", "minimized", "off_screen"
}

struct AckResponse: Encodable {
    let type: String = "ack"
    let requestId: String
}

struct ReadyResponse: Encodable {
    let type: String = "ready"
}

struct ErrorResponse: Encodable {
    let type: String = "error"
    let requestId: String
    let error: ErrorPayload

    struct ErrorPayload: Encodable {
        let message: String
    }
}

struct WindowInfoPayload: Encodable {
    let windowNumber: UInt32
    let title: String?
    let appName: String?
    let appBundleId: String?
    let appPid: Int32?
    let isOnScreen: Bool
    let zOrderIndex: Int?
    let bounds: WindowBounds?

    struct WindowBounds: Encodable {
        let x: Int
        let y: Int
        let width: Int
        let height: Int
    }
}

struct ListWindowsResult: Encodable {
    let type: String = "windows"
    let requestId: String
    let windows: [WindowInfoPayload]
    let appIcons: [String: String] // bundleId -> base64 PNG icon
}

enum HelperError: Error {
    case invalidCommand(String)
    case missingWindow(UInt32)
    case missingDisplay(UInt32)
    case captureFailed(String)
    case timeout
}

@available(macOS 13.0, *)
final class FrameCollector: NSObject, SCStreamOutput {
    private var continuation: CheckedContinuation<CapturePayload, Error>?
    private var timeoutTask: DispatchWorkItem?
    private let queue = DispatchQueue(label: "ai.aglit.screen-capture-helper.frames")
    private let timeoutMs: Int
    // Reuse CIContext so we avoid paying GPU pipeline warmup cost on the first frame
    private let ciContext = CIContext(options: nil)

    init(timeoutMs: Int) {
        self.timeoutMs = timeoutMs
    }

    func awaitFirstFrame() async throws -> CapturePayload {
        try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation

            let workItem = DispatchWorkItem { [weak self] in
                guard let strongSelf = self else { return }
                strongSelf.continuation?.resume(throwing: HelperError.timeout)
                strongSelf.continuation = nil
            }

            DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: workItem)
            timeoutTask = workItem
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let continuation = continuation else {
            return
        }

        guard let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            return
        }

        CVPixelBufferLockBaseAddress(imageBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(imageBuffer, .readOnly) }

        let ciImage = CIImage(cvPixelBuffer: imageBuffer)
        let rect = CGRect(origin: .zero, size: ciImage.extent.size)

        guard let cgImage = ciContext.createCGImage(ciImage, from: rect) else {
            continuation.resume(throwing: HelperError.captureFailed("Failed to convert frame to CGImage"))
            self.continuation = nil
            return
        }

        let bitmap = NSBitmapImageRep(cgImage: cgImage)
        guard let pngData = bitmap.representation(using: .png, properties: [:]) else {
            continuation.resume(throwing: HelperError.captureFailed("Failed to encode PNG"))
            self.continuation = nil
            return
        }

        timeoutTask?.cancel()
        timeoutTask = nil
        self.continuation = nil

        let payload = CapturePayload(
            data: pngData,
            width: Int(rect.width),
            height: Int(rect.height),
            windowStatus: nil // Status is set at the capture level
        )
        continuation.resume(returning: payload)
    }

    /// Check if a pixel buffer is likely a black/empty frame by sampling pixels.
    private func isLikelyBlackFrame(_ pixelBuffer: CVPixelBuffer) -> Bool {
        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)

        guard let baseAddress = CVPixelBufferGetBaseAddress(pixelBuffer) else {
            return false
        }

        let samplePoints: [(Int, Int)] = [
            (width / 4, height / 4),
            (width / 2, height / 4),
            (3 * width / 4, height / 4),
            (width / 4, height / 2),
            (width / 2, height / 2),
            (3 * width / 4, height / 2),
            (width / 4, 3 * height / 4),
            (width / 2, 3 * height / 4),
            (3 * width / 4, 3 * height / 4),
        ]

        let brightnessThreshold: UInt8 = 10

        for (x, y) in samplePoints {
            guard x >= 0 && x < width && y >= 0 && y < height else { continue }

            let offset = y * bytesPerRow + x * 4
            let pixel = baseAddress.advanced(by: offset)
            let b = pixel.load(fromByteOffset: 0, as: UInt8.self)
            let g = pixel.load(fromByteOffset: 1, as: UInt8.self)
            let r = pixel.load(fromByteOffset: 2, as: UInt8.self)

            if r > brightnessThreshold || g > brightnessThreshold || b > brightnessThreshold {
                return false
            }
        }

        return true
    }
}

@available(macOS 13.0, *)
final class StreamFrameCollector: NSObject, SCStreamOutput {
    private struct PendingRequest {
        let id: UUID
        let continuation: CheckedContinuation<CapturePayload, Error>
        let timer: DispatchSourceTimer
    }

    private var pendingOrder: [UUID] = []
    private var pending: [UUID: PendingRequest] = [:]
    private var latestPayload: CapturePayload?
    private let queue = DispatchQueue(label: "ai.aglit.screen-capture-helper.stream-collector")
    private let processingQueue = DispatchQueue(label: "ai.aglit.screen-capture-helper.stream-processing")
    private let ciContext = CIContext(options: nil)

    func nextFrame(timeoutMs: Int) async throws -> CapturePayload {
        if let payload = queue.sync(execute: { () -> CapturePayload? in
            let payload = latestPayload
            // Consume the cached payload exactly once. Subsequent callers must
            // wait for a fresh sampleBuffer instead of reusing the same frame
            // forever, which otherwise freezes keepAlive WebRTC sessions on a
            // stale image even after the desktop changes.
            latestPayload = nil
            return payload
        }) {
            sckLog("Serving cached stream frame immediately")
            return payload
        }

        return try await withCheckedThrowingContinuation { continuation in
            let id = UUID()
            queue.async {
                let timer = DispatchSource.makeTimerSource(queue: self.queue)
                timer.schedule(deadline: .now() + .milliseconds(max(500, timeoutMs)))
                timer.setEventHandler { [weak self] in
                    guard let self = self else { return }
                    if let pending = self.pending.removeValue(forKey: id) {
                        self.pendingOrder.removeAll { $0 == id }
                        pending.continuation.resume(throwing: HelperError.timeout)
                    }
                }
                let wrapper = PendingRequest(id: id, continuation: continuation, timer: timer)
                self.pending[id] = wrapper
                self.pendingOrder.append(id)
                timer.resume()
            }
        }
    }

    func cancelAll(with error: Error) {
        queue.async {
            for pending in self.pending.values {
                pending.timer.cancel()
                pending.continuation.resume(throwing: error)
            }
            self.pending.removeAll()
            self.pendingOrder.removeAll()
            self.latestPayload = nil
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else {
            return
        }
        processingQueue.async {
            guard let payload = self.convert(sampleBuffer: sampleBuffer) else {
                return
            }
            self.queue.async {
                self.latestPayload = payload
                if let firstId = self.pendingOrder.first,
                   let pending = self.pending.removeValue(forKey: firstId) {
                    self.pendingOrder.removeFirst()
                    pending.timer.cancel()
                    pending.continuation.resume(returning: payload)
                }
            }
        }
    }

    private func convert(sampleBuffer: CMSampleBuffer) -> CapturePayload? {
        guard let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            return nil
        }

        CVPixelBufferLockBaseAddress(imageBuffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(imageBuffer, .readOnly) }

        let ciImage = CIImage(cvPixelBuffer: imageBuffer)
        let rect = CGRect(origin: .zero, size: ciImage.extent.size)

        guard let cgImage = ciContext.createCGImage(ciImage, from: rect) else {
            return nil
        }

        let bitmap = NSBitmapImageRep(cgImage: cgImage)
        guard let pngData = bitmap.representation(using: .png, properties: [:]) else {
            return nil
        }

        return CapturePayload(
            data: pngData,
            width: Int(rect.width),
            height: Int(rect.height),
            windowStatus: nil // Status is set at the capture level
        )
    }

    /// Check if a pixel buffer is likely a black/empty frame by sampling pixels.
    /// Returns true if the frame appears to be all black (R=G=B=0 for sampled pixels).
    private func isLikelyBlackFrame(_ pixelBuffer: CVPixelBuffer) -> Bool {
        let width = CVPixelBufferGetWidth(pixelBuffer)
        let height = CVPixelBufferGetHeight(pixelBuffer)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)

        guard let baseAddress = CVPixelBufferGetBaseAddress(pixelBuffer) else {
            return false
        }

        // Sample pixels at various positions to detect black frames
        // We check a grid of points to avoid edge cases (window borders, etc.)
        let samplePoints: [(Int, Int)] = [
            (width / 4, height / 4),
            (width / 2, height / 4),
            (3 * width / 4, height / 4),
            (width / 4, height / 2),
            (width / 2, height / 2),
            (3 * width / 4, height / 2),
            (width / 4, 3 * height / 4),
            (width / 2, 3 * height / 4),
            (3 * width / 4, 3 * height / 4),
        ]

        // Threshold for considering a pixel "not black" (allows for slight variations)
        let brightnessThreshold: UInt8 = 10

        for (x, y) in samplePoints {
            guard x >= 0 && x < width && y >= 0 && y < height else { continue }

            // ScreenCaptureKit typically outputs BGRA format
            let offset = y * bytesPerRow + x * 4
            let pixel = baseAddress.advanced(by: offset)
            let b = pixel.load(fromByteOffset: 0, as: UInt8.self)
            let g = pixel.load(fromByteOffset: 1, as: UInt8.self)
            let r = pixel.load(fromByteOffset: 2, as: UInt8.self)

            // If any sampled pixel has color above threshold, frame has content
            if r > brightnessThreshold || g > brightnessThreshold || b > brightnessThreshold {
                return false
            }
        }

        // All sampled pixels were black - likely a black frame
        return true
    }
}

@available(macOS 13.0, *)
final class StreamSession {
    let key: String
    let target: CaptureCommand.Target
    let stream: SCStream
    let collector: StreamFrameCollector
    private var windowStatus: String? // Track current window visibility status

    init(key: String, target: CaptureCommand.Target, stream: SCStream, collector: StreamFrameCollector, initialWindowStatus: String? = nil) {
        self.key = key
        self.target = target
        self.stream = stream
        self.collector = collector
        self.windowStatus = initialWindowStatus
    }

    func nextFrame(timeoutMs: Int) async throws -> CapturePayload {
        var payload = try await collector.nextFrame(timeoutMs: timeoutMs)
        // Apply the tracked window status to the payload
        payload = CapturePayload(
            data: payload.data,
            width: payload.width,
            height: payload.height,
            windowStatus: windowStatus
        )
        return payload
    }

    /// Update window status (called when window visibility changes)
    func updateWindowStatus(_ status: String?) {
        windowStatus = status
    }

    func stop() async {
        do {
            try await stream.stopCapture()
        } catch {
            // ignore errors during shutdown
        }
        do {
            try stream.removeStreamOutput(collector, type: .screen)
        } catch {
            // ignore cleanup errors
        }
        collector.cancelAll(with: HelperError.captureFailed("Stream stopped"))
    }
}

struct CapturePayload {
    let data: Data
    let width: Int
    let height: Int
    let windowStatus: String? // "visible", "minimized", "off_screen"
}

@available(macOS 13.0, *)
final class ScreenCaptureHelper {
    private let decoder = JSONDecoder()
    private let encoder = JSONEncoder()
    private var streamSessions: [String: StreamSession] = [:]
    private let streamSessionsQueue = DispatchQueue(label: "ai.aglit.screen-capture-helper.stream-sessions", attributes: .concurrent)
    private var cachedContent: SCShareableContent?
    private var contentCacheTime: Date?
    private let contentCacheTTL: TimeInterval = 120.0 // Cache valid for 2 minutes
    private let backgroundRefreshInterval: TimeInterval = 30.0 // Refresh every 30 seconds
    private var backgroundRefreshTask: Task<Void, Never>?
    private var appIconCache: [String: String] = [:] // bundleId -> base64 PNG icon
    private var didRequestScreenCaptureAccess = false

    /// ScreenCaptureKit may fail with "declined TCCs" without re-prompting when
    /// the host app has permission but this standalone helper does not.
    private func ensureScreenCaptureAccess() throws {
        if CGPreflightScreenCaptureAccess() {
            return
        }

        if !didRequestScreenCaptureAccess {
            didRequestScreenCaptureAccess = true
            sckLog("Requesting Screen Recording access for helper", force: true)
            if CGRequestScreenCaptureAccess() {
                return
            }
        }

        throw HelperError.captureFailed("Screen Recording permission denied for screen-capture-helper")
    }

    /// Get shareable content with caching to avoid repeated slow enumeration
    /// Uses excludingDesktopWindows for faster enumeration by skipping desktop wallpaper windows
    private func getShareableContent(forceRefresh: Bool = false) async throws -> SCShareableContent {
        try ensureScreenCaptureAccess()
        if !forceRefresh,
           let cached = cachedContent,
           let cacheTime = contentCacheTime,
           Date().timeIntervalSince(cacheTime) < contentCacheTTL {
            return cached
        }
        let start = CFAbsoluteTimeGetCurrent()
        // Use excludingDesktopWindows(true) for faster enumeration - skips desktop wallpaper windows
        // onScreenWindowsOnly: false to include minimized windows we may need to capture
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
        cachedContent = content
        contentCacheTime = Date()
        sckLogSlow("SCShareableContent.excludingDesktopWindows", start: start, thresholdMs: 750)
        return content
    }

    /// Invalidate the content cache to force fresh enumeration on next capture.
    /// Called when a window is not found in the cached content (newly created window).
    private func invalidateContentCache() {
        cachedContent = nil
        contentCacheTime = nil
    }

    /// Get app icon as base64 PNG for a bundle ID, using cache
    private func getAppIcon(bundleId: String) -> String? {
        // Check cache first
        if let cached = appIconCache[bundleId] {
            return cached.isEmpty ? nil : cached
        }

        // Find the app and get its icon
        guard let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else {
            appIconCache[bundleId] = "" // Cache negative result
            return nil
        }

        let icon = NSWorkspace.shared.icon(forFile: appURL.path)

        // Resize to 64x64 for reasonable size
        let targetSize = NSSize(width: 64, height: 64)
        let resizedImage = NSImage(size: targetSize)
        resizedImage.lockFocus()
        icon.draw(in: NSRect(origin: .zero, size: targetSize),
                  from: NSRect(origin: .zero, size: icon.size),
                  operation: .copy,
                  fraction: 1.0)
        resizedImage.unlockFocus()

        // Convert to PNG
        guard let tiffData = resizedImage.tiffRepresentation,
              let bitmap = NSBitmapImageRep(data: tiffData),
              let pngData = bitmap.representation(using: .png, properties: [:]) else {
            appIconCache[bundleId] = "" // Cache negative result
            return nil
        }

        let base64 = "data:image/png;base64," + pngData.base64EncodedString()
        appIconCache[bundleId] = base64
        return base64
    }

    /// Pre-warm the content cache at startup and start background refresh
    func warmup() async {
        let start = CFAbsoluteTimeGetCurrent()
        do {
            _ = try await getShareableContent()
        } catch {
            // Ignore warmup errors - will retry on first capture
        }
        sckLogSlow("Warmup", start: start, thresholdMs: 750)
        startBackgroundRefresh()
    }

    /// Start background task to keep the SCShareableContent cache warm
    /// This prevents the slow enumeration from blocking actual captures
    private func startBackgroundRefresh() {
        backgroundRefreshTask?.cancel()
        backgroundRefreshTask = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(backgroundRefreshInterval * 1_000_000_000))
                if Task.isCancelled { break }
                do {
                    try ensureScreenCaptureAccess()
                    // Use same optimized query as getShareableContent()
                    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
                    cachedContent = content
                    contentCacheTime = Date()
                } catch {
                    // Ignore refresh errors - cache remains valid until TTL
                }
            }
        }
    }

    private func streamSession(for key: String) -> StreamSession? {
        streamSessionsQueue.sync {
            streamSessions[key]
        }
    }

    private func storeStreamSession(_ session: StreamSession, for key: String) {
        streamSessionsQueue.async(flags: .barrier) {
            self.streamSessions[key] = session
        }
    }

    private func removeStreamSession(for key: String) -> StreamSession? {
        var session: StreamSession?
        streamSessionsQueue.sync(flags: .barrier) {
            session = self.streamSessions.removeValue(forKey: key)
        }
        return session
    }

    func run() async {
        encoder.outputFormatting = [.withoutEscapingSlashes]

        while let line = readLine() {
            await handle(line: line)
        }
    }

    func writeReady() {
        do {
            try write(ReadyResponse())
        } catch {
            let stderrMessage = "[ScreenCaptureHelper] Failed to emit ready signal: \(error.localizedDescription)\n"
            FileHandle.standardError.write(Data(stderrMessage.utf8))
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
                throw HelperError.invalidCommand("Missing requestId")
            }

            switch raw.type {
            case "capture":
                sckLog("Received capture request \(requestId)")
                let command = try decoder.decode(CaptureCommand.self, from: data)
                let payload = try await capture(command: command)
                let response = CaptureResult(
                    requestId: command.requestId,
                    format: "png",
                    width: payload.width,
                    height: payload.height,
                    data: payload.data.base64EncodedString(),
                    windowStatus: payload.windowStatus
                )
                try write(response)
            case "release":
                sckLog("Received release request \(requestId)")
                let releaseCommand = try decoder.decode(ReleaseCommand.self, from: data)
                try await releaseStream(command: releaseCommand)
                try writeAck(requestId: requestId)
            case "list_windows":
                sckLog("Received list_windows request \(requestId)")
                let listCommand = try decoder.decode(ListWindowsCommand.self, from: data)
                let result = try await listWindows(command: listCommand)
                let response = ListWindowsResult(requestId: requestId, windows: result.windows, appIcons: result.appIcons)
                try write(response)
            default:
                throw HelperError.invalidCommand("Unsupported command type: \(raw.type)")
            }
        } catch {
            let requestId: String
            if let command = try? decoder.decode(PartialCommand.self, from: data) {
                requestId = command.requestId ?? "unknown"
            } else {
                requestId = "unknown"
            }
            writeError(message: error.localizedDescription, requestId: requestId)
        }
    }

    private struct PartialCommand: Decodable {
        let requestId: String?
    }

    private func capture(command: CaptureCommand) async throws -> CapturePayload {
        let start = CFAbsoluteTimeGetCurrent()
        if command.keepAlive == true {
            guard let sessionKey = command.sessionKey, !sessionKey.isEmpty else {
                throw HelperError.invalidCommand("sessionKey is required when keepAlive is enabled")
            }

            // Try with cached content first, retry with fresh content on missingWindow
            do {
                let session = try await getOrCreateStreamSession(key: sessionKey, command: command)
                let timeout = command.timeoutMs ?? 5000
                let payload = try await session.nextFrame(timeoutMs: timeout)
                sckLogSlow("Stream capture \(command.target)", start: start, thresholdMs: 1000)
                return payload
            } catch HelperError.missingWindow(_) {
                // Window not in cache - remove stale session, invalidate cache, retry with fresh content
                if let staleSession = removeStreamSession(for: sessionKey) {
                    await staleSession.stop()
                }
                invalidateContentCache()
                let session = try await getOrCreateStreamSession(key: sessionKey, command: command)
                let timeout = command.timeoutMs ?? 5000
                let payload = try await session.nextFrame(timeoutMs: timeout)
                sckLogSlow("Stream capture retry \(command.target)", start: start, thresholdMs: 1000)
                return payload
            }
        }

        // Single frame capture with retry on missing window
        do {
            let payload = try await singleFrameCapture(command: command)
            sckLogSlow("Single capture \(command.target)", start: start, thresholdMs: 1000)
            return payload
        } catch HelperError.missingWindow(_) {
            // Window not in cache - invalidate and retry once with fresh content
            invalidateContentCache()
            let payload = try await singleFrameCapture(command: command)
            sckLogSlow("Single capture retry \(command.target)", start: start, thresholdMs: 1000)
            return payload
        }
    }

    /// Check the current visibility status of a window
    private func checkWindowStatus(windowNumber: UInt32) async throws -> String {
        let content = try await getShareableContent()
        guard let window = content.windows.first(where: { $0.windowID == windowNumber }) else {
            // Window no longer exists
            return "off_screen"
        }
        return window.isOnScreen ? "visible" : "minimized"
    }

    private func singleFrameCapture(command: CaptureCommand) async throws -> CapturePayload {
        let start = CFAbsoluteTimeGetCurrent()
        let content = try await getShareableContent()
        let configuration = SCStreamConfiguration()
        configuration.capturesAudio = false
        configuration.width = command.width ?? 1280
        configuration.height = command.height ?? 720
        configuration.showsCursor = true
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 60)

        let filterStart = CFAbsoluteTimeGetCurrent()
        let filterResult = try buildContentFilter(command: command, content: content)
        sckLogSlow("Build content filter", start: filterStart, thresholdMs: 200)

        let timeoutMs = max(500, command.timeoutMs ?? 5000)
        let collector = FrameCollector(timeoutMs: timeoutMs)
        let stream = SCStream(filter: filterResult.filter, configuration: configuration, delegate: nil)
        try stream.addStreamOutput(collector, type: .screen, sampleHandlerQueue: DispatchQueue.global())
        let frameTask = Task { try await collector.awaitFirstFrame() }
        let startCaptureAt = CFAbsoluteTimeGetCurrent()
        try await stream.startCapture()
        sckLogSlow("SCStream.startCapture", start: startCaptureAt, thresholdMs: 300)

        do {
            var payload = try await frameTask.value
            try await stream.stopCapture()
            // Apply window status from filter check
            payload = CapturePayload(
                data: payload.data,
                width: payload.width,
                height: payload.height,
                windowStatus: filterResult.windowStatus
            )
            sckLogSlow("SingleFrameCapture total", start: start, thresholdMs: 1000)
            return payload
        } catch {
            frameTask.cancel()
            try? await stream.stopCapture()
            throw error
        }
    }

    private func getOrCreateStreamSession(key: String, command: CaptureCommand) async throws -> StreamSession {
        if let existing = streamSession(for: key) {
            return existing
        }
        let session = try await createStreamSession(key: key, command: command)
        storeStreamSession(session, for: key)
        return session
    }

    private func createStreamSession(key: String, command: CaptureCommand) async throws -> StreamSession {
        let start = CFAbsoluteTimeGetCurrent()
        let content = try await getShareableContent()
        let configuration = SCStreamConfiguration()
        configuration.capturesAudio = false
        configuration.width = command.width ?? 1280
        configuration.height = command.height ?? 720
        configuration.showsCursor = true
        // Keep stream sessions responsive for interactive remote desktop.
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 30)

        let filterResult = try buildContentFilter(command: command, content: content)
        let collector = StreamFrameCollector()
        let stream = SCStream(filter: filterResult.filter, configuration: configuration, delegate: nil)
        try stream.addStreamOutput(collector, type: .screen, sampleHandlerQueue: DispatchQueue.global())
        let startCaptureAt = CFAbsoluteTimeGetCurrent()
        try await stream.startCapture()
        sckLogSlow("SCStream.startCapture (stream session)", start: startCaptureAt, thresholdMs: 300)
        sckLogSlow("Create stream session", start: start, thresholdMs: 1000)
        return StreamSession(key: key, target: command.target, stream: stream, collector: collector, initialWindowStatus: filterResult.windowStatus)
    }

    private struct ContentFilterResult {
        let filter: SCContentFilter
        let windowStatus: String? // "visible", "minimized", "off_screen" for window targets; nil for display
    }

    private func buildContentFilter(command: CaptureCommand, content: SCShareableContent) throws -> ContentFilterResult {
        switch command.target {
        case .window:
            guard let windowNumber = command.windowNumber else {
                throw HelperError.invalidCommand("windowNumber is required for window target")
            }
            guard let window = content.windows.first(where: { $0.windowID == windowNumber }) else {
                throw HelperError.missingWindow(windowNumber)
            }
            // Check if window is visible on screen
            let windowStatus: String
            if window.isOnScreen {
                windowStatus = "visible"
            } else {
                // Window exists but is not on screen (minimized or hidden)
                windowStatus = "minimized"
            }
            return ContentFilterResult(
                filter: SCContentFilter(desktopIndependentWindow: window),
                windowStatus: windowStatus
            )
        case .display:
            guard let displayId = command.displayId else {
                throw HelperError.invalidCommand("displayId is required for display target")
            }
            guard let display = resolveDisplay(commandDisplayId: displayId, content: content) else {
                throw HelperError.missingDisplay(displayId)
            }
            return ContentFilterResult(
                filter: SCContentFilter(display: display, excludingApplications: [], exceptingWindows: []),
                windowStatus: nil
            )
        }
    }

    private func resolveDisplay(commandDisplayId: UInt32, content: SCShareableContent) -> SCDisplay? {
        if let direct = content.displays.first(where: { $0.displayID == commandDisplayId }) {
            return direct
        }

        // If callers pass a 1-based "display index" (e.g. 1 = main display), fall back
        // to selecting by position in the shareable content list (with main display first).
        let displays = content.displays
        guard !displays.isEmpty else {
            return nil
        }

        let index = Int(commandDisplayId) - 1
        guard index >= 0 && index < displays.count else {
            return nil
        }

        let ordered = orderDisplaysMainFirst(displays)
        return ordered[index]
    }

    private func orderDisplaysMainFirst(_ displays: [SCDisplay]) -> [SCDisplay] {
        guard let mainId = resolveMainDisplayId(),
              let mainIndex = displays.firstIndex(where: { $0.displayID == mainId }) else {
            return displays
        }

        if mainIndex == 0 {
            return displays
        }

        var ordered: [SCDisplay] = [displays[mainIndex]]
        for (index, display) in displays.enumerated() where index != mainIndex {
            ordered.append(display)
        }
        return ordered
    }

    private func resolveMainDisplayId() -> UInt32? {
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        guard let number = NSScreen.main?.deviceDescription[key] as? NSNumber else {
            return nil
        }
        return number.uint32Value
    }

    private func releaseStream(command: ReleaseCommand) async throws {
        guard let sessionKey = command.sessionKey, !sessionKey.isEmpty else {
            return
        }
        guard let session = removeStreamSession(for: sessionKey) else {
            return
        }
        await session.stop()
    }

    private func getWindowOrderIndex(includeOffScreen: Bool) -> [UInt32: Int] {
        let options: CGWindowListOption = includeOffScreen ? [.optionAll] : [.optionOnScreenOnly]
        let listOptions = options.union(.excludeDesktopElements)
        guard let rawList = CGWindowListCopyWindowInfo(listOptions, kCGNullWindowID) as? [[String: Any]] else {
            return [:]
        }

        var orderMap: [UInt32: Int] = [:]
        for (index, info) in rawList.enumerated() {
            if let number = info[kCGWindowNumber as String] as? NSNumber {
                orderMap[number.uint32Value] = index
            } else if let number = info[kCGWindowNumber as String] as? UInt32 {
                orderMap[number] = index
            }
        }
        return orderMap
    }

    private func listWindows(command: ListWindowsCommand) async throws -> (windows: [WindowInfoPayload], appIcons: [String: String]) {
        let start = CFAbsoluteTimeGetCurrent()
        let content = try await getShareableContent(forceRefresh: command.fresh == true)
        let includeOffScreen = command.includeOffScreen ?? false
        let orderMap = getWindowOrderIndex(includeOffScreen: includeOffScreen)

        let windowsStart = CFAbsoluteTimeGetCurrent()
        var uniqueBundleIds = Set<String>()
        var windows = content.windows.compactMap { window -> WindowInfoPayload? in
            // Filter off-screen windows unless requested
            if !includeOffScreen && !window.isOnScreen {
                return nil
            }

            // Collect unique bundle IDs for icon fetching
            let bundleId = window.owningApplication?.bundleIdentifier ?? ""
            if !bundleId.isEmpty {
                uniqueBundleIds.insert(bundleId)
            }
            let appName = window.owningApplication?.applicationName ?? ""
            if bundleId.isEmpty && appName.isEmpty {
                return nil
            }

            let frame = window.frame
            if frame.size.width <= 1 || frame.size.height <= 1 {
                return nil
            }
            let bounds = WindowInfoPayload.WindowBounds(
                x: Int(frame.origin.x),
                y: Int(frame.origin.y),
                width: Int(frame.size.width),
                height: Int(frame.size.height)
            )

            return WindowInfoPayload(
                windowNumber: window.windowID,
                title: window.title,
                appName: appName,
                appBundleId: bundleId,
                appPid: window.owningApplication?.processID,
                isOnScreen: window.isOnScreen,
                zOrderIndex: orderMap[window.windowID],
                bounds: bounds
            )
        }
        sckLogSlow("list_windows build (count=\(windows.count))", start: windowsStart, thresholdMs: 500)
        windows.sort { (lhs, rhs) -> Bool in
            let left = lhs.zOrderIndex ?? Int.max
            let right = rhs.zOrderIndex ?? Int.max
            return left < right
        }

        // Fetch icons for all unique bundle IDs
        let iconStart = CFAbsoluteTimeGetCurrent()
        var appIcons: [String: String] = [:]
        for bundleId in uniqueBundleIds {
            if let icon = getAppIcon(bundleId: bundleId) {
                appIcons[bundleId] = icon
            }
        }
        sckLogSlow("list_windows icons (count=\(appIcons.count))", start: iconStart, thresholdMs: 500)

        sckLogSlow("list_windows (count=\(windows.count))", start: start, thresholdMs: 750)
        return (windows, appIcons)
    }

    private func write<T: Encodable>(_ value: T) throws {
        let data = try encoder.encode(value)
        if let json = String(data: data, encoding: .utf8) {
            FileHandle.standardOutput.write((json + "\n").data(using: .utf8)!)
        }
    }

    private func writeAck(requestId: String) throws {
        try write(AckResponse(requestId: requestId))
    }

    private func writeError(message: String, requestId: String) {
        let errorResponse = ErrorResponse(
            requestId: requestId,
            error: .init(message: message)
        )
        if let data = try? encoder.encode(errorResponse),
           let json = String(data: data, encoding: .utf8) {
            FileHandle.standardOutput.write((json + "\n").data(using: .utf8)!)
        }
        let stderrMessage = "[ScreenCaptureHelper] \(message)\n"
        FileHandle.standardError.write(Data(stderrMessage.utf8))
    }
}

@main
struct ScreenCaptureHelperMain {
    static func main() async {
        if #available(macOS 13.0, *) {
            _ = NSApplication.shared
            NSApp?.setActivationPolicy(.prohibited)
            let helper = ScreenCaptureHelper()
            let parentPid = getppid()
            sckLog("Helper starting (pid=\(ProcessInfo.processInfo.processIdentifier), parent=\(parentPid))", force: true)

            // Monitor parent process — exit immediately if the parent dies so we don't
            // become an orphan that keeps the macOS screen-recording indicator active.
            let parentSource = DispatchSource.makeProcessSource(identifier: parentPid, eventMask: .exit, queue: .global())
            parentSource.setEventHandler {
                sckLog("Parent process \(parentPid) exited — shutting down", force: true)
                exit(0)
            }
            parentSource.resume()

            helper.writeReady()
            Task(priority: .utility) {
                let warmupStart = CFAbsoluteTimeGetCurrent()
                await helper.warmup()
                let warmupDuration = CFAbsoluteTimeGetCurrent() - warmupStart
                FileHandle.standardError.write("[ScreenCaptureHelper] Warmup completed in \(String(format: "%.2f", warmupDuration))s\n".data(using: .utf8)!)
            }
            await helper.run()
        } else {
            let errorMessage = "ScreenCaptureKit requires macOS 13 or newer."
            FileHandle.standardError.write("\(errorMessage)\n".data(using: .utf8)!)
            exit(1)
        }
    }
}
