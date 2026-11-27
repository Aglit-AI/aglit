import { useTypedTranslation } from '@/i18n';

import { memo, useEffect } from 'react';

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

  useEffect(() => {
    if (autoClose) {
      const timer = setTimeout(() => {
        onClose();
      }, duration);
      return () => clearTimeout(timer);
    }
  }, [autoClose, duration, onClose]);

  return (
    <div
      data-aglit-toast="true"
      className="min-w-80 max-w-md rounded-lg border border-[var(--aglit-color-border)] bg-black p-4 text-white shadow-[0_20px_48px_rgba(0,0,0,0.45)]"
      style={{ backgroundColor: '#000000', color: '#ffffff' }}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0 text-white" />
        <div className="flex-1 min-w-0">
          <p className="break-words text-sm font-medium text-white">{t('chat.consoleError')}</p>
          <p className="mt-1 break-words font-mono text-sm text-white/75">{message}</p>
        </div>
        <button onClick={onClose} className="flex-shrink-0 text-white/70 hover:text-white">
          <X className="h-4 w-4" />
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
