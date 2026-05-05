import { Platform, Text, TouchableOpacity, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { ArrowLeft } from 'lucide-react-native';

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
  const shouldMountChatWebView = appLifecycleState === 'active';
  const isRemoteControlSurface = (renderedChatTarget.surface ?? 'chat') !== 'chat';
  const hasInitialSessionSnapshot =
    (renderedChatTarget.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
    (renderedChatTarget.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0;
  const shouldShowNativeChatLoading = isVisible && !chatReady && !chatSource?.html;
  const overlayContentHeight =
    isVisible && isRemoteControlSurface ? Math.max(chatViewportHeight - 56, 1) : chatViewportHeight;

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
        {isVisible && isRemoteControlSurface ? (
          <View style={styles.remoteOverlayHeader}>
            <TouchableOpacity
              style={styles.remoteOverlayBackButton}
              onPress={onCloseChatModal}
              accessibilityRole="button"
              accessibilityLabel="Back"
            >
              <ArrowLeft size={18} color="#e2e8f0" strokeWidth={2.4} />
            </TouchableOpacity>
            <Text style={styles.remoteOverlayTitle} numberOfLines={1}>
              {renderedChatTarget.title}
            </Text>
            <View style={styles.remoteOverlayHeaderSpacer} />
          </View>
        ) : null}
        {chatSource && shouldMountChatWebView ? (
          <>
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
              onLoadStart={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                console.log('[chat] WebView load start', {
                  url: nativeEvent.url,
                  renderedChatTargetKey,
                  hasHtmlSource: Boolean(chatSource?.html),
                });
              }}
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
                console.log('[chat] WebView load end', {
                  url: nativeEvent.url,
                  loading: nativeEvent.loading,
                  renderedChatTargetKey,
                  hasHtmlSource: Boolean(chatSource?.html),
                });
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
