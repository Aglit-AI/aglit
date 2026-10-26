import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View, useColorScheme } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useIAP, getAvailablePurchases, isEligibleForIntroOfferIOS, type Purchase } from 'expo-iap';
import type { PublicApiSchema } from '@aglit-ai/types';
import { PublicApiClientError } from '@aglit-ai/public-api-client';
import subscriptionCopy from '../../host-setup-shared/src/ui/subscription-copy.json';
import type { createMobilePublicApiClient } from '../lib/publicApiClient';

type Status = PublicApiSchema.components['schemas']['SubscriptionAccessStatus'];
type Props = { client: ReturnType<typeof createMobilePublicApiClient>; accountEmail: string | null; onSignOut: () => void; children: React.ReactNode };
const PRODUCT_ID = 'ai.aglit.anywhere.monthly';

// React Native 0.81's AbortSignal has no static timeout method.
async function withSubscriptionTimeout<T>(timeoutMs: number, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await request(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Account-scoped gate: the server verifies store ownership and current team membership. */
export function MobileSubscriptionGate({ client, accountEmail, onSignOut, children }: Props) {
  const dark = useColorScheme() === 'dark';
  const colors = dark ? { background: '#0a0a0a', foreground: '#fafafa', secondary: '#a3a3a3' }
    : { background: '#ffffff', foreground: '#171717', secondary: '#525252' };
  const mounted = useRef(true);
  const [status, setStatus] = useState<Status | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [introEligible, setIntroEligible] = useState(false);
  const [requiresSignIn, setRequiresSignIn] = useState(false);
  const inFlight = useRef<Promise<Status> | null>(null);
  const refresh = useCallback(() => {
    if (inFlight.current) return inFlight.current;
    setChecking(true);
    const request = (async () => {
      try {
        const next = await withSubscriptionTimeout(15000, signal => client.invoke('/subscriptions/access', {}, { signal }));
        if (mounted.current) { setStatus(next); setError(''); setRequiresSignIn(false); }
        return next;
      } catch (failure) {
        if (mounted.current) {
          const signIn = failure instanceof PublicApiClientError && failure.status === 401;
          setStatus(null); setRequiresSignIn(signIn);
          setError(signIn ? 'Sign in again to check your subscription.' : 'Unable to check your subscription. Check your connection and try again.');
        }
        throw new Error('Unable to check account subscription');
      } finally { if (mounted.current) setChecking(false); }
    })();
    inFlight.current = request;
    void request.then(() => { if (inFlight.current === request) inFlight.current = null; }, () => { if (inFlight.current === request) inFlight.current = null; });
    return request;
  }, [client]);
  useEffect(() => {
    mounted.current = true;
    void refresh().catch(() => {});
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') void refresh().catch(() => {}); });
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh().catch(() => {}); }, 60000);
    return () => { mounted.current = false; foreground.remove(); clearInterval(timer); };
  }, [refresh]);
  useEffect(() => {
    if (!status?.expiresAt || status.teamExempt) return;
    const remaining = status.expiresAt - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => {
      setStatus(current => current && current.expiresAt && current.expiresAt <= Date.now() ? { ...current, entitled: false, hasSubscription: false } : current);
      void refresh().catch(() => {});
    }, Math.min(remaining, 2147483647));
    return () => clearTimeout(timer);
  }, [status, refresh]);

  const verify = useCallback(async (purchase: Purchase) => {
    if (!mounted.current || purchase.productId !== PRODUCT_ID) return;
    const purchaseId = Platform.OS === 'ios' ? purchase.id : purchase.purchaseToken;
    if (!purchaseId) throw new Error('Store purchase details are unavailable. Try Restore purchases.');
    const next = await withSubscriptionTimeout(30000, signal => client.invoke('/subscriptions/mobile/verify', {
      store: Platform.OS === 'ios' ? 'apple' : 'google', purchaseId,
    }, { signal }));
    if (mounted.current) setStatus(next);
  }, [client]);
  const iap = useIAP({
    onPurchaseSuccess: purchase => {
      if (purchase.productId !== PRODUCT_ID || !mounted.current) return;
      void (async () => {
        try {
          await verify(purchase);
          if (!mounted.current) return;
          await iap.finishTransaction({ purchase, isConsumable: false });
          await refresh();
        } catch (failure) { if (mounted.current) setError(failure instanceof Error ? failure.message : 'Unable to verify purchase. Try Restore purchases.'); }
        finally { if (mounted.current) setBusy(false); }
      })();
    },
    onPurchaseError: failure => { if (mounted.current) { setBusy(false); if (failure.code !== 'user-cancelled') setError(failure.message); } },
    onError: () => { if (mounted.current) setError('Unable to reach the store. Please try again.'); },
  });
  useEffect(() => {
    if (iap.connected && !status?.entitled) void iap.fetchProducts({ skus: [PRODUCT_ID], type: 'subs' })
      .catch(() => { if (mounted.current) setError('Subscription pricing is unavailable. Please try again.'); });
  }, [iap.connected, iap.fetchProducts, status?.entitled]);
  const product = iap.subscriptions.find(item => item.id === PRODUCT_ID);
  const androidTrialOffer = product?.platform === 'android'
    ? product.subscriptionOffers.find(offer => {
      const phase = offer.pricingPhasesAndroid?.pricingPhaseList[0];
      return offer.basePlanIdAndroid === 'monthly' && offer.id === 'trial-30-days'
        && phase?.priceAmountMicros === '0' && Number(phase.billingCycleCount) === 1
        && phase.billingPeriod === 'P30D';
    })
    : null;
  const androidOffer = androidTrialOffer ?? (product?.platform === 'android'
    ? product.subscriptionOffers.find(offer => offer.basePlanIdAndroid === 'monthly' && !offer.pricingPhasesAndroid?.pricingPhaseList.some(phase => phase.priceAmountMicros === '0'))
    : null);
  const androidPhases = androidOffer?.pricingPhasesAndroid?.pricingPhaseList;
  const hasAndroidTrial = Boolean(androidTrialOffer);
  useEffect(() => {
    setIntroEligible(false);
    if (product?.platform !== 'ios' || !product.subscriptionGroupIdIOS) return;
    let cancelled = false;
    void isEligibleForIntroOfferIOS(product.subscriptionGroupIdIOS).then(eligible => {
      const period = product.introductoryPriceSubscriptionPeriodIOS;
      const count = Number(product.introductoryPriceNumberOfPeriodsIOS);
      const oneMonth = period === 'month' && count === 1;
      if (!cancelled) setIntroEligible(eligible && product.introductoryPricePaymentModeIOS === 'free-trial'
        && product.introductoryPriceAsAmountIOS != null
        && Number(product.introductoryPriceAsAmountIOS) === 0 && oneMonth);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [product]);
  const trial = Platform.OS === 'ios' ? introEligible : hasAndroidTrial;
  const regularPrice = androidPhases?.[androidPhases.length - 1]?.formattedPrice ?? product?.displayPrice;
  const subscribe = async () => {
    if (busy) return;
    if (!iap.connected) { setError('Connecting to the store. Please try again.'); return; }
    if (!status || !product) return;
    if (Platform.OS === 'android' && !androidOffer?.offerTokenAndroid) { setError('This subscription is unavailable in Google Play.'); return; }
    setBusy(true); setError('');
    try {
      const current = await refresh();
      if (!mounted.current) return;
      if (current.entitled) { setBusy(false); return; }
      await iap.requestPurchase({ type: 'subs', request: {
        apple: { sku: PRODUCT_ID, appAccountToken: current.appleAccountToken, andDangerouslyFinishTransactionAutomatically: false },
        google: { skus: [PRODUCT_ID], obfuscatedAccountId: current.googleAccountId,
          subscriptionOffers: [{ sku: PRODUCT_ID, offerToken: androidOffer?.offerTokenAndroid ?? '' }] },
      } });
    } catch { if (mounted.current) { setBusy(false); setError('Unable to start purchase. Please try again.'); } }
  };
  const retry = async () => {
    await refresh().catch(() => {});
    if (mounted.current && iap.connected) await iap.fetchProducts({ skus: [PRODUCT_ID], type: 'subs' })
      .catch(() => { if (mounted.current) setError('Subscription pricing is unavailable. Please try again.'); });
  };
  const restore = async () => {
    setBusy(true); setError('');
    try {
      const purchases = await getAvailablePurchases();
      for (const purchase of purchases.filter(item => item.productId === PRODUCT_ID)) {
        await verify(purchase);
        if (mounted.current) await iap.finishTransaction({ purchase, isConsumable: false });
      }
      await refresh();
    } catch { if (mounted.current) setError('Unable to restore this purchase. Use the Aglit account that originally subscribed.'); }
    finally { if (mounted.current) setBusy(false); }
  };
  if (status?.entitled) return <>{children}</>;
  return <SafeAreaView style={[s.page, { backgroundColor: colors.background }]}><StatusBar style={dark ? 'light' : 'dark'} /><ScrollView contentContainerStyle={s.content}>
    <Text accessibilityRole="header" style={[s.title, { color: colors.foreground }]}>{subscriptionCopy.title}</Text>
    {accountEmail ? <Text style={[s.terms, { color: colors.secondary }]}>Signed in as {accountEmail}</Text> : null}
    <Text style={[s.description, { color: colors.secondary }]}>{subscriptionCopy.description}</Text>
    <Text style={[s.terms, { color: colors.foreground }]}>{subscriptionCopy.aiCredits}</Text>
    {checking ? <ActivityIndicator color={colors.foreground} accessibilityLabel="Checking subscription" /> : <>
      <Text style={[s.price, { color: colors.foreground }]}>{trial ? (Platform.OS === 'ios' ? '1 month free' : '30 days free') : (regularPrice ? `${regularPrice} / month` : 'Subscription unavailable')}</Text>
      {trial && regularPrice ? <Text style={[s.terms, { color: colors.secondary }]}>Then {regularPrice} per month. Renews automatically unless cancelled.</Text> : null}
      {regularPrice ? <Text style={[s.terms, { color: colors.secondary }]}>Payment is charged to your {Platform.OS === 'ios' ? 'Apple' : 'Google Play'} account. Cancel in your store subscription settings before renewal to avoid the next charge.</Text> : null}
      <TouchableOpacity accessibilityRole="button" style={[s.primary, { backgroundColor: colors.foreground }, (busy || Boolean(status) && (!product || !iap.connected)) && s.disabled]} disabled={busy || Boolean(status) && (!product || !iap.connected)} onPress={() => void (requiresSignIn ? onSignOut() : status ? subscribe() : retry())}>
        {busy ? <ActivityIndicator color={colors.background} /> : <Text style={[s.primaryText, { color: colors.background }]}>{requiresSignIn ? 'Sign in again' : !status ? 'Try again' : !iap.connected ? 'Connecting to store…' : !product ? 'Subscription unavailable' : trial ? 'Start free trial' : 'Subscribe monthly'}</Text>}
      </TouchableOpacity>
      {error ? <Text accessibilityRole="alert" style={[s.error, { color: colors.foreground }]}>{error}</Text> : null}
      <View style={s.actions}>
        <TouchableOpacity accessibilityRole="button" disabled={busy || !iap.connected} onPress={() => void restore()}><Text style={[s.link, { color: colors.foreground }]}>Restore purchases</Text></TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={() => void retry()}><Text style={[s.link, { color: colors.foreground }]}>Check access again</Text></TouchableOpacity>
      </View>
      <Text style={[s.terms, { color: colors.secondary }]}>{subscriptionCopy.teamAccess}</Text>
      <View style={s.links}><Text onPress={() => void Linking.openURL('https://aglit.ai/terms/')} style={[s.link, { color: colors.foreground }]}>Terms</Text><Text onPress={() => void Linking.openURL('https://aglit.ai/privacy/')} style={[s.link, { color: colors.foreground }]}>Privacy</Text></View>
      <TouchableOpacity accessibilityRole="button" onPress={onSignOut}><Text style={[s.link, { color: colors.foreground }]}>Use another account</Text></TouchableOpacity>
    </>}
  </ScrollView></SafeAreaView>;
}
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#ffffff' }, content: { flexGrow: 1, justifyContent: 'center', alignSelf: 'center', width: '100%', maxWidth: 480, padding: 28, gap: 18 },
  title: { fontSize: 32, fontWeight: '700', color: '#111827' }, description: { fontSize: 17, lineHeight: 25, color: '#374151' },
  price: { fontSize: 26, fontWeight: '600', color: '#111827', marginTop: 12 }, terms: { fontSize: 13, lineHeight: 20, color: '#4b5563' },
  primary: { padding: 16, borderRadius: 10, alignItems: 'center' }, primaryText: { fontSize: 16, fontWeight: '600' },
  disabled: { opacity: 0.45 }, link: { fontSize: 14, textDecorationLine: 'underline', paddingVertical: 6 }, actions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 16 }, links: { flexDirection: 'row', gap: 24 }, error: { fontSize: 14, lineHeight: 20 },
});
