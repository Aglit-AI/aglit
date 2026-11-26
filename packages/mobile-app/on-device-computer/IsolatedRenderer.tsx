import { mobileAppBoundDomains } from '../config/mobileBrowserPolicy';
import { useDevicePalette } from '../styles/devicePalette';
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { StyleSheet } from 'react-native';
import * as Crypto from 'expo-crypto';
import WebView, { type WebViewMessageEvent } from 'react-native-webview';

const ORIGIN = 'https://renderer.aglit.invalid/';
function localDocument(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'about:') return parsed.pathname === 'blank' && !parsed.search;
    return parsed.origin === new URL(ORIGIN).origin && parsed.pathname === '/' && !parsed.search && !parsed.username && !parsed.password;
  } catch { return false; }
}
export type RendererHandle = { send(payload: Record<string, unknown>): boolean };
type Props = {
  document: string;
  onReady(): void;
  onMessage(message: Record<string, unknown>): void;
  onUnavailable?(): void;
};

/** A local renderer, with no runtime/tool/API capability or external content. */
export const IsolatedRenderer = forwardRef<RendererHandle, Props>(function IsolatedRenderer({ document, onReady, onMessage, onUnavailable }, forwardedRef) {
  const palette = useDevicePalette();
  const token = useMemo(() => Crypto.randomUUID(), [document]);
  const html = useMemo(() => document.replaceAll('__AGLIT_RENDERER_NONCE__', token).replace('"__AGLIT_RENDERER_TOKEN__"', JSON.stringify(token)), [document, token]);
  const source = useMemo(() => ({ html, baseUrl: ORIGIN }), [html]);
  const view = useRef<WebView>(null), ready = useRef(false);
  const send = useMemo<RendererHandle['send']>(() => payload => {
    if (!ready.current) return false;
    const message = JSON.stringify({ ...payload, token }).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    if (message.length > 2 * 1024 * 1024) throw new Error('Renderer input is too large');
    view.current?.injectJavaScript(`window.__aglitRendererReceive&&window.__aglitRendererReceive(${message});true;`);
    return true;
  }, [token]);
  const appearance = useMemo(() => ({ type: 'appearance', dark: palette.dark, colors: {
    canvas: palette.canvas, text: palette.text, raised: palette.raised, secondary: palette.secondary,
    border: palette.border, selection: palette.accentSurface, accent: palette.link, success: palette.success,
    warning: palette.warning, danger: palette.danger,
  } }), [palette]);
  useImperativeHandle(forwardedRef, () => ({ send }), [send]);
  useEffect(() => { send(appearance); }, [send, appearance]);
  const unavailable = () => { ready.current = false; onUnavailable?.(); };
  useEffect(() => () => { ready.current = false; }, []);
  const receive = (event: WebViewMessageEvent) => {
    if (!localDocument(event.nativeEvent.url) || event.nativeEvent.data.length > 2 * 1024 * 1024) return;
    let message: Record<string, unknown>;
    try { message = JSON.parse(event.nativeEvent.data); } catch { return; }
    if (!message || Array.isArray(message) || message.version !== 1 || message.token !== token ||
        Object.keys(message).some(key => !['version', 'token', 'type', 'value', 'id'].includes(key))) return;
    if (message.type === 'ready') { ready.current = true; send(appearance); onReady(); }
    else if (ready.current && (message.type === 'change' || message.type === 'value')) onMessage(message);
  };
  return <WebView limitsNavigationsToAppBoundDomains={mobileAppBoundDomains} ref={view} style={[styles.renderer, { backgroundColor: palette.canvas }]} source={source} incognito
    originWhitelist={['*']} onMessage={receive} onLoadStart={unavailable} onError={event => { unavailable(); console.warn('[local-renderer] load failed', event.nativeEvent.code, event.nativeEvent.description.slice(0, 160)); }}
    onShouldStartLoadWithRequest={request => localDocument(request.url)}
    onContentProcessDidTerminate={() => { unavailable(); view.current?.reload(); }}
    onRenderProcessGone={() => { unavailable(); view.current?.reload(); }}
    allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
    sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false} mixedContentMode="never"
    javaScriptCanOpenWindowsAutomatically={false} setSupportMultipleWindows={false} allowsBackForwardNavigationGestures={false}
  />;
});
const styles = StyleSheet.create({ renderer: { flex: 1, minHeight: 120 } });
