import { useEscapeToClose } from '@/hooks/useEscapeToClose';

import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import {
  ResponsiveOverlayBody,
  ResponsiveOverlayGrabber,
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
      setIsMobileSheet((viewport?.width ?? window.innerWidth) < 640);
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

  useLayoutEffect(() => {
    if (!isOpen || typeof document === 'undefined') {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (panelRef.current?.contains(target)) {
        return;
      }
      if (anchorRef.current?.contains(target)) {
        return;
      }
      onClose();
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [anchorRef, isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') {
    return null;
  }

  const panel = (
    <ResponsiveOverlaySurface
      mobileSheet={isMobileSheet}
      className={`flex max-h-full min-h-0 flex-col ${
        isMobileSheet ? 'max-w-none rounded-b-none rounded-t-[28px] border-b-0' : 'rounded-2xl'
      } ${className ?? ''}`}
    >
      {isMobileSheet ? <ResponsiveOverlayGrabber /> : null}
      {!hideHeader && title ? (
        <ResponsiveOverlayHeader title={title} description={description} compact={compact} />
      ) : null}
      <ResponsiveOverlayBody className={bodyClassName}>{children}</ResponsiveOverlayBody>
    </ResponsiveOverlaySurface>
  );

  return ReactDOM.createPortal(
    <div
      className={`fixed inset-0 ${isMobileSheet ? 'bg-slate-950/35 backdrop-blur-[2px]' : ''}`}
      style={{ zIndex }}
      onPointerDown={event => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={panelRef}
        className={isMobileSheet ? 'absolute inset-x-0 bottom-0' : 'absolute'}
        style={
          isMobileSheet
            ? {
                maxHeight: 'min(88dvh, calc(100dvh - env(safe-area-inset-top) - 12px))',
                paddingBottom: 'env(safe-area-inset-bottom)',
              }
            : {
                left: position?.left ?? -9999,
                top: position?.top ?? -9999,
                maxHeight: `calc(100dvh - ${viewportPadding * 2}px)`,
                visibility: position ? 'visible' : 'hidden',
              }
        }
      >
        <div className={isMobileSheet ? 'w-full' : widthClassName}>{panel}</div>
      </div>
    </div>,
    document.body
  );
}
