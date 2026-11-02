import { useCallback, useEffect, useRef, useState } from 'react';
import type { PublicApiSchema } from '@aglit-ai/types';
import type { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import type { MacStoreBillingRequest, MacStoreBillingResult } from '../../../../host-setup-shared/src/contracts/mac-store-billing';
import { WINDOWS_STORE_PRODUCTS, type WindowsStorePlan, type WindowsStoreBillingRequest, type WindowsStoreBillingResult } from '../../../../host-setup-shared/src/contracts/windows-store-billing';
import subscriptionCopy from '../../../../host-setup-shared/src/ui/subscription-copy.json';
import storeDestinations from '../../../../host-setup-shared/src/contracts/customer-host-stores.json';
import releasePolicy from '../../../../host-setup-shared/src/billing/release-policy.json';

type Status = PublicApiSchema.components['schemas']['SubscriptionAccessStatus'];
type StoreBridge = { request(input: WindowsStoreBillingRequest): Promise<WindowsStoreBillingResult> };
const storeNames = { apple: 'App Store', google: 'Google Play', microsoft: 'Microsoft Store' };
const managementLinks = { apple: 'https://apps.apple.com/account/subscriptions', google: 'https://play.google.com/store/account/subscriptions', microsoft: 'https://account.microsoft.com/services' };

type Props = { userId?: string; client: ReturnType<typeof createDesktopPublicApiClient>; nativeStatus?: () => Promise<Status>; openExternal?: (url: string) => Promise<void>; checkoutIntent?: () => number | null };
export function SharedSubscriptionSettings(props: Props) {
  return releasePolicy.purchasesEnabled ? <PaidSubscriptionSettings {...props} /> : <FreeReleaseSettings openExternal={props.openExternal} />;
}

function FreeReleaseSettings({ openExternal }: Pick<Props, 'openExternal'>) {
  const [error, setError] = useState('');
  const follow = (event: import('react').MouseEvent<HTMLAnchorElement>, link: keyof typeof managementLinks | 'privacy' | 'eula', url: string) => {
    const nativeLinks = (window as unknown as { electronAPI?: { subscriptionLinks?: { open(link: string): Promise<void> } } }).electronAPI?.subscriptionLinks;
    if (!nativeLinks && !openExternal) return;
    event.preventDefault();
    void (nativeLinks ? nativeLinks.open(link) : openExternal!(url)).catch(() => setError('Unable to open this page. Try again.'));
  };
  return <section className="space-y-4 bg-white py-1 text-sm text-black" aria-label="Aglit Pro">
    <h3 className="font-medium">{subscriptionCopy.title}</h3>
    <p>{subscriptionCopy.description}</p>
    <p>{subscriptionCopy.accountTrial}</p>
    <p className="flex flex-wrap gap-4 text-xs">
      <a className="underline" href="https://aglit.ai/privacy/" onClick={event => follow(event, 'privacy', 'https://aglit.ai/privacy/')} target="_blank" rel="noreferrer">Privacy</a>
      <a className="underline" href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/" onClick={event => follow(event, 'eula', 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')} target="_blank" rel="noreferrer">Terms of Use (Apple Standard EULA)</a>
    </p>
    <details><summary>Manage an existing subscription</summary><p className="mt-2">Manage or cancel your subscription in the store where you subscribed.</p><p className="mt-2 flex flex-wrap gap-4 text-xs">{Object.entries(managementLinks).map(([store, url]) => <a className="underline" href={url} key={store} onClick={event => follow(event, store as keyof typeof managementLinks, url)} target="_blank" rel="noreferrer">{storeNames[store as keyof typeof storeNames]}</a>)}</p></details>
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}

function PaidSubscriptionSettings({ userId, client, nativeStatus, openExternal, checkoutIntent }: Props) {
  const native = (window as unknown as { electronAPI?: { platform?: string; windowsStoreBilling?: StoreBridge; macStoreBilling?: { request(input: MacStoreBillingRequest): Promise<MacStoreBillingResult> } } }).electronAPI;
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
    if (mac && recoverCurrent && !next.hasSubscription) {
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
      if (action === 'purchase' && current.hasSubscription) return;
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
        if (!next.hasSubscription) setError('No active subscription was found for this account.');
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
        if (!next.hasSubscription) setError('No active subscription was found for this account.');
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
  const button = 'rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-500 disabled:cursor-not-allowed disabled:opacity-50';
  const platform = native?.platform === 'darwin' || /Macintosh/i.test(navigator.userAgent) ? 'mac'
    : native?.platform === 'win32' || /Windows/i.test(navigator.userAgent) ? 'windows' : null;
  const storeOptions = platform ? [platform] : ['mac', 'windows'] as const;
  const storeActions = <div className="space-y-2">
    <div className="flex flex-wrap gap-2">{storeOptions.map(store => !storeDestinations[store as 'mac' | 'windows'].available
      ? <button key={store} type="button" className={button} disabled>{store === 'mac' ? 'App Store' : 'Microsoft Store'} purchase unavailable</button>
      : <a key={store}
      className={button + ' inline-flex bg-black text-white'}
      href={storeDestinations[store as 'mac' | 'windows'].storeUrl} target="_blank" rel="noreferrer"
      onClick={event => {
        if (!openExternal) return;
        event.preventDefault();
        void openExternal(storeDestinations[store as 'mac' | 'windows'].storeUrl)
          .catch(() => setError('Unable to open the store. Try again.'));
      }}
    >Open {store === 'mac' ? 'App Store' : 'Microsoft Store'}</a>)}</div>
    <p className="text-xs leading-5 text-neutral-600">When available, subscribe in the store app with the same Aglit account to use Pro on your other devices.</p>
  </div>;
  const billingPeriod = catalog?.billingPeriod === 'year' ? 'year' : 'month';
  const managementStore = status?.store ?? (mac ? 'apple' : native?.windowsStoreBilling ? 'microsoft' : undefined);
  return <section className="space-y-4 bg-white py-1 text-sm text-black" aria-label="Aglit subscription">
    <div><h3 className="font-medium">{subscriptionCopy.title}</h3><p className="mt-2 max-w-prose text-sm leading-6">{subscriptionCopy.description}</p></div>
    <ul className="list-disc space-y-2 pl-5 text-sm">{subscriptionCopy.benefits.map(benefit => <li key={benefit}>{benefit}</li>)}</ul>
    <p className="text-xs leading-5">{subscriptionCopy.accountTrial}</p>
    <p className="text-xs leading-5 text-neutral-600">{subscriptionCopy.aiCredits}</p>
    {!userId ? <p>Sign in to check your subscription.</p> : checking ? <p role="status">Checking access…</p> : status?.hasSubscription ? <div role="status">
      <p className="font-medium">{status.hasSubscription ? 'Pro Anywhere Access is active' : status.trialActive ? 'Anywhere Access account trial active' : 'Anywhere Access is active'}</p>
      {status.hasSubscription && status.store ? <p className="mt-1 text-xs text-neutral-600">Managed through {storeNames[status.store]}. Anywhere Access is available on your devices with this Aglit account.</p> : null}
      {status.trialActive && status.trialExpiresAt ? <p className="mt-1 text-xs text-neutral-600">Account trial ends {new Date(status.trialExpiresAt).toLocaleDateString()}.</p> : null}
    </div> : bridge ? <div className="space-y-3">
      {!mac ? <fieldset className="flex flex-wrap gap-4" disabled={busy || checking || catalogBusy}>
        <legend className="mb-2 text-xs font-medium">Billing period</legend>
        <label className="flex items-center gap-2"><input type="radio" name="windows-subscription-plan" checked={plan === 'monthly'} onChange={() => { setCatalog(null); setPlan('monthly'); }} />Monthly</label>
        <label className="flex items-center gap-2"><input type="radio" name="windows-subscription-plan" checked={plan === 'yearly'} onChange={() => { setCatalog(null); setPlan('yearly'); }} />Yearly</label>
      </fieldset> : null}
      {catalog ? <><p className="text-lg font-medium">{catalog.price} per {billingPeriod}</p><p className="text-xs leading-5 text-neutral-600">{catalog.trialAvailable ? '1 month free, then ' + catalog.price + ' per ' + billingPeriod + '. ' : ''}Renews {billingPeriod === 'year' ? 'annually' : 'monthly'} unless cancelled. Cancel in your {mac ? 'App Store' : 'Microsoft account'} subscription settings before renewal to avoid the next charge.</p></> : <p className="text-xs text-neutral-600">Subscription pricing is currently unavailable in {mac ? 'App Store' : 'Microsoft Store'}. You can still restore an existing purchase.</p>}
      <button className={button + ' bg-neutral-950 text-white'} disabled={busy || catalogBusy || !status || !catalog} onClick={() => void transact('purchase')}>{busy ? 'Connecting…' : catalog?.trialAvailable ? 'Start free trial' : mac || plan === 'monthly' ? 'Subscribe monthly' : 'Subscribe annually'}</button>
      {!catalog && !catalogBusy ? storeActions : null}
    </div> : mobilePlans ? <button className={button} onClick={() => mobilePlans.postMessage(JSON.stringify({ type: 'aglit:open-subscription-plans' }))}>Continue to store checkout</button> : storeActions}
    {error ? <p role="alert" className="text-xs leading-5">{error}</p> : null}
    {userId ? <div className="flex flex-wrap gap-2">
      {bridge ? <button className={button} disabled={busy || catalogBusy} onClick={() => void transact('restore')}>Restore purchases</button> : null}
      <button className={button} disabled={busy || checking || catalogBusy} onClick={() => { const generation = scope.current; setError(''); const access = refresh().catch(() => { if (generation === scope.current) setError('Unable to check access. Try again.'); }); if (mac) void access.then(() => { if (generation === scope.current) void refreshCatalog(); }); else void refreshCatalog(); }}>Check access again</button>
      {managementStore ? <a className={button} href={managementLinks[managementStore]} onClick={event => follow(event, managementStore, managementLinks[managementStore])} target="_blank" rel="noreferrer">Manage or cancel subscription</a> : null}
    </div> : null}
    <p className="flex flex-wrap gap-4 text-xs text-neutral-600">{mac ? <a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/" onClick={event => follow(event, 'eula', 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')} target="_blank" rel="noreferrer" className="underline">Apple EULA</a> : null}<a href="https://aglit.ai/terms/" onClick={event => follow(event, 'terms', 'https://aglit.ai/terms/')} target="_blank" rel="noreferrer" className="underline">Aglit Terms</a><a href="https://aglit.ai/privacy/" onClick={event => follow(event, 'privacy', 'https://aglit.ai/privacy/')} target="_blank" rel="noreferrer" className="underline">Privacy</a></p>
  </section>;
}
