import { AppState, NativeModules } from 'react-native';
import { parseNativeWebAuthnMessage } from '../../desktop-app/shared/auth/desktop-webauthn-native';

type Scope = { scopeId: string; accountId: string | null; deviceId: string | null; sessionId: string | null; sessionToken: string | null };
type NativeModule = {
  capability(): Promise<{ available: boolean; isUvpaa: boolean; reason?: string }>;
  perform(id: string, operation: string, optionsJson: string, origin: string): Promise<string>;
  cancel(id: string): void;
  isForeground?(): Promise<boolean>;
};
const credentialModule = NativeModules.MobileWebAuthnModule as NativeModule | undefined;

/** One authenticated native owner; the credential response is never logged or persisted. */
export function createMobileNativeWebAuthn(readScope: () => Scope) {
  let pending: { id: string; scope: string; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> } | null = null;
  const fingerprint = () => JSON.stringify(readScope());
  const cancel = () => {
    const owner = pending; pending = null;
    if (owner) { if (owner.timer) clearTimeout(owner.timer); credentialModule?.cancel(owner.id); owner.reject(new Error('AbortError')); }
  };
  const subscription = AppState.addEventListener('change', state => {
    if (state !== 'background') return;
    const owner = pending;
    if (!credentialModule?.isForeground) { cancel(); return; }
    // Android's system USB permission sheet pauses ReactActivity while it is
    // still visible. Native onActivityStopped cancels actual backgrounding.
    void credentialModule.isForeground().then(visible => {
      if (pending === owner && !visible) cancel();
    }).catch(() => { if (pending === owner) cancel(); });
  });
  // Watch for an account/device switch only while a credential request is pending;
  // an always-on 250ms timer woke the JS thread four times a second for the app's lifetime.
  let timer: ReturnType<typeof setInterval> | undefined;
  const watchScope = () => {
    if (timer !== undefined) return;
    timer = setInterval(() => {
      if (!pending) { clearInterval(timer); timer = undefined; return; }
      if (pending.scope !== fingerprint()) cancel();
    }, 250);
  };
  return {
    dispose() { cancel(); subscription.remove(); clearInterval(timer); timer = undefined; },
    async request(input: unknown): Promise<unknown> {
      const x = parseNativeWebAuthnMessage(input);
      const scope = readScope();
      if (!x || x.scopeId !== scope.scopeId || !scope.accountId || !scope.deviceId ||
          !scope.sessionId || !scope.sessionToken) throw new Error('SecurityError');
      if (x.operation === 'cancel') { if (pending?.id === x.id) cancel(); return null; }
      if (!credentialModule) {
        if (x.operation === 'capability') return { available: false, isUvpaa: false, reason: 'Update the Aglit app to use native passkey forwarding.' };
        throw new Error('NotSupportedError');
      }
      if (x.operation === 'capability') return credentialModule.capability();
      if (AppState.currentState !== 'active') throw new Error('AbortError');
      if (pending) throw new Error('InvalidStateError');
      const identity = fingerprint();
      return new Promise<string>((resolve, reject) => {
        const owner: NonNullable<typeof pending> = { id: x.id, scope: identity, reject };
        pending = owner;
        watchScope();
        const expiry = setTimeout(() => { if (pending === owner) cancel(); }, 120000);
        owner.timer = expiry;
        const finish = () => { clearTimeout(expiry); if (pending === owner) pending = null; };
        // The authenticated stream owns forwarding; the OS/provider presents the
        // credential prompt and owns user verification without a second Alert.
        if (pending !== owner || fingerprint() !== identity || AppState.currentState !== 'active') { finish(); reject(new Error('AbortError')); return; }
        void Promise.resolve().then(() => {
          if (pending !== owner || fingerprint() !== identity || AppState.currentState !== 'active') throw new Error('AbortError');
          return credentialModule.perform(x.id, x.operation, x.optionsJson!, x.origin!);
        }).then(result => {
          if (pending !== owner || fingerprint() !== identity) { finish(); reject(new Error('AbortError')); return; }
          console.info('[security-key] native-result-received');
          finish(); resolve(result);
        }).catch(error => {
          const name = ['AbortError', 'NotAllowedError', 'NotSupportedError', 'SecurityError', 'DataError', 'InvalidStateError'].includes(error?.code) ? error.code : 'NotAllowedError';
          console.info('[security-key] native-failed', name);
          finish(); reject(Object.assign(new Error(name), { name }));
        });
      });
    },
  };
}

/** Injected only into the native-configured trusted top-level document. */
export const MOBILE_WEB_AUTHN_SCRIPT = `
(function () {
  if (window.__AGLIT_NATIVE_WEB_AUTHN__) { window.__AGLIT_NATIVE_WEB_AUTHN__.refreshCapability(); return; }
  var pending = new Map();
  var api = { version: 1, capability: { available: false, isUvpaa: false, reason: 'Checking native credential support…' } };
  var send = function (id, operation, extra) {
    window.ReactNativeWebView.postMessage(JSON.stringify(Object.assign({ type: 'nativeWebAuthn', id: id, operation: operation, scopeId: window.__AGLIT_NATIVE_SESSION_SCOPE__ }, extra || {})));
  };
  window.__AGLIT_HANDLE_NATIVE_WEB_AUTHN_RESPONSE__ = function (reply) {
    var entry = pending.get(reply.id); if (!entry) return;
    pending.delete(reply.id); clearTimeout(entry.timer); if (entry.cleanup) entry.cleanup();
    if (reply.error) entry.reject(new DOMException('Native credentials could not complete this request: ' + reply.error, reply.error));
    else entry.resolve(reply.result);
  };
  var request = function (operation, extra, signal) {
    var id = crypto.randomUUID();
    return new Promise(function (resolve, reject) {
      if (pending.size >= 8) { reject(new DOMException('Too many pending credential requests', 'QuotaExceededError')); return; }
      if (signal && signal.aborted) { reject(new DOMException('Canceled', 'AbortError')); return; }
      var cancel = function () {
        var entry = pending.get(id); if (!entry) return;
        pending.delete(id); clearTimeout(entry.timer); if (entry.cleanup) entry.cleanup();
        send(id, 'cancel'); reject(new DOMException('Canceled', 'AbortError'));
      };
      var timer = setTimeout(cancel, 120000);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer, cleanup: signal ? function () { signal.removeEventListener('abort', cancel); } : null });
      if (signal) signal.addEventListener('abort', cancel, { once: true });
      send(id, operation, extra);
    });
  };
  api.perform = function (requestDetails, signal) { return request(requestDetails.operation, { origin: requestDetails.origin, optionsJson: JSON.stringify(requestDetails.options) }, signal); };
  window.__AGLIT_NATIVE_WEB_AUTHN__ = api;
  var lastScope = null, lastCheck = 0;
  api.refreshCapability = function () {
    var scope = window.__AGLIT_NATIVE_SESSION_SCOPE__;
    if (!scope || (api.capability.available && lastScope === scope) || Date.now() - lastCheck < 1000) return;
    lastCheck = Date.now(); lastScope = scope;
    request('capability').then(function (result) { api.capability = result; window.dispatchEvent(new Event('aglit-native-webauthn-ready')); }).catch(function () { api.capability.reason = 'Native credential support is unavailable until this desktop is authenticated.'; window.dispatchEvent(new Event('aglit-native-webauthn-ready')); });
  };
  api.refreshCapability();
  window.addEventListener('pagehide', function () { pending.forEach(function (entry, id) { clearTimeout(entry.timer); if (entry.cleanup) entry.cleanup(); send(id, 'cancel'); entry.reject(new DOMException('Page closed', 'AbortError')); }); pending.clear(); });
})();
`;
