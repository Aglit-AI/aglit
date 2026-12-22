import {readMobileAccountServer} from '../config/accountServerSelection';
import { buildMobileVerifiedIdentityScript } from '../utils/mobileSessionMaterialScript';
import { MOBILE_WEB_AUTHN_SCRIPT } from '../utils/mobileNativeWebAuthn';
import { AppState, Platform } from 'react-native';
import { useMemo } from 'react';
import {
  CHAT_ROUTE_PATH,
  MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE,
  REMOTE_ROUTE_CHANGED_EVENT,
} from '@aglit-ai/types';

import { APP_BUILD_LABEL, inferSigningAlgorithm } from '../config/mobileAppConstants';
import { TRUSTED_MOBILE_WEB_ORIGIN } from '../config/mobileWebViewSecurity';
import { guardMobileWebViewScript, publicMobileSigningMaterial, publicMobileEncryptionMaterial } from '../utils/mobileWebViewSecurity';

// Native may repair the device session before its bounded 60-second peer startup.
// Let it return the original failure before the WebView abandons the request.
const MOBILE_VOICE_BRIDGE_START_TIMEOUT_MS = 90_000;

export function buildMobileWebViewBridgeScript(params: any): string {
  const {
    currentAccessToken,
    userEmail,
    publicSessionIdToRestore,
    csrfTokenToRestore,
    renderedChatTarget,
    parseCompositeEmployeeId,
    remoteSessionIdToRestore,
    remoteSessionTokenToRestore,
    verifiedIdentityToRestore,
    remoteSessionCookieResetKey,
    clientInstanceIdToRestore,
    signingKeysToRestore,
    encryptionKeysToRestore,
    webGaMeasurementId,
    iosGaMeasurementId,
    androidGaMeasurementId,
    surfaceMode,
    remoteApiBaseUrl,
    remoteDeviceId,
    nativeSessionScopeId,
    requiresNativeDeviceVerification,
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
  const embeddedSnapshotEmployeeId = renderedChatTarget
    ? parseCompositeEmployeeId(renderedChatTarget.employeeId).employeeId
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
  // Device chat and surfaces use the authenticated device proxy.
  const hasDeviceScopedTarget = Boolean(
    embeddedDeviceId || isRemoteControlSurface
  );
  const remoteApiBasePath = hasDeviceScopedTarget
    ? '/remote-access/api'
    : remoteSessionTokenToRestore || currentAccessToken || publicSessionIdToRestore
      ? '/remote-access/user/api'
      : '/remote-access/public/api';
  const normalizedSigningKeysToRestore =
    signingKeysToRestore && signingKeysToRestore.publicKeyBase64
      ? {
          ...publicMobileSigningMaterial(signingKeysToRestore),
          algorithm:
            signingKeysToRestore.algorithm ??
            inferSigningAlgorithm(signingKeysToRestore.publicKeyBase64),
        }
      : null;

  return guardMobileWebViewScript(`
(function () {

  var nextAccount = ${JSON.stringify(userEmailToInject.trim().toLowerCase() || null)};
  var accountChanged = window.__AGLIT_MOBILE_ACCOUNT__ !== undefined &&
    window.__AGLIT_MOBILE_ACCOUNT__ !== nextAccount;
  window.__AGLIT_MOBILE_ACCOUNT__ = nextAccount;
  if (!Object.prototype.hasOwnProperty.call(window, '__AGLIT_NATIVE_ACCOUNT_ORIGIN__')) {
    Object.defineProperty(window, '__AGLIT_NATIVE_ACCOUNT_ORIGIN__', {
      value: ${JSON.stringify(readMobileAccountServer().origin)}, writable: false, configurable: false
    });
  }
  var previousVerificationDevice = window.__AGLIT_NATIVE_REVERIFICATION_DEVICE__;
  window.__AGLIT_NATIVE_REVERIFICATION_DEVICE__ = ${JSON.stringify(requiresNativeDeviceVerification ? embeddedDeviceId : null)};
  if (window.__AGLIT_NATIVE_REVERIFICATION_DEVICE__) {
    delete window.__AGLIT_REMOTE_SESSION_TOKEN__;
    delete window.__AGLIT_RESTORED_REMOTE_SESSION_ID__;
    delete window.__AGLIT_REMOTE_SESSION_ID__;
    try {
      ['aglit.remoteSession.token', 'aglit.remoteSession.sessionId'].forEach(function(key){ localStorage.removeItem(key); });
      ['aglit_remote_session', 'aglit_remote_session_token'].forEach(function(name){ document.cookie=name+'=; path=/; Max-Age=0; SameSite=Lax'; });
    } catch (_) {}
    if (previousVerificationDevice !== window.__AGLIT_NATIVE_REVERIFICATION_DEVICE__) setTimeout(function(){
      window.dispatchEvent(new CustomEvent('aglitNativeDeviceVerificationRequired'));
    }, 0);
  }
  if (accountChanged) {
    ['__AGLIT_REMOTE_USER_TOKEN__', '__AGLIT_REMOTE_USER_EMAIL__',
     '__AGLIT_REMOTE_SESSION_TOKEN__', '__AGLIT_RESTORED_REMOTE_SESSION_ID__',
     '__AGLIT_RESTORED_SIGNING_KEYS__', '__AGLIT_RESTORED_ENCRYPTION_KEYS__'].forEach(function(key){delete window[key];});
    ['aglit_access_token','aglit_session_id','aglit_public_chat_session','aglit_csrf_token',
     'aglit_remote_session','aglit_remote_session_token'].forEach(function(key){
      document.cookie=key+'=; path=/; Max-Age=0; SameSite=Lax';
    });
    try { localStorage.removeItem('aglit.remoteUser.email'); } catch (_) {}
    dispatchEvent(new CustomEvent('aglitMobileAccountChanged',{detail:{email:nextAccount}}));
  }
  var embeddedDeviceId = ${JSON.stringify(embeddedDeviceId)};
  window.__AGLIT_NATIVE_SESSION_SCOPE__ = ${JSON.stringify(nativeSessionScopeId ?? null)};
  window.__AGLIT_NATIVE_DEVICE_READ_VERSION__ = 1;
  window.__AGLIT_NATIVE_DEVICE_TASK_CANCEL_VERSION__ = 1;
  window.__AGLIT_NATIVE_DEVICE_TASK_LIST_VERSION__ = 1;
  window.__AGLIT_NATIVE_DEVICE_SETTINGS_VERSION__ = 1;
  window.__AGLIT_NATIVE_NOTIFICATION_ACTIONS_VERSION__ = 1;
  window.__AGLIT_NATIVE_NOTIFICATION_ATTENTION_VERSION__ = 1;
  window.__AGLIT_NATIVE_NOTIFICATION_REVIEW_VERSION__ = 1;
  window.__AGLIT_NATIVE_NOTIFICATION_HISTORY_VERSION__ = 1;
  window.__AGLIT_NATIVE_NOTIFICATION_PRESENTATION_VERSION__ = 1;
  ${MOBILE_WEB_AUTHN_SCRIPT}
  var nativeCryptoScope = function () {
    return {
      scopeId: window.__AGLIT_NATIVE_SESSION_SCOPE__,
      deviceId: window.__AGLIT_REMOTE_DEVICE_ID__ || embeddedDeviceId,
      sessionId: window.__AGLIT_REMOTE_SESSION_ID__ || window.__AGLIT_RESTORED_REMOTE_SESSION_ID__ || null
    };
  };
  // On iOS the WebView removes its message receiver for a moment each time this script changes,
  // for example when a new chat opens. A message posted then is lost without an error, so post
  // an unanswered request again. Native ignores the copies it has already received.
  var postUntilAnswered = function (message, isPending) {
    var post = function () { window.ReactNativeWebView.postMessage(message); };
    var repeat = function (delay, left) {
      setTimeout(function () {
        if (!isPending()) return;
        try { post(); } catch (_) { return; }
        if (left > 1) repeat(delay * 4, left - 1);
      }, delay);
    };
    post();
    // Native needs longer to read a large message.
    repeat(400 + Math.ceil(message.length / 1000) * 1.5, 2);
  };
  if (!window.__AGLIT_MOBILE_CRYPTO_REQUEST__) {
    var cryptoPending = {};
    var cryptoCounter = 0;
    // A slow reply must not answer a request from the page that replaced this one.
    var cryptoPrefix = 'crypto-' + Math.random().toString(36).slice(2) + '-';
    window.__AGLIT_MOBILE_CRYPTO_REQUEST__ = function (request) {
      return new Promise(function (resolve, reject) {
        var id = cryptoPrefix + (++cryptoCounter);
        var message;
        try {
          message = JSON.stringify(Object.assign({}, request, nativeCryptoScope(), { type: 'remoteSessionCrypto', id: id }));
        } catch (error) {
          reject(error);
          return;
        }
        // 10 s, plus 30 s per million characters. Native works on large bodies in slices, at
        // about 11 s per million on a slow phone, and stops at the same limit.
        var timeout = setTimeout(function () {
          delete cryptoPending[id];
          reject(new Error('Native encryption bridge timed out'));
        }, 10000 + Math.ceil(message.length / 1000) * 30);
        cryptoPending[id] = { resolve: resolve, reject: reject, timeout: timeout };
        try {
          postUntilAnswered(message, function () { return Boolean(cryptoPending[id]); });
        } catch (error) {
          clearTimeout(timeout);
          delete cryptoPending[id];
          reject(error);
        }
      });
    };
    window.__AGLIT_HANDLE_MOBILE_CRYPTO_RESPONSE__ = function (response) {
      var entry = response && cryptoPending[response.id];
      if (!entry) return;
      clearTimeout(entry.timeout);
      delete cryptoPending[response.id];
      if (response.error) entry.reject(new Error(String(response.error)));
      else entry.resolve(response.result);
    };
  }

  var aglitMobileBridgeBootStartedAt =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  if (!${JSON.stringify(isRemoteControlSurface)} && !window.__aglitMobileChatLinkHoldInstalled) {
    window.__aglitMobileChatLinkHoldInstalled = true;
    var chatRoute = ${JSON.stringify(CHAT_ROUTE_PATH)};
    var chatLinkHold = null;
    var clearChatLinkHold = function () {
      var previous = chatLinkHold;
      chatLinkHold = null;
      if (previous) {
        previous.anchor.style.setProperty('-webkit-touch-callout', previous.callout, previous.priority);
      }
      return previous;
    };
    var chatLinkTouchMoved = function (hold, touch) {
      return !touch || touch.identifier !== hold.identifier ||
        Math.hypot(touch.clientX - hold.x, touch.clientY - hold.y) > 10;
    };
    document.addEventListener('touchstart', function (event) {
      clearChatLinkHold();
      if (event.touches.length !== 1 || !event.target || typeof event.target.closest !== 'function') return;
      var anchor = event.target.closest('a[href]:not([download])');
      if (!anchor || !anchor.closest('[class~="group/message-card"]')) return;
      var url;
      try { url = new URL(anchor.href, window.location.href); } catch (_) { return; }
      if (url.origin !== window.location.origin ||
          (url.pathname !== chatRoute && url.pathname !== chatRoute + '/') ||
          !url.searchParams.get('employeeId') || !url.searchParams.get('sessionId')) return;
      var touch = event.touches[0];
      chatLinkHold = {
        anchor: anchor, url: url.href, started: Date.now(), identifier: touch.identifier,
        x: touch.clientX, y: touch.clientY,
        callout: anchor.style.getPropertyValue('-webkit-touch-callout'),
        priority: anchor.style.getPropertyPriority('-webkit-touch-callout'),
      };
      anchor.style.setProperty('-webkit-touch-callout', 'none');
    }, { capture: true, passive: true });
    document.addEventListener('touchmove', function (event) {
      if (chatLinkHold && (event.touches.length !== 1 || chatLinkTouchMoved(chatLinkHold, event.touches[0]))) {
        clearChatLinkHold();
      }
    }, { capture: true, passive: true });
    document.addEventListener('touchcancel', clearChatLinkHold, true);
    document.addEventListener('contextmenu', function (event) {
      if (chatLinkHold && chatLinkHold.anchor.contains(event.target)) event.preventDefault();
    }, true);
    document.addEventListener('touchend', function (event) {
      var hold = clearChatLinkHold();
      if (!hold || !hold.anchor.isConnected || Date.now() - hold.started < 500 ||
          chatLinkTouchMoved(hold, event.changedTouches[0])) return;
      event.preventDefault();
      window.location.assign(hold.url);
    }, { capture: true, passive: false });
  }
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
  var installRemoteRouteBridge = function () {
    if (window.__aglitMobileRemoteRouteBridgeInstalled) {
      return;
    }
    window.__aglitMobileRemoteRouteBridgeInstalled = true;
    window.addEventListener(${JSON.stringify(REMOTE_ROUTE_CHANGED_EVENT)}, function (event) {
      var detail = event && event.detail;
      var route = detail && detail.route;
      if (!route || typeof route !== 'object') {
        return;
      }
      postToNative({
        type: ${JSON.stringify(MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE)},
        route: {
          deviceId: typeof route.deviceId === 'string' ? route.deviceId : null,
          view: route.view,
          sessionId: typeof route.sessionId === 'string' ? route.sessionId : null,
          mode: route.mode,
          employeeId: typeof route.employeeId === 'string' ? route.employeeId : null,
          sessionInitEmployeeId:
            typeof route.sessionInitEmployeeId === 'string' ? route.sessionInitEmployeeId : null
        }
      });
    });
  };
  installRemoteRouteBridge();
    // Native owns dispatch/playback while the iOS or Android WebView is suspended.
    if (${JSON.stringify(Platform.OS === 'ios' || Platform.OS === 'android')}) {
      if (!window.__AGLIT_NATIVE_REALTIME_VOICE__) {
        var realtimePending = {};
        var realtimeCounter = 0;
        window.__AGLIT_NATIVE_REALTIME_VOICE__ = {
          start: function(ownerId, scope) {
            return new Promise(function(resolve, reject) {
              var id = 'realtime-' + (++realtimeCounter);
              var timeout = setTimeout(function() {
                delete realtimePending[id];
                window.ReactNativeWebView.postMessage(JSON.stringify({type:'nativeRealtimeVoiceStop',ownerId:ownerId}));
                reject(new Error('Native Voice connection timed out.'));
              }, ${MOBILE_VOICE_BRIDGE_START_TIMEOUT_MS});
              realtimePending[id] = {resolve:resolve,reject:reject,timeout:timeout};
              window.ReactNativeWebView.postMessage(JSON.stringify({type:'nativeRealtimeVoiceStart',id:id,ownerId:ownerId,scope:scope}));
            });
          },
          stop: function(ownerId) {
            window.ReactNativeWebView.postMessage(JSON.stringify({type:'nativeRealtimeVoiceStop',ownerId:ownerId}));
          },
          preview: function(ownerId, scope, jpeg) {
            window.ReactNativeWebView.postMessage(JSON.stringify({type:'nativeRealtimeVoicePreview',ownerId:ownerId,scope:scope,jpeg:jpeg}));
          }
        };
        window.__AGLIT_HANDLE_NATIVE_REALTIME_VOICE_RESPONSE__ = function(response) {
          var entry = realtimePending[response && response.id];
          if (!entry) return;
          delete realtimePending[response.id]; clearTimeout(entry.timeout);
          if (response.error) entry.reject(new Error(response.error)); else entry.resolve();
        };
      }
    }


  var apply = function () {
    try {
      var embeddedSnapshotEmployeeId = ${JSON.stringify(embeddedSnapshotEmployeeId)};
      var embeddedSnapshotSessionId = ${JSON.stringify(embeddedSnapshotSessionId)};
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
      if (embeddedSnapshotEmployeeId) {
        window.__AGLIT_EMBEDDED_EMPLOYEE_ID__ = embeddedSnapshotEmployeeId;
        window.__AGLIT_EMBEDDED_CHAT_TARGET__ = {
          employeeId: embeddedSnapshotEmployeeId,
          sessionId: embeddedSnapshotSessionId || null,
          deviceId: embeddedDeviceId || null,
          mode: embeddedSnapshotChatMode,
        };
      }
      if (
        embeddedSnapshotEmployeeId &&
        embeddedSnapshotSessionId &&
        embeddedInitialSessionSnapshot
      ) {
        window.__AGLIT_EMBEDDED_INITIAL_SESSION_SNAPSHOT__ = embeddedInitialSessionSnapshot;
        if (!embeddedInitialSessionIsPlaceholder && window.localStorage) {
          var remoteChatCacheKey =
            'aglit:remote-chat-cache:v1:user:' +
            embeddedSnapshotEmployeeId +
            ':' +
            embeddedSnapshotSessionId;
          var remoteChatCachedState = {
            version: 1,
            scope: 'user',
            savedAt: Date.now(),
            employeeId: embeddedSnapshotEmployeeId,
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
            employeeId: embeddedSnapshotEmployeeId || null,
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
          embeddedSnapshotEmployeeId &&
          embeddedSnapshotSessionId &&
          typeof embeddedPendingLaunchMessage === 'string' &&
          embeddedPendingLaunchMessage.trim().length > 0
        ) {
          var firstUserMessage =
            embeddedPendingLaunchMessage.trim();
          window.__AGLIT_MOBILE_PENDING_NEW_CHAT_LAUNCH__ = {
            sessionId: embeddedSnapshotSessionId,
            employeeId: embeddedSnapshotEmployeeId,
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
              }, signRequestTimeoutMs + Math.ceil((payload && payload.bodyJson ? payload.bodyJson.length : 0) / 1000) * 2);
              pending[id] = { resolve, reject, timeoutId: timeoutId };
              try {
                var bridge = window.ReactNativeWebView;
                if (!bridge || typeof bridge.postMessage !== 'function') {
                  window.clearTimeout(timeoutId);
                  delete pending[id];
                  reject(new Error('ReactNativeWebView bridge missing'));
                  return;
                }
                postUntilAnswered(
                  JSON.stringify({
                    type: 'signRequest',
                    scopeId: window.__AGLIT_NATIVE_SESSION_SCOPE__,
                    deviceId: window.__AGLIT_REMOTE_DEVICE_ID__ || embeddedDeviceId,
                    id,
                    bodyJson: payload && payload.bodyJson ? payload.bodyJson : '{}',
                    nonce: payload && payload.nonce ? payload.nonce : '',
                    dataToSign: payload && payload.dataToSign ? payload.dataToSign : null,
                  }),
                  function () { return Boolean(pending[id]); }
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
                entry.reject(new Error(String(response.error)));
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
          supportsVoiceHeaders: true,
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
                    scopeId: window.__AGLIT_NATIVE_SESSION_SCOPE__,
                    deviceId: window.__AGLIT_REMOTE_DEVICE_ID__ || embeddedDeviceId,
                    remoteSessionId: window.__AGLIT_REMOTE_SESSION_ID__ || window.__AGLIT_RESTORED_REMOTE_SESSION_ID__ || null,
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
        window.__AGLIT_NATIVE_API_BASE_URL__ = remoteApiBaseUrl;
      }
      window.__REMOTE_RUNTIME_API_BASE_PATH__ = ${JSON.stringify(remoteApiBasePath)};
      window.__REMOTE_CHAT_BASE_PATH__ = '/remote-access';
      window.__REMOTE_RUNTIME__ = {
        enabled: true,
        deviceId: embeddedDeviceId || null,
        apiBasePath: ${JSON.stringify(remoteApiBasePath)},
        pageBasePath: '/remote-access',
        authReady: Boolean(${JSON.stringify(remoteSessionTokenToRestore)})
      };
      window.__REMOTE_CHAT_API_BASE_PATH__ = ${JSON.stringify(remoteApiBasePath)};
      window.__AGLIT_MOBILE_CLIENT__ = true; // Flag for mobile-specific UI adaptations
      window.__AGLIT_PHONE_ACCOUNT_SETTINGS__ = true;
      window.__AGLIT_MOBILE_APP_STATE__ = window.__aglitSurfaceHidden ? 'background' : ${JSON.stringify(mobileAppState)};
      window.__AGLIT_MOBILE_PLATFORM__ = ${JSON.stringify(analyticsPlatform)};
      window.__AGLIT_MOBILE_APP_BUILD__ = ${JSON.stringify(APP_BUILD_LABEL)};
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

    // Native retains private signing material; the page can only request scoped signatures.
    window.__AGLIT_RESTORED_SIGNING_KEYS__ = ${JSON.stringify(normalizedSigningKeysToRestore)};

    // Clear stale remote session cookies when we intentionally reset device auth
    try {
      var remoteSessionCookieResetKey = ${JSON.stringify(remoteSessionCookieResetKey)};
      if (remoteSessionCookieResetKey && window.__aglitMobileConsumedCookieResetKey !== remoteSessionCookieResetKey) {
        window.__aglitMobileConsumedCookieResetKey = remoteSessionCookieResetKey;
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

    // Inject remote session ID separately (for signing header generation)
    try {
      var remoteSessionDeviceId = embeddedDeviceId;
      if (remoteSessionDeviceId) {
        var previousRemoteSessionDeviceId = window.__AGLIT_REMOTE_SESSION_DEVICE_ID__;
        if (previousRemoteSessionDeviceId && previousRemoteSessionDeviceId !== remoteSessionDeviceId) {
          // Never relabel one employee's remote credentials as another's.
          window.__AGLIT_RESTORED_REMOTE_SESSION_ID__ = null;
          window.__AGLIT_REMOTE_SESSION_ID__ = null;
          window.__AGLIT_REMOTE_SESSION_TOKEN__ = null;
          window.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = null;
          try {
            window.localStorage.removeItem('aglit.remoteSession.sessionId');
            window.localStorage.removeItem('aglit.remoteSession.token');
          } catch (storageError) {}
        }
        window.__AGLIT_REMOTE_SESSION_DEVICE_ID__ = remoteSessionDeviceId;
        try {
          window.localStorage.setItem('aglit.remoteSession.deviceId', remoteSessionDeviceId);
        } catch (error) {
          // ignore storage failures
        }
      }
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

    // Restore the independently verified native pin with this account/device session.
    ${buildMobileVerifiedIdentityScript(embeddedDeviceId, verifiedIdentityToRestore)}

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

    // Only public metadata crosses into the page; crypto operations remain native.
    window.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = ${JSON.stringify(publicMobileEncryptionMaterial(encryptionKeysToRestore))};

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

    if (accountChanged && nextAccount) dispatchEvent(new Event('aglitMobileAccountReady'));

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

    try {
      if (!document.getElementById('aglit-mobile-chat-layout-style')) {
        var mobileLayoutStyle = document.createElement('style');
        mobileLayoutStyle.id = 'aglit-mobile-chat-layout-style';
        mobileLayoutStyle.textContent = [
          'html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]),html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) body{width:100%!important;min-height:100dvh!important;overflow:hidden!important;background:#f3f4f7!important;}',
          'html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) #root,html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) .remote-chat-page,html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) .safe-area-container{width:100%!important;min-height:0!important;height:100dvh!important;overflow:hidden!important;}',
          'html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) .aglit-new-chat-surface,html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) .aglit-new-chat-main-shell{min-height:0!important;height:100%!important;overflow:hidden!important;}',
          'html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) .aglit-new-chat-main-shell>main{min-height:0!important;overflow:hidden!important;}',
          'html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) .aglit-new-chat-desktop-frame.has-stream-surface:not(.is-remote-launched-desktop){display:flex!important;height:100%!important;min-height:0!important;flex-direction:column!important;gap:0!important;overflow:hidden!important;}',
          'html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) .aglit-new-chat-desktop-frame.has-stream-surface:not(.is-remote-launched-desktop) .aglit-new-chat-stream-stage,html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) .aglit-new-chat-desktop-frame.has-stream-surface:not(.is-remote-launched-desktop) .aglit-new-chat-stream-stage.is-chat-open{position:relative!important;inset:auto!important;right:auto!important;flex:1 1 0!important;width:100%!important;height:auto!important;min-height:0!important;max-height:none!important;overflow:hidden!important;}',
          'html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) .aglit-new-chat-desktop-frame.has-stream-surface:not(.is-remote-launched-desktop) .aglit-new-chat-composer-dock{position:absolute!important;inset:auto!important;top:auto!important;left:0!important;right:0!important;bottom:4px!important;transform:none;padding-left:0!important;padding-right:0!important;}',
          'html.aglit-mobile-webview-embed:not([data-aglit-mobile-stream-fullscreen="true"]) .chat-input-mobile-field{min-width:0!important;}',
          'html.aglit-mobile-webview-embed input,html.aglit-mobile-webview-embed textarea,html.aglit-mobile-webview-embed [contenteditable="true"]{-webkit-user-select:text!important;user-select:text!important;-webkit-touch-callout:default!important;font-size:16px!important;}',
          'html.aglit-mobile-webview-embed[data-aglit-mobile-stream-fullscreen="true"],html.aglit-mobile-webview-embed[data-aglit-mobile-stream-fullscreen="true"] body{overflow:hidden!important;background:#000!important;}',
          'html.aglit-mobile-webview-embed[data-aglit-mobile-stream-fullscreen="true"] .aglit-new-chat-composer-dock{display:none!important;}',
          'html.aglit-mobile-webview-embed[data-aglit-mobile-stream-fullscreen="true"] .aglit-new-chat-desktop-frame.is-mobile-stream-expanded,html.aglit-mobile-webview-embed[data-aglit-mobile-stream-fullscreen="true"] .aglit-new-chat-desktop-frame:has([data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]){position:fixed!important;inset:0!important;z-index:99999!important;width:100vw!important;height:100dvh!important;min-height:100dvh!important;border-radius:0!important;overflow:hidden!important;background:#000!important;}',
          'html.aglit-mobile-webview-embed[data-aglit-mobile-stream-fullscreen="true"] [data-testid="webrtc-live-stream-video"],html.aglit-mobile-webview-embed[data-aglit-mobile-stream-fullscreen="true"] [data-testid="webrtc-live-stream-video-mobile"],html.aglit-mobile-webview-embed[data-aglit-mobile-stream-fullscreen="true"] [data-aglit-remote-stream-media="true"],html.aglit-mobile-webview-embed[data-aglit-mobile-stream-fullscreen="true"] [data-aglit-remote-stream-fallback-media="true"]{width:100%!important;height:100%!important;max-width:100%!important;max-height:100%!important;object-fit:contain!important;}'
        ].join('\\n');
        var mobileLayoutStyleParent = document.head || document.documentElement;
        if (mobileLayoutStyleParent) {
          mobileLayoutStyleParent.appendChild(mobileLayoutStyle);
        }
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-layout-style-error', error);
    }

    try {
      if (!${JSON.stringify(isRemoteControlSurface)} && !window.__aglitMobileTextEntryKeeperInstalled) {
        window.__aglitMobileTextEntryKeeperInstalled = true;
        var keepTextEntryVisible = function(target) {
          try {
            if (!target || typeof target.closest !== 'function') {
              return;
            }
            var entryRoot =
              target.closest('.aglit-new-chat-composer-dock') ||
              target.closest('.chat-input-mobile-friendly') ||
              target.closest('[data-aglit-chat-input-root]') ||
              target;
            if (!entryRoot || typeof entryRoot.scrollIntoView !== 'function') {
              return;
            }
            entryRoot.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          } catch (scrollError) {}
        };
        var scheduleTextEntryVisible = function(event) {
          var target = event && event.target ? event.target : document.activeElement;
          if (!target || !target.matches || !target.matches('input, textarea, [contenteditable="true"]')) {
            return;
          }
          document.documentElement &&
            document.documentElement.setAttribute('data-aglit-mobile-text-entry-active', 'true');
          setTimeout(function() { keepTextEntryVisible(target); }, 80);
          setTimeout(function() { keepTextEntryVisible(target); }, 260);
        };
        document.addEventListener('focusin', scheduleTextEntryVisible, true);
        if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
          window.visualViewport.addEventListener('resize', scheduleTextEntryVisible, { passive: true });
          window.visualViewport.addEventListener('scroll', scheduleTextEntryVisible, { passive: true });
        }
        document.addEventListener('focusout', function() {
          setTimeout(function() {
            try {
              var active = document.activeElement;
              if (!active || !active.matches || !active.matches('input, textarea, [contenteditable="true"]')) {
                document.documentElement &&
                  document.documentElement.removeAttribute('data-aglit-mobile-text-entry-active');
              }
            } catch (focusOutError) {}
          }, 120);
        }, true);
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-text-entry-keeper-error', error);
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
          // Pinch zoom stays enabled for low-vision users (WCAG 1.4.4 Resize Text).
          'width=device-width, initial-scale=1, viewport-fit=cover'
        );
      }
      var mobileComposerValues =
        window.__aglitMobileComposerValues || new WeakMap();
      window.__aglitMobileComposerValues = mobileComposerValues;
      var readMobileComposerValue = function(composer) {
        if (!composer) return '';
        if (
          typeof HTMLInputElement !== 'undefined' &&
          (composer instanceof HTMLInputElement ||
            (typeof HTMLTextAreaElement !== 'undefined' &&
              composer instanceof HTMLTextAreaElement))
        ) {
          return String(composer.value || '');
        }
        return String(composer.textContent || '');
      };
      var rememberMobileComposerInput = function(event) {
        var target = event && event.target;
        if (
          target &&
          target.matches &&
          target.matches('.aglit-new-chat-composer-input')
        ) {
          mobileComposerValues.set(target, readMobileComposerValue(target));
        }
      };
      if (!window.__aglitMobileComposerInputTrackingInstalled) {
        window.__aglitMobileComposerInputTrackingInstalled = true;
        document.addEventListener('input', rememberMobileComposerInput, true);
      }
      var ensureMobileComposerAccessibility = function() {
        var composer = document.querySelector('.aglit-new-chat-composer-input');
        if (composer && !composer.getAttribute('aria-label')) {
          composer.setAttribute('aria-label', 'Message composer');
        }
        if (!composer) return;
        var nextValue = readMobileComposerValue(composer);
        if (!mobileComposerValues.has(composer)) {
          mobileComposerValues.set(composer, nextValue);
          return;
        }
        var previousValue = mobileComposerValues.get(composer);
        if (
          nextValue === previousValue ||
          window.__aglitMobileComposerInputDispatching
        ) {
          return;
        }
        window.__aglitMobileComposerInputDispatching = true;
        mobileComposerValues.set(composer, nextValue);
        try {
          composer.dispatchEvent(
            new InputEvent('input', {
              bubbles: true,
              composed: true,
              data: nextValue,
              inputType: 'insertText'
            })
          );
        } finally {
          mobileComposerValues.set(composer, readMobileComposerValue(composer));
          window.__aglitMobileComposerInputDispatching = false;
        }
      };
      ensureMobileComposerAccessibility();
      var installMobileComposerAccessibilityObserver = function () {
        var root = document.documentElement || document.body;
        if (!root || window.__aglitMobileComposerAccessibilityInstalled) return;
        new MutationObserver(ensureMobileComposerAccessibility).observe(
          root, { childList: true, characterData: true, subtree: true }
        );
        window.__aglitMobileComposerAccessibilityInstalled = true;
      };
      installMobileComposerAccessibilityObserver();
      if (!document.documentElement && !document.body) {
        document.addEventListener('DOMContentLoaded', installMobileComposerAccessibilityObserver, { once: true });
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
            hasEncryptionKeys: Boolean(window.__AGLIT_RESTORED_ENCRYPTION_KEYS__)
          })
        );
      }
    } catch (error) {
      console.warn('aglit-mobile-bridge-applied-signal-error', error);
    }

    try {
      var hasAuthChallenge = function() {
        return Boolean(document.querySelector('[data-aglit-auth-challenge="true"], input[autocomplete="one-time-code"]'));
      };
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
          var documentState = {
              type: 'webViewDocumentState',
              bridgeElapsedMs:
                (typeof performance !== 'undefined' && typeof performance.now === 'function'
                  ? performance.now()
                  : Date.now()) - aglitMobileBridgeBootStartedAt,
              title: typeof document.title === 'string' ? document.title : '',
              href: typeof window.location.href === 'string' ? window.location.href : '',
              text: bodyText,
              hasMainDebug: Boolean(window.__AGLIT_MAIN_DEBUG__),
              hasEmployeeSelector: Boolean(document.querySelector('button[aria-label="Select employee"]')),
              hasAuthChallenge: hasAuthChallenge(),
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
            };
          var serializedDocumentState;
          try {
            serializedDocumentState = JSON.stringify(documentState);
          } catch (diagnosticSerializationError) {
            // Optional diagnostics must never hide a rendered shell or ready chat.
            delete documentState.mainDebug;
            delete documentState.remoteAuthDebug;
            delete documentState.remoteTerminalDebug;
            delete documentState.remoteComputerDebug;
            delete documentState.newChatStreamDebug;
            delete documentState.remoteDesktopWebRtcDebug;
            serializedDocumentState = JSON.stringify(documentState);
          }
          window.ReactNativeWebView.postMessage(serializedDocumentState);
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
      // Cold WebViews can hydrate after the initial three document reports.
      if (window.__aglitMobileChatReadinessInterval) {
        clearInterval(window.__aglitMobileChatReadinessInterval);
      }
      if (${JSON.stringify(surfaceMode === 'chat')}) {
        var chatReadinessAttempts = 0;
        var chatReadinessInterval = setInterval(function() {
          chatReadinessAttempts = hasAuthChallenge() ? 0 : chatReadinessAttempts + 1;
          postDocumentState();
          if (window.__AGLIT_MAIN_DEBUG__ || chatReadinessAttempts >= 60) {
            clearInterval(chatReadinessInterval);
            if (window.__aglitMobileChatReadinessInterval === chatReadinessInterval) {
              window.__aglitMobileChatReadinessInterval = null;
            }
          }
        }, 1000);
        window.__aglitMobileChatReadinessInterval = chatReadinessInterval;
      }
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
        // Public-session recovery is owned by the mounted web app. Forwarding it to the
        // native remote-session/2FA bridge creates duplicate repair noise without changing
        // public auth state, and can make one transient Realtime 401 look like many mobile
        // disconnects.
        if (reason === 'csrf_invalid' || reason === 'public_session_expired') {
          return;
        }
        // Recovery policy lives in the shared runtime. Native coordinates the
        // result for Voice and supplies a fallback only before that runtime loads.
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'remoteSessionAuthRequired',
          detail: Object.assign({}, detail, { webRepairFailed: true })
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
            '[data-aglit-mobile-stream-surface="true"] [data-testid="webrtc-live-stream-player"]'
          );
          var expandedFrame = document.querySelector(
            '.aglit-new-chat-desktop-frame.is-mobile-stream-expanded,' +
              '.aglit-new-chat-desktop-frame.is-remote-launched-desktop'
          );
          var fullscreenPlayer = document.querySelector(
            '[data-aglit-mobile-stream-surface="true"] [data-testid="webrtc-live-stream-player"][data-aglit-stream-fullscreen="true"]'
          );
          var active = Boolean(streamPlayer);
          var fullscreen = Boolean(expandedFrame || fullscreenPlayer);
          try {
            var documentElement = document.documentElement;
            if (documentElement) {
              var nextFullscreenValue = fullscreen ? 'true' : 'false';
              if (
                documentElement.getAttribute('data-aglit-mobile-stream-fullscreen') !==
                nextFullscreenValue
              ) {
                documentElement.setAttribute(
                  'data-aglit-mobile-stream-fullscreen',
                  nextFullscreenValue
                );
              }
              var nextActiveValue = active ? 'true' : 'false';
              if (
                documentElement.getAttribute('data-aglit-mobile-stream-active') !== nextActiveValue
              ) {
                documentElement.setAttribute('data-aglit-mobile-stream-active', nextActiveValue);
              }
            }
          } catch (streamAttributeError) {}
          var stateKey = active + ':' + fullscreen;
          if (!force && stateKey === lastDesktopStreamStateKey) {
            return;
          }
          if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
            window.ReactNativeWebView.postMessage(JSON.stringify({
              type: 'mobileDesktopStreamState',
              active: active,
              fullscreen: fullscreen,
              href: window.location && window.location.href ? window.location.href : null
            }));
            lastDesktopStreamStateKey = stateKey;
          }
        } catch (desktopStreamStateError) {}
      };
      var installDesktopStreamObserver = function () {
        var root = document.documentElement || document.body;
        if (!root || window.__aglitMobileDesktopStreamObserverInstalled) return;
        var desktopStreamObserver = new MutationObserver(function () {
          setTimeout(reportDesktopStreamState, 0);
        });
        desktopStreamObserver.observe(root, {
          attributes: true,
          attributeFilter: ['class', 'data-aglit-stream-fullscreen'],
          childList: true,
          subtree: true
        });
        window.__aglitMobileDesktopStreamObserverInstalled = true;
      };
      installDesktopStreamObserver();
      if (!document.documentElement && !document.body) {
        document.addEventListener('DOMContentLoaded', installDesktopStreamObserver, { once: true });
      }
      window.addEventListener('resize', reportDesktopStreamState, { passive: true });
      window.addEventListener('orientationchange', reportDesktopStreamState, { passive: true });
      window.addEventListener('pagehide', function () {
        lastDesktopStreamStateKey = 'true:true';
        reportDesktopStreamState(true);
      });
      setTimeout(function () { reportDesktopStreamState(true); }, 0);
      setTimeout(function () { reportDesktopStreamState(true); }, 500);
      setTimeout(function () { reportDesktopStreamState(true); }, 1500);
      window.setInterval(function () {
        if (window.__AGLIT_MOBILE_APP_STATE__ === 'background') return;
        reportDesktopStreamState(false);
      }, 2500);
    }
  }

  // Repairs must use the most recent employee/auth closure, including when
  // the native bridge is updated without replacing the current document.
  window.__aglitMobileBridgeApply = apply;
  var applyCurrentBridge = function () { window.__aglitMobileBridgeApply(); };
  if (window.__aglitMobileBridgeInitialized) {
    apply();
    return true;
  }
  window.__aglitMobileBridgeInitialized = true;
  apply();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyCurrentBridge);
  } else {
    setTimeout(applyCurrentBridge, 0);
  }

  if (!window.__aglitMobileBridgeLoadListenerInstalled) {
    window.__aglitMobileBridgeLoadListenerInstalled = true;
    window.addEventListener('load', function () {
      setTimeout(applyCurrentBridge, 0);
      setTimeout(applyCurrentBridge, 250);
      setTimeout(applyCurrentBridge, 1000);
    });
  }

  return true;
})();
'true';
      `, TRUSTED_MOBILE_WEB_ORIGIN);
}

export function useMobileWebViewBridgeScript(params: any): string {
  return useMemo(() => buildMobileWebViewBridgeScript(params), [params]);
}
