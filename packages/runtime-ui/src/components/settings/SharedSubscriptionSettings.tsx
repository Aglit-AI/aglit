import { useCallback, useEffect, useRef, useState } from 'react';
import type { PublicApiSchema } from '@aglit-ai/types';
import type { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import type { MacStoreBillingRequest, MacStoreBillingResult } from '../../../../host-setup-shared/src/contracts/mac-store-billing';
import { WINDOWS_STORE_PRODUCTS, type WindowsStorePlan, type WindowsStoreBillingRequest, type WindowsStoreBillingResult } from '../../../../host-setup-shared/src/contracts/windows-store-billing';
import subscriptionCopy from '../../../../host-setup-shared/src/ui/subscription-copy.json';
import productIntro from '../../../../host-setup-shared/src/ui/product-intro-copy.json';
import releasePolicy from '../../../../host-setup-shared/src/billing/release-policy.json';
import { subscriptionTrialLabel } from '../../utils/subscriptionTrialLabel';

type Status = PublicApiSchema.components['schemas']['SubscriptionAccessStatus'];
type StoreBridge = { request(input: WindowsStoreBillingRequest): Promise<WindowsStoreBillingResult> };
const storeNames = { apple: 'App Store', google: 'Google Play', microsoft: 'Microsoft Store' };
const managementLinks = { apple: 'https://apps.apple.com/account/subscriptions', google: 'https://play.google.com/store/account/subscriptions', microsoft: 'https://account.microsoft.com/services' };

type Props = { userId?: string; client: ReturnType<typeof createDesktopPublicApiClient>; nativeStatus?: () => Promise<Status>; openExternal?: (url: string) => Promise<void>; checkoutIntent?: () => number | null };
export function SharedSubscriptionSettings(props: Props) {
  return releasePolicy.paidAccessEnabled ? <PaidSubscriptionSettings {...props} /> : <FreeReleaseSettings {...props} />;
}

function FreeReleaseSettings({ userId, client, nativeStatus, openExternal }: Props) {
  const [error, setError] = useState('');
  const [trial, setTrial] = useState<{ userId: string; status: Status } | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    const refresh = () => {
      setNow(Date.now());
      const request = nativeStatus ? nativeStatus() : client.invoke('/subscriptions/access', {}, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      void request.then(status => {
        if (!controller.signal.aborted) setTrial({ userId, status });
      }).catch(() => { /* Keep free access available when trial status cannot be loaded. */ });
    };
    refresh();
    const foreground = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', foreground);
    const timer = window.setInterval(foreground, 60000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', foreground);
    };
  }, [userId, client, nativeStatus]);
  const status = trial?.userId === userId ? trial?.status : null;
  const trialLabel = status && !status.hasSubscription ? subscriptionTrialLabel(status.trialExpiresAt, now) : null;
  const follow = (event: import('react').MouseEvent<HTMLAnchorElement>, link: keyof typeof managementLinks | 'privacy' | 'eula', url: string) => {
    const nativeLinks = (window as unknown as { electronAPI?: { subscriptionLinks?: { open(link: string): Promise<void> } } }).electronAPI?.subscriptionLinks;
    if (!nativeLinks && !openExternal) return;
    event.preventDefault();
    void (nativeLinks ? nativeLinks.open(link) : openExternal!(url)).catch(() => setError('Unable to open this page. Try again.'));
  };
  return <section className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5 text-sm text-neutral-950 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-50" aria-label="Free personal access">
    <h3 className="font-medium">Free personal access</h3>
    <p>{productIntro.freeReleaseNotice}</p>
    <p>New accounts include a 30-day free trial of Anywhere Access. You won’t be charged, and access continues after the trial in this release.</p>
    {trialLabel ? <div className="space-y-1">
      <p className="font-medium">Anywhere Access: {trialLabel}</p>
      {status?.trialExpiresAt ? <p className="text-xs text-neutral-600 dark:text-neutral-400">Trial {status.trialExpiresAt > now ? 'ends' : 'ended'} {new Date(status.trialExpiresAt).toLocaleDateString()}. Anywhere Access stays free in this release, including after your trial ends.</p> : null}
    </div> : null}
    <p>{subscriptionCopy.aiCredits}</p>
    <p>{productIntro.enterpriseLabel} <a className="underline" href={`mailto:${productIntro.enterpriseEmail}`}>{productIntro.enterpriseEmail}</a>.</p>
    <p className="flex flex-wrap gap-4 text-xs">
      <a className="underline" href="https://aglit.ai/privacy/" onClick={event => follow(event, 'privacy', 'https://aglit.ai/privacy/')} target="_blank" rel="noreferrer">Privacy</a>
      <a className="underline" href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/" onClick={event => follow(event, 'eula', 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')} target="_blank" rel="noreferrer">Terms of Use (Apple Standard EULA)</a>
    </p>
    <details><summary>Manage an existing subscription</summary><p className="mt-2">Free use does not automatically cancel an existing subscription. Manage or cancel it in the store where you subscribed.</p><p className="mt-2 flex flex-wrap gap-4 text-xs">{Object.entries(managementLinks).map(([store, url]) => <a className="underline" href={url} key={store} onClick={event => follow(event, store as keyof typeof managementLinks, url)} target="_blank" rel="noreferrer">{storeNames[store as keyof typeof storeNames]}</a>)}</p></details>
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}

function PaidSubscriptionSettings({ userId, client, nativeStatus, openExternal, checkoutIntent }: Props) {
  const native = (window as unknown as { electronAPI?: { windowsStoreBilling?: StoreBridge; macStoreBilling?: { request(input: MacStoreBillingRequest): Promise<MacStoreBillingResult> } } }).electronAPI;
  const mac = native?.macStoreBilling, bridge = mac ?? native?.windowsStoreBilling;
  const mobilePlans = (window as unknown as { ReactNativeWebView?: { postMessage(message: string): void } }).ReactNativeWebView;
  const [status, setStatus] = useState<Status | null>(null);
  const [plan, setPlan] = useState<WindowsStorePlan>('monthly');
  const [catalog, setCatalog] = useState<{ price: string; trialAvailable: boolean; billingPeriod: 'month' | 'year'; plan: WindowsStorePlan } | null>(null);
  const [checking, setChecking] = useState(false);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const scope = useRef(0);
  const refresh = useCallback(async (recoverCurrent = true) => {
    const generation = scope.current;
    let next = nativeStatus ? await nativeStatus()
      : await client.invoke('/subscriptions/access', {}, { signal: AbortSignal.timeout(15000) });
    if (!next || typeof next.entitled !== 'boolean' || typeof next.hasSubscription !== 'boolean') throw new Error('Subscription status is unavailable');
    if (generation !== scope.current) throw new Error('Account changed. Open billing again.');
    // A failed silent StoreKit lookup must not discard the verified account
    // status or prevent an explicit purchase/restore from opening StoreKit.
    setStatus(next);
    if (mac && recoverCurrent && !next.entitled) {
      // Pending approvals and reinstalls recover without another checkout or a
      // silent AppStore.sync prompt. Every native result still needs the server.
      const current = await mac.request({ action: 'current', appleAccountToken: next.appleAccountToken });
      for (const transaction of current.transactions ?? []) {
        if (generation !== scope.current) throw new Error('Account changed. Open billing again.');
        next = await client.invoke('/subscriptions/mac/verify', { purchaseId: transaction.purchaseId }, { signal: AbortSignal.timeout(30000) });
        if (generation !== scope.current) throw new Error('Account changed. Open billing again.');
        await mac.request({ action: 'finish', transactionId: transaction.transactionId });
      }
    }
    if (generation !== scope.current) throw new Error('Account changed. Open billing again.');
    setStatus(next); return next;
  }, [client, nativeStatus, mac]);
  const refreshCatalog = useCallback(async () => {
    if (!bridge) return;
    const generation = scope.current; setCatalogBusy(true);
    try {
      const result = mac ? await mac.request({ action: 'catalog' }) : await native!.windowsStoreBilling!.request({ action: 'catalog', plan });
      const windowsResult = result as WindowsStoreBillingResult;
      const expected = WINDOWS_STORE_PRODUCTS[plan];
      if (!mac && (windowsResult.plan !== plan || windowsResult.storeId !== expected.storeId || windowsResult.billingPeriod !== expected.billingPeriod)) throw new Error('Selected subscription unavailable in Microsoft Store');
      if (generation === scope.current && typeof result.price === 'string') setCatalog({ price: result.price, trialAvailable: result.trialAvailable === true, billingPeriod: mac ? 'month' : expected.billingPeriod, plan: mac ? 'monthly' : plan });
    } catch { if (generation === scope.current) setCatalog(null); }
    finally { if (generation === scope.current) setCatalogBusy(false); }
  }, [bridge, mac, plan]);
  useEffect(() => {
    const generation = ++scope.current;
    setStatus(null); setCatalog(null); setError(''); setBusy(false);
    if (!userId) { setChecking(false); setCatalogBusy(false); return; }
    setChecking(true);
    const access = refresh().catch(() => { if (generation === scope.current) setError('Unable to check access. Try again.'); })
      .finally(() => { if (generation === scope.current) setChecking(false); });
    // The Mac bridge permits one StoreKit operation at a time.
    if (mac) void access.then(() => { if (generation === scope.current) void refreshCatalog(); });
    else void refreshCatalog();
    const foreground = () => { if (document.visibilityState === 'visible') void refresh().catch(() => {}); };
    document.addEventListener('visibilitychange', foreground);
    const timer = setInterval(foreground, 60000);
    return () => { ++scope.current; clearInterval(timer); document.removeEventListener('visibilitychange', foreground); };
  }, [userId, refreshCatalog, refresh, mac]);
  useEffect(() => {
    if (!status?.expiresAt) return;
    if (status.expiresAt <= Date.now()) return;
    const timer = setTimeout(() => {
      setStatus(value => value && value.expiresAt && value.expiresAt <= Date.now() ? { ...value, entitled: false, hasSubscription: false, trialActive: false } : value);
      void refresh().catch(() => {});
    }, Math.min(Math.max(0, status.expiresAt - Date.now()), 2147483647));
    return () => clearTimeout(timer);
  }, [status, refresh]);
  const transact = async (action: 'purchase' | 'restore') => {
    if (!bridge || busy || !userId) return;
    const intent = checkoutIntent ? checkoutIntent() : 0;
    if (intent === null) return;
    const stillRequested = () => !checkoutIntent || checkoutIntent() === intent;
    const generation = scope.current;
    const live = () => { if (generation !== scope.current) throw new Error('Account changed. Open billing again.'); };
    setBusy(true); setError('');
    try {
      const current = await refresh(false); live();
      if (!stillRequested()) return;
      if (action === 'purchase' && current.entitled) return;
      if (mac) {
        // Navigation cancels only preflight. Once StoreKit starts, verification
        // and finish must survive Back while account changes still fail closed.
        if (!stillRequested()) return;
        const result = await mac.request({ action, appleAccountToken: current.appleAccountToken }); live();
        if (result.cancelled) return;
        if (result.pending) { setError('Your purchase is awaiting App Store approval. Check access again after it is approved.'); return; }
        for (const transaction of result.transactions ?? []) {
          const next = await client.invoke('/subscriptions/mac/verify', { purchaseId: transaction.purchaseId }, { signal: AbortSignal.timeout(30000) }); live();
          // The UI acknowledges the native transaction after server verification;
          // finishing a StoreKit transaction never grants account access.
          await mac.request({ action: 'finish', transactionId: transaction.transactionId }); live();
          setStatus(next);
        }
        const next = await refresh(); live();
        if (!next.entitled) setError('No active subscription was found for this account.');
      } else {
        if (action === 'purchase' && (!catalog || catalog.plan !== plan)) throw new Error('Selected subscription pricing is unavailable. Try again.');
        const session = await client.invoke('/subscriptions/windows/session', { plan }, { signal: AbortSignal.timeout(15000) }); live();
        const expected = WINDOWS_STORE_PRODUCTS[plan];
        if (action === 'purchase' && (session.plan !== plan || session.storeId !== expected.storeId || session.billingPeriod !== expected.billingPeriod)) throw new Error('Selected subscription service is unavailable. Try again later.');
        const credentials = { serviceTicket: session.serviceTicket, publisherUserId: session.publisherUserId };
        if (!stillRequested()) return;
        const result = action === 'purchase' ? await native!.windowsStoreBilling!.request({ action: 'purchase', plan, ...credentials })
          : await native!.windowsStoreBilling!.request({ action: 'restore', ...credentials }); live();
        if (result.cancelled) return;
        if (!result.storeKey) throw new Error('Purchase details are unavailable. Try Restore purchases.');
        const next = await client.invoke('/subscriptions/windows/verify', { storeKey: result.storeKey }, { signal: AbortSignal.timeout(60000) }); live();
        setStatus(next);
        if (!next.entitled) setError('No active subscription was found for this account.');
      }
    } catch (failure) {
      if (generation === scope.current) setError(failure instanceof Error ? failure.message : 'Unable to verify the subscription. Try Restore purchases.');
    } finally { if (generation === scope.current) setBusy(false); }
  };
  const follow = (event: import('react').MouseEvent<HTMLAnchorElement>, link: keyof typeof managementLinks | 'terms' | 'privacy' | 'eula', url: string) => {
    const nativeLinks = (window as unknown as { electronAPI?: { subscriptionLinks?: { open(link: string): Promise<void> } } }).electronAPI?.subscriptionLinks;
    if (!nativeLinks && !openExternal) return;
    event.preventDefault();
    const generation = scope.current;
    void (nativeLinks ? nativeLinks.open(link) : openExternal!(url)).catch(() => { if (generation === scope.current) setError('Unable to open this page. Try again.'); });
  };
  const button = 'rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium dark:border-neutral-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-500 disabled:cursor-not-allowed disabled:opacity-50';
  const billingPeriod = catalog?.billingPeriod === 'year' ? 'year' : 'month';
  const managementStore = status?.store ?? (mac ? 'apple' : native?.windowsStoreBilling ? 'microsoft' : undefined);
  return <section className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5 text-sm text-neutral-950 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-50" aria-label="Aglit subscription">
    <div><h3 className="font-medium">{subscriptionCopy.title}</h3><p className="mt-2 max-w-prose text-xs leading-5 text-neutral-600 dark:text-neutral-400">{subscriptionCopy.description}</p><p className="mt-3 max-w-prose text-xs leading-5">{subscriptionCopy.aiCredits}</p><p className="mt-3 max-w-prose text-xs leading-5">{subscriptionCopy.requiredAccess}</p></div>
    <p className="text-xs leading-5">{subscriptionCopy.accountTrial} The account trial and any eligible store trial are separate.</p>
    <p className="text-xs leading-5">{productIntro.personalPlanNotice} {productIntro.enterpriseLabel} <a href={`mailto:${productIntro.enterpriseEmail}`} className="underline">{productIntro.enterpriseEmail}</a>.</p>
    {!userId ? <p>Sign in to check your subscription.</p> : checking ? <p role="status">Checking access…</p> : status?.entitled ? <div role="status">
      <p className="font-medium">{status.hasSubscription ? 'Pro Anywhere Access is active' : status.trialActive ? 'Anywhere Access account trial active' : 'Anywhere Access is active'}</p>
      {status.hasSubscription && status.store ? <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">Managed through {storeNames[status.store]}. Anywhere Access is available on your devices with this Aglit account.</p> : null}
      {status.trialActive && status.trialExpiresAt ? <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">Account trial ends {new Date(status.trialExpiresAt).toLocaleDateString()}.</p> : null}
    </div> : bridge ? <div className="space-y-3">
      {!mac ? <fieldset className="flex flex-wrap gap-4" disabled={busy || checking || catalogBusy}>
        <legend className="mb-2 text-xs font-medium">Billing period</legend>
        <label className="flex items-center gap-2"><input type="radio" name="windows-subscription-plan" checked={plan === 'monthly'} onChange={() => { setCatalog(null); setPlan('monthly'); }} />Monthly</label>
        <label className="flex items-center gap-2"><input type="radio" name="windows-subscription-plan" checked={plan === 'yearly'} onChange={() => { setCatalog(null); setPlan('yearly'); }} />Yearly</label>
      </fieldset> : null}
      {catalog ? <><p className="text-lg font-medium">{catalog.price} per {billingPeriod}</p><p className="text-xs leading-5 text-neutral-600 dark:text-neutral-400">{catalog.trialAvailable ? '1 month free, then ' + catalog.price + ' per ' + billingPeriod + '. ' : ''}Renews {billingPeriod === 'year' ? 'annually' : 'monthly'} unless cancelled. Cancel in your {mac ? 'App Store' : 'Microsoft account'} subscription settings before renewal to avoid the next charge.</p></> : <p className="text-xs text-neutral-600 dark:text-neutral-400">Subscription pricing is currently unavailable in {mac ? 'App Store' : 'Microsoft Store'}. You can still restore an existing purchase.</p>}
      <button className={button + ' bg-neutral-950 text-white dark:bg-white dark:text-neutral-950'} disabled={busy || catalogBusy || !status || !catalog} onClick={() => void transact('purchase')}>{busy ? 'Connecting…' : catalog?.trialAvailable ? 'Start free trial' : mac || plan === 'monthly' ? 'Subscribe monthly' : 'Subscribe annually'}</button>
    </div> : mobilePlans ? <button className={button} onClick={() => mobilePlans.postMessage(JSON.stringify({ type: 'aglit:open-subscription-plans' }))}>View Pro plans</button> : <p className="text-xs leading-5 text-neutral-600 dark:text-neutral-400">Subscribe in the Aglit iOS or Android app to enable Anywhere Access with this account.</p>}
    {error ? <p role="alert" className="text-xs leading-5">{error}</p> : null}
    {userId ? <div className="flex flex-wrap gap-2">
      {bridge ? <button className={button} disabled={busy || catalogBusy} onClick={() => void transact('restore')}>Restore purchases</button> : null}
      <button className={button} disabled={busy || checking || catalogBusy} onClick={() => { const generation = scope.current; setError(''); const access = refresh().catch(() => { if (generation === scope.current) setError('Unable to check access. Try again.'); }); if (mac) void access.then(() => { if (generation === scope.current) void refreshCatalog(); }); else void refreshCatalog(); }}>Check access again</button>
      {managementStore ? <a className={button} href={managementLinks[managementStore]} onClick={event => follow(event, managementStore, managementLinks[managementStore])} target="_blank" rel="noreferrer">Manage or cancel subscription</a> : null}
    </div> : null}
    <p className="flex flex-wrap gap-4 text-xs text-neutral-600 dark:text-neutral-400">{mac ? <a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/" onClick={event => follow(event, 'eula', 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')} target="_blank" rel="noreferrer" className="underline">Apple EULA</a> : null}<a href="https://aglit.ai/terms/" onClick={event => follow(event, 'terms', 'https://aglit.ai/terms/')} target="_blank" rel="noreferrer" className="underline">Aglit Terms</a><a href="https://aglit.ai/privacy/" onClick={event => follow(event, 'privacy', 'https://aglit.ai/privacy/')} target="_blank" rel="noreferrer" className="underline">Privacy</a></p>
  </section>;
}
