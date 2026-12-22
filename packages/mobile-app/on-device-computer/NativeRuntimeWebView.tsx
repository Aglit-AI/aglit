import { useDevicePalette, receiveDeviceAppearanceMessage } from '../styles/devicePalette';
import { buildMobileAppearanceBootstrap, buildMobileAppearanceSync } from '../styles/mobileAppearanceBootstrap';
import { recordNativeComputerBridge } from './nativeComputerDiagnostics';
import { markEmployeeOpen } from './mobileStartupTiming';
import { NATIVE_RUNTIME_UI_HOST_URL } from '../config/mobileRuntimeConfig';
import { MOBILE_DEEP_LINK_SCHEME } from '../config/mobileAppIdentity';
import {mobileAccountServerController} from './accountServer';
import {readMobileAccountServer} from '../config/accountServerSelection';
import { MobileStartupStatus } from '../components/MobileStartupStatus';
import { mobileAppBoundDomains } from '../config/mobileBrowserPolicy';
import { signInToMobileAccount } from './mobileAccountAuth';
import { MOBILE_PROVIDER_SIGN_IN_TIMEOUT_MS } from '../../host-setup-shared/src/contracts/mobile-agent-setup';
import { createComputerDocumentBridge } from './computerDocumentBridge';
import { MOBILE_WEB_SURFACE_CSS } from '../utils/mobileWebSurface';
import type { MobileComputersBridge } from '../../host-setup-shared/src/contracts/mobile-computers';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, BackHandler, DeviceEventEmitter, findNodeHandle, Keyboard, Linking, NativeEventEmitter, NativeModules, Platform, StyleSheet, TextInput, UIManager, View } from 'react-native';
import * as WebRTC from 'react-native-webrtc';
import { LocalCodexNativeVoice } from '../voice/localCodexNativeVoice';
import type { NativeWebRTCModule } from '../voice/nativeRealtimeVoiceEnvironment';
import { useMobileNativeVoiceSession } from '../hooks/useMobileNativeVoiceSession';
import { buildMobileWebViewAppStateScript } from '../utils/mobileWebViewDocumentBridge';
import { useMobileLegalDocuments } from '../components/MobileLegalDocuments';
import { buildRetainedMobileRouteScript, retainedMobileWebNavigationDecision, externalMobileWebUrl, isTrustedMobileWebUrl } from '../utils/mobileWebViewSecurity';
import * as Crypto from 'expo-crypto';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { PrivateNativeRuntimeBridge, PrivateNativeRuntimeRequest, PrivateNativeRuntimeStreamEvent } from '../../host-setup-shared/src/contracts/private-native-runtime';
import { parseMobileAgentSetupStateInput, parseMobileProviderAccountSelection } from '../../host-setup-shared/src/contracts/mobile-agent-setup';

const MAX_MESSAGE = 8 * 1024 * 1024;
const MAX_CHUNK = 60 * 1024;
const MAX_BACKLOG = 256 * 1024;
const ID = /^[a-zA-Z0-9-]{1,80}$/;
type Frame = { version: 1; token: string; document: string; id: string; method: string; payload?: unknown };
type Stream = { close?: () => void; closed: boolean };
type Packet = { id: string; seq: number; payload: PrivateNativeRuntimeStreamEvent; size: number };
export type NativeRuntimeWebViewProps = {
  nativeRuntime: PrivateNativeRuntimeBridge;
  computers?: MobileComputersBridge;
  readVerifiedAsset?: (input: { deviceId: string; path: string }) => Promise<{ dataBase64: string; contentType: string }>;
  active?: boolean;
  authorized?: boolean;
  agentSettingsRequest?: number;
  /** Native composition input. Never accept this URL from a website or route parameter. */
  sourceUrl: string;
  routeUrl?: string;
  onOpenComputer?: () => void;
  onGetMemorySharing?: () => Promise<{shared:boolean}>;
  onPrepareMemorySharing?: (enabled:boolean) => Promise<() => Promise<void>>;
  onProjectSyncRequested?: (listener: () => void) => () => void;
  onSignIn?: () => void;
  onDocumentReset?: () => void;
  onViewerDiagnostic?: (stage: string) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onClose?: () => void;
};

function bytes(text: string) {
  let size = 0;
  for (const character of text) { const code = character.codePointAt(0)!; size += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4; }
  return size;
}
function pinnedOrigin(sourceUrl: string) {
  const url = new URL(sourceUrl);
  const developmentOrigin = __DEV__ ? NATIVE_RUNTIME_UI_HOST_URL : undefined;
  const configuredDevelopmentOrigin = developmentOrigin ? new URL(developmentOrigin).origin : null;
  const localDevelopment = __DEV__ && url.protocol === 'http:' &&
    (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      (url.origin === configuredDevelopmentOrigin && /^\[fd[0-9a-f:]+\]$/i.test(url.hostname)));
  if (url.username || url.password || (url.protocol !== 'https:' && !localDevelopment)) throw new Error('A trusted HTTPS UI URL or configured local development URL is required');
  return url.origin;
}

// The signed iOS Dev loader already trusts Metro as a source of native JS.
// Only this private local-computer document can recover on that origin.
function privateDevRecoveryUrl(sourceUrl: string): URL | null {
  if (Platform.OS !== 'ios' || MOBILE_DEEP_LINK_SCHEME !== 'aglit-ai-dev' || mobileAppBoundDomains) return null;
  const source = new URL(sourceUrl);
  if (!['https://dev.aglit.ai', 'https://console.aglit.app'].includes(source.origin) ||
    source.pathname !== '/setup/local-employee' || source.searchParams.get('client') !== 'mobile') return null;
  return new URL('/setup/local-employee?client=mobile', 'https://metro.aglit.app');
}
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }

function bootstrap(origin: string, secret: string, openComputer: boolean, connect: boolean, diagnostics: boolean, setup: boolean, voice: boolean, signIn: boolean, memorySharing: boolean) {
  return `(function(){
    if(window!==window.top||location.origin!==${JSON.stringify(origin)})return;
    window.__AGLIT_PHONE_ACCOUNT_SETTINGS__ = true;
    if(!Object.prototype.hasOwnProperty.call(window,'__AGLIT_NATIVE_ACCOUNT_ORIGIN__'))Object.defineProperty(window,'__AGLIT_NATIVE_ACCOUNT_ORIGIN__',{value:${JSON.stringify(readMobileAccountServer().origin)},writable:false,configurable:false});
    if(window.aglitNativeRuntime){dispatchEvent(new CustomEvent('aglitNativeRuntimeBootstrap',{detail:${JSON.stringify(secret)}}));return;}
    function mobileViewport(){if(!document.documentElement)return;document.documentElement.style.setProperty('--aglit-native-webview-height',Math.max(1,window.visualViewport?.height||innerHeight)+'px');}
    function mobilePresentation(){
      if(!document.documentElement)return;
      document.documentElement.classList.add('aglit-mobile-webview-embed','aglit-native-mini-computer');
      document.documentElement.setAttribute('data-aglit-native-platform',${JSON.stringify(Platform.OS)});
      if(document.body)document.body.classList.add('aglit-mobile-webview-embed');
      var surfaceStyle=document.getElementById('aglit-native-web-surface');
      if(!surfaceStyle){surfaceStyle=document.createElement('style');surfaceStyle.id='aglit-native-web-surface';(document.head||document.documentElement).appendChild(surfaceStyle);}
      surfaceStyle.textContent=${JSON.stringify(MOBILE_WEB_SURFACE_CSS + `
        html.aglit-native-mini-computer:not(.aglit-stream-fullscreen-active),
        html.aglit-native-mini-computer:not(.aglit-stream-fullscreen-active) body,
        html.aglit-native-mini-computer .aglit-new-chat-surface:not(.is-remote-launched-desktop) { background: var(--aglit-color-canvas) !important; }
        html.aglit-native-mini-computer .aglit-new-chat-surface::before,
        html.aglit-native-mini-computer .aglit-new-chat-grain { display: none !important; }
      `)};
    }
    mobilePresentation();mobileViewport();addEventListener('DOMContentLoaded',function(){mobilePresentation();mobileViewport();},{once:true});
    addEventListener('resize',mobileViewport);window.visualViewport?.addEventListener('resize',mobileViewport);
    var token=${JSON.stringify(secret)},documentId=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join(''),sequence=0,alive=true;
    var pending=new Map(),streams=new Map(),invalidated=new Set();
    function post(id,method,payload){if(!alive)return;window.ReactNativeWebView.postMessage(JSON.stringify({version:1,token:token,document:documentId,id:id,method:method,...(payload===undefined?{}:{payload:payload})}));}
    addEventListener('aglitNativeRuntimeBootstrap',function(event){if(event.detail===token){alive=true;post('bootstrap','hello');}});
    function closeStream(id){streams.delete(id);post(id,'close');}
    function call(method,payload){return new Promise(function(resolve,reject){
      if(!alive){reject(new Error('Native runtime disconnected'));return;}
      var id='request-'+(++sequence),timer=setTimeout(function(){pending.delete(id);post(id,'cancel');reject(new Error('Native request timed out'));},method==='signInWithProvider'?300000:method==='setupConnect'?${MOBILE_PROVIDER_SIGN_IN_TIMEOUT_MS + 240000}:method==='setupSave'?180000:60000);
      pending.set(id,{resolve:resolve,reject:reject,timer:timer});post(id,method,payload);
    });}
    function invalidate(){if(!alive)return;alive=false;
      pending.forEach(function(item){clearTimeout(item.timer);item.reject(new Error('Native runtime disconnected'));});pending.clear();
      streams.forEach(function(listener){try{listener({type:'error'});}catch(_){}});streams.clear();
      invalidated.forEach(function(listener){try{listener();}catch(_){}});
    }
    Object.defineProperty(window,'__aglitNativeRuntimeReceive',{configurable:false,value:function(frame){
      if(!alive||frame.token!==token||frame.document!==documentId)return;
      if(frame.type==='invalidated'){invalidate();return;}
      if(frame.type==='event'){
        var listener=streams.get(frame.id);
        try{if(listener)listener(frame.payload);}catch(_){closeStream(frame.id);}finally{post(frame.id,'ack',{seq:frame.seq});}
        if(frame.payload.type==='end'||frame.payload.type==='error')streams.delete(frame.id);
        return;
      }
      var item=pending.get(frame.id);if(!item)return;pending.delete(frame.id);clearTimeout(item.timer);
      if(frame.type==='resolve')item.resolve(frame.payload);else item.reject(new Error(frame.message||'Native request failed'));
    }});
    var bridge={version:1,kind:'mobile',getConnectionState:function(){return call('state');},request:function(input){return call('request',input);},
      openStream:function(input,listener){return new Promise(function(resolve,reject){
        if(!alive){reject(new Error('Native runtime disconnected'));return;}
        var id='stream-'+(++sequence),timer=setTimeout(function(){pending.delete(id);closeStream(id);reject(new Error('Native stream timed out'));},60000);
        streams.set(id,listener);pending.set(id,{resolve:function(){resolve(function(){closeStream(id);});},reject:function(error){streams.delete(id);reject(error);},timer:timer});post(id,'openStream',input);
      });},onInvalidated:function(listener){invalidated.add(listener);return function(){invalidated.delete(listener);};}
      ${openComputer ? ",openComputer:function(){return call('openComputer');}" : ''}
      ${connect ? ",connect:function(){return call('connect');}" : ''}
      ${memorySharing ? ",memorySharingState:function(){return call('memorySharingState');},requestMemorySharing:function(enabled){return call('requestMemorySharing',{enabled:enabled===undefined?true:enabled});}" : ''}
      ${voice ? ",voice:{answerOffer:function(input){return call('voiceOffer',input);},stop:function(callId){return call('voiceStop',{callId:callId});}}" : ''}
      ${setup ? ",setup:{version:1,kind:'mobile',getState:function(input){return call('setupState',input);},connectProvider:function(input){return call('setupConnect',input);},selectAccount:function(input){return call('setupSelectAccount',input);},saveConfiguration:function(input){return call('setupSave',input);},resetProviderSelection:function(){return call('setupReset');},cancel:function(){return call('setupCancel');}}" : ''}
    };
    var signInAvailable=${JSON.stringify(signIn)};
    Object.defineProperty(bridge,'signIn',{enumerable:true,get:function(){return signInAvailable?function(){return call('signIn');}:undefined;}});
    Object.defineProperty(bridge,'signInWithProvider',{enumerable:true,get:function(){return signInAvailable?function(provider){return call('signInWithProvider',{provider:provider});}:undefined;}});
    addEventListener('aglitNativeAccountAvailability',function(event){if(event.detail?.token===token)signInAvailable=event.detail.available===true;});
    ${voice ? `window.__AGLIT_NATIVE_VOICE_HOST_REVISION__=7;
    window.__AGLIT_NATIVE_REALTIME_VOICE__=Object.freeze({
      start:function(ownerId,scope){return call('nativeVoiceStart',{ownerId:ownerId,employeeId:scope.employeeId,sessionId:scope.sessionId,voice:scope.voice});},
      stop:function(ownerId){void call('nativeVoiceStop',{ownerId:ownerId}).catch(function(){});}
    });` : ''}
    Object.defineProperty(bridge,'accountServer',{value:function(input){return call('accountServer',input);}});
    Object.defineProperty(window,'aglitNativeRuntime',{configurable:false,value:Object.freeze(bridge)});
    post('bootstrap','hello');
    dispatchEvent(new Event('aglitMobileBridgeReady'));
    var lastFullscreen;
    function presentation(){if(!document.documentElement)return;var fullscreen=document.documentElement.classList.contains('aglit-stream-fullscreen-active');
      if(fullscreen!==lastFullscreen){lastFullscreen=fullscreen;post('presentation','presentation',{fullscreen:fullscreen});}}
    var presentationObserver=new MutationObserver(presentation);
    function observePresentation(){if(!document.documentElement)return;presentationObserver.observe(document.documentElement,{attributes:true,attributeFilter:['class']});presentation();}
    observePresentation();addEventListener('DOMContentLoaded',observePresentation,{once:true});
    ${diagnostics ? `window.__AGLIT_NATIVE_INPUT_DIAGNOSTICS__=true;var lastDiagnostic='';var diagnosticTimer=setInterval(function(){
      if(!alive){clearInterval(diagnosticTimer);return;}
      var steps=window.__aglitRemoteDesktopWebRtcDebugState?.viewerSteps||[];
      var step=steps.length?steps.slice(-4).map(function(item){return item.step;}).join(' ').slice(-384):'not-mounted';
      var entry=document.querySelector('script[type=module][src]')?.getAttribute('src')||'none';
      var stage=entry+' '+document.visibilityState+' rtc:'+typeof window.RTCPeerConnection+' '+step;
      if(stage!==lastDiagnostic){lastDiagnostic=stage;post('viewer-diagnostic','diagnostic',{stage:stage});}
    },1000);` : ''}

    // The native host revokes this document on real navigation/reset. iOS may
    // hide a retained page while native audio continues; hiding is not revocation.
  })();true;`;
}

/** The original product UI receives only the private runtime capability. The controlled browser is a different native surface. */
export function NativeRuntimeWebView({ authorized = true, nativeRuntime, sourceUrl, routeUrl, computers, readVerifiedAsset, active = true, agentSettingsRequest = 0, onOpenComputer, onGetMemorySharing, onPrepareMemorySharing, onProjectSyncRequested, onSignIn, onDocumentReset, onViewerDiagnostic, onFullscreenChange, onClose }: NativeRuntimeWebViewProps) {
  const palette = useDevicePalette();
  const openLegalDocument = useMobileLegalDocuments();
  const [startupError, setStartupError] = useState<string | null>(null);

  const configuredOrigin = useMemo(() => pinnedOrigin(sourceUrl), [sourceUrl]);
  const recoveryUrl = useMemo(() => privateDevRecoveryUrl(sourceUrl), [sourceUrl]);
  const authority = useRef({ runtime: nativeRuntime, authorized });
  authority.current = { runtime: nativeRuntime, authorized };
  // The source is a launch document. Subsequent trusted routes use History,
  // otherwise a task notification tears down every chat stream and viewer.
  const [documentSource, setDocumentSource] = useState(() => ({ uri: sourceUrl }));
  const startupRecoveryAttempted = useRef(false);
  const origin = pinnedOrigin(documentSource.uri);
  const usingRecovery = origin !== configuredOrigin;
  if (usingRecovery && (!recoveryUrl || origin !== recoveryUrl.origin ||
    new URL(documentSource.uri).pathname !== recoveryUrl.pathname)) throw new Error('Native runtime origin changed');
  const guardRecoveryBoot = (script: string) => usingRecovery
    ? `if(location.pathname===${JSON.stringify(recoveryUrl?.pathname)}&&new URLSearchParams(location.search).get('client')==='mobile'){${script}}true;`
    : script;
  const requestedRoute = new URL(routeUrl ?? sourceUrl);
  if (!isTrustedMobileWebUrl(requestedRoute.href, configuredOrigin)) throw new Error('Native runtime route origin changed');
  const rendererRoute = new URL(origin);
  rendererRoute.pathname = requestedRoute.pathname;
  rendererRoute.search = requestedRoute.search;
  rendererRoute.hash = requestedRoute.hash;
  const desiredRoute = rendererRoute.href;
  const routePending = useRef(Boolean(routeUrl && routeUrl !== sourceUrl));
  const previousSourceUrl = useRef(desiredRoute);
  if (previousSourceUrl.current !== desiredRoute) {
    previousSourceUrl.current = desiredRoute;
    routePending.current = true;
  }
  const routeScript = `(() => {
    const target = new URL(${JSON.stringify(desiredRoute)});
    if (location.origin !== target.origin || location.href === target.href) return true;
    const current = new URL(location.href);
    if (${usingRecovery} && current.searchParams.has('_aglitStart')) {
      current.searchParams.delete('_aglitStart');
      if (current.href === target.href) {
        history.replaceState(history.state, '', target.href);
        return true;
      }
    }
    history.pushState(history.state, '', target.pathname + target.search + target.hash);
    dispatchEvent(new PopStateEvent('popstate'));
    dispatchEvent(new Event('aglit:remote-route-change'));
    return true;
  })();true;`;
  const applyPendingRoute = () => {
    if (!routePending.current || !host.current.document) return;
    routePending.current = false;
    ref.current?.injectJavaScript(routeScript);
  };
  useEffect(applyPendingRoute, [routeScript]);
  // Keep document identity through route, account and native runtime updates.
  // Revoke/rebind capabilities without generating a new WebView key.
  const capability = useRef<{ origin: string; secret: string } | null>(null);
  if (!capability.current || capability.current.origin !== origin) {
    capability.current = { origin, secret: Crypto.randomUUID() };
  }
  const secret = capability.current.secret;
  const ref = useRef<WebView>(null);
  const diagnosticRemaining = useRef(40);
  const diagnostic = (stage: string) => {
    recordNativeComputerBridge({authorized,active,foreground:AppState.currentState === 'active',connected:stage === 'connected' || stage === 'replaced' || stage !== 'unmounted' && Boolean(host.current.document),syncAvailable:Boolean(computers?.syncStorage)});
    if (diagnosticRemaining.current-- > 0) onViewerDiagnostic?.(`chat-document/${stage}`);
  };
  useEffect(() => {
    markEmployeeOpen('chat-mount');
    diagnostic('mounted');
    return () => diagnostic('unmounted');
  }, []);
  const activeRef = useRef(active); activeRef.current = active;
  const syncAppState = (state = AppState.currentState) => {
    const visibleState = activeRef.current ? state : 'background';
    ref.current?.injectJavaScript(buildMobileWebViewAppStateScript(visibleState, 'native-runtime'));
    if (visibleState === 'active') appearanceSyncRef.current();
  };
  useEffect(() => {
    const subscription = AppState.addEventListener('change', syncAppState);
    return () => subscription.remove();
  }, []);
  // The desktop and approval sheet cover the retained chat without an OS transition.
  useEffect(() => { syncAppState(); }, [active]);
  // Keyboard.dismiss() only reaches a focused native text field, never one in this page. Android
  // also keeps a keyboard that showForFocusedWebView() opened after the page's field blurs, so
  // send a native field its blur command: that hides the window's keyboard whoever opened it.
  const keyboardField = useRef<TextInput>(null);
  const dismissPageKeyboard = () => {
    ref.current?.injectJavaScript('document.activeElement&&document.activeElement.blur&&document.activeElement.blur();true;');
    Keyboard.dismiss();
    const field = Platform.OS === 'android' ? findNodeHandle(keyboardField.current) : null;
    if (field) UIManager.dispatchViewManagerCommand(field, 'blur', []);
  };
  // Another screen covers the retained chat: its keyboard must not stay over that screen.
  useEffect(() => { if (!active) dismissPageKeyboard(); }, [active]);
  useEffect(() => onProjectSyncRequested?.(() => {
    if (authority.current.runtime !== nativeRuntime || !authority.current.authorized || AppState.currentState !== 'active') return;
    ref.current?.injectJavaScript("window.dispatchEvent(new Event('aglit-native-projects-changed'));true;");
  }), [nativeRuntime, onProjectSyncRequested]);

  const previousActive = useRef(active);
  useEffect(() => {
    const returningFromDesktop = active && !previousActive.current;
    previousActive.current = active;
    if (!returningFromDesktop) return;
    diagnostic('return-to-chat');
    // The retained document can still have an audit dialog/fullscreen open.
    // Minimize returns to its chat without reloading or replacing that document.
    ref.current?.injectJavaScript("window.dispatchEvent(new CustomEvent('aglit:native-desktop-return-to-chat'));true;");
    onFullscreenChange?.(false);
  }, [active, onFullscreenChange]);
  const signInAvailable = Boolean(onSignIn);
  // This is presentation metadata, not authority: every native handoff still
  // requires the current signed-out callback and the active trusted document.
  const accountAvailabilityScript = `(function(){if(window!==window.top||location.origin!==${JSON.stringify(origin)})return;document.documentElement?.setAttribute('data-aglit-native-account-sign-in',${JSON.stringify(String(signInAvailable))});window.dispatchEvent(new CustomEvent('aglitNativeAccountAvailability',{detail:${JSON.stringify({ token: secret, available: signInAvailable })}}));})();true;`;
  useEffect(() => {
    ref.current?.injectJavaScript(accountAvailabilityScript);
  }, [accountAvailabilityScript]);
  const retainedDocumentReady = useRef(false);
  const canGoBack = useRef(false);
  useEffect(() => {
    if (!active || Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!ref.current) return false;
      ref.current.injectJavaScript(`if(window.dispatchEvent(new Event('aglit-native-back',{cancelable:true}))){${canGoBack.current ? 'history.back();' : "window.ReactNativeWebView.postMessage(JSON.stringify({type:'mobileBackTapped'}));"}}true;`);
      return true;
    });
    return () => subscription.remove();
  }, [active, onClose]);
  function openLink(value: string) {
    if (openLegalDocument(value)) return;
    const url = value.startsWith('mailto:') ? value : externalMobileWebUrl(value);
    if (url) void Linking.openURL(url).catch(error => console.warn('[native-webview] Unable to open link', error));
  }
  const host = useRef<{
    document: string | null; generation: number; live: boolean; voiceCalls: Set<string>; requests: Set<string>; streams: Map<string, Stream>;
    queue: Packet[]; inFlight: Packet | null; backlog: number; sequence: number; timer: ReturnType<typeof setTimeout> | null;
  }>({ document: null, generation: 0, live: true, voiceCalls: new Set(), requests: new Set(), streams: new Map(), queue: [], inFlight: null, backlog: 0, sequence: 0, timer: null });
  // Fast Refresh retains refs created before native voice was added.
  host.current.voiceCalls ??= new Set();
  const nativeAudio = useMobileNativeVoiceSession();
  const localVoice = useMemo(() => new LocalCodexNativeVoice(nativeRuntime, WebRTC as unknown as NativeWebRTCModule,
    { start: nativeAudio.startNativeVoiceSession, stop: () => nativeAudio.stopNativeVoiceSession('native-local-codex-stop') },
    () => host.current.live && authority.current.authorized && authority.current.runtime === nativeRuntime,
    (ownerId, event) => {
      if (host.current.live && authority.current.authorized && authority.current.runtime === nativeRuntime)
        ref.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('aglitNativeRealtimeVoiceEvent',{detail:${JSON.stringify({ ownerId, event })}}));true;`);
    }), [nativeRuntime, nativeAudio.startNativeVoiceSession, nativeAudio.stopNativeVoiceSession, LocalCodexNativeVoice]);
  const audioLifetime = useRef<{ epoch: number; voice: LocalCodexNativeVoice | null; stopping: Promise<void> }>({ epoch: 0, voice: null, stopping: Promise.resolve() });
  useEffect(() => {
    const lifetime = audioLifetime.current, epoch = ++lifetime.epoch, previous = lifetime.voice;
    if (previous && previous !== localVoice) lifetime.stopping = lifetime.stopping.catch(() => {}).then(() => previous.stop());
    lifetime.voice = localVoice;
    const module = NativeModules.MobileVoiceSessionModule;
    const subscription = module ? new NativeEventEmitter(module).addListener('MobileVoiceTransportEvent', event => {
      if (event.type === 'voice_session_stopped' && typeof event.sessionId === 'string') localVoice.stoppedSession(event.sessionId);
    }) : null;
    return () => {
      subscription?.remove();
      queueMicrotask(() => {
        if (lifetime.epoch === epoch) lifetime.stopping = lifetime.stopping.catch(() => {}).then(() => localVoice.stop());
      });
    };
  }, [localVoice]);

  const computerDocument = useMemo(() => computers ? createComputerDocumentBridge({ origin, token: secret, computers,
    notificationsVisible: () => activeRef.current && AppState.currentState === 'active' && Boolean(host.current.document),
    current: () => host.current.live && authority.current.authorized && authority.current.runtime === nativeRuntime,
    send: script => ref.current?.injectJavaScript(script),
  }) : null, [computers, origin, secret, nativeRuntime]);

  const computerBootstrap = computerDocument
    ? guardRecoveryBoot(`if(window===window.top&&location.origin===${JSON.stringify(origin)}){${computerDocument.script}}true;`) : '';
  useEffect(() => {
    // Account restoration can replace the catalog while this document stays open.
    if (host.current.document && computerBootstrap) ref.current?.injectJavaScript(computerBootstrap);
    return () => computerDocument?.reset();
  }, [computerDocument, computerBootstrap]);

  function inject(value: Record<string, unknown>, document = host.current.document) {
    if (!host.current.live || !document) return;
    const serialized = JSON.stringify({ ...value, token: secret, document });
    if (bytes(serialized) > MAX_MESSAGE) throw new Error('Native response exceeds the bridge limit');
    ref.current?.injectJavaScript(`window.__aglitNativeRuntimeReceive&&window.__aglitNativeRuntimeReceive(${serialized.replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')});true;`);
  }
  function pump() {
    const state = host.current;
    if (state.inFlight || !state.queue.length || !state.live) return;
    const packet = state.queue.shift()!; state.inFlight = packet;
    state.timer = setTimeout(() => { terminateStream(packet.id, true); }, 15000);
    inject({ type: 'event', id: packet.id, seq: packet.seq, payload: packet.payload });
  }
  function terminateStream(id: string, error = false) {
    const state = host.current, stream = state.streams.get(id);
    if (stream) { stream.closed = true; stream.close?.(); state.streams.delete(id); }
    for (const packet of state.queue.filter(packet => packet.id === id)) state.backlog -= packet.size;
    state.queue = state.queue.filter(packet => packet.id !== id);
    if (state.inFlight?.id === id) {
      state.backlog -= state.inFlight.size; state.inFlight = null;
      if (state.timer) clearTimeout(state.timer); state.timer = null;
    }
    if (error) inject({ type: 'event', id, seq: ++state.sequence, payload: { type: 'error' } });
    pump();
  }
  function enqueue(id: string, event: PrivateNativeRuntimeStreamEvent) {
    if (!authority.current.authorized || authority.current.runtime !== nativeRuntime) return;
    const state = host.current;
    if (!state.live || !state.streams.has(id)) return;
    const events: PrivateNativeRuntimeStreamEvent[] = [];
    if (event.type === 'data') {
      if (event.bytesBase64.length > MAX_MESSAGE || !/^[A-Za-z0-9+/]*={0,2}$/.test(event.bytesBase64) || event.bytesBase64.length % 4) { terminateStream(id, true); return; }
      for (let offset = 0; offset < event.bytesBase64.length; offset += MAX_CHUNK) events.push({ type: 'data', bytesBase64: event.bytesBase64.slice(offset, offset + MAX_CHUNK) });
    } else events.push(event);
    for (const payload of events) {
      const size = bytes(JSON.stringify(payload)) + 256;
      if (size > 64 * 1024 || state.backlog + size > MAX_BACKLOG) { terminateStream(id, true); return; }
      state.queue.push({ id, seq: ++state.sequence, payload, size }); state.backlog += size;
    }
    pump();
  }
  function reset(runtime = nativeRuntime) {
    void localVoice.stop();
    computerDocument?.reset();
    onFullscreenChange?.(false);
    const state = host.current;
    state.generation++; state.requests.clear();
    for (const callId of state.voiceCalls) void runtime.voice?.stop(callId).catch(() => {});
    state.voiceCalls.clear();
    for (const stream of state.streams.values()) { stream.closed = true; stream.close?.(); }
    state.streams.clear(); state.queue = []; state.inFlight = null; state.backlog = 0;
    if (state.timer) clearTimeout(state.timer); state.timer = null; state.document = null;
  }
  const runtimeLifetime = useRef<{ epoch: number; runtime: PrivateNativeRuntimeBridge | null }>({ epoch: 0, runtime: null });
  function syncAppearance() {
    if (!activeRef.current || AppState.currentState !== 'active' || !authority.current.authorized ||
        authority.current.runtime !== nativeRuntime || runtimeLifetime.current.runtime !== nativeRuntime ||
        !host.current.live || !host.current.document) return;
    ref.current?.injectJavaScript(buildMobileAppearanceSync(origin));
  }
  const appearanceSyncRef = useRef<() => void>(() => {});
  appearanceSyncRef.current = syncAppearance;
  useEffect(syncAppearance, [active, authorized, nativeRuntime, origin]);

  useEffect(() => {
    const lifetime = runtimeLifetime.current;
    const epoch = ++lifetime.epoch;
    if (lifetime.runtime && lifetime.runtime !== nativeRuntime) {
      inject({ type: 'invalidated' });
      reset(lifetime.runtime);
    }
    lifetime.runtime = nativeRuntime;
    host.current.live = true;
    // Re-handshake a retained document after a native effect/bridge refresh.
    ref.current?.injectJavaScript(documentBootstrap);
    const unsubscribe = nativeRuntime.onInvalidated(() => {
      inject({ type: 'invalidated' }); reset(); host.current.live = false;
    });
    return () => {
      unsubscribe();
      // A same-scope Fast Refresh setup runs before this microtask. Only a
      // real unmount tears down its streams; replacement scopes revoke above.
      queueMicrotask(() => {
        if (lifetime.epoch !== epoch) return;
        inject({ type: 'invalidated' }); reset(); host.current.live = false;
      });
    };
  }, [nativeRuntime, secret]);

  const memorySharingPrompt = useRef(false);

  async function onMessage(event: Pick<WebViewMessageEvent, 'nativeEvent'>) {
    if (!authority.current.authorized || authority.current.runtime !== nativeRuntime ||
      runtimeLifetime.current.runtime !== nativeRuntime) return;
    if (computerDocument && await computerDocument.handle(event)) return;
    const state = host.current;
    try {
      const sender = new URL(event.nativeEvent.url);
      if (!state.live || sender.origin !== origin || bytes(event.nativeEvent.data) > MAX_MESSAGE ||
        usingRecovery && !state.document &&
        (sender.pathname !== recoveryUrl?.pathname || sender.searchParams.get('client') !== 'mobile')) return;
    }
    catch { return; }
    let value: unknown;
    try { value = JSON.parse(event.nativeEvent.data); } catch { return; }
    if (record(value) && value.type === 'mobileOpenAccountSettings') {
      if (activeRef.current && AppState.currentState === 'active' && state.document) DeviceEventEmitter.emit('mobileOpenAccountSettings');
      return;
    }
    if (record(value) && value.type === 'aglit:appearance') {
      if (activeRef.current && AppState.currentState === 'active' && state.document) {
        receiveDeviceAppearanceMessage(event.nativeEvent.data);
      }
      return;
    }
    if (record(value) && value.type === 'webViewRuntimeError' && typeof value.message === 'string') {
      // window 'error' events also arrive here, including opaque cross-origin "Script error."
      // reports from a page that keeps working. Only a React render failure (it carries a
      // component stack) or an error before the document is ready replaces the screen.
      const opaque = /^script error\.?$/i.test(value.message.trim()) && typeof value.stack !== 'string';
      if (typeof value.componentStack !== 'string' && (state.document || opaque)) {
        console.warn('[mini-computer] Shared UI runtime error', String(value.message).slice(0, 600));
        return;
      }
      setStartupError('The Aglit screen encountered an error. Try loading it again.\n\n' + value.message.slice(0, 300) + (typeof value.componentStack === 'string' ? '\n' + value.componentStack.trim().split('\n').slice(0, 3).join('\n') : ''));
      console.error('[mini-computer] Shared UI render failed', {
        message: value.message.slice(0, 2400),
        errorName: typeof value.errorName === 'string' ? value.errorName.slice(0, 128) : null,
        stack: typeof value.stack === 'string' ? value.stack.replace(/https?:\/\/[^\s"'<>]+/g, source => {
          try { const url = new URL(source); return url.origin + url.pathname; } catch { return '[URL]'; }
        }).slice(0, 4800) : null,
        rendererOrigin: origin,
        rendererPath: new URL(documentSource.uri).pathname,
        rendererActive: activeRef.current,
        componentStack: typeof value.componentStack === 'string' ? value.componentStack.slice(0, 2400) : null,
      });
      return;
    }
    if (record(value) && Object.keys(value).length === 2 && value.type === 'mobileOpenExternalUrl' && typeof value.url === 'string' && value.url.length <= 8192) {
      if (activeRef.current && state.document) openLink(value.url);
      return;
    }
    if (record(value) && Object.keys(value).length === 1 && value.type === 'mobileBackTapped') {
      if (activeRef.current && state.document) onClose?.();
      return;
    }
    // Match the shared composer's presentation messages without admitting any
    // runtime operation outside the document/token envelope below.
    if (record(value) && Object.keys(value).length === 1 &&
        (value.type === 'mobileNewChatKeyboardRequest' || value.type === 'mobileNewChatKeyboardDismiss')) {
      if (!activeRef.current || !state.document) return;
      if (value.type === 'mobileNewChatKeyboardDismiss') dismissPageKeyboard();
      else {
        ref.current?.requestFocus();
        if (Platform.OS === 'android') (NativeModules.MobileKeyboard as { showForFocusedWebView?: () => void } | undefined)?.showForFocusedWebView?.();
      }
      return;
    }
    const frame = value as Frame;
    if (!record(frame) || frame.version !== 1 || frame.token !== secret || typeof frame.document !== 'string' || !ID.test(frame.document) ||
        typeof frame.id !== 'string' || !ID.test(frame.id) || typeof frame.method !== 'string' ||
        Object.keys(frame).some(key => !['version', 'token', 'document', 'id', 'method', 'payload'].includes(key))) return;
    if (frame.method === 'hello') {
      if (frame.id !== 'bootstrap' || frame.payload !== undefined) return;
      retainedDocumentReady.current = true;
      markEmployeeOpen('chat-connected');
      if (state.document !== frame.document) { diagnostic(state.document ? 'replaced' : 'connected'); reset(); onDocumentReset?.(); state.document = frame.document; }
      syncAppState();
      applyPendingRoute();
      requestAgentSettings();
      return;
    }
    if (frame.document !== state.document) return;

    if (['state', 'request', 'openStream', 'setupState'].includes(frame.method)) markEmployeeOpen('chat-first-request');
    if (frame.method === 'request' && record(frame.payload) && frame.payload.operationId === 'listChats') markEmployeeOpen('chat-list-request');
    // A real runtime request clears a previous screen error.
    if (['state', 'setupState', 'request'].includes(frame.method)) {
      setStartupError(null);
    }

    if (frame.method === 'presentation') {
      if (frame.id === 'presentation' && record(frame.payload) && Object.keys(frame.payload).join(',') === 'fullscreen' && typeof frame.payload.fullscreen === 'boolean') onFullscreenChange?.(frame.payload.fullscreen);
      return;
    }
    if (frame.method === 'diagnostic') {
      if (onViewerDiagnostic && frame.id === 'viewer-diagnostic' && record(frame.payload) &&
          Object.keys(frame.payload).join(',') === 'stage' && typeof frame.payload.stage === 'string' &&
          /^[A-Za-z0-9_./ :~-]{1,512}$/.test(frame.payload.stage)) onViewerDiagnostic(frame.payload.stage);
      return;
    }
    if (frame.method === 'ack') {
      if (!record(frame.payload) || Object.keys(frame.payload).join(',') !== 'seq' || state.inFlight?.id !== frame.id || state.inFlight.seq !== frame.payload.seq) return;
      const packet = state.inFlight;
      state.backlog -= packet.size; state.inFlight = null;
      if (state.timer) clearTimeout(state.timer); state.timer = null;
      if (packet.payload.type === 'end' || packet.payload.type === 'error') terminateStream(frame.id);
      pump(); return;
    }
    if (frame.method === 'close' || frame.method === 'cancel') {
      if (frame.payload !== undefined) return;
      state.requests.delete(frame.id); terminateStream(frame.id); return;
    }
    if (!['memorySharingState', 'requestMemorySharing', 'accountServer', 'state', 'request', 'openStream', 'openComputer', 'signIn', 'signInWithProvider', 'connect', 'setupState', 'setupConnect', 'setupSelectAccount', 'setupSave', 'setupReset', 'setupCancel', 'voiceOffer', 'voiceStop', 'nativeVoiceStart', 'nativeVoiceStop'].includes(frame.method) || state.requests.has(frame.id) || state.streams.has(frame.id) || state.requests.size + state.streams.size >= 32) return;
    if (['memorySharingState', 'state', 'openComputer', 'signIn', 'connect', 'setupReset', 'setupCancel'].includes(frame.method) && frame.payload !== undefined) return;
    if (frame.method === 'request' || frame.method === 'openStream') {
      const input = frame.payload;
      if (!record(input) || input.version !== 1 || typeof input.operationId !== 'string' || input.operationId.length > 128 ||
          !record(input.pathParams) || !record(input.query) || Object.keys(input).some(key => !['version', 'operationId', 'pathParams', 'query', 'body'].includes(key)) ||
          Object.values(input.pathParams).some(value => typeof value !== 'string' || value.length > 512) ||
          Object.values(input.query).some(value => typeof value === 'string' ? value.length > 512 : !Array.isArray(value) || value.length > 32 || value.some(item => typeof item !== 'string' || item.length > 512))) {
        inject({ type: 'reject', id: frame.id, message: 'Invalid native request envelope' }); return;
      }
    }
    const generation = state.generation, document = frame.document;
    state.requests.add(frame.id);
    const current = () => authority.current.authorized && authority.current.runtime === nativeRuntime && state.live && state.generation === generation && state.document === document && state.requests.has(frame.id);
    try {
      let result: unknown;
      if (frame.method === 'nativeVoiceStart' || frame.method === 'nativeVoiceStop') {
        const input = frame.payload;
        if (!nativeRuntime.voice || !record(input) || typeof input.ownerId !== 'string' || !ID.test(input.ownerId)) throw new Error('Invalid native voice owner');
        if (frame.method === 'nativeVoiceStart') {
          if (!activeRef.current || Object.keys(input).some(key => !['ownerId', 'employeeId', 'sessionId', 'voice'].includes(key)) ||
              typeof input.employeeId !== 'string' || typeof input.sessionId !== 'string' || typeof input.voice !== 'string') throw new Error('Invalid native voice scope');
          await audioLifetime.current.stopping;
          if (!current()) throw new Error('Native voice document changed');
          state.voiceCalls.add(input.ownerId);
          try { await localVoice.start(input.ownerId, { employeeId: input.employeeId, sessionId: input.sessionId, voice: input.voice }); }
          catch (error) { state.voiceCalls.delete(input.ownerId); throw error; }
        } else {
          if (Object.keys(input).join(',') !== 'ownerId') throw new Error('Invalid native voice stop');
          await localVoice.stop(input.ownerId); state.voiceCalls.delete(input.ownerId);
        }
      }
      else if (frame.method === 'voiceOffer' || frame.method === 'voiceStop') {
        if (!activeRef.current || !nativeRuntime.voice || !record(frame.payload)) throw new Error('Native voice is unavailable');
        if (frame.method === 'voiceOffer') {
          const callId = frame.payload.callId;
          if (typeof callId !== 'string' || !ID.test(callId)) throw new Error('Invalid voice call');
          state.voiceCalls.add(callId);
          try { result = await nativeRuntime.voice.answerOffer(frame.payload as never); }
          catch (error) { state.voiceCalls.delete(callId); throw error; }
        }
        else {
          if (Object.keys(frame.payload).join(',') !== 'callId' || typeof frame.payload.callId !== 'string') throw new Error('Invalid voice call');
          await nativeRuntime.voice.stop(frame.payload.callId);
          state.voiceCalls.delete(frame.payload.callId);
        }
      }
      else if (frame.method === 'memorySharingState') {
        if(!activeRef.current||!onGetMemorySharing)throw Error('Memory sharing is unavailable');
        result=await onGetMemorySharing();
        if(!current()||!activeRef.current)throw Error('Native settings changed');
      }
      else if (frame.method === 'requestMemorySharing') {
        if (!activeRef.current || !onPrepareMemorySharing || memorySharingPrompt.current)
          throw new Error('Memory sharing is unavailable');
        const payload=frame.payload;
        if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).join(',')!=='enabled'||
          typeof (payload as {enabled?:unknown}).enabled!=='boolean')throw Error('Memory sharing preference required');
        const enabled=(payload as {enabled:boolean}).enabled;
        memorySharingPrompt.current = true;
        try {
          const save = await onPrepareMemorySharing(enabled);
          if (!current() || !activeRef.current) throw new Error('Native settings changed');
          await save();
          if (!current() || !activeRef.current) throw new Error('Native settings changed');
          result={shared:enabled};
        } finally { memorySharingPrompt.current = false; }
      }
      else if (frame.method === 'state') result = await nativeRuntime.getConnectionState();
      else if (frame.method === 'request') {
        const request = frame.payload as PrivateNativeRuntimeRequest;
        const body = request.body;
        const deviceId = request.query.deviceId;
        if (readVerifiedAsset && request.operationId === 'readSessionAsset' &&
            Object.keys(request.pathParams).length === 0 && Object.keys(request.query).join(',') === 'deviceId' &&
            typeof deviceId === 'string' && record(body) && Object.keys(body).sort().join(',') === 'reference,sessionId' &&
            body.sessionId === 'device-latest-frame' && typeof body.reference === 'string' &&
            /^\/session-assets\/(?:sessions|root-agent)\/device-latest-frame\/desktop\/latest\.png(?:\?|$)/.test(body.reference)) {
          const localDeviceId = (await nativeRuntime.getConnectionState()).deviceId;
          if (!current()) return;
          if (localDeviceId && localDeviceId !== deviceId) {
            const image = await readVerifiedAsset({ deviceId, path: `/remote-access/api${body.reference}` });
            result = { status: 200, headers: { 'content-type': image.contentType }, bodyBase64: image.dataBase64 };
          } else result = await nativeRuntime.request(request);
        } else result = await nativeRuntime.request(request);
      }
      else if (frame.method.startsWith('setup')) {
        if (!nativeRuntime.setup) throw new Error('Native setup is unavailable');
        if (frame.method === 'setupState') result = await nativeRuntime.setup.getState(parseMobileAgentSetupStateInput(frame.payload));
        else if (frame.method === 'setupReset') { if (!nativeRuntime.setup.resetProviderSelection) throw new Error('Provider settings reset unavailable'); await nativeRuntime.setup.resetProviderSelection(); }
        else if (frame.method === 'setupCancel') result = await nativeRuntime.setup.cancel();
        else if (frame.method === 'setupConnect') result = await nativeRuntime.setup.connectProvider(frame.payload as never);
        else if (frame.method === 'setupSelectAccount') { if (!nativeRuntime.setup.selectAccount) throw new Error('Saved account selection unavailable'); result = await nativeRuntime.setup.selectAccount(parseMobileProviderAccountSelection(frame.payload)); }
        else result = await nativeRuntime.setup.saveConfiguration(frame.payload as never);
      }
      else if (frame.method === 'connect') { if (!nativeRuntime.connect) throw new Error('Native connection is unavailable'); await nativeRuntime.connect(); }
      else if(frame.method==='accountServer'){if(!activeRef.current)throw Error('Account setup is inactive');result=await mobileAccountServerController.run(frame.payload as never);}
      else if (frame.method === 'signInWithProvider') {
        if (!activeRef.current || !onSignIn) throw new Error('Sign-in is unavailable');
        await signInToMobileAccount(frame.payload);
      }
      else if (frame.method === 'signIn') { if (!activeRef.current || !onSignIn) throw new Error('Sign-in is unavailable'); onSignIn(); }
      else if (frame.method === 'openComputer') { if (!onOpenComputer) throw new Error('Computer view is unavailable'); onOpenComputer(); }
      else {
        const stream: Stream = { closed: false }; state.streams.set(frame.id, stream);
        const close = await nativeRuntime.openStream(frame.payload as PrivateNativeRuntimeRequest, event => {
          if (state.live && state.generation === generation && !stream.closed) enqueue(frame.id, event);
        });
        stream.close = close;
        if (stream.closed || !current()) close();
      }
      if (current()) inject({ type: 'resolve', id: frame.id, payload: result ?? null }, document);
    } catch (error) {
      terminateStream(frame.id);
      if (current()) inject({ type: 'reject', id: frame.id, message: error instanceof Error ? error.message.slice(0, 512) : 'Native request failed' }, document);
    } finally { if (state.generation === generation && state.document === document) state.requests.delete(frame.id); }
  }

  const sentSettingsRequest = useRef<{ document: string; sequence: number } | null>(null);
  const requestAgentSettings = () => {
    const document = host.current.document;
    const sent = sentSettingsRequest.current;
    if (!authorized || !activeRef.current || !document || !ref.current ||
      !Number.isSafeInteger(agentSettingsRequest) || agentSettingsRequest <= 0 ||
      (sent?.document === document && sent.sequence >= agentSettingsRequest)) return;
    ref.current.injectJavaScript(`window.__aglitAgentSettingsRequest=${agentSettingsRequest};window.dispatchEvent(new Event('aglit-agent-settings-request'));true;`);
    sentSettingsRequest.current = { document, sequence: agentSettingsRequest };
  };
  useEffect(() => {
    requestAgentSettings();
  }, [agentSettingsRequest, active, authorized, nativeRuntime]);

  const documentBootstrap = guardRecoveryBoot(buildMobileAppearanceBootstrap(origin, palette.dark) + bootstrap(origin, secret, Boolean(onOpenComputer), Boolean(nativeRuntime.connect), Boolean(onViewerDiagnostic), Boolean(nativeRuntime.setup), Boolean(nativeRuntime.voice), Boolean(onSignIn), Boolean(onPrepareMemorySharing))) + computerBootstrap;
  const retryDevStartup = (): boolean => {
    if (!recoveryUrl) return false;
    const url = new URL(recoveryUrl.href);
    // Refresh only the document. Versioned renderer assets still use WebView's cache.
    if (usingRecovery) url.searchParams.set('_aglitStart', Date.now().toString(36));
    retainedDocumentReady.current = false;
    routePending.current = usingRecovery || Boolean(routeUrl && routeUrl !== sourceUrl);
    reset();
    setDocumentSource({ uri: url.href });
    return true;
  };

  return <View style={{ flex: 1, backgroundColor: palette.canvas }}><WebView key={origin} limitsNavigationsToAppBoundDomains={mobileAppBoundDomains} ref={ref} style={[styles.webview, { backgroundColor: palette.canvas }]} containerStyle={{ backgroundColor: palette.canvas }} source={documentSource} webviewDebuggingEnabled={__DEV__}
    originWhitelist={['*']} injectedJavaScriptBeforeContentLoaded={documentBootstrap}
    injectedJavaScriptBeforeContentLoadedForMainFrameOnly injectedJavaScriptForMainFrameOnly
    onLoadEnd={() => { diagnostic('load-end'); markEmployeeOpen('chat-load-end'); ref.current?.injectJavaScript(documentBootstrap); ref.current?.injectJavaScript(accountAvailabilityScript); applyPendingRoute(); }}
    onMessage={event => { void onMessage({ nativeEvent: { ...event.nativeEvent } }); }}
    // Android reports SPA route changes here too. Only a new document handshake
    // replaces the capability; navigating within chat must retain its streams.
    onLoadStart={() => { if (!retainedDocumentReady.current) { setStartupError(null); } diagnostic('load-start'); markEmployeeOpen('chat-load-start'); }}
    // Recovery reuses the same document capabilities; neither bootstrap replaces a live installation.
    onLoadProgress={() => {
      if (Platform.OS === 'android') ref.current?.injectJavaScript(documentBootstrap);
    }}
    onShouldStartLoadWithRequest={request => {
      if (request.url === 'aglit-mobile://close-chat' || request.url.startsWith('aglit-mobile://close-chat?')) {
        if (request.isTopFrame !== false && activeRef.current && host.current.document) {
          const target = new URL(request.url);
          if (target.search === '?action=sign-in') {
            onSignIn?.();
          } else if (target.search) {
            const selected = /^\?provider=(google|apple|facebook|x)$/.exec(target.search);
            if (!selected || !onSignIn) return false;
            void signInToMobileAccount({ provider: selected[1] }).catch(() => {
              Alert.alert('Unable to sign in', 'Please try signing in again.');
            });
          } else onClose?.();
        }
        return false;
      }
      // Only user-clicked external pages may leave the trusted runtime document.
      if (request.isTopFrame !== false && request.navigationType === 'click' && openLegalDocument(request.url)) return false;
      // Metro serves other development pages. Only the renderer entry can
      // load as a top-level document. Chat navigation still uses History.
      if (usingRecovery && request.isTopFrame !== false && (!retainedDocumentReady.current || request.navigationType === 'reload')) {
        if (!isTrustedMobileWebUrl(request.url, origin)) return false;
        const destination = new URL(request.url);
        if (destination.pathname !== recoveryUrl?.pathname || destination.searchParams.get('client') !== 'mobile') {
          if (request.navigationType === 'reload') retryDevStartup();
          return false;
        }
      }
      // Explicit recovery (including stale development chunks) needs a new
      // document. Normal links and task/chat routing retain the existing one.
      if (request.isTopFrame !== false && request.navigationType === 'reload' && isTrustedMobileWebUrl(request.url, origin)) {
        diagnostic('document-reload');
        retainedDocumentReady.current = false;
        reset();
        return true;
      }
      const decision = retainedMobileWebNavigationDecision(request, origin, retainedDocumentReady.current);
      if (decision === 'route') {
        diagnostic('document-navigation-blocked');
        ref.current?.injectJavaScript(buildRetainedMobileRouteScript(request.url));
        return false;
      }
      if (decision === 'external') openLink(request.url);
      return decision === 'allow';
    }}
    onNavigationStateChange={state => { canGoBack.current = state.canGoBack; }}
    onContentProcessDidTerminate={() => { diagnostic('webkit-process-terminated'); retainedDocumentReady.current = false; reset(); ref.current?.reload(); }}
    onRenderProcessGone={() => { diagnostic('renderer-process-gone'); retainedDocumentReady.current = false; reset(); ref.current?.reload(); }} onError={event => { if (Platform.OS === 'ios' && event.nativeEvent.code === -999) return; setStartupError('The connection failed (code ' + event.nativeEvent.code + '). Check your connection and try again.'); diagnostic('load-error'); reset(); }}
    onHttpError={event => {
      const { url, statusCode } = event.nativeEvent;
      if (url !== documentSource.uri) return;
      diagnostic(`load-http-${statusCode}`);
      if ([404, 421].includes(statusCode) && !startupRecoveryAttempted.current && !retainedDocumentReady.current) {
        startupRecoveryAttempted.current = true;
        if (retryDevStartup()) return;
      }
      setStartupError('Aglit returned HTTP ' + statusCode + '. Try again in a moment.');
    }}
    onOpenWindow={event => { if (activeRef.current && host.current.document) openLink(event.nativeEvent.targetUrl); }}
    // Shared chat panels own scrolling and keyboard layout, as in the
    // authenticated mobile WebView. Keep native page panning out of that layout.
    bounces={false} scrollEnabled={Platform.OS !== 'ios'} keyboardDisplayRequiresUserAction={false}
    hideKeyboardAccessoryView scalesPageToFit={false}
    contentInsetAdjustmentBehavior="never" automaticallyAdjustContentInsets={false}
    allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false} allowsAirPlayForMediaPlayback={false}
    // Honor source revalidation and versioned dependency URLs instead of
    // discarding the whole renderer cache on every development launch.
    cacheEnabled
    sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false} javaScriptCanOpenWindowsAutomatically={false}
    allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
    mixedContentMode="never" setSupportMultipleWindows={false} allowsBackForwardNavigationGestures={false}
  />
    {Platform.OS === 'android' && <TextInput ref={keyboardField} editable={false} focusable={false} pointerEvents="none"
      accessible={false} importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', width: 0, height: 0, padding: 0, opacity: 0 }} />}
    {active && startupError && <View style={{ ...StyleSheet.absoluteFillObject, justifyContent: 'center', backgroundColor: palette.canvas }}>
      <MobileStartupStatus stage="Opening Aglit" error={startupError} onRetry={() => {
        setStartupError(null);
        startupRecoveryAttempted.current = true;
        if (retryDevStartup()) return;
        retainedDocumentReady.current = false; reset(); ref.current?.reload();
      }} />
    </View>}
  </View>;
}
const styles = StyleSheet.create({ webview: { flex: 1 } });
