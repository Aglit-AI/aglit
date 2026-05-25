import ActivityKit
import SwiftUI
import WidgetKit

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
                    VoiceActivityProgressBar(context: context)
                }
            } compactLeading: {
                VoiceStatusGlyph(context: context, compact: true)
            } compactTrailing: {
                Image(systemName: context.state.isSpeaking ? "waveform" : "mic.fill")
                    .foregroundStyle(context.state.isSpeaking ? voiceAccentColor : .secondary)
            } minimal: {
                Image(systemName: context.state.isSpeaking ? "waveform" : "mic.fill")
                    .foregroundStyle(voiceAccentColor)
            }
        }
    }
}

private struct VoiceLiveActivityLockScreenView: View {
    let context: ActivityViewContext<VoiceLiveActivityAttributes>

    var body: some View {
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
            Image(systemName: context.state.isSpeaking ? "waveform" : "mic.fill")
                .font(compact ? .caption : .title3)
                .foregroundStyle(voiceAccentColor)
        }
        .frame(width: compact ? 22 : 42, height: compact ? 22 : 42)
    }
}

private struct VoiceActivityProgressBar: View {
    let context: ActivityViewContext<VoiceLiveActivityAttributes>

    var body: some View {
        HStack(spacing: 6) {
            Capsule()
                .fill(context.state.isMicrophoneActive ? voiceAccentColor : Color.secondary.opacity(0.35))
                .frame(height: 4)
            Capsule()
                .fill(context.state.isSpeaking ? voiceAccentColor : Color.secondary.opacity(0.35))
                .frame(height: 4)
        }
    }
}

@main
struct VoiceLiveActivityWidgetBundle: WidgetBundle {
    var body: some Widget {
        VoiceLiveActivityWidget()
    }
}
