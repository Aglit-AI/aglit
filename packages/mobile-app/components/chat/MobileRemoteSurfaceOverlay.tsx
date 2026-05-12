import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { OrientationLockModule } from '../../config/mobileAppConstants';
import type { ActiveRemoteSurfaceTarget } from '../../types/mobileApp';
import { MobileAppModal } from '../common/MobileAppModal';

type MobileRemoteSurfaceOverlayProps = {
  activeRemoteSurface: ActiveRemoteSurfaceTarget | null;
  remoteSurfaceSource: { uri: string; headers?: Record<string, string> } | null;
  remoteSurfaceReady: boolean;
  appLifecycleState: string;
  styles: any;
  chatViewportWidth: number;
  windowHeight: number;
  chatViewportHeight: number;
  webViewReloadKey: number;
  remoteSurfaceWebViewRef: any;
  remoteSurfaceBridgeScript: string;
  remoteSurfaceTargetKey: string | null;
  shouldInterceptWebBackNavigation: (url: string) => boolean;
  onCloseRemoteSurface: () => void;
  onHandleWebViewMessage: any;
  onHandleTransientWebViewError: (statusCode?: number) => void;
  onSetRemoteSurfaceReady: (ready: boolean) => void;
  webViewRetryTimeoutRef: any;
  renderChatLoadingScreen: () => ReactNode;
};

export function MobileRemoteSurfaceOverlay(props: MobileRemoteSurfaceOverlayProps) {
  const {
    activeRemoteSurface,
    remoteSurfaceSource,
    remoteSurfaceReady,
    appLifecycleState,
    styles,
    chatViewportWidth,
    windowHeight,
    chatViewportHeight,
    webViewReloadKey,
    remoteSurfaceWebViewRef,
    remoteSurfaceBridgeScript,
    remoteSurfaceTargetKey,
    shouldInterceptWebBackNavigation,
    onCloseRemoteSurface,
    onHandleWebViewMessage,
    onHandleTransientWebViewError,
    onSetRemoteSurfaceReady,
    webViewRetryTimeoutRef,
    renderChatLoadingScreen,
  } = props;

  const shouldMountWebView = appLifecycleState !== 'background';
  const isComputerSurface = activeRemoteSurface?.surface === 'computer';
  const overlayContentHeight = isComputerSurface ? '100%' : chatViewportHeight;
  const overlayStyle = isComputerSurface
    ? styles.remoteSurfaceOverlay
    : [
        styles.chatOverlay,
        {
          width: chatViewportWidth,
          height: windowHeight,
        },
      ];
  const contentStyle = isComputerSurface
    ? styles.remoteSurfaceContent
    : [
        styles.chatContent,
        {
          width: chatViewportWidth,
          height: chatViewportHeight,
        },
      ];
  const webViewStyle = isComputerSurface
    ? styles.remoteSurfaceWebView
    : [
        styles.chatWebView,
        {
          width: chatViewportWidth,
          height: overlayContentHeight,
        },
      ];

  useEffect(() => {
    const orientationLockModule = OrientationLockModule;
    if (
      !orientationLockModule ||
      typeof orientationLockModule.lockLandscape !== 'function' ||
      typeof orientationLockModule.unlockAll !== 'function'
    ) {
      return;
    }
    if (!activeRemoteSurface || !isComputerSurface) {
      void orientationLockModule.unlockAll().catch(() => {});
      return;
    }

    void orientationLockModule.lockLandscape().catch(() => {});

    return () => {
      void orientationLockModule.unlockAll().catch(() => {});
    };
  }, [activeRemoteSurface, isComputerSurface]);

  if (!activeRemoteSurface) {
    return null;
  }

  const overlay = (
    <View
      style={overlayStyle}
      pointerEvents="auto"
    >
      <View style={contentStyle}>
        {remoteSurfaceSource && shouldMountWebView ? (
          <>
            <WebView
              key={`remote-surface-webview-${webViewReloadKey}-${remoteSurfaceTargetKey ?? 'none'}`}
              ref={remoteSurfaceWebViewRef}
              source={remoteSurfaceSource}
              startInLoadingState={false}
              style={webViewStyle}
              injectedJavaScriptBeforeContentLoaded={remoteSurfaceBridgeScript}
              injectedJavaScript="true;"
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
              allowUniversalAccessFromFileURLs
              allowFileAccess
              allowFileAccessFromFileURLs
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
                  onCloseRemoteSurface();
                  return false;
                }
                if (url.startsWith('devtools://') || url.startsWith('chrome://')) {
                  return false;
                }
                if (Platform.OS === 'android' && url.startsWith('intent://')) {
                  return false;
                }
                return true;
              }}
              onMessage={onHandleWebViewMessage}
              onError={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                console.error('Remote surface WebView error:', nativeEvent);
                onHandleTransientWebViewError(
                  nativeEvent?.code ? Number(nativeEvent.code) : undefined
                );
              }}
              onHttpError={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                console.error(
                  'Remote surface WebView HTTP error:',
                  nativeEvent.statusCode,
                  nativeEvent.url
                );
                onHandleTransientWebViewError(nativeEvent.statusCode);
              }}
              onLoadProgress={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                if (
                  nativeEvent.progress >= 0.15 &&
                  nativeEvent.url &&
                  !nativeEvent.url.startsWith('about:blank')
                ) {
                  onSetRemoteSurfaceReady(true);
                }
              }}
              onLoadEnd={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                if (webViewRetryTimeoutRef.current) {
                  clearTimeout(webViewRetryTimeoutRef.current);
                  webViewRetryTimeoutRef.current = null;
                }
                if (
                  nativeEvent.loading === false &&
                  typeof nativeEvent.url === 'string' &&
                  nativeEvent.url.length > 0
                ) {
                  onSetRemoteSurfaceReady(true);
                }
              }}
            />
            {!remoteSurfaceReady ? renderChatLoadingScreen() : null}
          </>
        ) : !remoteSurfaceReady ? (
          renderChatLoadingScreen()
        ) : null}
      </View>
    </View>
  );

  if (isComputerSurface) {
    return (
      <MobileAppModal
        visible
        transparent={false}
        animationType="fade"
        landscapeOnly
        onRequestClose={onCloseRemoteSurface}
      >
        <View style={styles.remoteSurfaceModalRoot}>{overlay}</View>
      </MobileAppModal>
    );
  }

  return overlay;
}
