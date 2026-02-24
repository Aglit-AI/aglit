type SmartSummonsPermissionMode = 'all' | 'read_only';

type SmartSummonsStepProps = {
  wakeWordEnabled: boolean;
  approvalMode: SmartSummonsPermissionMode;
  agentLearningEnabled?: boolean;
  onWakeWordEnabledChange: (enabled: boolean) => void;
  onApprovalModeChange: (mode: SmartSummonsPermissionMode) => void;
  onAgentLearningEnabledChange?: (enabled: boolean) => void;
};

function optionClass(active: boolean): string {
  return active
    ? 'border-sky-400/70 bg-sky-500/20 text-sky-100'
    : 'border-slate-600/70 bg-slate-900/40 text-slate-300 hover:border-slate-500/80';
}

export function SmartSummonsStep({
  wakeWordEnabled,
  approvalMode,
  agentLearningEnabled = false,
  onWakeWordEnabledChange,
  onApprovalModeChange,
  onAgentLearningEnabledChange = () => {},
}: SmartSummonsStepProps) {
  const readOnlyModeSelected = approvalMode === 'read_only';

  return (
    <div className="flex h-full flex-col gap-4 text-sm text-slate-200">
      <div>
        <p className="text-lg font-semibold text-slate-100">Preferences</p>
        <p className="mt-1 text-slate-300">Choose how autonomous smart summons should be.</p>
      </div>

      <div className="space-y-3">
        <section className="grid gap-3 pb-3 md:grid-cols-[1fr_auto] md:items-center">
          <div>
            <p className="text-sm font-semibold text-slate-100">Wake Word</p>
            <p className="mt-1 text-xs text-slate-400">Allow wake words to start a new session.</p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onWakeWordEnabledChange(true)}
              className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(wakeWordEnabled)}`}
            >
              On
            </button>
            <button
              type="button"
              onClick={() => onWakeWordEnabledChange(false)}
              className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(!wakeWordEnabled)}`}
            >
              Off
            </button>
          </div>
        </section>

        <div className="h-px bg-slate-700/70" />

        <section className="grid gap-3 py-3 md:grid-cols-[1fr_auto] md:items-center">
          <div>
            <p className="text-sm font-semibold text-slate-100">Tool Approval</p>
            <p className="mt-1 text-xs text-slate-400">
              Read-only mode allows file viewing without prompts and may expose sensitive local files
              to the LLM/provider.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onApprovalModeChange('read_only')}
              className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(readOnlyModeSelected)}`}
            >
              Read-only
            </button>
            <button
              type="button"
              onClick={() => onApprovalModeChange('all')}
              className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(!readOnlyModeSelected)}`}
            >
              Ask Always
            </button>
          </div>
        </section>

        <div className="h-px bg-slate-700/70" />

        <section className="grid gap-3 pt-3 md:grid-cols-[1fr_auto] md:items-center">
          <div>
            <p className="text-sm font-semibold text-slate-100">Agent Learning</p>
            <p className="mt-1 text-xs text-slate-400">
              Let completed sessions generate learning proposals.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onAgentLearningEnabledChange(true)}
              className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(agentLearningEnabled)}`}
            >
              On
            </button>
            <button
              type="button"
              onClick={() => onAgentLearningEnabledChange(false)}
              className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(!agentLearningEnabled)}`}
            >
              Off
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
