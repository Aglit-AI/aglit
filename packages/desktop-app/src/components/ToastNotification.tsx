import { useTypedTranslation } from '@/i18n';

import { memo, useEffect, useState } from 'react';
import ReactDOM from 'react-dom';

import { AlertCircle, CheckCircle, Info, X } from 'lucide-react';

import { Toast } from '../hooks/useToast';

interface ToastNotificationProps {
  toast: Toast;
  onClose: () => void;
}

const ToastNotification = memo(function ToastNotification({
  toast,
  onClose,
}: ToastNotificationProps) {
  const { t } = useTypedTranslation();
  const [isVisible, setIsVisible] = useState(true);

  useEffect(() => {
    const timer = setTimeout(() => {
      setIsVisible(false);
      setTimeout(onClose, 300); // Allow fade out animation
    }, toast.duration || 8000);

    return () => clearTimeout(timer);
  }, [toast.duration, onClose]);

  const getIcon = () => {
    switch (toast.type) {
      case 'success':
        return <CheckCircle className="h-5 w-5 text-green-600 dark:text-green-500 flex-shrink-0" />;
      case 'error':
        return <AlertCircle className="h-5 w-5 text-red-600 dark:text-red-500 flex-shrink-0" />;
      case 'info':
        return <Info className="h-5 w-5 text-blue-600 dark:text-blue-500 flex-shrink-0" />;
      default:
        return <CheckCircle className="h-5 w-5 text-green-600 dark:text-green-500 flex-shrink-0" />;
    }
  };

  const getBgColor = () => {
    // Use a consistent translucent blue backdrop for all toast types
    return 'bg-blue-500/10 border border-blue-400/40 backdrop-blur-md dark:bg-blue-900/40 dark:border-blue-500/40';
  };

  const getTextColor = () => {
    return 'text-blue-900 dark:text-blue-100';
  };

  return (
    <div
      className={`${getBgColor()} border rounded-lg shadow-lg p-4 min-w-[300px] max-w-md transition-opacity duration-300 ${
        isVisible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 flex-1">
          {getIcon()}
          <p className={`text-sm font-medium ${getTextColor()}`}>{toast.message}</p>
        </div>
        <button
          onClick={() => {
            setIsVisible(false);
            setTimeout(onClose, 300);
          }}
          className={`${getTextColor()} hover:opacity-70 transition-opacity flex-shrink-0`}
          aria-label={t('common.toast.closeNotification')}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
});

interface ToastContainerProps {
  toasts: Toast[];
  onRemoveToast: (id: string) => void;
}

export const ToastContainer = memo(function ToastContainer({
  toasts,
  onRemoveToast,
}: ToastContainerProps) {
  if (toasts.length === 0) return null;

  const content = (
    <div className="fixed bottom-10 right-6 lg:right-6 pointer-events-none z-[100010]">
      <div className="pointer-events-auto space-y-2">
        {toasts.map(toast => (
          <ToastNotification key={toast.id} toast={toast} onClose={() => onRemoveToast(toast.id)} />
        ))}
      </div>
    </div>
  );

  return ReactDOM.createPortal(content, document.body);
});
