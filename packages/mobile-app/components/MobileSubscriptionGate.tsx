import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Platform } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useIAP, getAvailablePurchases, isEligibleForIntroOfferIOS, type Purchase } from 'expo-iap';
import type { PublicApiSchema } from '@aglit-ai/types';
import { PublicApiClientError } from '@aglit-ai/public-api-client';
import { MobileSubscriptionPage } from './MobileSubscriptionPage';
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

/** Account-scoped gate: the server verifies the account trial and store ownership. */
export function MobileSubscriptionGate({ client, accountEmail, onSignOut, children }: Props) {
  const mounted = useRef(true);
  const [status, setStatus] = useState<Status | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (dismissed || status?.entitled) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { setDismissed(true); return true; });
    return () => back.remove();
  }, [dismissed, status?.entitled]);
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
          setError(signIn ? 'Your session expired. Use Switch Accounts to sign in again.' : 'Unable to check your subscription. Check your connection and try again.');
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
    if (!status?.expiresAt) return;
    const remaining = status.expiresAt - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => {
      setStatus(current => current && current.expiresAt && current.expiresAt <= Date.now() ? { ...current, entitled: false, hasSubscription: false, trialActive: false } : current);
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
  return <><StatusBar style="dark" /><MobileSubscriptionPage accountEmail={accountEmail}
    dismissed={dismissed} onClose={() => setDismissed(true)} onOpen={() => setDismissed(false)}
    checking={checking} busy={busy} requiresSignIn={requiresSignIn} canRestore={iap.connected} error={error}
    price={regularPrice} freePeriod={trial ? (Platform.OS === 'ios' ? '1 month' : '30 days') : undefined}
    onSubscribe={() => void (status && product ? subscribe() : retry())} onRestore={() => void restore()} onSwitchAccounts={onSignOut} /></>;
}
