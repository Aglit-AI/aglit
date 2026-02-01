import { memo, useCallback, useMemo } from 'react';

import type { Provider } from '@aglit-ai/types';
import { getProviderLogoFile, providerDisplayLabel } from '@aglit-ai/types';
import { LogIn } from 'lucide-react';

import { typedApi } from '../../../api/desktop-api';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { getAssetPath } from '../../../utils/assets';
import { Dialog } from '../../Dialog';
import { InteractiveTerminal, type TerminalStreamStatus } from '../../terminal/InteractiveTerminal';

export interface ProviderReloginDialogProps {
  isOpen: boolean;
  provider: Provider;
  onClose: () => void;
}

export const ProviderReloginDialog = memo(function ProviderReloginDialog({
  isOpen,
  provider,
  onClose,
}: ProviderReloginDialogProps) {
  const refreshProviders = useProviderSettingsStore(state => state.refresh);
  const providerLabel = useMemo(() => providerDisplayLabel(provider), [provider]);
  const providerLogoSrc = useMemo(() => getAssetPath(getProviderLogoFile(provider)), [provider]);

  const launchProviderTerminal = useCallback(async () => {
    const response = await typedApi.post(
      '/system/setup/providers/{providerId}/login-terminal',
      {},
      { params: { providerId: provider } }
    );

    if (!response?.success || !response.data) {
      throw new Error(
        response?.error || `Unable to launch the ${providerLabel} login. Try again in a moment.`
      );
    }

    return {
      sessionId: response.data.sessionId ?? '',
      streamId: response.data.streamId ?? '',
      terminalSessionId: response.data.windowId ?? response.data.sessionId ?? '',
      agentId: null,
    };
  }, [provider, providerLabel]);

  const handleTerminalStatus = useCallback(
    (status: TerminalStreamStatus) => {
      if (status === 'ended') {
        setTimeout(() => void refreshProviders(), 0);
      }
    },
    [refreshProviders]
  );

  const instructions = (
    <div className="space-y-2">
      <p>
        Follow the CLI prompts to sign in to a different{' '}
        <span className="font-semibold text-slate-100">{providerLabel}</span> account.
      </p>
      <p>
        When you are done, type <code className="rounded bg-slate-800/70 px-1 py-0.5">exit</code> to
        close the terminal.
      </p>
    </div>
  );

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={`Swap ${providerLabel} account`}
      maxWidth="4xl"
      showHeaderIcon={false}
    >
      <div className="space-y-4 text-sm text-slate-200">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-700/70 bg-slate-900/80">
            {providerLogoSrc ? (
              <img src={providerLogoSrc} alt="" className="h-6 w-6 object-contain" />
            ) : (
              <LogIn className="h-5 w-5 text-slate-300" />
            )}
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-100">Re-authenticate {providerLabel}</p>
            <p className="text-xs text-slate-400">
              This updates the provider credentials used for chat.
            </p>
          </div>
        </div>

        <InteractiveTerminal
          key={`provider-relogin-${provider}`}
          title={`${providerLabel} login`}
          autoLaunch={isOpen}
          launchTerminal={launchProviderTerminal}
          instructions={instructions}
          restartLabel="Open CLI"
          onStatusChange={handleTerminalStatus}
          metadata={{ privacyMode: 'private' }}
          inline
        />

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700/70 px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-800/80"
          >
            Done
          </button>
        </div>
      </div>
    </Dialog>
  );
});
