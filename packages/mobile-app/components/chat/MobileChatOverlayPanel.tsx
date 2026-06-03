import { MobileChatOverlay } from './MobileChatOverlay';

export function MobileChatOverlayPanel(props: any) {
  const {
    renderedChatTarget,
    chatSource,
    pairedChatTarget,
    pairedChatTargetKey,
    pairedChatSource,
    pairedChatWebViewBridgeScript,
    activeChat,
    chatReady,
    appLifecycleState,
    styles,
    chatViewportWidth,
    windowHeight,
    chatViewportHeight,
    webViewReloadKey,
    chatWebViewRef,
    webViewBridgeScript,
    renderedChatTargetKey,
    shouldInterceptWebBackNavigation,
    closeChatModal,
    closeRemoteSurface,
    handleWebViewMessage,
    handleTransientWebViewError,
    openRemoteSurfaceInChatWebView,
    setLoadedChatTargetKey,
    setChatReady,
    webViewRetryTimeoutRef,
    chatTransitionStartedAtRef,
    renderChatLoadingScreen,
  } = props;

  return (
    <MobileChatOverlay
      renderedChatTarget={renderedChatTarget}
      chatSource={chatSource}
      pairedChatTarget={pairedChatTarget}
      pairedChatTargetKey={pairedChatTargetKey}
      pairedChatSource={pairedChatSource}
      pairedChatWebViewBridgeScript={pairedChatWebViewBridgeScript}
      activeChat={activeChat}
      chatReady={chatReady}
      appLifecycleState={appLifecycleState}
      styles={styles}
      chatViewportWidth={chatViewportWidth}
      windowHeight={windowHeight}
      chatViewportHeight={chatViewportHeight}
      webViewReloadKey={webViewReloadKey}
      chatWebViewRef={chatWebViewRef}
      webViewBridgeScript={webViewBridgeScript}
      renderedChatTargetKey={renderedChatTargetKey}
      shouldInterceptWebBackNavigation={shouldInterceptWebBackNavigation}
      onCloseChatModal={closeChatModal}
      onCloseRemoteSurface={closeRemoteSurface}
      onHandleWebViewMessage={handleWebViewMessage}
      onHandleTransientWebViewError={handleTransientWebViewError}
      onOpenRemoteSurfaceRequest={openRemoteSurfaceInChatWebView}
      onSetLoadedChatTargetKey={setLoadedChatTargetKey}
      onSetChatReady={setChatReady}
      webViewRetryTimeoutRef={webViewRetryTimeoutRef}
      chatTransitionStartedAtRef={chatTransitionStartedAtRef}
      renderChatLoadingScreen={renderChatLoadingScreen}
    />
  );
}
