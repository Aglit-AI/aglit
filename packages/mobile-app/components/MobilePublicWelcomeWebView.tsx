import { mobileAppBoundDomains } from '../config/mobileBrowserPolicy';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Crypto from 'expo-crypto';
import WebView from 'react-native-webview';
import { PRODUCT_WELCOME_DOCUMENT } from './generated/product-welcome-document';

const localDocument = (url: string) => url === 'about:blank' || url.startsWith('about:blank#');

/** The shared website presentation, exported offline with no account or runtime bridge. */
export function MobilePublicWelcomeWebView({ active, onViewPlans, children }: { active: boolean; onViewPlans(): void; children: ReactNode }) {
  const web = useRef<WebView>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const documentId = useMemo(() => Crypto.randomUUID(), [attempt]);
  const html = useMemo(() => PRODUCT_WELCOME_DOCUMENT
    .replaceAll('__AGLIT_WELCOME_DOCUMENT__', documentId)
    .replaceAll('__AGLIT_WELCOME_NONCE__', Crypto.randomUUID()), [documentId]);
  const source = useMemo(() => ({ html, baseUrl: 'about:blank' }), [html]);
  const currentDocument = useRef(documentId);
  const activeRef = useRef(active);
  const lastSequence = useRef(0);
  currentDocument.current = documentId;
  activeRef.current = active;
  useEffect(() => {
    if (ready || failed) return;
    const timer = setTimeout(() => { if (currentDocument.current === documentId) setFailed(true); }, 10000);
    return () => clearTimeout(timer);
  }, [ready, failed, attempt]);
  useEffect(() => {
    if (active && ready && !failed) web.current?.injectJavaScript('window.__aglitWelcomeResume?.(); true;');
  }, [active, ready, failed]);
  const retry = () => {
    currentDocument.current = '';
    lastSequence.current = 0;
    setReady(false); setFailed(false); setAttempt(value => value + 1);
  };
  const fail = () => { if (currentDocument.current === documentId) setFailed(true); };
  return <View style={s.surface}>
    {!failed ? <WebView limitsNavigationsToAppBoundDomains={mobileAppBoundDomains} key={attempt} ref={web}
      source={source} style={[s.web, !ready && s.hidden]}
      pointerEvents={active && ready ? 'auto' : 'none'}
      accessibilityElementsHidden={!active || !ready} importantForAccessibility={active && ready ? 'auto' : 'no-hide-descendants'}
      javaScriptEnabled domStorageEnabled={false} sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false}
      mediaPlaybackRequiresUserAction allowsInlineMediaPlayback={false} mediaCapturePermissionGrantType="deny" geolocationEnabled={false}
      javaScriptCanOpenWindowsAutomatically={false} setSupportMultipleWindows
      allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
      mixedContentMode="never" allowsBackForwardNavigationGestures={false}
      // 13.15 opens excluded origins through the OS before its callback. Route all
      // requests to this exact local-document guard; '*' grants no navigation.
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={request => localDocument(request.url)}
      onOpenWindow={() => {}}
      onNavigationStateChange={state => { if (!localDocument(state.url)) fail(); }}
      onError={fail}
      onContentProcessDidTerminate={fail} onRenderProcessGone={fail}
      onFileDownload={() => {}}
      onMessage={event => {
        if (!localDocument(event.nativeEvent.url) || event.nativeEvent.data.length > 1024) return;
        try {
          const message = JSON.parse(event.nativeEvent.data);
          if (!message || typeof message !== 'object' || Array.isArray(message)
            || Object.keys(message).length !== 3 || message.document !== currentDocument.current
            || !Number.isSafeInteger(message.sequence) || message.sequence <= lastSequence.current
            || !['aglit:welcome-ready', 'aglit:view-plans'].includes(message.type)) return;
          lastSequence.current = message.sequence;
          if (message.type === 'aglit:welcome-ready') setReady(true);
          else if (activeRef.current && ready && !failed) {
            if (message.type === 'aglit:view-plans') { activeRef.current = false; onViewPlans(); }
          }
        } catch { /* Unknown document messages never reach account or purchase actions. */ }
      }} /> : null}
    {!ready || failed ? <View style={s.fallback}>
      {children}
      {failed ? <TouchableOpacity accessibilityRole="button" style={s.retry} onPress={retry}><Text style={s.retryText}>Reload introduction</Text></TouchableOpacity> : null}
    </View> : null}
  </View>;
}

const s = StyleSheet.create({
  surface: { flex: 1, backgroundColor: '#ffffff' },
  web: { flex: 1, backgroundColor: '#ffffff' },
  hidden: { opacity: 0 },
  fallback: { ...StyleSheet.absoluteFillObject, backgroundColor: '#ffffff' },
  retry: { minHeight: 44, paddingHorizontal: 28, justifyContent: 'center' },
  retryText: { fontSize: 13, color: '#525252', textDecorationLine: 'underline' },
});
