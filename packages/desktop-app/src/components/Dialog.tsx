import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { useTypedTranslation } from '@/i18n';

import React, { createContext, memo, useContext, useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom';

import { ArrowLeft, Sparkles, X } from 'lucide-react';

import {
  RESPONSIVE_OVERLAY_BACKDROP_CLASS,
  ResponsiveOverlayGrabber,
  ResponsiveOverlaySurface,
} from './ResponsiveOverlay';

import { OverlayLayerContext } from './overlayLayer';

type DialogVariant = 'default' | 'chromeless' | 'floating-window';

type DialogLayoutContextValue = {
  isCompact: boolean;
  isMobilePage: boolean;
};

const DialogLayoutContext = createContext<DialogLayoutContextValue>({
  isCompact: false,
  isMobilePage: false,
});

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
  const parentZIndex = useContext(OverlayLayerContext);
  const resolvedZIndex = Math.max(zIndex, parentZIndex + 1);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window === 'undefined' ? 1440 : window.innerWidth,
    height: typeof window === 'undefined' ? 900 : window.innerHeight,
  }));
  useEscapeToClose(isOpen, onClose, resolvedZIndex);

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
      const visualViewport = window.visualViewport;
      setViewportSize({
        width: visualViewport?.width ?? window.innerWidth,
        height: visualViewport?.height ?? window.innerHeight,
      });
    };

    updateViewportSize();
    window.addEventListener('resize', updateViewportSize);
    window.visualViewport?.addEventListener('resize', updateViewportSize);
    window.visualViewport?.addEventListener('scroll', updateViewportSize);
    return () => {
      window.removeEventListener('resize', updateViewportSize);
      window.visualViewport?.removeEventListener('resize', updateViewportSize);
      window.visualViewport?.removeEventListener('scroll', updateViewportSize);
    };
  }, [isOpen]);

  const isCompact = viewportSize.width < 980 || viewportSize.height < 760;
  const isNarrow = viewportSize.width < 640;
  const mobileEmbed = isMobileWebViewEmbed();
  const mobilePage = isNarrow || mobileEmbed;
  const compactFullscreen = mobilePage || (isCompact && fullScreenOnCompact);
  const mobileSheet = false;
  const dialogLayoutContextValue = useMemo<DialogLayoutContextValue>(
    () => ({ isCompact, isMobilePage: mobilePage }),
    [isCompact, mobilePage]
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
      className={`inline-flex items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-600 transition hover:bg-neutral-50 hover:text-neutral-950 pointer-events-auto ${
        mobileSheet ? 'h-10 w-10' : 'h-8 w-8'
      }`}
      aria-label={t('dialogs.closeDialog')}
    >
      <X className={mobileSheet ? 'h-[18px] w-[18px]' : 'h-4 w-4'} />
    </button>
  ) : null;

  const renderHeader = mobilePage ? (
    headerContent !== undefined ? (
      headerContent
    ) : description ? (
      <p className="border-b border-neutral-200 px-4 py-3 text-sm text-neutral-600">
        {description}
      </p>
    ) : null
  ) : headerContent !== undefined ? (
    headerContent ? (
      <div className="relative">
        {headerContent}
        {closeButton ? <div className="absolute top-3 right-3 z-10">{closeButton}</div> : null}
      </div>
    ) : null
  ) : title ? (
    <div
      className={`flex flex-shrink-0 items-center justify-between border-b border-neutral-200 bg-white px-4 sm:px-6 ${
        mobileSheet ? 'pb-3 pt-2' : 'py-4 sm:py-5'
      }`}
    >
      <div className="flex min-w-0 items-center gap-3">
        {showHeaderIcon ? (
          <span
            className={`inline-flex flex-none items-center justify-center rounded-xl border border-neutral-200 bg-neutral-50 text-neutral-700 ${
              mobileSheet ? 'h-9 w-9' : 'h-10 w-10'
            }`}
          >
            {headerIcon ?? <Sparkles className="h-[18px] w-[18px]" />}
          </span>
        ) : null}
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="break-words text-base sm:text-lg font-semibold leading-tight text-neutral-950">
            {title}
          </h2>
          {description ? (
            <p className="text-xs sm:text-sm text-neutral-600 leading-relaxed">{description}</p>
          ) : null}
        </div>
      </div>
      {closeButton}
    </div>
  ) : null;

  const containerBaseClasses =
    variant === 'default'
      ? ''
      : variant === 'floating-window'
        ? 'bg-white text-neutral-950 border-2 border-neutral-200 rounded-xl shadow-[0_25px_80px_rgba(15,23,42,0.24)]'
        : 'bg-transparent border-none shadow-none rounded-none';

  const overlayBaseClasses =
    variant === 'default'
      ? RESPONSIVE_OVERLAY_BACKDROP_CLASS
      : variant === 'floating-window'
        ? 'bg-black/40 backdrop-blur-none'
        : 'bg-transparent backdrop-blur-none';

  const overlayPadding =
    overlayPaddingClassName ??
    'px-2 sm:px-4 pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)]';

  const dialogContent = (
    <DialogLayoutContext.Provider value={dialogLayoutContextValue}>
      <div
        data-dialog-root="true"
        className={`fixed inset-0 ${mobilePage ? 'bg-white' : `animate-fade-in-up ${overlayBaseClasses}`} ${overlayClassName ?? ''}`}
        style={{
          zIndex: resolvedZIndex,
          backgroundColor: mobilePage ? '#ffffff' : undefined,
        }}
        // Keep gesture completion events available to document-level listeners
        // (canvas drawing, text editing, drag handles). Clicks remain isolated.
        onPointerDown={event => event.stopPropagation()}
        onTouchStart={event => event.stopPropagation()}
        onClick={event => {
          event.stopPropagation();
          onClose();
        }}
      >
        {/* Inner container for positioning content with topOffset */}
        <div
          className={`absolute inset-0 flex justify-center ${
            mobilePage
              ? 'items-stretch p-0'
              : mobileSheet
                ? 'items-end px-0 pt-[calc(env(safe-area-inset-top)+0.75rem)]'
                : `items-center ${
                    compactFullscreen
                      ? 'px-0 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]'
                      : overlayPadding
                  }`
          }`}
          style={{ top: mobilePage || mobileSheet ? 0 : (topOffset ?? 0) }}
        >
          <ResponsiveOverlaySurface
            mobileSheet={mobileSheet}
            unstyled={variant !== 'default'}
            className={`relative w-full flex flex-col overflow-hidden ${containerBaseClasses} ${mobilePage ? '!h-[100dvh] !max-h-[100dvh] !rounded-none !border-0 !shadow-none !ring-0 bg-white' : ''} ${
              compactFullscreen
                ? 'h-full max-w-none rounded-none'
                : mobileSheet
                  ? 'max-w-none rounded-b-none rounded-t-[28px] border-b-0'
                  : maxWidthClass
            } ${className || ''} pointer-events-auto`.trim()}
            style={{
              maxHeight: compactFullscreen
                ? '100%'
                : mobileSheet
                  ? `min(92dvh, ${Math.max(320, viewportSize.height - 12)}px)`
                  : topOffset
                    ? `calc(96vh - ${topOffset})`
                    : '96vh',
            }}
            data-dialog-layout={
              compactFullscreen ? 'compact-fullscreen' : mobileSheet ? 'mobile-sheet' : 'modal'
            }
            role="dialog"
            aria-modal="true"
            onClick={e => e.stopPropagation()}
          >
            {mobileSheet ? <ResponsiveOverlayGrabber /> : null}
            {mobilePage ? (
              <div
                className="flex flex-none items-center gap-3 border-b border-neutral-200 bg-white px-3 pb-3"
                style={{
                  paddingTop:
                    'calc(var(--aglit-native-safe-area-top, env(safe-area-inset-top)) + 0.75rem)',
                }}
              >
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex h-10 w-10 flex-none items-center justify-center rounded-full text-neutral-800 hover:bg-neutral-100"
                  aria-label="Back"
                >
                  <ArrowLeft className="h-5 w-5" />
                </button>
                <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-neutral-950">
                  {title || 'Back'}
                </h2>
              </div>
            ) : null}
            {/* Header */}
            {renderHeader}
            {!mobilePage && !renderHeader && closeButton ? (
              <div className="absolute top-3 right-3 z-10">{closeButton}</div>
            ) : null}

            {/* Content */}
            <div
              className={`${contentScrollable ? 'overflow-y-auto' : 'overflow-hidden'} flex-1 min-h-0 ${
                contentClassName ?? 'px-4 py-4 sm:px-6 sm:py-6'
              }`.trim()}
              style={
                mobilePage
                  ? {
                      paddingBottom:
                        'calc(1rem + var(--aglit-native-safe-area-bottom, env(safe-area-inset-bottom)))',
                    }
                  : undefined
              }
            >
              {children}
            </div>
            {footer ? (
              <div
                className={`flex-shrink-0 border-t border-neutral-200 bg-white ${
                  footerClassName ?? ''
                }`.trim()}
                style={{
                  paddingBottom:
                    mobilePage || mobileSheet ? 'env(safe-area-inset-bottom)' : undefined,
                }}
              >
                {footer}
              </div>
            ) : null}
          </ResponsiveOverlaySurface>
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
