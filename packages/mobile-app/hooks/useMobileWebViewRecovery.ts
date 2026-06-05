import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { Platform } from 'react-native';

import type { ActiveChatTarget } from '../types/mobileApp';
import { injectSafeMobileJavaScript } from '../utils/mobileInjectedJavaScript';
import { injectMobileWebViewBridgeRepair } from '../utils/mobileWebViewBridgeRepair';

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
  const transientRetryAttemptRef = useRef(0);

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

    const previousOrientation =
      prev.width > 0 && prev.height > 0
        ? prev.width > prev.height
          ? 'landscape'
          : 'portrait'
        : null;
    const nextOrientation = windowWidth > windowHeight ? 'landscape' : 'portrait';
    const orientationChanged =
      previousOrientation !== null && previousOrientation !== nextOrientation;

    // iOS can emit transient viewport-size changes for overlays/menus without a true device rotation.
    // Only force the expensive WebView reflow when the orientation bucket actually flips.
    lastChatViewportRef.current = { width: windowWidth, height: windowHeight };
    if (!orientationChanged) {
      return;
    }

    const js = `
      try {
        if (window.__aglitMobileBridgeApply) window.__aglitMobileBridgeApply();
        var dispatchViewportEvents = function () {
          if (!window.dispatchEvent) return;
          window.dispatchEvent(new Event('resize'));
          window.dispatchEvent(new Event('orientationchange'));
        };
        dispatchViewportEvents();
        setTimeout(dispatchViewportEvents, 80);
        setTimeout(dispatchViewportEvents, 240);
      } catch (e) {}
      true;
    `;
    injectSafeMobileJavaScript(chatWebViewRef.current, 'orientation-reflow', js);
  }, [activeChat?.agentId, activeChat?.sessionId, chatWebViewRef, windowWidth, windowHeight]);

  useEffect(() => {
    transientRetryAttemptRef.current = 0;
    return () => {
      if (webViewRetryTimeoutRef.current) {
        clearTimeout(webViewRetryTimeoutRef.current);
        webViewRetryTimeoutRef.current = null;
      }
    };
  }, [activeChat?.agentId, activeChat?.sessionId, activeChat?.workspaceId]);

  const scheduleWebViewRepair = useCallback(
    (delayMs = 2000) => {
      if (webViewRetryTimeoutRef.current) {
        clearTimeout(webViewRetryTimeoutRef.current);
      }
      const attempt = transientRetryAttemptRef.current;
      const nextDelayMs = delayMs > 2000 ? delayMs : Math.min(12000, 1200 + attempt * 1800);
      transientRetryAttemptRef.current = Math.min(attempt + 1, 6);
      webViewRetryTimeoutRef.current = setTimeout(() => {
        webViewRetryTimeoutRef.current = null;
        injectMobileWebViewBridgeRepair(chatWebViewRef, 'transient-webview-error');
        if (attempt >= 2) {
          setWebViewReloadKey(current => current + 1);
        }
      }, nextDelayMs);
    },
    [chatWebViewRef, setWebViewReloadKey]
  );

  const handleTransientWebViewError = useCallback(
    (statusCode?: number) => {
      if (typeof statusCode !== 'number') {
        scheduleWebViewRepair();
        return;
      }
      // iOS WebView network failures use NSURLErrorDomain negative codes rather than HTTP status
      // codes. These are commonly hit during local remote-surface server restarts and should
      // trigger the same self-healing reload path.
      const transientStatuses = new Set([
        -1001, -1003, -1004, -1005, -1009, 0, 408, 425, 429, 500, 502, 503, 504, 522, 523, 524, 525,
        530,
      ]);
      if (transientStatuses.has(statusCode)) {
        scheduleWebViewRepair();
      }
    },
    [scheduleWebViewRepair]
  );

  return {
    handleTransientWebViewError,
    webViewRetryTimeoutRef,
  };
}
