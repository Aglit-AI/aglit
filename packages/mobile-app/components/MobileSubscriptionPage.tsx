import { MOBILE_TERMS_URL, MOBILE_PRIVACY_URL } from '../config/mobileRuntimeConfig';
import type { PublicApiSchema } from '@aglit-ai/types';
import { useMemo, useState } from 'react';
import { useDevicePalette } from '../styles/devicePalette';
import { useMobileLegalDocuments } from './MobileLegalDocuments';
import { ActivityIndicator, Linking, Platform, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import subscriptionCopy from '../../host-setup-shared/src/ui/subscription-copy.json';
import productIntro from '../../host-setup-shared/src/ui/product-intro-copy.json';

type Props = {
  accountEmail: string | null;
  accessStatus: PublicApiSchema.components['schemas']['SubscriptionAccessStatus'] | null;
  checking: boolean;
  busy: boolean;
  requiresSignIn: boolean;
  canRestore: boolean;
  error: string;
  productTitle?: string;
  price?: string;
  freePeriod?: string;
  onClose(): void;
  onSubscribe(): void;
  onRestore(): void;
  onSwitchAccounts(): void;
};

/** One presentation for iOS and Android; billing and account access stay in the gate. */
export function MobileSubscriptionPage({ accountEmail, accessStatus, checking, busy, requiresSignIn, canRestore, error, productTitle, price, freePeriod, onClose, onSubscribe, onRestore, onSwitchAccounts }: Props) {
  const openLegalDocument = useMobileLegalDocuments();
  const palette = useDevicePalette();
  const s = useMemo(() => createStyles(palette), [palette]);
  const [linkError, setLinkError] = useState('');
  const open = async (url: string) => {
    if (openLegalDocument(url)) { setLinkError(''); return; }
    try { await Linking.openURL(url); setLinkError(''); }
    catch { setLinkError('Unable to open this page. Please try again.'); }
  };
  const subscribeLabel = requiresSignIn ? 'Sign in to continue' : !price || !accessStatus ? 'Reload plans' : freePeriod ? `Start ${freePeriod} free trial` : 'Subscribe monthly';
  return <SafeAreaView style={s.page}>
    <View style={s.navigation}><TouchableOpacity accessibilityRole="button" accessibilityLabel="Back" style={s.back} onPress={onClose}><Text accessible={false} style={s.backIcon}>‹</Text></TouchableOpacity></View>
    <ScrollView contentContainerStyle={s.content}>
    <View style={s.section}>
      <Text accessibilityRole="header" style={s.title}>{productTitle || subscriptionCopy.title}</Text>
    </View>
    <View style={s.section}>
      <Text style={s.description}>{subscriptionCopy.description}</Text>
      {subscriptionCopy.benefits.map(benefit => <Text key={benefit} style={s.details}>• {benefit}</Text>)}
    </View>
    <View style={s.section}>
      {accessStatus?.hasSubscription ? <>
        <Text style={s.details}>{accessStatus.hasSubscription ? 'Pro Anywhere Access is active.' : accessStatus.trialActive ? 'Your Anywhere Access account trial is active.' : 'Anywhere Access is active.'}</Text>
        {accessStatus.trialActive && accessStatus.trialExpiresAt ? <Text style={s.details}>Account trial ends {new Date(accessStatus.trialExpiresAt).toLocaleDateString()}.</Text> : null}
      </> : <>{price ? <>
        <Text style={s.price}>{price} / month</Text>
        {freePeriod ? <Text style={s.details}>{freePeriod} free, then {price} per month.</Text> : null}
      </> : <Text style={s.details}>{checking ? 'Checking your subscription…' : 'Store pricing is currently unavailable. Reload plans to try again.'}</Text>}
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={subscribeLabel} disabled={checking || busy}
        style={[s.primary, (checking || busy) && s.disabled]} onPress={onSubscribe}>
        {checking || busy ? <ActivityIndicator color={palette.onAction} /> : null}
        <Text style={s.primaryText}>{subscribeLabel}</Text>
      </TouchableOpacity>
      <Text style={s.details}>Renews monthly unless cancelled. Payment is charged to your store account. Cancel in your store subscription settings before renewal to avoid the next charge.</Text></>}
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
    </View>
    <View style={s.section}>
      {accountEmail ? <Text style={s.details}>Signed in as {accountEmail}</Text> : null}
      <View style={s.actions}>
        <TouchableOpacity accessibilityRole="button" disabled={busy || !canRestore} style={[s.action, (busy || !canRestore) && s.disabled]} onPress={onRestore}>
          <Text style={s.actionText}>Restore Purchases</Text>
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" disabled={busy} style={[s.action, busy && s.disabled]} onPress={onSwitchAccounts}>
          <Text style={s.actionText}>{accountEmail ? 'Switch Accounts' : 'Sign in'}</Text>
        </TouchableOpacity>
      </View>
    </View>
    <Text style={s.details}>{subscriptionCopy.aiCredits}</Text>
    <Text style={s.details}>{productIntro.supportLabel} <Text accessibilityRole="link" style={s.legalLink} onPress={() => void open(`mailto:${productIntro.supportEmail}`)}>{productIntro.supportEmail}</Text>.</Text>
    <Text style={s.details}>{subscriptionCopy.accountTrial} The account trial and any eligible store trial are separate.</Text>
    <TouchableOpacity accessibilityRole="link" style={s.action} onPress={() => void open(Platform.OS === 'ios' ? 'https://apps.apple.com/account/subscriptions' : 'https://play.google.com/store/account/subscriptions')}><Text style={s.actionText}>Manage or cancel subscription</Text></TouchableOpacity>
    {Platform.OS === 'ios' ? <Text accessibilityRole="link" style={[s.legal, s.legalLink]} onPress={() => void open('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')}>Apple EULA</Text> : null}
    <Text style={s.legal}>Read our <Text accessibilityRole="link" style={s.legalLink} onPress={() => void open(MOBILE_TERMS_URL)}>Aglit Terms</Text> and <Text accessibilityRole="link" style={s.legalLink} onPress={() => void open(MOBILE_PRIVACY_URL)}>Privacy Policy</Text>.</Text>
    {linkError ? <Text accessibilityRole="alert" style={s.error}>{linkError}</Text> : null}
  </ScrollView></SafeAreaView>;
}
const createStyles = (palette: ReturnType<typeof useDevicePalette>) => StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.canvas },
  navigation: { alignSelf: 'center', width: '100%', maxWidth: 420, paddingHorizontal: 12, paddingTop: 4 },
  content: { flexGrow: 1, alignSelf: 'center', width: '100%', maxWidth: 420, paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24, gap: 22 },
  section: { gap: 10 },
  title: { fontSize: 28, lineHeight: 34, fontWeight: '700', color: palette.text },
  description: { fontSize: 16, lineHeight: 23, color: palette.text },
  details: { fontSize: 13, lineHeight: 19, color: palette.secondary },
  price: { fontSize: 24, lineHeight: 30, fontWeight: '600', color: palette.text },
  primary: { minHeight: 52, paddingHorizontal: 18, paddingVertical: 14, borderRadius: 8, backgroundColor: palette.action, flexDirection: 'row', gap: 10, justifyContent: 'center', alignItems: 'center' },
  primaryText: { fontSize: 16, fontWeight: '600', color: palette.onAction },
  disabled: { opacity: 0.45 },
  error: { fontSize: 13, lineHeight: 19, color: palette.danger },
  actions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  action: { minHeight: 44, justifyContent: 'center' },
  actionText: { fontSize: 14, color: palette.link, textDecorationLine: 'underline' },
  back: { minWidth: 44, minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', alignItems: 'center' },
  backIcon: { fontSize: 36, lineHeight: 40, color: palette.text },
  legal: { fontSize: 12, lineHeight: 18, color: palette.secondary, textAlign: 'center' },
  legalLink: { color: palette.link, textDecorationLine: 'underline' },
});
