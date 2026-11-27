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
  const chromeClassName =
    'rounded-lg border border-[var(--aglit-color-border)] bg-black text-white shadow-[0_20px_48px_rgba(0,0,0,0.45)]';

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
        return <CheckCircle className="h-5 w-5 flex-shrink-0 text-white" />;
      case 'error':
        return <AlertCircle className="h-5 w-5 flex-shrink-0 text-white" />;
      case 'info':
        return <Info className="h-5 w-5 flex-shrink-0 text-white" />;
      default:
        return <CheckCircle className="h-5 w-5 flex-shrink-0 text-white" />;
    }
  };

  return (
    <div
      data-aglit-toast="true"
      className={`${chromeClassName} min-w-[300px] max-w-md p-4 transition-opacity duration-300 ${
        isVisible ? 'opacity-100' : 'opacity-0'
      }`}
      style={{ backgroundColor: '#000000', color: '#ffffff' }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 flex-1">
          {getIcon()}
          <p className="text-sm font-medium text-white">{toast.message}</p>
        </div>
        <button
          onClick={() => {
            setIsVisible(false);
            setTimeout(onClose, 300);
          }}
          className="flex-shrink-0 text-white/70 transition-opacity hover:text-white"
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
    // Sits above the chat composer row: a toast over the input takes the click meant for it.
    <div className="fixed bottom-28 right-6 lg:right-6 pointer-events-none z-[100010]">
      <div className="pointer-events-auto space-y-2">
        {toasts.map(toast => (
          <ToastNotification key={toast.id} toast={toast} onClose={() => onRemoveToast(toast.id)} />
        ))}
      </div>
    </div>
  );

  return ReactDOM.createPortal(content, document.body);
});
