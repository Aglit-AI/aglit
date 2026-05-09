import { useEffect } from 'react';
import { Platform, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { MobileAppModal } from '../common/MobileAppModal';
import { OrientationLockModule } from '../../config/mobileAppConstants';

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
  const shouldMountChatWebView = appLifecycleState !== 'background';
  const isRemoteControlSurface = (renderedChatTarget.surface ?? 'chat') !== 'chat';
  const hasInitialSessionSnapshot =
    (renderedChatTarget.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
    (renderedChatTarget.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0;
  const shouldShowNativeChatLoading =
    isVisible && !isRemoteControlSurface && !chatReady && !chatSource?.html;
  const overlayContentHeight = chatViewportHeight;
  const isComputerSurface = (renderedChatTarget.surface ?? 'chat') === 'computer';

  useEffect(() => {
    if (!OrientationLockModule) {
      return;
    }
    if (!isVisible || !isComputerSurface) {
      void OrientationLockModule.unlockAll().catch(() => {});
      return;
    }

    void OrientationLockModule.lockLandscape().catch(() => {});

    return () => {
      void OrientationLockModule.unlockAll().catch(() => {});
    };
  }, [isComputerSurface, isVisible]);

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
                if (renderedChatTargetKey && !isRemoteControlSurface) {
                  onSetLoadedChatTargetKey(renderedChatTargetKey);
                }
                if (!isRemoteControlSurface) {
                  onSetChatReady(true);
                }
              }}
              onHttpError={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                console.error('WebView HTTP error:', nativeEvent.statusCode, nativeEvent.url);
                onHandleTransientWebViewError(nativeEvent.statusCode);
                if (renderedChatTargetKey) {
                  onSetLoadedChatTargetKey(renderedChatTargetKey);
                }
                if (!isRemoteControlSurface) {
                  onSetChatReady(true);
                }
              }}
              onLoadProgress={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                if (
                  isRemoteControlSurface &&
                  nativeEvent.progress >= 0.15 &&
                  nativeEvent.url &&
                  !nativeEvent.url.startsWith('about:blank')
                ) {
                  onSetChatReady(true);
                }
              }}
              onLoadEnd={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                if (chatWebViewRef.current?.injectJavaScript) {
                  chatWebViewRef.current.injectJavaScript(
                    `(function () { try { if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'webViewOnLoadEndPing' })); } } catch {} return true; })();`
                  );
                  chatWebViewRef.current.injectJavaScript(
                    `(function () { setTimeout(function () { try { if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'webViewDocumentState', hasMainDebug: Boolean(window.__AGLIT_MAIN_DEBUG__), mainDebug: window.__AGLIT_MAIN_DEBUG__ || null, remoteComputerDebug: window.__AGLIT_REMOTE_COMPUTER_DEBUG__ || null, remoteDesktopWebRtcDebug: window.__aglitRemoteDesktopWebRtcDebugState || null, title: document.title || null, text: typeof document.body?.innerText === 'string' ? document.body.innerText.slice(0, 200) : null })); } } catch {} }, 1500); return true; })();`
                  );
                }
                if (webViewRetryTimeoutRef.current) {
                  clearTimeout(webViewRetryTimeoutRef.current);
                  webViewRetryTimeoutRef.current = null;
                }
                if (
                  nativeEvent.loading === false &&
                  renderedChatTargetKey &&
                  typeof nativeEvent.url === 'string' &&
                  nativeEvent.url.length > 0 &&
                  (!nativeEvent.url.startsWith('about:blank') || isRemoteControlSurface)
                ) {
                  onSetLoadedChatTargetKey(renderedChatTargetKey);
                  if (!hasInitialSessionSnapshot || isRemoteControlSurface) {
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

  if (isVisible && isComputerSurface) {
    return (
      <MobileAppModal
        visible
        transparent={false}
        animationType="fade"
        landscapeOnly
        onRequestClose={onCloseChatModal}
      >
        {overlay}
      </MobileAppModal>
    );
  }

  return overlay;
}
