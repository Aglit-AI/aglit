import { AppState, Platform } from 'react-native';
import { useMemo } from 'react';

import { inferSigningAlgorithm } from '../config/mobileAppConstants';

export function buildMobileWebViewBridgeScript(params: any): string {
  const {
    currentAccessToken,
    userEmail,
    publicSessionIdToRestore,
    csrfTokenToRestore,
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
    surfaceMode,
    remoteApiBaseUrl,
    remoteDeviceId,
  } = params;
  // Inject the access token as a cookie so <img> tags can authenticate
  // The security middleware checks for 'aglit_access_token' cookie
  const tokenToInject = currentAccessToken || '';
  const userEmailToInject = userEmail || '';

  const analyticsPlatform = Platform.OS === 'android' ? 'android' : 'ios';
  const analyticsMeasurementIds = {
    web: webGaMeasurementId,
    ios: iosGaMeasurementId,
    android: androidGaMeasurementId,
  };
  const analyticsMeasurementId =
    analyticsPlatform === 'android' ? analyticsMeasurementIds.android : analyticsMeasurementIds.ios;
  const embeddedSnapshotAgentId = renderedChatTarget
    ? parseCompositeAgentId(renderedChatTarget.agentId).agentId
    : null;
  const embeddedWorkspaceId =
    renderedChatTarget && typeof renderedChatTarget.workspaceId === 'string'
      ? renderedChatTarget.workspaceId.trim() || null
      : null;
  const embeddedDeviceId =
    (renderedChatTarget && typeof renderedChatTarget.deviceId === 'string'
      ? renderedChatTarget.deviceId.trim()
      : '') ||
    (typeof remoteDeviceId === 'string' ? remoteDeviceId.trim() : '') ||
    null;
  const embeddedSnapshotSessionId = renderedChatTarget?.sessionId ?? null;
  const embeddedSnapshotChatMode =
    renderedChatTarget?.mode === 'voice' || renderedChatTarget?.mode === 'speak' ? 'voice' : 'text';
  const embeddedInitialSessionSnapshot = renderedChatTarget?.initialSessionSnapshot ?? null;
  const embeddedPendingLaunchMessage =
    typeof renderedChatTarget?.pendingLaunchMessage === 'string'
      ? renderedChatTarget.pendingLaunchMessage.trim() || null
      : null;
  const embeddedLaunchIntent =
    renderedChatTarget?.launchIntent === 'attachments' ||
    renderedChatTarget?.launchIntent === 'voice_record'
      ? renderedChatTarget.launchIntent
      : null;
  const mobileAppState = AppState.currentState;
  const isRemoteControlSurface =
    surfaceMode === 'remote-control' || surfaceMode === 'remote-surface';
  // Remote access API path prefix. Device/workspace chat and surfaces use the device proxy.
  const hasDeviceScopedTarget = Boolean(
    embeddedDeviceId || embeddedWorkspaceId || isRemoteControlSurface
  );
  const remoteApiBasePath = hasDeviceScopedTarget
    ? '/remote-access/api'
    : remoteSessionTokenToRestore || currentAccessToken || publicSessionIdToRestore
      ? '/remote-access/user/api'
      : '/remote-access/public/api';
  const normalizedSigningKeysToRestore =
    signingKeysToRestore && signingKeysToRestore.publicKeyBase64
      ? {
          ...signingKeysToRestore,
          algorithm:
            signingKeysToRestore.algorithm ??
            inferSigningAlgorithm(signingKeysToRestore.publicKeyBase64),
        }
      : signingKeysToRestore;

  return `
(function () {
  var embeddedWorkspaceId = ${JSON.stringify(embeddedWorkspaceId)};
  var embeddedDeviceId = ${JSON.stringify(embeddedDeviceId)};
  var aglitMobileBridgeBootStartedAt =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  var postToNative = function (payload) {
    try {
      if (!window.ReactNativeWebView || typeof window.ReactNativeWebView.postMessage !== 'function') {
        return false;
      }
      window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      return true;
    } catch (error) {
      console.warn('aglit-mobile-bridge-post-error', error);
      return false;
    }
  };
  var apply = function () {
    try {
      var embeddedSnapshotAgentId = ${JSON.stringify(embeddedSnapshotAgentId)};
      var embeddedSnapshotSessionId = ${JSON.stringify(embeddedSnapshotSessionId)};
      var embeddedWorkspaceId = ${JSON.stringify(embeddedWorkspaceId)};
      var embeddedDeviceId = ${JSON.stringify(embeddedDeviceId)};
      var embeddedSnapshotChatMode = ${JSON.stringify(embeddedSnapshotChatMode)};
      var embeddedInitialSessionSnapshot = ${JSON.stringify(embeddedInitialSessionSnapshot)};
      var embeddedPendingLaunchMessage = ${JSON.stringify(embeddedPendingLaunchMessage)};
      var embeddedLaunchIntent = ${JSON.stringify(embeddedLaunchIntent)};
      var embeddedInitialSessionIsPlaceholder =
        !!(
          embeddedInitialSessionSnapshot &&
          embeddedInitialSessionSnapshot.sessionContext &&
          embeddedInitialSessionSnapshot.sessionContext.__aglitPlaceholderSnapshot === true
        );
      if (embeddedDeviceId) {
        window.__AGLIT_REMOTE_DEVICE_ID__ = embeddedDeviceId;
      }
      if (embeddedSnapshotAgentId) {
        window.__AGLIT_EMBEDDED_AGENT_ID__ = embeddedSnapshotAgentId;
        window.__AGLIT_EMBEDDED_CHAT_TARGET__ = {
          agentId: embeddedSnapshotAgentId,
          sessionId: embeddedSnapshotSessionId || null,
          workspaceId: embeddedWorkspaceId || null,
          deviceId: embeddedDeviceId || null,
          mode: embeddedSnapshotChatMode,
        };
      }
      if (
        embeddedSnapshotAgentId &&
        embeddedSnapshotSessionId &&
        embeddedInitialSessionSnapshot
      ) {
        window.__AGLIT_EMBEDDED_INITIAL_SESSION_SNAPSHOT__ = embeddedInitialSessionSnapshot;
        if (!embeddedInitialSessionIsPlaceholder && window.localStorage) {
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
          window.localStorage.setItem(remoteChatCacheKey, JSON.stringify(remoteChatCachedState));
        }
      }
      try {
        if (embeddedLaunchIntent && embeddedSnapshotSessionId) {
          var mobileChatLaunchIntent = {
            type: embeddedLaunchIntent,
            sessionId: embeddedSnapshotSessionId,
            agentId: embeddedSnapshotAgentId || null,
            workspaceId: embeddedWorkspaceId || null,
            deviceId: embeddedDeviceId || null,
            mode: embeddedSnapshotChatMode,
            preserveExamplePhrases: true,
            createdAt: Date.now()
          };
          var dispatchMobileChatLaunchIntent = function () {
            window.__AGLIT_MOBILE_CHAT_LAUNCH_INTENT__ = mobileChatLaunchIntent;
            window.dispatchEvent(new CustomEvent('aglitMobileChatLaunchIntent', {
              detail: mobileChatLaunchIntent
            }));
          };
          dispatchMobileChatLaunchIntent();
          if (document && document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', dispatchMobileChatLaunchIntent, { once: true });
          }
          window.addEventListener('load', dispatchMobileChatLaunchIntent, { once: true });
          setTimeout(dispatchMobileChatLaunchIntent, 250);
          setTimeout(dispatchMobileChatLaunchIntent, 1000);
        }
        if (
          embeddedSnapshotAgentId &&
          embeddedSnapshotSessionId &&
          typeof embeddedPendingLaunchMessage === 'string' &&
          embeddedPendingLaunchMessage.trim().length > 0
        ) {
          var firstUserMessage =
            embeddedPendingLaunchMessage.trim();
          window.__AGLIT_MOBILE_PENDING_NEW_CHAT_LAUNCH__ = {
            sessionId: embeddedSnapshotSessionId,
            agentId: embeddedSnapshotAgentId,
            workspaceId: embeddedWorkspaceId || null,
            deviceId: embeddedDeviceId || null,
            message: firstUserMessage,
            createdAt: Date.now()
          };
        }
      } catch (launchError) {
        console.warn('aglit-mobile-bridge-pending-launch-error', launchError);
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-initial-session-snapshot-error', error);
    }

    // Mobile signing bridge: allow WebView to request signatures from native keys.
    try {
        if (!window.__AGLIT_MOBILE_SIGN_REQUEST__) {
          var pending = {};
          var counter = 0;
          var signRequestTimeoutMs = 5000;
          window.__AGLIT_MOBILE_SIGN_REQUEST__ = function (payload) {
            return new Promise(function(resolve, reject) {
              var id = String(++counter);
              var timeoutId = window.setTimeout(function () {
                var entry = pending[id];
                if (!entry) {
                  return;
                }
                delete pending[id];
                entry.reject(new Error('Mobile signing bridge timed out'));
              }, signRequestTimeoutMs);
              pending[id] = { resolve, reject, timeoutId: timeoutId };
              try {
                var bridge = window.ReactNativeWebView;
                if (!bridge || typeof bridge.postMessage !== 'function') {
                  window.clearTimeout(timeoutId);
                  delete pending[id];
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
                window.clearTimeout(timeoutId);
                delete pending[id];
                reject(error);
              }
            });
          };
          try {
            if (typeof globalThis !== 'undefined') {
              globalThis.__AGLIT_MOBILE_SIGN_REQUEST__ = window.__AGLIT_MOBILE_SIGN_REQUEST__;
            }
          } catch (globalAssignError) {
            // ignore
          }
          window.__AGLIT_HANDLE_SIGN_RESPONSE__ = function (response) {
            try {
              var entry = pending[response && response.id ? response.id : ''];
              if (!entry) {
                return;
              }
              window.clearTimeout(entry.timeoutId);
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
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-signing-error', error);
    }

    // Native voice transport bridge. The WebView voice runtime computes the signed
    // WebSocket URL and config, then native owns mic capture/playback so voice can
    // survive app backgrounding and lock-screen transitions.
    try {
      if (!window.__AGLIT_NATIVE_VOICE_TRANSPORT__) {
        var nativeVoicePending = {};
        var nativeVoiceCounter = 0;
        window.__AGLIT_NATIVE_VOICE_TRANSPORT__ = {
          isAvailable: true,
          start: function(payload) {
            return new Promise(function(resolve, reject) {
              var id = String(++nativeVoiceCounter);
              nativeVoicePending[id] = { resolve: resolve, reject: reject };
              try {
                var bridge = window.ReactNativeWebView;
                if (!bridge || typeof bridge.postMessage !== 'function') {
                  delete nativeVoicePending[id];
                  reject(new Error('ReactNativeWebView bridge missing'));
                  return;
                }
                bridge.postMessage(
                  JSON.stringify({
                    type: 'nativeVoiceTransportStart',
                    id: id,
                    payload: payload || {}
                  })
                );
              } catch (error) {
                delete nativeVoicePending[id];
                reject(error);
              }
            });
          },
          stop: function() {
            return new Promise(function(resolve, reject) {
              var id = String(++nativeVoiceCounter);
              nativeVoicePending[id] = { resolve: resolve, reject: reject };
              try {
                var bridge = window.ReactNativeWebView;
                if (!bridge || typeof bridge.postMessage !== 'function') {
                  delete nativeVoicePending[id];
                  reject(new Error('ReactNativeWebView bridge missing'));
                  return;
                }
                bridge.postMessage(
                  JSON.stringify({
                    type: 'nativeVoiceTransportStop',
                    id: id
                  })
                );
              } catch (error) {
                delete nativeVoicePending[id];
                reject(error);
              }
            });
          },
          sendMessage: function(messageJson) {
            try {
              var bridge = window.ReactNativeWebView;
              if (!bridge || typeof bridge.postMessage !== 'function') {
                return false;
              }
              bridge.postMessage(
                JSON.stringify({
                  type: 'nativeVoiceTransportSendMessage',
                  messageJson: String(messageJson || '{}')
                })
              );
              return true;
            } catch (error) {
              return false;
            }
          }
        };
        window.__AGLIT_HANDLE_NATIVE_VOICE_TRANSPORT_RESPONSE__ = function(response) {
          try {
            var id = response && response.id ? String(response.id) : '';
            var entry = nativeVoicePending[id];
            if (!entry) {
              return;
            }
            delete nativeVoicePending[id];
            if (response && response.error) {
              entry.reject(new Error(String(response.error)));
            } else {
              entry.resolve(response ? response.result : null);
            }
          } catch (error) {
            // ignore
          }
        };
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-native-voice-error', error);
    }

    // Configure remote access API globals (required for proper URL prefixing)
    // Without these, the WebView would use unprefixed paths like /chats/... instead of /remote-access/api/chats/...
    try {
      window.__CHAT_MODE__ = 'user'; // Set context mode for proper API routing (user-remote vs desktop)
      var remoteApiBaseUrl = ${JSON.stringify(remoteApiBaseUrl || null)};
      if (remoteApiBaseUrl && typeof remoteApiBaseUrl === 'string') {
        window.__API_BASE_URL__ = remoteApiBaseUrl;
      }
      window.__REMOTE_RUNTIME_API_BASE_PATH__ = ${JSON.stringify(remoteApiBasePath)};
      window.__REMOTE_CHAT_BASE_PATH__ = '/remote-access';
      window.__REMOTE_RUNTIME__ = {
        enabled: true,
        workspaceId: embeddedWorkspaceId || null,
        apiBasePath: ${JSON.stringify(remoteApiBasePath)},
        pageBasePath: '/remote-access',
        authReady: Boolean(${JSON.stringify(remoteSessionTokenToRestore)})
      };
      window.__REMOTE_CHAT_API_BASE_PATH__ = ${JSON.stringify(remoteApiBasePath)};
      window.__AGLIT_MOBILE_CLIENT__ = true; // Flag for mobile-specific UI adaptations
      window.__AGLIT_MOBILE_APP_STATE__ = ${JSON.stringify(mobileAppState)};
      window.__AGLIT_MOBILE_PLATFORM__ = ${JSON.stringify(analyticsPlatform)};
      window.__AGLIT_ANALYTICS_PLATFORM__ = ${JSON.stringify(analyticsPlatform)};
      window.__AGLIT_ANALYTICS_MEASUREMENT_IDS__ = ${JSON.stringify(analyticsMeasurementIds)};
      window.__AGLIT_ANALYTICS_MEASUREMENT_ID__ = ${JSON.stringify(analyticsMeasurementId)};
      window.__AGLIT_ANALYTICS_FORWARD_ONLY__ = true;
      if (document.documentElement && document.documentElement.classList) {
        document.documentElement.classList.add('aglit-mobile-webview-embed');
      }
      if (document.body && document.body.classList) {
        document.body.classList.add('aglit-mobile-webview-embed');
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-globals-error', error);
    }

    // Inject OAuth access token + email for remote user auth headers
    try {
      var publicSessionId = ${JSON.stringify(publicSessionIdToRestore)};
      var csrfToken = ${JSON.stringify(csrfTokenToRestore)};
      if (publicSessionId && publicSessionId.length > 0) {
        document.cookie = 'aglit_session_id=' + encodeURIComponent(publicSessionId) + '; path=/; SameSite=Lax';
        document.cookie = 'aglit_public_chat_session=' + encodeURIComponent(publicSessionId) + '; path=/; SameSite=Lax';
      }
      if (csrfToken && csrfToken.length > 0) {
        document.cookie = 'aglit_csrf_token=' + encodeURIComponent(csrfToken) + '; path=/; SameSite=Lax';
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-public-session-cookie-error', error);
    }

    try {
      var accessToken = ${JSON.stringify(tokenToInject)};
      if (accessToken && accessToken.length > 0) {
        var rawAccessToken = accessToken.startsWith('Bearer ') ? accessToken.slice(7) : accessToken;
        window.__AGLIT_REMOTE_USER_TOKEN__ = rawAccessToken;
      }
      var userEmail = ${JSON.stringify(userEmailToInject)};
      if (userEmail && userEmail.length > 0) {
        window.__AGLIT_REMOTE_USER_EMAIL__ = userEmail;
        try {
          window.localStorage.setItem('aglit.remoteUser.email', userEmail);
        } catch (error) {
          // ignore storage failures
        }
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-remote-user-error', error);
    }

    // Inject signing keys for cross-reinstall authentication restoration
    // These keys are restored from SecureStore and will be imported by RemoteChatPage
    // Signing keys are device-based - no sessionId required
    try {
      var isAndroid = ${JSON.stringify(Platform.OS === 'android')};
      var signingKeys = ${JSON.stringify(normalizedSigningKeysToRestore)};
      if (signingKeys && signingKeys.privateKeyBase64 && signingKeys.publicKeyBase64) {
        var signingAlgorithm =
          signingKeys.algorithm ||
          (String(signingKeys.publicKeyBase64).indexOf('MIIBIjANBgkq') === 0
            ? 'RSA-SHA256'
            : 'Ed25519');
        if (!isAndroid) {
          window.__AGLIT_RESTORED_SIGNING_KEYS__ = Object.assign({}, signingKeys, {
            algorithm: signingAlgorithm
          });
        } else {
          // On Android, only pass the public key/algorithm to avoid WebView import issues.
          window.__AGLIT_RESTORED_SIGNING_KEYS__ = {
            publicKeyBase64: signingKeys.publicKeyBase64,
            algorithm: signingAlgorithm,
          };
        }
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-signing-keys-error', error);
    }

    // Inject remote session ID separately (for signing header generation)
    try {
      var remoteSessionId = ${JSON.stringify(remoteSessionIdToRestore)};
      if (remoteSessionId) {
        var existingRemoteSessionId = null;
        try {
          existingRemoteSessionId =
            window.__AGLIT_REMOTE_SESSION_ID__ ||
            window.localStorage.getItem('aglit.remoteSession.sessionId');
        } catch (error) {
          existingRemoteSessionId = window.__AGLIT_REMOTE_SESSION_ID__ || null;
        }
        if (existingRemoteSessionId && existingRemoteSessionId !== remoteSessionId) {
          console.warn('aglit-mobile-bridge-replacing-stale-session-id');
        }
        window.__AGLIT_RESTORED_REMOTE_SESSION_ID__ = remoteSessionId;
        window.__AGLIT_REMOTE_SESSION_ID__ = remoteSessionId;
        try {
          window.localStorage.setItem('aglit.remoteSession.sessionId', remoteSessionId);
        } catch (error) {
          // ignore storage failures
        }
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-session-id-error', error);
    }

    // Inject remote session token (for WebSocket authentication)
    try {
      var remoteSessionToken = ${JSON.stringify(remoteSessionTokenToRestore)};
      if (remoteSessionToken) {
        var existingRemoteSessionToken = null;
        try {
          existingRemoteSessionToken =
            window.__AGLIT_REMOTE_SESSION_TOKEN__ ||
            window.localStorage.getItem('aglit.remoteSession.token');
        } catch (error) {
          existingRemoteSessionToken = window.__AGLIT_REMOTE_SESSION_TOKEN__ || null;
        }
        if (existingRemoteSessionToken && existingRemoteSessionToken !== remoteSessionToken) {
          console.warn('aglit-mobile-bridge-replacing-stale-session-token');
        }
        window.__AGLIT_REMOTE_SESSION_TOKEN__ = remoteSessionToken;
        try {
          window.localStorage.setItem('aglit.remoteSession.token', remoteSessionToken);
        } catch (error) {
          // ignore storage failures
        }
        document.cookie =
          'aglit_remote_session=' +
          encodeURIComponent(remoteSessionToken) +
          '; path=/; SameSite=Lax';
        document.cookie =
          'aglit_remote_session_token=' +
          encodeURIComponent(remoteSessionToken) +
          '; path=/; SameSite=Lax';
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
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-client-id-error', error);
    }

    // Inject encryption keys for end-to-end encrypted API payloads
    // The WebView uses these to encrypt requests and decrypt responses
    try {
      var encryptionKeys = ${JSON.stringify(encryptionKeysToRestore)};
      var aesKeyBase64 = ${JSON.stringify(derivedAesKeyBase64)};
      if (
        aesKeyBase64 ||
        (encryptionKeys &&
          typeof encryptionKeys.privateKeyBase64 === 'string' &&
          encryptionKeys.privateKeyBase64.length > 0 &&
          typeof encryptionKeys.serverPublicKeyBase64 === 'string' &&
          encryptionKeys.serverPublicKeyBase64.length > 0)
      ) {
        window.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = {
          aesKeyBase64: aesKeyBase64 || undefined,
          privateKeyBase64: encryptionKeys && encryptionKeys.privateKeyBase64
            ? encryptionKeys.privateKeyBase64
            : undefined,
          serverPublicKeyBase64: encryptionKeys && encryptionKeys.serverPublicKeyBase64
            ? encryptionKeys.serverPublicKeyBase64
            : undefined,
          publicKeyBase64: encryptionKeys && encryptionKeys.publicKeyBase64
            ? encryptionKeys.publicKeyBase64
            : undefined
        };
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
      }
      if (typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('aglitMobileBridgeRuntimeUpdated', {
            detail: { reason: 'initial-auth-material-injected' }
          })
        );
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-ready-error', error);
    }

    // Forward early page/runtime failures back to React Native so startup stalls
    // can be diagnosed from the mobile logs instead of leaving the shell spinner opaque.
    try {
      if (!window.__AGLIT_MOBILE_ERROR_FORWARDING_INSTALLED__) {
        window.__AGLIT_MOBILE_ERROR_FORWARDING_INSTALLED__ = true;
        window.addEventListener('error', function(event) {
          if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
            var errorObject =
              event && event.error && typeof event.error === 'object' ? event.error : null;
            var recentErrors =
              Array.isArray(window.__AGLIT_ERROR_LOG__) ? window.__AGLIT_ERROR_LOG__.slice(-10) : [];
            window.ReactNativeWebView.postMessage(
              JSON.stringify({
                type: 'webViewRuntimeError',
                message: event && event.message ? String(event.message) : 'unknown_error',
                filename: event && event.filename ? String(event.filename) : null,
                lineno: event && typeof event.lineno === 'number' ? event.lineno : null,
                colno: event && typeof event.colno === 'number' ? event.colno : null,
                errorName:
                  errorObject && typeof errorObject.name === 'string' ? String(errorObject.name) : null,
                stack:
                  errorObject && typeof errorObject.stack === 'string'
                    ? String(errorObject.stack)
                    : null,
                recentErrors: recentErrors
              })
            );
          }
        });
        window.addEventListener('unhandledrejection', function(event) {
          var reason =
            typeof event.reason === 'string'
              ? event.reason
              : event.reason && typeof event.reason === 'object' && 'message' in event.reason
                ? String(event.reason.message)
                : String(event.reason);
          if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
            window.ReactNativeWebView.postMessage(
              JSON.stringify({
                type: 'webViewUnhandledRejection',
                reason: reason
              })
            );
          }
        });
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-error-forwarding-error', error);
    }

    try {
      if (document.documentElement) {
        document.documentElement.style.backgroundColor = '#020617';
      }
      if (document.body) {
        document.body.style.backgroundColor = '#020617';
      }
      var viewport = document.querySelector('meta[name=\"viewport\"]');
      if (!viewport) {
        var parent = document.head || document.documentElement || document.body;
        if (parent) {
          viewport = document.createElement('meta');
          viewport.setAttribute('name', 'viewport');
          parent.appendChild(viewport);
        }
      }
      if (viewport) {
        viewport.setAttribute(
          'content',
          'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'
        );
      }
      var prevent = function(event) {
        if (event && typeof event.preventDefault === 'function') {
          event.preventDefault();
        }
      };
      document.addEventListener('gesturestart', prevent, { passive: false });
      document.addEventListener('gesturechange', prevent, { passive: false });
      document.addEventListener('gestureend', prevent, { passive: false });
      document.addEventListener(
        'wheel',
        function(event) {
          if (event && event.ctrlKey) {
            event.preventDefault();
          }
        },
        { passive: false }
      );
    } catch (error) {
      console.warn('aglit-mobile-bridge-disable-zoom-error', error);
    }

    try {
      if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
          window.ReactNativeWebView.postMessage(
            JSON.stringify({
              type: 'mobileBridgeApplied',
              surfaceMode: ${JSON.stringify(surfaceMode)},
              bridgeElapsedMs:
                (typeof performance !== 'undefined' && typeof performance.now === 'function'
                  ? performance.now()
                  : Date.now()) - aglitMobileBridgeBootStartedAt,
              hasRemoteSessionId: Boolean(window.__AGLIT_RESTORED_REMOTE_SESSION_ID__),
              hasRemoteSessionToken: Boolean(window.__AGLIT_REMOTE_SESSION_TOKEN__),
            hasSigningBridge: typeof window.__AGLIT_MOBILE_SIGN_REQUEST__ === 'function',
            hasEncryptionKeys: Boolean(window.__AGLIT_RESTORED_ENCRYPTION_KEYS__),
            workspaceId:
              window.__REMOTE_RUNTIME__ && typeof window.__REMOTE_RUNTIME__.workspaceId === 'string'
                ? window.__REMOTE_RUNTIME__.workspaceId
                : null
          })
        );
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-applied-signal-error', error);
    }

    try {
      var postDocumentState = function() {
        try {
          if (!window.ReactNativeWebView || typeof window.ReactNativeWebView.postMessage !== 'function') {
            return;
          }
          var videoState = [];
          try {
            videoState = Array.prototype.slice.call(document.querySelectorAll('video')).map(function(video) {
              return {
                readyState: video.readyState,
                paused: video.paused,
                currentTime: video.currentTime,
                videoWidth: video.videoWidth,
                videoHeight: video.videoHeight,
                hasSrcObject: Boolean(video.srcObject),
                src: video.currentSrc || video.src || ''
              };
            });
          } catch (videoStateError) {}
          var bodyText =
            document && document.body && typeof document.body.innerText === 'string'
              ? document.body.innerText.trim().slice(0, 500)
              : '';
          window.ReactNativeWebView.postMessage(
            JSON.stringify({
              type: 'webViewDocumentState',
              bridgeElapsedMs:
                (typeof performance !== 'undefined' && typeof performance.now === 'function'
                  ? performance.now()
                  : Date.now()) - aglitMobileBridgeBootStartedAt,
              title: typeof document.title === 'string' ? document.title : '',
              href: typeof window.location.href === 'string' ? window.location.href : '',
              text: bodyText,
              hasMainDebug: Boolean(window.__AGLIT_MAIN_DEBUG__),
              mainDebug: window.__AGLIT_MAIN_DEBUG__ || null,
              remoteAuthDebug: window.__AGLIT_REMOTE_AUTH_DEBUG__ || null,
              remoteTerminalDebug: window.__AGLIT_REMOTE_TERMINAL_DEBUG__ || null,
              remoteComputerDebug: window.__AGLIT_REMOTE_COMPUTER_DEBUG__ || null,
              newChatStreamDebug: window.__AGLIT_NEW_CHAT_STREAM_DEBUG__ || null,
              remoteDesktopWebRtcDebug:
                window.__AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__ ||
                window.__aglitRemoteDesktopWebRtcDebugState ||
                null,
              videoState: videoState,
              visibilityState:
                document && typeof document.visibilityState === 'string'
                  ? document.visibilityState
                  : null,
              isSecureContext: Boolean(window.isSecureContext),
            })
          );
        } catch (postStateError) {
          console.warn('aglit-mobile-bridge-document-state-error', postStateError);
        }
      };
      if (Array.isArray(window.__aglitMobileDocumentStateTimers)) {
        window.__aglitMobileDocumentStateTimers.forEach(function(timerId) {
          try {
            clearTimeout(timerId);
          } catch (timerError) {}
        });
      }
      window.__aglitMobileDocumentStateTimers = [
        setTimeout(postDocumentState, 250),
        setTimeout(postDocumentState, 1000),
        setTimeout(postDocumentState, 3000),
      ];
      if (${JSON.stringify(surfaceMode === 'remote-surface' || surfaceMode === 'remote-control')}) {
        if (window.__aglitMobileRemoteSurfaceDebugPostInterval) {
          try {
            clearInterval(window.__aglitMobileRemoteSurfaceDebugPostInterval);
          } catch (intervalError) {}
          window.__aglitMobileRemoteSurfaceDebugPostInterval = null;
        }
        var remoteSurfaceDebugPostCount = 0;
        var remoteSurfaceDebugPostInterval = setInterval(function() {
          remoteSurfaceDebugPostCount += 1;
          postDocumentState();
          if (remoteSurfaceDebugPostCount >= 20) {
            clearInterval(remoteSurfaceDebugPostInterval);
            if (window.__aglitMobileRemoteSurfaceDebugPostInterval === remoteSurfaceDebugPostInterval) {
              window.__aglitMobileRemoteSurfaceDebugPostInterval = null;
            }
          }
        }, 2000);
        window.__aglitMobileRemoteSurfaceDebugPostInterval = remoteSurfaceDebugPostInterval;
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-document-state-setup-error', error);
    }

    // iOS WKWebView sometimes fails to reflow vh/vw on rotation inside a WebView.
    // Use a JS-driven viewport unit and apply it to the main chat container.
    try {
          var getMobileSurfaceBackground = function () {
            return ${JSON.stringify(isRemoteControlSurface)}
              ? '#020617'
              : 'linear-gradient(180deg, #ffffff 0%, #f8fbff 48%, #eef6ff 100%)';
          };
          var isTextEntryActive = function () {
            try {
              var active = document.activeElement;
              if (!active || !active.matches) {
                return false;
              }
              return active.matches('input, textarea, [contenteditable="true"]');
            } catch (activeError) {
              return false;
            }
          };
          var isDesktopStreamFullscreen = function () {
            try {
              return Boolean(
                document.querySelector('.aglit-new-chat-desktop-frame.is-mobile-stream-expanded') ||
                  document.querySelector(
                    '.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]'
                  ) ||
                  document.querySelector(
                    '.aglit-new-chat-remote-desktop-panel [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]'
                  )
              );
            } catch (fullscreenCheckError) {
              return false;
            }
          };
          var setVhVar = function () {
        try {
          var visualViewport = window.visualViewport || null;
          var keyboardLikelyOpen =
            visualViewport &&
            window.innerHeight > 0 &&
            visualViewport.height > 0 &&
            window.innerHeight - visualViewport.height > 120 &&
            isTextEntryActive();
          var w =
            visualViewport && visualViewport.width > 0 ? visualViewport.width : window.innerWidth;
          var h =
            keyboardLikelyOpen || !visualViewport || visualViewport.height <= 0
              ? window.innerHeight
              : visualViewport.height;
          var fullscreen = isDesktopStreamFullscreen();
          var fullscreenWidth = w;
          var fullscreenHeight = h;
          if (fullscreen) {
            var dimensionCandidates = [
              window.innerWidth,
              window.innerHeight,
              window.outerWidth,
              window.outerHeight,
              visualViewport && visualViewport.width,
              visualViewport && visualViewport.height,
              window.screen && window.screen.width,
              window.screen && window.screen.height,
              window.screen && window.screen.availWidth,
              window.screen && window.screen.availHeight,
            ]
              .map(function (value) {
                return typeof value === 'number' && isFinite(value) && value > 0 ? value : null;
              })
              .filter(Boolean);
            if (dimensionCandidates.length >= 2) {
              fullscreenWidth = Math.max.apply(Math, dimensionCandidates);
              fullscreenHeight = Math.min.apply(Math, dimensionCandidates);
            }
            if (fullscreenWidth < fullscreenHeight) {
              var previousFullscreenWidth = fullscreenWidth;
              fullscreenWidth = fullscreenHeight;
              fullscreenHeight = previousFullscreenWidth;
            }
          }
          var vh = h * 0.01;
          var vw = w * 0.01;
          document.documentElement && document.documentElement.style.setProperty('--aglit-vh', vh + 'px');
          document.documentElement && document.documentElement.style.setProperty('--aglit-vw', vw + 'px');
          document.documentElement &&
            document.documentElement.style.setProperty('--aglit-fullscreen-width', fullscreenWidth + 'px');
          document.documentElement &&
            document.documentElement.style.setProperty('--aglit-fullscreen-height', fullscreenHeight + 'px');
          if (document.documentElement) {
            document.documentElement.setAttribute(
              'data-aglit-mobile-stream-fullscreen',
              fullscreen ? 'true' : 'false'
            );
          }
          if (
            !window.__aglitLastViewport ||
            window.__aglitLastViewport.w !== w ||
            window.__aglitLastViewport.h !== h ||
            window.__aglitLastViewport.fullscreenWidth !== fullscreenWidth ||
            window.__aglitLastViewport.fullscreenHeight !== fullscreenHeight
          ) {
            window.__aglitLastViewport = {
              w: w,
              h: h,
              fullscreenWidth: fullscreenWidth,
              fullscreenHeight: fullscreenHeight,
              fullscreen: fullscreen,
            };
          }
        } catch (setViewportSizeError) {}
      };

      var ensureViewportStyle = function () {
        try {
          // Only add once - don't remove and recreate to avoid layout thrashing
          if (document.getElementById('aglit-mobile-viewport-style')) {
            return;
          }
          var style = document.createElement('style');
          style.id = 'aglit-mobile-viewport-style';
          var mobileSurfaceBackground = getMobileSurfaceBackground();
          // Pin the embedded page to the WebView viewport so rotation cannot leave
          // transparent gaps or stale portrait-sized containers behind.
          style.textContent =
            ':root{--safe-area-inset-top:env(safe-area-inset-top,0px);--safe-area-inset-right:env(safe-area-inset-right,0px);--safe-area-inset-bottom:env(safe-area-inset-bottom,0px);--safe-area-inset-left:env(safe-area-inset-left,0px);' +
            '--aglit-mobile-top-chrome:calc(var(--safe-area-inset-top) + 52px);' +
            '--aglit-mobile-bottom-chrome:calc(var(--safe-area-inset-bottom) + 84px);' +
            '--aglit-mobile-shell-bg:' + mobileSurfaceBackground + ';' +
            '--aglit-mobile-native-touch-callout:none;' +
            '--aglit-mobile-tap-highlight:transparent;' +
            'background:' + mobileSurfaceBackground + '!important;' +
            '}' +
            'html,body{width:100%!important;height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:calc(var(--aglit-vh, 1vh) * 100)!important;max-width:100%!important;margin:0!important;padding:0!important;' +
            'background:' + mobileSurfaceBackground + '!important;' +
            '-webkit-text-size-adjust:100%!important;-webkit-tap-highlight-color:transparent!important;' +
            (${JSON.stringify(isRemoteControlSurface)}
              ? ''
              : 'overflow-x:hidden!important;') +
            '}' +
            'body{min-width:calc(var(--aglit-vw, 1vw) * 100)!important;overscroll-behavior-y:contain!important;-webkit-touch-callout:none!important;}' +
            '.aglit-mobile-webview-embed *{-webkit-tap-highlight-color:transparent;}' +
            '.aglit-mobile-webview-embed button,.aglit-mobile-webview-embed a,.aglit-mobile-webview-embed [role="button"]{touch-action:manipulation;-webkit-user-select:none;user-select:none;}' +
            '.aglit-mobile-webview-embed input,.aglit-mobile-webview-embed textarea,.aglit-mobile-webview-embed [contenteditable="true"]{-webkit-user-select:text!important;user-select:text!important;-webkit-touch-callout:default!important;font-size:16px!important;caret-color:#171717!important;}' +
            '.remote-chat-page,.safe-area-container,#root{width:100%!important;height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:calc(var(--aglit-vh, 1vh) * 100)!important;max-width:100%!important;padding:0!important;margin:0!important;' +
            'background:' + mobileSurfaceBackground + '!important;' +
            (${JSON.stringify(isRemoteControlSurface)}
              ? ''
              : 'overflow-x:hidden!important;') +
            '}' +
            '.safe-area-inset-top,.safe-area-inset-bottom,.safe-area-inset-left,.safe-area-inset-right{padding:0!important;}' +
            '.min-h-screen,.h-screen{height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:calc(var(--aglit-vh, 1vh) * 100)!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-surface{height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:calc(var(--aglit-vh, 1vh) * 100)!important;background:' + mobileSurfaceBackground + '!important;background-attachment:scroll!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-grain{display:none!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-main-shell{height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:0!important;padding:calc(var(--safe-area-inset-top) + 8px) max(12px,var(--safe-area-inset-right)) var(--aglit-mobile-bottom-chrome) max(12px,var(--safe-area-inset-left))!important;background:' + mobileSurfaceBackground + '!important;}' +
            '.aglit-mobile-webview-embed .aglit-remote-workspace-header{position:relative!important;z-index:50!important;flex:0 0 auto;margin:0!important;padding:0!important;min-height:44px!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-main-shell>main{min-height:0!important;padding-top:10px!important;padding-bottom:0!important;overflow:hidden!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame{min-height:0!important;height:100%!important;border-radius:18px!important;overflow:visible!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded){height:auto!important;min-height:0!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) .aglit-new-chat-stream-stage{width:100%!important;height:auto!important;aspect-ratio:16/9!important;min-height:0!important;max-height:min(46vh,330px)!important;border-radius:14px!important;overflow:hidden!important;background:transparent!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) .aglit-new-chat-stream-focused-layout,.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) .aglit-new-chat-stream-primary{height:100%!important;min-height:100%!important;max-height:100%!important;aspect-ratio:auto!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) [data-testid="webrtc-live-stream-player"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) [data-testid="webrtc-live-stream-surface"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) [data-testid="webrtc-live-stream-interactive-container"]{background:transparent!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) [data-aglit-stream-type="desktop"] [data-aglit-remote-stream-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) [data-aglit-stream-type="desktop"] [data-aglit-remote-stream-fallback-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) [data-aglit-stream-type="desktop"] [data-aglit-mobile-remote-stream-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) [data-aglit-stream-type="desktop"] [data-aglit-mobile-remote-stream-fallback-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) [data-aglit-stream-type="desktop"] [data-testid="webrtc-live-stream-video"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.has-mobile-stream:not(.is-mobile-stream-expanded) [data-aglit-stream-type="desktop"] [data-testid="webrtc-live-stream-video-mobile"]{object-fit:contain!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-composer-dock{position:fixed!important;left:0!important;right:0!important;bottom:0!important;z-index:45!important;padding:0 max(4px,var(--safe-area-inset-right)) calc(var(--safe-area-inset-bottom) + 6px) max(4px,var(--safe-area-inset-left))!important;background:linear-gradient(180deg,rgba(2,6,23,0),rgba(2,6,23,0.46) 42%,rgba(2,6,23,0.82))!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-composer-dock>div{max-width:none!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-composer-dock p{display:none!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-composer-dock form,.aglit-mobile-webview-embed .aglit-new-chat-composer-dock [class*="rounded"]{min-height:0!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-composer-input{min-height:64px!important;max-height:88px!important;padding:9px 128px 46px 10px!important;font-size:15px!important;line-height:20px!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-composer-input.pasted-content-input--clamped:empty::before{font-size:15px!important;line-height:20px!important;-webkit-line-clamp:1!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-drawer{border-radius:18px!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-drawer,.aglit-mobile-webview-embed .aglit-new-chat-recents-drawer,.aglit-mobile-webview-embed [data-mobile-scroll],.aglit-mobile-webview-embed [data-radix-scroll-area-viewport]{-webkit-overflow-scrolling:touch!important;overscroll-behavior:contain!important;}' +
            '.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame.is-mobile-stream-expanded) .aglit-new-chat-main-shell,.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) .aglit-new-chat-main-shell{padding:0!important;background:#020617!important;}' +
            '.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame.is-mobile-stream-expanded) .aglit-remote-workspace-header,.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) .aglit-remote-workspace-header{display:none!important;}' +
            'html[data-aglit-mobile-stream-fullscreen="true"],html[data-aglit-mobile-stream-fullscreen="true"] body{width:var(--aglit-fullscreen-width,100vw)!important;max-width:none!important;height:var(--aglit-fullscreen-height,100vh)!important;min-height:var(--aglit-fullscreen-height,100vh)!important;overflow:hidden!important;background:#020617!important;}' +
            '.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame.is-mobile-stream-expanded) .aglit-new-chat-main-shell>main,.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) .aglit-new-chat-main-shell>main{width:var(--aglit-fullscreen-width,100vw)!important;max-width:none!important;height:var(--aglit-fullscreen-height,100vh)!important;min-height:var(--aglit-fullscreen-height,100vh)!important;padding:0!important;overflow:hidden!important;background:#020617!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded,.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) .aglit-new-chat-desktop-frame{position:fixed!important;inset:0 auto auto 0!important;z-index:70!important;width:var(--aglit-fullscreen-width,100vw)!important;max-width:none!important;height:var(--aglit-fullscreen-height,100vh)!important;min-height:var(--aglit-fullscreen-height,100vh)!important;border-radius:0!important;overflow:hidden!important;background:#020617!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded .aglit-new-chat-stream-stage,.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) .aglit-new-chat-stream-stage{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;min-height:100%!important;border-radius:0!important;background:#020617!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded .aglit-new-chat-stream-focused-layout,.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded .aglit-new-chat-stream-primary,.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) .aglit-new-chat-stream-focused-layout,.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) .aglit-new-chat-stream-primary{width:var(--aglit-fullscreen-width,100vw)!important;max-width:none!important;height:var(--aglit-fullscreen-height,100vh)!important;min-height:var(--aglit-fullscreen-height,100vh)!important;border-radius:0!important;background:#020617!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded .aglit-new-chat-composer-dock,.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) .aglit-new-chat-composer-dock{display:none!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-testid="webrtc-live-stream-player"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-testid="webrtc-live-stream-interactive-container"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-testid="webrtc-live-stream-surface"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-testid="webrtc-live-stream-video"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-testid="webrtc-live-stream-video-mobile"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-remote-stream-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-remote-stream-fallback-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-mobile-remote-stream-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-mobile-remote-stream-fallback-media="true"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-testid="webrtc-live-stream-player"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-testid="webrtc-live-stream-interactive-container"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-testid="webrtc-live-stream-surface"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-testid="webrtc-live-stream-video"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-testid="webrtc-live-stream-video-mobile"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-aglit-remote-stream-media="true"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-aglit-remote-stream-fallback-media="true"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-aglit-mobile-remote-stream-media="true"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-aglit-mobile-remote-stream-fallback-media="true"]{width:var(--aglit-fullscreen-width,100vw)!important;max-width:none!important;height:var(--aglit-fullscreen-height,100vh)!important;min-height:var(--aglit-fullscreen-height,100vh)!important;border-radius:0!important;overflow:hidden!important;background:#020617!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-testid="webrtc-live-stream-player"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-testid="webrtc-live-stream-player"]{border-radius:0!important;box-shadow:none!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-testid="webrtc-live-stream-video"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-testid="webrtc-live-stream-video-mobile"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-remote-stream-fallback-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-mobile-remote-stream-fallback-media="true"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-testid="webrtc-live-stream-video"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-testid="webrtc-live-stream-video-mobile"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-aglit-remote-stream-fallback-media="true"],.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) [data-aglit-mobile-remote-stream-fallback-media="true"]{object-fit:cover!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-stream-type="desktop"] [data-aglit-remote-stream-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-stream-type="desktop"] [data-aglit-remote-stream-fallback-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-stream-type="desktop"] [data-aglit-mobile-remote-stream-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-stream-type="desktop"] [data-aglit-mobile-remote-stream-fallback-media="true"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-stream-type="desktop"] [data-testid="webrtc-live-stream-video"],.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded [data-aglit-stream-type="desktop"] [data-testid="webrtc-live-stream-video-mobile"]{object-fit:cover!important;}' +
            '.aglit-mobile-webview-embed .aglit-new-chat-desktop-frame.is-mobile-stream-expanded .aglit-new-chat-mobile-stream-exit{left:max(12px,var(--safe-area-inset-left))!important;right:auto!important;top:max(12px,var(--safe-area-inset-top))!important;z-index:95!important;display:inline-flex!important;}' +
            '.aglit-mobile-webview-embed:has(.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]) .aglit-new-chat-mobile-stream-exit{left:max(12px,var(--safe-area-inset-left))!important;right:auto!important;top:max(12px,var(--safe-area-inset-top))!important;z-index:95!important;display:inline-flex!important;}' +
            (${JSON.stringify(isRemoteControlSurface)}
              ? '[data-testid="webrtc-live-stream-player"],[data-testid="webrtc-live-stream-interactive-container"]{width:100%!important;height:calc(var(--aglit-vh, 1vh) * 100)!important;min-height:0!important;overflow:hidden!important;background:#020617!important;}' +
                'html,body,#root,.remote-chat-page,.safe-area-container,[data-testid="webrtc-live-stream-player"],[data-testid="webrtc-live-stream-interactive-container"],[data-testid="webrtc-live-stream-surface"],[data-testid="webrtc-live-stream-fallback-surface"],[data-testid="webrtc-live-stream-video"],[data-testid="webrtc-live-stream-video-mobile"]{-webkit-user-select:none!important;user-select:none!important;-webkit-user-drag:none!important;-webkit-touch-callout:none!important;-webkit-tap-highlight-color:transparent!important;touch-action:none!important;overscroll-behavior:none!important;}' +
                '[data-testid="webrtc-live-stream-surface"],[data-testid="webrtc-live-stream-fallback-surface"]{width:100%!important;height:100%!important;max-width:100%!important;max-height:100%!important;aspect-ratio:auto!important;overflow:hidden!important;}' +
                '[data-testid="webrtc-live-stream-video"],[data-testid="webrtc-live-stream-video-mobile"]{width:100%!important;height:100%!important;max-width:100%!important;max-height:100%!important;object-fit:contain!important;transform-origin:center!important;}' +
                '[data-testid="webrtc-live-stream-fallback-surface"] img{width:100%!important;height:100%!important;max-width:100%!important;max-height:100%!important;object-fit:contain!important;}'
              : '');
          var styleParent = document.head || document.documentElement;
          if (styleParent) {
            styleParent.appendChild(style);
          }
        } catch (ensureViewportStyleError) {}
      };

      ensureViewportStyle();
      setVhVar();

      if (!window.__aglitViewportHandlersInstalled) {
        window.__aglitViewportHandlersInstalled = true;
        window.addEventListener('resize', setVhVar, { passive: true });
        if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
          window.visualViewport.addEventListener('resize', setVhVar, { passive: true });
          window.visualViewport.addEventListener('scroll', setVhVar, { passive: true });
        }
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
      if (${JSON.stringify(isRemoteControlSurface)} && !window.__aglitRemoteSurfaceTouchGuardsInstalled) {
        window.__aglitRemoteSurfaceTouchGuardsInstalled = true;
        var isRemoteSurfaceEventTarget = function(target) {
          try {
            if (!target || typeof target.closest !== 'function') {
              return false;
            }
            return Boolean(
              target.closest('[data-testid="webrtc-live-stream-player"]') ||
              target.closest('[data-testid="webrtc-live-stream-interactive-container"]') ||
              target.closest('[data-testid="webrtc-live-stream-surface"]') ||
              target.closest('[data-testid="webrtc-live-stream-fallback-surface"]')
            );
          } catch (targetError) {
            return false;
          }
        };
        var suppressRemoteSurfaceCallout = function(event) {
          try {
            if (event && typeof event.preventDefault === 'function') {
              event.preventDefault();
            }
          } catch (preventError) {}
          return false;
        };
        var guardRemoteSurfaceTouch = function(event) {
          try {
            if (!event || !isRemoteSurfaceEventTarget(event.target)) {
              return;
            }
            if (
              event.type === 'touchmove' &&
              event.cancelable !== false &&
              typeof event.preventDefault === 'function'
            ) {
              event.preventDefault();
            }
          } catch (preventError) {}
        };
        var disableRemoteSurfaceDragging = function() {
          try {
            Array.prototype.slice.call(
              document.querySelectorAll(
                '[data-testid="webrtc-live-stream-player"],[data-testid="webrtc-live-stream-interactive-container"],[data-testid="webrtc-live-stream-surface"],[data-testid="webrtc-live-stream-fallback-surface"],[data-testid="webrtc-live-stream-video"],[data-testid="webrtc-live-stream-fallback-surface"] img'
              )
            ).forEach(function(element) {
              try {
                element.setAttribute('draggable', 'false');
              } catch (elementError) {}
            });
          } catch (dragError) {}
        };
        document.addEventListener('contextmenu', suppressRemoteSurfaceCallout, { capture: true, passive: false });
        document.addEventListener('selectstart', suppressRemoteSurfaceCallout, { capture: true, passive: false });
        document.addEventListener('dragstart', suppressRemoteSurfaceCallout, { capture: true, passive: false });
        document.addEventListener('touchstart', guardRemoteSurfaceTouch, { capture: true, passive: true });
        document.addEventListener('touchmove', guardRemoteSurfaceTouch, { capture: true, passive: false });
        document.addEventListener('touchend', guardRemoteSurfaceTouch, { capture: true, passive: true });
        document.addEventListener('pointerdown', guardRemoteSurfaceTouch, { capture: true, passive: true });
        disableRemoteSurfaceDragging();
        setTimeout(disableRemoteSurfaceDragging, 250);
        setTimeout(disableRemoteSurfaceDragging, 1000);
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-touch-guard-error', error);
    }

    try {
      if (document.documentElement && !${JSON.stringify(isRemoteControlSurface)}) {
        document.documentElement.style.overflowX = 'hidden';
      }
      if (document.body) {
        if (!${JSON.stringify(isRemoteControlSurface)}) {
          document.body.style.overflowX = 'hidden';
          document.body.style.overscrollBehavior = 'contain';
        } else {
          document.body.style.overscrollBehavior = 'none';
          document.body.style.touchAction = 'none';
        }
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

  // Listen for auth required events from the WebView app and forward to native
  if (!window.__aglitAuthEventListenerInstalled) {
    window.__aglitAuthEventListenerInstalled = true;
    window.addEventListener('remoteChatReady', function(event) {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        var payload = event && event.detail && typeof event.detail === 'object'
          ? event.detail
          : { type: 'REMOTE_CHAT_READY' };
        if (!payload.type) {
          payload.type = 'REMOTE_CHAT_READY';
        }
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }
    });
    window.addEventListener('remoteSessionAuthRequired', function(event) {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        var detail = event && event.detail && typeof event.detail === 'object' ? event.detail : {};
        var reason = typeof detail.reason === 'string' ? detail.reason : null;
        var canRepairInWebView =
          reason === 'missing_session' ||
          reason === 'invalid_session' ||
          reason === 'expired' ||
          reason === 'revoked' ||
          reason === 'no_encryption_key' ||
          reason === 'e2e_decrypt_failed' ||
          reason === 'client_key_mismatch';
        if (canRepairInWebView && !window.__aglitMobileWebViewRemoteAuthRepairInFlight) {
          var signingKeys = window.__AGLIT_RESTORED_SIGNING_KEYS__;
          var encryptionKeys = window.__AGLIT_RESTORED_ENCRYPTION_KEYS__;
          var deviceId = ${JSON.stringify(embeddedDeviceId)};
          var workspaceId = ${JSON.stringify(embeddedWorkspaceId)};
          var clientInstanceId =
            window.__AGLIT_REMOTE_CLIENT_ID__ ||
            (typeof crypto !== 'undefined' && crypto.randomUUID
              ? crypto.randomUUID()
              : String(Date.now()) + '-' + Math.random().toString(36).slice(2));
          if (
            deviceId &&
            signingKeys &&
            signingKeys.publicKeyBase64 &&
            encryptionKeys &&
            encryptionKeys.publicKeyBase64
          ) {
            window.__aglitMobileWebViewRemoteAuthRepairInFlight = true;
            var authUrl =
              '/remote-access/api/auth?deviceId=' +
              encodeURIComponent(deviceId) +
              (workspaceId ? '&workspaceId=' + encodeURIComponent(workspaceId) : '');
            fetch(authUrl, {
              method: 'POST',
              credentials: 'include',
              headers: {
                'Content-Type': 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
                'Cache-Control': 'no-cache',
                'X-Aglit-Client-Instance': clientInstanceId,
                'X-Aglit-Device-Label': 'Mobile Device'
              },
              body: JSON.stringify({
                deviceLabel: 'Mobile Device',
                clientInstanceId: clientInstanceId,
                signingPublicKey: signingKeys.publicKeyBase64,
                signingKeyAlgorithm: signingKeys.algorithm || 'Ed25519',
                encryptionPublicKey: encryptionKeys.publicKeyBase64
              })
            })
              .then(function(response) {
                return response
                  .json()
                  .catch(function() { return null; })
                  .then(function(payload) {
                    return { response: response, payload: payload };
                  });
              })
              .then(function(result) {
                var payload = result.payload || {};
                if (
                  !result.response.ok ||
                  !payload.authenticated ||
                  !payload.sessionId ||
                  !payload.sessionToken ||
                  !payload.serverEncryptionPublicKey
                ) {
                  window.ReactNativeWebView.postMessage(JSON.stringify({
                    type: 'remoteSessionWebRepairFailed',
                    reason: reason,
                    status: result.response.status,
                    payloadReason: payload.reason || payload.code || null,
                    payloadMessage: payload.message || payload.error || null
                  }));
                  window.ReactNativeWebView.postMessage(JSON.stringify({
                    type: 'remoteSessionAuthRequired',
                    detail: detail
                  }));
                  return;
                }

                window.__AGLIT_RESTORED_REMOTE_SESSION_ID__ = String(payload.sessionId);
                window.__AGLIT_REMOTE_SESSION_ID__ = String(payload.sessionId);
                window.__AGLIT_REMOTE_SESSION_TOKEN__ = String(payload.sessionToken);
                window.__AGLIT_REMOTE_CLIENT_ID__ = clientInstanceId;
                window.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = Object.assign({}, encryptionKeys, {
                  serverPublicKeyBase64: String(payload.serverEncryptionPublicKey),
                  aesKeyBase64: undefined
                });
                try {
                  window.localStorage.setItem('aglit.remoteSession.sessionId', String(payload.sessionId));
                  window.localStorage.setItem('aglit.remoteSession.token', String(payload.sessionToken));
                  window.localStorage.setItem('aglit.remoteSession.clientId', clientInstanceId);
                } catch (error) {}
                document.cookie = 'aglit_remote_session=' + encodeURIComponent(String(payload.sessionToken)) + '; path=/; SameSite=Lax';
                document.cookie = 'aglit_remote_session_token=' + encodeURIComponent(String(payload.sessionToken)) + '; path=/; SameSite=Lax';
                window.ReactNativeWebView.postMessage(JSON.stringify({
                  type: 'remoteSessionId',
                  sessionId: String(payload.sessionId)
                }));
                window.ReactNativeWebView.postMessage(JSON.stringify({
                  type: 'remoteSessionToken',
                  token: String(payload.sessionToken)
                }));
                window.ReactNativeWebView.postMessage(JSON.stringify({
                  type: 'serverEncryptionPublicKey',
                  serverPublicKeyBase64: String(payload.serverEncryptionPublicKey)
                }));
                window.ReactNativeWebView.postMessage(JSON.stringify({
                  type: 'remoteSessionWebRepairSucceeded',
                  reason: reason,
                  sessionId: String(payload.sessionId)
                }));
                window.dispatchEvent(new CustomEvent('aglitMobileBridgeRuntimeUpdated', {
                  detail: { source: 'remoteSessionWebRepair', reason: reason }
                }));
              })
              .catch(function(error) {
                window.ReactNativeWebView.postMessage(JSON.stringify({
                  type: 'remoteSessionWebRepairFailed',
                  reason: reason,
                  errorMessage: error && error.message ? String(error.message) : String(error)
                }));
                window.ReactNativeWebView.postMessage(JSON.stringify({
                  type: 'remoteSessionAuthRequired',
                  detail: detail
                }));
              })
              .finally(function() {
                window.__aglitMobileWebViewRemoteAuthRepairInFlight = false;
              });
            return;
          }
        }
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'remoteSessionAuthRequired',
          detail: detail
        }));
      }
    });
    window.addEventListener('aglit:remote-surface-open-chat', function(event) {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'mobileRemoteSurfaceOpenChat',
          detail: event && event.detail ? event.detail : {},
          href: window.location && window.location.href ? window.location.href : null
        }));
      }
    });

    if (!window.__aglitMobileDesktopStreamObserverInstalled) {
      window.__aglitMobileDesktopStreamObserverInstalled = true;
      var lastDesktopStreamStateKey = null;
      var reportDesktopStreamState = function (force) {
        try {
          var streamPlayer = document.querySelector(
            '.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"],' +
              '.aglit-new-chat-remote-desktop-panel [data-testid="webrtc-live-stream-player"]'
          );
          var expandedFrame = document.querySelector(
            '.aglit-new-chat-desktop-frame.is-mobile-stream-expanded,' +
              '.aglit-new-chat-desktop-frame.is-remote-launched-desktop'
          );
          var fullscreenPlayer = document.querySelector(
            '.aglit-new-chat-desktop-frame [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"],' +
              '.aglit-new-chat-remote-desktop-panel [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]'
          );
          var active = Boolean(streamPlayer);
          var fullscreen = Boolean(expandedFrame || fullscreenPlayer);
          var stateKey = active + ':' + fullscreen;
          if (!force && stateKey === lastDesktopStreamStateKey) {
            return;
          }
          lastDesktopStreamStateKey = stateKey;
          if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'mobileDesktopStreamState',
              active: active,
              fullscreen: fullscreen,
              href: window.location && window.location.href ? window.location.href : null
            }));
          }
        } catch (desktopStreamStateError) {}
      };
      var desktopStreamObserver = new MutationObserver(function () {
        setTimeout(reportDesktopStreamState, 0);
      });
      desktopStreamObserver.observe(document.documentElement || document.body, {
        attributes: true,
        attributeFilter: ['class', 'data-aglit-stream-fullscreen'],
        childList: true,
        subtree: true
      });
      window.addEventListener('resize', reportDesktopStreamState, { passive: true });
      window.addEventListener('orientationchange', reportDesktopStreamState, { passive: true });
      window.addEventListener('pagehide', function () {
        lastDesktopStreamStateKey = 'true:true';
        reportDesktopStreamState(true);
      });
      setTimeout(function () { reportDesktopStreamState(true); }, 0);
      setTimeout(function () { reportDesktopStreamState(true); }, 500);
      setTimeout(function () { reportDesktopStreamState(true); }, 1500);
      window.setInterval(function () { reportDesktopStreamState(true); }, 2500);
    }
  }

  if (window.__aglitMobileBridgeInitialized) {
    apply();
    return true;
  }
  window.__aglitMobileBridgeInitialized = true;
  window.__aglitMobileBridgeApply = apply;
  apply();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  } else {
    setTimeout(apply, 0);
  }

  if (!window.__aglitMobileBridgeLoadListenerInstalled) {
    window.__aglitMobileBridgeLoadListenerInstalled = true;
    window.addEventListener('load', function () {
      setTimeout(apply, 0);
      setTimeout(apply, 250);
      setTimeout(apply, 1000);
    });
  }

  return true;
})();
'true';
      `;
}

export function useMobileWebViewBridgeScript(params: any): string {
  return useMemo(() => buildMobileWebViewBridgeScript(params), [params]);
}
