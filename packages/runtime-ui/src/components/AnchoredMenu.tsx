import { useEscapeToClose } from '../hooks/useEscapeToClose';

import {
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import ReactDOM from 'react-dom';

import { ArrowLeft } from 'lucide-react';

import {
  ResponsiveOverlayBody,
  ResponsiveOverlayHeader,
  ResponsiveOverlaySurface,
} from './ResponsiveOverlay';
import { OverlayLayerContext } from './overlayLayer';
import { isMobileLayoutViewport } from '../constants/responsiveLayout';

type AnchoredMenuSide = 'top' | 'bottom';
type AnchoredMenuAlign = 'start' | 'end';

interface AnchoredMenuProps {
  isOpen: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  side?: AnchoredMenuSide;
  align?: AnchoredMenuAlign;
  offset?: number;
  viewportPadding?: number;
  widthClassName?: string;
  className?: string;
  bodyClassName?: string;
  compact?: boolean;
  hideHeader?: boolean;
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  zIndex?: number;
  mobilePresentation?: 'page' | 'popover';
}

interface MenuPosition {
  left: number;
  top: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export function AnchoredMenu({
  isOpen,
  onClose,
  anchorRef,
  side = 'bottom',
  align = 'end',
  offset = 8,
  viewportPadding = 12,
  widthClassName = 'w-[220px]',
  className,
  bodyClassName = 'px-0 py-0.5',
  compact = true,
  hideHeader = true,
  title,
  description,
  children,
  zIndex = 100120,
  mobilePresentation = 'page',
}: AnchoredMenuProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  // Stay mounted briefly after closing so the menu can animate out.
  const [present, setPresent] = useState(isOpen);
  const [closing, setClosing] = useState(false);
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
    }, 160);
    return () => window.clearTimeout(timer);
  }, [isOpen, present]);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const [isMobileSheet, setIsMobileSheet] = useState(false);
  const parentZIndex = useContext(OverlayLayerContext);
  const resolvedZIndex = Math.max(zIndex, parentZIndex + 1);
  useEscapeToClose(isOpen, onClose, resolvedZIndex);

  useLayoutEffect(() => {
    if (!present || typeof window === 'undefined') {
      return;
    }
    const updateLayout = () => {
      const viewport = window.visualViewport;
      const nativeEmbed = Boolean(
        (window as Window & { ReactNativeWebView?: unknown; __AGLIT_MOBILE_CLIENT__?: boolean })
          .ReactNativeWebView ||
        (window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean }).__AGLIT_MOBILE_CLIENT__
      );
      setIsMobileSheet(
        mobilePresentation === 'page' &&
          (isMobileLayoutViewport({
            innerWidth: viewport?.width ?? window.innerWidth,
            innerHeight: viewport?.height ?? window.innerHeight,
          }) || nativeEmbed)
      );
    };
    updateLayout();
    window.addEventListener('resize', updateLayout);
    window.visualViewport?.addEventListener('resize', updateLayout);
    return () => {
      window.removeEventListener('resize', updateLayout);
      window.visualViewport?.removeEventListener('resize', updateLayout);
    };
  }, [present, mobilePresentation]);

  useLayoutEffect(() => {
    if (!present || typeof window === 'undefined' || isMobileSheet) {
      setPosition(null);
      return;
    }

    const updatePosition = () => {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor || !panel) {
        return;
      }

      const rect = anchor.getBoundingClientRect();
      const viewport = window.visualViewport;
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportWidth = viewport?.width ?? window.innerWidth;
      const viewportHeight = viewport?.height ?? window.innerHeight;
      const panelWidth = panel.offsetWidth || 220;
      const panelHeight = panel.offsetHeight || 240;

      const leftBase = align === 'start' ? rect.left : rect.right - panelWidth;
      const minLeft = viewportLeft + viewportPadding;
      const maxLeft = Math.max(
        minLeft,
        viewportLeft + viewportWidth - panelWidth - viewportPadding
      );
      const left = clamp(leftBase, minLeft, maxLeft);

      const preferredTop = side === 'top' ? rect.top - panelHeight - offset : rect.bottom + offset;
      const fallbackTop = side === 'top' ? rect.bottom + offset : rect.top - panelHeight - offset;
      const minTop = viewportTop + viewportPadding;
      const maxTop = Math.max(minTop, viewportTop + viewportHeight - panelHeight - viewportPadding);
      const fitsPreferred =
        preferredTop >= minTop &&
        preferredTop + panelHeight <= viewportTop + viewportHeight - viewportPadding;
      const top = clamp(fitsPreferred ? preferredTop : fallbackTop, minTop, maxTop);

      setPosition({ left, top });
    };

    updatePosition();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePosition);
    if (anchorRef.current) observer?.observe(anchorRef.current);
    if (panelRef.current) observer?.observe(panelRef.current);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    window.visualViewport?.addEventListener('resize', updatePosition);
    window.visualViewport?.addEventListener('scroll', updatePosition);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      window.visualViewport?.removeEventListener('resize', updatePosition);
      window.visualViewport?.removeEventListener('scroll', updatePosition);
    };
  }, [align, anchorRef, isMobileSheet, present, offset, side, viewportPadding]);

  if (!present || typeof document === 'undefined') {
    return null;
  }

  const panel = (
    <ResponsiveOverlaySurface
      mobileSheet={isMobileSheet}
      style={isMobileSheet ? undefined : { maxHeight: 'inherit' }}
      className={`flex max-h-full min-h-0 flex-col ${
        isMobileSheet
          ? 'h-full max-w-none !rounded-none !border-0 !shadow-none !ring-0 bg-white'
          : 'rounded-2xl'
      } ${className ?? ''}`}
    >
      {isMobileSheet ? (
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
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-semibold text-neutral-950">
              {title || 'Menu'}
            </div>
            {description ? (
              <div className="truncate text-xs text-neutral-500">{description}</div>
            ) : null}
          </div>
        </div>
      ) : null}
      {!isMobileSheet && !hideHeader && title ? (
        <ResponsiveOverlayHeader title={title} description={description} compact={compact} />
      ) : null}
      <ResponsiveOverlayBody
        className={`${bodyClassName} ${isMobileSheet ? '!h-auto !min-h-0 flex-1' : ''}`}
        style={
          isMobileSheet
            ? { paddingBottom: 'var(--aglit-native-safe-area-bottom, env(safe-area-inset-bottom))' }
            : undefined
        }
      >
        {children}
      </ResponsiveOverlayBody>
    </ResponsiveOverlaySurface>
  );

  return ReactDOM.createPortal(
    <div
      className={`fixed inset-0 ${isMobileSheet ? 'bg-white aglit-motion-page' : ''}`}
      data-motion-state={closing ? 'closed' : 'open'}
      style={{ zIndex: resolvedZIndex, pointerEvents: closing ? 'none' : undefined }}
      onPointerDown={event => event.stopPropagation()}
      onPointerUp={event => event.stopPropagation()}
      onTouchStart={event => event.stopPropagation()}
      onTouchEnd={event => {
        event.stopPropagation();
        if (!isMobileSheet && event.target === event.currentTarget) {
          // Mobile WebViews may not synthesize a click for the empty backdrop.
          // Consume the completed tap so it cannot activate the page underneath.
          event.preventDefault();
          onClose();
        }
      }}
      onClick={event => {
        event.stopPropagation();
        // Keep the overlay mounted through pointerup/click. Closing on
        // pointerdown lets the same tap activate a control underneath.
        if (!isMobileSheet && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={panelRef}
        className={isMobileSheet ? 'absolute inset-0' : 'absolute'}
        style={
          isMobileSheet
            ? {
                height: '100dvh',
                maxHeight: '100dvh',
              }
            : {
                left: position?.left ?? -9999,
                top: position?.top ?? -9999,
                maxHeight: `${Math.max(0, (window.visualViewport?.height ?? window.innerHeight) - viewportPadding * 2)}px`,
                visibility: position ? 'visible' : 'hidden',
              }
        }
      >
        <div
          className={isMobileSheet ? 'h-full w-full' : `${widthClassName} aglit-motion-pop`}
          data-motion-state={closing ? 'closed' : 'open'}
          style={
            isMobileSheet
              ? undefined
              : {
                  maxWidth: `calc(100vw - ${viewportPadding * 2}px)`,
                  maxHeight: 'inherit',
                  // Grow out of the button that opened the menu.
                  transformOrigin: `${side === 'top' ? 'bottom' : 'top'} ${align === 'start' ? 'left' : 'right'}`,
                  ['--aglit-pop-y' as string]: side === 'top' ? '4px' : '-4px',
                }
          }
        >
          <OverlayLayerContext.Provider value={resolvedZIndex}>
            {panel}
          </OverlayLayerContext.Provider>
        </div>
      </div>
    </div>,
    document.body
  );
}
