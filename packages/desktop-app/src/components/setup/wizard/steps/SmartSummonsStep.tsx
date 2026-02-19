type SmartSummonsPermissionMode = 'all' | 'read_only';

type SmartSummonsStepProps = {
  wakeWordEnabled: boolean;
  approvalMode: SmartSummonsPermissionMode;
  onWakeWordEnabledChange: (enabled: boolean) => void;
  onApprovalModeChange: (mode: SmartSummonsPermissionMode) => void;
};

function optionClass(active: boolean): string {
  return active
    ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-100'
    : 'border-slate-600/70 bg-slate-900/50 text-slate-300 hover:border-slate-500/80';
}

export function SmartSummonsStep({
  wakeWordEnabled,
  approvalMode,
  onWakeWordEnabledChange,
  onApprovalModeChange,
}: SmartSummonsStepProps) {
  const readOnlyModeSelected = approvalMode === 'read_only';

  return (
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div>
        <p className="text-lg font-semibold text-slate-100">Preferences</p>
        <p className="mt-1 text-slate-300">
          Set how wake word smart summons start and how much approval they require.
        </p>
      </div>

      <div
        className={`rounded-lg border px-3 py-2 text-xs ${
          wakeWordEnabled
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
            : 'border-slate-600/60 bg-slate-800/60 text-slate-200'
        }`}
      >
        Wake word smart summons are currently {wakeWordEnabled ? 'enabled' : 'disabled'}.
      </div>

      <div className="space-y-3">
        <section className="rounded-lg border border-slate-700/70 bg-slate-900/45 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">
            Wake Word Smart Summons
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Allow wake words to start a new smart summon session.
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => onWakeWordEnabledChange(true)}
              className={`rounded-md border px-3 py-2 text-left text-xs font-medium transition ${optionClass(wakeWordEnabled)}`}
            >
              Enabled
            </button>
            <button
              type="button"
              onClick={() => onWakeWordEnabledChange(false)}
              className={`rounded-md border px-3 py-2 text-left text-xs font-medium transition ${optionClass(!wakeWordEnabled)}`}
            >
              Disabled
            </button>
          </div>
        </section>

        <section className="rounded-lg border border-slate-700/70 bg-slate-900/45 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">
            Approval Level
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Set the default approval policy for tools in smart summon sessions.
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => onApprovalModeChange('read_only')}
              className={`rounded-md border px-3 py-2 text-left text-xs font-medium transition ${optionClass(readOnlyModeSelected)}`}
            >
              Approve Read-Only Actions
            </button>
            <button
              type="button"
              onClick={() => onApprovalModeChange('all')}
              className={`rounded-md border px-3 py-2 text-left text-xs font-medium transition ${optionClass(!readOnlyModeSelected)}`}
            >
              Require Approval for All Tools
            </button>
          </div>
          <div
            className={`mt-3 rounded-md border px-3 py-2 text-xs ${
              readOnlyModeSelected
                ? 'border-amber-500/45 bg-amber-500/10 text-amber-100'
                : 'border-slate-700/80 bg-slate-900/70 text-slate-300'
            }`}
          >
            Read-only actions let the agent view files and photos during an active session without
            asking first. This can be risky for sensitive information.
          </div>
        </section>
      </div>
    </div>
  );
}
