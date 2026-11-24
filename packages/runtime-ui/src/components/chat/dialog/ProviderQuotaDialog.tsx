import { memo, useCallback, useMemo } from 'react';

import { ArrowUpRight, RefreshCcw } from 'lucide-react';

import { useToast } from '../../../hooks/useToast';
import { useTypedTranslation } from '../../../i18n';
import { useSettingsStore } from '../../../stores/settingsStore';
import { getProviderUpgradeUrl } from '../../../utils/providerAuth';
import { Dialog } from '../../Dialog';
import { ProviderErrorCard, providerErrorActionClass } from '../shared/ProviderErrorCard';
import type { ProviderQuotaDialogState } from './useProviderErrorEvents';

export interface ProviderQuotaDialogProps {
  isOpen: boolean;
  dialog: ProviderQuotaDialogState | null;
  onClose: () => void;
  onAbortStreaming?: () => Promise<void>;
}

export const ProviderQuotaDialog = memo(function ProviderQuotaDialog({
  isOpen,
  dialog,
  onClose,
  onAbortStreaming,
}: ProviderQuotaDialogProps) {
  const { t } = useTypedTranslation();
  const { info: showInfo } = useToast();
  const openGlobalSettings = useSettingsStore(state => state.openSettings);
  const provider = dialog?.provider ?? null;
  const providerLabel = dialog?.providerLabel ?? 'Provider';
  const message = dialog?.message ?? '';
  const kind = dialog?.kind ?? 'quota';
  const resolvedProviderLabel = providerLabel?.trim() || 'Provider';
  const providerUpgradeUrl = useMemo(() => getProviderUpgradeUrl(provider), [provider]);
  const title =
    kind === 'account'
      ? `${resolvedProviderLabel} account needs attention`
      : `${resolvedProviderLabel} quota reached`;
  const subheading =
    kind === 'account'
      ? 'Verify, upgrade, or swap accounts to keep chatting.'
      : 'Upgrade or swap accounts to keep chatting.';
  const handleUpgrade = useCallback(() => {
    if (!providerUpgradeUrl) {
      return;
    }
    if (window.electronAPI?.openExternal) {
      void window.electronAPI.openExternal(providerUpgradeUrl);
    } else {
      window.open(providerUpgradeUrl, '_blank', 'noopener,noreferrer');
    }
    onClose();
  }, [onClose, providerUpgradeUrl]);
  const handleSwapProviderOrAccount = useCallback(async () => {
    if (!provider && onAbortStreaming) {
      await onAbortStreaming();
    }
    showInfo(t('chat.providerSettingsOpening'), 7000);
    if (provider && window.electronAPI?.openSettings) {
      window.electronAPI.openSettings('ai').catch(() => {});
    } else {
      if (window.electronAPI?.focusApp) {
        window.electronAPI.focusApp().catch(() => {});
      }
      openGlobalSettings('ai');
    }
    onClose();
  }, [onAbortStreaming, onClose, openGlobalSettings, provider, showInfo, t]);

  if (!dialog) {
    return null;
  }

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={title} maxWidth="sm" showHeaderIcon={false}>
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">{subheading}</p>
        <ProviderErrorCard
          provider={provider ?? providerLabel}
          kind={kind}
          message={message}
          className="max-w-none"
        />
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              void handleSwapProviderOrAccount();
            }}
            className={providerErrorActionClass(!providerUpgradeUrl)}
          >
            <RefreshCcw className="h-3.5 w-3.5" />
            Swap provider or account
          </button>
          {providerUpgradeUrl ? (
            <button type="button" onClick={handleUpgrade} className={providerErrorActionClass(true)}>
              <ArrowUpRight className="h-3.5 w-3.5" />
              {kind === 'account' ? 'Verify account' : 'Upgrade plan'}
            </button>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
});
