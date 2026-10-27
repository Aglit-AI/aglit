import { ActivityIndicator, Linking, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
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
  onSubscribe(): void;
  onRestore(): void;
  onSwitchAccounts(): void;
};

/** One presentation for iOS and Android; billing and account access stay in the gate. */
export function MobileSubscriptionPage({ accountEmail, checking, busy, requiresSignIn, canRestore, error, price, freePeriod, onSubscribe, onRestore, onSwitchAccounts }: Props) {
  return <SafeAreaView style={s.page}><ScrollView contentContainerStyle={s.content}>
    <View style={s.section}>
      <Text accessibilityRole="header" style={s.title}>{subscriptionCopy.title}</Text>
      {accountEmail ? <Text style={s.details}>Signed in as {accountEmail}</Text> : null}
    </View>
    <View style={s.section}>
      <Text style={s.description}>{subscriptionCopy.description}</Text>
      <Text style={s.details}>{subscriptionCopy.aiCredits}</Text>
    </View>
    <View style={s.section}>
      {price ? <>
        <Text style={s.price}>{price} / month</Text>
        {freePeriod ? <Text style={s.details}>{freePeriod} free, then {price} per month.</Text> : null}
        <Text style={s.details}>Renews automatically unless cancelled. Payment is charged to your store account. Cancel in your store subscription settings before renewal to avoid the next charge.</Text>
      </> : <Text style={s.details}>{checking ? 'Checking your subscription…' : 'Store pricing is currently unavailable. Tap Subscribe to try again.'}</Text>}
      <Text style={s.details}>{subscriptionCopy.accountTrial}</Text>
    </View>
    <View style={s.section}>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel="Subscribe" disabled={checking || busy || requiresSignIn}
        style={[s.primary, (checking || busy || requiresSignIn) && s.disabled]} onPress={onSubscribe}>
        {(checking || busy) ? <ActivityIndicator color="#ffffff" /> : null}
        <Text style={s.primaryText}>Subscribe</Text>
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
    <Text style={s.legal}>Read our <Text accessibilityRole="link" style={s.legalLink} onPress={() => void Linking.openURL('https://aglit.ai/terms/')}>Terms</Text> and <Text accessibilityRole="link" style={s.legalLink} onPress={() => void Linking.openURL('https://aglit.ai/privacy/')}>Privacy Policy</Text>.</Text>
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
