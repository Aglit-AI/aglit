import { MobileNavigationDrawer } from './MobileNavigationDrawer';

export function MobileNavigationDrawerPanel(props: any) {
  const {
    showNavDrawer,
    closeNavDrawer,
    windowWidth,
    isTablet,
    styles,
    showSearchResults,
    chatsLoading,
    chatsError,
    chats,
    chatPreviewImageBySessionId,
    handleChatListEndReached,
    selectedMainSection,
    handleSelectMainSection,
    t,
    searchQuery,
    handleSearchChange,
    clearSearch,
    isSearching,
    isLoadingMoreChats,
    activeSessions,
    resolveConversationPreviewFramePath,
    resolveConversationPreviewParts,
    stripPastedTags,
    firstNonEmptyString,
    formatToolExecutionCount,
    resolveConversationToolExecutionCount,
    formatRelativeTime,
    previewDebug,
    openConversationChat,
    searchResults,
    openTwoFactorDialogForDevice,
    DEVICE_SETUP_REQUIRED,
    DESKTOP_UNREACHABLE,
    CONNECTION_LOST,
  } = props;

  const isTabletDevice = isTablet();
  const drawerWidth = Math.min(windowWidth * (isTabletDevice ? 0.5 : 0.88), isTabletDevice ? 420 : 360);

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
      t={t}
      searchQuery={searchQuery}
      onSearchChange={handleSearchChange}
      onClearSearch={clearSearch}
      isSearching={isSearching}
      isLoadingMoreChats={isLoadingMoreChats}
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
