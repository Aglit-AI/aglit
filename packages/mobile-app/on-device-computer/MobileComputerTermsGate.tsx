import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, SafeAreaView, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { useMobileLegalDocuments } from '../components/MobileLegalDocuments';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import productCopy from '../../types/src/product-copy.json';
import { mobileComputerTerms } from '../../host-setup-shared/src/contracts/mobile-computer-terms';
import { acceptMobileComputerTerms, hasAcceptedMobileComputerTerms } from './mobileComputerTerms';

/** Mount no computer, provider setup or runtime bridge until native acceptance is saved. */
export function MobileComputerTermsGate({ children, review = false, onContinue, onSignIn, onClose, onCancel }: { children: ReactNode; review?: boolean; onContinue?(): void; onSignIn?(): void; onClose?(): void; onCancel?(): void }) {
  const openLegalDocument = useMobileLegalDocuments();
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
    try { await acceptMobileComputerTerms(checked); setAccepted(true); onContinue?.(); }
    catch { setError('Unable to save your acceptance. Please try again.'); }
    finally { setSaving(false); }
  };
  const terms = <SafeAreaView style={s.page}>
    <StatusBar barStyle="dark-content" hidden={false} />
    {!ready ? <ActivityIndicator accessibilityLabel="Loading setup terms" style={s.loading} /> : <ScrollView contentContainerStyle={s.content}>
      <View accessible={false} style={s.illustration}>
        <Svg width={116} height={92} viewBox="0 0 132 104" fill="none">
          <Rect x={18} y={12} width={96} height={66} rx={9} fill="#fafafa" stroke="#171717" strokeWidth={1.8} />
          <Rect x={26} y={20} width={80} height={50} rx={4} fill="#fff" stroke="#e5e5e5" />
          <Path d="M26 33h80" stroke="#e5e5e5" />
          <Circle cx={33} cy={27} r={1.5} fill="#a3a3a3" /><Circle cx={39} cy={27} r={1.5} fill="#d4d4d4" /><Circle cx={45} cy={27} r={1.5} fill="#d4d4d4" />
          <Path d="m62 43 14 10-7 1-3 7-4-18Z" fill="#171717" stroke="#171717" strokeLinejoin="round" />
          <Path d="M57 78v10m18-10v10M45 91h42" stroke="#171717" strokeWidth={1.8} strokeLinecap="round" />
        </Svg>
      </View>
      <View style={s.header}>
      <Text accessibilityRole="header" style={s.title}>{productCopy.headline}</Text>
      <Text style={s.description}>A private workspace on this phone for your AI’s browser, files, and apps.</Text>
      </View>
      <View style={s.terms}>
        {mobileComputerTerms.documents.map(document => <Pressable key={document.id} accessibilityRole="link" onPress={() => openLegalDocument(document.url)} style={[s.document, document.id === 'terms' && s.documentDivider]}><Text style={s.link}>{document.label}</Text><Svg width={16} height={16} viewBox="0 0 16 16" fill="none"><Path d="M9 3h4v4M13 3 7 9M6 3H3v10h10v-3" stroke="#737373" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" /></Svg></Pressable>)}
      </View>
        <Pressable accessibilityRole="checkbox" accessibilityLabel="Accept Terms of Service and acknowledge Privacy Policy" accessibilityState={{ checked, disabled: saving }} disabled={saving} onPress={() => setChecked(value => !value)} style={s.checkboxRow}>
          <View style={[s.checkbox, checked && s.checked]}><Text style={s.checkmark}>{checked ? '✓' : ''}</Text></View>
          <Text style={s.acceptance}>I agree to the Terms of Service and acknowledge the Privacy Policy.</Text>
        </Pressable>
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel="Agree and continue" disabled={!checked || saving} accessibilityState={{ disabled: !checked || saving }} onPress={() => void agree()} style={[s.continue, (!checked || saving) && s.disabled]}>
        {saving ? <ActivityIndicator color="#fff" /> : <Text style={s.continueText}>Agree and continue</Text>}
      </Pressable>
      <Text style={s.note}>Runs on this phone. No Aglit account required.</Text>
      {onCancel && <Pressable accessibilityRole="button" disabled={saving} onPress={onCancel} style={s.signIn}><Text style={s.signInText}>Cancel</Text></Pressable>}
      {!onCancel && !review && !onSignIn && onClose && <Pressable accessibilityRole="button" accessibilityLabel="Back to your computers" onPress={onClose} style={s.signIn}><Text style={s.signInText}>Back to your computers</Text></Pressable>}
      {!review && onSignIn && <Pressable accessibilityRole="button" accessibilityLabel="Connect to an existing computer" onPress={onSignIn} style={s.signIn}><Text style={s.signInText}>Connect to an existing computer</Text></Pressable>}
    </ScrollView>}
  </SafeAreaView>;
  return <View style={{ flex: 1 }}>
    {accepted && <View collapsable={false} pointerEvents={review ? 'none' : 'auto'} accessibilityElementsHidden={review} importantForAccessibility={review ? 'no-hide-descendants' : 'auto'} style={[{ flex: 1 }, review && { opacity: 0 }]}>{children}</View>}
    {(!accepted || review) && <View style={accepted ? StyleSheet.absoluteFill : { flex: 1 }}>{terms}</View>}
  </View>;
}
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#fff', paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight ?? 0 : 0 },
  loading: { marginTop: 32 },
  content: { flexGrow: 1, justifyContent: 'center', width: '100%', maxWidth: 420, alignSelf: 'center', paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24, gap: 20 },
  illustration: { alignItems: 'center' },
  header: { alignItems: 'center', gap: 12 },
  title: { color: '#0a0a0a', fontFamily: 'Manrope', fontSize: 28, lineHeight: 35, fontWeight: '600', letterSpacing: -0.98, textAlign: 'center' },
  description: { maxWidth: 320, color: '#737373', fontFamily: 'Manrope', fontSize: 15, lineHeight: 24, textAlign: 'center' },
  terms: { borderWidth: 1, borderColor: '#e5e5e5', borderRadius: 12, paddingHorizontal: 16 },
  document: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 52, gap: 12 },
  documentDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#e5e5e5' },
  link: { color: '#171717', fontFamily: 'Manrope', fontSize: 14, fontWeight: '500' },
  checkboxRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, minHeight: 44 },
  checkbox: { width: 20, height: 20, marginTop: 2, borderWidth: 1.3, borderColor: '#a3a3a3', borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  checked: { backgroundColor: '#171717', borderColor: '#171717' },
  checkmark: { color: '#fff', fontSize: 14, fontWeight: '700' },
  acceptance: { flex: 1, color: '#525252', fontFamily: 'Manrope', fontSize: 13, lineHeight: 21 },
  continue: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: '#0a0a0a', paddingHorizontal: 20, paddingVertical: 12 },
  continueText: { color: '#fff', fontFamily: 'Manrope', fontSize: 14, fontWeight: '600' },
  disabled: { opacity: 0.4 },
  signIn: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 12, borderWidth: 1, borderColor: '#e5e5e5', paddingHorizontal: 16 },
  signInText: { color: '#171717', fontFamily: 'Manrope', fontSize: 14, fontWeight: '600' },
  note: { color: '#737373', fontFamily: 'Manrope', fontSize: 12, lineHeight: 20, textAlign: 'center' },
  error: { color: '#b42318', fontSize: 14, lineHeight: 21 },
});
