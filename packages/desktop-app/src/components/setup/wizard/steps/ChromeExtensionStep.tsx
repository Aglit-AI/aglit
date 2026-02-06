type ChromeExtensionStepProps = {
  isReady: boolean;
  statusNote: string | null;
  onOpenWebStore: () => void;
  onCopyWebStore: () => void;
  onOpenDetails: () => void;
  onCopyDetails: () => void;
  onEnableFallback: () => void;
};

export function ChromeExtensionStep({
  isReady,
  statusNote,
  onOpenWebStore,
  onCopyWebStore,
  onOpenDetails,
  onCopyDetails,
  onEnableFallback,
}: ChromeExtensionStepProps) {
  return (
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-lg font-semibold text-slate-100">Chrome extension</p>
          <p className="mt-1 text-slate-300">Complete these two steps, then press Continue.</p>
        </div>
        <button
          type="button"
          onClick={onEnableFallback}
          className="shrink-0 text-xs text-amber-200 underline underline-offset-2 transition hover:text-amber-100"
        >
          I cannot install the extension
        </button>
      </div>

      <div
        className={`rounded-lg border px-3 py-2 text-xs ${
          isReady
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
            : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
        }`}
      >
        {isReady
          ? 'Chrome extension setup looks complete.'
          : statusNote || 'Chrome extension setup is incomplete.'}
      </div>

      <div className="space-y-3">
        <div>
          <p className="text-sm font-semibold text-slate-100">1. Download Chrome extension</p>
          <p className="mt-1 text-xs text-slate-300">Install from the Chrome Web Store.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onOpenWebStore}
              className="inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/25 px-4 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/35"
            >
              Open
            </button>
            <button
              type="button"
              onClick={onCopyWebStore}
              className="inline-flex items-center justify-center rounded-full border border-slate-600/80 px-4 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80"
            >
              Copy link
            </button>
          </div>
        </div>

        <div>
          <p className="text-sm font-semibold text-slate-100">2. Enable user scripts</p>
          <p className="mt-1 text-xs text-slate-300">
            Open extension details and enable{' '}
            <span className="font-semibold">Allow user scripts</span>.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onOpenDetails}
              className="inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/25 px-4 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/35"
            >
              Open
            </button>
            <button
              type="button"
              onClick={onCopyDetails}
              className="inline-flex items-center justify-center rounded-full border border-slate-600/80 px-4 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80"
            >
              Copy link
            </button>
          </div>

          <details className="mt-2">
            <summary className="cursor-pointer text-xs font-medium text-slate-200 underline underline-offset-2">
              Show screenshot
            </summary>
            <div className="mt-2 overflow-hidden rounded-md border border-slate-700/70">
              <img
                src="/chrome-extension-user-scripts.png"
                alt="Chrome extension details page with Allow user scripts toggle"
                className="h-[280px] w-full object-cover object-center"
              />
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
