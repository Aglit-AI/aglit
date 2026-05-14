import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { X } from 'lucide-react-native';

import { OrientationLockModule } from '../../config/mobileAppConstants';
import { parseMobileRemoteSurfaceNavigationTarget } from '../../lib/mobileRemoteRoutes';
import type { ActiveRemoteSurfaceTarget } from '../../types/mobileApp';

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
  const overlayContentHeight = chatViewportHeight;
  const shouldUseLandscapeViewport =
    isComputerSurface && chatViewportWidth > 0 && overlayContentHeight > chatViewportWidth;
  const surfaceViewportWidth = shouldUseLandscapeViewport
    ? overlayContentHeight
    : chatViewportWidth;
  const surfaceViewportHeight = shouldUseLandscapeViewport
    ? chatViewportWidth
    : overlayContentHeight;
  const surfaceViewportTransformStyle = shouldUseLandscapeViewport
    ? {
        position: 'absolute' as const,
        width: surfaceViewportWidth,
        height: surfaceViewportHeight,
        left: (chatViewportWidth - surfaceViewportWidth) / 2,
        top: (overlayContentHeight - surfaceViewportHeight) / 2,
        transform: [{ rotate: '90deg' as const }],
      }
    : {
        width: surfaceViewportWidth,
        height: surfaceViewportHeight,
      };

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

  const activeSurfaceDeviceId = activeRemoteSurface.deviceId?.trim() || '';
  const activeSurfaceMode = activeRemoteSurface.surface;

  const overlay = (
    <View
      style={[
        styles.chatOverlay,
        {
          width: chatViewportWidth,
          height: windowHeight,
        },
      ]}
      pointerEvents="auto"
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
        <Pressable
          accessibilityLabel="Close remote surface"
          accessibilityRole="button"
          onPress={onCloseRemoteSurface}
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
        {remoteSurfaceSource && shouldMountWebView ? (
          <WebView
            key={`remote-surface-webview-${webViewReloadKey}-${remoteSurfaceTargetKey ?? 'none'}`}
            ref={remoteSurfaceWebViewRef}
            source={remoteSurfaceSource}
            startInLoadingState={false}
            style={[styles.chatWebView, surfaceViewportTransformStyle]}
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
              const isTopFrame = request?.isTopFrame !== false;
              if (shouldInterceptWebBackNavigation(url)) {
                return false;
              }
              if (isTopFrame && /^https?:/i.test(url)) {
                const nextTarget = parseMobileRemoteSurfaceNavigationTarget(url);
                if (
                  !nextTarget ||
                  nextTarget.surface !== activeSurfaceMode ||
                  nextTarget.deviceId !== activeSurfaceDeviceId
                ) {
                  console.warn(
                    '[remote-surface] blocked top-frame navigation away from active surface',
                    {
                      activeSurfaceMode,
                      activeSurfaceDeviceId,
                      url,
                    }
                  );
                  return false;
                }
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
        ) : !remoteSurfaceReady ? (
          renderChatLoadingScreen()
        ) : null}
      </View>
    </View>
  );

  return overlay;
}
