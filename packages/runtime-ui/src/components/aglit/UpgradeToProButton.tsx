import { useEffect, useState } from 'react';
import type { PublicApiSchema } from '@aglit-ai/types';
import { typedApi } from '@/api/desktop-api';
import { customerHostBridge } from '@/api/customer-host-transport';
import { isElectronDesktopContext } from '@/config/app-execution-context';
import { useAuth } from '@/hooks/useAuth';
import { createDesktopPublicApiClient } from '@/lib/publicApiClient';
import { useSettingsStore } from '@/stores/settingsStore';
import { UpgradePlanButton } from '../settings/ProPlanOverview';

const client = createDesktopPublicApiClient();
type Status = PublicApiSchema.components['schemas']['SubscriptionAccessStatus'];

export function UpgradeToProButton() {
  const { user, isAuthResolved } = useAuth();
  const openSettings = useSettingsStore(state => state.openSettings);
  const settingsOpen = useSettingsStore(state => state.isOpen);
  const nativeApp = isElectronDesktopContext() || Boolean(customerHostBridge());
  const [subscription, setSubscription] = useState<{ userId: string; active: boolean } | null>(null);

  useEffect(() => {
    if (!nativeApp || !isAuthResolved || !user?.id) return;
    const controller = new AbortController();
    const userId = user.id;
    const refresh = () => {
      const request = typeof window.electronAPI?.invoke === 'function'
        ? typedApi.call<{ subscription: Status }>({ method: 'GET', path: '/subscriptions/status' }).then(result => result.subscription)
        : client.invoke('/subscriptions/access', {}, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        });
      void request.then(status => {
        if (!controller.signal.aborted && typeof status.hasSubscription === 'boolean') {
          setSubscription({ userId, active: status.hasSubscription });
        }
      }).catch(() => { /* Keep unknown account status from advertising an upgrade. */ });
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
  }, [nativeApp, isAuthResolved, user?.id, settingsOpen]);

  if (!nativeApp || !isAuthResolved || (user && (subscription?.userId !== user.id || subscription.active))) return null;
  return <UpgradePlanButton onClick={() => openSettings('billing', 'billing-overview')} />;
}
