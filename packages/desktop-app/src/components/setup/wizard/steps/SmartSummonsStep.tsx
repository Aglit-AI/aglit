type SmartSummonsStepProps = {
  enabled: boolean;
  skipped: boolean;
  onEnable: () => void;
  advanceLabel?: string;
};

export function SmartSummonsStep({
  enabled,
  skipped,
  onEnable,
  advanceLabel = 'Continue',
}: SmartSummonsStepProps) {
  return (
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div>
        <p className="text-lg font-semibold text-slate-100">Enable Smart Summons</p>
        <p className="mt-1 text-slate-300">
          Optional. Enable wake words to summon assistants hands-free, or press {advanceLabel} to
          skip.
        </p>
      </div>

      <div
        className={`rounded-lg border px-3 py-2 text-xs ${
          enabled
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
            : skipped
              ? 'border-slate-600/60 bg-slate-800/60 text-slate-200'
              : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
        }`}
      >
        {enabled
          ? 'Smart Summons is enabled.'
          : skipped
            ? 'Smart Summons was skipped for now.'
            : 'Smart Summons is currently disabled.'}
      </div>

      <ul className="list-disc space-y-1 pl-5 text-xs text-slate-300">
        <li>Hands-free summon while you work.</li>
        <li>Per-agent wake phrases.</li>
        <li>Can be disabled anytime in System settings.</li>
      </ul>

      <div className="mt-auto flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onEnable}
          disabled={enabled}
          className="inline-flex items-center justify-center rounded-full border border-cyan-400/70 bg-cyan-500/25 px-4 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300 hover:bg-cyan-500/35 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {enabled ? 'Enabled' : 'Enable Smart Summons'}
        </button>
      </div>
    </div>
  );
}
