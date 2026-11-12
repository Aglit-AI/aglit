import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import type { Purchase } from 'expo-iap';
import type { PublicApiSchema } from '@aglit-ai/types';
import { PublicApiClientError } from '@aglit-ai/public-api-client';
import { MobileSubscriptionPage } from './MobileSubscriptionPage';
import { MobileAppModal } from './common/MobileAppModal';
import type { createMobilePublicApiClient } from '../lib/publicApiClient';
import releasePolicy from '../../host-setup-shared/src/billing/release-policy.json';

type Status = PublicApiSchema.components['schemas']['SubscriptionAccessStatus'];
type Props = { active?: boolean; client: ReturnType<typeof createMobilePublicApiClient>; accountEmail: string | null; onSignOut: () => void; startWithPlans?: boolean; onDismissPlans?: () => void; children: React.ReactNode };
const PRODUCT_ID = 'ai.aglit.anywhere.monthly';
const SubscriptionPlansContext = createContext<(() => void) | null>(null);
export const useMobileSubscriptionPlans = () => useContext(SubscriptionPlansContext);

function trialPeriod(unit: unknown, count: unknown): string | undefined {
  const value = Number(count);
  return typeof unit === 'string' && ['day', 'week', 'month', 'year'].includes(unit)
    && Number.isInteger(value) && value > 0 && value <= 365
    ? `${value} ${unit}${value === 1 ? '' : 's'}` : undefined;
}
function androidTrialPeriod(period: unknown): string | undefined {
  const match = typeof period === 'string' ? /^P([1-9][0-9]{0,2})([DWMY])$/.exec(period) : null;
  const units: Record<string, string> = { D: 'day', W: 'week', M: 'month', Y: 'year' };
  return match ? trialPeriod(units[match[2]], match[1]) : undefined;
}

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

/** Optional Pro purchase coordinator. Personal app use never depends on billing.
 * Anywhere Access remains authorized by the server, independently of this UI. */
export function MobileSubscriptionGate(props: Props) {
  return releasePolicy.purchasesEnabled
    ? <PaidMobileSubscriptionGate {...props} />
    : <SubscriptionPlansContext.Provider value={null}>{props.children}</SubscriptionPlansContext.Provider>;
}

function PaidMobileSubscriptionGate({ active = true, client, accountEmail, onSignOut, startWithPlans = false, onDismissPlans, children }: Props) {
  // Free native builds do not register ExpoIap. Do not load its native module
  // unless a reviewed release explicitly re-enables store purchases.
  const { useIAP, getAvailablePurchases, isEligibleForIntroOfferIOS } = require('expo-iap') as typeof import('expo-iap');
  const mounted = useRef(true);
  const [status, setStatus] = useState<Status | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dismissed, setDismissed] = useState(!startWithPlans);
  const dismissedRef = useRef(!startWithPlans);
  const purchaseIntent = useRef(0);
  const closePlans = () => { purchaseIntent.current++; dismissedRef.current = true; setDismissed(true); setError(''); onDismissPlans?.(); };
  const openPlans = () => { dismissedRef.current = false; setDismissed(false); setError(''); };
  const [introEligible, setIntroEligible] = useState(false);
  const [requiresSignIn, setRequiresSignIn] = useState(false);
  const inFlight = useRef<Promise<Status> | null>(null);
  const accountScope = useRef({ email: accountEmail });
  if (accountScope.current.email !== accountEmail) accountScope.current = { email: accountEmail };
  const inFlightScope = useRef(accountScope.current);
  const refresh = useCallback(() => {
    const scope = accountScope.current;
    if (inFlight.current && inFlightScope.current === scope) return inFlight.current;
    inFlightScope.current = scope;
    setChecking(true);
    const request = (async () => {
      try {
        const next = await withSubscriptionTimeout(15000, signal => client.invoke('/subscriptions/access', {}, { signal }));
        if (mounted.current && accountScope.current === scope) { setStatus(next); setError(''); setRequiresSignIn(false); }
        return next;
      } catch (failure) {
        if (mounted.current && accountScope.current === scope) {
          const signIn = failure instanceof PublicApiClientError && failure.status === 401;
          setStatus(null); setRequiresSignIn(signIn);
          setError(signIn ? 'Your session expired. Use Switch Accounts to sign in again.' : 'Unable to check your subscription. Check your connection and try again.');
        }
        throw new Error('Unable to check account subscription');
      } finally { if (mounted.current && accountScope.current === scope) setChecking(false); }
    })();
    inFlight.current = request;
    void request.then(() => { if (inFlight.current === request) inFlight.current = null; }, () => { if (inFlight.current === request) inFlight.current = null; });
    return request;
  }, [client, accountEmail]);
  useEffect(() => {
    purchaseIntent.current++;
    setStatus(null); setError(''); setRequiresSignIn(false);
    dismissedRef.current = !startWithPlans;
    setDismissed(!startWithPlans);
  }, [accountEmail]);
  useEffect(() => {
    mounted.current = true;
    if (!accountEmail) { setChecking(false); return () => { mounted.current = false; }; }
    void refresh().catch(() => {});
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') void refresh().catch(() => {}); });
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh().catch(() => {}); }, 60000);
    return () => { mounted.current = false; foreground.remove(); clearInterval(timer); };
  }, [refresh, accountEmail]);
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
    onPurchaseError: failure => { if (mounted.current) { setBusy(false); if (!dismissedRef.current) setError(failure.code === 'user-cancelled' ? '' : failure.message); } },
    onError: () => { if (mounted.current && !dismissedRef.current) setError('Unable to reach the store. Please try again.'); },
  });
  useEffect(() => {
    if (iap.connected && !status?.hasSubscription && !dismissed) void iap.fetchProducts({ skus: [PRODUCT_ID], type: 'subs' })
      .catch(() => { if (mounted.current && !dismissedRef.current) setError('Subscription pricing is unavailable. Please try again.'); });
  }, [iap.connected, iap.fetchProducts, status?.hasSubscription, dismissed]);
  const product = iap.subscriptions.find(item => item.id === PRODUCT_ID);
  const androidTrialOffer = product?.platform === 'android'
    ? product.subscriptionOffers.find(offer => {
      const phases = offer.pricingPhasesAndroid?.pricingPhaseList;
      const phase = phases?.[0];
      return phases?.length === 2 && offer.basePlanIdAndroid === 'monthly'
        && phase?.priceAmountMicros === '0' && Number(phase.billingCycleCount) === 1
        && Boolean(androidTrialPeriod(phase.billingPeriod));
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
      const supportedPeriod = trialPeriod(period, count);
      if (!cancelled) setIntroEligible(eligible && product.introductoryPricePaymentModeIOS === 'free-trial'
        && product.introductoryPriceAsAmountIOS != null
        && Number(product.introductoryPriceAsAmountIOS) === 0 && Boolean(supportedPeriod));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [product]);
  const freePeriod = Platform.OS === 'ios'
    ? introEligible && product?.platform === 'ios' ? trialPeriod(product.introductoryPriceSubscriptionPeriodIOS, product.introductoryPriceNumberOfPeriodsIOS) : undefined
    : hasAndroidTrial ? androidTrialPeriod(androidTrialOffer?.pricingPhasesAndroid?.pricingPhaseList[0]?.billingPeriod) : undefined;
  const androidRecurringPhase = androidPhases?.[androidPhases.length - 1];
  const regularPrice = product?.platform === 'ios'
    ? product.subscriptionPeriodUnitIOS === 'month' && Number(product.subscriptionPeriodNumberIOS) === 1
      ? product.displayPrice?.trim() || undefined : undefined
    : androidRecurringPhase?.billingPeriod === 'P1M' && androidRecurringPhase.recurrenceMode === 1
      ? androidRecurringPhase.formattedPrice?.trim() || undefined : undefined;
  const subscribe = async () => {
    if (busy) return;
    if (!iap.connected) { setError('Connecting to the store. Please try again.'); return; }
    if (!status || !product || !regularPrice) return;
    if (Platform.OS === 'android' && !androidOffer?.offerTokenAndroid) { setError('This subscription is unavailable in Google Play.'); return; }
    const intent = purchaseIntent.current;
    setBusy(true); setError('');
    try {
      const current = await refresh();
      if (!mounted.current) return;
      if (dismissedRef.current || intent !== purchaseIntent.current) { setBusy(false); return; }
      if (current.hasSubscription) { setBusy(false); return; }
      await iap.requestPurchase({ type: 'subs', request: {
        apple: { sku: PRODUCT_ID, appAccountToken: current.appleAccountToken, andDangerouslyFinishTransactionAutomatically: false },
        google: { skus: [PRODUCT_ID], obfuscatedAccountId: current.googleAccountId,
          subscriptionOffers: [{ sku: PRODUCT_ID, offerToken: androidOffer?.offerTokenAndroid ?? '' }] },
      } });
    } catch { if (mounted.current) { setBusy(false); if (!dismissedRef.current) setError('Unable to start purchase. Please try again.'); } }
  };
  const retry = async () => {
    if (accountEmail) await refresh().catch(() => {});
    if (mounted.current && iap.connected) await iap.fetchProducts({ skus: [PRODUCT_ID], type: 'subs' })
      .catch(() => { if (mounted.current && !dismissedRef.current) setError('Subscription pricing is unavailable. Please try again.'); });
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
  return <SubscriptionPlansContext.Provider value={openPlans}>
    {children}
    <MobileAppModal visible={active && !dismissed} animationType="slide" presentationStyle="fullScreen" onRequestClose={closePlans}>
      <MobileSubscriptionPage accountEmail={accountEmail} accessStatus={status}
        onClose={closePlans}
        checking={checking} busy={busy} requiresSignIn={!accountEmail || requiresSignIn} canRestore={iap.connected && Boolean(accountEmail)} error={error}
        productTitle={product?.title} price={regularPrice} freePeriod={freePeriod}
        onSubscribe={() => { if (!accountEmail || requiresSignIn) onSignOut(); else void (status && product && regularPrice ? subscribe() : retry()); }} onRestore={() => void restore()} onSwitchAccounts={onSignOut} />
    </MobileAppModal>
  </SubscriptionPlansContext.Provider>;
}
