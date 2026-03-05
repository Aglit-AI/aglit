import { Dialog } from '@/components/Dialog';
import { Stepper } from '@/components/Stepper';
import { useTypedTranslation } from '@/i18n';

import { useMemo } from 'react';

import type { UnifiedSetupStepDefinition, UnifiedSetupStepKey } from './types';

type SetupWizardDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  steps: UnifiedSetupStepDefinition[];
  currentStepKey: UnifiedSetupStepKey;
  completedSteps: Set<UnifiedSetupStepKey>;
  onSelectStep: (stepKey: UnifiedSetupStepKey) => void;
  onBack: () => void;
  onNext: () => void | Promise<void>;
  canGoBack: boolean;
  isLastStep: boolean;
  nextPending?: boolean;
  nextValidationMessage?: string | null;
  children: React.ReactNode;
};

export function SetupWizardDialog({
  isOpen,
  onClose,
  steps,
  currentStepKey,
  completedSteps,
  onSelectStep,
  onBack,
  onNext,
  canGoBack,
  isLastStep,
  nextPending = false,
  nextValidationMessage = null,
  children,
}: SetupWizardDialogProps) {
  const { t } = useTypedTranslation();
  const { stepStatuses } = useMemo(() => {
    const currentIndex = steps.findIndex(step => step.key === currentStepKey);
    const statuses: Record<string, 'completed' | 'current' | 'upcoming'> = {};

    steps.forEach((step, index) => {
      if (completedSteps.has(step.key) || index < currentIndex) {
        statuses[step.key] = 'completed';
      } else if (step.key === currentStepKey) {
        statuses[step.key] = 'current';
      } else {
        statuses[step.key] = 'upcoming';
      }
    });

    return { stepStatuses: statuses };
  }, [completedSteps, currentStepKey, steps]);

  const stepperSteps = useMemo(
    () =>
      steps.map((step, index) => ({
        key: step.key,
        label: `${index + 1}. ${step.label}${step.optional ? ' (Optional)' : ''}`,
        clickable: true,
      })),
    [steps]
  );

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('setupWizard.dialog.title')}
      maxWidth="3xl"
      contentClassName="p-0"
      contentScrollable={false}
      footerClassName="relative z-10 border-t border-slate-700/70 bg-slate-900/95 px-4 py-3"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            disabled={!canGoBack || nextPending}
            className="inline-flex items-center justify-center rounded-full border border-slate-600/80 px-4 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/80 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t('setupWizard.dialog.back')}
          </button>

          {nextValidationMessage ? (
            <p className="flex-1 text-center text-xs text-amber-200">{nextValidationMessage}</p>
          ) : (
            <div className="flex-1" />
          )}

          <button
            type="button"
            onClick={onNext}
            disabled={nextPending}
            className="inline-flex items-center justify-center rounded-full border border-cyan-400/60 bg-cyan-500/20 px-6 py-2 text-xs font-semibold text-cyan-50 transition hover:border-cyan-300/80 hover:bg-cyan-500/30"
          >
            {nextPending
              ? t('setupWizard.dialog.checking')
              : isLastStep
                ? t('setupWizard.dialog.finishSetup')
                : t('setupWizard.dialog.continue')}
          </button>
        </div>
      }
    >
      <div className="flex max-h-[80vh] min-h-[440px] flex-col sm:min-h-[520px]">
        <div className="border-b border-slate-700/60 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1 overflow-x-auto py-1">
              <Stepper
                steps={stepperSteps}
                currentStepKey={currentStepKey}
                onStepClick={stepKey => onSelectStep(stepKey as UnifiedSetupStepKey)}
                stepStatuses={stepStatuses}
                orientation="horizontal"
                size="sm"
                className="justify-start"
              />
            </div>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="rounded-lg border border-slate-700/70 bg-slate-950/55 p-4">
            {children}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
