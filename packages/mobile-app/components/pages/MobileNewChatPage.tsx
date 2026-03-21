import { Text, TouchableOpacity, View } from 'react-native';

import { useMobileChatPageStore } from '../../stores/mobile-chat-page-store';
import { MobileChatLandingComposer } from '../home/MobileChatLandingComposer';
import { MobileNewChatSuggestionsSection } from '../home/MobileNewChatSuggestionsSection';
import { MobileNewChatTitleSection } from '../home/MobileNewChatTitleSection';
import { MobileSelectedComputerFooter } from '../home/MobileSelectedComputerFooter';
import { MobileDesktopStatusBanner } from './MobileDesktopStatusBanner';

export function MobileNewChatPage() {
  const state = useMobileChatPageStore(store => store.pageState);
  if (!state) {
    return null;
  }

  const {
    styles,
    sectionMaxWidth,
    windowHeight,
    chatLandingTitleLabel,
    chatLandingDescription,
    canCycleWorkspaceAgents,
    cycleWorkspaceAgent,
    chatLandingThemeStyles,
    chatLandingDraft,
    setChatLandingDraft,
    selectedChatLandingAgentName,
    chatLandingComposerPlaceholder,
    chatLandingSubmitting,
    openChatLandingAgent,
    handleSubmitChatLanding,
    VoiceIconComponent,
    chatLandingDisplayedSuggestionItems,
    chatLandingPrimaryMusicPreview,
    chatLandingMusicPreviews,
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
    t,
    agentsError,
    chatsError,
    openTwoFactorDialogForDevice,
    CONNECTION_LOST,
    DEVICE_SETUP_REQUIRED,
    DESKTOP_UNREACHABLE,
    hasPersistentComputerFooter,
    currentComputerName,
    canSwitchComputers,
    openWorkspaceComputerPicker,
  } = state;

  const statusReason = agentsError ?? chatsError;
  const showDesktopStatusBanner =
    statusReason === CONNECTION_LOST ||
    statusReason === DEVICE_SETUP_REQUIRED ||
    statusReason === DESKTOP_UNREACHABLE;
  const statusTitle =
    statusReason === CONNECTION_LOST
      ? t('mobile.twoFactor.connectionLost')
      : t('mobile.twoFactor.desktopUnreachable');
  const statusBody =
    statusReason === CONNECTION_LOST
      ? t('mobile.connectionLostTapReconnect')
      : t('mobile.desktopUnavailableTapSetup');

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
      {showDesktopStatusBanner ? (
        <MobileDesktopStatusBanner
          styles={styles}
          title={statusTitle}
          body={statusBody}
          onPress={() => openTwoFactorDialogForDevice(null, { allowAnyDevice: true })}
        />
      ) : null}

      <MobileNewChatTitleSection
        styles={styles}
        chatLandingThemeStyles={chatLandingThemeStyles}
        chatLandingTitleLabel={chatLandingTitleLabel}
        chatLandingDescription={chatLandingDescription}
        canCycleWorkspaceAgents={canCycleWorkspaceAgents}
        cycleWorkspaceAgent={cycleWorkspaceAgent}
      />

      <View style={styles.chatLandingBottomSection}>
        <MobileChatLandingComposer
          styles={styles}
          themeStyles={chatLandingThemeStyles}
          draft={chatLandingDraft}
          onDraftChange={setChatLandingDraft}
          agentName={selectedChatLandingAgentName}
          placeholderText={chatLandingComposerPlaceholder}
          submitting={chatLandingSubmitting}
          onOpenAttachments={() => openChatLandingAgent('text')}
          onOpenVoice={() => openChatLandingAgent('voice')}
          onSubmit={() => {
            void handleSubmitChatLanding();
          }}
          VoiceIconComponent={VoiceIconComponent}
        />

        <MobileNewChatSuggestionsSection
          styles={styles}
          chatLandingDisplayedSuggestionItems={chatLandingDisplayedSuggestionItems}
          chatLandingPreviewImageHeaders={chatLandingPreviewImageHeaders}
          ignoreSuggestionPressUntilRef={ignoreSuggestionPressUntilRef}
          setMainScrollEnabled={setMainScrollEnabled}
          appendChatLandingSuggestionBatch={appendChatLandingSuggestionBatch}
          chatLandingUseWorkspaceTaskRailOnly={chatLandingUseWorkspaceTaskRailOnly}
          chatLandingRefreshingSuggestions={chatLandingRefreshingSuggestions}
          hasActiveChatLandingPersonalizationRun={hasActiveChatLandingPersonalizationRun}
          chatLandingPersonalizeDialogOpen={chatLandingPersonalizeDialogOpen}
          setChatLandingPersonalizeDialogOpen={setChatLandingPersonalizeDialogOpen}
          handleShuffleChatLandingSuggestions={handleShuffleChatLandingSuggestions}
          handlePersonalizeChatLandingSuggestions={handlePersonalizeChatLandingSuggestions}
          chatLandingPrimaryMusicPreview={chatLandingPrimaryMusicPreview}
          chatLandingMusicPreviews={chatLandingMusicPreviews}
        />

        <MobileSelectedComputerFooter
          styles={styles}
          t={t}
          hasPersistentComputerFooter={hasPersistentComputerFooter}
          currentComputerName={currentComputerName}
          canSwitchComputers={canSwitchComputers}
          onSwitchComputers={() => openWorkspaceComputerPicker('computers')}
        />
      </View>
    </View>
  );
}
