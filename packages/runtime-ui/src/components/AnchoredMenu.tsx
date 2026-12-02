import { useEscapeToClose } from '../hooks/useEscapeToClose';

import {
  type PointerEventHandler,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import ReactDOM from 'react-dom';

import { Dialog } from './Dialog';

import {
  ResponsiveOverlayBody,
  ResponsiveOverlayHeader,
  ResponsiveOverlaySurface,
} from './ResponsiveOverlay';
import { OverlayLayerContext } from './overlayLayer';
import { isMobileLayoutViewport } from '../constants/responsiveLayout';

type AnchoredMenuSide = 'top' | 'bottom';
type AnchoredMenuAlign = 'start' | 'center' | 'end';

interface AnchoredMenuProps {
  isOpen: boolean;
  onClose: (restoreFocus?: boolean) => void;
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
  avoidOverlapRef?: RefObject<HTMLElement | null>;
  /** Keep the launcher and its surroundings interactive for hover-open menus. */
  anchorInteractive?: boolean;
  onPanelPointerEnter?: PointerEventHandler<HTMLDivElement>;
  onPanelPointerLeave?: PointerEventHandler<HTMLDivElement>;
}

interface MenuPosition {
  left: number;
  top: number;
  side: AnchoredMenuSide;
  maxHeight?: number;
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
  avoidOverlapRef,
  anchorInteractive = false,
  onPanelPointerEnter,
  onPanelPointerLeave,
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
  useEscapeToClose(isOpen && !isMobileSheet, onClose, resolvedZIndex);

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

      const leftBase = align === 'center'
        ? rect.left + (rect.width - panelWidth) / 2
        : align === 'start' ? rect.left : rect.right - panelWidth;
      const minLeft = viewportLeft + viewportPadding;
      const maxLeft = Math.max(
        minLeft,
        viewportLeft + viewportWidth - panelWidth - viewportPadding
      );
      const left = clamp(leftBase, minLeft, maxLeft);

      const protectedRect = avoidOverlapRef?.current?.getBoundingClientRect();
      if (protectedRect) {
        const topEdge = Math.min(rect.top, protectedRect.top) - offset;
        const bottomEdge = Math.max(rect.bottom, protectedRect.bottom) + offset;
        const above = Math.max(0, topEdge - viewportTop - viewportPadding);
        const below = Math.max(0, viewportTop + viewportHeight - viewportPadding - bottomEdge);
        const preferred = side === 'top' ? above : below;
        const alternate = side === 'top' ? below : above;
        const resolvedSide = preferred >= 160 || preferred >= alternate
          ? side : side === 'top' ? 'bottom' : 'top';
        const maxHeight = resolvedSide === 'top' ? above : below;
        const top = resolvedSide === 'top' ? topEdge - Math.min(panel.offsetHeight, maxHeight) : bottomEdge;
        setPosition({ left, top, side: resolvedSide, maxHeight });
        return;
      }

      const preferredTop = side === 'top' ? rect.top - panelHeight - offset : rect.bottom + offset;
      const fallbackTop = side === 'top' ? rect.bottom + offset : rect.top - panelHeight - offset;
      const minTop = viewportTop + viewportPadding;
      const maxTop = Math.max(minTop, viewportTop + viewportHeight - panelHeight - viewportPadding);
      const fitsPreferred = preferredTop >= minTop &&
        preferredTop + panelHeight <= viewportTop + viewportHeight - viewportPadding;
      const resolvedSide = fitsPreferred ? side : side === 'top' ? 'bottom' : 'top';
      const top = clamp(fitsPreferred ? preferredTop : fallbackTop, minTop, maxTop);
      setPosition({ left, top, side: resolvedSide });
    };

    updatePosition();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePosition);
    if (anchorRef.current) observer?.observe(anchorRef.current);
    if (avoidOverlapRef?.current) observer?.observe(avoidOverlapRef.current);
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
  }, [align, anchorRef, avoidOverlapRef, isMobileSheet, present, offset, side, viewportPadding]);

  useEffect(() => {
    if (!isOpen || !anchorInteractive || isMobileSheet) return;
    const handleOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || anchorRef.current?.contains(event.target) ||
          panelRef.current?.contains(event.target)) return;
      onClose(false);
    };
    document.addEventListener('pointerdown', handleOutside, true);
    return () => document.removeEventListener('pointerdown', handleOutside, true);
  }, [anchorRef, isOpen, isMobileSheet, anchorInteractive, onClose]);

  if (!present || typeof document === 'undefined') {
    return null;
  }

  if (isMobileSheet) {
    return (
      <Dialog isOpen={isOpen} onClose={onClose} title={title || 'Menu'}
        showHeaderIcon={false} zIndex={resolvedZIndex}
        description={typeof description === 'string' ? description : undefined}
        contentClassName={bodyClassName + ' !h-auto !min-h-0'}>
        {description && typeof description !== 'string' ? description : null}
        {children}
      </Dialog>
    );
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
      style={{ zIndex: resolvedZIndex, pointerEvents: closing || anchorInteractive ? 'none' : undefined }}
      onPointerDown={event => event.stopPropagation()}
      onPointerUp={event => event.stopPropagation()}
      onTouchStart={event => event.stopPropagation()}
      onTouchEnd={event => {
        event.stopPropagation();
        if (!isMobileSheet && event.target === event.currentTarget) {
          // Mobile WebViews may not synthesize a click for the empty backdrop.
          // Consume the completed tap so it cannot activate the page underneath.
          event.preventDefault();
          onClose(avoidOverlapRef ? false : undefined);
        }
      }}
      onClick={event => {
        event.stopPropagation();
        // Keep the overlay mounted through pointerup/click. Closing on
        // pointerdown lets the same tap activate a control underneath.
        if (!isMobileSheet && event.target === event.currentTarget) {
          onClose(avoidOverlapRef ? false : undefined);
        }
      }}
    >
      <div
        ref={panelRef}
        onPointerEnter={onPanelPointerEnter}
        onPointerLeave={onPanelPointerLeave}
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
                maxHeight: `${position?.maxHeight ?? Math.max(0, (window.visualViewport?.height ?? window.innerHeight) - viewportPadding * 2)}px`,
                visibility: position ? 'visible' : 'hidden',
                pointerEvents: anchorInteractive && !closing ? 'auto' : undefined,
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
                  transformOrigin: `${(position?.side ?? side) === 'top' ? 'bottom' : 'top'} ${align === 'center' ? 'center' : align === 'start' ? 'left' : 'right'}`,
                  ['--aglit-pop-y' as string]: (position?.side ?? side) === 'top' ? '4px' : '-4px',
                }
          }
        >
          <OverlayLayerContext.Provider value={resolvedZIndex}>
            {panel}
          </OverlayLayerContext.Provider>
        </div>
      </div>
    </div>,
    document.fullscreenElement ?? document.body
  );
}
