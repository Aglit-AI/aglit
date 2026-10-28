import { useState } from 'react';
import { Linking, Platform, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import productIntro from '../../host-setup-shared/src/ui/product-intro-copy.json';
import { MobilePublicWelcomeWebView } from './MobilePublicWelcomeWebView';

type Props = {
  active: boolean;
  accountEmail: string | null;
  checking: boolean;
  busy: boolean;
  canRestore: boolean;
  error: string;
  onViewPlans(): void;
  onRestore(): void;
  onCheckAccess(): void;
  onSwitchAccounts(): void;
};

/** The unpaid account home. Purchase terms and checkout live on a separate page. */
export function MobileSubscriptionWelcome({ active, accountEmail, checking, busy, canRestore, error, onViewPlans, onRestore, onCheckAccess, onSwitchAccounts }: Props) {
  const [showGuide, setShowGuide] = useState(false);
  const [linkError, setLinkError] = useState('');
  const open = async (url: string) => {
    try { await Linking.openURL(url); setLinkError(''); }
    catch { setLinkError('Unable to open this link. Please try again.'); }
  };
  return <SafeAreaView style={s.page}>
    <MobilePublicWelcomeWebView active={active} onViewPlans={onViewPlans} onContactEnterprise={() => void open(`mailto:${productIntro.enterpriseEmail}`)}>
    <ScrollView contentContainerStyle={s.content}>
    <View style={s.hero}>
      <Text accessibilityRole="header" style={s.title}>{productIntro.titleLead}{"\n"}{productIntro.titleEnd}</Text>
      <Text style={s.description}>{productIntro.description}</Text>
      <Text style={s.details}>{productIntro.personalPlanNotice}</Text>
      <TouchableOpacity accessibilityRole="button" style={s.primary} onPress={onViewPlans}><Text style={s.primaryText}>View plans</Text></TouchableOpacity>
      <Text style={s.details}>{productIntro.enterpriseLabel} <Text accessibilityRole="link" style={s.footerText} onPress={() => void open(`mailto:${productIntro.enterpriseEmail}`)}>{productIntro.enterpriseEmail}</Text>.</Text>
      <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: showGuide }} style={s.action} onPress={() => setShowGuide(value => !value)}><Text style={s.actionText}>How it works</Text></TouchableOpacity>
      {showGuide ? <View style={s.guide}>
        <Text style={s.guideTitle}>{productIntro.platformTitle}</Text>
        <Text style={s.details}>{productIntro.platformDescription}</Text>
        <Text style={s.details}>Sign in here with the same Aglit account to connect through Anywhere Access.</Text>
        <Text style={s.details}>Connect your own AI provider account. Its usage limits and billing apply separately.</Text>
      </View> : null}
    </View>
    </ScrollView>
    </MobilePublicWelcomeWebView>
    <View style={s.account}>
      <Text style={s.requirement}>Anywhere Access requires an active subscription after your 30-day account trial.</Text>
      {accountEmail ? <Text style={s.details}>{accountEmail}</Text> : null}
      <View style={s.accountActions}>
        <TouchableOpacity accessibilityRole="button" disabled={busy} style={[s.action, busy && s.disabled]} onPress={onSwitchAccounts}><Text style={s.actionText}>Switch accounts</Text></TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" disabled={checking || busy} style={[s.action, (checking || busy) && s.disabled]} onPress={onCheckAccess}><Text style={s.actionText}>{checking ? 'Checking access…' : 'Check access'}</Text></TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" disabled={busy || !canRestore} style={[s.action, (busy || !canRestore) && s.disabled]} onPress={onRestore}><Text style={s.actionText}>Restore purchases</Text></TouchableOpacity>
      </View>
      {error ? <Text accessibilityRole="alert" style={s.details}>{error}</Text> : null}
    <View style={s.footer}>
      {Platform.OS === 'ios' ? <TouchableOpacity accessibilityRole="link" style={s.action} onPress={() => void open('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')}><Text style={s.footerText}>Terms of Use</Text></TouchableOpacity> : null}
      <TouchableOpacity accessibilityRole="link" style={s.action} onPress={() => void open('https://aglit.ai/terms/')}><Text style={s.footerText}>Terms</Text></TouchableOpacity>
      <TouchableOpacity accessibilityRole="link" style={s.action} onPress={() => void open('https://aglit.ai/privacy/')}><Text style={s.footerText}>Privacy</Text></TouchableOpacity>
    </View>
    {linkError ? <Text accessibilityRole="alert" style={s.details}>{linkError}</Text> : null}
    </View>
  </SafeAreaView>;
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#ffffff' },
  content: { flexGrow: 1, alignSelf: 'center', width: '100%', maxWidth: 440, paddingHorizontal: 28, paddingTop: 32, paddingBottom: 16, gap: 28 },
  hero: { gap: 18, paddingVertical: 24 },
  title: { fontSize: 38, lineHeight: 41, fontWeight: '800', letterSpacing: -1.5, color: '#090909' },
  description: { fontSize: 16, lineHeight: 24, color: '#525252' },
  primary: { minHeight: 52, marginTop: 8, justifyContent: 'center', alignItems: 'center', backgroundColor: '#111111', borderRadius: 8, paddingHorizontal: 18, paddingVertical: 14 },
  primaryText: { fontSize: 16, fontWeight: '600', color: '#ffffff' },
  action: { minHeight: 44, justifyContent: 'center' },
  actionText: { fontSize: 14, color: '#111111', textDecorationLine: 'underline' },
  requirement: { fontSize: 12, lineHeight: 18, color: '#666666' },
  guide: { gap: 10, paddingLeft: 16, borderLeftWidth: 2, borderLeftColor: '#d4d4d4' },
  guideTitle: { fontSize: 14, fontWeight: '600', color: '#111111' },
  details: { fontSize: 13, lineHeight: 20, color: '#525252' },
  account: { borderTopWidth: 1, borderTopColor: '#e5e5e5', paddingHorizontal: 28, paddingTop: 12, paddingBottom: 8, gap: 4 },
  accountActions: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 20 },
  disabled: { opacity: 0.45 },
  footer: { flexDirection: 'row', gap: 24 },
  footerText: { fontSize: 12, color: '#666666', textDecorationLine: 'underline' },
});
