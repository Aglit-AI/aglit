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
    <div className="bg-gray-50 border border-red-300/50 dark:bg-neutral-800 dark:border-red-700/30 rounded-lg p-4 shadow-lg min-w-80 max-w-md">
      <div className="flex items-start gap-3">
        <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-500 flex-shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <p className="text-sm text-gray-700 dark:text-gray-300 break-words font-medium">
            {t('chat.consoleError')}
          </p>
          <p className="text-sm text-gray-600 dark:text-gray-400 mt-1 break-words font-mono">
            {message}
          </p>
        </div>
        <button
          onClick={onClose}
          className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300 flex-shrink-0"
        >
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
    <div className="fixed bottom-10 right-6 z-50 space-y-2">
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
