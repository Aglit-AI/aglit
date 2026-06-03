import { View } from 'react-native';

import {
  CONNECTION_LOST,
  DESKTOP_UNREACHABLE,
  DEVICE_SETUP_REQUIRED,
} from '../../config/mobileRuntimeConfig';
import { useTypedTranslation } from '../../i18n';
import type { NewChatPageViewState } from '../../stores/mobile-chat-page-store';
import { useStopAllDialogStateStore } from '../../stores/stop-all-dialog-state-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { MobileChatLandingComposer } from '../home/MobileChatLandingComposer';
import { MobileNewChatSuggestionsSection } from '../home/MobileNewChatSuggestionsSection';
import { MobileNewChatTitleSection } from '../home/MobileNewChatTitleSection';
import { VoiceBarsIcon } from '../icons/VoiceBarsIcon';
import { MobileDesktopStatusBanner } from './MobileDesktopStatusBanner';

export function MobileNewChatPage(state: NewChatPageViewState) {
  const { t } = useTypedTranslation();
  const setShowStopAllConfirm = useStopAllDialogStateStore(
    storeState => storeState.setShowStopAllConfirm
  );

  const {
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
    chatLandingEmailTriggerMailboxes,
    showDemoDeviceHint,
    chatLandingComposerPlaceholder,
    chatLandingSubmitting,
    hasActiveChatLandingAgentSession,
    onStopActiveChatLandingAgentSession,
    openChatLandingAgent,
    handleSubmitChatLanding,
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
    agentsError,
    chatsError,
    openTwoFactorDialogForDevice,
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
        selectedChatLandingAgentName={selectedChatLandingAgentName}
        emailTriggerMailboxes={chatLandingEmailTriggerMailboxes}
        showDemoDeviceHint={showDemoDeviceHint}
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
          hasActiveSession={hasActiveChatLandingAgentSession}
          onOpenAttachments={() => openChatLandingAgent('text', { launchIntent: 'attachments' })}
          onOpenVoice={() => openChatLandingAgent('voice', { launchIntent: 'voice_record' })}
          onStopActiveSession={() => {
            onStopActiveChatLandingAgentSession();
            setShowStopAllConfirm(true);
          }}
          onSubmit={() => {
            void handleSubmitChatLanding();
          }}
          VoiceIconComponent={VoiceBarsIcon}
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
      </View>
    </View>
  );
}
