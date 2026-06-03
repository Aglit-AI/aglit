import type { ComponentType } from 'react';
import { ActivityIndicator, Text, TextInput, TouchableOpacity, View } from 'react-native';

import { LinearGradient } from 'expo-linear-gradient';
import { Paperclip, Send, Square } from 'lucide-react-native';

type MobileChatLandingComposerProps = {
  styles: Record<string, any>;
  themeStyles: {
    subtitle: Record<string, unknown>;
    composer: Record<string, unknown>;
    gradientColors: [string, string, string];
  };
  draft: string;
  onDraftChange: (value: string) => void;
  agentName: string;
  placeholderText?: string;
  submitting: boolean;
  hasActiveSession?: boolean;
  onOpenAttachments: () => void;
  onOpenVoice: () => void;
  onStopActiveSession?: () => void;
  onSubmit: () => void;
  VoiceIconComponent: ComponentType<{
    size?: number;
    color?: string;
    strokeWidth?: number;
  }>;
};

export function MobileChatLandingComposer({
  styles,
  themeStyles,
  draft,
  onDraftChange,
  agentName,
  placeholderText,
  submitting,
  hasActiveSession = false,
  onOpenAttachments,
  onOpenVoice,
  onStopActiveSession,
  onSubmit,
  VoiceIconComponent,
}: MobileChatLandingComposerProps) {
  const canSubmit = draft.trim().length > 0;
  const primaryDisabled = submitting;

  return (
    <View style={[styles.chatLandingComposerCard, themeStyles.composer]}>
      <TextInput
        style={[styles.chatLandingComposerInput, themeStyles.subtitle]}
        value={draft}
        onChangeText={onDraftChange}
        placeholder={
          placeholderText && placeholderText.trim().length > 0
            ? placeholderText
            : `Message ${agentName}`
        }
        placeholderTextColor="#94a3b8"
        multiline
        numberOfLines={2}
        textAlignVertical="top"
        editable={!submitting}
      />
      <View style={styles.chatLandingComposerFooter}>
        <TouchableOpacity
          style={styles.chatLandingSecondaryButton}
          onPress={onOpenAttachments}
          activeOpacity={0.9}
          disabled={submitting}
          accessibilityLabel="Open chat attachments"
        >
          <Paperclip size={15} color="#e2e8f0" strokeWidth={2.2} />
        </TouchableOpacity>
        {hasActiveSession && onStopActiveSession ? (
          <TouchableOpacity
            style={[styles.chatLandingSecondaryButton, styles.chatLandingStopButton]}
            onPress={onStopActiveSession}
            activeOpacity={0.9}
            disabled={submitting}
            accessibilityLabel="Stop active session"
          >
            <Square size={13} color="#fecaca" fill="#fecaca" strokeWidth={2.2} />
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          style={[
            canSubmit
              ? styles.chatLandingPrimaryButton
              : [styles.chatLandingPrimaryButton, styles.chatLandingSpeakButton],
            primaryDisabled && styles.chatLandingPrimaryButtonDisabled,
          ]}
          onPress={canSubmit ? onSubmit : onOpenVoice}
          activeOpacity={0.9}
          disabled={primaryDisabled}
          accessibilityLabel={canSubmit ? 'Send message' : 'Speak'}
        >
          {submitting ? (
            <ActivityIndicator size="small" color="#eff6ff" />
          ) : (
            <LinearGradient
              colors={themeStyles.gradientColors}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={[
                styles.chatLandingPrimaryButtonGradient,
                !canSubmit && styles.chatLandingSpeakButtonGradient,
              ]}
            >
              {canSubmit ? (
                <Send size={13} color="#eff6ff" strokeWidth={2.2} />
              ) : (
                <>
                  <VoiceIconComponent size={15} color="#eff6ff" strokeWidth={2.2} />
                  <Text style={styles.chatLandingSpeakButtonText}>Speak</Text>
                </>
              )}
            </LinearGradient>
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
}
