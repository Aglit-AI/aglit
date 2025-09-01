import React from 'react';
import ReactDOM from 'react-dom';

interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl';
  showCloseButton?: boolean;
}

export function Dialog({
  isOpen,
  onClose,
  title,
  children,
  maxWidth = 'md',
  showCloseButton = true
}: DialogProps) {
  // Handle escape key
  React.useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    if (isOpen) {
      document.addEventListener('keydown', handleEscape);
      // Prevent body scroll
      document.body.style.overflow = 'hidden';
    }

    return () => {
      document.removeEventListener('keydown', handleEscape);
      document.body.style.overflow = 'unset';
    };
  }, [isOpen, onClose]);

  const maxWidthClass = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl'
  }[maxWidth];

  if (!isOpen) return null;

  const dialogContent = (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4"
      onClick={(e) => {
        // Close on backdrop click
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className={`bg-white dark:bg-dark-surface-200 rounded-lg shadow-xl ${maxWidthClass} w-full`}>
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-warm-200 dark:border-dark-surface-400">
          <h2 className="text-base font-semibold text-warm-900 dark:text-dark-bg-800">
            {title}
          </h2>
          {showCloseButton && (
            <button
              onClick={onClose}
              className="p-1 text-warm-500 hover:text-warm-700 dark:text-dark-surface-500 dark:hover:text-dark-surface-300 transition-colors"
              aria-label="Close dialog"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M12 4L4 12M4 4l8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>
          )}
        </div>

        {/* Content */}
        <div className="px-6 py-4">
          {children}
        </div>
      </div>
    </div>
  );

  // Render in a portal to ensure it's always on top
  return ReactDOM.createPortal(dialogContent, document.body);
}

// Convenience components for common dialog types
interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  variant?: 'danger' | 'primary';
}

export function ConfirmDialog({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  variant = 'primary'
}: ConfirmDialogProps) {
  const handleConfirm = () => {
    onConfirm();
    onClose();
  };

  const confirmButtonClass = variant === 'danger'
    ? 'px-4 py-2 text-sm bg-red-600 hover:bg-red-700 text-white rounded-md transition'
    : 'px-4 py-2 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded-md transition';

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={title} showCloseButton={false}>
      <p className="text-sm text-warm-700 dark:text-dark-surface-300 mb-4 leading-relaxed">
        {message}
      </p>
      <div className="flex gap-3 justify-end">
        <button
          onClick={onClose}
          className="px-4 py-2 text-sm text-warm-700 dark:text-dark-surface-300 hover:bg-warm-100 dark:hover:bg-dark-surface-300 rounded-md transition"
        >
          {cancelText}
        </button>
        <button
          onClick={handleConfirm}
          className={confirmButtonClass}
        >
          {confirmText}
        </button>
      </div>
    </Dialog>
  );
}