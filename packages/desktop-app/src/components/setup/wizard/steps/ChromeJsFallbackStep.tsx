type ChromeJsFallbackStepProps = {
  chromeInstalled: boolean;
  jsAccessEnabled: boolean;
  isPolling: boolean;
  onOpenSetup: () => void;
  onRefreshStatus: () => void;
};

export function ChromeJsFallbackStep({
  chromeInstalled,
  jsAccessEnabled,
  isPolling,
  onOpenSetup,
  onRefreshStatus,
}: ChromeJsFallbackStepProps) {
  return (
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div>
        <p className="text-lg font-semibold text-slate-100">Enable AppleScript with JavaScript</p>
        <p className="mt-1 text-slate-300">
          Fallback path for macOS when extension install is unavailable.
        </p>
      </div>

      <div
        className={`rounded-lg border px-3 py-2 text-xs ${
          jsAccessEnabled
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
            : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
        }`}
      >
        {!chromeInstalled
          ? 'Chrome is not detected on this machine.'
          : jsAccessEnabled
            ? 'JavaScript from Apple Events is enabled.'
            : 'JavaScript from Apple Events is currently disabled.'}
      </div>

      <ol className="list-decimal space-y-1 pl-5 text-xs text-slate-300">
        <li>Click “Open setup in Chrome”.</li>
        <li>In Chrome, open View and then Developer.</li>
        <li>Enable “Allow JavaScript from Apple Events”.</li>
        <li>Return here and refresh status.</li>
      </ol>

      <div className="overflow-hidden rounded-lg border border-slate-700/70 bg-slate-900/65">
        <img
          src="/chrome-js-apple-events.png"
          alt="Chrome Developer menu showing Allow JavaScript from Apple Events option"
          className="max-h-[180px] w-full object-contain"
        />
      </div>

      <div className="mt-auto flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onOpenSetup}
          disabled={isPolling || !chromeInstalled}
          className="inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/25 px-4 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/35 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isPolling ? 'Waiting for toggle…' : 'Open setup in Chrome'}
        </button>
        <button
          type="button"
          onClick={onRefreshStatus}
          className="inline-flex items-center justify-center rounded-full border border-slate-600/80 px-4 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80"
        >
          Refresh status
        </button>
      </div>
    </div>
  );
}
