import { Dimensions, PixelRatio, useWindowDimensions } from 'react-native';

import {
  CONNECTION_LOST,
  DESKTOP_UNREACHABLE,
  DEVICE_SETUP_REQUIRED,
} from '../../config/mobileRuntimeConfig';
import { useTypedTranslation } from '../../i18n';
import {
  firstNonEmptyString,
  formatRelativeTime,
  formatToolExecutionCount,
  resolveConversationToolExecutionCount,
  stripPastedTags,
} from '../../lib/mobileAppHelpers';
import { resolveConversationPreviewParts } from '../../lib/mobilePreviewHelpers';
import { useMobileActiveSessionsStore } from '../../stores/mobile-active-sessions-store';
import { useMobileMainSectionStore } from '../../stores/mobile-main-section-store';
import { useMobileNavDrawerStore } from '../../stores/mobile-nav-drawer-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { MobileNavigationDrawer } from './MobileNavigationDrawer';

const isTablet = () => {
  const { width, height } = Dimensions.get('window');
  const screenDiagonalInches = Math.sqrt(width * width + height * height) / PixelRatio.get() / 160;
  return screenDiagonalInches >= 7;
};

export function MobileNavigationDrawerPanel(props: any) {
  const { t } = useTypedTranslation();
  const { width: windowWidth } = useWindowDimensions();
  const showNavDrawer = useMobileNavDrawerStore(state => state.showNavDrawer);
  const selectedMainSection = useMobileMainSectionStore(state => state.selectedMainSection);
  const activeSessions = useMobileActiveSessionsStore(state => state.activeSessions);
  const {
    closeNavDrawer,
    showSearchResults,
    chatsLoading,
    chatsError,
    chats,
    chatPreviewImageBySessionId,
    handleChatListEndReached,
    handleSelectMainSection,
    onOpenComputer,
    onOpenTerminal,
    searchQuery,
    handleSearchChange,
    clearSearch,
    isSearching,
    isLoadingMoreChats,
    activeRemoteDeviceShared,
    remoteControlsDisabled,
    resolveConversationPreviewFramePath,
    previewDebug,
    openConversationChat,
    searchResults,
    openTwoFactorDialogForDevice,
  } = props;

  const isTabletDevice = isTablet();
  const drawerWidth = Math.min(
    windowWidth * (isTabletDevice ? 0.5 : 0.88),
    isTabletDevice ? 420 : 360
  );

  return (
    <MobileNavigationDrawer
      visible={showNavDrawer}
      onClose={closeNavDrawer}
      drawerWidth={drawerWidth}
      styles={styles}
      showSearchResults={showSearchResults}
      chatsLoading={chatsLoading}
      chatsError={chatsError}
      chats={chats}
      chatPreviewImageBySessionId={chatPreviewImageBySessionId}
      onEndReached={handleChatListEndReached}
      selectedMainSection={selectedMainSection}
      onSelectMainSection={handleSelectMainSection}
      onOpenComputer={onOpenComputer}
      onOpenTerminal={onOpenTerminal}
      t={t}
      searchQuery={searchQuery}
      onSearchChange={handleSearchChange}
      onClearSearch={clearSearch}
      isSearching={isSearching}
      isLoadingMoreChats={isLoadingMoreChats}
      activeRemoteDeviceShared={activeRemoteDeviceShared}
      remoteControlsDisabled={remoteControlsDisabled}
      activeSessions={activeSessions}
      resolveConversationPreviewFramePath={resolveConversationPreviewFramePath}
      resolveConversationPreviewParts={resolveConversationPreviewParts}
      stripPastedTags={stripPastedTags}
      firstNonEmptyString={firstNonEmptyString}
      formatToolExecutionCount={formatToolExecutionCount}
      resolveConversationToolExecutionCount={resolveConversationToolExecutionCount}
      formatRelativeTime={formatRelativeTime}
      previewDebug={previewDebug}
      onOpenConversationChat={openConversationChat}
      searchResults={searchResults}
      onOpenSearchResult={(result: any) => {
        const lastActivityValue =
          typeof result.lastActivity === 'string'
            ? result.lastActivity
            : new Date(result.lastActivity as any).toISOString();
        const summary = {
          id: result.sessionId,
          agentId: result.agentId,
          agentName: result.agentId,
          title: result.title,
          lastActivity: lastActivityValue,
          messageCount: 0,
          preview: stripPastedTags(result.snippet.replace(/<\/?mark>/g, '')),
          toolExecutionCount: 0,
          hasErrors: false,
        };
        openConversationChat(summary, 'search');
        clearSearch();
      }}
      onReconnect={() => {
        if (
          chatsError === DEVICE_SETUP_REQUIRED ||
          chatsError === DESKTOP_UNREACHABLE ||
          chatsError === CONNECTION_LOST
        ) {
          openTwoFactorDialogForDevice(null, { allowAnyDevice: true });
        }
      }}
      deviceSetupRequiredReason={DEVICE_SETUP_REQUIRED}
      desktopUnreachableReason={DESKTOP_UNREACHABLE}
      connectionLostReason={CONNECTION_LOST}
    />
  );
}
