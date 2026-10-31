import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Provider } from '@aglit-ai/types';
import { getProviderLogoFile, providerDisplayLabel } from '@aglit-ai/types';
import { CheckCircle2, Loader2, LogIn, Terminal } from 'lucide-react';

import { typedApi } from '../../../api/desktop-api';
import { ProviderDeviceCodePanel } from '../../../components/setup/ProviderDeviceCodePanel';
import { useProviderAuthFlow } from '../../../hooks/useProviderAuthFlow';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { getAssetPath } from '../../../utils/assets';
import type { ProviderAuthMode } from '../../../utils/providerAuth';
import { Dialog } from '../../Dialog';
import { InteractiveTerminal, type TerminalStreamStatus } from '../../terminal/InteractiveTerminal';

export interface ProviderReloginDialogProps {
  isOpen: boolean;
  provider: Provider;
  mode?: ProviderAuthMode;
  onAuthenticated?: () => void;
  onClose: () => void;
}

export const ProviderReloginDialog = memo(function ProviderReloginDialog({
  isOpen,
  provider,
  mode = 'relogin',
  onAuthenticated,
  onClose,
}: ProviderReloginDialogProps) {
  const { t } = useTypedTranslation();
  const autoLaunchKeyRef = useRef<string | null>(null);
  const refreshProviders = useProviderSettingsStore(state => state.refresh);
  const [showCli, setShowCli] = useState(false);
  const providerLabel = useMemo(() => providerDisplayLabel(provider), [provider]);
  const providerLogoSrc = useMemo(() => getAssetPath(getProviderLogoFile(provider)), [provider]);

  const handleAuthenticated = useCallback(() => {
    void refreshProviders();
    onAuthenticated?.();
  }, [onAuthenticated, refreshProviders]);

  const { status, error, waitingHint, deviceCode, verificationUrl, launch, reset } =
    useProviderAuthFlow({
      enabled: isOpen,
      onAuthenticated: handleAuthenticated,
    });

  useEffect(() => {
    if (isOpen) {
      const launchKey = `${provider}:${mode}`;
      if (autoLaunchKeyRef.current !== launchKey) {
        autoLaunchKeyRef.current = launchKey;
        void launch(provider, mode);
      }
      return;
    }
    autoLaunchKeyRef.current = null;
    reset();
    setShowCli(false);
  }, [isOpen, launch, mode, provider, reset]);

  const launchProviderTerminal = useCallback(async () => {
    const response = await typedApi.post(
      '/system/setup/providers/{providerId}/login-terminal',
      {},
      { params: { providerId: provider } }
    );

    if (!response?.success || !response.data) {
      throw new Error(
        response?.error ||
          t('chat.providerRelogin.unableLaunchLoginWithProvider', { provider: providerLabel })
      );
    }

    return {
      sessionId: response.data.sessionId ?? '',
      streamId: response.data.streamId ?? '',
      terminalSessionId: response.data.windowId ?? response.data.sessionId ?? '',
      agentId: null,
    };
  }, [provider, providerLabel, t]);

  const handleTerminalStatus = useCallback(
    (terminalStatus: TerminalStreamStatus) => {
      if (terminalStatus === 'ended') {
        setTimeout(() => void refreshProviders(), 0);
      }
    },
    [refreshProviders]
  );

  const statusLabel = useMemo(() => {
    if (error) return t('chat.providerRelogin.status.signInFailed');
    if (status === 'authenticated') return t('chat.providerRelogin.status.connected');
    if (status === 'launching') return t('chat.providerRelogin.status.launchingSignIn');
    if (status === 'waiting') return t('chat.providerRelogin.status.waitingOAuth');
    if (status === 'error') return t('chat.providerRelogin.status.signInFailed');
    return t('chat.providerRelogin.status.readyToAuthenticate');
  }, [error, status, t]);

  const instructions = useMemo(() => {
    if (mode === 'relogin') {
      return t('chat.providerRelogin.instructions.reloginWithProvider', {
        provider: providerLabel,
      });
    }
    return t('chat.providerRelogin.instructions.connectWithProvider', { provider: providerLabel });
  }, [mode, providerLabel, t]);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={
        mode === 'relogin'
          ? t('chat.providerRelogin.title.swapAccountWithProvider', { provider: providerLabel })
          : t('chat.providerRelogin.title.connectProvider', { provider: providerLabel })
      }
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
            <p className="text-sm font-semibold text-slate-100">
              {t('chat.providerRelogin.authenticationWithProvider', { provider: providerLabel })}
            </p>
            <p className="text-xs text-slate-400">{instructions}</p>
          </div>
        </div>

        <div className="flex items-center justify-between rounded-lg border border-slate-700/60 bg-slate-900/70 px-3 py-2 text-xs">
          <div className="flex items-center gap-2">
            {status === 'authenticated' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-300" />
            ) : status === 'launching' || status === 'waiting' ? (
              <Loader2 className="h-4 w-4 animate-spin text-slate-300" />
            ) : (
              <LogIn className="h-4 w-4 text-slate-300" />
            )}
            <span className="text-slate-100">{statusLabel}</span>
          </div>
          <button
            type="button"
            onClick={() => void launch(provider, mode)}
            className="rounded-md border border-slate-700/70 px-2 py-1 text-[11px] text-slate-200 transition hover:bg-slate-800/70"
          >
            {t('common.action.retry')}
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
            {error}
          </div>
        )}
        {!error && waitingHint && (
          <div className="rounded-lg border border-slate-600/60 bg-slate-900/70 px-3 py-2 text-xs text-slate-200">
            {waitingHint}
          </div>
        )}
        <ProviderDeviceCodePanel
          provider={provider}
          deviceCode={deviceCode}
          verificationUrl={verificationUrl}
        />

        <div className="flex items-center justify-between rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
          <span>{t('chat.providerRelogin.needCli')}</span>
          <button
            type="button"
            onClick={() => setShowCli(prev => !prev)}
            className="inline-flex items-center gap-2 text-[11px] font-semibold text-slate-300 underline underline-offset-2 transition hover:text-slate-100"
          >
            <Terminal className="h-3.5 w-3.5" />
            {showCli
              ? t('chat.providerRelogin.backToSetup')
              : t('chat.providerRelogin.advancedConfiguration')}
          </button>
        </div>

        {showCli ? (
          <InteractiveTerminal
            key={`provider-relogin-${provider}`}
            title={`${providerLabel} login`}
            autoLaunch={isOpen}
            launchTerminal={launchProviderTerminal}
            restartLabel={t('chat.providerRelogin.openCli')}
            onStatusChange={handleTerminalStatus}
            metadata={{ privacyMode: 'private' }}
            inline
          />
        ) : null}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700/70 px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-800/80"
          >
            {t('common.action.done')}
          </button>
        </div>
      </div>
    </Dialog>
  );
});
