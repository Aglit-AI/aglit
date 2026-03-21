import { AppState, Platform } from 'react-native';
import { useMemo } from 'react';

export function buildMobileWebViewBridgeScript(params: any): string {
  const {
    currentAccessToken,
    userEmail,
    renderedChatTarget,
    parseCompositeAgentId,
    remoteSessionIdToRestore,
    remoteSessionTokenToRestore,
    remoteSessionCookieResetKey,
    clientInstanceIdToRestore,
    signingKeysToRestore,
    encryptionKeysToRestore,
    derivedAesKeyBase64,
    webGaMeasurementId,
    iosGaMeasurementId,
    androidGaMeasurementId,
  } = params;
    // Inject the access token as a cookie so <img> tags can authenticate
    // The security middleware checks for 'aglit_access_token' cookie
    const tokenToInject = currentAccessToken || '';
    const userEmailToInject = userEmail || '';

    // Remote access API path prefix - required for proper URL prefixing in WebView
    // These globals are checked by detectContext() in chat-api.ts and getRemoteChatApiBase() in config/api.ts
    const remoteApiBasePath = '/remote-access/user/api';
    const analyticsPlatform = Platform.OS === 'android' ? 'android' : 'ios';
    const analyticsMeasurementIds = {
      web: webGaMeasurementId,
      ios: iosGaMeasurementId,
      android: androidGaMeasurementId,
    };
    const analyticsMeasurementId =
      analyticsPlatform === 'android'
        ? analyticsMeasurementIds.android
        : analyticsMeasurementIds.ios;
    const embeddedSnapshotAgentId = renderedChatTarget
      ? parseCompositeAgentId(renderedChatTarget.agentId).agentId
      : null;
    const embeddedSnapshotSessionId = renderedChatTarget?.sessionId ?? null;
    const embeddedSnapshotChatMode =
      renderedChatTarget?.mode === 'voice' || renderedChatTarget?.mode === 'speak'
        ? 'voice'
        : 'text';
    const embeddedInitialSessionSnapshot = renderedChatTarget?.initialSessionSnapshot ?? null;
    const mobileAppState = AppState.currentState;

    return `
(function () {
  const apply = () => {
    // Forward console logs + errors to React Native for easier debugging
    try {
      if (!window.__AGLIT_CONSOLE_PATCHED__) {
        window.__AGLIT_CONSOLE_PATCHED__ = true;
        const safeStringify = value => {
          try {
            if (typeof value === 'string') {
              return value;
            }
            return JSON.stringify(value);
          } catch (error) {
            return String(value);
          }
        };
        const postConsole = (level, args) => {
          try {
            if (level !== 'warn' && level !== 'error') {
              return;
            }
            const message = Array.from(args || [])
              .map(arg => safeStringify(arg))
              .join(' ');
            if (
              message.includes('/remote-desktop/webrtc/sessions/') &&
              message.includes('/events?role=viewer')
            ) {
              return;
            }
            if (message.includes('[VisualLiveStreamWindow] WebRTC event polling failed:')) {
              return;
            }
            const truncatedMessage =
              message.length > 1500 ? message.slice(0, 1500) + '…' : message;
            if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
              window.ReactNativeWebView.postMessage(
                JSON.stringify({ type: 'console', level: level, message: truncatedMessage })
              );
            }
          } catch (error) {
            // swallow
          }
        };
        ['log', 'info', 'warn', 'error', 'debug'].forEach(level => {
          const original = console[level];
          console[level] = function () {
            postConsole(level, arguments);
            if (original) {
              try {
                return original.apply(console, arguments);
              } catch (error) {
                // ignore console failures
              }
            }
          };
        });
        window.addEventListener('error', event => {
          postConsole('error', [
            event && event.message ? event.message : 'window.error',
            event && event.filename ? event.filename : '',
            event && typeof event.lineno === 'number' ? event.lineno : '',
          ]);
        });
        window.addEventListener('unhandledrejection', event => {
          const reason = event && event.reason ? event.reason : 'unhandledrejection';
          postConsole('error', ['unhandledrejection', reason]);
        });
      }
    } catch (error) {
      // swallow
    }

    // Seed the embedded remote chat with the first known session state so the
    // page can render immediately instead of waiting on its initial getChat call.
    try {
      var embeddedSnapshotAgentId = ${JSON.stringify(embeddedSnapshotAgentId)};
      var embeddedSnapshotSessionId = ${JSON.stringify(embeddedSnapshotSessionId)};
      var embeddedSnapshotChatMode = ${JSON.stringify(embeddedSnapshotChatMode)};
      var embeddedInitialSessionSnapshot = ${JSON.stringify(embeddedInitialSessionSnapshot)};
      if (
        embeddedSnapshotAgentId &&
        embeddedSnapshotSessionId &&
        embeddedInitialSessionSnapshot &&
        window.localStorage
      ) {
        var remoteChatCacheKey =
          'aglit:remote-chat-cache:v1:user:' +
          embeddedSnapshotAgentId +
          ':' +
          embeddedSnapshotSessionId;
        var remoteChatCachedState = {
          version: 1,
          scope: 'user',
          savedAt: Date.now(),
          agentId: embeddedSnapshotAgentId,
          sessionId: embeddedSnapshotSessionId,
          chatMode: embeddedSnapshotChatMode,
          agent: null,
          config: null,
          initialSessionSnapshot: embeddedInitialSessionSnapshot,
        };
        window.__AGLIT_EMBEDDED_INITIAL_SESSION_SNAPSHOT__ = embeddedInitialSessionSnapshot;
        window.localStorage.setItem(remoteChatCacheKey, JSON.stringify(remoteChatCachedState));
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-initial-session-snapshot-error', error);
    }

    // Mobile signing bridge: allow WebView to request signatures from native keys.
    try {
        if (!window.__AGLIT_MOBILE_SIGN_REQUEST__) {
          const pending = {};
          let counter = 0;
          window.__AGLIT_MOBILE_SIGN_REQUEST__ = function (payload) {
            return new Promise((resolve, reject) => {
              const id = String(++counter);
            pending[id] = { resolve, reject };
            try {
              const bridge = window.ReactNativeWebView;
              if (!bridge || typeof bridge.postMessage !== 'function') {
                reject(new Error('ReactNativeWebView bridge missing'));
                return;
              }
                bridge.postMessage(
                  JSON.stringify({
                    type: 'signRequest',
                    id,
                    bodyJson: payload && payload.bodyJson ? payload.bodyJson : '{}',
                    nonce: payload && payload.nonce ? payload.nonce : '',
                    dataToSign: payload && payload.dataToSign ? payload.dataToSign : null,
                  })
                );
              } catch (error) {
                reject(error);
              }
            });
          };
          try {
            if (typeof globalThis !== 'undefined') {
              globalThis.__AGLIT_MOBILE_SIGN_REQUEST__ = window.__AGLIT_MOBILE_SIGN_REQUEST__;
            }
          } catch {
            // ignore
          }
          window.__AGLIT_HANDLE_SIGN_RESPONSE__ = function (response) {
            try {
              const entry = pending[response && response.id ? response.id : ''];
              if (!entry) {
              return;
            }
            delete pending[response.id];
            if (response.error) {
              entry.reject(response.error);
            } else {
              entry.resolve(response.signature);
            }
          } catch (error) {
            // swallow
          }
        };
        console.log('[aglit-mobile] Installed signing bridge');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-signing-error', error);
    }

    // Configure remote access API globals (required for proper URL prefixing)
    // Without these, the WebView would use unprefixed paths like /chats/... instead of /remote-access/user/api/chats/...
    try {
      window.__CHAT_MODE__ = 'user'; // Set context mode for proper API routing (user-remote vs desktop)
      window.__REMOTE_CHAT_API_BASE_PATH__ = ${JSON.stringify(remoteApiBasePath)};
      window.__AGLIT_MOBILE_CLIENT__ = true; // Flag for mobile-specific UI adaptations
      window.__AGLIT_MOBILE_APP_STATE__ = ${JSON.stringify(mobileAppState)};
      window.__AGLIT_MOBILE_PLATFORM__ = ${JSON.stringify(analyticsPlatform)};
      window.__AGLIT_ANALYTICS_PLATFORM__ = ${JSON.stringify(analyticsPlatform)};
      window.__AGLIT_ANALYTICS_MEASUREMENT_IDS__ = ${JSON.stringify(analyticsMeasurementIds)};
      window.__AGLIT_ANALYTICS_MEASUREMENT_ID__ = ${JSON.stringify(analyticsMeasurementId)};
      window.__AGLIT_ANALYTICS_FORWARD_ONLY__ = true;
      console.log('[aglit-mobile] Set remote access API base path and chat mode');
    } catch (error) {
      console.warn('aglit-mobile-bridge-globals-error', error);
    }

    // Inject OAuth access token + email for remote user auth headers
    try {
      var accessToken = ${JSON.stringify(tokenToInject)};
      if (accessToken && accessToken.length > 0) {
        var rawAccessToken = accessToken.startsWith('Bearer ') ? accessToken.slice(7) : accessToken;
        window.__AGLIT_REMOTE_USER_TOKEN__ = rawAccessToken;
        console.log('[aglit-mobile] Injected remote user token for auth headers');
      }
      var userEmail = ${JSON.stringify(userEmailToInject)};
      if (userEmail && userEmail.length > 0) {
        window.__AGLIT_REMOTE_USER_EMAIL__ = userEmail;
        try {
          window.localStorage.setItem('aglit.remoteUser.email', userEmail);
        } catch (error) {
          // ignore storage failures
        }
        console.log('[aglit-mobile] Injected remote user email for auth headers');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-remote-user-error', error);
    }

    // Inject signing keys for cross-reinstall authentication restoration
    // These keys are restored from SecureStore and will be imported by RemoteChatPage
    // Signing keys are device-based - no sessionId required
    try {
      var isAndroid = ${JSON.stringify(Platform.OS === 'android')};
      var signingKeys = ${JSON.stringify(signingKeysToRestore)};
      if (signingKeys && signingKeys.privateKeyBase64 && signingKeys.publicKeyBase64) {
        const signingAlgorithm =
          signingKeys.algorithm ?? inferSigningAlgorithm(signingKeys.publicKeyBase64);
        if (!isAndroid) {
          window.__AGLIT_RESTORED_SIGNING_KEYS__ = {
            ...signingKeys,
            algorithm: signingAlgorithm,
          };
          console.log('[aglit-mobile] Injected signing keys');
        } else {
          // On Android, only pass the public key/algorithm to avoid WebView import issues.
          window.__AGLIT_RESTORED_SIGNING_KEYS__ = {
            publicKeyBase64: signingKeys.publicKeyBase64,
            algorithm: signingAlgorithm,
          };
          console.log('[aglit-mobile] Injected signing public key (Android)');
        }
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-signing-keys-error', error);
    }

    // Inject remote session ID separately (for signing header generation)
    try {
      var remoteSessionId = ${JSON.stringify(remoteSessionIdToRestore)};
      if (remoteSessionId) {
        window.__AGLIT_RESTORED_REMOTE_SESSION_ID__ = remoteSessionId;
        console.log('[aglit-mobile] Injected remote session ID:', remoteSessionId.slice(0, 8));
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-session-id-error', error);
    }

    // Inject remote session token (for WebSocket authentication)
    try {
      var remoteSessionToken = ${JSON.stringify(remoteSessionTokenToRestore)};
      if (remoteSessionToken) {
        window.__AGLIT_REMOTE_SESSION_TOKEN__ = remoteSessionToken;
        console.log('[aglit-mobile] Injected remote session token');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-session-token-error', error);
    }

    // Clear stale remote session cookies when we intentionally reset device auth
    try {
      var remoteSessionCookieResetKey = ${JSON.stringify(remoteSessionCookieResetKey)};
      if (remoteSessionCookieResetKey) {
        document.cookie = 'aglit_remote_session=; path=/; Max-Age=0; SameSite=Lax';
        document.cookie = 'aglit_remote_session_token=; path=/; Max-Age=0; SameSite=Lax';
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(
            JSON.stringify({
              type: 'remoteSessionCookiesCleared',
              resetKey: remoteSessionCookieResetKey
            })
          );
        }
        console.log('[aglit-mobile] Cleared remote session cookies');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-remote-session-cookie-error', error);
    }

    // Inject remote client instance ID (device fingerprinting)
    try {
      var remoteClientId = ${JSON.stringify(clientInstanceIdToRestore)};
      if (remoteClientId) {
        window.__AGLIT_REMOTE_CLIENT_ID__ = remoteClientId;
        try {
          window.localStorage.setItem('aglit.remoteSession.clientId', remoteClientId);
        } catch (error) {
          // ignore storage failures
        }
        console.log('[aglit-mobile] Injected remote client ID');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-client-id-error', error);
    }

    // Inject encryption keys for end-to-end encrypted API payloads
    // The WebView uses these to encrypt requests and decrypt responses
    try {
      var encryptionKeys = ${JSON.stringify(encryptionKeysToRestore)};
      var aesKeyBase64 = ${JSON.stringify(derivedAesKeyBase64)};
      // Only require aesKeyBase64 - the WebView's requestEncryption.ts only uses that
      if (aesKeyBase64) {
        window.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = {
          aesKeyBase64: aesKeyBase64,
          publicKeyBase64: encryptionKeys && encryptionKeys.publicKeyBase64
            ? encryptionKeys.publicKeyBase64
            : undefined
        };
        console.log('[aglit-mobile] Injected encryption AES key for WebView');
      } else if (encryptionKeys) {
        console.log('[aglit-mobile] Encryption keys present but AES key not derived yet');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-encryption-keys-error', error);
    }

    // Set access token cookie for image authentication
    // This allows <img> tags to authenticate without JavaScript headers
    try {
      var token = ${JSON.stringify(tokenToInject)};
      if (token && token.length > 0) {
        // Remove 'Bearer ' prefix if present - cookie should be raw token
        var rawToken = token.startsWith('Bearer ') ? token.slice(7) : token;
        // Set cookie with path=/ so it's sent with all requests
        // Use SameSite=Lax for security while allowing same-origin requests
        document.cookie = 'aglit_access_token=' + encodeURIComponent(rawToken) + '; path=/; SameSite=Lax';
        console.log('[aglit-mobile] Set aglit_access_token cookie for image auth');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-cookie-error', error);
    }

    // Signal that the mobile bridge is ready so the WebView app can safely validate sessions.
    try {
      if (!window.__AGLIT_MOBILE_BRIDGE_READY__) {
        window.__AGLIT_MOBILE_BRIDGE_READY__ = true;
        if (typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new Event('aglitMobileBridgeReady'));
        }
        console.log('[aglit-mobile] Mobile bridge ready');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-ready-error', error);
    }

    try {
      let viewport = document.querySelector('meta[name=\"viewport\"]');
      if (!viewport) {
        const parent = document.head || document.documentElement || document.body;
        if (parent) {
          viewport = document.createElement('meta');
          viewport.setAttribute('name', 'viewport');
          parent.appendChild(viewport);
        }
      }
      viewport?.setAttribute(
        'content',
        'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'
      );
      const prevent = event => {
        if (event && typeof event.preventDefault === 'function') {
          event.preventDefault();
        }
      };
      document.addEventListener('gesturestart', prevent, { passive: false });
      document.addEventListener('gesturechange', prevent, { passive: false });
      document.addEventListener('gestureend', prevent, { passive: false });
      document.addEventListener(
        'wheel',
        event => {
          if (event && event.ctrlKey) {
            event.preventDefault();
          }
        },
        { passive: false }
      );
    } catch (error) {
      console.warn('aglit-mobile-bridge-disable-zoom-error', error);
    }

    // iOS WKWebView sometimes fails to reflow vh/vw on rotation inside a WebView.
    // Use a JS-driven viewport unit and apply it to the main chat container.
    try {
      var setVhVar = function () {
        try {
          var w = window.innerWidth;
          var h = window.innerHeight;
          var vh = window.innerHeight * 0.01;
          var vw = window.innerWidth * 0.01;
          document.documentElement && document.documentElement.style.setProperty('--aglit-vh', vh + 'px');
          document.documentElement && document.documentElement.style.setProperty('--aglit-vw', vw + 'px');
          if (
            !window.__aglitLastViewport ||
            window.__aglitLastViewport.w !== w ||
            window.__aglitLastViewport.h !== h
          ) {
            window.__aglitLastViewport = { w: w, h: h };
            console.log('[aglit-mobile] viewport resize', w, h);
          }
        } catch {}
      };

      var ensureViewportStyle = function () {
        try {
          // Only add once - don't remove and recreate to avoid layout thrashing
          if (document.getElementById('aglit-mobile-viewport-style')) {
            return;
          }
          var style = document.createElement('style');
          style.id = 'aglit-mobile-viewport-style';
          // Pin the embedded page to the WebView viewport so rotation cannot leave
          // transparent gaps or stale portrait-sized containers behind.
          style.textContent =
            ':root{--safe-area-inset-top:0px;--safe-area-inset-right:0px;--safe-area-inset-bottom:0px;--safe-area-inset-left:0px;background:#0b1224!important;}' +
            'html,body{width:100%!important;height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:calc(var(--aglit-vh, 1vh) * 100)!important;max-width:100%!important;margin:0!important;padding:0!important;overflow-x:hidden!important;background:#0b1224!important;}' +
            'body{min-width:calc(var(--aglit-vw, 1vw) * 100)!important;}' +
            '.remote-chat-page,.safe-area-container,#root{width:100%!important;height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:calc(var(--aglit-vh, 1vh) * 100)!important;max-width:100%!important;padding:0!important;margin:0!important;background:#0b1224!important;overflow-x:hidden!important;}' +
            '.safe-area-inset-top,.safe-area-inset-bottom,.safe-area-inset-left,.safe-area-inset-right{padding:0!important;}' +
            '.min-h-screen,.h-screen{height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:calc(var(--aglit-vh, 1vh) * 100)!important;}';
          (document.head || document.documentElement)?.appendChild(style);
        } catch {}
      };

      ensureViewportStyle();
      setVhVar();

      if (!window.__aglitViewportHandlersInstalled) {
        window.__aglitViewportHandlersInstalled = true;
        window.addEventListener('resize', setVhVar, { passive: true });
        window.addEventListener(
          'orientationchange',
          function () {
            setTimeout(setVhVar, 50);
            setTimeout(setVhVar, 250);
          },
          { passive: true }
        );
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-viewport-resize-error', error);
    }

    try {
      if (document.documentElement) {
        document.documentElement.style.overflowX = 'hidden';
      }
      if (document.body) {
        document.body.style.overflowX = 'hidden';
        document.body.style.overscrollBehavior = 'contain';
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-overscroll-error', error);
    }

    try {
      if (!window.__aglitAnalyticsForwardInstalled) {
        window.__aglitAnalyticsForwardInstalled = true;
        var forwardAnalyticsEvent = function(detail) {
          try {
            if (!window.ReactNativeWebView || typeof window.ReactNativeWebView.postMessage !== 'function') {
              return;
            }
            if (!detail || typeof detail !== 'object') {
              return;
            }
            window.ReactNativeWebView.postMessage(
              JSON.stringify({
                type: 'analyticsEvent',
                eventName: typeof detail.eventName === 'string' ? detail.eventName : 'unknown',
                params: detail.params && typeof detail.params === 'object' ? detail.params : {},
                timestamp: typeof detail.timestamp === 'number' ? detail.timestamp : Date.now(),
              })
            );
          } catch (forwardError) {
            console.warn('aglit-mobile-bridge-analytics-forward-error', forwardError);
          }
        };
        window.addEventListener('aglit-analytics-event', function(event) {
          forwardAnalyticsEvent(event && event.detail ? event.detail : null);
        });
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-analytics-listener-error', error);
    }

  };

  // Forward WebView console logs to React Native
  if (!window.__aglitConsoleForwarded) {
    window.__aglitConsoleForwarded = true;
    const originalConsole = {
      log: console.log,
      warn: console.warn,
      error: console.error,
      info: console.info,
      debug: console.debug,
    };
    const forwardLog = (level, args) => {
      if (level !== 'warn' && level !== 'error') {
        return;
      }
      try {
        const message = args.map(arg => {
          if (arg === null) return 'null';
          if (arg === undefined) return 'undefined';
          if (arg instanceof Error) {
            return arg.message || arg.name || 'Error';
          }
          if (typeof arg === 'object') {
            try { return JSON.stringify(arg); } catch { return String(arg); }
          }
          return String(arg);
        }).join(' ');
        if (
          message.includes('/remote-desktop/webrtc/sessions/') &&
          message.includes('/events?role=viewer')
        ) {
          return;
        }
        if (message.includes('[VisualLiveStreamWindow] WebRTC event polling failed:')) {
          return;
        }
        const truncatedMessage = message.length > 1500 ? message.slice(0, 1500) + '…' : message;
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify({
            type: 'console',
            level: level,
            message: truncatedMessage,
          }));
        }
      } catch {}
    };
    console.log = (...args) => { originalConsole.log.apply(console, args); forwardLog('log', args); };
    console.warn = (...args) => { originalConsole.warn.apply(console, args); forwardLog('warn', args); };
    console.error = (...args) => { originalConsole.error.apply(console, args); forwardLog('error', args); };
    console.info = (...args) => { originalConsole.info.apply(console, args); forwardLog('info', args); };
    console.debug = (...args) => { originalConsole.debug.apply(console, args); forwardLog('debug', args); };
  }

  // Listen for auth required events from the WebView app and forward to native
  if (!window.__aglitAuthEventListenerInstalled) {
    window.__aglitAuthEventListenerInstalled = true;
    window.addEventListener('remoteSessionAuthRequired', function(event) {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'remoteSessionAuthRequired',
          detail: event.detail || {}
        }));
      }
    });
  }

  if (window.__aglitMobileBridgeInitialized) {
    apply();
    return true;
  }
  window.__aglitMobileBridgeInitialized = true;
  window.__aglitMobileBridgeApply = apply;
  apply();

  if (!window.__aglitMobileBridgeObserver) {
    window.__aglitMobileBridgeObserver = new MutationObserver(() => apply());
    window.__aglitMobileBridgeObserver.observe(document.documentElement, {
      childList: true,
      subtree: true
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  }

  return true;
})();
true;
      `;
}

export function useMobileWebViewBridgeScript(params: any): string {
  return useMemo(() => buildMobileWebViewBridgeScript(params), [params]);
}
