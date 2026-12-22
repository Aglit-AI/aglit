import sharedAppearancePreset from '../shared-ui/src/styles/tailwind-preset.cjs';

/** @type {import('tailwindcss').Config} */
export default {
  presets: [sharedAppearancePreset],
  content: {
    relative: true,
    files: [
      "./index.html",
      "./src/**/*.{js,ts,jsx,tsx}",
      "../shared-ui/src/**/*.{js,ts,jsx,tsx}",
      "../runtime-ui/src/components/tasks/{TaskCompactMetadata,TaskChecklistProgress,TaskCardDetails}.tsx",
      "../runtime-ui/src/components/aglit/EmployeeSelectorTriggerContent.tsx",
      "../runtime-ui/src/components/chat/{ApprovalRequestFallback,live-stream/AssignedDevicePicker,live-stream/MobileDraggableActionRail,tools/browserPreviewUtils,tools/components/ToolPreviewHeader}.tsx",
      "../runtime-ui/src/components/AnchoredMenu.tsx",
      "../runtime-ui/src/edition/InvitationRoute.tsx",
      "../runtime-ui/src/components/chat/live-stream/StreamParticipantCursor.tsx",
      "../runtime-ui/src/components/chat/live-stream/StreamPreviewThumbnailFrame.tsx",
      "../runtime-ui/src/components/chat/voice/VoiceWaveButton.tsx",
      "../runtime-ui/src/components/chat/{text/ChatCard,new-chat/NewChatComposerFrame,shared/ChatParticipantAvatar,shared/InputOptions,shared/SuggestedReplyChip}.tsx",
      "../host-setup-shared/src/ui/**/*.{js,ts,jsx,tsx}"
    ],
  },
  theme: {
    extend: {
      fontFamily: {
        sans: ['Manrope', 'system-ui', 'sans-serif'],
        display: ['Sora', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
}
