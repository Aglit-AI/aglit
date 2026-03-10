import type { ComponentType, MutableRefObject } from 'react';
import { Text, View } from 'react-native';

import { ChatLandingSuggestionControls } from '../home/ChatLandingSuggestionControls';
import { MobileChatLandingComposer } from '../home/MobileChatLandingComposer';
import { MobileChatLandingSuggestionRail } from '../home/MobileChatLandingSuggestionRail';
import type { MobileChatLandingSuggestionItem } from '../home/chatLandingSuggestions';

type MobileNewChatPageProps = {
  styles: Record<string, any>;
  sectionMaxWidth: number;
  windowHeight: number;
  title: string;
  description: string;
  themeStyles: {
    title: Record<string, unknown>;
    subtitle: Record<string, unknown>;
    composer: Record<string, unknown>;
    gradientColors: [string, string, string];
  };
  draft: string;
  onDraftChange: (value: string) => void;
  agentName: string;
  placeholderText?: string;
  submitting: boolean;
  onOpenAttachments: () => void;
  onOpenVoice: () => void;
  onSubmit: () => void;
  VoiceIconComponent: ComponentType<{ size: number; color: string; strokeWidth: number }>;
  suggestionItems: MobileChatLandingSuggestionItem[];
  imageRequestHeaders?: Record<string, string>;
  ignorePressUntilRef: MutableRefObject<number>;
  onRailInteractionStart: () => void;
  onRailInteractionEnd: () => void;
  onNeedMoreItems: () => void;
  showSuggestionControls: boolean;
  refreshingSuggestions: boolean;
  personalizationRunning: boolean;
  personalizeDialogOpen: boolean;
  onOpenPersonalizeDialog: () => void;
  onClosePersonalizeDialog: () => void;
  onShuffleSuggestions: () => void;
  onPersonalizeSuggestions: () => void;
};

export function MobileNewChatPage({
  styles,
  sectionMaxWidth,
  windowHeight,
  title,
  description,
  themeStyles,
  draft,
  onDraftChange,
  agentName,
  placeholderText,
  submitting,
  onOpenAttachments,
  onOpenVoice,
  onSubmit,
  VoiceIconComponent,
  suggestionItems,
  imageRequestHeaders,
  ignorePressUntilRef,
  onRailInteractionStart,
  onRailInteractionEnd,
  onNeedMoreItems,
  showSuggestionControls,
  refreshingSuggestions,
  personalizationRunning,
  personalizeDialogOpen,
  onOpenPersonalizeDialog,
  onClosePersonalizeDialog,
  onShuffleSuggestions,
  onPersonalizeSuggestions,
}: MobileNewChatPageProps) {
  return (
    <View
      style={[
        styles.chatLandingShell,
        {
          maxWidth: Math.min(sectionMaxWidth, 380),
          minHeight: Math.max(420, windowHeight - 280),
        },
      ]}
    >
      <View style={styles.chatLandingTopSection}>
        <Text style={[styles.chatLandingTitle, themeStyles.title]}>{title}</Text>
        <Text style={[styles.chatLandingSubtitle, themeStyles.subtitle]}>{description}</Text>
      </View>

      <View style={styles.chatLandingBottomSection}>
        <MobileChatLandingComposer
          styles={styles}
          themeStyles={themeStyles}
          draft={draft}
          onDraftChange={onDraftChange}
          agentName={agentName}
          placeholderText={placeholderText}
          submitting={submitting}
          onOpenAttachments={onOpenAttachments}
          onOpenVoice={onOpenVoice}
          onSubmit={onSubmit}
          VoiceIconComponent={VoiceIconComponent}
        />

        {suggestionItems.length > 0 ? (
          <>
            <MobileChatLandingSuggestionRail
              items={suggestionItems}
              imageRequestHeaders={imageRequestHeaders}
              ignorePressUntilRef={ignorePressUntilRef}
              onInteractionStart={onRailInteractionStart}
              onInteractionEnd={onRailInteractionEnd}
              onNeedMoreItems={onNeedMoreItems}
            />
            {showSuggestionControls ? (
              <ChatLandingSuggestionControls
                refreshing={refreshingSuggestions}
                personalizationRunning={personalizationRunning}
                personalizeDialogOpen={personalizeDialogOpen}
                onOpenPersonalizeDialog={onOpenPersonalizeDialog}
                onClosePersonalizeDialog={onClosePersonalizeDialog}
                onShuffle={onShuffleSuggestions}
                onPersonalize={onPersonalizeSuggestions}
              />
            ) : null}
          </>
        ) : null}
      </View>
    </View>
  );
}
