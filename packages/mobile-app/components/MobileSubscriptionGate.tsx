import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useIAP, getAvailablePurchases, isEligibleForIntroOfferIOS, deepLinkToSubscriptions, type Purchase } from 'expo-iap';
import type { PublicApiSchema } from '@aglit-ai/types';
import type { createMobilePublicApiClient } from '../lib/publicApiClient';

type Status = PublicApiSchema.components['schemas']['SubscriptionAccessStatus'];
type Props = { client: ReturnType<typeof createMobilePublicApiClient>; onSignOut: () => void; children: React.ReactNode };
const PRODUCT_ID = 'ai.aglit.anywhere.monthly';

/** Account-scoped gate: the server verifies store ownership and current team membership. */
export function MobileSubscriptionGate({ client, onSignOut, children }: Props) {
  const mounted = useRef(true);
  const [status, setStatus] = useState<Status | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [introEligible, setIntroEligible] = useState(false);
  const inFlight = useRef<Promise<Status> | null>(null);
  const refresh = useCallback(() => {
    if (inFlight.current) return inFlight.current;
    const request = (async () => {
      try {
        const next = await client.invoke('/subscriptions/access', {}, { signal: AbortSignal.timeout(15000) });
        if (mounted.current) { setStatus(next); setError(''); }
        return next;
      } catch {
        if (mounted.current) { setStatus(null); setError('Unable to check Anywhere Access. Check your connection and try again.'); }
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
    const next = await client.invoke('/subscriptions/mobile/verify', { store: Platform.OS === 'ios' ? 'apple' : 'google', purchaseId },
      { signal: AbortSignal.timeout(30000) });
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
    if (iap.connected && !status?.entitled) void iap.fetchProducts({ skus: [PRODUCT_ID], type: 'subs' });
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
    if (!status || !product || busy || !iap.connected) return;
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
  return <SafeAreaView style={s.page}><ScrollView contentContainerStyle={s.content}>
    <Text style={s.title}>Anywhere Access</Text>
    <Text style={s.description}>One subscription works on Mac, Windows, Android, and iOS. Sign in with the same Aglit account.</Text>
    {checking ? <ActivityIndicator accessibilityLabel="Checking subscription" /> : <>
      <Text style={s.price}>{trial ? (Platform.OS === 'ios' ? '1 month free' : '30 days free') : (regularPrice ? `${regularPrice} / month` : 'Subscription unavailable')}</Text>
      {trial && regularPrice ? <Text style={s.terms}>Then {regularPrice} per month. Renews automatically unless cancelled.</Text> : null}
      {regularPrice ? <Text style={s.terms}>Payment is charged to your {Platform.OS === 'ios' ? 'Apple' : 'Google Play'} account. Cancel in your store subscription settings before renewal to avoid the next charge.</Text> : null}
      <TouchableOpacity accessibilityRole="button" style={[s.primary, (!product || busy || !status) && s.disabled]} disabled={!product || busy || !status} onPress={() => void subscribe()}>
        {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryText}>{trial ? 'Start free trial' : 'Subscribe monthly'}</Text>}
      </TouchableOpacity>
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      <TouchableOpacity accessibilityRole="button" disabled={busy || !iap.connected} onPress={() => void restore()}><Text style={s.link}>Restore purchases</Text></TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" onPress={() => void refresh().catch(() => {})}><Text style={s.link}>Check access again</Text></TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" onPress={() => void deepLinkToSubscriptions({ skuAndroid: PRODUCT_ID, packageNameAndroid: 'ai.aglit.mobile' })}><Text style={s.link}>Manage subscription</Text></TouchableOpacity>
      <Text style={s.terms}>Accepted team members can use Anywhere Access without a subscription.</Text>
      <View style={s.links}><Text onPress={() => void Linking.openURL('https://aglit.ai/terms/')} style={s.link}>Terms</Text><Text onPress={() => void Linking.openURL('https://aglit.ai/privacy/')} style={s.link}>Privacy</Text></View>
      <TouchableOpacity accessibilityRole="button" onPress={onSignOut}><Text style={s.link}>Use another account</Text></TouchableOpacity>
    </>}
  </ScrollView></SafeAreaView>;
}
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#ffffff' }, content: { flexGrow: 1, justifyContent: 'center', alignSelf: 'center', width: '100%', maxWidth: 480, padding: 28, gap: 18 },
  title: { fontSize: 32, fontWeight: '700', color: '#111827' }, description: { fontSize: 17, lineHeight: 25, color: '#374151' },
  price: { fontSize: 26, fontWeight: '600', color: '#111827', marginTop: 12 }, terms: { fontSize: 13, lineHeight: 20, color: '#4b5563' },
  primary: { backgroundColor: '#2563eb', padding: 16, borderRadius: 10, alignItems: 'center' }, primaryText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  disabled: { opacity: 0.45 }, link: { fontSize: 14, color: '#1d4ed8', paddingVertical: 6 }, links: { flexDirection: 'row', gap: 24 }, error: { color: '#b91c1c', fontSize: 14, lineHeight: 20 },
});
