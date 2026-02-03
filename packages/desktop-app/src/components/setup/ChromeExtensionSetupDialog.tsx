import type { RefObject } from 'react';

import { Dialog } from '../Dialog';

type ChromeExtensionStep = {
  title: string;
  description: string;
  image: string | null;
  actionLabel: string;
  onAction: () => void | Promise<void>;
  disabled?: boolean;
};

type ChromeExtensionSetupDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  steps: ChromeExtensionStep[];
  currentStepIndex: number;
  onStepChange: (index: number) => void;
  pillsRef?: RefObject<HTMLDivElement | null>;
  isWindows: boolean;
  onOpenWebStore: () => void;
  onCopyWebStore: () => void;
  onOpenDetails: () => void;
  onCopyDetails: () => void;
  statusNote?: string | null;
};

export function ChromeExtensionSetupDialog({
  isOpen,
  onClose,
  title,
  steps,
  currentStepIndex,
  onStepChange,
  pillsRef,
  isWindows,
  onOpenWebStore,
  onCopyWebStore,
  onOpenDetails,
  onCopyDetails,
  statusNote,
}: ChromeExtensionSetupDialogProps) {
  const currentStep = steps[currentStepIndex] ?? steps[0];

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={title} maxWidth="lg">
      <div className="space-y-4">
        <p className="text-sm text-blue-100/80 leading-relaxed">
          Install the official Chrome Web Store extension, then enable user scripts so Aglit can
          automate Chrome.
        </p>
        {statusNote ? (
          <div className="rounded-lg border border-blue-400/20 bg-blue-500/10 px-3 py-2 text-xs text-blue-100/80">
            {statusNote}
          </div>
        ) : null}

        <div
          ref={pillsRef}
          className="flex gap-2 overflow-x-auto pb-2 text-xs text-blue-100/70 scroll-smooth overscroll-x-contain"
        >
          {steps.map((step, index) => {
            const isActive = index === currentStepIndex;
            const isCompleted = index < currentStepIndex;
            return (
              <button
                key={step.title}
                type="button"
                onClick={() => onStepChange(index)}
                data-active-step={isActive ? 'true' : 'false'}
                className={`flex items-center gap-2 rounded-full border px-3 py-1 transition ${
                  isActive
                    ? 'border-blue-400/60 bg-blue-500/20 text-blue-100'
                    : isCompleted
                      ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100'
                      : 'border-blue-500/10 bg-blue-500/5 text-blue-100/60'
                }`}
              >
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-blue-500/20 text-[10px] font-semibold text-blue-100">
                  {index + 1}
                </span>
                <span className="whitespace-nowrap">{step.title}</span>
              </button>
            );
          })}
        </div>

        <div className="rounded-xl border border-blue-400/20 bg-blue-500/5 p-4 text-sm text-blue-100/80">
          <p className="font-semibold text-blue-100">{currentStep.title}</p>
          <p className="mt-2 leading-relaxed">{currentStep.description}</p>
          {currentStep.title === 'Install the Chrome Web Store extension' && (
            <div className="mt-3 flex flex-wrap gap-2">
              {!isWindows && (
                <button
                  type="button"
                  onClick={onOpenWebStore}
                  className="inline-flex items-center justify-center rounded-full border border-blue-500/40 bg-blue-500/20 px-4 py-2 text-xs font-semibold text-blue-100 transition hover:border-blue-400/60 hover:bg-blue-500/30"
                >
                  Open Chrome Web Store
                </button>
              )}
              <button
                type="button"
                onClick={onCopyWebStore}
                className={`inline-flex items-center justify-center rounded-full border px-4 py-2 text-xs font-semibold transition ${
                  isWindows
                    ? 'border-blue-500/40 bg-blue-500/20 text-blue-100 hover:border-blue-400/60 hover:bg-blue-500/30'
                    : 'border-blue-500/30 text-blue-100/80 hover:border-blue-400/60 hover:text-blue-100'
                }`}
              >
                Copy link
              </button>
            </div>
          )}
          {currentStep.title === 'Enable user scripts' && (
            <div className="mt-3 flex flex-wrap gap-2">
              {!isWindows && (
                <button
                  type="button"
                  onClick={onOpenDetails}
                  className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
                >
                  Open extension details
                </button>
              )}
              <button
                type="button"
                onClick={onCopyDetails}
                className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/80 transition hover:border-blue-400/60 hover:text-blue-100"
              >
                Copy details link
              </button>
            </div>
          )}
          {currentStep.image && (
            <div className="mt-4 overflow-hidden rounded-lg border border-blue-400/20">
              <img src={currentStep.image} alt={currentStep.title} className="w-full" />
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-blue-400/20 pt-4">
          <button
            type="button"
            onClick={() => onStepChange(Math.max(0, currentStepIndex - 1))}
            disabled={currentStepIndex === 0}
            className="inline-flex items-center justify-center rounded-full border border-blue-500/30 px-4 py-2 text-xs font-semibold text-blue-100/70 transition hover:border-blue-400/60 hover:text-blue-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Back
          </button>
          <button
            type="button"
            onClick={currentStep.onAction}
            disabled={currentStep.disabled}
            className="inline-flex items-center justify-center rounded-full border border-blue-500/40 bg-blue-500/20 px-5 py-2 text-xs font-semibold text-blue-100 transition hover:border-blue-400/60 hover:bg-blue-500/30 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {currentStep.actionLabel}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
