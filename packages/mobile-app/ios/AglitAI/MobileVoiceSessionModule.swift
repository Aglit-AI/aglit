import ActivityKit
import AVFoundation
import CryptoKit
import CoreFoundation
import Foundation
import ImageIO
import React
import UIKit
#if canImport(WebRTC)
import WebRTC
#endif

@objc(MobileVoiceSessionModule)
class MobileVoiceSessionModule: RCTEventEmitter, AVAudioPlayerDelegate {
    private var currentSession: [String: Any]?
    private var webSocketTask: URLSessionWebSocketTask?
    private var urlSession: URLSession?
    private var audioEngine: AVAudioEngine?
    private var audioConverter: AVAudioConverter?
    private var aesKey: SymmetricKey?
    private var voiceChannelNonce: String?
    private var voiceSendSequence = 0
    private var voiceSendClosed = false
    private var voiceReceiveSequence = 0
    private var voiceReceiveClosed = false
    private var voiceChannelFailed = false
    private let voiceWriteLock = NSLock()
    private var audioPlayers: [AVAudioPlayer] = []
    private let transportQueue = DispatchQueue(label: "ai.aglit.mobile.voice.transport")
    private var pendingAudioFrameCount = 0
    private var sentAudioFrameCount = 0
    private var lastNativeLogAt: TimeInterval = 0
    private var lastAudioLevelEventAt: TimeInterval = 0
    private var lastTransportOptions: NSDictionary?
    private var transportStoppedExplicitly = false
    private var reconnectAttemptCount = 0
    private var reconnectScheduled = false
    private var hasListeners = false
    private var voiceActivity: Any?
    private var voiceActivitySessionId: String?
    private var voiceActivityStartedAt: Date?
    private var voicePreviewFileName: String?
    private var voicePreviewUpdatedAt: Date?
    private let maxPendingAudioFrames = 3
    private let maxReconnectAttempts = 4
    private let audioLevelEventInterval: TimeInterval = 0.1

    override func supportedEvents() -> [String]! {
        ["MobileVoiceTransportEvent"]
    }

    override func startObserving() {
        hasListeners = true
    }

    override func stopObserving() {
        hasListeners = false
    }

    override init() {
        super.init()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppDidEnterBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppWillEnterForeground),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    @objc
    override static func requiresMainQueueSetup() -> Bool {
        true
    }

    @objc
    func startVoiceSession(
        _ options: NSDictionary,
        resolver: @escaping RCTPromiseResolveBlock,
        rejecter: @escaping RCTPromiseRejectBlock
    ) {
        guard let sessionId = options["sessionId"] as? String, !sessionId.isEmpty,
              let employeeId = options["employeeId"] as? String, !employeeId.isEmpty else {
            rejecter("INVALID_ARGUMENTS", "employeeId and sessionId are required", nil)
            return
        }

        DispatchQueue.main.async {
            do {
                try self.activateAudioSession()
                self.currentSession = self.sessionDictionary(options, employeeId: employeeId, sessionId: sessionId)
                self.startOrUpdateVoiceLiveActivity(
                    options: options,
                    employeeId: employeeId,
                    sessionId: sessionId,
                    status: "Starting",
                    detail: "Preparing voice session",
                    isMicrophoneActive: false,
                    isSpeaking: false
                )
                resolver(["active": true, "platform": "ios", "sessionId": sessionId])
            } catch {
                rejecter("AUDIO_SESSION_ERROR", "Failed to activate voice audio session", error)
            }
        }
    }

    @objc
    func updateVoiceSessionState(
        _ options: NSDictionary,
        resolver: @escaping RCTPromiseResolveBlock,
        rejecter: @escaping RCTPromiseRejectBlock
    ) {
        DispatchQueue.main.async {
            guard let sessionId = options["sessionId"] as? String,
                  sessionId == self.currentSession?["sessionId"] as? String else {
                resolver(false)
                return
            }
            let speaking = options["speaking"] as? Bool ?? false
            if let jpeg = options["previewJpeg"] as? String, jpeg.count <= 150_000,
               let data = Data(base64Encoded: jpeg),
               let source = CGImageSourceCreateWithData(data as CFData, nil),
               let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
               let width = properties[kCGImagePropertyPixelWidth] as? Int,
               let height = properties[kCGImagePropertyPixelHeight] as? Int,
               width > 0, height > 0, width <= 640, height <= 640,
               let directory = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.ai.aglit.mobile.shared") {
                let name = "voice-preview-\(UUID().uuidString).jpg"
                do {
                    try data.write(to: directory.appendingPathComponent(name), options: .atomic)
                    if let oldName = self.voicePreviewFileName {
                        try? FileManager.default.removeItem(at: directory.appendingPathComponent(oldName))
                    }
                    self.voicePreviewFileName = name
                    self.voicePreviewUpdatedAt = Date()
                } catch {
                    // A preview failure never interrupts the call.
                }
            }
            self.updateVoiceLiveActivity(
                status: speaking ? "Speaking" : "Listening",
                detail: speaking ? "Replying to your chat" : "Voice is on · Stop Voice in Aglit",
                isMicrophoneActive: true,
                isSpeaking: speaking
            )
            resolver(true)
        }
    }

    @objc
    func stopVoiceSession(
        _ resolver: @escaping RCTPromiseResolveBlock,
        rejecter: @escaping RCTPromiseRejectBlock
    ) {
        DispatchQueue.main.async {
            self.transportStoppedExplicitly = true
            self.stopTransportInternal()
            do {
                self.endVoiceLiveActivity(status: "Ended", detail: "Voice session ended")
                self.currentSession = nil
                try AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
                resolver(true)
            } catch {
                rejecter("AUDIO_SESSION_ERROR", "Failed to deactivate voice audio session", error)
            }
        }
    }

    @objc
    func getCurrentVoiceSession(
        _ resolver: @escaping RCTPromiseResolveBlock,
        rejecter: @escaping RCTPromiseRejectBlock
    ) {
        resolver(currentSession ?? ["active": false])
    }

    @objc
    func startVoiceTransport(
        _ options: NSDictionary,
        resolver: @escaping RCTPromiseResolveBlock,
        rejecter: @escaping RCTPromiseRejectBlock
    ) {
        guard let wsUrlString = options["wsUrl"] as? String,
              let wsUrl = URL(string: wsUrlString),
              let configJson = options["configJson"] as? String,
              !configJson.isEmpty else {
            rejecter("INVALID_ARGUMENTS", "wsUrl and configJson are required", nil)
            return
        }
        let sessionId = nullableStringValue(options, key: "sessionId")
        let employeeId = nullableStringValue(options, key: "employeeId")

        DispatchQueue.main.async {
            do {
                self.transportStoppedExplicitly = false
                self.lastTransportOptions = options
                self.reconnectAttemptCount = 0
                self.stopTransportInternal(clearStoredOptions: false)
                try self.activateAudioSession()
                self.currentSession = [
                    "active": true,
                    "employeeId": employeeId ?? NSNull(),
                    "sessionId": sessionId ?? NSNull(),
                    "title": self.nullableString(options, key: "title")
                ]
                self.startOrUpdateVoiceLiveActivity(
                    options: options,
                    employeeId: employeeId ?? "unknown",
                    sessionId: self.resolveVoiceActivitySessionId(sessionId),
                    status: "Connecting",
                    detail: "Connecting voice session",
                    isMicrophoneActive: false,
                    isSpeaking: false
                )
                self.aesKey = self.resolveAesKey(options)
                guard self.aesKey != nil,
                      URLComponents(url: wsUrl, resolvingAgainstBaseURL: false)?.queryItems?.contains(where: { $0.name == "e2e" && $0.value == "1" }) == true else {
                    throw NSError(domain: "AglitVoiceEncryption", code: 1, userInfo: [NSLocalizedDescriptionKey: "Encrypted native voice requires a session key"])
                }
                guard let channel = URLComponents(url: wsUrl, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "_nonce" })?.value,
                      channel.range(of: "^[A-Za-z0-9+/_=-]{16,128}$", options: .regularExpression) != nil else {
                    throw NSError(domain: "AglitVoiceEncryption", code: 4)
                }
                self.voiceChannelNonce = channel
                self.voiceSendSequence = 0
                self.voiceSendClosed = false
                self.voiceReceiveSequence = 0
                self.voiceReceiveClosed = false
                self.voiceChannelFailed = false

                let session = URLSession(configuration: .default)
                var request = URLRequest(url: wsUrl)
                if let headers = options["headers"] as? NSDictionary {
                    headers.forEach { key, value in
                        if let headerName = key as? String,
                           let headerValue = value as? String,
                           !headerName.isEmpty,
                           !headerValue.isEmpty {
                            request.setValue(headerValue, forHTTPHeaderField: headerName)
                        }
                    }
                }
                let task = session.webSocketTask(with: request)
                self.urlSession = session
                self.webSocketTask = task
                self.sentAudioFrameCount = 0
                self.logNative("voice transport starting sessionId=\(sessionId ?? "unknown") appState=\(UIApplication.shared.applicationState.rawValue)")
                task.resume()
                self.sendEncryptedJson(configJson, task: task) { [weak self] error in
                    guard let self else {
                        return
                    }
                    DispatchQueue.main.async {
                        // Completion from a stopped/replaced socket must never acquire
                        // the microphone or tear down the replacement transport.
                        guard self.webSocketTask === task, !self.transportStoppedExplicitly else {
                            resolver(["active": false, "platform": "ios", "cancelled": true])
                            return
                        }
                        if let error {
                            self.emitError("Failed to send voice config: \(error.localizedDescription)")
                            self.stopTransportInternal()
                            rejecter("VOICE_TRANSPORT_CONFIG_ERROR", "Failed to send native voice config", error)
                            return
                        }
                        self.receiveWebSocketMessages(from: task)
                        do {
                            try self.startAudioCapture()
                            self.logNative("voice capture started sessionId=\(sessionId ?? "unknown")")
                            self.updateVoiceLiveActivity(
                                status: "Listening",
                                detail: "Aglit is listening",
                                isMicrophoneActive: true,
                                isSpeaking: false
                            )
                            resolver(["active": true, "platform": "ios", "sessionId": sessionId ?? ""])
                        } catch {
                            self.stopTransportInternal()
                            rejecter("VOICE_TRANSPORT_ERROR", "Failed to start native voice capture", error)
                        }
                    }
                }
            } catch {
                self.stopTransportInternal()
                rejecter("VOICE_TRANSPORT_ERROR", "Failed to start native voice transport", error)
            }
        }
    }

    @objc
    func stopVoiceTransport(
        _ resolver: @escaping RCTPromiseResolveBlock,
        rejecter: @escaping RCTPromiseRejectBlock
    ) {
        DispatchQueue.main.async {
            self.transportStoppedExplicitly = true
            self.stopTransportInternal()
            self.endVoiceLiveActivity(status: "Ended", detail: "Voice session ended")
            resolver(true)
        }
    }

    @objc
    func sendVoiceTransportMessage(
        _ messageJson: NSString,
        resolver: @escaping RCTPromiseResolveBlock,
        rejecter: @escaping RCTPromiseRejectBlock
    ) {
        guard let task = webSocketTask else {
            resolver(false)
            return
        }
        sendEncryptedJson(messageJson as String, task: task) { error in
            if let error {
                self.handleTransportFailure("message send", error: error, task: task)
                resolver(false)
            } else {
                resolver(true)
            }
        }
    }

    private func activateAudioSession() throws {
        let audioSession = AVAudioSession.sharedInstance()
        #if canImport(WebRTC)
        // Preserve mixing when native WebRTC configures its recording audio unit.
        let rtcConfiguration = RTCAudioSessionConfiguration.webRTC()
        rtcConfiguration.categoryOptions.insert(.mixWithOthers)
        rtcConfiguration.categoryOptions.insert(.defaultToSpeaker)
        RTCAudioSessionConfiguration.setWebRTC(rtcConfiguration)
        #endif
        try audioSession.setCategory(
            .playAndRecord,
            mode: .voiceChat,
            options: [.allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker, .mixWithOthers]
        )
        try audioSession.setActive(true)
        logNative("audio session active category=\(audioSession.category.rawValue) mode=\(audioSession.mode.rawValue)")
    }

    private func startAudioCapture() throws {
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let inputFormat = input.outputFormat(forBus: 0)
        guard let outputFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 16_000,
            channels: 1,
            interleaved: true
        ) else {
            throw NSError(domain: "MobileVoiceSessionModule", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "Failed to create voice PCM output format"
            ])
        }
        guard let converter = AVAudioConverter(from: inputFormat, to: outputFormat) else {
            throw NSError(domain: "MobileVoiceSessionModule", code: 2, userInfo: [
                NSLocalizedDescriptionKey: "Failed to create voice audio converter"
            ])
        }
        audioEngine = engine
        audioConverter = converter

        input.installTap(onBus: 0, bufferSize: 2048, format: inputFormat) { [weak self] buffer, _ in
            self?.convertAndSend(buffer, inputFormat: inputFormat, outputFormat: outputFormat)
        }
        engine.prepare()
        try engine.start()
    }

    private func convertAndSend(
        _ buffer: AVAudioPCMBuffer,
        inputFormat: AVAudioFormat,
        outputFormat: AVAudioFormat
    ) {
        guard let task = webSocketTask else {
            return
        }
        var shouldProcess = false
        transportQueue.sync {
            if pendingAudioFrameCount < maxPendingAudioFrames {
                pendingAudioFrameCount += 1
                shouldProcess = true
            }
        }
        if !shouldProcess {
            return
        }
        transportQueue.async { [weak self] in
            guard let self, let converter = self.audioConverter else {
                self?.pendingAudioFrameCount = max(0, (self?.pendingAudioFrameCount ?? 1) - 1)
                return
            }
            var queuedSend = false
            defer {
                if !queuedSend {
                    self.pendingAudioFrameCount = max(0, self.pendingAudioFrameCount - 1)
                }
            }
            let ratio = outputFormat.sampleRate / max(inputFormat.sampleRate, 1)
            let outputCapacity = AVAudioFrameCount(max(1, Double(buffer.frameLength) * ratio + 16))
            guard let outputBuffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: outputCapacity) else {
                return
            }
            var didProvideInput = false
            var conversionError: NSError?
            converter.convert(to: outputBuffer, error: &conversionError) { _, status in
                if didProvideInput {
                    status.pointee = .noDataNow
                    return nil
                }
                didProvideInput = true
                status.pointee = .haveData
                return buffer
            }
            if conversionError != nil || outputBuffer.frameLength == 0 {
                return
            }
            let audioBuffer = outputBuffer.audioBufferList.pointee.mBuffers
            let byteCount = Int(audioBuffer.mDataByteSize)
            guard let audioData = audioBuffer.mData else {
                return
            }
            let pcm = Data(bytes: audioData, count: byteCount)
            let samplePointer = audioData.assumingMemoryBound(to: Int16.self)
            let energy = self.calculateEnergy(
                UnsafePointer(samplePointer),
                samples: byteCount / MemoryLayout<Int16>.size
            )
            self.emitAudioLevelIfNeeded(energy)
            self.voiceWriteLock.lock()
            defer { self.voiceWriteLock.unlock() }
            guard self.webSocketTask === task, !self.transportStoppedExplicitly,
                  let payload = self.encryptIfNeeded(pcm) else {
                self.rejectUnencryptedFrame(task)
                return
            }
            queuedSend = true
            task.send(.data(payload)) { [weak self] error in
                self?.transportQueue.async {
                    self?.pendingAudioFrameCount = max(0, (self?.pendingAudioFrameCount ?? 1) - 1)
                }
                if let error {
                    self?.handleTransportFailure("audio send", error: error, task: task)
                } else {
                    self?.noteAudioFrameSent(byteCount: payload.count, energy: energy)
                }
            }
        }
    }

    private func noteAudioFrameSent(byteCount: Int, energy: Double) {
        sentAudioFrameCount += 1
        let now = Date().timeIntervalSince1970
        guard sentAudioFrameCount <= 3 || sentAudioFrameCount % 250 == 0 || now - lastNativeLogAt >= 10 else {
            return
        }
        lastNativeLogAt = now
        logNative(
            "audio frame sent frames=\(sentAudioFrameCount) bytes=\(byteCount) energy=\(String(format: "%.6f", energy)) appState=\(UIApplication.shared.applicationState.rawValue)"
        )
    }

    private func emitAudioLevelIfNeeded(_ energy: Double) {
        let now = Date().timeIntervalSince1970
        guard now - lastAudioLevelEventAt >= audioLevelEventInterval else {
            return
        }
        lastAudioLevelEventAt = now
        DispatchQueue.main.async {
            self.emitTransportEvent([
                "type": "audio_level",
                "audioLevel": min(1.0, energy * 2.5)
            ])
        }
    }

    private func receiveWebSocketMessages(from task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self else {
                return
            }
            DispatchQueue.main.async {
                guard self.webSocketTask === task, !self.transportStoppedExplicitly else {
                    return
                }
                switch result {
                case .success(let message):
                    switch message {
                    case .string(let text):
                        guard let plaintext = self.decryptJson(text) else {
                            self.rejectUnencryptedFrame(task)
                            return
                        }
                        if self.voiceReceiveClosed {
                            self.transportStoppedExplicitly = true
                            self.stopTransportInternal()
                            return
                        }
                        self.emitJson(plaintext)
                    case .data(let data):
                        guard let audioData = self.decryptIfNeeded(data) else {
                            self.rejectUnencryptedFrame(task)
                            return
                        }
                        self.logNative("tts audio received bytes=\(audioData.count) appState=\(UIApplication.shared.applicationState.rawValue)")
                        self.updateVoiceLiveActivity(
                            status: "Speaking",
                            detail: "Aglit is responding",
                            isMicrophoneActive: true,
                            isSpeaking: true
                        )
                        self.playAudio(audioData, task: task)
                        self.emitTransportEvent([
                            "type": "tts_audio",
                            "byteLength": audioData.count
                        ])
                    @unknown default:
                        break
                    }
                    self.receiveWebSocketMessages(from: task)
                case .failure(let error):
                    self.logNative("websocket receive failed error=\(error.localizedDescription)")
                    self.handleTransportFailure("receive", error: error, task: task)
                }
            }
        }
    }

    private func playAudio(_ data: Data, task: URLSessionWebSocketTask) {
        DispatchQueue.main.async {
            guard self.webSocketTask === task, !self.transportStoppedExplicitly else {
                return
            }
            do {
                let player = try AVAudioPlayer(data: data)
                player.delegate = self
                self.audioPlayers.append(player)
                player.prepareToPlay()
                player.play()
            } catch {
                self.emitError("Failed to play voice audio: \(error.localizedDescription)")
            }
        }
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        audioPlayers.removeAll { $0 === player }
        if audioPlayers.isEmpty {
            updateVoiceLiveActivity(
                status: "Listening",
                detail: "Aglit is listening",
                isMicrophoneActive: audioEngine?.isRunning == true,
                isSpeaking: false
            )
        }
    }

    private func handleTransportFailure(_ stage: String, error: Error, task: URLSessionWebSocketTask? = nil) {
        DispatchQueue.main.async {
            if let task, self.webSocketTask !== task { return }
            guard !self.transportStoppedExplicitly else { return }
            self.transportStoppedExplicitly = true
            self.stopTransportInternal()
            // URL request proofs are single use. The caller must obtain a new signed channel.
            self.emitError("Voice disconnected; reconnect with a fresh secure session")
        }
    }

    private func stopTransportInternal(clearStoredOptions: Bool = true) {
        if transportStoppedExplicitly, !voiceChannelFailed, let task = webSocketTask {
            voiceWriteLock.lock()
            if let terminal = try? closeVoiceJson() { task.send(.string(terminal)) { _ in } }
            voiceWriteLock.unlock()
        }
        audioEngine?.inputNode.removeTap(onBus: 0)
        audioEngine?.stop()
        audioEngine = nil
        audioConverter = nil
        pendingAudioFrameCount = 0
        lastAudioLevelEventAt = 0
        webSocketTask?.cancel(with: .goingAway, reason: nil)
        webSocketTask = nil
        urlSession?.invalidateAndCancel()
        urlSession = nil
        audioPlayers.forEach { $0.stop() }
        audioPlayers.removeAll()
        aesKey = nil
        voiceChannelNonce = nil
        voiceSendSequence = 0
        voiceSendClosed = false
        voiceReceiveSequence = 0
        voiceReceiveClosed = false
        voiceChannelFailed = false
        reconnectScheduled = false
        if clearStoredOptions {
            lastTransportOptions = nil
            reconnectAttemptCount = 0
        }
        logNative("voice transport stopped")
    }

    private func startOrUpdateVoiceLiveActivity(
        options: NSDictionary,
        employeeId: String,
        sessionId: String,
        status: String,
        detail: String,
        isMicrophoneActive: Bool,
        isSpeaking: Bool
    ) {
        guard #available(iOS 16.1, *) else {
            return
        }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            logNative("voice live activity unavailable: activities disabled")
            return
        }

        let resolvedTitle = liveActivityTitle(options)
        let startedAt = voiceActivityStartedAt ?? Date()
        let state = VoiceLiveActivityAttributes.ContentState(
            status: status,
            detail: detail,
            isMicrophoneActive: isMicrophoneActive,
            isSpeaking: isSpeaking,
            startedAt: startedAt
        )

        if let existing = voiceActivity as? Activity<VoiceLiveActivityAttributes> {
            if voiceActivitySessionId == sessionId {
                Task {
                    await existing.update(using: state)
                }
                return
            }
            endVoiceLiveActivity(status: "Ended", detail: "Voice session ended")
        }

        let attributes = VoiceLiveActivityAttributes(
            title: resolvedTitle,
            sessionId: sessionId,
            employeeId: employeeId
        )
        do {
            let activity = try Activity<VoiceLiveActivityAttributes>.request(
                attributes: attributes,
                contentState: state,
                pushType: nil
            )
            voiceActivity = activity
            voiceActivitySessionId = sessionId
            voiceActivityStartedAt = startedAt
            logNative("voice live activity started id=\(activity.id) sessionId=\(sessionId)")
        } catch {
            logNative("voice live activity start failed error=\(error.localizedDescription)")
        }
    }

    private func updateVoiceLiveActivity(
        status: String,
        detail: String,
        isMicrophoneActive: Bool,
        isSpeaking: Bool
    ) {
        guard #available(iOS 16.1, *),
              let activity = voiceActivity as? Activity<VoiceLiveActivityAttributes> else {
            return
        }
        let state = VoiceLiveActivityAttributes.ContentState(
            status: status,
            detail: detail,
            isMicrophoneActive: isMicrophoneActive,
            isSpeaking: isSpeaking,
            startedAt: voiceActivityStartedAt ?? Date(),
            previewFileName: voicePreviewFileName,
            previewUpdatedAt: voicePreviewUpdatedAt
        )
        Task {
            await activity.update(using: state)
        }
    }

    private func endVoiceLiveActivity(status: String, detail: String) {
        if let name = voicePreviewFileName,
           let directory = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.ai.aglit.mobile.shared") {
            try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
        }
        voicePreviewFileName = nil
        voicePreviewUpdatedAt = nil
        guard #available(iOS 16.1, *),
              let activity = voiceActivity as? Activity<VoiceLiveActivityAttributes> else {
            voiceActivity = nil
            voiceActivitySessionId = nil
            voiceActivityStartedAt = nil
            return
        }
        let state = VoiceLiveActivityAttributes.ContentState(
            status: status,
            detail: detail,
            isMicrophoneActive: false,
            isSpeaking: false,
            startedAt: voiceActivityStartedAt ?? Date()
        )
        voiceActivity = nil
        voiceActivitySessionId = nil
        voiceActivityStartedAt = nil
        Task {
            await activity.end(using: state, dismissalPolicy: .immediate)
        }
    }

    private func liveActivityTitle(_ options: NSDictionary) -> String {
        if let title = options["title"] as? String {
            let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                return trimmed
            }
        }
        return "Aglit Voice"
    }

    private func resolveVoiceActivitySessionId(_ sessionId: String?) -> String {
        if let sessionId, !sessionId.isEmpty {
            return sessionId
        }
        if let activeSessionId = currentSession?["sessionId"] as? String, !activeSessionId.isEmpty {
            return activeSessionId
        }
        return "mobile-voice-session"
    }

    @objc private func handleAppDidEnterBackground() {
        logNative("app did enter background activeTransport=\(webSocketTask != nil) audioEngineRunning=\(audioEngine?.isRunning == true)")
    }

    @objc private func handleAppWillEnterForeground() {
        logNative("app will enter foreground activeTransport=\(webSocketTask != nil) audioEngineRunning=\(audioEngine?.isRunning == true)")
    }

    private func logNative(_ message: String) {
        NSLog("[MobileVoiceSession] \(message)")
    }

    private func resolveAesKey(_ options: NSDictionary) -> SymmetricKey? {
        guard let keyBase64 = options["aesKeyBase64"] as? String,
              !keyBase64.isEmpty,
              let data = Data(base64Encoded: keyBase64), data.count == 32 else {
            return nil
        }
        return SymmetricKey(data: data)
    }

    private func rejectUnencryptedFrame(_ task: URLSessionWebSocketTask) {
        DispatchQueue.main.async {
            guard self.webSocketTask === task else { return }
            self.transportStoppedExplicitly = true
            self.emitError("Voice encryption verification failed; reconnect the secure session")
            self.stopTransportInternal()
        }
    }

    private func sendEncryptedJson(_ text: String, task: URLSessionWebSocketTask, completion: @escaping (Error?) -> Void) {
        voiceWriteLock.lock()
        defer { voiceWriteLock.unlock() }
        guard webSocketTask === task, !transportStoppedExplicitly else {
            completion(NSError(domain: "AglitVoiceEncryption", code: 5))
            return
        }
        do { task.send(.string(try encryptJson(text)), completionHandler: completion) }
        catch { completion(error) }
    }

    // Wire-compatible native adapter for packages/crypto remote-channel-binding.
    private func encodeVoiceFrame(_ payload: Any) throws -> Data {
        guard !voiceSendClosed, let channel = voiceChannelNonce, voiceSendSequence < 9007199254740991 else {
            throw NSError(domain: "AglitVoiceEncryption", code: 6)
        }
        let frame: [String: Any] = ["_aglitFrame": 2, "channel": "voice", "direction": "request",
            "requestNonce": channel, "sequence": voiceSendSequence, "done": false, "payload": payload]
        let encoded = try JSONSerialization.data(withJSONObject: frame)
        voiceSendSequence += 1
        return encoded
    }

    private func decodeVoiceFrame(_ data: Data) -> Any? {
        guard !voiceChannelFailed, !voiceReceiveClosed else { voiceChannelFailed = true; return nil }
        guard let channel = voiceChannelNonce,
              let frame = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              frame["_aglitFrame"] as? Int == 2, frame["channel"] as? String == "voice", frame["httpStatus"] == nil,
              frame["direction"] as? String == "response", frame["requestNonce"] as? String == channel,
              let sequence = frame["sequence"] as? NSNumber,
              CFGetTypeID(sequence) != CFBooleanGetTypeID(), sequence.doubleValue == Double(voiceReceiveSequence),
              let done = frame["done"] as? NSNumber, CFGetTypeID(done) == CFBooleanGetTypeID(),
              done.boolValue ? frame["payload"] == nil : frame["payload"] != nil else { voiceChannelFailed = true; return nil }
        voiceReceiveSequence += 1
        voiceReceiveClosed = done.boolValue
        return done.boolValue ? NSNull() : frame["payload"]
    }

    private func encryptJson(_ text: String) throws -> String {
        guard let plaintext = text.data(using: .utf8),
              let payload = try? JSONSerialization.jsonObject(with: plaintext),
              let encrypted = sealVoiceBytes(try encodeVoiceFrame(payload)) else {
            throw NSError(domain: "AglitVoiceEncryption", code: 2)
        }
        let envelope: [String: Any] = ["_aglitEncrypted": true, "algorithm": "AES-256-GCM",
            "nonce": encrypted.prefix(12).base64EncodedString(),
            "ciphertext": encrypted.dropFirst(12).base64EncodedString()]
        return String(data: try JSONSerialization.data(withJSONObject: envelope), encoding: .utf8)!
    }

    private func closeVoiceJson() throws -> String {
        guard !voiceSendClosed, let channel = voiceChannelNonce, voiceSendSequence < 9007199254740991 else {
            throw NSError(domain: "AglitVoiceEncryption", code: 7)
        }
        voiceSendClosed = true
        let record: [String: Any] = ["_aglitFrame": 2, "channel": "voice", "direction": "request",
            "requestNonce": channel, "sequence": voiceSendSequence, "done": true]
        guard let encrypted = sealVoiceBytes(try JSONSerialization.data(withJSONObject: record)) else {
            throw NSError(domain: "AglitVoiceEncryption", code: 8)
        }
        let envelope: [String: Any] = ["_aglitEncrypted": true, "algorithm": "AES-256-GCM",
            "nonce": encrypted.prefix(12).base64EncodedString(), "ciphertext": encrypted.dropFirst(12).base64EncodedString()]
        return String(data: try JSONSerialization.data(withJSONObject: envelope), encoding: .utf8)!
    }

    private func decryptJson(_ text: String) -> String? {
        guard let data = text.data(using: .utf8),
              let envelope = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              envelope["_aglitEncrypted"] as? Bool == true,
              envelope["algorithm"] as? String == "AES-256-GCM",
              let nonceText = envelope["nonce"] as? String, let ciphertextText = envelope["ciphertext"] as? String,
              let nonce = Data(base64Encoded: nonceText), nonce.count == 12,
              let ciphertext = Data(base64Encoded: ciphertextText), ciphertext.count >= 16,
              let plaintext = openVoiceBytes(nonce + ciphertext), let payload = decodeVoiceFrame(plaintext),
              let json = try? JSONSerialization.data(withJSONObject: payload, options: [.fragmentsAllowed]) else { voiceChannelFailed = true; return nil }
        if let object = payload as? [String: Any], object["_binary"] != nil {
            voiceChannelFailed = true
            return nil
        }
        return String(data: json, encoding: .utf8)
    }

    private func encryptIfNeeded(_ data: Data) -> Data? {
        guard aesKey != nil,
              let frame = try? encodeVoiceFrame(["_binary": true, "encoding": "base64", "data": data.base64EncodedString()]) else { return nil }
        return sealVoiceBytes(frame)
    }

    private func decryptIfNeeded(_ data: Data) -> Data? {
        guard let plaintext = openVoiceBytes(data), let payload = decodeVoiceFrame(plaintext) as? [String: Any],
              payload["_binary"] as? Bool == true, payload["encoding"] as? String == "base64",
              let encoded = payload["data"] as? String,
              let audio = Data(base64Encoded: encoded), audio.base64EncodedString() == encoded else { voiceChannelFailed = true; return nil }
        return audio
    }

    private func sealVoiceBytes(_ data: Data) -> Data? {
        guard let aesKey else { return nil }
        do {
            let sealed = try AES.GCM.seal(data, using: aesKey)
            return sealed.nonce.withUnsafeBytes { Data($0) } + sealed.ciphertext + sealed.tag
        } catch { return nil }
    }

    private func openVoiceBytes(_ data: Data) -> Data? {
        guard let aesKey, data.count >= 28 else { return nil }
        do {
            let nonce = try AES.GCM.Nonce(data: data.prefix(12))
            let sealed = try AES.GCM.SealedBox(nonce: nonce, ciphertext: data.dropFirst(12).dropLast(16), tag: data.suffix(16))
            return try AES.GCM.open(sealed, using: aesKey)
        } catch { return nil }
    }

    private func emitJson(_ json: String) {
        guard let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data),
              let payload = object as? [String: Any] else {
            return
        }
        DispatchQueue.main.async {
            self.emitTransportEvent([
                "type": "json",
                "payload": payload
            ])
        }
    }

    private func emitError(_ message: String) {
        DispatchQueue.main.async {
            self.emitTransportEvent([
                "type": "error",
                "message": message
            ])
        }
    }

    private func emitTransportEvent(_ body: [String: Any]) {
        guard hasListeners, bridge != nil else {
            return
        }
        sendEvent(withName: "MobileVoiceTransportEvent", body: body)
    }

    private func calculateEnergy(_ samples: UnsafePointer<Int16>, samples count: Int) -> Double {
        if count <= 0 {
            return 0
        }
        var sum = 0.0
        for index in 0..<count {
            let value = Double(samples[index]) / 32768.0
            sum += value * value
        }
        return sqrt(sum / Double(count))
    }

    private func sessionDictionary(_ options: NSDictionary, employeeId: String, sessionId: String) -> [String: Any] {
        [
            "active": true,
            "employeeId": employeeId,
            "sessionId": sessionId,
            "title": nullableString(options, key: "title"),
            "deviceId": nullableString(options, key: "deviceId")
        ]
    }

    private func nullableString(_ options: NSDictionary, key: String) -> Any {
        guard let value = options[key] as? String, !value.isEmpty else {
            return NSNull()
        }
        return value
    }

    private func nullableStringValue(_ options: NSDictionary, key: String) -> String? {
        guard let value = options[key] as? String, !value.isEmpty else {
            return nil
        }
        return value
    }
}
