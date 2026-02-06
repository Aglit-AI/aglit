type GeminiQuickStartStepProps = {
  isReady: boolean;
  isLaunching: boolean;
  errorMessage: string | null;
  onRetryStart: () => void;
};

export function GeminiQuickStartStep({
  isReady,
  isLaunching,
  errorMessage,
  onRetryStart,
}: GeminiQuickStartStepProps) {
  return (
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-lg font-semibold text-slate-100">Quick start with Gemini</p>
        </div>
        <button
          type="button"
          onClick={onRetryStart}
          disabled={isLaunching}
          className="shrink-0 text-xs text-cyan-200 underline underline-offset-2 transition hover:text-cyan-100 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isLaunching ? 'Launching…' : 'Did no window open? Click to retry'}
        </button>
      </div>

      <div>
        <p className="mt-1 text-slate-300">
          We&apos;re launching the Gemini CLI in the background. In the CLI window, click the
          subscription prompt to start Google OAuth, finish in your browser, then come back here.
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
          ? 'Gemini is configured and authenticated.'
          : 'Gemini setup is incomplete. Start OAuth, then press Continue once complete.'}
      </div>

      {errorMessage ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          {errorMessage}
        </div>
      ) : null}
    </div>
  );
}
