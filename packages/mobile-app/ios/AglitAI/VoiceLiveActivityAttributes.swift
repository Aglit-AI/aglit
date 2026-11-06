import ActivityKit
import Foundation

@available(iOS 16.1, *)
struct VoiceLiveActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var status: String
        var detail: String
        var isMicrophoneActive: Bool
        var isSpeaking: Bool
        var startedAt: Date
        var previewFileName: String? = nil
        var previewUpdatedAt: Date? = nil
    }

    var title: String
    var sessionId: String
    var employeeId: String
}
