import ReactDOM from 'react-dom';

import { AnchoredDialog } from '../../AnchoredDialog';

type ChatAutopilotConfirmDialogProps = {
  isOpen: boolean;
  closeAriaLabel: string;
  title: string;
  description: string;
  warning: string;
  bullets: string[];
  confirmLabel: string;
  cancelLabel: string;
  onResolve: (enabled: boolean) => void;
};

export const ChatAutopilotConfirmDialog = ({
  isOpen,
  closeAriaLabel,
  title,
  description,
  warning,
  bullets,
  confirmLabel,
  cancelLabel,
  onResolve,
}: ChatAutopilotConfirmDialogProps) => {
  if (!isOpen) {
    return null;
  }

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[100016]">
      <button
        type="button"
        className="absolute inset-0 bg-slate-950/62 backdrop-blur-[3px] transition-opacity"
        aria-label={closeAriaLabel}
        onClick={() => onResolve(false)}
      />
      <div className="relative flex h-full items-center justify-center px-3 py-4 sm:px-6 sm:py-8 pointer-events-none">
        <div className="pointer-events-auto">
          <AnchoredDialog
            isOpen={true}
            onClose={() => onResolve(false)}
            title={title}
            description={description}
            widthClassName="w-[min(92vw,20rem)]"
            compact={true}
            primaryAction={{
              label: confirmLabel,
              onClick: () => onResolve(true),
            }}
            secondaryAction={{
              label: cancelLabel,
              onClick: () => onResolve(false),
            }}
          >
            <div className="space-y-3 text-[11px] text-slate-200">
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100">
                {warning}
              </div>
              <ul className="list-disc space-y-1 pl-4 text-[11px] text-slate-300">
                {bullets.map((bullet, index) => (
                  <li key={`${index}-${bullet}`}>{bullet}</li>
                ))}
              </ul>
            </div>
          </AnchoredDialog>
        </div>
      </div>
    </div>,
    document.body
  );
};
