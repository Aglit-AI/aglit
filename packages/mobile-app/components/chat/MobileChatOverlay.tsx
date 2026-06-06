import { useEffect, useState } from 'react';
import { Keyboard, Platform, Pressable, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';

type RemoteSurfaceErrorState = {
  title: string;
  message: string;
  statusCode?: number;
};

const buildRemoteSurfaceError = (statusCode?: number): RemoteSurfaceErrorState => {
  if (typeof statusCode === 'number') {
    if (statusCode === -1009) {
      return {
        title: 'Connection unavailable',
        message: 'Check your network connection and try again.',
        statusCode,
      };
    }
    if (statusCode === -1001 || statusCode === 408 || statusCode === 504 || statusCode === 524) {
      return {
        title: 'Computer is slow to respond',
        message: 'The live connection timed out. Try again when the desktop is responsive.',
        statusCode,
      };
    }
    if ([502, 503, 530].includes(statusCode)) {
      return {
        title: 'Computer unavailable',
        message: 'The desktop app or tunnel is not reachable right now.',
        statusCode,
      };
    }
  }
  return {
    title: 'Unable to open computer',
    message: 'The live connection could not be opened.',
    statusCode,
  };
};

const isRemoteErrorDocument = (title: string, bodyText: string): boolean => {
  const combined = `${title}\n${bodyText}`.toLowerCase();
  if (combined.length === 0) {
    return false;
  }
  return [
    'cloudflare',
    'web server is down',
    'bad gateway',
    'gateway timeout',
    'origin is unreachable',
    'host error',
    'tunnel_unreachable',
    'err_connection',
    'this site can',
    '502',
    '503',
    '504',
    '524',
    '530',
  ].some(pattern => combined.includes(pattern));
};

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
    onCloseRemoteSurface,
    onHandleWebViewMessage,
    onHandleTransientWebViewError,
    onOpenRemoteSurfaceRequest,
    onSetLoadedChatTargetKey,
    onSetChatReady,
    webViewRetryTimeoutRef,
    renderChatLoadingScreen,
  } = props;

  const isVisible = Boolean(activeChat);
  const shouldRenderHiddenWarmupHost = Platform.OS !== 'web';
  const isAppActive = appLifecycleState === 'active';
  const isRemoteSurface =
    renderedChatTarget?.surface === 'computer' || renderedChatTarget?.surface === 'terminal';
  const isLandscape = chatViewportWidth > chatViewportHeight;
  const [remoteSurfaceError, setRemoteSurfaceError] = useState<RemoteSurfaceErrorState | null>(
    null
  );
  const [keyboardOverlap, setKeyboardOverlap] = useState(0);

  useEffect(() => {
    if (!isVisible || Platform.OS === 'web') {
      setKeyboardOverlap(0);
      return;
    }

    const updateKeyboardOverlap = (event: any) => {
      const screenY = Number(event?.endCoordinates?.screenY);
      if (!Number.isFinite(screenY)) {
        setKeyboardOverlap(0);
        return;
      }
      setKeyboardOverlap(Math.max(0, windowHeight - screenY));
    };
    const clearKeyboardOverlap = () => {
      setKeyboardOverlap(0);
    };
    const showSubscription = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillChangeFrame' : 'keyboardDidShow',
      updateKeyboardOverlap
    );
    const hideSubscription = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      clearKeyboardOverlap
    );

    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, [isVisible, windowHeight]);

  useEffect(() => {
    setRemoteSurfaceError(null);
  }, [renderedChatTargetKey, webViewReloadKey]);

  if (!renderedChatTarget) {
    return null;
  }

  if (isRemoteSurface && !isVisible) {
    return null;
  }

  if (!isVisible && !shouldRenderHiddenWarmupHost) {
    return null;
  }

  const hasOptimisticSnapshot =
    Boolean(activeChat?.initialSessionSnapshot) &&
    ((activeChat?.initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
      (activeChat?.initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0);
  const shouldShowNativeChatLoading = isVisible && !chatReady && !isRemoteSurface;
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
  const visibleKeyboardOverlap = isVisible ? Math.min(keyboardOverlap, chatViewportHeight - 1) : 0;
  const overlayContentHeight = Math.max(1, chatViewportHeight - visibleKeyboardOverlap);
  const remoteWebViewWidth = chatViewportWidth;
  const remoteWebViewHeight = overlayContentHeight;
  const remoteSurfaceWebViewKey =
    isRemoteSurface && renderedChatTarget
      ? [
          'surface',
          renderedChatTarget.surface ?? 'remote',
          renderedChatTarget.deviceId ?? 'device',
          renderedChatTarget.workspaceId ?? 'workspace',
          renderedChatTarget.urlPath ?? 'path',
        ].join(':')
      : null;
  const webViewKeyTarget = remoteSurfaceWebViewKey ?? renderedChatTargetKey ?? 'none';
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
  const handleTransientLoadFailure = (statusCode?: number) => {
    if (isRemoteSurface) {
      return;
    }
    if (!isAppActive) {
      if (renderedChatTargetKey) {
        onSetLoadedChatTargetKey(renderedChatTargetKey);
      }
      onSetChatReady(true);
      return;
    }
    onHandleTransientWebViewError(statusCode);
  };
  const handleWebViewMessage = (event: any) => {
    try {
      const rawData = event?.nativeEvent?.data;
      const parsed = typeof rawData === 'string' ? JSON.parse(rawData) : null;
      if (parsed?.type === 'webViewDocumentState') {
        const bodyText = typeof parsed.text === 'string' ? parsed.text.trim() : '';
        const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
        if (isRemoteSurface && isRemoteErrorDocument(title, bodyText)) {
          setRemoteSurfaceError(buildRemoteSurfaceError());
          return;
        }
        if (bodyText.length > 0 || title.length > 0 || parsed.hasMainDebug === true) {
          if (isRemoteSurface) {
            setRemoteSurfaceError(null);
            console.log('[remoteSurface] WebView document state:', {
              href: parsed.href ?? null,
              title,
              text: bodyText.slice(0, 160),
              videoState: Array.isArray(parsed.videoState) ? parsed.videoState : [],
              remoteComputerDebug: parsed.remoteComputerDebug ?? null,
              remoteDesktopWebRtcDebug: parsed.remoteDesktopWebRtcDebug ?? null,
            });
          }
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
                height: isRemoteSurface ? chatViewportHeight : windowHeight,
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
              key={`chat-webview-${webViewKeyTarget}-${webViewReloadKey}-${chatSource?.html ? 'html' : 'uri'}`}
              ref={chatWebViewRef}
              source={chatSource}
              startInLoadingState={shouldShowNativeChatLoading}
              renderLoading={shouldShowNativeChatLoading ? renderChatLoadingScreen : undefined}
              style={[
                styles.chatWebView,
                {
                  width: remoteWebViewWidth,
                  height: remoteWebViewHeight,
                },
              ]}
              injectedJavaScriptBeforeContentLoaded={webViewBridgeScript}
              injectedJavaScript={"'true';"}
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
              allowsLinkPreview={false}
              onShouldStartLoadWithRequest={request => {
                const url = request?.url ?? '';
                if (!url) {
                  return true;
                }
                const isExplicitCloseUrl =
                  url === 'aglit-mobile://close-chat' ||
                  url.startsWith('aglit-mobile://close-chat?');
                if (
                  isExplicitCloseUrl &&
                  isRemoteSurface &&
                  shouldInterceptWebBackNavigation(url)
                ) {
                  onCloseRemoteSurface?.();
                  return false;
                }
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
                if (url.startsWith('aglit-mobile://open-remote-surface')) {
                  try {
                    const parsedUrl = new URL(url);
                    const surface = parsedUrl.searchParams.get('surface');
                    if (surface === 'computer' || surface === 'terminal') {
                      onOpenRemoteSurfaceRequest?.(
                        surface,
                        parsedUrl.searchParams.get('deviceId'),
                        {
                          workspaceId: parsedUrl.searchParams.get('workspaceId'),
                          sessionId: parsedUrl.searchParams.get('sessionId'),
                          agentId: parsedUrl.searchParams.get('agentId'),
                        }
                      );
                    }
                  } catch (error) {
                    console.warn('[remoteSurface] Failed to parse native surface URL', error);
                  }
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
                const statusCode =
                  nativeEvent?.code !== undefined ? Number(nativeEvent.code) : undefined;
                if (isRemoteSurface) {
                  setRemoteSurfaceError(buildRemoteSurfaceError(statusCode));
                  console.log('[remoteSurface] WebView error:', {
                    code: statusCode,
                    description: nativeEvent?.description,
                    url: nativeEvent?.url,
                  });
                } else {
                  console.error('WebView error:', nativeEvent);
                }
                handleTransientLoadFailure(statusCode);
                if (renderedChatTargetKey) {
                  onSetLoadedChatTargetKey(renderedChatTargetKey);
                }
                onSetChatReady(true);
              }}
              onHttpError={syntheticEvent => {
                const { nativeEvent } = syntheticEvent;
                const statusCode =
                  nativeEvent?.statusCode !== undefined
                    ? Number(nativeEvent.statusCode)
                    : undefined;
                if (isRemoteSurface) {
                  setRemoteSurfaceError(buildRemoteSurfaceError(statusCode));
                  console.log('[remoteSurface] WebView HTTP error:', {
                    statusCode,
                    url: nativeEvent?.url,
                  });
                } else {
                  console.error('WebView HTTP error:', nativeEvent.statusCode, nativeEvent.url);
                }
                handleTransientLoadFailure(statusCode);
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
            {isRemoteSurface && remoteSurfaceError ? (
              <View style={remoteSurfaceErrorStyles.container}>
                <View style={remoteSurfaceErrorStyles.panel}>
                  <Text style={remoteSurfaceErrorStyles.title}>{remoteSurfaceError.title}</Text>
                  <Text style={remoteSurfaceErrorStyles.message}>{remoteSurfaceError.message}</Text>
                  {typeof remoteSurfaceError.statusCode === 'number' ? (
                    <Text style={remoteSurfaceErrorStyles.detail}>
                      Error {remoteSurfaceError.statusCode}
                    </Text>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Retry computer connection"
                    onPress={() => {
                      setRemoteSurfaceError(null);
                      onHandleTransientWebViewError(remoteSurfaceError.statusCode);
                      chatWebViewRef.current?.reload?.();
                    }}
                    style={remoteSurfaceErrorStyles.button}
                  >
                    <Text style={remoteSurfaceErrorStyles.buttonText}>Retry</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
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

const remoteSurfaceErrorStyles = {
  container: {
    position: 'absolute' as const,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 20,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: '#020617',
    paddingHorizontal: 24,
  },
  panel: {
    width: '100%' as const,
    maxWidth: 420,
    alignItems: 'center' as const,
    gap: 10,
    paddingHorizontal: 20,
    paddingVertical: 22,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
    backgroundColor: 'rgba(15, 23, 42, 0.96)',
  },
  title: {
    color: '#f8fafc',
    fontSize: 17,
    fontWeight: '700' as const,
    textAlign: 'center' as const,
  },
  message: {
    color: '#cbd5e1',
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center' as const,
  },
  detail: {
    color: '#94a3b8',
    fontSize: 11,
  },
  button: {
    marginTop: 6,
    minHeight: 36,
    paddingHorizontal: 18,
    borderRadius: 18,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: '#1d4ed8',
  },
  buttonText: {
    color: '#eff6ff',
    fontSize: 13,
    fontWeight: '700' as const,
  },
};
