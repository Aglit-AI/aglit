import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { useTypedTranslation } from '@/i18n';

import React, { createContext, memo, useContext, useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom';

import { Sparkles, X } from 'lucide-react';

type DialogVariant = 'default' | 'chromeless' | 'floating-window';

type DialogLayoutContextValue = {
  isCompact: boolean;
};

const liquidGlassTextClassName = 'aglit-liquid-glass-text';

const DialogLayoutContext = createContext<DialogLayoutContextValue>({ isCompact: false });

export function useDialogLayout(): DialogLayoutContextValue {
  return useContext(DialogLayoutContext);
}

const isMobileWebViewEmbed = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const mobileWindow = window as Window & {
    ReactNativeWebView?: unknown;
    __AGLIT_MOBILE_CLIENT__?: boolean;
  };
  return mobileWindow.__AGLIT_MOBILE_CLIENT__ === true || Boolean(mobileWindow.ReactNativeWebView);
};

interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  showHeaderIcon?: boolean;
  headerIcon?: React.ReactNode;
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
  /** Offset from top of viewport (e.g., to position below a header). Use CSS value like '64px' or '4rem' */
  topOffset?: string;
  /** Optional fixed footer rendered below the scrollable content area. */
  footer?: React.ReactNode;
  /** Class overrides for the footer wrapper. */
  footerClassName?: string;
  /** Whether the content area should scroll vertically. */
  contentScrollable?: boolean;
  /** Expand to the full viewport in compact/mobile layouts. */
  fullScreenOnCompact?: boolean;
}

export const Dialog = memo(function Dialog({
  isOpen,
  onClose,
  title,
  description,
  showHeaderIcon = true,
  headerIcon,
  children,
  maxWidth = 'sm',
  showCloseButton = true,
  className,
  headerContent,
  variant = 'default',
  overlayClassName,
  contentClassName,
  overlayPaddingClassName,
  zIndex = 100002,
  topOffset,
  footer,
  footerClassName,
  contentScrollable = true,
  fullScreenOnCompact = false,
}: DialogProps) {
  const { t } = useTypedTranslation();
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window === 'undefined' ? 1440 : window.innerWidth,
    height: typeof window === 'undefined' ? 900 : window.innerHeight,
  }));
  useEscapeToClose(isOpen, onClose, zIndex);

  // Prevent body scroll while dialog is open
  useEffect(() => {
    if (isMobileWebViewEmbed()) {
      return;
    }
    if (!isOpen) {
      document.body.style.overflow = 'unset';
      return;
    }

    document.body.style.overflow = 'hidden';

    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') {
      return;
    }

    const updateViewportSize = () => {
      setViewportSize({
        width: window.innerWidth,
        height: window.innerHeight,
      });
    };

    updateViewportSize();
    window.addEventListener('resize', updateViewportSize);
    return () => window.removeEventListener('resize', updateViewportSize);
  }, [isOpen]);

  const isCompact = viewportSize.width < 980 || viewportSize.height < 760;
  const dialogLayoutContextValue = useMemo<DialogLayoutContextValue>(
    () => ({ isCompact }),
    [isCompact]
  );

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

  const closeButton = showCloseButton ? (
    <button
      type="button"
      onClick={onClose}
      className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-600 transition hover:bg-neutral-50 hover:text-neutral-950 pointer-events-auto"
      aria-label={t('dialogs.closeDialog')}
    >
      <X className="h-4 w-4" />
    </button>
  ) : null;

  const renderHeader =
    headerContent !== undefined ? (
      headerContent ? (
        <div className="relative">
          {headerContent}
          {closeButton ? <div className="absolute top-3 right-3 z-10">{closeButton}</div> : null}
        </div>
      ) : null
    ) : title ? (
      <div className="flex flex-shrink-0 items-center justify-between border-b border-neutral-200 bg-white px-4 py-4 sm:px-6 sm:py-5">
        <div className="flex items-center gap-3">
          {showHeaderIcon ? (
            <span className="inline-flex h-10 w-10 flex-none items-center justify-center rounded-xl border border-neutral-200 bg-neutral-50 text-neutral-700">
              {headerIcon ?? <Sparkles className="h-[18px] w-[18px]" />}
            </span>
          ) : null}
          <div className="flex flex-col gap-1">
            <h2
              className={`${liquidGlassTextClassName} text-sm sm:text-lg font-semibold leading-tight text-neutral-950`}
            >
              {title}
            </h2>
            {description ? (
              <p
                className={`${liquidGlassTextClassName} text-xs sm:text-sm text-neutral-600 leading-relaxed`}
              >
                {description}
              </p>
            ) : null}
          </div>
        </div>
        {closeButton}
      </div>
    ) : null;

  const containerBaseClasses =
    variant === 'default'
      ? 'overflow-hidden rounded-[28px] border border-neutral-200 bg-white text-neutral-950 shadow-[0_28px_84px_-38px_rgba(15,23,42,0.35)]'
      : variant === 'floating-window'
        ? 'bg-white text-neutral-950 border-2 border-neutral-200 rounded-xl shadow-[0_25px_80px_rgba(15,23,42,0.24)]'
        : 'bg-transparent border-none shadow-none rounded-none';

  const overlayBaseClasses =
    variant === 'default'
      ? 'bg-black/80 backdrop-blur-sm'
      : variant === 'floating-window'
        ? 'bg-black/40 backdrop-blur-none'
        : 'bg-transparent backdrop-blur-none';

  const overlayPadding =
    overlayPaddingClassName ??
    'px-2 sm:px-4 pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)]';

  // Native WebViews should behave like a mobile app, not a desktop window
  // squeezed into a phone viewport. Keep the explicit opt-in for compact web
  // layouts while making dialogs edge-to-edge by default in the mobile shell.
  const compactFullscreen = isCompact && (fullScreenOnCompact || isMobileWebViewEmbed());
  const dialogContent = (
    <DialogLayoutContext.Provider value={dialogLayoutContextValue}>
      <div
        data-dialog-root="true"
        className={`fixed inset-0 animate-fade-in-up ${overlayBaseClasses} ${overlayClassName ?? ''}`}
        style={{ zIndex }}
      >
        {/* Inner container for positioning content with topOffset */}
        <div
          className={`absolute inset-0 flex items-center justify-center ${
            compactFullscreen ? 'p-0' : overlayPadding
          }`}
          style={{ top: topOffset ?? 0 }}
        >
          <div
            className={`relative w-full flex flex-col overflow-hidden ${containerBaseClasses} ${
              compactFullscreen ? 'h-[100dvh] max-w-none rounded-none' : maxWidthClass
            } ${className || ''} pointer-events-auto`.trim()}
            style={{
              maxHeight: compactFullscreen
                ? '100dvh'
                : topOffset
                  ? `calc(96vh - ${topOffset})`
                  : '96vh',
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            {renderHeader}
            {!renderHeader && closeButton ? (
              <div className="absolute top-3 right-3 z-10">{closeButton}</div>
            ) : null}

            {/* Content */}
            <div
              className={`${contentScrollable ? 'overflow-y-auto' : 'overflow-hidden'} flex-1 min-h-0 ${
                contentClassName ?? 'px-4 py-4 sm:px-6 sm:py-6'
              }`.trim()}
            >
              {children}
            </div>
            {footer ? (
              <div
                className={`flex-shrink-0 border-t border-neutral-200 bg-white ${
                  footerClassName ?? ''
                }`.trim()}
              >
                {footer}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </DialogLayoutContext.Provider>
  );

  // Render in a portal to ensure it's always on top
  return ReactDOM.createPortal(dialogContent, document.body);
});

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

export const ConfirmDialog = memo(function ConfirmDialog({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmText,
  cancelText,
  variant = 'primary',
}: ConfirmDialogProps) {
  const { t } = useTypedTranslation();
  const resolvedConfirmText = confirmText ?? t('common.action.confirm');
  const resolvedCancelText = cancelText ?? t('common.action.cancel');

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
          {resolvedCancelText}
        </button>
        <button type="button" onClick={handleConfirm} className={confirmButtonClass}>
          {variant === 'danger' && (
            <Sparkles className="h-4 w-4 group-hover:rotate-[360deg] transition-all duration-500" />
          )}
          <span>{resolvedConfirmText}</span>
        </button>
      </div>
    </Dialog>
  );
});
