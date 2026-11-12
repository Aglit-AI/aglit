import { browserAccountServerOrigin, browserAccountServerController } from '../../config/browserAccountServer';
import {useUserContext} from '../../hooks/useUser';
import { useEffect, useState } from 'react';
import type { PublicApiSchema } from '@aglit-ai/types';
import { typedApi } from '@/api/desktop-api';
import { useAuth } from '@/hooks/useAuth';
import { createDesktopPublicApiClient } from '@/lib/publicApiClient';
import { useSettingsStore } from '@/stores/settingsStore';
import { UpgradePlanButton } from '../settings/ProPlanOverview';
import { supportsBillingPresentation } from '../../utils/billingPresentation';

const client = createDesktopPublicApiClient();
type Status = PublicApiSchema.components['schemas']['SubscriptionAccessStatus'];

export function UpgradeToProButton() {
  const accountBillingEnabled=useUserContext(state=>state.billingEnabled);
  const billingEnabled = accountBillingEnabled && supportsBillingPresentation();
  const [companyBilling, setCompanyBilling] = useState<boolean | null>(null);
  const companyOrigin = browserAccountServerOrigin();
  useEffect(() => {
    if (!companyOrigin) { setCompanyBilling(null); return; }
    let current = true;
    setCompanyBilling(null);
    void browserAccountServerController().run({ action: 'inspect_account_server', server_url: companyOrigin })
      .then(result => { if (current && browserAccountServerOrigin() === companyOrigin) setCompanyBilling('billingEnabled' in result && result.billingEnabled === true); })
      .catch(() => {});
    return () => { current = false; };
  }, [companyOrigin]);
  const { user, isAuthResolved } = useAuth();
  const openSettings = useSettingsStore(state => state.openSettings);
  const settingsOpen = useSettingsStore(state => state.isOpen);
  const [subscription, setSubscription] = useState<{ userId: string; active: boolean } | null>(null);

  useEffect(() => {
    if (!billingEnabled || !isAuthResolved || !user?.id) return;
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
  }, [billingEnabled, isAuthResolved, user?.id, settingsOpen]);

  if ((companyOrigin && companyBilling !== true) || !billingEnabled || !isAuthResolved || (user && (subscription?.userId !== user.id || subscription.active))) return null;
  return <UpgradePlanButton className="hidden lg:inline-flex" onClick={() => openSettings('account', 'billing-overview')} />;
}
