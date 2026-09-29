import { useEscapeToClose } from '@/hooks/useEscapeToClose';

import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import { ArrowLeft } from 'lucide-react';

import {
  ResponsiveOverlayBody,
  ResponsiveOverlayHeader,
  ResponsiveOverlaySurface,
} from './ResponsiveOverlay';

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
}: AnchoredMenuProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const [isMobileSheet, setIsMobileSheet] = useState(false);
  useEscapeToClose(isOpen, onClose, zIndex);

  useLayoutEffect(() => {
    if (!isOpen || typeof window === 'undefined') {
      return;
    }
    const updateLayout = () => {
      const viewport = window.visualViewport;
      const nativeEmbed = Boolean(
        (window as Window & { ReactNativeWebView?: unknown; __AGLIT_MOBILE_CLIENT__?: boolean })
          .ReactNativeWebView ||
        (window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean }).__AGLIT_MOBILE_CLIENT__
      );
      setIsMobileSheet((viewport?.width ?? window.innerWidth) < 640 || nativeEmbed);
    };
    updateLayout();
    window.addEventListener('resize', updateLayout);
    window.visualViewport?.addEventListener('resize', updateLayout);
    return () => {
      window.removeEventListener('resize', updateLayout);
      window.visualViewport?.removeEventListener('resize', updateLayout);
    };
  }, [isOpen]);

  useLayoutEffect(() => {
    if (!isOpen || typeof window === 'undefined' || isMobileSheet) {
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
      const panelWidth = panel.offsetWidth || 220;
      const panelHeight = panel.offsetHeight || 240;

      const leftBase = align === 'start' ? rect.left : rect.right - panelWidth;
      const maxLeft = Math.max(viewportPadding, window.innerWidth - panelWidth - viewportPadding);
      const left = clamp(leftBase, viewportPadding, maxLeft);

      const preferredTop = side === 'top' ? rect.top - panelHeight - offset : rect.bottom + offset;
      const fallbackTop = side === 'top' ? rect.bottom + offset : rect.top - panelHeight - offset;
      const maxTop = Math.max(viewportPadding, window.innerHeight - panelHeight - viewportPadding);
      const fitsPreferred =
        preferredTop >= viewportPadding &&
        preferredTop + panelHeight <= window.innerHeight - viewportPadding;
      const top = clamp(fitsPreferred ? preferredTop : fallbackTop, viewportPadding, maxTop);

      setPosition({ left, top });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [align, anchorRef, isMobileSheet, isOpen, offset, side, viewportPadding]);

  if (!isOpen || typeof document === 'undefined') {
    return null;
  }

  const panel = (
    <ResponsiveOverlaySurface
      mobileSheet={isMobileSheet}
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
      className={`fixed inset-0 ${isMobileSheet ? 'bg-white' : ''}`}
      style={{ zIndex }}
      onPointerDown={event => event.stopPropagation()}
      onPointerUp={event => event.stopPropagation()}
      onTouchStart={event => event.stopPropagation()}
      onTouchEnd={event => event.stopPropagation()}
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
                maxHeight: `calc(100dvh - ${viewportPadding * 2}px)`,
                visibility: position ? 'visible' : 'hidden',
              }
        }
      >
        <div className={isMobileSheet ? 'h-full w-full' : widthClassName}>{panel}</div>
      </div>
    </div>,
    document.body
  );
}
