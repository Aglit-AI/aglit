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
  // Hovering or focusing the toast pauses auto-dismiss so it can be read (WCAG 2.2.1).
  const [paused, setPaused] = useState(false);
  const chromeClassName =
    'rounded-lg border border-[var(--aglit-color-border)] bg-black text-white shadow-[0_20px_48px_rgba(0,0,0,0.45)]';

  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => {
      setIsVisible(false);
      setTimeout(onClose, 300); // Allow fade out animation
    }, toast.duration || 8000);

    return () => clearTimeout(timer);
  }, [toast.duration, onClose, paused]);

  const getIcon = () => {
    switch (toast.type) {
      case 'success':
        return <CheckCircle aria-hidden="true" className="h-5 w-5 flex-shrink-0 text-white" />;
      case 'error':
        return <AlertCircle aria-hidden="true" className="h-5 w-5 flex-shrink-0 text-white" />;
      case 'info':
        return <Info aria-hidden="true" className="h-5 w-5 flex-shrink-0 text-white" />;
      default:
        return <CheckCircle aria-hidden="true" className="h-5 w-5 flex-shrink-0 text-white" />;
    }
  };

  return (
    <div
      data-aglit-toast="true"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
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
          type="button"
          onClick={() => {
            setIsVisible(false);
            setTimeout(onClose, 300);
          }}
          className="-m-1 inline-flex min-h-6 min-w-6 flex-shrink-0 items-center justify-center rounded p-1 text-white/70 transition-opacity hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          aria-label={t('common.toast.closeNotification')}
        >
          <X aria-hidden="true" className="h-4 w-4" />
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
  // The live regions stay mounted while empty so screen readers announce toasts
  // added later; error toasts are assertive, everything else polite.
  const errorToasts = toasts.filter(toast => toast.type === 'error');
  const otherToasts = toasts.filter(toast => toast.type !== 'error');
  const content = (
    // Sits above the chat composer row: a toast over the input takes the click meant for it.
    <div className="fixed bottom-28 right-6 lg:right-6 pointer-events-none z-[100010]">
      <div role="alert" aria-live="assertive" className="pointer-events-auto space-y-2">
        {errorToasts.map(toast => (
          <ToastNotification key={toast.id} toast={toast} onClose={() => onRemoveToast(toast.id)} />
        ))}
      </div>
      <div
        role="status"
        aria-live="polite"
        className={`pointer-events-auto space-y-2 ${errorToasts.length > 0 && otherToasts.length > 0 ? 'mt-2' : ''}`}
      >
        {otherToasts.map(toast => (
          <ToastNotification key={toast.id} toast={toast} onClose={() => onRemoveToast(toast.id)} />
        ))}
      </div>
    </div>
  );

  return ReactDOM.createPortal(content, document.body);
});
