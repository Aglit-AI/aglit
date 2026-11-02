import { memo, useCallback, useMemo } from 'react';

import { getProviderLogoFile } from '@aglit-ai/types';
import { AlertTriangle, ArrowUpRight, RefreshCcw } from 'lucide-react';

import { useToast } from '../../../hooks/useToast';
import { useTypedTranslation } from '../../../i18n';
import { useSettingsStore } from '../../../stores/settingsStore';
import { getAssetPath } from '../../../utils/assets';
import { getProviderUpgradeUrl } from '../../../utils/providerAuth';
import { Dialog } from '../../Dialog';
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
  const providerLogoSrc = useMemo(() => {
    if (!provider) {
      return null;
    }
    return getAssetPath(getProviderLogoFile(provider));
  }, [provider]);
  const title =
    kind === 'account'
      ? `${resolvedProviderLabel} account needs attention`
      : `${resolvedProviderLabel} quota reached`;
  const headline =
    kind === 'account'
      ? `${resolvedProviderLabel} account verification required`
      : `${resolvedProviderLabel} quota used up`;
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
      <div className="space-y-4 text-sm text-slate-200">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-amber-500/40 bg-amber-500/10">
            {providerLogoSrc ? (
              <img src={providerLogoSrc} alt="" className="h-6 w-6 object-contain" />
            ) : (
              <AlertTriangle className="h-5 w-5 text-amber-300" />
            )}
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-100">{headline}</p>
            <p className="text-xs text-slate-400">{subheading}</p>
          </div>
        </div>

        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          {message}
        </div>

        <div className="flex flex-nowrap justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              void handleSwapProviderOrAccount();
            }}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700/70 px-2.5 py-1.5 text-xs text-slate-200 transition hover:bg-slate-800/80 disabled:opacity-60 cursor-pointer disabled:cursor-not-allowed"
          >
            <RefreshCcw className="h-4 w-4" />
            Swap Provider/Account
          </button>
          <button
            type="button"
            onClick={handleUpgrade}
            disabled={!providerUpgradeUrl}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700/70 px-2.5 py-1.5 text-xs text-slate-200 transition hover:bg-slate-800/80 disabled:opacity-60 cursor-pointer disabled:cursor-not-allowed"
          >
            <ArrowUpRight className="h-4 w-4" />
            Upgrade
          </button>
        </div>
      </div>
    </Dialog>
  );
});
