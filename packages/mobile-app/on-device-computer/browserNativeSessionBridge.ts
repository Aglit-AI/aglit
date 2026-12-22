import { parseChatRoute } from '@aglit-ai/types';
import type { MobileDesktopSnapshot } from './mobileCapture';
import { buildMobileSessionMaterialScript } from '../utils/mobileSessionMaterialScript';
import schema from '@aglit-ai/types/schema/mobile-browser-account-bridge.schema.json';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { validateNativeInput } from './schemaValidation';
import { createMobileNativeCrypto, type MobileNativeCryptoRequest } from '../utils/mobileNativeCrypto';
import { mobileDeviceIdentityStorageKey, verifyMobileDeviceIdentity } from '../utils/mobileDeviceIdentity';
import { readMobileWebSessionSnapshot, readTokenIssuedAt } from '../remote-access/mobileWebSessionSync';
import { deriveAESKey } from '../utils/mobileSessionCrypto';
import type { RemoteSessionRecord } from '../remote-access/deviceSessionSelection';
import { publicMobileSigningMaterial, publicMobileEncryptionMaterial } from '../utils/mobileWebViewSecurity';
import { signVerifiedMobileDeviceRequest } from '../utils/signVerifiedMobileDeviceRequest';
import type { NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';

export type BrowserAccountNativeEvent = {
  tab_id: string; view_id: string; page_generation: number; origin: string; url: string; data: string;
};
type Options = {
  accountId: string; origin: string; getContext(): NativeDeviceAssetContext;
  clientInstanceId(): string | null;
  ensureSession(deviceId: string, signal?: AbortSignal): Promise<void>;
  commitSession(deviceId: string, previous: RemoteSessionRecord, next: RemoteSessionRecord): boolean;
};
type Envelope = { version: 1; scope_id: string; document_id: string; message: Record<string, any> };

/** Serialized into the trusted top document. Contains public identity, never private keys. */
const BROWSER_ACCOUNT_BOOTSTRAP_SOURCE = String.raw`function(config) {
  const w = window;
  if (w !== w.top || location.origin !== config.origin) return;
  if (w.__AGLIT_BROWSER_NATIVE_SCOPE__ === config.scope_id) {
    w.__API_BASE_URL__ = config.api_base_url;
    w.__AGLIT_NATIVE_API_BASE_URL__ = config.api_base_url;
    w.__AGLIT_REMOTE_USER_TOKEN__ = config.access_token;
    if (typeof w.__AGLIT_BROWSER_NATIVE_REHELLO__ === 'function') w.__AGLIT_BROWSER_NATIVE_REHELLO__();
    return;
  }
  const documentId = Array.from(crypto.getRandomValues(new Uint8Array(16))).map(x => x.toString(16).padStart(2, '0')).join('');
  w.__AGLIT_BROWSER_NATIVE_SCOPE__ = config.scope_id;
  w.__AGLIT_BROWSER_NATIVE_DOCUMENT__ = documentId;
  w.__AGLIT_NATIVE_SESSION_SCOPE__ = config.scope_id;
  w.__AGLIT_MOBILE_CLIENT__ = true;
  w.__API_BASE_URL__ = config.api_base_url;
    w.__AGLIT_NATIVE_API_BASE_URL__ = config.api_base_url;
  // Gate site authentication until the approved device material arrives.
  w.__AGLIT_MOBILE_BRIDGE_READY__ = false;
  w.__AGLIT_REMOTE_USER_EMAIL__ = config.account;
  w.__AGLIT_REMOTE_USER_TOKEN__ = config.access_token;
  w.__AGLIT_REMOTE_CLIENT_ID__ = config.client_id;
  if (config.client_id) { try { localStorage.setItem('aglit.remoteSession.clientId', config.client_id); } catch {} }
  w.__AGLIT_RESTORED_SIGNING_KEYS__ = config.signing;
  w.__AGLIT_RESTORED_ENCRYPTION_KEYS__ = config.encryption;
  const pending = new Map();
  let sequence = 0;
  function post(message) {
    const channel = w.aglitNativeAccount || (w.webkit && w.webkit.messageHandlers && w.webkit.messageHandlers.aglitNativeAccount);
    if (!channel) throw new Error('Native session transport unavailable');
    channel.postMessage(JSON.stringify({ version: 1, scope_id: config.scope_id, document_id: documentId, message }));
  }
  function finish(id, error, result) {
    const entry = pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer); pending.delete(id);
    if (error) entry.reject(error); else entry.resolve(result);
  }
  function rpc(message, characters = 0) {
    return new Promise((resolve, reject) => {
      const id = 'browser-' + (++sequence);
      message.id = id;
      const timer = setTimeout(() => finish(id, new Error('Native session request timed out')),
        // Native works on large bodies in slices and allows itself the same time.
        Math.max(15000, 10000 + characters * 0.03));
      pending.set(id, { resolve, reject, timer });
      try { post(message); }
      catch { finish(id, new Error('Native session unavailable')); }
    });
  }
  w.__AGLIT_BROWSER_NATIVE_RECEIVE__ = function (response) {
    if (response.document_id !== documentId) return;
    finish(response.id, response.error ? new Error(response.error) : null, response.result);
  };
  w.ReactNativeWebView = Object.freeze({ postMessage(raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (message && message.type === 'requestRemoteSessionMaterial') post(message);
  } });
  w.__AGLIT_MOBILE_SIGN_REQUEST__ = function (payload) {
    return rpc({ type: 'signRequest', scopeId: config.scope_id, deviceId: w.__AGLIT_REMOTE_DEVICE_ID__ || w.__AGLIT_REMOTE_SESSION_DEVICE_ID__,
      bodyJson: payload.bodyJson || '{}', nonce: payload.nonce || '', dataToSign: payload.dataToSign || '' });
  };
  w.__AGLIT_MOBILE_CRYPTO_REQUEST__ = function (request) {
    const message = { type: 'remoteSessionCrypto', operation: request.operation, scopeId: config.scope_id,
      deviceId: w.__AGLIT_REMOTE_DEVICE_ID__ || w.__AGLIT_REMOTE_SESSION_DEVICE_ID__,
      sessionId: w.__AGLIT_REMOTE_SESSION_ID__ || w.__AGLIT_RESTORED_REMOTE_SESSION_ID__ || null };
    for (const key of ['payload', 'envelope', 'dataBase64', 'keyHandle']) if (request[key] !== undefined) message[key] = request[key];
    return rpc(message, JSON.stringify(message).length);
  };
  function hello() {
    post({ type: 'browserAccountHello' });
    const onDevicePage = /^\/(?:desktop|tasks|files)\/?$/.test(location.pathname);
    const target = onDevicePage && new URLSearchParams(location.search).get('deviceId');
    const deviceId = w.__AGLIT_REMOTE_DEVICE_ID__ || target;
    if (deviceId) post({ type: 'requestRemoteSessionMaterial', deviceId });
  }
  w.__AGLIT_BROWSER_NATIVE_REHELLO__ = hello;
  hello();
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', hello, { once: true });
}`;

/** Runs only in the exact admitted top document. Capture the video layer, not the WebView bitmap. */
const CAPTURE_CONSOLE_VIDEO_SOURCE = String.raw`function(id, expected) {
  const deadline = Date.now() + 8000;
  function capture() {
    const url = new URL(location.href);
    if (url.origin !== expected.origin || url.pathname !== expected.path ||
        url.searchParams.get('employeeId') !== expected.employee || url.searchParams.get('sessionId') ||
        url.searchParams.get('deviceId') !== expected.device ||
        (window.__AGLIT_REMOTE_DEVICE_ID__ || window.__AGLIT_REMOTE_SESSION_DEVICE_ID__) !== expected.target ||
        url.searchParams.get('desktopFullscreen') !== '1') return;
    const channel = window.aglitNativeAccount || window.webkit?.messageHandlers?.aglitNativeAccount;
    const video = document.querySelector(
      '[data-aglit-stream-fullscreen="true"] video[data-testid^="webrtc-live-stream-video"]'
    );
    if (!channel || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      if (Date.now() < deadline) setTimeout(capture, 200);
      return;
    }
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(2, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(2, Math.round(video.videoHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const base64 = canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
    channel.postMessage(JSON.stringify({
      version: 1, scope_id: window.__AGLIT_BROWSER_NATIVE_SCOPE__,
      document_id: window.__AGLIT_BROWSER_NATIVE_DOCUMENT__,
      message: { type: 'browserVideoPreview', id, base64, width: canvas.width, height: canvas.height },
    }));
  }
  capture();
}`;

/** One native account generation; each tab/document has a separate response lifetime. */
export function createBrowserNativeSessionBridge(options: Options) {
  const original = options.getContext();
  let revoked = false, owners = 0;
  let signing = original.signing, encryption = original.encryption;
  const tabs = new Map<string, ReturnType<typeof makeTab>>();
  function current() {
    const value = options.getContext();
    if (revoked || value.accountId !== options.accountId || value.scopeId !== original.scopeId ||
        signing && (value.signing?.publicKeyBase64 !== signing.publicKeyBase64 || value.signing?.privateKeyBase64 !== signing.privateKeyBase64) ||
        encryption && (value.encryption?.publicKeyBase64 !== encryption.publicKeyBase64 || value.encryption?.privateKeyBase64 !== encryption.privateKeyBase64))
      throw new Error('Native browser account changed');
    signing ??= value.signing; encryption ??= value.encryption;
    return value;
  }
  function makeTab(tabId: string) {
    const scopeId = 'browser-' + Crypto.randomUUID();
    let documentId = '', viewId = '', generation = -1, target: string | null = null, closed = false, owners = 0;
    let preview: { id: string; finish(frame?: MobileDesktopSnapshot): void } | undefined;
    const close = () => { closed = true; preview?.finish(); tabs.delete(tabId); };
    const active = () => { if (closed) throw new Error('Native browser tab closed'); return current(); };
    const crypto = createMobileNativeCrypto(() => {
      const context = active(), session = target ? context.sessions[target] : undefined;
      return { scopeId, accountId: context.accountId, deviceId: target, sessionId: session?.sessionId ?? null,
        sessionToken: session?.sessionToken ?? null, privateKeyBase64: context.encryption?.privateKeyBase64 ?? undefined,
        publicKeyBase64: context.encryption?.publicKeyBase64, serverPublicKeyBase64: session?.serverPublicKey };
    });
    async function sessionFor(deviceId: string) {
      let context = active();
      if (!context.deviceIds.includes(deviceId)) throw new Error('Employee unavailable');
      await options.ensureSession(deviceId);
      context = active();
      const session = context.sessions[deviceId];
      if (!session?.sessionId || !session.sessionToken || !session.serverPublicKey ||
          session.verifiedAccountId !== options.accountId || !/^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? ''))
        throw new Error('Native device verification required');
      const pin = await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(options.accountId, deviceId));
      const latest = active();
      if (pin !== session.verifiedIdentityFingerprint || latest.sessions[deviceId] !== session || !latest.deviceIds.includes(deviceId))
        throw new Error('Native device verification required');
      return { context: latest, session };
    }
    function configuration() {
      const context = active();
      const authorization = Object.entries(context.headers).find(([key]) => key.toLowerCase() === 'authorization')?.[1] ?? '';
      const config = { origin: options.origin, scope_id: scopeId, account: options.accountId,
        api_base_url: context.runtimeBaseUrl,
        access_token: authorization.replace(/^Bearer /i, ''), client_id: options.clientInstanceId(),
        signing: publicMobileSigningMaterial(context.signing),
        encryption: publicMobileEncryptionMaterial(context.encryption ? { publicKeyBase64: context.encryption.publicKeyBase64 } : null) };
      return JSON.stringify({ origin: options.origin, scope_id: scopeId,
        script: '(' + BROWSER_ACCOUNT_BOOTSTRAP_SOURCE + ')(' + JSON.stringify(config) + ');true;' });
    }
    return {
      configuration,
      close,
      retain() {
        active(); owners++;
        return () => { owners--; void Promise.resolve().then(() => { if (owners === 0) close(); }); };
      },
      captureVideo(url: string, inject: (scope: string, view: string, generation: number, document: string, script: string) => Promise<void>) {
        const context = active();
        const page = new URL(url);
        const route = parseChatRoute(page.pathname, page.searchParams);
        const device = page.searchParams.get('deviceId');
        if (preview || !documentId || !target || !context.deviceIds.includes(target) ||
            page.origin !== options.origin || !route?.employeeId || route.sessionId ||
            page.searchParams.get('desktopFullscreen') !== '1') return;
        const expected = { origin: page.origin, path: page.pathname, target, device, employee: route.employeeId };
        const id = Crypto.randomUUID();
        const document = documentId;
        return new Promise<MobileDesktopSnapshot | undefined>(resolve => {
          const finish = (frame?: MobileDesktopSnapshot) => {
            clearTimeout(timer);
            if (preview?.id === id) preview = undefined;
            resolve(frame);
          };
          const timer = setTimeout(finish, 9000);
          preview = { id, finish };
          const script = 'if(window.__AGLIT_BROWSER_NATIVE_DOCUMENT__===' + JSON.stringify(document) +
            '){(' + CAPTURE_CONSOLE_VIDEO_SOURCE + ')(' + JSON.stringify(id) + ',' + JSON.stringify(expected) + ')};true;';
          void inject(scopeId, viewId, generation, document, script).catch(() => finish());
        });
      },
      async handle(event: BrowserAccountNativeEvent): Promise<string | undefined> {
        active();
        if (event.tab_id !== tabId || event.origin !== options.origin || new URL(event.url).origin !== options.origin ||
            event.data.length > 13 * 1024 * 1024 || !Number.isSafeInteger(event.page_generation) || event.page_generation < 0)
          throw new Error('Invalid native browser source');
        const envelope = JSON.parse(event.data) as Envelope;
        validateNativeInput(schema, envelope);
        if (envelope.scope_id !== scopeId) throw new Error('Native browser scope mismatch');
        const message = envelope.message;
        if (message.type === 'browserAccountHello') {
          if (viewId !== event.view_id || documentId !== envelope.document_id) { target = null; preview?.finish(); }
          viewId = event.view_id; generation = event.page_generation; documentId = envelope.document_id;
          return;
        }
        if (event.view_id !== viewId || event.page_generation !== generation || envelope.document_id !== documentId)
          throw new Error('Stale native browser document');
        if (message.type === 'browserVideoPreview') {
          // Native validated the origin and exact document above. The injected
          // request binds the route at capture time, including SPA navigation.
          if (preview && preview.id === message.id)
            preview.finish({ base64: message.base64, width: message.width, height: message.height, mimeType: 'image/jpeg' });
          return;
        }
        const captured = { viewId, generation, documentId, url: event.url };
        const sameDocument = () => {
          active();
          if (viewId !== captured.viewId || generation !== captured.generation || documentId !== captured.documentId)
            throw new Error('Native browser document changed');
        };
        let result: unknown, error: string | undefined;
        try {
          sameDocument();
          const deviceId = message.deviceId;
          if (typeof deviceId !== 'string' || !active().deviceIds.includes(deviceId)) throw new Error('Employee unavailable');
          if (message.type === 'requestRemoteSessionMaterial') target = deviceId;
          if (target !== deviceId) throw new Error('Native browser device changed');
          const verified = await sessionFor(deviceId);
          sameDocument();
          if (target !== deviceId) throw new Error('Native browser device changed');
          if (message.type === 'requestRemoteSessionMaterial') {
            const material = { verifiedIdentity: { accountId: options.accountId, fingerprint: verified.session.verifiedIdentityFingerprint! }, remoteDeviceId: deviceId, remoteSessionId: verified.session.sessionId,
              remoteSessionToken: verified.session.sessionToken, clientInstanceId: options.clientInstanceId(),
              signingKeys: publicMobileSigningMaterial(verified.context.signing),
              encryptionKeys: publicMobileEncryptionMaterial({ publicKeyBase64: verified.context.encryption?.publicKeyBase64,
                serverPublicKeyBase64: verified.session.serverPublicKey }) };
            return 'if(window.__AGLIT_BROWSER_NATIVE_DOCUMENT__===' + JSON.stringify(documentId) +
              '&&location.href===' + JSON.stringify(captured.url) + '){' + buildMobileSessionMaterialScript(material) + '}true;';
          }
          if (message.scopeId !== scopeId || message.sessionId !== undefined && message.sessionId !== verified.session.sessionId)
            throw new Error('Native browser session changed');
          if (message.type === 'signRequest') {
            if (!verified.context.signing?.privateKeyBase64) throw new Error('Native signing unavailable');
            result = signVerifiedMobileDeviceRequest({ accountId: options.accountId, deviceId, session: verified.session,
              signing: { privateKeyBase64: verified.context.signing.privateKeyBase64, algorithm: verified.context.signing.algorithm === 'RSA-SHA256' ? 'RSA-SHA256' : verified.context.signing.algorithm === 'Ed25519' ? 'Ed25519' : undefined },
              dataToSign: message.dataToSign, nonce: message.nonce, bodyJson: message.bodyJson });
          } else if (message.operation === 'commitBootstrap') {
            const stillCurrent = () => {
              try {
                sameDocument();
                const context = active();
                return target === deviceId && context.accountId === verified.context.accountId &&
                  context.signing === verified.context.signing && context.encryption === verified.context.encryption &&
                  context.sessions[deviceId] === verified.session && context.deviceIds.includes(deviceId);
              } catch { return false; }
            };
            const snapshot = readMobileWebSessionSnapshot(message.payload, {
              scopeId, deviceId, accountId: options.accountId,
              clientEncryptionPublicKey: verified.context.encryption?.publicKeyBase64 ?? null,
            });
            if (!snapshot || !verified.context.encryption?.privateKeyBase64 ||
                !verified.context.signing?.publicKeyBase64 || !stillCurrent() ||
                snapshot.verifiedIdentityFingerprint &&
                  snapshot.verifiedIdentityFingerprint !== verified.session.verifiedIdentityFingerprint)
              throw new Error('Native browser bootstrap rejected');
            const fingerprint = await verifyMobileDeviceIdentity({
              accountId: options.accountId,
              expected: {
                deviceId, authenticatedEmail: options.accountId, sessionId: snapshot.sessionId,
                sessionToken: snapshot.sessionToken, clientEncryptionPublicKey: verified.context.encryption.publicKeyBase64!,
                clientSigningPublicKey: verified.context.signing.publicKeyBase64,
                serverEncryptionPublicKey: snapshot.serverPublicKey,
              },
              proof: snapshot.deviceIdentityProof,
              // Browser pages can renew only the computer identity already approved in native storage.
              verifiedIdentityFingerprint: verified.session.verifiedIdentityFingerprint,
              identityVerifiedByUser: false,
              isScopeCurrent: stillCurrent,
            });
            if (!stillCurrent() || fingerprint !== verified.session.verifiedIdentityFingerprint ||
                await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(options.accountId, deviceId)) !== fingerprint ||
                !stillCurrent())
              throw new Error('Native browser bootstrap rejected');
            const key = deriveAESKey(verified.context.encryption.privateKeyBase64, snapshot.serverPublicKey);
            key.fill(0);
            if (!options.commitSession(deviceId, verified.session, {
              sessionId: snapshot.sessionId, sessionToken: snapshot.sessionToken,
              tokenIssuedAt: readTokenIssuedAt(verified.session, snapshot.sessionToken, snapshot.deviceIdentityProof),
              serverPublicKey: snapshot.serverPublicKey, verifiedIdentityFingerprint: fingerprint,
              verifiedIdentityPublicKey: snapshot.deviceIdentityProof.identityPublicKey,
              verifiedAccountId: options.accountId,
            })) throw new Error('Native browser bootstrap changed');
            result = true;
          } else result = await crypto.request(message as MobileNativeCryptoRequest);
        } catch { error = 'Native device session unavailable; verify this computer in Aglit'; }
        sameDocument();
        if (message.type === 'requestRemoteSessionMaterial') return 'if(window.__AGLIT_BROWSER_NATIVE_DOCUMENT__===' +
          JSON.stringify(documentId) + '){dispatchEvent(new CustomEvent("aglitMobileBridgeRuntimeUpdated",{detail:{ready:false,deviceId:' +
          JSON.stringify(message.deviceId) + '}}));}true;';
        return 'window.__AGLIT_BROWSER_NATIVE_RECEIVE__&&window.__AGLIT_BROWSER_NATIVE_RECEIVE__(' +
          JSON.stringify({ document_id: documentId, id: message.id, result, error }) + ');true;';
      },
    };
  }
  const close = () => { revoked = true; for (const tab of [...tabs.values()]) tab.close(); };
  return {
    retain() {
      current(); owners++;
      return () => { owners--; void Promise.resolve().then(() => { if (owners === 0) close(); }); };
    },
    forTab(tabId: string) {
      current();
      if (!/^tab-[a-f0-9-]{36}$/i.test(tabId)) throw new Error('Invalid native browser tab');
      const found = tabs.get(tabId);
      if (found) return found;
      if (tabs.size >= 8) throw new Error('Native browser tab limit');
      const tab = makeTab(tabId); tabs.set(tabId, tab); return tab;
    },
    close,
  };
}
