import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Linking, Pressable, SafeAreaView, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import productCopy from '../../types/src/product-copy.json';
import { mobileComputerTerms } from '../../host-setup-shared/src/contracts/mobile-computer-terms';
import { acceptMobileComputerTerms, hasAcceptedMobileComputerTerms } from './mobileComputerTerms';

/** Mount no computer, provider setup or runtime bridge until native acceptance is saved. */
export function MobileComputerTermsGate({ children, onSignIn, onClose }: { children: ReactNode; onSignIn?: () => void; onClose(): void }) {
  const [ready, setReady] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    void hasAcceptedMobileComputerTerms().then(value => { if (alive) setAccepted(value); })
      .catch(() => { if (alive) setError('Unable to read your saved acceptance. Please review the terms and try again.'); })
      .finally(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, []);
  const agree = async () => {
    if (!checked || saving) return;
    setSaving(true); setError('');
    try { await acceptMobileComputerTerms(checked); setAccepted(true); }
    catch { setError('Unable to save your acceptance. Please try again.'); }
    finally { setSaving(false); }
  };
  if (accepted) return <>{children}</>;
  return <SafeAreaView style={s.page}>
    <StatusBar barStyle="dark-content" hidden={false} />
    <View style={s.navigation}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onClose} style={s.action}><Text style={s.back}>‹ Back</Text></Pressable>
      {onSignIn && <Pressable accessibilityRole="button" accessibilityLabel="Sign in or sign up" onPress={onSignIn} style={s.action}>
        <Svg width={28} height={28} viewBox="0 0 24 24" fill="none" stroke="#111111" strokeWidth={1.7}><Circle cx={12} cy={12} r={9} /><Circle cx={12} cy={9} r={3} /><Path d="M5.5 18.3c.9-3 3-4.3 6.5-4.3s5.6 1.3 6.5 4.3" /></Svg>
      </Pressable>}
    </View>
    {!ready ? <ActivityIndicator accessibilityLabel="Loading setup terms" style={s.loading} /> : <ScrollView contentContainerStyle={s.content}>
      <Text accessibilityRole="header" style={s.title}>{productCopy.headline}</Text>
      <Text style={s.description}>Set up your AI on this phone.</Text>
      <Text style={s.body}>Connect your own AI provider account. Your AI can use its browser, files, and apps to work on your behalf. Review its actions and only connect accounts you want it to use.</Text>
      <View style={s.terms}>
        <Text style={s.heading}>Before you continue</Text>
        {mobileComputerTerms.documents.map(document => <Pressable key={document.id} accessibilityRole="link" onPress={() => { void Linking.openURL(document.url).catch(() => setError('Unable to open this document. Please try again.')); }} style={s.action}><Text style={s.link}>{document.label} ↗</Text></Pressable>)}
        <Pressable accessibilityRole="checkbox" accessibilityLabel="Accept Terms of Service and acknowledge Privacy Policy" accessibilityState={{ checked, disabled: saving }} disabled={saving} onPress={() => setChecked(value => !value)} style={s.checkboxRow}>
          <View style={[s.checkbox, checked && s.checked]}><Text style={s.checkmark}>{checked ? '✓' : ''}</Text></View>
          <Text style={s.acceptance}>I agree to the Terms of Service and acknowledge the Privacy Policy.</Text>
        </Pressable>
      </View>
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel="Agree and continue" disabled={!checked || saving} accessibilityState={{ disabled: !checked || saving }} onPress={() => void agree()} style={[s.continue, (!checked || saving) && s.disabled]}>
        {saving ? <ActivityIndicator color="#fff" /> : <Text style={s.continueText}>Agree and continue</Text>}
      </Pressable>
      <Text style={s.note}>No Aglit login is required to set up this phone. Sign in to control your other computers with Anywhere Access.</Text>
    </ScrollView>}
  </SafeAreaView>;
}
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#fff' },
  navigation: { width: '100%', maxWidth: 460, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 8 },
  action: { minHeight: 44, justifyContent: 'center' },
  back: { color: '#111', fontSize: 16, fontWeight: '600' },
  loading: { marginTop: 32 },
  content: { width: '100%', maxWidth: 460, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 24, paddingBottom: 32, gap: 20 },
  title: { color: '#111', fontSize: 36, lineHeight: 40, fontWeight: '800', letterSpacing: -1.1 },
  description: { color: '#111', fontSize: 19, lineHeight: 26, fontWeight: '600' },
  body: { color: '#525252', fontSize: 15, lineHeight: 23 },
  terms: { borderWidth: 1, borderColor: '#ddd', borderRadius: 12, padding: 18, gap: 8 },
  heading: { color: '#111', fontSize: 16, fontWeight: '600' },
  link: { color: '#111', fontSize: 15, textDecorationLine: 'underline' },
  checkboxRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, borderTopWidth: 1, borderTopColor: '#ddd', paddingTop: 16, marginTop: 4, minHeight: 64 },
  checkbox: { width: 24, height: 24, borderWidth: 1.5, borderColor: '#111', borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  checked: { backgroundColor: '#111' },
  checkmark: { color: '#fff', fontSize: 17, fontWeight: '700' },
  acceptance: { flex: 1, color: '#111', fontSize: 14, lineHeight: 21 },
  continue: { minHeight: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: '#111', padding: 14 },
  continueText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  disabled: { opacity: 0.35 },
  note: { color: '#666', fontSize: 13, lineHeight: 20 },
  error: { color: '#b42318', fontSize: 14, lineHeight: 21 },
});
