import { AnchoredDialog } from '@/components/AnchoredDialog';
import { Dialog } from '@/components/Dialog';
import { useTypedTranslation } from '@/i18n';

import { X } from 'lucide-react';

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

type StepStatus = 'completed' | 'optional' | 'upcoming';

const stepStatusClasses: Record<StepStatus, string> = {
  completed: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-100',
  optional: 'border-slate-600/80 bg-slate-900/70 text-slate-300',
  upcoming: 'border-slate-700/70 bg-slate-950/80 text-slate-400',
};

const footerButtonClass =
  'inline-flex items-center justify-center rounded-lg border border-slate-600/40 bg-slate-700/50 px-4 py-2 text-sm font-medium text-slate-100 transition-colors hover:bg-slate-700/70 disabled:cursor-not-allowed disabled:opacity-40';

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

  const getStepStatus = (step: UnifiedSetupStepDefinition): StepStatus | null => {
    if (completedSteps.has(step.key)) {
      return 'completed';
    }
    if (step.optional) {
      return 'optional';
    }
    return 'upcoming';
  };

  const getStepBadgeLabel = (status: StepStatus): string => {
    if (status === 'completed') {
      return 'Done';
    }
    if (status === 'optional') {
      return 'Optional';
    }
    return 'Required';
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      variant="chromeless"
      maxWidth="6xl"
      showCloseButton={false}
      headerContent={null}
      contentScrollable={false}
      contentClassName="overflow-visible p-0"
      overlayClassName="bg-black/72 backdrop-blur-sm"
      overlayPaddingClassName="px-3 py-4 sm:px-6 sm:py-8"
      className="!max-w-[940px]"
    >
      <AnchoredDialog
        isOpen={isOpen}
        onClose={onClose}
        title=""
        hideHeader
        widthClassName="w-full"
        bodyClassName="p-0"
        className="border-slate-800 bg-slate-950 shadow-[0_36px_100px_-36px_rgba(0,0,0,0.92)]"
      >
        <div className="relative grid h-[76vh] min-h-0 grid-cols-1 overflow-hidden bg-slate-950 md:grid-cols-[248px,minmax(0,1fr)]">
          <button
            type="button"
            onClick={onClose}
            aria-label={t('dialogs.closeDialog')}
            className="absolute right-3 top-3 z-10 inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-700/80 bg-slate-900 text-slate-300 transition hover:border-slate-500 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
          <aside className="border-b border-slate-800/90 bg-slate-900/95 px-4 py-4 md:border-b-0 md:border-r md:px-4 md:py-5">
            <div className="space-y-1.5">
              {steps.map((step, index) => {
                const status = getStepStatus(step);
                const selected = step.key === currentStepKey;

                return (
                  <button
                    key={step.key}
                    type="button"
                    onClick={() => onSelectStep(step.key)}
                    className={`flex w-full items-start gap-3 rounded-2xl border px-3 py-3 text-left transition-colors ${
                      selected
                        ? 'border-slate-700 bg-slate-900 text-white'
                        : 'border-transparent text-slate-400 hover:border-slate-800 hover:bg-slate-900/70 hover:text-slate-200'
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12px] font-medium">
                          {index + 1}. {step.label}
                        </span>
                        {status ? (
                          <span
                            className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                              stepStatusClasses[status]
                            }`}
                          >
                            {getStepBadgeLabel(status)}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          <section className="flex min-h-0 flex-col bg-slate-950/92">
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-5 md:px-6">
              <div className="mx-auto max-w-3xl">{children}</div>
            </div>

            <div className="sticky bottom-0 z-10 border-t border-slate-700/80 bg-slate-900/96 px-4 py-4 sm:px-5 md:px-6">
              <div className="mx-auto flex max-w-3xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <button
                  type="button"
                  onClick={onBack}
                  disabled={!canGoBack || nextPending}
                  className={footerButtonClass}
                >
                  Previous step
                </button>

                {nextValidationMessage ? (
                  <p className="flex-1 text-center text-xs text-amber-200">
                    {nextValidationMessage}
                  </p>
                ) : (
                  <div className="flex-1" />
                )}

                <button
                  type="button"
                  onClick={onNext}
                  disabled={nextPending}
                  className={footerButtonClass}
                >
                  {nextPending
                    ? t('setupWizard.dialog.checking')
                    : isLastStep
                      ? t('setupWizard.dialog.finishSetup')
                      : 'Next step'}
                </button>
              </div>
            </div>
          </section>
        </div>
      </AnchoredDialog>
    </Dialog>
  );
}
