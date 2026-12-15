import { useEscapeToClose } from '../hooks/useEscapeToClose';
import { useTypedTranslation } from '../i18n';

import React, { createContext, memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import { ArrowLeft, Sparkles, X } from 'lucide-react';

import {
  RESPONSIVE_OVERLAY_BACKDROP_CLASS,
  ResponsiveOverlayGrabber,
  ResponsiveOverlaySurface,
} from './ResponsiveOverlay';

import { OverlayLayerContext } from './overlayLayer';
import { matchRemoteRoute } from '../config/remote-route-paths';
import { isMobileLayoutViewport } from '../constants/responsiveLayout';

type DialogVariant = 'default' | 'chromeless' | 'floating-window';

type DialogLayoutContextValue = {
  isCompact: boolean;
  isMobilePage: boolean;
  isMobileSheet: boolean;
};

const DialogLayoutContext = createContext<DialogLayoutContextValue>({
  isCompact: false,
  isMobilePage: false,
  isMobileSheet: false,
});
const DIALOG_FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
function dialogFocusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE))
    .filter(element => element.getClientRects().length > 0 && !element.closest('[inert]'));
}
// Only the modal dialog painted on top keeps Tab inside itself; nested dialogs take over.
function isTopModalDialog(root: HTMLElement): boolean {
  let top: HTMLElement | null = null, topZ = -Infinity;
  document.querySelectorAll<HTMLElement>('[data-dialog-root="true"][data-dialog-modal="true"]').forEach(candidate => {
    const z = Number(candidate.style.zIndex) || 0;
    if (z >= topZ) { top = candidate; topZ = z; }
  });
  return top === root;
}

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
  portalContainer?: Element;
  isOpen: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  description?: string;
  showHeaderIcon?: boolean;
  headerIcon?: React.ReactNode;
  onHeaderBack?: () => void;
  headerBackLabel?: string;
  children: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl' | '6xl' | '7xl';
  showCloseButton?: boolean;
  className?: string;
  headerContent?: React.ReactNode | null;
  headerExtra?: React.ReactNode;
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
  /** Keep the background interactive for tool approval previews. */
  allowBackgroundInteraction?: boolean;
  /**
   * At the phone layout, open as a bottom sheet instead of a full page with a back
   * button: the strip above the sheet stays visible, and tapping it closes the dialog.
   */
  sheetOnCompact?: boolean;
  /** Fill the viewport at every breakpoint. */
  fullScreen?: boolean;
  /** Native utility windows use a dialog header rather than mobile Back navigation. */
  compactNavigation?: boolean;
}

export const Dialog = memo(function Dialog({
  isOpen,
  onClose,
  portalContainer,
  title,
  description,
  showHeaderIcon = true,
  headerIcon,
  onHeaderBack,
  headerBackLabel,
  children,
  maxWidth = 'sm',
  showCloseButton = true,
  className,
  headerContent,
  headerExtra,
  variant = 'default',
  overlayClassName,
  contentClassName,
  overlayPaddingClassName,
  zIndex = 100002,
  topOffset,
  footer,
  footerClassName,
  contentScrollable = true,
  allowBackgroundInteraction = false,
  sheetOnCompact = true,
  fullScreen = false,
  compactNavigation = true,
}: DialogProps) {
  const { t } = useTypedTranslation();
  const parentZIndex = useContext(OverlayLayerContext);
  const resolvedZIndex = Math.max(zIndex, parentZIndex + 1);
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window === 'undefined' ? 1440 : window.visualViewport?.width ?? window.innerWidth,
    height: typeof window === 'undefined' ? 900 : window.visualViewport?.height ?? window.innerHeight,
    top: typeof window === 'undefined' ? 0 : window.visualViewport?.offsetTop ?? 0,
    left: typeof window === 'undefined' ? 0 : window.visualViewport?.offsetLeft ?? 0,
  }));
  // Stay mounted briefly after closing so the dialog can animate out.
  const [present, setPresent] = useState(isOpen);
  const [closing, setClosing] = useState(false);
  // Dragging a phone sheet down by its top bar: past a short distance or a quick flick, it closes.
  const [sheetDrag, setSheetDragState] = useState<{ pointerId: number; startY: number; dy: number; startedAt: number } | null>(null);
  // Pointer events can arrive faster than renders; the handlers read the live drag from here.
  const sheetDragRef = useRef<typeof sheetDrag>(null);
  const setSheetDrag = (value: typeof sheetDrag) => { sheetDragRef.current = value; setSheetDragState(value); };
  useEffect(() => {
    if (isOpen) {
      setPresent(true);
      setClosing(false);
      return;
    }
    if (!present) return;
    if (typeof window === 'undefined' ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setPresent(false);
      return;
    }
    setClosing(true);
    const timer = window.setTimeout(() => {
      setPresent(false);
      setClosing(false);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [isOpen, present]);

  // Prevent body scroll while dialog is open
  useEffect(() => {
    if (allowBackgroundInteraction || isMobileWebViewEmbed()) {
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
  }, [isOpen, allowBackgroundInteraction]);

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') {
      return;
    }

    const updateViewportSize = () => {
      const visualViewport = window.visualViewport;
      setViewportSize({
        width: visualViewport?.width ?? window.innerWidth,
        height: visualViewport?.height ?? window.innerHeight,
        top: visualViewport?.offsetTop ?? 0,
        left: visualViewport?.offsetLeft ?? 0,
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
  // Use the app phone-layout breakpoint for the shared mobile drawer.
  const isNarrow = isMobileLayoutViewport({ innerWidth: viewportSize.width, innerHeight: viewportSize.height });
  const mobileSheet = sheetOnCompact && !fullScreen && isNarrow;
  const mobilePage = !mobileSheet && isNarrow && compactNavigation;
  const compactFullscreen = fullScreen || mobilePage;
  // Phone sheet motion: it slides up on open, follows the finger while dragged, and
  // slides down from wherever it is on close. Reduced motion skips the movement.
  const reduceMotion = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const [sheetShown, setSheetShown] = useState(false);
  useEffect(() => {
    if (!mobileSheet || !isOpen) { setSheetShown(false); return; }
    const frame = window.requestAnimationFrame(() => setSheetShown(true));
    return () => window.cancelAnimationFrame(frame);
  }, [mobileSheet, isOpen]);
  // Ask the parent first. Only an accepted close (isOpen=false) animates out.
  // Busy/guarded parents can leave the dialog visible without a stranded backdrop.
  const sheetRoot = useRef<HTMLDivElement>(null);
  const sheetDepth = useEscapeToClose(isOpen && present, onClose, resolvedZIndex,
    mobileSheet && !allowBackgroundInteraction ? sheetRoot : undefined);
  const visibleDepth = Math.min(sheetDepth, 2);
  // Keyboard focus: a modal dialog takes focus when it opens, keeps Tab inside itself
  // while it is the top dialog, and hands focus back to whatever opened it on close.
  const focusReturn = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (isOpen && !wasOpen.current && typeof document !== 'undefined') {
    focusReturn.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  wasOpen.current = isOpen;
  useEffect(() => {
    if (!isOpen || !present || allowBackgroundInteraction) return;
    const root = sheetRoot.current;
    const surface = root?.querySelector<HTMLElement>('[role="dialog"]');
    if (!root || !surface) return;
    // An autofocused field inside the dialog keeps priority.
    if (!root.contains(document.activeElement)) surface.focus({ preventScroll: true });
    const keepTabInside = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (!isTopModalDialog(root)) return;
      const active = document.activeElement as HTMLElement | null;
      const inside = Boolean(active && root.contains(active));
      // Menus and non-modal panels opened from the dialog manage their own focus.
      if (!inside && active?.closest('[role="dialog"],[role="menu"],[role="listbox"]')) return;
      const items = dialogFocusables(root);
      const index = inside && active ? items.indexOf(active) : -1;
      // Between the first and last control the browser's own Tab order applies.
      if (index !== -1 && index !== (event.shiftKey ? 0 : items.length - 1)) return;
      event.preventDefault();
      (items.length === 0 ? surface : items[event.shiftKey ? items.length - 1 : 0]).focus({ preventScroll: items.length === 0 });
    };
    document.addEventListener('keydown', keepTabInside);
    return () => {
      document.removeEventListener('keydown', keepTabInside);
      const active = document.activeElement;
      const opener = focusReturn.current;
      if (opener?.isConnected && (!active || active === document.body || root.contains(active))) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [isOpen, present, allowBackgroundInteraction]);
  const sheetHeight = Math.min(viewportSize.height * 0.92, Math.max(320, viewportSize.height - 12));
  const sheetHidden = !reduceMotion && (!sheetShown || closing);
  const sheetMotion: React.CSSProperties = !mobileSheet ? {} : {
    transform: sheetDrag ? `translateY(${sheetDrag.dy}px)` : sheetHidden ? 'translateY(100%)' : `translateY(-${visibleDepth * 6}px) scaleX(${1 - visibleDepth * 0.035})`,
    transition: sheetDrag || reduceMotion ? 'none'
      : closing ? 'transform 180ms cubic-bezier(0.4, 0, 1, 1)'
        : 'transform 360ms cubic-bezier(0.32, 0.72, 0, 1)',
  };
  // The backdrop lightens as the sheet is dragged down.
  const sheetBackdrop = mobileSheet && sheetDrag
    ? { backgroundColor: `rgb(0 0 0 / ${(0.45 * Math.max(0, 1 - sheetDrag.dy / sheetHeight)).toFixed(3)})` }
    : {};
  const dialogLayoutContextValue = useMemo<DialogLayoutContextValue>(
    () => ({ isCompact, isMobilePage: mobilePage, isMobileSheet: mobileSheet }),
    [isCompact, mobilePage, mobileSheet]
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

  if (!present) return null;

  const closeButton = showCloseButton ? (
    <button
      type="button"
      onClick={onClose}
      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] text-[var(--aglit-color-text)] transition hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 pointer-events-auto"
      aria-label={t('dialogs.closeDialog')}
      title={t('dialogs.closeDialog')}
    >
      <X className={mobileSheet ? 'h-[18px] w-[18px]' : 'h-4 w-4'} />
    </button>
  ) : null;

  const renderHeader = mobilePage ? (
    headerContent !== undefined ? (
      headerContent
    ) : description ? (
      <p className="px-4 py-3 text-sm text-neutral-600">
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
      className={`flex flex-shrink-0 items-center justify-between bg-transparent px-4 sm:px-6 ${
        mobileSheet ? 'pb-3 pt-2' : 'py-4 sm:py-5'
      }`}
    >
      <div className="flex min-w-0 items-center gap-3">
        {onHeaderBack ? (
          <button type="button" onClick={onHeaderBack} aria-label={headerBackLabel ?? 'Back'} title={headerBackLabel ?? 'Back'}
            className="inline-flex h-10 w-10 flex-none items-center justify-center rounded-xl border border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100">
            <ArrowLeft className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
        ) : showHeaderIcon ? (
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
      <div className="flex shrink-0 items-center gap-2">{headerExtra}{closeButton}</div>
    </div>
  ) : null;

  const containerBaseClasses =
    mobileSheet || variant === 'default'
      ? ''
      : variant === 'floating-window'
        ? 'aglit-dialog bg-white text-neutral-950 border-2 border-neutral-200 rounded-xl shadow-[0_25px_80px_rgba(15,23,42,0.24)]'
        : 'aglit-dialog-chromeless bg-transparent border-none shadow-none rounded-none';

  const overlayBaseClasses =
    mobileSheet || variant === 'default'
      ? RESPONSIVE_OVERLAY_BACKDROP_CLASS
      : variant === 'floating-window'
        ? 'bg-black/40 backdrop-blur-none'
        : 'bg-black/20 backdrop-blur-none';

  const overlayPadding =
    overlayPaddingClassName ??
    'px-2 sm:px-4 pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)]';

  const dialogContent = (
    <DialogLayoutContext.Provider value={dialogLayoutContextValue}>
      <div
        ref={sheetRoot}
        data-dialog-root="true"
        data-dialog-modal={!allowBackgroundInteraction && !closing ? 'true' : undefined}
        inert={sheetDepth > 0 || undefined}
        data-motion-state={closing ? 'closed' : 'open'}
        className={`fixed inset-0 ${mobilePage ? 'aglit-dialog-mobile-page aglit-motion-page bg-white' : `aglit-motion-fade ${overlayBaseClasses}`} ${overlayClassName ?? ''}`}
        style={{
          pointerEvents: closing || allowBackgroundInteraction ? 'none' : undefined,
          zIndex: resolvedZIndex,
          backgroundColor: mobilePage ? 'var(--aglit-color-surface)' : undefined,
          ...sheetBackdrop,
          ...((mobilePage || mobileSheet) && {
            top: viewportSize.top,
            left: viewportSize.left,
            width: viewportSize.width,
            height: viewportSize.height,
            right: 'auto',
            bottom: 'auto',
          }),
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
                ? 'items-end px-0 pt-[calc(var(--aglit-native-safe-area-top,env(safe-area-inset-top))+0.75rem)]'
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
            unstyled={!mobileSheet && variant !== 'default'}
            className={`relative w-full flex flex-col overflow-hidden ${mobilePage || mobileSheet ? '' : compactFullscreen ? 'aglit-motion-page' : 'aglit-motion-dialog'} ${containerBaseClasses} ${mobilePage ? '!rounded-none !border-0 !shadow-none !ring-0 bg-white' : ''} ${
              compactFullscreen
                ? 'h-full max-w-none rounded-none'
                : mobileSheet
                  ? 'max-w-none rounded-b-none rounded-t-[28px] border-b-0'
                  : maxWidthClass
            } ${className || ''} ${mobileSheet ? '!mt-0 !self-end' : ''} pointer-events-auto focus:outline-none`.trim()}
            style={{
              // A phone sheet always reaches up to the strip at the top, like a drawer.
              height: mobilePage ? viewportSize.height
                : mobileSheet ? `min(92dvh, calc(${viewportSize.height}px - var(--aglit-native-safe-area-top, env(safe-area-inset-top)) - 0.75rem))` : undefined,
              ...sheetMotion,
              maxHeight: mobilePage
                ? viewportSize.height
                : compactFullscreen
                ? '100%'
                : mobileSheet
                  ? `min(92dvh, calc(${viewportSize.height}px - var(--aglit-native-safe-area-top, env(safe-area-inset-top)) - 0.75rem))`
                  : topOffset
                    ? `calc(96vh - ${topOffset})`
                    : '96vh',
            }}
            data-dialog-layout={
              compactFullscreen ? 'compact-fullscreen' : mobileSheet ? 'mobile-sheet' : 'modal'
            }
            role="dialog"
            aria-label={typeof title === 'string' ? title : undefined}
            tabIndex={-1}
            data-appearance-surface={!mobileSheet && variant === 'chromeless' ? undefined : 'dialog'}
            aria-modal={!allowBackgroundInteraction}
            onClick={e => e.stopPropagation()}
            onClickCapture={event => {
              if (navigatesAwayFromDialog(event, isCompact || mobilePage)) onClose();
            }}
          >
            {mobileSheet ? (
              <div
                className="flex-none cursor-grab touch-none select-none active:cursor-grabbing"
                data-sheet-drag-handle="true"
                onPointerDown={event => {
                  if (event.button !== 0 || (event.target as Element).closest('button, a, input, select, textarea')) return;
                  try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* capture is best effort */ }
                  setSheetDrag({ pointerId: event.pointerId, startY: event.clientY, dy: 0, startedAt: Date.now() });
                }}
                onPointerMove={event => {
                  const drag = sheetDragRef.current;
                  if (!drag || drag.pointerId !== event.pointerId) return;
                  setSheetDrag({ ...drag, dy: Math.max(0, event.clientY - drag.startY) });
                }}
                onPointerUp={event => {
                  const drag = sheetDragRef.current;
                  if (!drag || drag.pointerId !== event.pointerId) return;
                  setSheetDrag(null);
                  const speed = drag.dy / Math.max(1, Date.now() - drag.startedAt);
                  if (drag.dy > 96 || (drag.dy > 24 && speed > 0.6)) { onClose(); }
                }}
                onPointerCancel={() => setSheetDrag(null)}
                onClick={event => { if (sheetDrag) event.preventDefault(); }}
              >
                <ResponsiveOverlayGrabber />
                {renderHeader}
              </div>
            ) : null}
            {mobilePage ? (
              <div
                className="flex flex-none items-center gap-3 bg-white px-3 pb-3"
                style={{
                  paddingTop:
                    'calc(var(--aglit-native-safe-area-top, env(safe-area-inset-top)) + 0.75rem)',
                }}
              >
                <button
                  type="button"
                  onClick={onHeaderBack ?? onClose}
                  className="inline-flex h-10 w-10 flex-none items-center justify-center rounded-full text-neutral-800 hover:bg-neutral-100"
                  aria-label={headerBackLabel ?? 'Back'}
                >
                  <ArrowLeft className="h-5 w-5" />
                </button>
                <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-neutral-950">
                  {title || 'Back'}
                </h2>
                {headerExtra}
              </div>
            ) : null}
            {/* Header */}
            {mobileSheet ? null : renderHeader}
            {!mobilePage && !renderHeader && closeButton ? (
              <div className="absolute top-3 right-3 z-10">{closeButton}</div>
            ) : null}

            {/* Content */}
            <div
              className={`${contentScrollable ? 'overflow-y-auto overscroll-contain' : 'overflow-hidden'} flex-1 min-h-0 ${
                contentClassName ?? 'px-4 py-4 sm:px-6 sm:py-6'
              }`.trim()}
              style={
                mobilePage || mobileSheet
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
                className={`flex-shrink-0 border-t border-neutral-200 bg-transparent ${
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
  return ReactDOM.createPortal(
    <OverlayLayerContext.Provider value={resolvedZIndex}>{dialogContent}</OverlayLayerContext.Provider>,
    portalContainer ?? document.body
  );
});

/**
 * In-app navigation from a dialog reveals its destination, so the dialog closes:
 * chat links on every layout, and any same-origin link on one-screen (compact) layouts.
 */
const navigatesAwayFromDialog = (event: React.MouseEvent, compact: boolean): boolean => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!anchor || anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return false;
  let url: URL;
  try { url = new URL(anchor.href, window.location.href); } catch { return false; }
  if (url.origin !== window.location.origin || url.searchParams.has('settings')) return false;
  if (url.pathname === window.location.pathname && url.search === window.location.search) return false;
  return compact || matchRemoteRoute(url.pathname, url.search)?.page === 'chat';
};

// Convenience components for common dialog types
interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: React.ReactNode;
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
    'group inline-flex items-center justify-center gap-2 rounded-lg px-6 py-3 text-sm font-semibold text-white transition-colors ' +
    (variant === 'danger' ? 'bg-red-600 hover:bg-red-700' : 'bg-neutral-950 hover:bg-neutral-800');

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title={title} showCloseButton={true}>
      <p className="text-sm text-neutral-600 mb-6 leading-relaxed">{message}</p>
      <div className="flex gap-3 justify-end pt-4 border-t border-neutral-200">
        <button
          type="button"
          onClick={onClose}
          className="px-6 py-3 rounded-lg border border-neutral-200 bg-white text-sm font-medium text-neutral-950 hover:bg-neutral-50 transition-colors"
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
