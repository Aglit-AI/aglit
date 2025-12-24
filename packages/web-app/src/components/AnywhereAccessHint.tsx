import type { ReactNode } from 'react';

interface AnywhereAccessHintProps {
  onOpenDialog: () => void;
  className?: string;
  children?: ReactNode;
}

export function AnywhereAccessHint({ onOpenDialog, className, children }: AnywhereAccessHintProps) {
  return (
    <div className={className}>
      <p className="text-sm text-red-200">
        {children ?? "Anywhere Access isn't set up for this device."}{' '}
        <button
          type="button"
          onClick={onOpenDialog}
          className="font-semibold text-sky-200 underline underline-offset-2 transition hover:text-sky-100"
        >
          Enable Anywhere Access
        </button>
      </p>
    </div>
  );
}
