import { useTypedTranslation } from '@/i18n';

import { SetupStepCard, SetupStepLayout } from '../SetupStepPrimitives';

type SmartSummonsPermissionMode = 'all' | 'read_only' | 'intelligent';

type SmartSummonsStepProps = {
  wakeWordEnabled: boolean;
  approvalMode: SmartSummonsPermissionMode;
  agentLearningEnabled?: boolean;
  dailyPersonalizationEnabled?: boolean;
  dailyPersonalizationPending?: boolean;
  onWakeWordEnabledChange: (enabled: boolean) => void;
  onApprovalModeChange: (mode: SmartSummonsPermissionMode) => void;
  onAgentLearningEnabledChange?: (enabled: boolean) => void;
  onDailyPersonalizationEnabledChange?: (enabled: boolean) => void;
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
  dailyPersonalizationEnabled = false,
  dailyPersonalizationPending = false,
  onWakeWordEnabledChange,
  onApprovalModeChange,
  onAgentLearningEnabledChange = () => {},
  onDailyPersonalizationEnabledChange = () => {},
}: SmartSummonsStepProps) {
  const { t } = useTypedTranslation();
  const intelligentModeSelected = approvalMode === 'intelligent';

  return (
    <SetupStepLayout
      title={t('setupWizard.steps.smartSummons.title')}
      subtitle={t('setupWizard.steps.smartSummons.subtitle')}
    >
      <SetupStepCard>
        <div className="space-y-3">
          <section className="grid gap-3 pb-3 md:grid-cols-[1fr_auto] md:items-center">
            <div>
              <p className="text-sm font-semibold text-slate-100">
                {t('setupWizard.steps.smartSummons.wakeWord.title')}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                {t('setupWizard.steps.smartSummons.wakeWord.description')}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onWakeWordEnabledChange(true)}
                className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(wakeWordEnabled)}`}
              >
                {t('setupWizard.steps.smartSummons.options.on')}
              </button>
              <button
                type="button"
                onClick={() => onWakeWordEnabledChange(false)}
                className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(!wakeWordEnabled)}`}
              >
                {t('setupWizard.steps.smartSummons.options.off')}
              </button>
            </div>
          </section>

          <div className="h-px bg-slate-700/70" />

          <section className="grid gap-3 py-3 md:grid-cols-[1fr_auto] md:items-center">
            <div>
              <p className="text-sm font-semibold text-slate-100">
                {t('setupWizard.steps.smartSummons.toolApproval.title')}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                {t('setupWizard.steps.smartSummons.toolApproval.description')}
              </p>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onApprovalModeChange('intelligent')}
                className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(intelligentModeSelected)}`}
              >
                Intelligent
              </button>
              <button
                type="button"
                onClick={() => onApprovalModeChange('read_only')}
                className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(approvalMode === 'read_only')}`}
              >
                {t('setupWizard.steps.smartSummons.options.readOnly')}
              </button>
              <button
                type="button"
                onClick={() => onApprovalModeChange('all')}
                className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(approvalMode === 'all')}`}
              >
                {t('setupWizard.steps.smartSummons.options.askAlways')}
              </button>
            </div>
          </section>

          <div className="h-px bg-slate-700/70" />

          <section className="grid gap-3 pt-3 md:grid-cols-[1fr_auto] md:items-center">
            <div>
              <p className="text-sm font-semibold text-slate-100">
                {t('setupWizard.steps.smartSummons.agentLearning.title')}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                {t('setupWizard.steps.smartSummons.agentLearning.description')}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => onAgentLearningEnabledChange(true)}
                className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(agentLearningEnabled)}`}
              >
                {t('setupWizard.steps.smartSummons.options.on')}
              </button>
              <button
                type="button"
                onClick={() => onAgentLearningEnabledChange(false)}
                className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition ${optionClass(!agentLearningEnabled)}`}
              >
                {t('setupWizard.steps.smartSummons.options.off')}
              </button>
            </div>
          </section>

          <div className="h-px bg-slate-700/70" />

          <section className="grid gap-3 pt-3 md:grid-cols-[1fr_auto] md:items-center">
            <div>
              <p className="text-sm font-semibold text-slate-100">Daily personalization</p>
              <p className="mt-1 text-xs text-slate-400">
                Let Myra personalize your app once a day and keep the recurring task set up for you.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={dailyPersonalizationPending}
                onClick={() => onDailyPersonalizationEnabledChange(true)}
                className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${optionClass(dailyPersonalizationEnabled)}`}
              >
                {t('setupWizard.steps.smartSummons.options.on')}
              </button>
              <button
                type="button"
                disabled={dailyPersonalizationPending}
                onClick={() => onDailyPersonalizationEnabledChange(false)}
                className={`rounded-full border px-4 py-2 text-center text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${optionClass(!dailyPersonalizationEnabled)}`}
              >
                {t('setupWizard.steps.smartSummons.options.off')}
              </button>
            </div>
          </section>
        </div>
      </SetupStepCard>
    </SetupStepLayout>
  );
}
