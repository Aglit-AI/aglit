import { Platform, View } from 'react-native';
import { WebView } from 'react-native-webview';

export function MobileChatOverlay(props: any) {
  const {
    renderedChatTarget,
    chatSource,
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
    onCloseChatModal,
    onHandleWebViewMessage,
    onHandleTransientWebViewError,
    onSetLoadedChatTargetKey,
    onSetChatReady,
    webViewRetryTimeoutRef,
    renderChatLoadingScreen,
  } = props;

  if (!renderedChatTarget) {
    return null;
  }

  const isVisible = Boolean(activeChat);
  const shouldRenderHiddenWarmupHost = Platform.OS !== 'web';

  if (!isVisible && !shouldRenderHiddenWarmupHost) {
    return null;
  }

  void appLifecycleState;
  const isRemoteSurface =
    renderedChatTarget?.surface === 'computer' || renderedChatTarget?.surface === 'terminal';
  const hasOptimisticSnapshot =
    Boolean(activeChat?.initialSessionSnapshot) &&
    ((activeChat?.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
      (activeChat?.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0);
  const shouldShowNativeChatLoading =
    isVisible && !chatReady && !isRemoteSurface && !hasOptimisticSnapshot;
  if (__DEV__) {
    console.log('[MobileChatOverlay] render', {
      isVisible,
      isRemoteSurface,
      surface: renderedChatTarget?.surface ?? 'chat',
      hasChatSource: Boolean(chatSource),
      chatReady,
      hasOptimisticSnapshot,
      width: chatViewportWidth,
      height: chatViewportHeight,
    });
  }
  const overlayContentHeight = chatViewportHeight;
  const markChatLoadComplete = (loadedUrl: string | null, options?: { allowUriLoad?: boolean }) => {
    const isHtmlSourceLoad = Boolean(chatSource?.html);
    const hasDocumentUrl = Boolean(loadedUrl && !loadedUrl.startsWith('about:blank'));
    if (
      !renderedChatTargetKey ||
      (!isHtmlSourceLoad && (!options?.allowUriLoad || !hasDocumentUrl))
    ) {
      return;
    }
    onSetLoadedChatTargetKey(renderedChatTargetKey);
    onSetChatReady(true);
  };
  const handleWebViewMessage = (event: any) => {
    try {
      const rawData = event?.nativeEvent?.data;
      const parsed = typeof rawData === 'string' ? JSON.parse(rawData) : null;
      if (parsed?.type === 'webViewDocumentState') {
        const bodyText = typeof parsed.text === 'string' ? parsed.text.trim() : '';
        const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
        if (bodyText.length > 0 || title.length > 0 || parsed.hasMainDebug === true) {
          markChatLoadComplete(event?.nativeEvent?.url ?? 'document-state', {
            allowUriLoad: true,
          });
        }
      }
    } catch {
      // Non-JSON bridge messages are handled by the shared WebView bridge below.
    }
    onHandleWebViewMessage(event);
  };
  const overlay = (
    <View
      style={[
        isVisible
          ? [
              styles.chatOverlay,
              {
                width: chatViewportWidth,
                height: windowHeight,
              },
            ]
          : [
              styles.chatWarmupHost,
              {
                width: chatViewportWidth,
                height: chatViewportHeight,
              },
            ],
      ]}
      pointerEvents={isVisible ? 'auto' : 'none'}
    >
      <View
        style={[
          styles.chatContent,
          {
            width: chatViewportWidth,
            height: chatViewportHeight,
          },
        ]}
      >
        {chatSource ? (
          <>
            <WebView
              key={`chat-webview-${webViewReloadKey}-${renderedChatTargetKey ?? 'none'}-${chatSource?.html ? 'html' : 'uri'}`}
              ref={chatWebViewRef}
              source={chatSource}
              startInLoadingState={false}
              style={[
                styles.chatWebView,
                {
                  width: chatViewportWidth,
                  height: overlayContentHeight,
                },
              ]}
              injectedJavaScriptBeforeContentLoaded={webViewBridgeScript}
              injectedJavaScript={'true;'}
              javaScriptEnabled
              domStorageEnabled
              allowsInlineMediaPlayback
              mediaPlaybackRequiresUserAction={false}
              mediaCapturePermissionGrantType="grant"
              sharedCookiesEnabled
              cacheEnabled={!isRemoteSurface}
              scrollEnabled={!isRemoteSurface}
              nestedScrollEnabled={!isRemoteSurface}
              bounces={false}
              originWhitelist={['https://*', 'http://*', 'blob:*', 'about:blank']}
              allowUniversalAccessFromFileURLs={true}
              allowFileAccess={true}
              allowFileAccessFromFileURLs={true}
              mixedContentMode="always"
              setSupportMultipleWindows={false}
              overScrollMode="never"
              contentInsetAdjustmentBehavior="never"
              automaticallyAdjustContentInsets={false}
              showsHorizontalScrollIndicator={false}
              showsVerticalScrollIndicator={false}
              textZoom={100}
              pullToRefreshEnabled={false}
              allowsBackForwardNavigationGestures={false}
              onShouldStartLoadWithRequest={request => {
                const url = request?.url ?? '';
                if (!url) {
                  return true;
                }
                const isExplicitCloseUrl =
                  url === 'aglit-mobile://close-chat' ||
                  url.startsWith('aglit-mobile://close-chat?');
                if (
                  (isExplicitCloseUrl || !isRemoteSurface) &&
                  shouldInterceptWebBackNavigation(url)
                ) {
                  onCloseChatModal();
                  return false;
                }
                if (url.startsWith('devtools://') || url.startsWith('chrome://')) {
                  return false;
                }
                if (Platform.OS === 'android' && url.startsWith('intent://')) {
                  return false;
                }
                if (url.startsWith('about:blank')) {
                  return true;
                }
                if (!/^https?:/i.test(url)) {
                  return true;
                }
                return true;
              }}
              onMessage={handleWebViewMessage}
              onError={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                console.error('WebView error:', nativeEvent);
                onHandleTransientWebViewError(
                  nativeEvent?.code ? Number(nativeEvent.code) : undefined
                );
                if (renderedChatTargetKey) {
                  onSetLoadedChatTargetKey(renderedChatTargetKey);
                }
                onSetChatReady(true);
              }}
              onHttpError={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                console.error('WebView HTTP error:', nativeEvent.statusCode, nativeEvent.url);
                onHandleTransientWebViewError(nativeEvent.statusCode);
                if (renderedChatTargetKey) {
                  onSetLoadedChatTargetKey(renderedChatTargetKey);
                }
                onSetChatReady(true);
              }}
              onLoad={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                const loadedUrl =
                  typeof nativeEvent.url === 'string' && nativeEvent.url.length > 0
                    ? nativeEvent.url
                    : null;
                markChatLoadComplete(loadedUrl, {
                  allowUriLoad: false,
                });
              }}
              onLoadEnd={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                if (webViewRetryTimeoutRef.current) {
                  clearTimeout(webViewRetryTimeoutRef.current);
                  webViewRetryTimeoutRef.current = null;
                }
                const didFinishLoading = nativeEvent.loading !== true;
                const loadedUrl =
                  typeof nativeEvent.url === 'string' && nativeEvent.url.length > 0
                    ? nativeEvent.url
                    : null;
                if (didFinishLoading) {
                  markChatLoadComplete(loadedUrl, {
                    allowUriLoad: false,
                  });
                }
              }}
            />
            {shouldShowNativeChatLoading ? renderChatLoadingScreen() : null}
          </>
        ) : shouldShowNativeChatLoading ? (
          renderChatLoadingScreen()
        ) : null}
      </View>
    </View>
  );

  return overlay;
}
