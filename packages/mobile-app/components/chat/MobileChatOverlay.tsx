import { Platform, Pressable, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { X } from 'lucide-react-native';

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
    onOpenRemoteSurfaceLink,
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
  const shouldRenderHiddenWarmupHost = Platform.OS === 'android';

  if (!isVisible && !shouldRenderHiddenWarmupHost) {
    return null;
  }

  const shouldMountChatWebView = appLifecycleState !== 'background';
  const hasInitialSessionSnapshot =
    (renderedChatTarget.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
    (renderedChatTarget.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0;
  const shouldShowNativeChatLoading = isVisible && !chatReady;
  const overlayContentHeight = chatViewportHeight;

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
            {isVisible ? (
              <Pressable
                accessibilityLabel="Close chat"
                accessibilityRole="button"
                onPress={onCloseChatModal}
                hitSlop={10}
                style={[
                  styles.remoteOverlayBackButton,
                  {
                    position: 'absolute',
                    top: Platform.OS === 'ios' ? 18 : 12,
                    left: 12,
                    zIndex: 20,
                  },
                ]}
              >
                <X size={20} color="#e2e8f0" strokeWidth={2.3} />
              </Pressable>
            ) : null}
            <WebView
              key={`chat-webview-${webViewReloadKey}-${renderedChatTargetKey ?? 'none'}-${chatSource?.html ? 'html' : 'uri'}`}
              ref={chatWebViewRef}
              source={chatSource}
              startInLoadingState={false}
              style={[
                styles.chatWebView,
                isVisible
                  ? {
                      width: chatViewportWidth,
                      height: overlayContentHeight,
                    }
                  : null,
              ]}
              injectedJavaScriptBeforeContentLoaded={webViewBridgeScript}
              injectedJavaScript={'true;'}
              javaScriptEnabled
              domStorageEnabled
              allowsInlineMediaPlayback
              mediaPlaybackRequiresUserAction={false}
              mediaCapturePermissionGrantType="grant"
              sharedCookiesEnabled
              cacheEnabled={false}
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
              onShouldStartLoadWithRequest={request => {
                const url = request?.url ?? '';
                if (!url) {
                  return true;
                }
                if (shouldInterceptWebBackNavigation(url)) {
                  onCloseChatModal();
                  return false;
                }
                if (typeof onOpenRemoteSurfaceLink === 'function') {
                  const intercepted = onOpenRemoteSurfaceLink(url);
                  if (intercepted) {
                    return false;
                  }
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
              onLoadEnd={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                if (webViewRetryTimeoutRef.current) {
                  clearTimeout(webViewRetryTimeoutRef.current);
                  webViewRetryTimeoutRef.current = null;
                }
                if (
                  nativeEvent.loading === false &&
                  renderedChatTargetKey &&
                  typeof nativeEvent.url === 'string' &&
                  nativeEvent.url.length > 0 &&
                  !nativeEvent.url.startsWith('about:blank')
                ) {
                  onSetLoadedChatTargetKey(renderedChatTargetKey);
                  if (!chatSource?.html && !hasInitialSessionSnapshot) {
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

  return overlay;
}
