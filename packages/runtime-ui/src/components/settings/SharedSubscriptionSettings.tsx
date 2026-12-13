import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Sparkles } from 'lucide-react';
import type { PublicApiSchema } from '@aglit-ai/types';
import type { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import { openExternalUrl } from '../../utils/externalLinks';
import type { MacStoreBillingRequest, MacStoreBillingResult } from '../../../../host-setup-shared/src/contracts/mac-store-billing';
import { WINDOWS_STORE_PRODUCTS, type WindowsStorePlan, type WindowsStoreBillingRequest, type WindowsStoreBillingResult } from '../../../../host-setup-shared/src/contracts/windows-store-billing';
import subscriptionCopy from '../../../../host-setup-shared/src/ui/subscription-copy.json';
import releasePolicy from '../../../../host-setup-shared/src/billing/release-policy.json';
import { supportsBillingPresentation } from '../../utils/billingPresentation';

type Status = PublicApiSchema.components['schemas']['SubscriptionAccessStatus'];
type StoreBridge = { request(input: WindowsStoreBillingRequest): Promise<WindowsStoreBillingResult> };
const storeNames = { apple: 'App Store', google: 'Google Play', microsoft: 'Microsoft Store', stripe: 'Stripe' };
const managementLinks = { apple: 'https://apps.apple.com/account/subscriptions', google: 'https://play.google.com/store/account/subscriptions', microsoft: 'https://account.microsoft.com/services' };

type Props = { userId?: string; client: ReturnType<typeof createDesktopPublicApiClient>; nativeStatus?: () => Promise<Status>; openExternal?: (url: string) => Promise<void>; checkoutIntent?: () => number | null; nativeCheckout?: () => Promise<{ url?: string }> };
const planAction = 'inline-flex min-h-10 w-full items-center justify-center rounded-full px-4 py-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2';
const planCard = 'min-w-0 space-y-4 rounded-xl border p-5 text-sm text-[var(--aglit-color-text)]';

export function SharedSubscriptionSettings(props: Props) {
  const [linkError, setLinkError] = useState('');
  const followEnterpriseLink = (event: import('react').MouseEvent<HTMLAnchorElement>) => {
    setLinkError('');
    const url = event.currentTarget.href;
    if (openExternalUrl(url)) {
      event.preventDefault();
    } else if (props.openExternal) {
      event.preventDefault();
      void props.openExternal(url).catch(() => setLinkError('Unable to open this link. Try again.'));
    }
  };
  if (!supportsBillingPresentation()) return null;
  return <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
    {releasePolicy.webCheckoutEnabled || releasePolicy.purchasesEnabled ? <PaidSubscriptionSettings {...props} /> : <FreeReleaseSettings openExternal={props.openExternal} />}
    <section className={planCard + ' border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)]'} aria-label="Enterprise">
      <div className="space-y-2">
        <h3 className="text-xl font-semibold tracking-tight">Enterprise</h3>
        <p className="leading-5 text-[var(--aglit-color-secondary)] sm:min-h-10">Self-host Aglit on your own infrastructure.</p>
      </div>
      <a className={planAction + ' border border-[var(--aglit-color-border)] hover:bg-[var(--aglit-color-raised)]'} href="mailto:sales@aglit.ai" onClick={followEnterpriseLink}>Contact sales</a>
      <ul className="space-y-2 leading-5">
        <li className="flex items-start gap-2">
          <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--aglit-color-link)]" aria-hidden="true" />
          <span>Everything in Pro</span>
        </li>
        <li className="flex items-start gap-2">
          <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--aglit-color-link)]" aria-hidden="true" />
          <a className="underline" href="https://www.npmjs.com/package/@aglit-ai/server?activeTab=readme" onClick={followEnterpriseLink} target="_blank" rel="noreferrer">Self-hosting package on npm</a>
        </li>
        <li className="flex items-start gap-2">
          <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--aglit-color-link)]" aria-hidden="true" />
          <a className="underline" href="https://github.com/Aglit-AI/aglit-plugin/tree/main/skills" onClick={followEnterpriseLink} target="_blank" rel="noreferrer">Public skills on GitHub</a>
        </li>
      </ul>
      <p className="text-xs leading-5 text-[var(--aglit-color-secondary)]">
        <a className="underline" href="mailto:sales@aglit.ai" onClick={followEnterpriseLink}>sales@aglit.ai</a>
      </p>
      {linkError ? <p role="alert">{linkError}</p> : null}
    </section>
  </div>;
}

function FreeReleaseSettings({ openExternal }: Pick<Props, 'openExternal'>) {
  const [error, setError] = useState('');
  const follow = (event: import('react').MouseEvent<HTMLAnchorElement>, link: keyof typeof managementLinks | 'privacy' | 'eula', url: string) => {
    const nativeLinks = (window as unknown as { electronAPI?: { subscriptionLinks?: { open(link: string): Promise<void> } } }).electronAPI?.subscriptionLinks;
    if (!nativeLinks && !openExternal) return;
    event.preventDefault();
    void (nativeLinks ? nativeLinks.open(link) : openExternal!(url)).catch(() => setError('Unable to open this page. Try again.'));
  };
  return <section className={planCard + ' border-[var(--aglit-color-accent-border)] bg-[var(--aglit-color-accent-surface)]'} aria-label={subscriptionCopy.title}>
    <h3 className="text-xl font-semibold tracking-tight">{subscriptionCopy.title}</h3>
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

function PaidSubscriptionSettings({ userId, client, nativeStatus, openExternal, checkoutIntent, nativeCheckout }: Props) {
  const native = (window as unknown as { electronAPI?: { platform?: string; windowsStoreBilling?: StoreBridge; macStoreBilling?: { request(input: MacStoreBillingRequest): Promise<MacStoreBillingResult> } } }).electronAPI;
  const mac = releasePolicy.purchasesEnabled ? native?.macStoreBilling : undefined;
  const bridge = mac ?? (releasePolicy.purchasesEnabled ? native?.windowsStoreBilling : undefined);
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
    return () => { ++scope.current; document.removeEventListener('visibilitychange', foreground); };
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
  const follow = (event: import('react').MouseEvent<HTMLAnchorElement>, link: keyof typeof managementLinks | 'terms' | 'privacy' | 'eula' | 'microsoftTerms', url: string) => {
    const nativeLinks = (window as unknown as { electronAPI?: { subscriptionLinks?: { open(link: string): Promise<void> } } }).electronAPI?.subscriptionLinks;
    if (!nativeLinks && !openExternal) return;
    event.preventDefault();
    const generation = scope.current;
    void (nativeLinks ? nativeLinks.open(link) : openExternal!(url)).catch(() => { if (generation === scope.current) setError('Unable to open this page. Try again.'); });
  };
  const button = 'inline-flex min-h-10 items-center justify-center rounded-full border border-[var(--aglit-color-border)] px-4 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-500 disabled:cursor-not-allowed disabled:opacity-50';
  const openStripe = async (portal = false) => {
    const generation = scope.current;
    setBusy(true); setError('');
    try {
      const result = nativeCheckout ? await nativeCheckout() : portal ? await client.invoke('/subscriptions/portal', {}) : await client.invoke('/subscriptions/checkout', {});
      if (!result.url) throw new Error('Checkout unavailable');
      const url = new URL(result.url);
      if (url.protocol !== 'https:' || !['checkout.stripe.com', 'billing.stripe.com'].includes(url.hostname)) throw new Error('Invalid checkout destination');
      if (generation !== scope.current) return;
      // Desktop shares a checkout endpoint for both actions. A stale subscription
      // must never turn a request to manage billing into a purchase.
      if (portal && url.hostname !== 'billing.stripe.com') {
        await refresh(false);
        throw new Error('Billing portal unavailable');
      }
      if (openExternal) await openExternal(result.url);
      else window.location.assign(result.url);
    } catch {
      if (generation === scope.current) setError(portal
        ? 'Unable to open the billing portal. Check your subscription status and try again.'
        : 'Checkout is currently unavailable. Please try again shortly.');
    } finally { if (generation === scope.current) setBusy(false); }
  };
  const storeActions = <div className="space-y-2">
    <p className="font-medium">US$5 per person per month</p>
    <p className="text-xs leading-5 text-[var(--aglit-color-secondary)]">
      Pro renews monthly until canceled. {status?.trialActive ? 'If you subscribe in the final 48 hours of your account trial, your first payment may be due immediately. ' : null}
      Check the first payment date in Stripe before subscribing.
    </p>
    {!releasePolicy.paidAccessEnabled ? <p className="text-xs leading-5 text-[var(--aglit-color-secondary)]">Anywhere Access is currently available without a subscription.</p> : null}
    <button className={planAction + ' bg-[var(--aglit-color-primary)] text-[var(--aglit-color-on-primary)] hover:opacity-90 disabled:opacity-50'} disabled={busy} onClick={() => void openStripe()}><Sparkles className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />{busy ? 'Connecting…' : 'Upgrade'}</button>
  </div>;
  const billingPeriod = catalog?.billingPeriod === 'year' ? 'year' : 'month';
  const managementStore = status?.store === 'stripe' ? undefined : status?.store ?? (mac ? 'apple' : native?.windowsStoreBilling ? 'microsoft' : undefined);
  return <section className={planCard + ' border-[var(--aglit-color-accent-border)] bg-[var(--aglit-color-accent-surface)]'} aria-label={subscriptionCopy.title}>
    <div className="space-y-2">
      <h3 className="text-xl font-semibold tracking-tight">{subscriptionCopy.title}</h3>
      <p className="leading-5 text-[var(--aglit-color-secondary)] sm:min-h-10">Control your computers remotely with Anywhere Access.</p>
    </div>
    {!userId ? <p>Sign in to check your subscription.</p> : checking ? <p role="status">Checking access…</p> : status?.hasSubscription ? <div role="status">
      <p className="font-medium">{status.hasSubscription ? 'Pro Anywhere Access is active' : status.trialActive ? 'Anywhere Access account trial active' : 'Anywhere Access is active'}</p>
      {status.hasSubscription && status.store ? <p className="mt-1 text-xs text-[var(--aglit-color-secondary)]">Managed through {storeNames[status.store]}. Anywhere Access is available on your devices with this Aglit account.</p> : null}
      {status.trialActive && status.trialExpiresAt ? <p className="mt-1 text-xs text-[var(--aglit-color-secondary)]">Account trial ends {new Date(status.trialExpiresAt).toLocaleDateString()}.</p> : null}
    </div> : bridge && releasePolicy.purchasesEnabled ? <div className="space-y-3">
      {!mac ? <fieldset className="flex flex-wrap gap-4" disabled={busy || checking || catalogBusy}>
        <legend className="mb-2 text-xs font-medium">Billing period</legend>
        <label className="flex items-center gap-2"><input type="radio" name="windows-subscription-plan" checked={plan === 'monthly'} onChange={() => { setCatalog(null); setPlan('monthly'); }} />Monthly</label>
        <label className="flex items-center gap-2"><input type="radio" name="windows-subscription-plan" checked={plan === 'yearly'} onChange={() => { setCatalog(null); setPlan('yearly'); }} />Yearly</label>
      </fieldset> : null}
      {catalog ? <><p className="text-lg font-medium">{catalog.price} per {billingPeriod}</p><p className="text-xs leading-5 text-[var(--aglit-color-secondary)]">{catalog.trialAvailable ? '1 month free, then ' + catalog.price + ' per ' + billingPeriod + '. ' : ''}Renews {billingPeriod === 'year' ? 'annually' : 'monthly'} unless cancelled. Cancel in your {mac ? 'App Store' : 'Microsoft account'} subscription settings before renewal to avoid the next charge.</p></> : <p className="text-xs text-[var(--aglit-color-secondary)]">Subscription pricing is currently unavailable in {mac ? 'App Store' : 'Microsoft Store'}. You can still restore an existing purchase.</p>}
      <button className={planAction + ' bg-[var(--aglit-color-primary)] text-[var(--aglit-color-on-primary)] hover:opacity-90 disabled:opacity-50'} disabled={busy || catalogBusy || !status || !catalog} onClick={() => void transact('purchase')}>{busy ? 'Connecting…' : 'Upgrade'}</button>
      {!catalog && !catalogBusy ? storeActions : null}
    </div> : mobilePlans ? <button className={planAction + ' bg-[var(--aglit-color-primary)] text-[var(--aglit-color-on-primary)] hover:opacity-90'} onClick={() => mobilePlans.postMessage(JSON.stringify({ type: 'aglit:open-subscription-plans' }))}>Upgrade</button> : storeActions}
    {error ? <p role="alert" className="text-xs leading-5">{error}</p> : null}
    {userId && (bridge || managementStore || status?.store === 'stripe') ? <div className="flex flex-wrap gap-2">
      {bridge ? <button className={button} disabled={busy || catalogBusy} onClick={() => void transact('restore')}>Restore purchases</button> : null}
      {status?.store === 'stripe' ? <button className={button} disabled={busy} onClick={() => void openStripe(true)}>Manage subscription</button> : null}
      {managementStore ? <a className={button} href={managementLinks[managementStore]} onClick={event => follow(event, managementStore, managementLinks[managementStore])} target="_blank" rel="noreferrer">Manage or cancel subscription</a> : null}
    </div> : null}
    <ul className="space-y-2 leading-5">{subscriptionCopy.benefits.map(benefit => <li key={benefit} className="flex items-start gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--aglit-color-link)]" aria-hidden="true" /><span>{benefit}</span></li>)}</ul>
    <p className="text-xs leading-5 text-[var(--aglit-color-secondary)]">{subscriptionCopy.accountTrial}</p>
    <details className="space-y-2 border-t border-[var(--aglit-color-accent-border)] pt-3"><summary className="cursor-pointer text-xs text-[var(--aglit-color-secondary)]">Billing details and terms</summary><p className="text-xs leading-5 text-[var(--aglit-color-secondary)]">{subscriptionCopy.planScope} {subscriptionCopy.aiCredits}</p><p className="flex flex-wrap gap-4 text-xs text-[var(--aglit-color-secondary)]"><a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/" onClick={event => follow(event, 'eula', 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')} target="_blank" rel="noreferrer" className="underline">Apple Terms</a><a href="https://www.microsoft.com/store/b/terms-of-sale" onClick={event => follow(event, 'microsoftTerms', 'https://www.microsoft.com/store/b/terms-of-sale')} target="_blank" rel="noreferrer" className="underline">Microsoft Terms</a><a href="https://aglit.ai/terms/" onClick={event => follow(event, 'terms', 'https://aglit.ai/terms/')} target="_blank" rel="noreferrer" className="underline">Aglit Terms</a><a href="https://aglit.ai/privacy/" onClick={event => follow(event, 'privacy', 'https://aglit.ai/privacy/')} target="_blank" rel="noreferrer" className="underline">Privacy</a></p></details>
  </section>;
}
