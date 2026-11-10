import type { PublicApiSchema } from '@aglit-ai/types';
import { Dialog } from '../components/Dialog';
import { UpgradePlanButton } from '../components/settings/ProPlanOverview';
import { SubscriptionIntroduction } from '../components/settings/SubscriptionIntroduction';
import { createDesktopPublicApiClient } from '../lib/publicApiClient';
import { useSettingsStore } from '../stores/settingsStore';
import '../i18n';

const client = createDesktopPublicApiClient();
const readPreviewStatus = async (): Promise<PublicApiSchema.components['schemas']['SubscriptionAccessStatus']> => ({
  userId: 'preview',
  hasSubscription: false,
  teamExempt: false,
  trialStartedAt: null,
  trialExpiresAt: null,
  trialActive: false,
  entitled: true,
  store: null,
  expiresAt: null,
  productId: '',
  appleAccountToken: '',
  googleAccountId: '',
});
const previewCheckout = async () => ({});

export default function ProPlanPreview() {
  const open = useSettingsStore(state => state.isOpen);
  const openSettings = useSettingsStore(state => state.openSettings);
  const closeSettings = useSettingsStore(state => state.closeSettings);
  return <main className="min-h-screen bg-white p-6 text-neutral-950">
    <header className="flex items-center gap-3 border-b border-neutral-100 pb-4">
      <span className="text-sm font-medium">Employee</span>
      <button className="rounded-lg border border-neutral-200 px-3 py-2 text-sm">My mini computer</button>
      <UpgradePlanButton onClick={() => openSettings('billing', 'billing-overview')} />
    </header>
    <Dialog isOpen={open} onClose={closeSettings} title="Plans" maxWidth="2xl" showHeaderIcon={false}>
      <SubscriptionIntroduction client={client} userId="preview" nativeStatus={readPreviewStatus} nativeCheckout={previewCheckout} />
    </Dialog>
  </main>;
}
