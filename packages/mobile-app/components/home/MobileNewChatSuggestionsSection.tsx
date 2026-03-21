import { View } from 'react-native';

import type { NewChatPageViewState } from '../../hooks/pages/useNewChatPageStore';
import { ChatLandingSuggestionControls } from './ChatLandingSuggestionControls';
import { MobileChatLandingSuggestionRail } from './MobileChatLandingSuggestionRail';
import { MobileHomeMusicPlayer } from './MobileHomeMusicPlayer';

type MobileNewChatSuggestionsSectionProps = Pick<
  NewChatPageViewState,
  | 'styles'
  | 'chatLandingDisplayedSuggestionItems'
  | 'chatLandingPreviewImageHeaders'
  | 'ignoreSuggestionPressUntilRef'
  | 'setMainScrollEnabled'
  | 'appendChatLandingSuggestionBatch'
  | 'chatLandingUseWorkspaceTaskRailOnly'
  | 'chatLandingRefreshingSuggestions'
  | 'hasActiveChatLandingPersonalizationRun'
  | 'chatLandingPersonalizeDialogOpen'
  | 'setChatLandingPersonalizeDialogOpen'
  | 'handleShuffleChatLandingSuggestions'
  | 'handlePersonalizeChatLandingSuggestions'
  | 'chatLandingPrimaryMusicPreview'
  | 'chatLandingMusicPreviews'
>;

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
