import AVFoundation
import Foundation
import React

@objc(MobileVoiceSessionModule)
class MobileVoiceSessionModule: NSObject {
    private var currentSession: [String: Any]?

    @objc
    func startVoiceSession(
        _ options: NSDictionary,
        resolver: @escaping RCTPromiseResolveBlock,
        rejecter: @escaping RCTPromiseRejectBlock
    ) {
        guard let sessionId = options["sessionId"] as? String, !sessionId.isEmpty,
              let agentId = options["agentId"] as? String, !agentId.isEmpty else {
            rejecter("INVALID_ARGUMENTS", "agentId and sessionId are required", nil)
            return
        }

        DispatchQueue.main.async {
            do {
                let audioSession = AVAudioSession.sharedInstance()
                try audioSession.setCategory(
                    .playAndRecord,
                    mode: .voiceChat,
                    options: [.allowBluetooth, .allowBluetoothA2DP, .defaultToSpeaker]
                )
                try audioSession.setActive(true)

                self.currentSession = [
                    "active": true,
                    "agentId": agentId,
                    "sessionId": sessionId,
                    "title": self.nullableString(options, key: "title"),
                    "workspaceId": self.nullableString(options, key: "workspaceId"),
                    "deviceId": self.nullableString(options, key: "deviceId")
                ]

                resolver([
                    "active": true,
                    "platform": "ios",
                    "sessionId": sessionId
                ])
            } catch {
                rejecter("AUDIO_SESSION_ERROR", "Failed to activate voice audio session", error)
            }
        }
    }

    @objc
    func stopVoiceSession(
        _ resolver: @escaping RCTPromiseResolveBlock,
        rejecter: @escaping RCTPromiseRejectBlock
    ) {
        DispatchQueue.main.async {
            do {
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
    static func requiresMainQueueSetup() -> Bool {
        true
    }

    private func nullableString(_ options: NSDictionary, key: String) -> Any {
        guard let value = options[key] as? String, !value.isEmpty else {
            return NSNull()
        }
        return value
    }
}
