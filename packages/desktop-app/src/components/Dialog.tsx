import React from 'react';
import ReactDOM from 'react-dom';

import { Sparkles, X } from 'lucide-react';

import { useDialogPortal } from '../contexts/DialogPortalContext';

type DialogVariant = 'default' | 'chromeless';

interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl' | '6xl' | '7xl';
  showCloseButton?: boolean;
  className?: string;
  headerContent?: React.ReactNode | null;
  variant?: DialogVariant;
  overlayClassName?: string;
  contentClassName?: string;
  overlayPaddingClassName?: string;
  zIndex?: number;
}

export function Dialog({
  isOpen,
  onClose,
  title,
  children,
  maxWidth = 'md',
  showCloseButton = true,
  className,
  headerContent,
  variant = 'default',
  overlayClassName,
  contentClassName,
  overlayPaddingClassName,
  zIndex = 100002,
}: DialogProps) {
  const { portalContainer } = useDialogPortal();
  const container = portalContainer || document.body;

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
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
    '3xl': 'max-w-3xl',
    '4xl': 'max-w-4xl',
    '5xl': 'max-w-5xl',
    '6xl': 'max-w-6xl',
    '7xl': 'max-w-7xl',
  }[maxWidth];

  if (!isOpen) return null;

  const renderHeader =
    headerContent !== undefined
      ? headerContent
      : title
        ? (
          <div className="flex items-center px-4 sm:px-8 py-4 sm:py-6 bg-gradient-to-r from-slate-900/95 to-slate-950/95 backdrop-blur-xl border-b border-blue-400/20 flex-shrink-0">
            <div className="flex items-center gap-3">
              <Sparkles className="h-5 w-5 sm:h-6 sm:w-6 text-cyan-300" />
              <h2 className="text-lg sm:text-2xl font-bold bg-gradient-to-r from-blue-300 to-cyan-300 bg-clip-text text-transparent">
                {title}
              </h2>
            </div>
          </div>
        )
        : null;

  const containerBaseClasses =
    variant === 'default'
      ? 'bg-gradient-to-br from-slate-900 to-slate-950 border border-blue-400/30 rounded-2xl shadow-[0_0_80px_rgba(59,130,246,0.3)]'
      : 'bg-transparent border-none shadow-none rounded-none';

  const overlayBaseClasses =
    variant === 'default'
      ? 'bg-black/80 backdrop-blur-sm'
      : 'bg-transparent backdrop-blur-none';

  const overlayPadding = overlayPaddingClassName ?? 'p-2 sm:p-4';

  const dialogContent = (
    <div
      className={`fixed inset-0 flex items-center justify-center ${overlayPadding} animate-fade-in-up ${overlayClassName ?? overlayBaseClasses}`}
      style={{ zIndex }}
    >
      {/* Close button floating on backdrop */}
      {showCloseButton && (
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 z-10 p-2 rounded-full bg-slate-800/90 hover:bg-slate-700/90 transition-colors duration-200 border border-slate-600/50"
          aria-label="Close dialog"
        >
          <X className="h-5 w-5 sm:h-6 sm:w-6 text-slate-300" />
        </button>
      )}

        <div
          className={`relative w-full max-h-[96vh] sm:max-h-[94vh] flex flex-col overflow-hidden ${containerBaseClasses} ${maxWidthClass} ${className || ''}`.trim()}
          onClick={e => e.stopPropagation()}
        >
          {/* Header */}
          {renderHeader}

          {/* Content */}
          <div
            className={`overflow-y-auto flex-1 min-h-0 ${contentClassName ?? 'px-4 sm:px-8 py-4 sm:py-6'}`.trim()}
          >
            {children}
          </div>
        </div>
      </div>
  );

  // Render in a portal to ensure it's always on top
  return ReactDOM.createPortal(dialogContent, container);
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
  variant = 'primary',
}: ConfirmDialogProps) {
  const handleConfirm = () => {
    onConfirm();
    onClose();
  };

  const confirmButtonClass =
    variant === 'danger'
      ? 'group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-red-600 via-red-500 to-rose-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(220,38,38,0.4)] hover:shadow-[0_0_60px_rgba(220,38,38,0.8)] hover:scale-105 transition-all duration-300 border border-red-400/40'
      : 'group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40';

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={title} showCloseButton={true}>
      <p className="text-sm text-blue-100/80 mb-6 leading-relaxed">{message}</p>
      <div className="flex gap-3 justify-end pt-4 border-t border-blue-400/20">
        <button
          type="button"
          onClick={onClose}
          className="px-6 py-3 rounded-lg border border-slate-600/60 text-slate-300 hover:bg-slate-800/50 transition-colors duration-300"
        >
          {cancelText}
        </button>
        <button type="button" onClick={handleConfirm} className={confirmButtonClass}>
          {variant === 'danger' && (
            <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
          )}
          <span>{confirmText}</span>
        </button>
      </div>
    </Dialog>
  );
}
