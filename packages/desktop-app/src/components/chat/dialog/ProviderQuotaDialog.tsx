import { memo, useMemo } from 'react';

import type { Provider } from '@aglit-ai/types';
import { getProviderLogoFile } from '@aglit-ai/types';
import { AlertTriangle, ArrowUpRight, RefreshCcw } from 'lucide-react';

import { getAssetPath } from '../../../utils/assets';
import { Dialog } from '../../Dialog';

export interface ProviderQuotaDialogProps {
  isOpen: boolean;
  provider: Provider | null;
  providerLabel: string;
  message: string;
  kind?: 'quota' | 'account';
  onClose: () => void;
  onUpgrade?: () => void;
  onSwapProviderOrAccount?: () => void;
}

export const ProviderQuotaDialog = memo(function ProviderQuotaDialog({
  isOpen,
  provider,
  providerLabel,
  message,
  kind = 'quota',
  onClose,
  onUpgrade,
  onSwapProviderOrAccount,
}: ProviderQuotaDialogProps) {
  const resolvedProviderLabel = providerLabel?.trim() || 'Provider';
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
            onClick={onSwapProviderOrAccount}
            disabled={!onSwapProviderOrAccount}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700/70 px-2.5 py-1.5 text-xs text-slate-200 transition hover:bg-slate-800/80 disabled:opacity-60 cursor-pointer disabled:cursor-not-allowed"
          >
            <RefreshCcw className="h-4 w-4" />
            Swap Provider/Account
          </button>
          <button
            type="button"
            onClick={onUpgrade}
            disabled={!onUpgrade}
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
