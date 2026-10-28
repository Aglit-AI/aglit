import { useState } from 'react';
import { ActivityIndicator, Linking, Platform, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import subscriptionCopy from '../../host-setup-shared/src/ui/subscription-copy.json';

type Props = {
  accountEmail: string | null;
  checking: boolean;
  busy: boolean;
  requiresSignIn: boolean;
  canRestore: boolean;
  error: string;
  price?: string;
  freePeriod?: string;
  dismissed: boolean;
  onClose(): void;
  onOpen(): void;
  onSubscribe(): void;
  onRestore(): void;
  onSwitchAccounts(): void;
};

/** One presentation for iOS and Android; billing and account access stay in the gate. */
export function MobileSubscriptionPage({ accountEmail, checking, busy, requiresSignIn, canRestore, error, price, freePeriod, dismissed, onClose, onOpen, onSubscribe, onRestore, onSwitchAccounts }: Props) {
  const [linkError, setLinkError] = useState('');
  const open = async (url: string) => {
    try { await Linking.openURL(url); setLinkError(''); }
    catch { setLinkError('Unable to open this page. Please try again.'); }
  };
  return <SafeAreaView style={s.page}><ScrollView contentContainerStyle={s.content}>
    {!dismissed ? <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close subscription page" style={s.action} onPress={onClose}><Text style={s.actionText}>Close</Text></TouchableOpacity> : null}
    <View style={s.section}>
      <Text accessibilityRole="header" style={s.title}>{dismissed ? 'Welcome to Aglit' : subscriptionCopy.title}</Text>
      {accountEmail ? <Text style={s.details}>Signed in as {accountEmail}</Text> : null}
    </View>
    <View style={s.section}>
      <Text style={s.description}>{subscriptionCopy.description}</Text>
      <Text style={s.details}>{subscriptionCopy.aiCredits}</Text>
      <Text style={s.details}>{subscriptionCopy.requiredAccess}</Text>
    </View>
    {!dismissed ? <View style={s.section}>
      {price ? <>
        <Text style={s.price}>{price} / month</Text>
        {freePeriod ? <Text style={s.details}>{freePeriod} free, then {price} per month.</Text> : null}
        <Text style={s.details}>Renews automatically unless cancelled. Payment is charged to your store account. Cancel in your store subscription settings before renewal to avoid the next charge.</Text>
      </> : <Text style={s.details}>{checking ? 'Checking your subscription…' : 'Store pricing is currently unavailable. Tap Subscribe to try again.'}</Text>}
      <Text style={s.details}>{subscriptionCopy.accountTrial}</Text>
    </View> : null}
    <View style={s.section}>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={dismissed ? 'View subscription options' : 'Subscribe'} disabled={!dismissed && (checking || busy || requiresSignIn)}
        style={[s.primary, !dismissed && (checking || busy || requiresSignIn) && s.disabled]} onPress={dismissed ? onOpen : onSubscribe}>
        {!dismissed && (checking || busy) ? <ActivityIndicator color="#ffffff" /> : null}
        <Text style={s.primaryText}>{dismissed ? 'View subscription options' : 'Subscribe'}</Text>
      </TouchableOpacity>
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      <View style={s.actions}>
        <TouchableOpacity accessibilityRole="button" disabled={busy || !canRestore} style={[s.action, (busy || !canRestore) && s.disabled]} onPress={onRestore}>
          <Text style={s.actionText}>Restore Purchases</Text>
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" disabled={busy} style={[s.action, busy && s.disabled]} onPress={onSwitchAccounts}>
          <Text style={s.actionText}>Switch Accounts</Text>
        </TouchableOpacity>
      </View>
    </View>
    <TouchableOpacity accessibilityRole="link" style={s.action} onPress={() => void open(Platform.OS === 'ios' ? 'https://apps.apple.com/account/subscriptions' : 'https://play.google.com/store/account/subscriptions')}><Text style={s.actionText}>Manage or cancel subscription</Text></TouchableOpacity>
    {Platform.OS === 'ios' ? <Text accessibilityRole="link" style={[s.legal, s.legalLink]} onPress={() => void open('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')}>Terms of Use (Apple Standard EULA)</Text> : null}
    <Text style={s.legal}>Read our <Text accessibilityRole="link" style={s.legalLink} onPress={() => void open('https://aglit.ai/terms/')}>Terms</Text> and <Text accessibilityRole="link" style={s.legalLink} onPress={() => void open('https://aglit.ai/privacy/')}>Privacy Policy</Text>.</Text>
    {linkError ? <Text accessibilityRole="alert" style={s.error}>{linkError}</Text> : null}
  </ScrollView></SafeAreaView>;
}
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#ffffff' },
  content: { flexGrow: 1, justifyContent: 'center', alignSelf: 'center', width: '100%', maxWidth: 420, paddingHorizontal: 24, paddingVertical: 32, gap: 24 },
  section: { gap: 10 },
  title: { fontSize: 28, lineHeight: 34, fontWeight: '700', color: '#000000' },
  description: { fontSize: 16, lineHeight: 23, color: '#000000' },
  details: { fontSize: 13, lineHeight: 19, color: '#000000' },
  price: { fontSize: 24, lineHeight: 30, fontWeight: '600', color: '#000000' },
  primary: { minHeight: 52, paddingHorizontal: 18, paddingVertical: 14, borderRadius: 8, backgroundColor: '#000000', flexDirection: 'row', gap: 10, justifyContent: 'center', alignItems: 'center' },
  primaryText: { fontSize: 16, fontWeight: '600', color: '#ffffff' },
  disabled: { opacity: 0.45 },
  error: { fontSize: 13, lineHeight: 19, color: '#000000' },
  actions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  action: { minHeight: 44, justifyContent: 'center' },
  actionText: { fontSize: 14, color: '#000000', textDecorationLine: 'underline' },
  legal: { fontSize: 12, lineHeight: 18, color: '#000000', textAlign: 'center' },
  legalLink: { color: '#000000', textDecorationLine: 'underline' },
});
