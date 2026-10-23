import ActivityKit
import SwiftUI
import WidgetKit
import UIKit

private let voiceAccentColor = Color(red: 0.07, green: 0.45, blue: 0.95)

struct VoiceLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: VoiceLiveActivityAttributes.self) { context in
            VoiceLiveActivityLockScreenView(context: context)
                .activityBackgroundTint(Color(.systemBackground))
                .activitySystemActionForegroundColor(voiceAccentColor)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    VoiceStatusGlyph(context: context)
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(context.attributes.title)
                            .font(.headline)
                            .lineLimit(1)
                        Text(context.state.detail)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(timerInterval: context.state.startedAt...Date.distantFuture, countsDown: false)
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.trailing)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 6) {
                        VoiceDesktopPreview(context: context)
                        VoiceActivityProgressBar(context: context)
                    }
                }
            } compactLeading: {
                VoiceStatusGlyph(context: context, compact: true)
            } compactTrailing: {
                HStack(spacing: 3) {
                    Text(context.attributes.title).lineLimit(1).frame(maxWidth: 62)
                    Image(systemName: context.state.isSpeaking ? "waveform" : "mic.fill")
                        .foregroundStyle(context.state.isMicrophoneActive ? voiceAccentColor : .secondary)
                }.font(.caption2)
            } minimal: {
                Image(systemName: context.state.isSpeaking ? "waveform" : "mic.fill")
                    .foregroundStyle(context.state.isMicrophoneActive ? voiceAccentColor : .secondary)
            }
        }
    }
}

private struct VoiceLiveActivityLockScreenView: View {
    let context: ActivityViewContext<VoiceLiveActivityAttributes>

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 12) {
            VoiceStatusGlyph(context: context)
            VStack(alignment: .leading, spacing: 4) {
                Text(context.attributes.title)
                    .font(.headline)
                    .lineLimit(1)
                Text(context.state.detail)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 4) {
                Text(context.state.status)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(voiceAccentColor)
                    .lineLimit(1)
                Text(timerInterval: context.state.startedAt...Date.distantFuture, countsDown: false)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
        }
        VoiceDesktopPreview(context: context)
        }
        .padding(.vertical, 6)
    }
}

private struct VoiceStatusGlyph: View {
    let context: ActivityViewContext<VoiceLiveActivityAttributes>
    var compact = false

    var body: some View {
        ZStack {
            Circle()
                .fill(voiceAccentColor.opacity(context.state.isSpeaking ? 0.18 : 0.12))
            Image(systemName: "desktopcomputer")
                .font(compact ? .caption : .title3)
                .foregroundStyle(voiceAccentColor)
        }
        .frame(width: compact ? 22 : 42, height: compact ? 22 : 42)
    }
}

private struct VoiceDesktopPreview: View {
    let context: ActivityViewContext<VoiceLiveActivityAttributes>
    var body: some View {
        if let name = context.state.previewFileName,
           name.hasPrefix("voice-preview-"), !name.contains("/"),
           let directory = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.ai.aglit.mobile.shared"),
           let image = UIImage(contentsOfFile: directory.appendingPathComponent(name).path) {
            VStack(alignment: .leading, spacing: 3) {
                Image(uiImage: image).resizable().scaledToFit()
                    .frame(maxHeight: 100).clipShape(RoundedRectangle(cornerRadius: 8))
                if let date = context.state.previewUpdatedAt {
                    Text("Desktop preview · \(date, style: .time)")
                        .font(.caption2).foregroundStyle(.secondary)
                }
            }
        }
    }
}

private struct VoiceActivityProgressBar: View {
    let context: ActivityViewContext<VoiceLiveActivityAttributes>

    var body: some View {
        HStack(spacing: 6) {
            Label(context.state.isMicrophoneActive ? "Microphone on" : "Connecting", systemImage: "mic.fill")
                .foregroundStyle(context.state.isMicrophoneActive ? voiceAccentColor : .secondary)
            Spacer()
            Label(context.state.isSpeaking ? "Speaking" : (context.state.isMicrophoneActive ? "Listening" : "Connecting"), systemImage: context.state.isSpeaking ? "waveform" : "ear")
                .foregroundStyle(voiceAccentColor)
        }
        .font(.caption2)
    }
}

@main
struct VoiceLiveActivityWidgetBundle: WidgetBundle {
    var body: some Widget {
        VoiceLiveActivityWidget()
    }
}
