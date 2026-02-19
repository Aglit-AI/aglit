import type { Provider } from '@aglit-ai/types';
import { providerDisplayLabel } from '@aglit-ai/types';

type GeminiQuickStartStepProps = {
  provider: Provider;
  requiresAuth: boolean;
  isReady: boolean;
  isLaunching: boolean;
  errorMessage: string | null;
  onRetryStart: () => void;
};

export function GeminiQuickStartStep({
  provider,
  requiresAuth,
  isReady,
  isLaunching,
  errorMessage,
  onRetryStart,
}: GeminiQuickStartStepProps) {
  const providerLabel = providerDisplayLabel(provider);

  return (
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-lg font-semibold text-slate-100">Connect {providerLabel}</p>
        </div>
        {requiresAuth ? (
          <button
            type="button"
            onClick={onRetryStart}
            disabled={isLaunching}
            className="shrink-0 text-xs text-cyan-200 underline underline-offset-2 transition hover:text-cyan-100 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isLaunching ? 'Launching…' : "Didn't launch? Click to retry"}
          </button>
        ) : null}
      </div>

      <div>
        <p className="mt-1 text-slate-300">
          {requiresAuth
            ? `We're starting ${providerLabel} login in the background. Complete the auth flow, then come back here and continue.`
            : `${providerLabel} does not require CLI login. Press Continue when you're ready.`}{' '}
          You can change chat and vision models anytime in Settings → System.
        </p>
      </div>

      <div
        className={`rounded-lg border px-3 py-2 text-xs ${
          isReady
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
            : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
        }`}
      >
        {isReady
          ? `${providerLabel} is configured and ready.`
          : requiresAuth
            ? `${providerLabel} setup is incomplete. Complete sign-in, then press Continue.`
            : `${providerLabel} is selected but not saved yet. Press Continue to apply this provider.`}
      </div>

      {errorMessage ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          {errorMessage}
        </div>
      ) : null}
    </div>
  );
}
