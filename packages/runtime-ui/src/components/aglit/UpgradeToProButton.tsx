import { useEffect, useState } from 'react';
import type { PublicApiSchema } from '@aglit-ai/types';
import { typedApi } from '@/api/desktop-api';
import { isElectronDesktopContext } from '@/config/app-execution-context';
import { customerHostBridge } from '@/api/customer-host-transport';
import { useAuth } from '@/hooks/useAuth';
import { createDesktopPublicApiClient } from '@/lib/publicApiClient';
import { useSettingsStore } from '@/stores/settingsStore';
import releasePolicy from '../../../../host-setup-shared/src/billing/release-policy.json';
import { subscriptionTrialLabel } from '@/utils/subscriptionTrialLabel';

const client = createDesktopPublicApiClient();

/** Account subscription status, rather than the promotional UI tier, owns this CTA. */
export function UpgradeToProButton() {
  const { user, isAuthResolved } = useAuth();
  const openSettings = useSettingsStore(state => state.openSettings);
  const settingsOpen = useSettingsStore(state => state.isOpen);
  const nativeApp = isElectronDesktopContext() || Boolean(customerHostBridge());
  const [subscription, setSubscription] = useState<{ userId: string; active: boolean; trialExpiresAt: number | null } | null>(null);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (!nativeApp || !isAuthResolved || !user?.id) return;
    const controller = new AbortController();
    const userId = user.id;
    const refresh = () => {
      const request = typeof window.electronAPI?.invoke === 'function'
        ? typedApi.call<{ subscription: PublicApiSchema.components['schemas']['SubscriptionAccessStatus'] }>({
          method: 'GET', path: '/subscriptions/status',
        }).then(result => result.subscription)
        : client.invoke('/subscriptions/access', {}, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        });
      void request.then(status => {
        if (!controller.signal.aborted && typeof status.hasSubscription === 'boolean') {
          setNow(Date.now());
          setSubscription({ userId, active: status.hasSubscription, trialExpiresAt: status.trialExpiresAt });
        }
      }).catch(() => { /* Unknown status must not advertise an upgrade to a subscriber. */ });
    };
    refresh();
    const foreground = () => {
      setNow(Date.now());
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', foreground);
    document.addEventListener('visibilitychange', foreground);
    const timer = window.setInterval(foreground, 60000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', foreground);
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [nativeApp, isAuthResolved, user?.id, settingsOpen]);

  if (!nativeApp || !isAuthResolved || (user && (subscription?.userId !== user.id || subscription.active))) return null;
  const trialLabel = user && subscription?.userId === user.id
    ? subscriptionTrialLabel(subscription.trialExpiresAt, now) : null;
  return <button
    type="button"
    className="inline-flex h-9 shrink-0 items-center justify-center rounded-full bg-purple-600 px-3 text-[13px] font-semibold text-white hover:bg-purple-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-600 focus-visible:ring-offset-2"
    style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    title={releasePolicy.paidAccessEnabled ? 'Pro enables Anywhere Access after your free trial.' : 'Anywhere Access stays free in this release, including after your trial ends. Purchases are disabled.'}
    onClick={() => openSettings('billing', 'billing-overview')}
  >{releasePolicy.paidAccessEnabled ? 'Upgrade to Pro' : trialLabel ?? 'Free Anywhere Access'}</button>;
}
