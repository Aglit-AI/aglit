import { mobileAppBoundDomains } from '../config/mobileBrowserPolicy';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useDevicePalette } from '../styles/devicePalette';
import { ActivityIndicator, Linking, Modal, Platform, Pressable, SafeAreaView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { mobileComputerTerms } from '../../host-setup-shared/src/contracts/mobile-computer-terms';

type Document = typeof mobileComputerTerms.documents[number];
const LegalDocuments = createContext<(url: string) => boolean>(() => false);
export const useMobileLegalDocuments = () => useContext(LegalDocuments);

/** Legal pages have no account, computer bridge or native runtime capabilities. */
export function MobileLegalDocuments({ children }: { children: ReactNode }) {
  const palette = useDevicePalette();
  const s = useMemo(() => createStyles(palette), [palette]);
  const [document, setDocument] = useState<Document | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!document || !loading || failed) return;
    const timer = setTimeout(() => { setLoading(false); setFailed(true); }, 30000);
    return () => clearTimeout(timer);
  }, [document, loading, failed, attempt]);
  const open = useCallback((value: string) => {
    let url: URL;
    try { url = new URL(value); } catch { return false; }
    const next = mobileComputerTerms.documents.find(item => url.origin === new URL(item.url).origin && url.pathname.replace(/\/+$/, '') === new URL(item.url).pathname.replace(/\/+$/, ''));
    if (!next || url.username || url.password) return false;
    setLoading(true); setFailed(false); setDocument(next);
    return true;
  }, []);
  return <LegalDocuments.Provider value={open}>
    {children}
    <Modal visible={document !== null} animationType="slide" onRequestClose={() => setDocument(null)}>
      <SafeAreaView style={s.page}>
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back to app" onPress={() => setDocument(null)} style={s.back}><Text style={s.backText}>‹ Back</Text></Pressable>
          <Text style={s.title}>{document?.label}</Text>
        </View>
        {document && <Text style={s.address}>{document.url}</Text>}
        {loading && !failed && <ActivityIndicator accessibilityLabel="Loading document" color={palette.action} style={s.loading} />}
        {failed ? <View style={s.failure}>
          <Text accessibilityRole="alert" style={s.errorText}>Unable to load this document. Check your connection and try again.</Text>
          <Pressable accessibilityRole="button" onPress={() => { setFailed(false); setLoading(true); setAttempt(value => value + 1); }} style={s.back}><Text style={s.backText}>Retry</Text></Pressable>
        </View> : document && <WebView limitsNavigationsToAppBoundDomains={mobileAppBoundDomains} key={`${document.id}:${attempt}`} style={s.webview}
          source={{ uri: `${document.url}?client=mobile` }} originWhitelist={['*']}
          onShouldStartLoadWithRequest={request => {
            if (request.isTopFrame !== false && request.navigationType === 'click' && request.url.startsWith('mailto:')) {
              void Linking.openURL(request.url).catch(() => {});
              return false;
            }
            if (!document) return false;
            try { const url = new URL(request.url); return url.origin === new URL(document.url).origin && !url.username && !url.password; } catch { return false; }
          }}
          onLoadStart={() => setLoading(true)} onLoadEnd={() => setLoading(false)}
          onError={() => { setLoading(false); setFailed(true); }}
          onHttpError={() => { setLoading(false); setFailed(true); }}
          sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false} allowFileAccess={false}
          javaScriptCanOpenWindowsAutomatically={false} setSupportMultipleWindows={false}
        />}
      </SafeAreaView>
    </Modal>
  </LegalDocuments.Provider>;
}
const createStyles = (palette: ReturnType<typeof useDevicePalette>) => StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.canvas, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight ?? 0 : 0 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border },
  back: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 8 },
  backText: { color: palette.link, fontSize: 16, fontWeight: '600' },
  title: { flex: 1, color: palette.text, fontSize: 16, fontWeight: '600' },
  address: { color: palette.secondary, fontSize: 12, paddingHorizontal: 24, paddingVertical: 8 },
  loading: { padding: 12 },
  webview: { flex: 1, backgroundColor: palette.canvas },
  failure: { padding: 24, gap: 12 },
  errorText: { color: palette.danger },
});
