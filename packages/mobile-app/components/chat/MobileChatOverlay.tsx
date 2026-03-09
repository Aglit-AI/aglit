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
    chatTransitionStartedAtRef,
    renderChatLoadingScreen,
  } = props;

  if (!renderedChatTarget || !chatSource) {
    return null;
  }

  const isVisible = Boolean(activeChat);
  const shouldMountChatWebView = appLifecycleState === 'active';
  const hasInitialSessionSnapshot =
    (renderedChatTarget.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
    (renderedChatTarget.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0;
  const shouldShowNativeChatLoading = isVisible && !chatReady;

  return (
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
          : styles.chatWarmupHost,
      ]}
      pointerEvents={isVisible ? 'auto' : 'none'}
    >
      <View
        style={[
          styles.chatContent,
          isVisible
            ? {
                width: chatViewportWidth,
                height: chatViewportHeight,
              }
            : null,
        ]}
      >
        {chatSource && shouldMountChatWebView ? (
          <>
            <WebView
              key={`chat-webview-${webViewReloadKey}`}
              ref={chatWebViewRef}
              source={chatSource}
              startInLoadingState={false}
              style={[
                styles.chatWebView,
                isVisible
                  ? {
                      width: chatViewportWidth,
                      height: chatViewportHeight,
                    }
                  : null,
              ]}
              injectedJavaScriptBeforeContentLoaded={webViewBridgeScript}
              injectedJavaScript={webViewBridgeScript}
              javaScriptEnabled
              domStorageEnabled
              allowsInlineMediaPlayback
              mediaPlaybackRequiresUserAction={false}
              mediaCapturePermissionGrantType="grant"
              sharedCookiesEnabled
              scrollEnabled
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
              onLoadStart={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                const transitionElapsedMs =
                  typeof chatTransitionStartedAtRef.current === 'number'
                    ? Date.now() - chatTransitionStartedAtRef.current
                    : null;
                console.log('[chat] WebView load start', {
                  url: nativeEvent.url,
                  targetKey: renderedChatTargetKey,
                  hasInitialSessionSnapshot,
                  transitionElapsedMs,
                });
              }}
              onShouldStartLoadWithRequest={request => {
                const url = request?.url ?? '';
                if (!url) {
                  return true;
                }
                if (shouldInterceptWebBackNavigation(url)) {
                  onCloseChatModal();
                  return false;
                }
                if (url.startsWith('devtools://') || url.startsWith('chrome://')) {
                  console.log('[chatWebView] blocked navigation to unsupported scheme', url);
                  return false;
                }
                if (Platform.OS === 'android' && url.startsWith('intent://')) {
                  console.log('[chatWebView] blocked intent:// navigation', url);
                  return false;
                }
                if (url.startsWith('about:blank')) {
                  return true;
                }
                if (!/^https?:/i.test(url)) {
                  console.log('[chatWebView] allowing custom scheme navigation', url);
                  return true;
                }
                return true;
              }}
              onMessage={onHandleWebViewMessage}
              onError={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                console.error('WebView error:', nativeEvent);
                onHandleTransientWebViewError(
                  nativeEvent?.code ? Number(nativeEvent.code) : undefined
                );
                if (renderedChatTargetKey) {
                  onSetLoadedChatTargetKey(renderedChatTargetKey);
                }
                console.log('[chat] WebView error forcing ready state', {
                  url: nativeEvent?.url,
                  code: nativeEvent?.code,
                });
                onSetChatReady(true);
              }}
              onHttpError={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                console.error('WebView HTTP error:', nativeEvent.statusCode, nativeEvent.url);
                onHandleTransientWebViewError(nativeEvent.statusCode);
                if (renderedChatTargetKey) {
                  onSetLoadedChatTargetKey(renderedChatTargetKey);
                }
                console.log('[chat] WebView HTTP error forcing ready state', {
                  url: nativeEvent?.url,
                  statusCode: nativeEvent?.statusCode,
                });
                onSetChatReady(true);
              }}
              onLoadEnd={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                if (webViewRetryTimeoutRef.current) {
                  clearTimeout(webViewRetryTimeoutRef.current);
                  webViewRetryTimeoutRef.current = null;
                }
                console.log(
                  'WebView loaded:',
                  nativeEvent.url,
                  'success:',
                  nativeEvent.loading === false
                );
                if (
                  nativeEvent.loading === false &&
                  renderedChatTargetKey &&
                  typeof nativeEvent.url === 'string' &&
                  nativeEvent.url.length > 0 &&
                  !nativeEvent.url.startsWith('about:blank')
                ) {
                  const transitionElapsedMs =
                    typeof chatTransitionStartedAtRef.current === 'number'
                      ? Date.now() - chatTransitionStartedAtRef.current
                      : null;
                  console.log('[chat] WebView load end', {
                    url: nativeEvent.url,
                    targetKey: renderedChatTargetKey,
                    hasInitialSessionSnapshot,
                    transitionElapsedMs,
                  });
                  onSetLoadedChatTargetKey(renderedChatTargetKey);
                  if (!hasInitialSessionSnapshot) {
                    onSetChatReady(true);
                  }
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
}
