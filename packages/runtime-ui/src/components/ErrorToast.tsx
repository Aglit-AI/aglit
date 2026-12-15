import { useTypedTranslation } from '@/i18n';

import { memo, useEffect, useState } from 'react';

import { AlertTriangle, X } from 'lucide-react';

interface ErrorToastProps {
  message: string;
  onClose: () => void;
  autoClose?: boolean;
  duration?: number;
}

const ErrorToast = memo(function ErrorToast({
  message,
  onClose,
  autoClose = true,
  duration = 5000,
}: ErrorToastProps) {
  const { t } = useTypedTranslation();
  // Hovering or focusing the toast pauses auto-dismiss so it can be read (WCAG 2.2.1).
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (autoClose && !paused) {
      const timer = setTimeout(() => {
        onClose();
      }, duration);
      return () => clearTimeout(timer);
    }
  }, [autoClose, duration, onClose, paused]);

  return (
    <div
      data-aglit-toast="true"
      role="alert"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="min-w-80 max-w-md rounded-lg border border-[var(--aglit-color-border)] bg-black p-4 text-white shadow-[0_20px_48px_rgba(0,0,0,0.45)]"
      style={{ backgroundColor: '#000000', color: '#ffffff' }}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 flex-shrink-0 text-white" />
        <div className="flex-1 min-w-0">
          <p className="break-words text-sm font-medium text-white">{t('chat.consoleError')}</p>
          <p className="mt-1 break-words font-mono text-sm text-white/75">{message}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="-m-1 inline-flex min-h-6 min-w-6 flex-shrink-0 items-center justify-center rounded p-1 text-white/70 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          aria-label={t('common.toast.closeNotification')}
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
});

interface ErrorToastContainerProps {
  errors: { id: string; message: string }[];
  onRemoveError: (id: string) => void;
}

export const ErrorToastContainer = memo(function ErrorToastContainer({
  errors,
  onRemoveError,
}: ErrorToastContainerProps) {
  if (errors.length === 0) return null;

  return (
    // Sits above the chat composer row: a toast over the input takes the click meant for it.
    <div className="fixed bottom-28 right-6 z-50 space-y-2">
      {errors.map(error => (
        <ErrorToast
          key={error.id}
          message={error.message}
          onClose={() => onRemoveError(error.id)}
        />
      ))}
    </div>
  );
});
