import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { Platform } from 'react-native';

import type { ActiveChatTarget } from '../types/mobileApp';

type UseMobileWebViewRecoveryProps = {
  activeChat: ActiveChatTarget | null;
  chatWebViewRef: MutableRefObject<any>;
  windowWidth: number;
  windowHeight: number;
  setWebViewReloadKey: (value: number | ((current: number) => number)) => void;
};

export function useMobileWebViewRecovery(props: UseMobileWebViewRecoveryProps) {
  const { activeChat, chatWebViewRef, windowWidth, windowHeight, setWebViewReloadKey } = props;
  const webViewRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastChatViewportRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });

  // Force a WebView reflow on device rotation (iOS can get "stuck" in portrait layout).
  useEffect(() => {
    if (Platform.OS !== 'ios') {
      return;
    }
    if (!activeChat) {
      lastChatViewportRef.current = { width: 0, height: 0 };
      return;
    }

    const prev = lastChatViewportRef.current;
    if (prev.width === windowWidth && prev.height === windowHeight) {
      return;
    }
    lastChatViewportRef.current = { width: windowWidth, height: windowHeight };

    const js = `
      try {
        if (window.__aglitMobileBridgeApply) window.__aglitMobileBridgeApply();
        if (window.dispatchEvent) window.dispatchEvent(new Event('resize'));
      } catch (e) {}
      true;
    `;
    try {
      chatWebViewRef.current &&
        chatWebViewRef.current.injectJavaScript &&
        chatWebViewRef.current.injectJavaScript(js);
    } catch {}
  }, [activeChat?.agentId, activeChat?.sessionId, chatWebViewRef, windowWidth, windowHeight]);

  useEffect(() => {
    return () => {
      if (webViewRetryTimeoutRef.current) {
        clearTimeout(webViewRetryTimeoutRef.current);
        webViewRetryTimeoutRef.current = null;
      }
    };
  }, []);

  const scheduleWebViewReload = useCallback(
    (delayMs = 2000) => {
      if (webViewRetryTimeoutRef.current) {
        clearTimeout(webViewRetryTimeoutRef.current);
      }
      webViewRetryTimeoutRef.current = setTimeout(() => {
        webViewRetryTimeoutRef.current = null;
        setWebViewReloadKey(prev => prev + 1);
      }, delayMs);
    },
    [setWebViewReloadKey]
  );

  const handleTransientWebViewError = useCallback(
    (statusCode?: number) => {
      if (typeof statusCode !== 'number') {
        scheduleWebViewReload();
        return;
      }
      const transientStatuses = new Set([
        0, 408, 425, 429, 500, 502, 503, 504, 522, 523, 524, 525, 530,
      ]);
      if (transientStatuses.has(statusCode)) {
        scheduleWebViewReload();
      }
    },
    [scheduleWebViewReload]
  );

  return {
    handleTransientWebViewError,
    webViewRetryTimeoutRef,
  };
}
