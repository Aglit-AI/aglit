import type { MutableRefObject } from 'react';
import { View } from 'react-native';

import { mobileAppStyles } from '../../styles/mobileAppStyles';
import { ChatLandingSuggestionControls } from './ChatLandingSuggestionControls';
import { MobileChatLandingSuggestionRail } from './MobileChatLandingSuggestionRail';
import { MobileHomeMusicPlayer } from './MobileHomeMusicPlayer';
import type {
  MobileChatLandingMusicPreview,
  MobileChatLandingSuggestionItem,
} from './chatLandingSuggestions';

type MobileNewChatSuggestionsSectionProps = {
  styles: typeof mobileAppStyles;
  chatLandingDisplayedSuggestionItems: MobileChatLandingSuggestionItem[];
  chatLandingPreviewImageHeaders: Record<string, string>;
  ignoreSuggestionPressUntilRef: MutableRefObject<number>;
  setMainScrollEnabled: (value: boolean) => void;
  appendChatLandingSuggestionBatch: () => void;
  chatLandingUseWorkspaceTaskRailOnly: boolean;
  chatLandingRefreshingSuggestions: boolean;
  hasActiveChatLandingPersonalizationRun: boolean;
  chatLandingPersonalizeDialogOpen: boolean;
  setChatLandingPersonalizeDialogOpen: (value: boolean) => void;
  handleShuffleChatLandingSuggestions: () => void;
  handlePersonalizeChatLandingSuggestions: () => Promise<void>;
  chatLandingPrimaryMusicPreview: MobileChatLandingMusicPreview | null;
  chatLandingMusicPreviews: MobileChatLandingMusicPreview[];
};

export function MobileNewChatSuggestionsSection({
  styles,
  chatLandingDisplayedSuggestionItems,
  chatLandingPreviewImageHeaders,
  ignoreSuggestionPressUntilRef,
  setMainScrollEnabled,
  appendChatLandingSuggestionBatch,
  chatLandingUseWorkspaceTaskRailOnly,
  chatLandingRefreshingSuggestions,
  hasActiveChatLandingPersonalizationRun,
  chatLandingPersonalizeDialogOpen,
  setChatLandingPersonalizeDialogOpen,
  handleShuffleChatLandingSuggestions,
  handlePersonalizeChatLandingSuggestions,
  chatLandingPrimaryMusicPreview,
  chatLandingMusicPreviews,
}: MobileNewChatSuggestionsSectionProps) {
  if (chatLandingDisplayedSuggestionItems.length === 0) {
    return null;
  }

  return (
    <>
      <MobileChatLandingSuggestionRail
        items={chatLandingDisplayedSuggestionItems}
        imageRequestHeaders={chatLandingPreviewImageHeaders}
        ignorePressUntilRef={ignoreSuggestionPressUntilRef}
        onInteractionStart={() => setMainScrollEnabled(false)}
        onInteractionEnd={() => setMainScrollEnabled(true)}
        onNeedMoreItems={() => appendChatLandingSuggestionBatch()}
      />
      {!chatLandingUseWorkspaceTaskRailOnly ? (
        <>
          <ChatLandingSuggestionControls
            refreshing={chatLandingRefreshingSuggestions}
            personalizationRunning={hasActiveChatLandingPersonalizationRun}
            personalizeDialogOpen={chatLandingPersonalizeDialogOpen}
            onOpenPersonalizeDialog={() => setChatLandingPersonalizeDialogOpen(true)}
            onClosePersonalizeDialog={() => setChatLandingPersonalizeDialogOpen(false)}
            onShuffle={handleShuffleChatLandingSuggestions}
            onPersonalize={() => {
              void handlePersonalizeChatLandingSuggestions();
            }}
          />
          {chatLandingPrimaryMusicPreview ? (
            <View style={styles.chatLandingMusicWidgetWrap}>
              <MobileHomeMusicPlayer
                preview={chatLandingPrimaryMusicPreview}
                playlist={chatLandingMusicPreviews}
                imageRequestHeaders={chatLandingPreviewImageHeaders}
                compact
              />
            </View>
          ) : null}
        </>
      ) : null}
    </>
  );
}
